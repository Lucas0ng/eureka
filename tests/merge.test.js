// node tests/merge.test.js   (merge3(local, remote, base))
const assert = require('assert');
const M = require('../js/sync.js');

const base = {
  items: [{ id: 'a', text: '读书', done: false }],
  st: { pts: 10, days: { '2026-12-1': 2 }, focus: 3 },
  forest: { planted: [], migrated: true },
  daily: { habits: [{ id: 'h-kor', name: '多邻国韩语' }], checks: {}, journal: {}, plans: [], gates: [] },
};
const clone = (x) => JSON.parse(JSON.stringify(x));

// counters merge by delta
const l = clone(base); l.st.pts = 15;
const r = clone(base); r.st.pts = 18;
let m = M.merge3(l, r, base);
assert.strictEqual(m.st.pts, 23, 'pts delta merge');

// no base: max
m = M.merge3(l, r, null);
assert.strictEqual(m.st.pts, 18, 'pts max without base');

// independent additions both kept
const l2 = clone(base); l2.daily.checks['2026-12-14'] = { 'h-kor': { at: 1 } };
const r2 = clone(base); r2.items.push({ id: 'b', text: '跑步', done: false });
m = M.merge3(l2, r2, base);
assert.ok(m.daily.checks['2026-12-14']['h-kor'], 'local check kept');
assert.strictEqual(m.items.length, 2, 'remote item kept');

// edit beats delete
const l3 = clone(base); l3.items[0].text = '读完一章';
const r3 = clone(base); r3.items = [];
m = M.merge3(l3, r3, base);
assert.strictEqual(m.items.length, 1);
assert.strictEqual(m.items[0].text, '读完一章');

// plain delete wins when other side untouched
const r4 = clone(base); r4.items = [];
m = M.merge3(clone(base), r4, base);
assert.strictEqual(m.items.length, 0, 'delete applied');

// round trip
assert.deepStrictEqual(M.unflatten(M.flatten(base)).daily.habits, base.daily.habits);
console.log('merge tests ok');
