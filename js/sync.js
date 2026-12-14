'use strict';

/* Sync with the Eureka server (single user).
   The whole app state is one document: { items, st, forest, daily }.
   Merging is three-way against the last version both sides agreed on (the "base"),
   record by record: items, trees, habits, check-ins, gate visits, journal days, plans.
   Points, focus count and per-day counters merge by adding both sides' changes.
   Loaded after app.js and daily.js; it wraps the global store() so every save schedules a sync. */
(function (root) {
  const SEP = '\t';
  const COUNTERS = ['st' + SEP + 'pts', 'st' + SEP + 'focus'];
  function isCounter(k) {
    return COUNTERS.indexOf(k) >= 0 || k.indexOf('st' + SEP + 'days' + SEP) === 0;
  }
  function isObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }

  function flatten(doc) {
    const out = {};
    const put = (k, v) => { if (v !== undefined) out[k] = JSON.stringify(v); };
    doc = isObj(doc) ? doc : {};
    (Array.isArray(doc.items) ? doc.items : []).forEach(it => {
      if (isObj(it) && it.id != null) put('items' + SEP + it.id, it);
    });
    const st = isObj(doc.st) ? doc.st : {};
    Object.keys(st).forEach(k => {
      if (k === 'days' && isObj(st.days)) Object.keys(st.days).forEach(d => put('st' + SEP + 'days' + SEP + d, st.days[d]));
      else put('st' + SEP + k, st[k]);
    });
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
    const doc = { items: [], st: { days: {} }, forest: { planted: [] }, daily: { habits: [], checks: {}, gates: [], journal: {}, plans: [] } };
    Object.keys(map).forEach(k => {
      const v = JSON.parse(map[k]);
      const p = k.split(SEP);
      switch (p[0]) {
        case 'items': doc.items.push(v); break;
        case 'st':
          if (p[1] === 'days') doc.st.days[p.slice(2).join(SEP)] = v;
          else doc.st[p.slice(1).join(SEP)] = v;
          break;
        case 'plant': doc.forest.planted.push(v); break;
        case 'forest': doc.forest[p.slice(1).join(SEP)] = v; break;
        case 'habits': case 'gates': case 'plans': doc.daily[p[0]].push(v); break;
        case 'checks': {
          const d = p[1];
          (doc.daily.checks[d] = doc.daily.checks[d] || {})[p.slice(2).join(SEP)] = v;
          break;
        }
        case 'journal': doc.daily.journal[p.slice(1).join(SEP)] = v; break;
        case 'daily': doc.daily[p.slice(1).join(SEP)] = v; break;
        default: break;
      }
    });
    doc.items.sort((a, b) => (a.t || 0) - (b.t || 0));
    doc.forest.planted.sort((a, b) => (a.at || 0) - (b.at || 0));
    doc.daily.habits.sort((a, b) => (a.order || 0) - (b.order || 0));
    doc.daily.gates.sort((a, b) => (a.at || 0) - (b.at || 0));
    doc.daily.plans.sort((a, b) => (a.at || 0) - (b.at || 0));
    return doc;
  }

  /* noBase: first sync of this device, nothing agreed yet. Counters then take the larger value
     instead of adding, so the same data on both sides is not counted twice. */
  function merge3(local, remote, base) {
    const L = flatten(local), R = flatten(remote), B = base ? flatten(base) : {};
    const noBase = !base;
    const out = {};
    const keys = {};
    [L, R, B].forEach(m => Object.keys(m).forEach(k => { keys[k] = true; }));
    Object.keys(keys).forEach(k => {
      const l = L[k], r = R[k], b = B[k];
      if (isCounter(k)) {
        if (l === undefined && r === undefined) return;
        const nl = Number(l === undefined ? 0 : JSON.parse(l)) || 0;
        const nr = Number(r === undefined ? 0 : JSON.parse(r)) || 0;
        const nb = Number(b === undefined ? 0 : JSON.parse(b)) || 0;
        const v = noBase ? Math.max(nl, nr) : Math.max(0, nl + nr - nb);
        if (v === 0 && k.indexOf('st' + SEP + 'days' + SEP) === 0) return;
        out[k] = JSON.stringify(v);
        return;
      }
      let v;
      if (l === r) v = l;
      else if (l === b) v = r;      // only the server changed it (or deleted it)
      else if (r === b) v = l;      // only this device changed it
      else v = l === undefined ? r : l;   // both changed: this device wins, but an edit beats a delete
      if (v !== undefined) out[k] = v;
    });
    return unflatten(out);
  }

  function fingerprint(doc) {
    const m = flatten(doc);
    return Object.keys(m).sort().map(k => k + '=' + m[k]).join('\n');
  }

  const api = { flatten, unflatten, merge3, fingerprint };
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; return; }
  root.EurekaMerge = api;
})(typeof window !== 'undefined' ? window : globalThis);

/* ---------- browser side ---------- */
if (typeof window !== 'undefined' && typeof document !== 'undefined') (function () {
  const BASE_KEY = 'eureka-sync-v1';
  const M = window.EurekaMerge;
  const S = { loggedIn: false, loginEnabled: false, busy: false, again: false, last: 0, error: '', online: navigator.onLine };
  let timer = 0;
  let applying = false;

  async function call(method, url, body) {
    const opts = { method, credentials: 'same-origin', headers: { 'X-Eureka': '1' } };
    if (body !== undefined) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    const res = await fetch(url, opts);
    let data = null;
    try { data = await res.json(); } catch (e) { /* empty body */ }
    return { status: res.status, data: data || {} };
  }

  function loadBase() {
    try { const b = JSON.parse(localStorage.getItem(BASE_KEY) || 'null'); return b && typeof b.rev === 'number' ? b : null; }
    catch (e) { return null; }
  }
  function saveBase(rev, doc) {
    try { localStorage.setItem(BASE_KEY, JSON.stringify({ rev, doc })); } catch (e) { /* full: next sync falls back to no-base */ }
  }

  function collect() {
    return { items, st, forest, daily: window.Daily.get() };
  }
  function isEmptyDoc(doc) {
    return !doc || !Object.keys(M.flatten(doc)).length;
  }
  function apply(doc) {
    applying = true;
    try {
      items = Array.isArray(doc.items) ? doc.items : [];
      st = doc.st || {};
      forest = doc.forest || {};
      ensureStats();
      normalizeItems();
      ensureForest();
      groveDirty = true;
      window.Daily.set(doc.daily || {});
      save(); saveS(); saveForest(); window.Daily.save();
      render();
    } finally { applying = false; }
  }

  async function syncNow() {
    if (!S.loggedIn) return;
    if (S.busy) { S.again = true; return; }
    S.busy = true;
    window.Daily.renderSync();
    try {
      for (let attempt = 0; attempt < 4; attempt++) {
        const got = await call('GET', '/api/state');
        if (got.status === 401) { S.loggedIn = false; break; }
        if (got.status !== 200) throw new Error('读取失败 ' + got.status);
        const remote = got.data;
        const base = loadBase();
        const local = collect();
        const merged = isEmptyDoc(remote.doc) ? M.unflatten(M.flatten(local)) : M.merge3(local, remote.doc, base && base.doc);
        const fm = M.fingerprint(merged);
        if (fm !== M.fingerprint(local)) apply(merged);
        if (fm === M.fingerprint(remote.doc)) { saveBase(remote.rev, merged); break; }
        const put = await call('PUT', '/api/state', { baseRev: remote.rev, doc: merged });
        if (put.status === 409) continue;
        if (put.status !== 200) throw new Error('保存失败 ' + put.status);
        saveBase(put.data.rev, merged);
        break;
      }
      S.last = Date.now();
      S.error = '';
    } catch (e) {
      S.error = navigator.onLine ? '同步没成功，稍后会再试' : '没有网络，数据先存在这台设备';
    } finally {
      S.busy = false;
      window.Daily.renderSync();
      if (S.again) { S.again = false; schedule(500); }
    }
  }

  function schedule(ms) {
    if (!S.loggedIn) return;
    clearTimeout(timer);
    timer = setTimeout(syncNow, ms == null ? 1500 : ms);
  }

  // Every save in app.js and daily.js goes through store(); a local change schedules a sync.
  const rawStore = store;
  store = function (key, value) {
    const ok = rawStore(key, value);
    if (!applying) schedule();
    return ok;
  };

  async function refreshMe() {
    try {
      const r = await call('GET', '/api/me');
      S.loggedIn = !!r.data.loggedIn;
      S.loginEnabled = !!r.data.loginEnabled;
    } catch (e) { S.loggedIn = false; }
    window.Daily.renderSync();
    if (S.loggedIn) syncNow();
  }

  async function login(password) {
    const r = await call('POST', '/api/login', { password });
    if (r.status !== 200) return r.data.detail || r.data.error || '登录没成功';
    S.loggedIn = true;
    await syncNow();
    return '';
  }
  async function logout() {
    await call('POST', '/api/logout', {});
    S.loggedIn = false;
    try { localStorage.removeItem(BASE_KEY); } catch (e) { /* ignore */ }
    window.Daily.renderSync();
  }

  function b64ToBytes(s) {
    const pad = '='.repeat((4 - s.length % 4) % 4);
    const raw = atob((s + pad).replace(/-/g, '+').replace(/_/g, '/'));
    return Uint8Array.from(raw, c => c.charCodeAt(0));
  }
  function pushSupported() {
    return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  }
  async function enablePush() {
    if (!pushSupported()) return 'iPhone 上要先「添加到主屏幕」，从主屏幕打开 Eureka 才能收提醒';
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') return '没有拿到通知权限，可以在 设置 › 通知 里打开';
    const key = await call('GET', '/api/push/key');
    if (key.status !== 200) return '要先登录';
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(key.data.key) });
    const r = await call('POST', '/api/push/subscribe', { sub: sub.toJSON() });
    if (r.status !== 200) return '提醒没开成功';
    await call('POST', '/api/push/test', {});
    return '';
  }

  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') schedule(200); });
  window.addEventListener('online', () => { S.online = true; schedule(200); });
  window.addEventListener('offline', () => { S.online = false; window.Daily.renderSync(); });
  setInterval(() => { if (document.visibilityState === 'visible') schedule(0); }, 60000);

  window.EurekaSync = { state: S, syncNow, login, logout, enablePush, pushSupported, refreshMe };
  refreshMe();
})();
