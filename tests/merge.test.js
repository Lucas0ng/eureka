// node tests/merge.test.js   (merge3(local, remote, base))
const assert = require('assert');
const M = require('../js/sync.js');

const base = {
  items: [{ id: 'a', text: '读书', done: false, t: 1 }],
  st: { pts: 10 },
  forest: { planted: [], migrated: true },
  daily: {
    habits: [{ id: 'h-kor', name: '多邻国韩语', time: '22:00', updatedAt: 0 }],
    checks: {}, journal: {}, plans: [], gates: [], vision: { text: '', at: 0 }, settings: { pushOn: true, seeded: true },
  },
};
const clone = (x) => JSON.parse(JSON.stringify(x));
let m;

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
assert.strictEqual(m.items[0].text, '读完一章');

// plain delete wins when other side untouched
m = M.merge3(clone(base), r3, base);
assert.strictEqual(m.items.length, 0, 'delete applied');

// a new device signs in: its untouched defaults change nothing on the server
const server = clone(base);
Object.assign(server.daily.habits[0], { time: '20:30', updatedAt: 500 });
server.daily.vision = { text: '能用韩语聊天', at: 400 };
server.daily.settings.pushOn = false;
m = M.merge3(clone(base), server, null);
assert.strictEqual(M.fingerprint(m), M.fingerprint(server), 'first sign-in leaves the server as it was');

// ... but what was really written on that device before signing in is kept
const early = clone(base);
early.daily.vision = { text: '写在新设备上', at: 900 };
early.daily.checks['2026-12-15'] = { 'h-kor': { at: 2 } };
m = M.merge3(early, server, null);
assert.strictEqual(m.daily.vision.text, '写在新设备上');
assert.strictEqual(m.daily.habits[0].time, '20:30');
assert.ok(m.daily.checks['2026-12-15']['h-kor']);

// the same day's journal written on two devices: the line from one, the mood from the other
const jl = clone(base); jl.daily.journal['2026-12-14'] = { win: '组会讲完了', at: 10 };
const jr = clone(base); jr.daily.journal['2026-12-14'] = { mood: '不错', at: 20 };
m = M.merge3(jl, jr, base);
assert.deepStrictEqual(m.daily.journal['2026-12-14'], { mood: '不错', at: 20, win: '组会讲完了' });

// both changed the same field: the later edit wins, whichever side it is on
const el = clone(base); Object.assign(el.items[0], { text: '早改的', u: 100 });
const er = clone(base); Object.assign(er.items[0], { text: '晚改的', u: 200 });
assert.strictEqual(M.merge3(el, er, base).items[0].text, '晚改的');
assert.strictEqual(M.merge3(er, el, base).items[0].text, '晚改的');

// the same check-in recorded on two devices earns one tree
const tl = clone(base); tl.daily.checks['2026-12-14'] = { 'h-kor': { at: 5 } };
tl.forest.planted = [{ id: 'old1', taskId: 'h:2026-12-14:h-kor', treeId: 'x', at: 5 }];
const tr = clone(base); tr.daily.checks['2026-12-14'] = { 'h-kor': { at: 5 } };
tr.forest.planted = [{ id: 'h:2026-12-14:h-kor', taskId: 'h:2026-12-14:h-kor', treeId: 'x', at: 9 }];
m = M.merge3(tl, tr, base);
assert.deepStrictEqual(m.forest.planted.map(p => p.id), ['old1']);

// a tree whose check-in was cancelled goes too
const orphan = clone(tl); orphan.daily.checks = {};
assert.deepStrictEqual(M.merge3(orphan, orphan, orphan).forest.planted, []);

// which base may be trusted
assert.strictEqual(M.trustedBase({ rev: 9, doc: base }, { rev: 0, doc: {} }, null), null, 'a new empty server deletes nothing');
assert.strictEqual(M.trustedBase({ rev: 9, doc: base }, { rev: 4, doc: r2 }, null), null, 'nor does an older restored one');
assert.strictEqual(M.merge3(l2, {}, M.trustedBase({ rev: 9, doc: base }, { rev: 0, doc: {} }, null)).items.length, 1);
assert.strictEqual(M.trustedBase({ rev: 9, doc: base }, { rev: 10, doc: r2 }, null), base);
// saved but the answer was lost, then cancelled here: it stays cancelled, whatever else was saved since
const log = [{ id: 'p1', changes: M.changes(base, l2) }];
const moved = clone(l2); moved.items.push({ id: 'c', text: '别处写的', done: false });
m = M.merge3(base, moved, M.trustedBase({ rev: 9, doc: base }, { rev: 11, doc: moved }, log, ['p1']));
assert.deepStrictEqual([m.daily.checks, m.items.length], [{}, 2]);
// it arrived and was cancelled on another device: gone here too
m = M.merge3(l2, base, M.trustedBase({ rev: 9, doc: base }, { rev: 11, doc: base }, log, ['p1']));
assert.deepStrictEqual(m.daily.checks, {});
// it never arrived: still to be sent
m = M.merge3(l2, base, M.trustedBase({ rev: 9, doc: base }, { rev: 11, doc: base }, log, []));
assert.ok(m.daily.checks['2026-12-14']);

// a save whose answer was lost: merging the same change again changes nothing
m = M.merge3(l2, l2, base);
assert.strictEqual(M.fingerprint(m), M.fingerprint(l2));

// key order does not count as a change
assert.strictEqual(M.fingerprint({ items: [{ id: 'a', text: 'x' }] }), M.fingerprint({ items: [{ text: 'x', id: 'a' }] }));

// round trip
assert.deepStrictEqual(M.unflatten(M.flatten(base)).daily.habits, base.daily.habits);
console.log('merge tests ok');
