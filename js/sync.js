'use strict';

/* Sync with the Eureka server (single user).
   The whole app state is one document: { items, st, forest, daily }.
   Merging is three-way against the last version both sides agreed on (the "base"), record by
   record: items, trees, habits, check-ins, gate visits, journal days, plans. When both sides
   changed the same record it is merged field by field, and a field changed on both sides takes
   the later edit.
   Loaded after app.js and daily.js; it wraps the global store() so every save schedules a sync. */
(function (root) {
  const SEP = '\t';
  function isObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }

  function flatten(doc) {
    const out = {};
    const put = (k, v) => { if (v !== undefined) out[k] = JSON.stringify(v); };
    doc = isObj(doc) ? doc : {};
    (Array.isArray(doc.items) ? doc.items : []).forEach(it => {
      if (isObj(it) && it.id != null) put('items' + SEP + it.id, it);
    });
    const st = isObj(doc.st) ? doc.st : {};
    Object.keys(st).forEach(k => put('st' + SEP + k, st[k]));
    const forest = isObj(doc.forest) ? doc.forest : {};
    Object.keys(forest).forEach(k => {
      if (k === 'planted' && Array.isArray(forest.planted)) forest.planted.forEach(p => { if (isObj(p) && p.id != null) put('plant' + SEP + p.id, p); });
      else put('forest' + SEP + k, forest[k]);
    });
    const daily = isObj(doc.daily) ? doc.daily : {};
    Object.keys(daily).forEach(k => {
      const v = daily[k];
      if ((k === 'habits' || k === 'gates' || k === 'plans') && Array.isArray(v)) {
        v.forEach(r => { if (isObj(r) && r.id != null) put(k + SEP + r.id, r); });
      } else if (k === 'checks' && isObj(v)) {
        Object.keys(v).forEach(d => { if (isObj(v[d])) Object.keys(v[d]).forEach(h => put('checks' + SEP + d + SEP + h, v[d][h])); });
      } else if (k === 'journal' && isObj(v)) {
        Object.keys(v).forEach(d => put('journal' + SEP + d, v[d]));
      } else put('daily' + SEP + k, v);
    });
    return out;
  }

  function unflatten(map) {
    const doc = { items: [], st: {}, forest: { planted: [] }, daily: { habits: [], checks: {}, gates: [], journal: {}, plans: [] } };
    Object.keys(map).forEach(k => {
      const v = JSON.parse(map[k]);
      const p = k.split(SEP);
      const rest = p.slice(1).join(SEP);
      switch (p[0]) {
        case 'items': doc.items.push(v); break;
        case 'st': doc.st[rest] = v; break;
        case 'plant': doc.forest.planted.push(v); break;
        case 'forest': doc.forest[rest] = v; break;
        case 'habits': case 'gates': case 'plans': doc.daily[p[0]].push(v); break;
        case 'checks': (doc.daily.checks[p[1]] = doc.daily.checks[p[1]] || {})[p.slice(2).join(SEP)] = v; break;
        case 'journal': doc.daily.journal[rest] = v; break;
        case 'daily': doc.daily[rest] = v; break;
        default: break;
      }
    });
    const by = f => (a, b) => (a[f] || 0) - (b[f] || 0);
    doc.items.sort(by('t'));
    doc.forest.planted.sort(by('at'));
    doc.daily.habits.sort(by('order'));
    doc.daily.gates.sort(by('at'));
    doc.daily.plans.sort(by('at'));
    return doc;
  }

  /* When a record was last touched. */
  function stamp(v) {
    return Math.max(0, ...['updatedAt', 'at', 'u', 't', 'dt', 'doneAt'].map(k => Number(v[k]) || 0));
  }
  /* l, r, b are JSON strings or undefined. Without a base the server wins a tie: a device that
     signs in for the first time holds untouched defaults, not decisions. */
  function mergeRecord(l, r, b, noBase) {
    if (l === r) return l;
    if (!noBase && l === b) return r;              // only the server changed it (or deleted it)
    if (!noBase && r === b) return l;              // only this device changed it
    if (l === undefined || r === undefined) return l === undefined ? r : l;   // an edit beats a delete
    const L = JSON.parse(l), R = JSON.parse(r), B = b === undefined ? {} : JSON.parse(b);
    if (!isObj(L) || !isObj(R) || !isObj(B)) return noBase ? r : l;
    const sl = stamp(L), sr = stamp(R);
    const mine = sl > sr || (sl === sr && !noBase);
    const out = {};
    new Set(Object.keys(R).concat(Object.keys(L))).forEach(k => {
      const fl = JSON.stringify(L[k]), fr = JSON.stringify(R[k]), fb = JSON.stringify(B[k]);
      const v = fl === fr ? L[k] : fl === fb ? R[k] : fr === fb ? L[k] : mine ? L[k] : R[k];
      if (v !== undefined) out[k] = v;
    });
    return JSON.stringify(out);
  }
  /* One thing done earns one tree, also when two devices recorded it separately; the tree of a
     cancelled check-in goes with it. */
  function tidyTrees(doc) {
    const seen = {};
    doc.forest.planted = doc.forest.planted.filter(p => {
      if (!p.taskId) return true;
      const h = /^h:([^:]+):(.+)$/.exec(p.taskId);
      if (h && !(doc.daily.checks[h[1]] || {})[h[2]]) return false;
      if (seen[p.taskId]) return false;
      return (seen[p.taskId] = true);
    });
    return doc;
  }
  function merge3(local, remote, base) {
    const L = flatten(local), R = flatten(remote), B = base ? flatten(base) : {};
    const out = {};
    new Set([L, R, B].flatMap(m => Object.keys(m))).forEach(k => {
      const v = mergeRecord(L[k], R[k], B[k], !base);
      if (v !== undefined) out[k] = v;
    });
    return tidyTrees(unflatten(out));
  }

  /* Same content gives the same text, whatever order the keys were written in. */
  function sorted(v) {
    if (Array.isArray(v)) return v.map(sorted);
    if (!isObj(v)) return v;
    const o = {};
    Object.keys(v).sort().forEach(k => { o[k] = sorted(v[k]); });
    return o;
  }
  function fingerprint(doc) {
    const m = flatten(sorted(doc));
    return Object.keys(m).sort().map(k => k + '=' + m[k]).join('\n');
  }

  /* Which base a sync may trust. sent: what this device sent without hearing back,
     { print, checks: { 'day<TAB>habit': JSON or null } }. If the server shows exactly that, the
     server has it, so a later cancel here is a cancel and not something new over there.
     A server that is empty or older than the base was replaced or restored: then nothing counts
     as deleted and both sides are kept. */
  function trustedBase(base, remote, sent) {
    if (sent && sent.print && sent.print === hash(fingerprint(remote.doc))) return remote.doc;
    if (!base || remote.rev < base.rev || !Object.keys(flatten(remote.doc)).length) return null;
    const known = Object.keys((sent && sent.checks) || {});
    if (!known.length) return base.doc;
    const B = flatten(base.doc), R = flatten(sorted(remote.doc));
    known.forEach(k => {
      const key = 'checks' + SEP + k, v = sent.checks[k];
      if (v === null) { if (R[key] === undefined) delete B[key]; }
      else if (R[key] === JSON.stringify(sorted(JSON.parse(v)))) B[key] = flatten(remote.doc)[key];
    });
    return unflatten(B);
  }
  function hash(text) {
    let a = 0xdeadbeef, b = 0x41c6ce57;
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      a = Math.imul(a ^ c, 2654435761);
      b = Math.imul(b ^ c, 1597334677);
    }
    return (a >>> 0).toString(36) + (b >>> 0).toString(36) + text.length.toString(36);
  }

  const api = { flatten, unflatten, merge3, fingerprint, trustedBase, hash };
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; return; }
  root.EurekaMerge = api;
})(typeof window !== 'undefined' ? window : globalThis);

/* ---------- browser side ---------- */
if (typeof window !== 'undefined' && typeof document !== 'undefined') (function () {
  const BASE_KEY = 'eureka-sync-v1';
  const SENT_KEY = 'eureka-sent-v1';
  const M = window.EurekaMerge;
  /* loggedIn: null until the server has answered; only its answer makes it true or false.
     wasIn: this device has synced before, so being signed out is worth a notice. */
  const S = { loggedIn: null, loginEnabled: true, wasIn: false, busy: false, again: false, last: 0, error: '', push: false };
  let timer = 0;
  let applying = false;

  async function call(method, url, body) {
    const opts = { method, credentials: 'same-origin', cache: 'no-store', headers: { 'X-Eureka': '1' } };
    if (AbortSignal.timeout) opts.signal = AbortSignal.timeout(20000);
    if (body !== undefined) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    const res = await fetch(url, opts);
    // A good answer that breaks off half way must count as no answer, never as an empty one.
    const data = res.ok ? await res.json() : await res.json().catch(() => ({}));
    return { status: res.status, data: data || {} };
  }

  function loadBase() {
    try { const b = JSON.parse(localStorage.getItem(BASE_KEY) || 'null'); return b && typeof b.rev === 'number' && b.doc ? b : null; }
    catch (e) { return null; }
  }
  function saveBase(rev, doc) {
    try { localStorage.setItem(BASE_KEY, JSON.stringify({ rev, doc })); }
    catch (e) { localStorage.removeItem(BASE_KEY); }   // an old base would be wrong, none is only slower
  }
  S.wasIn = !!loadBase() && !loadBase().out;
  function loadSent() {
    try { return JSON.parse(localStorage.getItem(SENT_KEY) || 'null') || {}; } catch (e) { return {}; }
  }
  function saveSent(v) {
    try { localStorage.setItem(SENT_KEY, JSON.stringify(v)); } catch (e) { /* only protects against a lost answer */ }
  }

  function collect() { return { items, st, forest, daily: window.Daily.get() }; }
  function apply(doc) {
    applying = true;
    try {
      items = doc.items;
      st = doc.st;
      forest = doc.forest;
      tidyData();
      window.Daily.set(doc.daily);
      save(); saveS(); saveForest(); window.Daily.save();
      render();
    } finally { applying = false; }
  }

  async function syncNow() {
    if (S.busy) { S.again = true; return; }
    S.busy = true;
    try {
      for (let attempt = 0; attempt < 4; attempt++) {
        window.Daily.reloadIfChanged();
        const base = loadBase();
        const got = await call('GET', '/api/state' + (base ? '?have=' + base.rev : ''));
        if (got.status === 401) { S.loggedIn = false; return; }
        if (got.status !== 200) throw new Error('读取失败 ' + got.status);
        const remote = got.data.same && base ? { rev: base.rev, doc: base.doc } : got.data;
        if (typeof remote.rev !== 'number' || !remote.doc || typeof remote.doc !== 'object') throw new Error('回答不完整');
        const merged = M.merge3(collect(), remote.doc, M.trustedBase(base, remote, loadSent()));
        merged.daily = window.Daily.fix(merged.daily);
        const fm = M.fingerprint(merged);
        // The page gets its own copy: what is tapped while the upload runs is not part of it.
        if (fm !== M.fingerprint(collect())) apply(JSON.parse(JSON.stringify(merged)));
        if (fm !== M.fingerprint(remote.doc)) {
          saveSent(Object.assign(loadSent(), { print: M.hash(fm) }));
          const put = await call('PUT', '/api/state', { baseRev: remote.rev, doc: merged });
          if (put.status === 409) continue;
          if (put.status === 401) { S.loggedIn = false; return; }
          if (put.status !== 200) throw new Error('保存失败 ' + put.status);
          if (typeof put.data.rev !== 'number') throw new Error('回答不完整');
          remote.rev = put.data.rev;
        }
        if (!got.data.same || base.rev !== remote.rev || base.out) saveBase(remote.rev, merged);
        localStorage.removeItem(SENT_KEY);
        S.last = Date.now();
        S.error = '';
        S.wasIn = true;
        return;
      }
      schedule(3000);   // another device kept saving in between
    } catch (e) {
      S.error = navigator.onLine ? '同步没成功，稍后会再试' : '没有网络，数据先存在这台设备';
    } finally {
      S.busy = false;
      window.Daily.renderSync();
      if (S.again) { S.again = false; schedule(500); }
    }
  }

  function schedule(ms) {
    if (S.loggedIn === false) return;
    clearTimeout(timer);
    timer = setTimeout(S.loggedIn ? syncNow : refreshMe, ms == null ? 1500 : ms);
  }

  // Every save in app.js and daily.js goes through store(); a local change schedules a sync.
  const rawStore = store;
  store = function (key, value) {
    const ok = rawStore(key, value);
    if (!applying) schedule();
    return ok;
  };

  /* Tapping a tile and leaving at once must still reach the server, or it reminds of something
     already done. The page is about to be frozen, so only today's check-ins go, in one request
     the browser finishes by itself; the full sync follows when the app is next open. */
  function flushChecks() {
    if (S.loggedIn === false) return;
    const base = loadBase();
    if (!base || base.out) return;
    const sent = loadSent();
    const told = Object.assign({}, sent.checks);
    const day = today();
    const now = (window.Daily.get().checks || {})[day] || {};
    const old = ((base.doc.daily || {}).checks || {})[day] || {};
    const checks = {};
    const before = Object.keys(told).filter(k => k.startsWith(day + '\t')).map(k => k.slice(day.length + 1));
    new Set(Object.keys(now).concat(Object.keys(old), before)).forEach(h => {
      const k = day + '\t' + h, is = now[h] ? JSON.stringify(now[h]) : null;
      if (is === (old[h] ? JSON.stringify(old[h]) : null) && (!(k in told) || told[k] === is)) return;
      checks[h] = now[h] || null;
      told[k] = is;
    });
    if (!Object.keys(checks).length) return;
    saveSent(Object.assign(sent, { checks: told }));
    fetch('/api/checks', {
      method: 'POST', credentials: 'same-origin', keepalive: true,
      headers: { 'X-Eureka': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ day, checks })
    }).catch(() => {});
  }

  let asking = false;
  async function refreshMe() {
    if (asking) return;
    asking = true;
    try {
      const r = await call('GET', '/api/me');
      if (r.status === 200 && typeof r.data.loggedIn === 'boolean') {
        S.loggedIn = r.data.loggedIn;
        S.loginEnabled = !!r.data.loginEnabled;
      }
    } catch (e) { /* no answer: still unknown, asked again when the network or the page comes back */ }
    asking = false;
    window.Daily.renderSync();
    if (S.loggedIn) {
      syncNow();
      renewPush().catch(() => {});
    }
  }

  async function login(password) {
    try {
      const r = await call('POST', '/api/login', { password });
      if (r.status !== 200) return r.data.detail || r.data.error || '登录没成功';
    } catch (e) { return '连不上服务器，稍后再试'; }
    S.loggedIn = true;
    await syncNow();
    renewPush().catch(() => {});
    return '';
  }
  /* The base stays: the data on this device stays too, and the next sign-in needs it to tell
     which side changed what. */
  async function logout() {
    try { await call('POST', '/api/logout', {}); } catch (e) { return '连不上服务器，稍后再试'; }
    S.loggedIn = false;
    S.wasIn = false;
    const base = loadBase();
    if (base) localStorage.setItem(BASE_KEY, JSON.stringify(Object.assign(base, { out: true })));
    window.Daily.renderSync();
    return '';
  }

  /* ---------- reminders ---------- */
  function b64ToBytes(s) {
    const fill = '='.repeat((4 - s.length % 4) % 4);
    return Uint8Array.from(atob((s + fill).replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
  }
  function pushSupported() {
    return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  }
  /* Subscribe with the server's current key and tell the server. A subscription made for an older
     key (the server was moved or reinstalled) never delivers anything, so it is replaced. */
  async function subscribe() {
    const key = await call('GET', '/api/push/key');
    if (key.status !== 200) return false;
    const want = b64ToBytes(key.data.key);
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (sub) {
      const has = new Uint8Array((sub.options && sub.options.applicationServerKey) || []);
      if (has.length !== want.length || has.some((v, i) => v !== want[i])) { await sub.unsubscribe(); sub = null; }
    }
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: want });
    const r = await call('POST', '/api/push/subscribe', { sub: sub.toJSON() });
    S.push = r.status === 200;
    return S.push;
  }
  async function renewPush() {
    if (!pushSupported() || Notification.permission !== 'granted' || window.Daily.get().settings.pushOn === false) return;
    await subscribe();
    window.Daily.renderSync();
  }
  async function enablePush() {
    if (!pushSupported()) return 'iPhone 上要先「添加到主屏幕」，从主屏幕打开 Eureka 才能收提醒';
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') return '没有拿到通知权限，可以在手机的 设置 › 通知 里打开';
    if (!await subscribe()) return '提醒没有打开成功，再试一次';
    const t = await call('POST', '/api/push/test', {});
    return t.data.sent ? '' : '测试通知没发出去，稍后再试一次';
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') schedule(200);
    else flushChecks();
  });
  window.addEventListener('online', () => schedule(200));
  setInterval(() => { if (document.visibilityState === 'visible') schedule(0); }, 60000);

  window.EurekaSync = { state: S, syncNow, schedule, login, logout, enablePush, refreshMe };
  refreshMe();
})();
