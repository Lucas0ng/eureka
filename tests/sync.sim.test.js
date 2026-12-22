// node tests/sync.sim.test.js [trials]
// Runs the real js/sync.js on several simulated devices against a simulated server, with random
// taps, cancels, leaving, lost requests and lost answers in any order. A person only changes what
// the device in hand shows, so the last change to each thing is the truth; after everything has
// synced, every device and the server must show exactly that, and saving must have stopped.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = fs.readFileSync(path.join(__dirname, '../js/sync.js'), 'utf8');
const DAY = '2026-12-14';
const tick = () => new Promise(r => setImmediate(r));
const clone = x => JSON.parse(JSON.stringify(x));
function random(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// the same rules as server/app.py
function makeServer() {
  const s = { rev: 0, doc: {}, saves: 0, received: new Set() };
  s.answer = (method, url, body) => {
    const u = new URL(url, 'http://x');
    if (u.pathname === '/api/me') return [200, { loggedIn: true, loginEnabled: true }];
    if (u.pathname === '/api/state' && method === 'GET') {
      if (u.searchParams.get('have') === String(s.rev)) return [200, { rev: s.rev, same: true }];
      return [200, { rev: s.rev, doc: clone(s.doc), got: (u.searchParams.get('sent') || '').split(',').filter(i => s.received.has(i)) }];
    }
    if (u.pathname === '/api/state') {
      if (body.baseRev !== s.rev) return [409, {}];
      s.rev++; s.saves++; s.doc = body.doc; s.received.add(body.id);
      return [200, { rev: s.rev }];
    }
    if (u.pathname === '/api/checks') {
      if (!s.rev) return [409, {}];
      let n = 0;
      const days = s.doc.daily.checks, day = Object.assign({}, days[body.day]);
      Object.entries(body.checks).forEach(([h, c]) => {
        const text = v => JSON.stringify(v || null);
        if ((day[h] && text(day[h]) !== text(c.rec) && !c.was.some(w => text(w) === text(day[h]))) || c.unless.some(i => s.received.has(i))) return;
        n++;
        s.received.add(c.id);
        if (c.rec) day[h] = c.rec; else delete day[h];
      });
      if (Object.keys(day).length) days[body.day] = day; else delete days[body.day];
      if (n) s.rev++;
      return [200, { rev: s.rev }];
    }
    return [404, {}];
  };
  return s;
}

const fix = d => {
  d = d || {};
  ['habits', 'gates', 'plans'].forEach(k => { d[k] = d[k] || []; });
  ['checks', 'journal'].forEach(k => { d[k] = d[k] || {}; });
  d.vision = d.vision || { text: '', at: 0 };
  d.settings = d.settings || { pushOn: true, seeded: true };
  return d;
};

/* A device keeps its disk; open() starts a page on it, close() throws the page away. */
function makeDevice(net) {
  const disk = new Map();
  const dev = { disk };
  dev.open = () => {
    const timers = new Map();
    let n = 0;
    const on = {};
    const read = k => { const v = disk.get(k); return v ? JSON.parse(v) : null; };
    const page = { alive: true };
    const c = {
      console, URL, Uint8Array, JSON, Math, Object, Array, Set, Map, Promise, Error,
      AbortSignal: {}, navigator: { onLine: true },
      localStorage: { getItem: k => (disk.has(k) ? disk.get(k) : null), setItem: (k, v) => { if (page.alive) disk.set(k, v); }, removeItem: k => { if (page.alive) disk.delete(k); } },
      setTimeout: f => { timers.set(++n, f); return n; }, clearTimeout: id => timers.delete(id), setInterval: () => 0,
      today: () => DAY,
      document: { visibilityState: 'visible', addEventListener: (t, f) => { on[t] = f; } },
      addEventListener() {},
      items: read('items') || [], st: read('st') || {}, forest: read('forest') || { planted: [] },
      store: (k, v) => { c.localStorage.setItem(k, JSON.stringify(v)); return true; },
      tidyData() {}, render() {},
      fetch: (url, o) => new Promise((ok, no) => net.push({ page, dev, url, method: o.method, body: o.body && JSON.parse(o.body), ok, no })),
    };
    let D = fix(read('daily'));
    c.save = () => c.store('items', c.items);
    c.saveS = () => c.store('st', c.st);
    c.saveForest = () => c.store('forest', c.forest);
    c.window = c;
    c.Daily = { get: () => D, set: v => { D = fix(v); }, fix, save: () => c.store('daily', D), renderSync() {}, reloadIfChanged() {} };
    vm.createContext(c);
    vm.runInContext(SRC, c);
    dev.page = page;
    dev.c = c;
    dev.minute = () => c.EurekaSync.schedule(0);   // the page syncs by itself once a minute
    dev.runTimers = () => { const f = [...timers.values()]; timers.clear(); f.forEach(x => x()); };
    dev.leave = () => { c.document.visibilityState = 'hidden'; on.visibilitychange(); };
    dev.back = () => { c.document.visibilityState = 'visible'; on.visibilitychange(); };
    dev.close = () => { page.alive = false; timers.clear(); };
    dev.show = key => {
      if (key[0] === 'h') return JSON.stringify((D.checks[DAY] || {})[key] || null);
      return JSON.stringify(c.items.find(i => i.id === key) || null);
    };
    dev.put = (key, v) => {
      if (key[0] === 'h') {
        D.checks[DAY] = Object.assign({}, D.checks[DAY]);
        if (v) D.checks[DAY][key] = v; else delete D.checks[DAY][key];
        if (!Object.keys(D.checks[DAY]).length) delete D.checks[DAY];
        c.Daily.save();
      } else {
        const i = c.items.findIndex(x => x.id === key);
        if (i >= 0) c.items.splice(i, 1);
        if (v) c.items.push(v);
        c.save();
      }
    };
  };
  dev.open();
  return dev;
}

async function trial(seed, count, faults) {
  const R = random(seed), pick = a => a[Math.floor(R() * a.length)];
  const server = makeServer(), net = [], log = [];
  const devices = Array.from({ length: count }, () => makeDevice(net));
  const truth = {}, KEYS = ['h1', 'h2', 'i1', 'i2'], old = {};   // old: what this device just removed and can still undo
  const gone = [];
  let clock = 1000;
  const deliver = (q, lost) => {
    if (lost === 'request') { q.no(new TypeError('lost')); return; }
    const [status, data] = server.answer(q.method, q.url, q.body);
    if (lost === 'answer') q.no(new TypeError('lost'));
    else if (lost === 'cut') q.ok({ ok: status === 200, status, json: () => Promise.reject(new SyntaxError('cut')) });
    else q.ok({ ok: status === 200, status, json: async () => data });
  };
  const serve = async (q, lost) => { net.splice(net.indexOf(q), 1); deliver(q, lost); await tick(); await tick(); };
  const settle = async () => {
    for (let i = 0; i < 12; i++) {
      devices.forEach(d => { d.minute(); d.runTimers(); });
      await tick();
      while (net.length) await serve(net[0]);
      await tick();
    }
  };
  await settle();
  for (let n = 0; n < 40; n++) {
    const d = pick(devices), i = devices.indexOf(d), x = R();
    if (x < 0.4) {
      const key = pick(KEYS), undo = old[key] && old[key].d === d && R() < 0.6 && clone(old[key].v);
      if (truth[key] === 'null' && key[0] === 'i' && !undo) { const k = 'i' + ++clock; KEYS[KEYS.indexOf(key)] = k; gone.push(key); continue; }   // a new idea is a new record
      if (d.show(key) !== (truth[key] || 'null')) continue;   // not what is really there: nobody acts on it
      let v = null;
      if (truth[key] === undefined || truth[key] === 'null') {
        // undo puts the record back, marked as touched
        v = undo ? Object.assign(undo, { u: ++clock }) : key[0] === 'h' ? { at: ++clock, qty: 0 } : { id: key, text: 'x' + ++clock, t: clock };
      } else if (key[0] === 'i' && R() < 0.4) v = Object.assign(JSON.parse(truth[key]), { text: 'y' + ++clock, u: clock });
      old[key] = v ? null : { d, v: JSON.parse(truth[key]) };
      d.put(key, v && clone(v));
      truth[key] = JSON.stringify(v);
      log.push('dev' + i + ' ' + key + ' ' + (v ? truth[key] : 'gone'));
    } else if (x < 0.62) { if (R() < 0.4) d.minute(); d.runTimers(); await tick(); }
    else if (x < 0.9) {
      if (net.length) {
        const q = pick(net), y = R(), lost = !faults ? '' : y < 0.12 ? 'request' : y < 0.24 ? 'answer' : y < 0.3 ? 'cut' : '';
        log.push('  ' + q.method + ' ' + q.url + ' dev' + devices.indexOf(q.dev) + ' ' + lost);
        await serve(q, lost);
      }
    } else {
      d.leave();
      await tick();
      const flush = net.find(q => q.dev === d && q.url === '/api/checks');
      log.push('dev' + i + ' leaves' + (flush ? ' ' + JSON.stringify(flush.body.checks) : ''));
      if (flush) await serve(flush, faults && R() < 0.3 ? 'request' : '');
      if (R() < 0.4) {
        // the system ends the page; what it had under way still reaches the server or not
        net.filter(q => q.dev === d).forEach(q => { net.splice(net.indexOf(q), 1); if (faults && R() < 0.5) server.answer(q.method, q.url, q.body); });
        d.close();
        d.open();
        Object.values(old).forEach(o => { if (o && o.d === d) o.d = null; });
        log.push('dev' + i + ' restarted');
      } else d.back();
      await tick();
    }
  }
  await settle();
  KEYS.push(...gone);
  const saves = server.saves;
  await settle();
  const want = KEYS.map(k => truth[k] || 'null');
  // u only says when a check-in was last touched; two merged ones may keep the older mark
  const plain = (v, k) => { const o = JSON.parse(v); if (o && k[0] === 'h') delete o.u; return JSON.stringify(Object.entries(o || {}).sort()); };
  const same = (a, b, k) => plain(a, k) === plain(b, k);
  const bad = devices.some(d => KEYS.some((k, j) => !same(d.show(k), want[j], k)));
  if (bad || server.saves !== saves) {
    console.error('seed ' + seed + ', ' + count + ' devices' + (faults ? ', bad network' : '') + (bad ? ': wrong content' : ': still saving'));
    console.error(log.join('\n'));
    KEYS.forEach((k, j) => console.error(k + ' should be ' + want[j] + ', is ' + devices.map(d => d.show(k)).join(' | ')));
    return false;
  }
  return true;
}

(async () => {
  const trials = Number(process.argv[2]) || 300;
  let failed = 0;
  for (const [count, faults] of [[1, true], [2, false], [2, true], [3, true]]) {
    let f = 0;
    for (let s = 1; s <= trials; s++) if (!await trial(s * 7919, count, faults)) { f++; if (failed + f >= 1 && !process.argv[3]) break; }
    failed += f;
    if (process.argv[3]) console.log(count, faults, f);
    if (failed && !process.argv[3]) break;
  }
  assert.strictEqual(failed, 0, failed + ' runs ended wrong');
  console.log('sync simulation ok');
})().catch(e => { console.error(e.message); process.exit(1); });
