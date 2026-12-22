// node tests/sw.test.js   Runs sw.js against a small stand-in for the browser's cache and network.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ORIGIN = 'https://eureka.test';
const abs = u => new URL(typeof u === 'string' ? u : u.url, ORIGIN + '/').href;
const bare = u => abs(u).split('?')[0];

function worker(version, stores, net) {
  const on = {};
  const open = name => {
    const m = stores[name] = stores[name] || new Map();
    return {
      addAll: async reqs => {
        for (const r of reqs) {
          assert.strictEqual(r.cache, 'reload', 'install must go past the browser cache');
          m.set(abs(r), await net(abs(r)));
        }
      },
      match: async (r, o) => o && o.ignoreSearch ? [...m].filter(([k]) => bare(k) === bare(r)).map(x => x[1])[0] : m.get(abs(r)),
    };
  };
  const self = {
    location: { origin: ORIGIN }, registration: { scope: ORIGIN + '/' }, skipWaiting() {}, clients: { claim: async () => {} },
    addEventListener: (t, f) => { on[t] = f; },
  };
  const ctx = {
    self, URL, Promise, console, fetch: r => net(abs(r)),
    Request: function (url, o) { return Object.assign({ url: abs(url) }, o); },
    Response: function (b, o) { return Object.assign({ body: b }, o); },
    caches: { open: async n => open(n), keys: async () => Object.keys(stores), delete: async n => delete stores[n] },
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../sw.js'), 'utf8').replace('eureka-dev', 'eureka-' + version), ctx);
  const run = async type => { let p; on[type]({ waitUntil: x => { p = x; } }); await p; };
  const get = async (url, mode) => {
    let p;
    on.fetch({ request: { url: abs(url), method: 'GET', mode: mode || 'no-cors' }, respondWith: x => { p = x; } });
    return p && (await p).body;
  };
  return { run, get };
}

(async () => {
  const stores = {};
  let release = 'v1';
  let online = true;
  let asked = [];
  const net = async url => {
    asked.push(url);
    if (!online) throw new TypeError('offline');
    return { body: release + ' ' + new URL(url).pathname };
  };
  const one = worker('1', stores, net);
  await one.run('install');
  await one.run('activate');

  // opens from the cache without asking the network, also from a shortcut link and with no signal
  asked = [];
  online = false;
  assert.strictEqual(await one.get('/', 'navigate'), 'v1 /');
  assert.strictEqual(await one.get('/?gate=TikTok', 'navigate'), 'v1 /');
  assert.strictEqual(await one.get('/js/app.js'), 'v1 /js/app.js');
  assert.deepStrictEqual(asked, []);
  // the server's data is never answered from the cache
  assert.strictEqual(await one.get('/api/state'), undefined);

  // a release that breaks off half way leaves the old version whole
  online = true;
  release = 'v2';
  let n = 0;
  const flaky = async url => { if (++n > 4) throw new TypeError('cut'); return net(url); };
  await assert.rejects(worker('2', stores, flaky).run('install'));
  assert.strictEqual(await one.get('/js/app.js'), 'v1 /js/app.js');

  // a complete one replaces everything at once
  const two = worker('3', stores, net);
  await two.run('install');
  await two.run('activate');
  assert.strictEqual(await two.get('/js/app.js'), 'v2 /js/app.js');
  assert.deepStrictEqual(Object.keys(stores), ['eureka-3']);
  console.log('worker tests ok');
})();
