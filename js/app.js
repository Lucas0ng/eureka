'use strict';

/* Storage contract — do not rename the original keys.
   eureka-items-v1: [{ id, text, cat:'now'|'long', done, t, m?, dt? }]
   eureka-stats-v1: { pts, days:{'Y-M-D': n}, focus, wilt? }
   eureka-forest-v1: { planted:[], migrated, focusBonus }
   eureka-session-v1: { focusId, mode:'focus'|'break', len, endAt, left? } — the running
     (endAt > 0) or paused (endAt 0, left in seconds) timer; removed on exit/finish. Not in backups.
   Backup file: { items, st, forest? } — old backups without forest still restore.
   st.wilt is no longer written; old values are left alone. */
const ITEM_KEY = 'eureka-items-v1';
const STAT_KEY = 'eureka-stats-v1';
const FOREST_KEY = 'eureka-forest-v1';
const SESSION_KEY = 'eureka-session-v1';
const ODDS = {
  normal: [['common', 58], ['rare', 27], ['epic', 12], ['legendary', 3]],
  boosted: [['common', 34], ['rare', 36], ['epic', 20], ['legendary', 10]]
};
const LEVELS = [
  { name: '新芽', icon: 'sprout' },
  { name: '小苗', icon: 'sapling' },
  { name: '小树', icon: 'tree' },
  { name: '行动派', icon: 'spark' },
  { name: '专注达人', icon: 'flame' },
  { name: '执行王', icon: 'arrow' },
  { name: 'Eureka 大师', icon: 'e' }
];
function levelMeta(l) {
  return LEVELS[Math.min(Math.max(l, 0), LEVELS.length - 1)];
}
function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'ico');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', '#i-' + name);
  svg.appendChild(use);
  return svg;
}
const RING_C = 2 * Math.PI * 46;
const DOC_TITLE = 'Eureka！灵感记事本';

const $ = id => document.getElementById(id);

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (tag === 'button') n.type = 'button';
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}

function loadRaw(key) {
  try {
    const raw = localStorage.getItem(key);
    if (raw == null || raw === '') return null;
    return JSON.parse(raw);
  } catch (e) {
    return null;
  }
}

let items = loadRaw(ITEM_KEY);
let st = loadRaw(STAT_KEY);
if (!Array.isArray(items)) items = [];
if (!st || typeof st !== 'object' || Array.isArray(st)) st = { pts: 0, days: {}, focus: 0 };

let tab = 'now';
let view = 'home';
let pickId = null;
let selM = 0;
let focusId = null;
let mode = 'focus';
let len = 25;
let left = 25 * 60;
let endAt = 0;
let tick = null;
let running = false;
let started = false;
let locked = false;
let lockY = 0;
let sheetTimer = 0;
let pendingBackup = null;

function ensureStats() {
  if (!st || typeof st !== 'object' || Array.isArray(st)) st = {};
  if (typeof st.pts !== 'number' || !isFinite(st.pts)) st.pts = 0;
  if (!st.days || typeof st.days !== 'object' || Array.isArray(st.days)) st.days = {};
  if (typeof st.focus !== 'number' || !isFinite(st.focus)) st.focus = 0;
}

function normalizeItems() {
  if (!Array.isArray(items)) items = [];
  items.forEach(i => {
    if (i && typeof i === 'object' && i.id != null) i.id = String(i.id);
  });
}

ensureStats();
normalizeItems();

/* Backup items: keep objects with string text; cat/done coerced; missing ids filled in. */
function sanitizeItems(raw) {
  let n = 0;
  return raw.filter(i => i && typeof i === 'object' && !Array.isArray(i) && typeof i.text === 'string').map(i => {
    const it = Object.assign({}, i);
    if (it.id == null || it.id === '') {
      n += 1;
      it.id = Date.now() + '' + n + Math.random();
    } else it.id = String(it.id);
    it.cat = it.cat === 'long' ? 'long' : 'now';
    it.done = it.done === true || it.done === 'true' || it.done === 1;
    return it;
  });
}

let storeWarned = false;
function store(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch (e) {
    if (!storeWarned) {
      storeWarned = true;
      setTimeout(() => toast('存不下了，先备份一下数据'), 0);
    }
    return false;
  }
}
function save() {
  store(ITEM_KEY, items);
}
function saveS() {
  store(STAT_KEY, st);
}

let forest = loadRaw(FOREST_KEY);
let pendingReveal = null;
let revealTimer = 0;
let scrollGrove = false;
let groveDirty = true;
let groveBuiltW = 0;
const TREES = window.EUREKA_TREES || [];
const TREE_BY_ID = {};
TREES.forEach(t => { TREE_BY_ID[t.id] = t; });

function ensureForest() {
  if (!forest || typeof forest !== 'object' || Array.isArray(forest)) forest = {};
  if (!Array.isArray(forest.planted)) forest.planted = [];
  if (typeof forest.focusBonus !== 'number') forest.focusBonus = 0;
}
function saveForest() {
  store(FOREST_KEY, forest);
}
function treeById(id) { return TREE_BY_ID[id] || null; }
function applyForestBackup(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.planted)) return;
  forest = {
    planted: raw.planted.filter(p => p && treeById(p.treeId)).map(p => ({
      id: String(p.id || (Date.now() + Math.random())),
      taskId: p.taskId == null ? '' : String(p.taskId),
      treeId: p.treeId,
      at: p.at || 0,
      scale: Number(p.scale) || 1,
      flip: !!p.flip,
      y: Number(p.y) || 0,
      jitter: Number(p.jitter) || 0
    })),
    migrated: true,
    focusBonus: Number(raw.focusBonus) || 0
  };
  groveDirty = true;
  saveForest();
}
function rollTier(boosted) {
  const table = boosted ? ODDS.boosted : ODDS.normal;
  let r = Math.random() * 100;
  for (let i = 0; i < table.length; i++) {
    r -= table[i][1];
    if (r < 0) return table[i][0];
  }
  return 'common';
}
function rollTree(boosted) {
  const tier = rollTier(boosted);
  const pool = TREES.filter(t => t.tier === tier);
  return pool[Math.floor(Math.random() * pool.length)] || TREES[0];
}
function makePlant(taskId, tree) {
  return {
    id: Date.now() + '' + Math.random(),
    taskId: taskId == null ? '' : String(taskId),
    treeId: tree.id,
    at: Date.now(),
    scale: Math.round((0.84 + Math.random() * 0.28) * 100) / 100,
    flip: Math.random() < 0.45,
    y: Math.floor(Math.random() * 8),
    jitter: Math.floor(Math.random() * 14) - 6
  };
}
function alreadyPlanted(taskId) {
  const id = String(taskId);
  return forest.planted.some(p => p.taskId && p.taskId === id);
}
function plantForTask(it) {
  ensureForest();
  if (!it || alreadyPlanted(it.id)) return null;
  const boosted = forest.focusBonus > 0;
  const tree = rollTree(boosted);
  if (!tree) return null;
  if (boosted) forest.focusBonus = 0;
  const planted = makePlant(it.id, tree);
  forest.planted.push(planted);
  saveForest();
  scrollGrove = true;
  groveDirty = true;
  return { tree, planted, boosted };
}
function migrateForest() {
  ensureForest();
  if (forest.migrated) return;
  const done = items.filter(i => i && i.done);
  const cap = Math.min(done.length, 24);
  for (let i = 0; i < cap; i++) {
    if (alreadyPlanted(done[i].id)) continue;
    const tree = rollTree(false);
    if (tree) forest.planted.push(makePlant(done[i].id, tree));
  }
  forest.migrated = true;
  groveDirty = true;
  saveForest();
}
/* A backup without a forest: keep only trees whose task came back, then plant for
   completed tasks the same way first launch does. */
function reconcileForest() {
  ensureForest();
  const ids = {};
  items.forEach(i => { if (i && i.id != null) ids[String(i.id)] = true; });
  forest.planted = forest.planted.filter(p => p && p.taskId && ids[p.taskId]);
  forest.migrated = false;
  migrateForest();
}
function reduceMotion() {
  return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
}
let svgUid = 0;
function renderTreeSvg(tree) {
  svgUid += 1;
  const uid = 's' + svgUid;
  let body = tree.svg || '';
  body = body.replace(/\bid="([^"]+)"/g, function (_, id) { return 'id="' + uid + id + '"'; });
  body = body.replace(/url\(#([^)]+)\)/g, function (_, id) { return 'url(#' + uid + id + ')'; });
  const holder = document.createElement('template');
  holder.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="' + (tree.vb || '0 0 80 104') + '" aria-hidden="true">' + body + '</svg>';
  return holder.content.firstElementChild;
}
const GROVE_H = 352;
const ISLE_CAP = 12;
/* Depth rows on the grass ellipse: v is -1 at the back rim, +1 at the front rim. */
const ISLE_ROWS = [
  { v: -0.62, s: 0.54 },
  { v: -0.22, s: 0.6 },
  { v: 0.2, s: 0.66 },
  { v: 0.58, s: 0.72 }
];
/* Twelve hand-tuned slots [u, row] in planting order; u is -1..1 across the grass.
   The middle fills first so a young island looks centred; rows alternate their columns
   so neighbouring trunks never share a spot. */
const ISLE_SLOTS = [
  [0.02, 2], [-0.2, 1], [0.24, 1], [-0.44, 2], [0.48, 2], [0.06, 0],
  [-0.22, 3], [0.26, 3], [-0.66, 1], [0.68, 1], [-0.34, 0], [0.44, 0]
];
const TIER_SCALE = { common: 0.98, rare: 1, epic: 1.03, legendary: 1.06 };
function clampN(n, lo, hi) { return Math.min(hi, Math.max(lo, n)); }
function isleGeom(w, h) {
  const rx = Math.max(120, w * 0.44);
  const ry = h * 0.2;
  const cy = h * 0.66;
  return { cx: w / 2, cy: cy, rx: rx, ry: ry, gx: w / 2, gy: cy - 4, grx: rx * 0.95, gry: ry - 1 };
}
/* Where plant i (0-based within its island) stands. Per-plant jitter/y/scale only nudge it,
   and the point is pulled back inside 0.84 of the grass radius so trunks never leave the grass. */
function isleSpot(p, i, g) {
  const slot = ISLE_SLOTS[i % ISLE_CAP];
  const row = ISLE_ROWS[slot[1]];
  const spec = treeById(p.treeId);
  let u = slot[0] + clampN(Number(p.jitter) || 0, -7, 7) * 0.005;
  let v = row.v + (clampN(Number(p.y) || 0, 0, 7) - 3.5) * 0.01;
  const r = Math.sqrt(u * u + v * v);
  if (r > 0.84) { u *= 0.84 / r; v *= 0.84 / r; }
  const tierS = spec ? (TIER_SCALE[spec.tier] || 1) : 1;
  const plantScale = 1 + (clampN(Number(p.scale) || 1, 0.8, 1.2) - 1) * 0.28;
  return {
    x: g.gx + u * g.grx,
    y: g.gy + v * g.gry,
    scale: clampN(row.s * plantScale * tierS, 0.5, 0.82),
    z: 10 + Math.round((v + 1) * 40),
    flip: !!p.flip
  };
}
function isleFlower(x, y, color) {
  return '<g transform="translate(' + x.toFixed(1) + ' ' + y.toFixed(1) + ')">' +
    '<path d="M0 11 V1" stroke="var(--isle-reed)" stroke-width="1.1" fill="none"/>' +
    '<circle cx="0" cy="0" r="2.3" fill="' + color + '"/>' +
    '<circle cx="-2.3" cy="1.1" r="1.7" fill="' + color + '"/>' +
    '<circle cx="2.3" cy="1.1" r="1.7" fill="' + color + '"/>' +
    '<circle cx="0" cy="2.2" r="1.5" fill="' + color + '"/>' +
    '<circle cx="0" cy=".4" r=".8" fill="#fffaf0"/>' +
    '</g>';
}
function isleMushroom(x, y, s) {
  return '<g transform="translate(' + x.toFixed(1) + ' ' + y.toFixed(1) + ') scale(' + s + ')">' +
    '<rect x="-1.3" y="0" width="2.6" height="6" rx="1" fill="#f4efe6"/>' +
    '<ellipse cx="0" cy="0" rx="6.2" ry="3.5" fill="#e4c8bc"/>' +
    '<ellipse cx="0" cy="-.7" rx="6" ry="3.1" fill="#f7f3ea"/>' +
    '<circle cx="-2.1" cy="-1" r=".8" fill="#d25a52"/>' +
    '<circle cx="1.5" cy="-.3" r=".55" fill="#d25a52"/>' +
    '<ellipse cx="-1.8" cy="-1.8" rx="2" ry=".7" fill="#fff" opacity=".6"/>' +
    '</g>';
}
/* One island drawn at exactly one page width. anchors: x of this island's trunks, so
   small flowers/stones/mushrooms stay out from under them. */
function buildIsland(w, h, anchors, empty) {
  const g = isleGeom(w, h);
  const cx = g.cx;
  const cy = g.cy;
  const rx = g.rx;
  const ry = g.ry;
  svgUid += 1;
  const shadeId = 'cliffShade' + svgUid;
  const parts = [];
  parts.push('<defs><linearGradient id="' + shadeId + '" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="var(--isle-sand)"/><stop offset=".4" stop-color="var(--isle-cliff)"/><stop offset="1" stop-color="var(--isle-cliff-deep)"/></linearGradient></defs>');
  parts.push('<ellipse cx="' + cx + '" cy="' + (cy + ry * 0.85) + '" rx="' + (rx * 0.78) + '" ry="' + (ry * 0.34) + '" fill="var(--isle-reflect)" opacity=".9"/>');
  parts.push('<ellipse cx="' + (w * 0.36) + '" cy="' + (h * 0.9) + '" rx="' + Math.min(78, w * 0.18) + '" ry="6" fill="var(--isle-mist)"/>');
  parts.push('<ellipse cx="' + (w * 0.62) + '" cy="' + (h * 0.935) + '" rx="' + Math.min(96, w * 0.22) + '" ry="5" fill="var(--isle-mist)" opacity=".75"/>');
  parts.push('<ellipse cx="' + cx + '" cy="' + (cy + 22) + '" rx="' + (rx * 0.86) + '" ry="' + (ry * 0.5) + '" fill="var(--isle-shadow)"/>');
  parts.push('<ellipse cx="' + cx + '" cy="' + (cy + 18) + '" rx="' + (rx * 1.02) + '" ry="' + (ry + 16) + '" fill="url(#' + shadeId + ')"/>');
  const lip = cy + ry - 6;
  const rootN = 6;
  for (let i = 0; i < rootN; i++) {
    const x = w * (0.14 + (0.72 * i) / Math.max(1, rootN - 1));
    const drop = 16 + (i % 3) * 6;
    const lean = i % 2 ? 5 : -4;
    parts.push('<path d="M' + x.toFixed(1) + ' ' + lip.toFixed(1) + ' q ' + lean + ' ' + (drop * 0.55).toFixed(1) + ' ' + (lean * 0.45).toFixed(1) + ' ' + drop + '" fill="none" stroke="var(--isle-root)" stroke-width="1.45" stroke-linecap="round"/>');
    if (i % 2 === 0) {
      parts.push('<path d="M' + (x + 7).toFixed(1) + ' ' + (lip + 1).toFixed(1) + ' q 2 7 -1 13" fill="none" stroke="var(--isle-moss)" stroke-width="2.4" stroke-linecap="round" opacity=".8"/>');
    }
  }
  const rockN = 4;
  for (let i = 0; i < rockN; i++) {
    const x = w * (0.18 + (0.64 * i) / Math.max(1, rockN - 1));
    const y = cy + ry + 8 + (i % 2) * 5;
    const r = 3.4 + (i % 3) * 1.1;
    parts.push('<ellipse cx="' + x.toFixed(1) + '" cy="' + y.toFixed(1) + '" rx="' + r.toFixed(1) + '" ry="' + (r * 0.55).toFixed(1) + '" fill="var(--isle-stone)"/>');
    parts.push('<ellipse cx="' + (x - 1).toFixed(1) + '" cy="' + (y - 1).toFixed(1) + '" rx="' + (r * 0.4).toFixed(1) + '" ry="' + (r * 0.18).toFixed(1) + '" fill="#fff" opacity=".28"/>');
  }
  parts.push('<ellipse cx="' + cx + '" cy="' + (cy + 4) + '" rx="' + (rx * 0.985) + '" ry="' + (ry + 2) + '" fill="var(--isle-sand)"/>');
  parts.push('<ellipse cx="' + cx + '" cy="' + (cy - 4) + '" rx="' + (rx * 0.95) + '" ry="' + (ry - 1) + '" fill="var(--isle-grass)"/>');
  parts.push('<ellipse cx="' + cx + '" cy="' + (cy + 8) + '" rx="' + (rx * 0.72) + '" ry="' + (ry * 0.48) + '" fill="var(--isle-grass-deep)" opacity=".28"/>');
  parts.push('<ellipse cx="' + (w * 0.32) + '" cy="' + (cy - ry * 0.22) + '" rx="' + (Math.min(rx * 0.28, 78)) + '" ry="' + (ry * 0.36) + '" fill="var(--isle-hill)" opacity=".9"/>');
  parts.push('<ellipse cx="' + (w * 0.6) + '" cy="' + (cy - ry * 0.28) + '" rx="' + (Math.min(rx * 0.24, 70)) + '" ry="' + (ry * 0.3) + '" fill="var(--isle-grass-hi)" opacity=".55"/>');
  parts.push('<ellipse cx="' + (w * 0.46) + '" cy="' + (cy - ry * 0.02) + '" rx="' + (Math.min(rx * 0.16, 48)) + '" ry="' + (ry * 0.2) + '" fill="var(--isle-grass-deep)" opacity=".18"/>');
  const py = h - 102;
  const path = 'M ' + (w * 0.1) + ' ' + (py + 10) +
    ' C ' + (w * 0.26) + ' ' + (py - 26) + ', ' + (w * 0.4) + ' ' + (py + 20) + ', ' + (w * 0.56) + ' ' + (py - 4) +
    ' S ' + (w * 0.8) + ' ' + (py + 14) + ', ' + (w * 0.9) + ' ' + (py - 16);
  parts.push('<path d="' + path + '" fill="none" stroke="var(--isle-path-edge)" stroke-width="12" stroke-linecap="round"/>');
  parts.push('<path d="' + path + '" fill="none" stroke="var(--isle-path)" stroke-width="7.5" stroke-linecap="round"/>');
  for (let x = w * 0.14; x < w * 0.88; x += 16) {
    const y = cy + ry * 0.62 + ((Math.round(x) * 5) % 8);
    parts.push('<path d="M' + x.toFixed(0) + ' ' + y.toFixed(0) + ' q1.4 -10 .2 -14" stroke="var(--isle-grass-hi)" stroke-width="1.2" fill="none" stroke-linecap="round" opacity=".8"/>');
  }
  function clear(x) {
    if (empty) return true;
    return !anchors.some(a => Math.abs(a - x) < 20);
  }
  [[w * 0.07, cy + 4], [w * 0.94, cy + 8]].forEach(p => {
    const x = p[0];
    const y = p[1];
    parts.push('<g fill="none" stroke="var(--isle-reed)" stroke-width="1.25" stroke-linecap="round">' +
      '<path d="M' + x.toFixed(1) + ' ' + y.toFixed(1) + ' c-1 -12 2 -18 0 -24"/>' +
      '<path d="M' + x.toFixed(1) + ' ' + y.toFixed(1) + ' c4 -9 8 -14 5 -20"/>' +
      '<path d="M' + (x + 3).toFixed(1) + ' ' + y.toFixed(1) + ' c-5 -8 -6 -15 -2 -20"/>' +
      '</g>');
  });
  [[0.2, 0.915], [0.5, 0.945], [0.78, 0.92]].forEach((p, i) => {
    const x = w * p[0];
    const y = h * p[1];
    parts.push('<ellipse cx="' + x.toFixed(1) + '" cy="' + y.toFixed(1) + '" rx="' + (8 + i) + '" ry="3.1" fill="var(--isle-lily)"/>');
    parts.push('<path d="M' + (x - 5).toFixed(1) + ' ' + y.toFixed(1) + ' L' + x.toFixed(1) + ' ' + (y - 1).toFixed(1) + ' L' + (x + 6).toFixed(1) + ' ' + y.toFixed(1) + '" fill="none" stroke="#e7f3ea" stroke-width=".8" opacity=".7"/>');
  });
  [[0.18, 6], [0.41, 3.4], [0.77, 4.6]].forEach(s => {
    const x = w * s[0];
    if (!clear(x)) return;
    const y = cy + ry * 0.15;
    parts.push('<ellipse cx="' + x.toFixed(1) + '" cy="' + y.toFixed(1) + '" rx="' + s[1] + '" ry="' + (s[1] * 0.62) + '" fill="var(--isle-stone)"/>');
    parts.push('<ellipse cx="' + (x - 1).toFixed(1) + '" cy="' + (y - 1).toFixed(1) + '" rx="' + (s[1] * 0.4) + '" ry="' + (s[1] * 0.18) + '" fill="#fff" opacity=".3"/>');
  });
  const colors = ['#e7a0b4', '#f0d060', '#fffaf0', '#e07a62', '#d5e4f6', '#f3b6c8', '#f7e7a4'];
  [0.15, 0.24, 0.36, 0.47, 0.63, 0.74, 0.86].forEach((fx, i) => {
    const x = w * fx;
    if (!clear(x)) return;
    parts.push(isleFlower(x, py + (i % 2 ? 14 : -6), colors[i % colors.length]));
  });
  [[0.21, 0.95], [0.52, 0.8], [0.7, 1]].forEach(m => {
    const x = w * m[0];
    if (!clear(x)) return;
    parts.push(isleMushroom(x, py + 8, m[1]));
  });
  const ly = py + 2;
  parts.push('<g transform="translate(34 ' + ly.toFixed(1) + ')">' +
    '<circle class="lantern-glow" cx="0" cy="-20" r="10" fill="var(--isle-lantern)"/>' +
    '<rect x="-1.1" y="-8" width="2.2" height="20" rx="1" fill="var(--isle-wood)"/>' +
    '<path d="M-6.2 -26 h12.4 l-2.2 12 h-8 z" fill="var(--isle-wood)"/>' +
    '<rect x="-4" y="-24" width="8" height="8" rx="1.2" fill="var(--isle-lantern)"/>' +
    '<path d="M-4 -20 h8 M0 -24 v8" stroke="var(--isle-wood)" stroke-width=".6" opacity=".55"/>' +
    '</g>');
  const benchX = Math.max(86, w - 64);
  parts.push('<g transform="translate(' + benchX.toFixed(1) + ' ' + (ly + 10).toFixed(1) + ')" stroke-linecap="round">' +
    '<path d="M4 14 V6 M22 14 V6" stroke="var(--isle-wood)" stroke-width="2.1"/>' +
    '<path d="M0 6 H28" stroke="var(--isle-wood-hi)" stroke-width="3.4"/>' +
    '<path d="M5 6 V-4 H23 V6" fill="var(--isle-wood)" stroke="var(--isle-wood)" stroke-width="1.3"/>' +
    '<path d="M5 -4 H23" stroke="var(--isle-wood-hi)" stroke-width="1.2"/>' +
    '</g>');
  if (empty) {
    const sx = w * 0.52;
    const sy = py + 2;
    parts.push('<ellipse cx="' + sx.toFixed(1) + '" cy="' + sy.toFixed(1) + '" rx="24" ry="8.5" fill="var(--isle-soil)"/>');
    parts.push('<ellipse cx="' + sx.toFixed(1) + '" cy="' + (sy - 1.5).toFixed(1) + '" rx="15" ry="5" fill="var(--isle-soil-hi)"/>');
    parts.push('<ellipse cx="' + sx.toFixed(1) + '" cy="' + (sy - 3).toFixed(1) + '" rx="3.3" ry="2.2" fill="#6b3e22"/>');
    parts.push('<ellipse cx="' + (sx - 1).toFixed(1) + '" cy="' + (sy - 3.6).toFixed(1) + '" rx="1.1" ry=".6" fill="#f3e6d0"/>');
  }
  const holder = document.createElement('template');
  holder.innerHTML = '<svg class="isle" viewBox="0 0 ' + w + ' ' + h + '" aria-hidden="true">' + parts.join('') + '</svg>';
  return holder.content.firstElementChild;
}
function renderGroveStats() {
  const counts = { common: 0, rare: 0, epic: 0, legendary: 0 };
  const owned = {};
  forest.planted.forEach(p => {
    owned[p.treeId] = (owned[p.treeId] || 0) + 1;
    const spec = treeById(p.treeId);
    if (spec && Object.prototype.hasOwnProperty.call(counts, spec.tier)) counts[spec.tier] += 1;
  });
  const kinds = Object.keys(owned).length;
  $('groveCount').textContent = String(forest.planted.length);
  $('codexFrac').textContent = kinds + '/30';
  $('codexFill').style.width = (kinds / 30 * 100) + '%';
  const chips = $('rarityChips');
  chips.replaceChildren();
  ['common', 'rare', 'epic', 'legendary'].forEach(tier => {
    const chip = el('span', 'rchip tier-' + tier + (counts[tier] ? '' : ' is-zero'));
    const dot = document.createElement('i');
    chip.appendChild(dot);
    chip.appendChild(document.createTextNode(' ' + (window.EUREKA_TIER_NAME[tier] || tier) + ' ' + counts[tier]));
    chips.appendChild(chip);
  });
}
function groveTreeNode(p, spot) {
  const spec = treeById(p.treeId);
  const node = document.createElement('button');
  node.type = 'button';
  node.className = 'grove-tree tier-' + spec.tier;
  node.dataset.pid = p.id;
  node.setAttribute('aria-label', spec.name + '，' + (window.EUREKA_TIER_NAME[spec.tier] || '') + '，' + (window.EUREKA_STYLE_NAME[spec.style] || ''));
  node.style.left = (spot.x - 37).toFixed(1) + 'px';
  node.style.bottom = (GROVE_H - spot.y - 5 * spot.scale).toFixed(1) + 'px';
  node.style.zIndex = String(spot.z);
  node.style.transform = 'scale(' + (spot.flip ? -spot.scale : spot.scale) + ',' + spot.scale + ')';
  const pit = document.createElement('i');
  pit.className = 'pit';
  pit.setAttribute('aria-hidden', 'true');
  const contact = document.createElement('i');
  contact.className = 'contact';
  contact.setAttribute('aria-hidden', 'true');
  const sway = document.createElement('span');
  sway.className = 'sway';
  sway.appendChild(renderTreeSvg(spec));
  node.appendChild(contact);
  node.appendChild(pit);
  node.appendChild(sway);
  return node;
}
function grovePage() {
  const world = $('groveWorld');
  const w = world.clientWidth;
  return w ? Math.round(world.scrollLeft / w) : 0;
}
function syncGrovePager() {
  const world = $('groveWorld');
  const total = world.children.length;
  const pager = $('grovePager');
  pager.hidden = total < 2;
  if (total < 2) return;
  const idx = Math.min(total - 1, grovePage());
  if (pager.dataset.idx === String(idx) && pager.dataset.total === String(total)) return;
  pager.dataset.idx = String(idx);
  pager.dataset.total = String(total);
  $('grovePageLabel').textContent = '第 ' + (idx + 1) + ' 座岛 · 共 ' + total + ' 座';
  $('groveDots').querySelectorAll('button').forEach((b, i) => {
    if (i === idx) b.setAttribute('aria-current', 'true');
    else b.removeAttribute('aria-current');
  });
}
function showGrovePage(idx, smooth) {
  const world = $('groveWorld');
  const left = idx * world.clientWidth;
  if (smooth && !reduceMotion() && world.scrollTo) world.scrollTo({ left: left, behavior: 'smooth' });
  else world.scrollLeft = left;
  syncGrovePager();
}
/* Build only while the stats view is on screen; plant/migrate/restore and width changes mark it stale. */
function maybeRenderGrove() {
  if (view !== 'stats') return;
  const w = $('groveWorld').clientWidth;
  if (!w) return;
  if (groveDirty) renderGrove(false);
  else if (w !== groveBuiltW) renderGrove(true);
}
function renderGrove(keepPage) {
  ensureForest();
  const world = $('groveWorld');
  const w = world.clientWidth || 309;
  const prevPage = keepPage ? grovePage() : -1;
  const plants = forest.planted.filter(p => treeById(p.treeId));
  const g = isleGeom(w, GROVE_H);
  const justId = scrollGrove && plants.length ? plants[plants.length - 1].id : '';
  const pageCount = Math.max(1, Math.ceil(plants.length / ISLE_CAP));
  const pages = [];
  for (let n = 0; n < pageCount; n++) {
    const group = plants.slice(n * ISLE_CAP, (n + 1) * ISLE_CAP);
    const spots = group.map((p, i) => isleSpot(p, i, g));
    const page = el('div', 'isle-page');
    page.setAttribute('role', 'group');
    page.setAttribute('aria-label', '第 ' + (n + 1) + ' 座岛');
    page.appendChild(buildIsland(w, GROVE_H, spots.map(s => s.x), !group.length));
    if (!group.length) {
      const empty = el('div', 'grove-empty');
      empty.appendChild(el('p', null, '完成一件事，这里会长出第一棵树。'));
      page.appendChild(empty);
    }
    group.forEach((p, i) => {
      const node = groveTreeNode(p, spots[i]);
      if (p.id === justId && !reduceMotion()) node.classList.add('just-planted');
      page.appendChild(node);
    });
    pages.push(page);
  }
  world.replaceChildren.apply(world, pages);
  const dots = $('groveDots');
  dots.replaceChildren();
  for (let n = 0; n < pageCount; n++) {
    const dot = el('button', 'grove-dot');
    dot.dataset.page = String(n);
    dot.setAttribute('aria-label', '第 ' + (n + 1) + ' 座岛');
    dots.appendChild(dot);
  }
  $('grovePager').dataset.idx = '';
  groveDirty = false;
  groveBuiltW = w;
  scrollGrove = false;
  showGrovePage(prevPage >= 0 ? Math.min(prevPage, pageCount - 1) : pageCount - 1, false);
}
function renderCodex() {
  ensureForest();
  const owned = {};
  forest.planted.forEach(p => { owned[p.treeId] = (owned[p.treeId] || 0) + 1; });
  const found = Object.keys(owned).length;
  $('codexNote').textContent = '已发现 ' + found + '/30。普通 58% · 稀有 27% · 史诗 12% · 传说 3%。专注结束后，下一棵更容易出稀有。';
  if ($('codexPageFrac')) {
    $('codexPageFrac').textContent = found + '/30';
    $('codexPageFill').style.width = (found / 30 * 100) + '%';
  }
  const box = $('codexGrid');
  box.replaceChildren();
  ['common', 'rare', 'epic', 'legendary'].forEach(tierId => {
    const list = TREES.filter(t => t.tier === tierId);
    if (!list.length) return;
    const tierName = window.EUREKA_TIER_NAME[tierId] || tierId;
    const group = el('section', 'codex-group tier-' + tierId);
    const head = el('h3', 'codex-head');
    head.appendChild(el('span', 'codex-head-name', tierName));
    head.appendChild(el('span', 'codex-head-frac', list.filter(t => owned[t.id]).length + '/' + list.length));
    group.appendChild(head);
    const grid = el('div', 'codex-grid');
    list.forEach(tree => {
      const count = owned[tree.id] || 0;
      const card = el('div', 'codex-card' + (count ? '' : ' locked'));
      card.dataset.tier = tree.tier;
      const art = el('div', 'art');
      art.appendChild(renderTreeSvg(tree));
      card.appendChild(art);
      card.appendChild(el('div', 'nm', count ? tree.name : '???'));
      card.appendChild(el('span', 'tier tier-' + tree.tier, tierName));
      const styleName = count ? (window.EUREKA_STYLE_NAME[tree.style] || '') : '';
      card.appendChild(el('div', 'subline', (styleName ? styleName + ' · ' : '') + '拥有 ' + count));
      grid.appendChild(card);
    });
    group.appendChild(grid);
    box.appendChild(group);
  });
}
function openCodex() {
  renderCodex();
  $('codex').hidden = false;
  lockBody();
}
function closeCodex() {
  $('codex').hidden = true;
  unlockBody();
}
function closeReveal() {
  clearTimeout(revealTimer);
  $('reveal').hidden = true;
  unlockBody();
}
function fillBurst(tier) {
  const box = $('revealBurst');
  if (!box) return;
  box.replaceChildren();
  if (tier !== 'epic' && tier !== 'legendary') return;
  const n = tier === 'legendary' ? 16 : 11;
  const gold = tier === 'legendary';
  for (let i = 0; i < n; i++) {
    const bit = document.createElement('i');
    const ang = (i / n) * Math.PI * 2;
    const dist = 36 + (i % 4) * 14;
    bit.style.setProperty('--dx', (Math.cos(ang) * dist).toFixed(1) + 'px');
    bit.style.setProperty('--dy', (Math.sin(ang) * dist * 0.7).toFixed(1) + 'px');
    bit.style.background = gold ? (i % 3 === 0 ? '#fffaf0' : '#f0d060') : (i % 2 ? '#fff' : '#e7d0f6');
    bit.style.animationDelay = (1.12 + (i % 5) * 0.035) + 's';
    if (i % 3 === 0) bit.style.borderRadius = '1px';
    box.appendChild(bit);
  }
}
function openReveal(info) {
  if (!info || !info.tree) return;
  const tree = info.tree;
  const card = $('revealCard');
  const ceremony = !reduceMotion();
  const epic = tree.tier === 'epic' || tree.tier === 'legendary';
  card.className = 'reveal-card tier-' + tree.tier + (ceremony ? ' is-ceremony' : '') + (epic && ceremony ? ' has-burst' : '');
  $('revealKicker').textContent = (info.label ? info.label + ' · ' : info.boosted ? '专注加成 · ' : '') + (tree.tier === 'common' ? '种下了一棵树' : '新的树！');
  const art = $('revealArt');
  art.replaceChildren(renderTreeSvg(tree));
  fillBurst(tree.tier);
  $('revealName').textContent = tree.name;
  $('revealMeta').textContent = (window.EUREKA_TIER_NAME[tree.tier] || '') + ' · ' + (window.EUREKA_STYLE_NAME[tree.style] || '');
  $('reveal').hidden = false;
  lockBody();
  clearTimeout(revealTimer);
  if (!epic) revealTimer = setTimeout(closeReveal, (tree.tier === 'rare' ? 2400 : 1700) + (ceremony ? 1100 : 0));
  if (tree.tier === 'legendary') vibrate([80, 40, 120]);
  else if (tree.tier !== 'common') vibrate(40);
}
function formatPlanted(at) {
  const d = new Date(at);
  if (!at || isNaN(d.getTime())) return '';
  return (d.getMonth() + 1) + '月' + d.getDate() + '日种下';
}
function openTreeCard(plantId) {
  ensureForest();
  const planted = forest.planted.find(p => p.id === plantId);
  if (!planted) return;
  const tree = treeById(planted.treeId);
  if (!tree) return;
  const owned = forest.planted.filter(p => p.treeId === tree.id).length;
  const task = items.find(i => i && String(i.id) === String(planted.taskId));
  $('treeSheet').className = 'tree-sheet tier-' + tree.tier;
  $('treeSheetArt').replaceChildren(renderTreeSvg(tree));
  const tier = $('treeSheetTier');
  tier.className = 'tier tier-' + tree.tier;
  tier.textContent = window.EUREKA_TIER_NAME[tree.tier] || tree.tier;
  $('treeSheetStyle').textContent = window.EUREKA_STYLE_NAME[tree.style] || '';
  $('treeSheetName').textContent = tree.name;
  const bits = [];
  if (task && textOf(task)) bits.push('来自「' + textOf(task) + '」');
  const when = formatPlanted(planted.at);
  if (when) bits.push(when);
  bits.push('这种树有 ' + owned + ' 棵');
  $('treeSheetFrom').textContent = bits.join(' · ');
  $('treeCard').hidden = false;
  lockBody();
  $('treeSheetClose').focus();
}
function closeTreeCard() {
  if ($('treeCard').hidden) return;
  $('treeCard').hidden = true;
  unlockBody();
}
function queueReveal(info) {
  if (!info) return;
  if ($('focus').classList.contains('show')) pendingReveal = info;
  else openReveal(info);
}
function grantFocusBonus() {
  ensureForest();
  forest.focusBonus = 1;
  saveForest();
}

function textOf(i) {
  return i && typeof i.text === 'string' ? i.text : '';
}
function pad(n) { return String(n).padStart(2, '0'); }
function dkey(d) {
  d = d || new Date();
  return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
}
function dk(d) {
  const x = new Date(d);
  return x.getFullYear() + '-' + pad(x.getMonth() + 1) + '-' + pad(x.getDate());
}
function openCat(cat) {
  return items.filter(i => i && !i.done && i.cat === cat);
}
function level(p) {
  let l = 0, need = 50, acc = 0;
  while (p >= acc + need) { acc += need; l++; need = Math.round(need * 1.5); }
  return { l, acc, need };
}
function streak() {
  let n = 0;
  const d = new Date();
  if (!st.days[dkey(d)]) d.setDate(d.getDate() - 1);
  while (st.days[dkey(d)]) { n++; d.setDate(d.getDate() - 1); }
  return n;
}
function vibrate(pattern) {
  if (!navigator.vibrate) return;
  if (navigator.userActivation && !navigator.userActivation.hasBeenActive) return;
  navigator.vibrate(pattern);
}
function fmt(s) {
  s = Math.max(0, s | 0);
  return pad(Math.floor(s / 60)) + ':' + pad(s % 60);
}
function mLabel(m) {
  if (!m) return '';
  if (m >= 60) return '1 小时+';
  return m + ' 分钟';
}
function durationFor(item) {
  const m = item && Number(item.m);
  if (m && m <= 5) return 5;
  if (m && m <= 15) return 15;
  return 25;
}
function toast(m) {
  const t = $('toast');
  t.replaceChildren(document.createTextNode(m));
  t.classList.remove('act');
  t.classList.add('show');
  clearTimeout(t._h);
  t._h = setTimeout(() => t.classList.remove('show'), 1800);
}
function toastAct(m, fn) {
  const t = $('toast');
  t.replaceChildren(document.createTextNode(m));
  const b = el('button', null, '撤销');
  b.addEventListener('click', () => { fn(); t.classList.remove('show', 'act'); });
  t.appendChild(b);
  t.classList.add('show', 'act');
  clearTimeout(t._h);
  t._h = setTimeout(() => t.classList.remove('show', 'act'), 4000);
}
function confetti() {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const colors = ['#2C7A5E', '#C47A45', '#E3C27A', '#67A88C', '#D08A62'];
  for (let i = 0; i < 22; i++) {
    const c = document.createElement('i');
    c.className = 'confetti';
    c.style.left = (Math.random() * 100) + '%';
    c.style.background = colors[i % colors.length];
    c.style.animationDelay = (Math.random() * 0.2) + 's';
    c.style.width = (5 + Math.random() * 5) + 'px';
    c.style.height = (8 + Math.random() * 6) + 'px';
    document.body.appendChild(c);
    setTimeout(() => c.remove(), 1600);
  }
}
/* at: the item's completion time (dt). The day counter of that day moves, not always today's. */
function award(n, why, at) {
  const before = level(st.pts).l;
  st.pts = Math.max(0, st.pts + n);
  if (n > 0) {
    const k = dkey(at ? new Date(at) : new Date());
    st.days[k] = (Number(st.days[k]) || 0) + 1;
  }
  saveS();
  const after = level(st.pts).l;
  if (after > before) {
    toast('升级了！' + levelMeta(after).name);
    vibrate(200);
  } else if (n > 0) toast('+' + n + ' 分' + (why ? ' ' + why : ''));
}
function unaward(n, at) {
  st.pts = Math.max(0, st.pts - n);
  if (at) {
    const k = dkey(new Date(at));
    const rest = (Number(st.days[k]) || 0) - 1;
    if (rest > 0) st.days[k] = rest;
    else delete st.days[k];
  }
  saveS();
}

function lockBody() {
  if (locked) return;
  locked = true;
  lockY = window.scrollY || 0;
  document.body.style.top = '-' + lockY + 'px';
  document.body.classList.add('lock');
}
function unlockBody() {
  if ($('focus').classList.contains('show')) return;
  if (!$('sheet').hidden && $('sheet').classList.contains('show')) return;
  if ($('codex') && !$('codex').hidden) return;
  if ($('reveal') && !$('reveal').hidden) return;
  if ($('treeCard') && !$('treeCard').hidden) return;
  if ($('gate') && !$('gate').hidden) return;
  if (!locked) return;
  locked = false;
  document.body.classList.remove('lock');
  document.body.style.top = '';
  window.scrollTo(0, lockY);
}

function setView(next) {
  view = next;
  $('viewHome').hidden = next !== 'home';
  $('viewStats').hidden = next !== 'stats';
  $('viewNotes').hidden = next !== 'notes';
  document.querySelectorAll('.tabbar button').forEach(b => {
    const on = b.dataset.view === next;
    b.classList.toggle('on', on);
    if (on) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
  if (!locked) window.scrollTo(0, 0);
  if (next === 'stats') maybeRenderGrove();
}

function choose() {
  const pool = openCat('now').length ? openCat('now') : openCat('long');
  if (!pool.length) { pickId = null; return { empty: true, same: false }; }
  const others = pool.filter(i => i.id !== pickId);
  const src = others.length ? others : pool;
  const p = src[Math.floor(Math.random() * src.length)];
  const same = p.id === pickId;
  pickId = p.id;
  return { empty: false, same };
}

function homeSub() {
  if (!items.length) return '冒出念头先记下，再回到手头的事';
  if (openCat('now').length) return '先做一件，其余的先放着';
  if (openCat('long').length) return '长期的事，可以先拆成 5 分钟';
  return '今天先到这里。新的念头，随时记下来';
}
function renderPill() {
  const s = streak();
  const pill = $('pill');
  pill.replaceChildren();
  if (s > 0) {
    pill.appendChild(icon('flame'));
    pill.appendChild(document.createTextNode(String(s)));
  } else {
    pill.textContent = 'Lv.' + (level(st.pts).l + 1);
  }
}

function renderStats() {
  const L = level(st.pts);
  const meta = levelMeta(L.l);
  const lv = $('lv');
  lv.replaceChildren(document.createTextNode('Lv.' + (L.l + 1) + ' '), icon(meta.icon), document.createTextNode(' ' + meta.name));
  $('pts').textContent = st.pts + ' 分';
  const pct = Math.max(0, Math.min(100, ((st.pts - L.acc) / L.need) * 100));
  $('barFill').style.width = pct + '%';
  $('toNext').textContent = '再得 ' + (L.acc + L.need - st.pts) + ' 分升级';
  $('nToday').textContent = st.days[dkey()] || 0;
  $('nFocus').textContent = st.focus || 0;
  ensureForest();
  renderGroveStats();
  maybeRenderGrove();

  const done = items.filter(i => i && i.done).length;
  const dl = items.filter(i => i && i.done && i.cat === 'long').length;
  const badges = [
    ['spark', '第一条念头', items.length >= 1],
    ['check', '完成第一件', done >= 1],
    ['ten', '完成 10 件', done >= 10],
    ['tree', '完成长期目标', dl >= 1],
    ['timer', '第一次专注', (st.focus || 0) >= 1],
    ['timer-check', '专注 10 次', (st.focus || 0) >= 10],
    ['flame', '连续 3 天', streak() >= 3],
    ['crown', '连续 7 天', streak() >= 7]
  ];
  const box = $('badges');
  box.replaceChildren();
  badges.forEach(([glyph, name, got]) => {
    const b = el('span', 'badge' + (got ? ' got' : ''));
    b.append(icon(glyph), document.createTextNode(name));
    box.appendChild(b);
  });
}

function renderHome() {
  if (!items.some(i => i && i.id === pickId && !i.done)) choose();
  const p = items.find(i => i && i.id === pickId && !i.done);
  $('homeSub').textContent = homeSub();
  renderPill();
  const s = streak();
  $('pill').setAttribute('aria-label', s > 0 ? '连续 ' + s + ' 天，查看进度' : '查看进度');
  const pool = openCat('now').length ? openCat('now') : openCat('long');
  $('heroTop').hidden = !p;
  $('pickShuffle').hidden = !p || pool.length < 2;
  $('pickBody').hidden = !p;
  $('pickEmpty').hidden = !!p;
  if (!p) return;
  $('pickText').textContent = textOf(p);
  const bits = [];
  if (p.m) bits.push(p.m >= 60 ? '大约 1 小时以上' : '大约 ' + p.m + ' 分钟');
  bits.push(p.cat === 'long' ? '长期想做' : '立刻去做');
  $('pickMeta').textContent = bits.join(' · ');
  $('pickSplit').hidden = p.cat !== 'long';
}

function renderTabs() {
  const map = {
    now: ['立刻去做', openCat('now').length],
    long: ['长期想做', openCat('long').length],
    hist: ['已完成', items.filter(i => i && i.done).length]
  };
  $('segs').querySelectorAll('button').forEach(b => {
    const pair = map[b.dataset.tab];
    const on = b.dataset.tab === tab;
    b.classList.toggle('on', on);
    b.setAttribute('aria-selected', on ? 'true' : 'false');
    b.replaceChildren(document.createTextNode(pair[0]));
    if (pair[1]) b.appendChild(el('span', 'count', String(pair[1])));
  });
}

function checkButton(label) {
  const b = el('button', 'chk');
  b.dataset.act = 'toggle';
  b.setAttribute('aria-label', label);
  const dot = el('i', 'dot');
  dot.innerHTML = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.2 6.2 4.8 8.8 9.8 3.4" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  b.appendChild(dot);
  return b;
}
function moreButton() {
  const b = el('button', 'icon-btn');
  b.dataset.act = 'more';
  b.setAttribute('aria-label', '更多');
  b.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="6" cy="12" r="1.35" fill="currentColor"/><circle cx="12" cy="12" r="1.35" fill="currentColor"/><circle cx="18" cy="12" r="1.35" fill="currentColor"/></svg>';
  return b;
}

function renderList() {
  const ul = $('list');
  ul.replaceChildren();
  if (tab === 'hist') {
    const dn = items.filter(i => i && i.done).sort((a, b) => (b.dt || 0) - (a.dt || 0));
    if (!dn.length) {
      ul.appendChild(el('li', 'empty', '做完的事，会留在这里'));
      return;
    }
    const td = dk(Date.now());
    const yd = dk(Date.now() - 864e5);
    let last = '';
    dn.forEach(i => {
      const k = i.dt ? dk(i.dt) : 'old';
      if (k !== last) {
        last = k;
        const c = dn.filter(j => (j.dt ? dk(j.dt) : 'old') === k).length;
        const label = k === 'old' ? '更早' : k === td ? '今天' : k === yd ? '昨天' : (k.slice(5, 7) + '月' + k.slice(8) + '日');
        ul.appendChild(el('li', 'day', label + ' · 完成 ' + c + ' 件'));
      }
      const li = el('li', 'item done');
      li.dataset.id = i.id;
      li.appendChild(checkButton('恢复'));
      const copy = el('div', 'copy hist-copy');
      const title = el('span', 'title', textOf(i));
      const cat = i.cat === 'long' ? '长期' : '立刻';
      let tag = cat;
      if (i.dt) {
        const x = new Date(i.dt);
        tag += ' · ' + pad(x.getHours()) + ':' + pad(x.getMinutes());
      }
      copy.appendChild(title);
      copy.appendChild(el('span', 'tag', tag));
      li.appendChild(copy);
      const del = el('button', 'icon-btn quiet', '×');
      del.dataset.act = 'del';
      del.setAttribute('aria-label', '删除');
      li.appendChild(del);
      ul.appendChild(li);
    });
    return;
  }

  const list = items.filter(i => i && i.cat === tab && !i.done).sort((a, b) => (b.t || 0) - (a.t || 0));
  if (!list.length) {
    ul.appendChild(el('li', 'empty', tab === 'now' ? '立刻要做的，会显示在这里' : '先放着的想法，会显示在这里'));
    return;
  }
  list.forEach(i => {
    const li = el('li', 'item');
    li.dataset.id = i.id;
    li.appendChild(checkButton('完成'));
    const main = el('button', 'row-main');
    main.dataset.act = 'focus';
    const copy = el('span', 'copy');
    copy.appendChild(el('span', 'title', textOf(i)));
    if (i.m) copy.appendChild(el('span', 'tag', mLabel(i.m)));
    main.appendChild(copy);
    main.appendChild(el('span', 'go', '专注'));
    li.appendChild(main);
    li.appendChild(moreButton());
    ul.appendChild(li);
  });
}

function render() {
  renderStats();
  renderHome();
  renderTabs();
  renderList();
}

/* Composer: just the textarea until it is focused or has text; then chips, add buttons, caption. */
let composerHold = false;
let composerTimer = 0;
const INPUT_MAX_ROWS = 5;
function growInput() {
  const ta = $('input');
  ta.style.height = 'auto';
  const cs = getComputedStyle(ta);
  const line = parseFloat(cs.lineHeight) || 23;
  const pad = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
  const max = Math.ceil(line * INPUT_MAX_ROWS + pad);
  const want = Math.max(Math.ceil(line + pad), ta.scrollHeight);
  ta.style.height = Math.min(want, max) + 'px';
  ta.style.overflowY = want > max ? 'auto' : 'hidden';
}
function syncComposer() {
  const box = $('composer');
  const open = composerHold || selM !== 0 || $('input').value !== '' || box.contains(document.activeElement);
  box.classList.toggle('open', open);
  $('composerMore').toggleAttribute('inert', !open);
}
function addItem(cat) {
  const v = $('input').value.trim();
  if (!v) { $('input').focus(); return; }
  const item = { id: Date.now() + '' + Math.random(), text: v, cat, done: false, t: Date.now() };
  if (selM) item.m = selM;
  items.push(item);
  selM = 0;
  document.querySelectorAll('#ests button').forEach(b => {
    b.classList.remove('on');
    b.setAttribute('aria-pressed', 'false');
  });
  save();
  $('input').value = '';
  $('input').blur();
  growInput();
  syncComposer();
  tab = cat;
  render();
  toast(cat === 'now' ? '记下了，先回到手头的事' : '先放着，以后再做');
}

function deleteItem(it) {
  const idx = items.indexOf(it);
  if (idx < 0) return;
  items.splice(idx, 1);
  save();
  render();
  toastAct('已删除', () => {
    items.splice(Math.min(idx, items.length), 0, it);
    save();
    render();
  });
}

function closeSheet() {
  const root = $('sheet');
  root.classList.remove('show');
  document.body.classList.remove('sheeting');
  clearTimeout(sheetTimer);
  sheetTimer = setTimeout(() => {
    if (!root.classList.contains('show')) root.hidden = true;
  }, 320);
  unlockBody();
}
function openSheet(build) {
  const root = $('sheet');
  const panel = $('sheetPanel');
  const toastEl = $('toast');
  if (toastEl && !toastEl.classList.contains('act')) toastEl.classList.remove('show');
  clearTimeout(sheetTimer);
  panel.replaceChildren();
  panel.appendChild(el('div', 'grab'));
  build(panel);
  const was = root.classList.contains('show') && !root.hidden;
  root.hidden = false;
  document.body.classList.add('sheeting');
  lockBody();
  if (!was) {
    root.classList.remove('show');
    requestAnimationFrame(() => requestAnimationFrame(() => root.classList.add('show')));
  } else root.classList.add('show');
}

function commitSplit(it) {
  const input = $('splitInput');
  const v = input ? input.value.trim() : '';
  if (!v) { if (input) input.focus(); return; }
  const id = Date.now() + '' + Math.random();
  items.push({
    id,
    text: v + '（' + textOf(it) + '）',
    cat: 'now',
    done: false,
    t: Date.now(),
    m: 5
  });
  pickId = id;
  tab = 'now';
  save();
  closeSheet();
  setView('home');
  render();
  toast('第一步放进立刻去做了');
}
function openSplit(it) {
  openSheet(panel => {
    panel.appendChild(el('h3', 'sheet-title', '拆一个 5 分钟的第一步'));
    panel.appendChild(el('p', 'sheet-note', textOf(it)));
    const ta = el('textarea', 'sheet-input');
    ta.id = 'splitInput';
    ta.rows = 3;
    ta.placeholder = '例如：只打开文档，写第一句';
    panel.appendChild(ta);
    const saveBtn = el('button', 'btn primary block', '放进立刻去做');
    const cancel = el('button', 'btn soft block', '取消');
    saveBtn.addEventListener('click', () => commitSplit(it));
    cancel.addEventListener('click', closeSheet);
    ta.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        commitSplit(it);
      }
    });
    panel.appendChild(saveBtn);
    panel.appendChild(cancel);
    setTimeout(() => ta.focus(), 280);
  });
}
function openActions(it) {
  openSheet(panel => {
    panel.appendChild(el('h3', 'sheet-title', textOf(it)));
    const actions = [];
    if (!it.done && it.cat === 'long') actions.push(['split', '拆成 5 分钟的第一步', '']);
    if (!it.done) actions.push(['move', it.cat === 'now' ? '移到长期想做' : '移到立刻去做', '']);
    actions.push(['del', '删除', ' danger']);
    actions.forEach(([id, label, extra]) => {
      const b = el('button', 'sheet-action' + extra, label);
      b.addEventListener('click', () => {
        if (id === 'split') { openSplit(it); return; }
        closeSheet();
        if (id === 'move') {
          it.cat = it.cat === 'now' ? 'long' : 'now';
          save();
          render();
          toast(it.cat === 'long' ? '已移到长期想做' : '已移到立刻去做');
        } else if (id === 'del') deleteItem(it);
      });
      panel.appendChild(b);
    });
    const cancel = el('button', 'btn soft block', '取消');
    cancel.addEventListener('click', closeSheet);
    panel.appendChild(cancel);
  });
}

function makeTree(stage) {
  const node = $('treeTpl').content.firstElementChild.cloneNode(true);
  node.dataset.stage = stage || 'sprout';
  return node;
}
function applyStage(stage) {
  const svg = $('plantSlot').querySelector('.tree-svg');
  if (svg) svg.dataset.stage = stage;
}
function stageFor(p) {
  if (p >= 0.72) return 'tree';
  if (p >= 0.34) return 'sapling';
  return 'sprout';
}
function setRing(p) {
  const clamped = Math.max(0, Math.min(1, p || 0));
  const ring = $('ring');
  ring.style.strokeDasharray = String(RING_C);
  ring.style.strokeDashoffset = String(RING_C * (1 - clamped));
}
function setDocTitle() {
  if (!$('focus').classList.contains('show')) { document.title = DOC_TITLE; return; }
  const label = { focus: '专注', done: '完成', break: '休息', ask: '休息好了' }[mode] || '专注';
  document.title = fmt(left) + ' · ' + label;
}
function stopTick() {
  if (tick) clearInterval(tick);
  tick = null;
}

/* Screen Wake Lock while a timer runs; silently skipped where unsupported. */
let wakeLock = null;
let wakePending = false;
function holdWake() {
  if (!running || wakeLock || wakePending || document.hidden) return;
  if (!navigator.wakeLock || !navigator.wakeLock.request) return;
  wakePending = true;
  navigator.wakeLock.request('screen').then(lock => {
    wakePending = false;
    if (!running) { lock.release().catch(() => {}); return; }
    wakeLock = lock;
    lock.addEventListener('release', () => { if (wakeLock === lock) wakeLock = null; });
  }).catch(() => { wakePending = false; });
}
function dropWake() {
  const lock = wakeLock;
  wakeLock = null;
  if (lock) lock.release().catch(() => {});
}

/* Soft chime. The AudioContext is created/resumed inside the tap on 开始, so iOS lets it play later. */
let audioCtx = null;
function primeAudio() {
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    if (!audioCtx) audioCtx = new AC();
    if (audioCtx.state !== 'running' && audioCtx.resume) audioCtx.resume().catch(() => {});
    const buf = audioCtx.createBuffer(1, 1, 22050);
    const src = audioCtx.createBufferSource();
    src.buffer = buf;
    src.connect(audioCtx.destination);
    src.start(0);
  } catch (e) { /* no sound, that's fine */ }
}
function chime() {
  if (!audioCtx) return;
  try {
    if (audioCtx.state !== 'running' && audioCtx.resume) audioCtx.resume().catch(() => {});
    const t0 = audioCtx.currentTime + 0.05;
    [[659.25, 0], [987.77, 0.22]].forEach(([freq, delay]) => {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, t0 + delay);
      gain.gain.exponentialRampToValueAtTime(0.16, t0 + delay + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + delay + 1.3);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start(t0 + delay);
      osc.stop(t0 + delay + 1.35);
    });
  } catch (e) { /* ignore */ }
}

/* A running (endAt) or paused (left) session survives reload/kill. */
function saveSession() {
  if (!focusId || !started || (mode !== 'focus' && mode !== 'break')) { clearSession(); return; }
  const s = { focusId: String(focusId), mode: mode, len: len, endAt: running ? endAt : 0 };
  if (!running) s.left = left;
  store(SESSION_KEY, s);
}
function clearSession() {
  try { localStorage.removeItem(SESSION_KEY); } catch (e) { /* ignore */ }
}

function syncFocusUI() {
  const root = $('focus');
  root.dataset.mode = mode;
  root.dataset.running = running ? '1' : '0';
  const ask = mode === 'ask';
  $('askBlock').hidden = !ask;
  $('runBlock').hidden = ask;
  $('lens').hidden = !(mode === 'focus' && !started);
  $('fDone').hidden = mode === 'break';
  $('timer').hidden = ask;
  $('fQuestion').hidden = !ask;
  $('fReward').hidden = mode !== 'done';
  $('fKicker').textContent = { focus: '专注', done: '这一轮完成', break: '休息', ask: '休息好了' }[mode] || '专注';
  if (mode === 'done') {
    $('fPrimary').textContent = '休息 5 分钟';
    $('fDone').textContent = '标记做完';
    $('fHint').textContent = forest && forest.focusBonus
      ? '先休息一下，再决定继续还是换一件。下一棵树更容易遇到稀有。'
      : '先休息一下，再决定继续还是换一件。';
  } else if (mode === 'break') {
    $('fPrimary').textContent = running ? '暂停' : '继续';
    $('fHint').textContent = '起来走走，喝口水，看看远处。';
  } else if (mode === 'ask') {
    $('fHint').textContent = '';
  } else {
    $('fPrimary').textContent = running ? '暂停' : (started ? '继续' : '开始');
    $('fDone').textContent = '做完了';
    $('fHint').textContent = '只做这一件。想到别的，先放下，回头再记。';
  }
}
function markLens() {
  document.querySelectorAll('#lens button').forEach(b => {
    const on = +b.dataset.l === len;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
}
function plantProgress() {
  const p = 1 - left / (len * 60);
  setRing(p);
  applyStage(stageFor(Math.max(0, p)));
}
function paintTimer() {
  $('timer').textContent = fmt(left);
  if (mode === 'break') {
    setRing(1 - left / (5 * 60));
    applyStage('tree');
  } else plantProgress();
  setDocTitle();
}
/* Runs off the wall clock (endAt), so a throttled or suspended interval only delays the repaint. */
function runTick() {
  running = true;
  started = true;
  stopTick();
  tick = setInterval(step, 500);
  syncFocusUI();
  saveSession();
  holdWake();
  step();
}
function startTick() {
  endAt = Date.now() + left * 1000;
  runTick();
}
function pauseTimer() {
  left = Math.max(0, Math.round((endAt - Date.now()) / 1000));
  running = false;
  stopTick();
  dropWake();
  syncFocusUI();
  saveSession();
  setDocTitle();
}
function step() {
  if (!running) return;
  left = Math.max(0, Math.round((endAt - Date.now()) / 1000));
  if (left > 0) { paintTimer(); return; }
  stopTick();
  running = false;
  dropWake();
  $('timer').textContent = '00:00';
  if (mode === 'break') {
    mode = 'ask';
    clearSession();
    setRing(1);
    applyStage('tree');
    syncFocusUI();
    setDocTitle();
    chime();
    vibrate([200, 100, 200]);
    return;
  }
  finishSession();
}
function finishSession() {
  if (mode !== 'focus') return;
  const gained = len >= 25 ? 15 : len >= 15 ? 10 : 5;
  const before = level(st.pts).l;
  st.focus = (Number(st.focus) || 0) + 1;
  st.pts = (Number(st.pts) || 0) + gained;
  saveS();
  grantFocusBonus();
  const after = level(st.pts).l;
  stopTick();
  dropWake();
  clearSession();
  mode = 'done';
  running = false;
  left = 0;
  setRing(1);
  applyStage('tree');
  $('timer').textContent = '00:00';
  $('fReward').textContent = '+' + gained + ' 分';
  syncFocusUI();
  setDocTitle();
  confetti();
  chime();
  vibrate([300, 150, 300]);
  if (after > before) toast('升级了！' + levelMeta(after).name);
  render();
}
function startBreak() {
  mode = 'break';
  running = false;
  left = 5 * 60;
  $('timer').textContent = fmt(left);
  setRing(0);
  applyStage('tree');
  startTick();
}
function startFocus(id, keepLen) {
  const it = items.find(i => i && i.id === id && !i.done);
  if (!it) return;
  if (!$('sheet').hidden) closeSheet();
  focusId = id;
  stopTick();
  dropWake();
  clearSession();
  running = false;
  started = false;
  mode = 'focus';
  if (!keepLen) len = durationFor(it);
  left = len * 60;
  $('fText').textContent = textOf(it);
  $('timer').textContent = fmt(left);
  $('fReward').textContent = '';
  markLens();
  applyStage('sprout');
  setRing(0);
  syncFocusUI();
  setDocTitle();
  $('focus').classList.add('show');
  $('focus').setAttribute('aria-hidden', 'false');
  document.body.classList.add('focusing');
  lockBody();
}
function endFocus() {
  stopTick();
  running = false;
  dropWake();
  clearSession();
  $('focus').classList.remove('show');
  $('focus').setAttribute('aria-hidden', 'true');
  document.body.classList.remove('focusing');
  document.title = DOC_TITLE;
  unlockBody();
  render();
  if (pendingReveal) {
    const info = pendingReveal;
    pendingReveal = null;
    setTimeout(() => openReveal(info), 280);
  }
}
function completeFocused() {
  const it = items.find(i => i && i.id === focusId);
  if (it && !it.done) {
    it.done = true;
    it.dt = Date.now();
    save();
    award(it.cat === 'long' ? 30 : 10, it.cat === 'long' ? '长期的也做到了' : '完成了一件', it.dt);
    confetti();
    queueReveal(plantForTask(it));
  }
  endFocus();
}
function onPrimary() {
  primeAudio();
  if (mode === 'done') { startBreak(); return; }
  if (running) { pauseTimer(); return; }
  startTick();
}
/* Back on screen (unlock, tab switch, bfcache): catch up with the wall clock. */
function onVisible() {
  if (document.hidden || !running || !$('focus').classList.contains('show')) return;
  step();
  if (!running) return;
  if (!tick) tick = setInterval(step, 500);
  holdWake();
}
function restoreSession() {
  const s = loadRaw(SESSION_KEY);
  if (!s || typeof s !== 'object') return;
  const it = items.find(i => i && String(i.id) === String(s.focusId) && !i.done);
  const sLen = Number(s.len);
  if (!it || (s.mode !== 'focus' && s.mode !== 'break') || !(sLen > 0 && sLen <= 180)) { clearSession(); return; }
  len = sLen;
  startFocus(it.id, true);
  started = true;
  mode = s.mode;
  const total = mode === 'break' ? 5 * 60 : len * 60;
  if (Number(s.endAt) > 0) {
    endAt = Number(s.endAt);
    runTick();
    return;
  }
  left = clampN(Math.round(Number(s.left) || 0), 1, total);
  running = false;
  paintTimer();
  syncFocusUI();
  saveSession();
}
function swapFromFocus() {
  const current = focusId;
  const pool = openCat('now').length ? openCat('now') : openCat('long');
  const others = pool.filter(i => i.id !== current);
  if (!others.length) {
    endFocus();
    toast('没有别的事了');
    return;
  }
  const p = others[Math.floor(Math.random() * others.length)];
  pickId = p.id;
  startFocus(p.id);
}

function bind() {
  $('pill').addEventListener('click', () => setView('stats'));
  document.querySelectorAll('.tabbar button').forEach(b => {
    b.addEventListener('click', () => setView(b.dataset.view));
  });
  document.querySelectorAll('[data-add]').forEach(b => {
    b.addEventListener('click', () => addItem(b.dataset.add));
  });
  document.querySelectorAll('#ests button').forEach(b => {
    b.addEventListener('click', () => {
      const m = +b.dataset.m;
      selM = selM === m ? 0 : m;
      document.querySelectorAll('#ests button').forEach(x => {
        const on = +x.dataset.m === selM;
        x.classList.toggle('on', on);
        x.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
      syncComposer();
    });
  });
  $('input').addEventListener('input', () => { growInput(); syncComposer(); });
  $('input').addEventListener('focus', syncComposer);
  $('composer').addEventListener('focusout', () => {
    clearTimeout(composerTimer);
    composerTimer = setTimeout(syncComposer, 160);
  });
  // Keep the panel open while a chip or add button is being tapped: on iOS the textarea blurs
  // before the click lands, and collapsing then would move the button out from under the finger.
  $('composerMore').addEventListener('pointerdown', () => { composerHold = true; });
  $('composerMore').addEventListener('mousedown', e => {
    if (e.target.closest('button')) e.preventDefault();
  });
  document.addEventListener('pointerup', () => {
    if (!composerHold) return;
    setTimeout(() => { composerHold = false; syncComposer(); }, 400);
  });
  document.addEventListener('pointercancel', () => {
    if (!composerHold) return;
    composerHold = false;
    syncComposer();
  });
  $('input').addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      addItem(selM >= 60 ? 'long' : 'now');
    }
  });
  $('segs').addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    tab = b.dataset.tab;
    render();
  });
  $('list').addEventListener('click', e => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const li = btn.closest('li');
    if (!li) return;
    const it = items.find(i => i && String(i.id) === li.dataset.id);
    if (!it) return;
    const act = btn.dataset.act;
    if (act === 'toggle') {
      const prevDt = it.dt;
      it.done = !it.done;
      it.dt = it.done ? Date.now() : 0;
      const v = it.cat === 'long' ? 30 : 10;
      if (it.done) {
        award(v, it.cat === 'long' ? '长期的也做到了' : '完成了一件', it.dt);
        confetti();
        queueReveal(plantForTask(it));
      } else {
        unaward(v, prevDt);
        toast('已放回「' + (it.cat === 'long' ? '长期想做' : '立刻去做') + '」');
      }
      save();
      render();
      return;
    }
    if (act === 'focus') { startFocus(it.id); return; }
    if (act === 'more') { openActions(it); return; }
    if (act === 'del') deleteItem(it);
  });
  $('pickShuffle').addEventListener('click', () => {
    const r = choose();
    render();
    if (r.same) toast('暂时只有这一件');
  });
  $('pickFocus').addEventListener('click', () => { if (pickId) startFocus(pickId); });
  $('pickSplit').addEventListener('click', () => {
    const it = items.find(i => i && i.id === pickId);
    if (it) openSplit(it);
  });
  $('fPrimary').addEventListener('click', onPrimary);
  $('fDone').addEventListener('click', completeFocused);
  $('fExit').addEventListener('click', endFocus);
  $('fCont').addEventListener('click', () => startFocus(focusId, true));
  $('fSwap').addEventListener('click', swapFromFocus);
  document.querySelectorAll('#lens button').forEach(b => {
    b.addEventListener('click', () => {
      if (mode !== 'focus' || started) return;
      len = +b.dataset.l;
      left = len * 60;
      $('timer').textContent = fmt(left);
      markLens();
      setDocTitle();
    });
  });
  $('sheetBackdrop').addEventListener('click', closeSheet);
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    if (!$('reveal').hidden) { closeReveal(); return; }
    if ($('gate') && !$('gate').hidden) return;
    if (!$('treeCard').hidden) { closeTreeCard(); return; }
    if (!$('codex').hidden) { closeCodex(); return; }
    if (!$('sheet').hidden && $('sheet').classList.contains('show')) { closeSheet(); return; }
    if ($('focus').classList.contains('show')) endFocus();
  });
  document.addEventListener('visibilitychange', onVisible);
  window.addEventListener('pageshow', onVisible);
  window.addEventListener('focus', onVisible);
  $('exp').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify({ items, st, forest, daily: window.Daily ? window.Daily.get() : undefined })], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'eureka-backup-' + dkey() + '.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
  });
  $('imp').addEventListener('click', () => $('impF').click());
  $('impF').addEventListener('change', e => {
    const f = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!f) return;
    f.text().then(t => {
      let data;
      try { data = JSON.parse(t); }
      catch (err) { toast('这个文件读不了'); return; }
      if (!data || typeof data !== 'object' || Array.isArray(data) || (!Array.isArray(data.items) && !(data.st && typeof data.st === 'object'))) {
        toast('这个文件读不了');
        return;
      }
      pendingBackup = data;
      const hasForest = !!(data.forest && typeof data.forest === 'object' && Array.isArray(data.forest.planted));
      openSheet(panel => {
        panel.appendChild(el('h3', 'sheet-title', '用备份替换当前数据？'));
        panel.appendChild(el('p', 'sheet-note', hasForest
          ? '清单、进度和森林会换成备份里的内容。' + (pendingBackup.daily ? '每日仪式和记录也会换成备份里的。' : '每日仪式和记录不变。')
          : '清单和进度会换成备份里的内容。这份备份没有森林：对不上的树会移走，已完成的事会补种。'));
        const ok = el('button', 'btn primary block', '替换');
        const cancel = el('button', 'btn soft block', '取消');
        ok.addEventListener('click', () => {
          if (!pendingBackup) return;
          if (Array.isArray(pendingBackup.items)) items = sanitizeItems(pendingBackup.items);
          if (pendingBackup.st && typeof pendingBackup.st === 'object' && !Array.isArray(pendingBackup.st)) st = pendingBackup.st;
          ensureStats();
          normalizeItems();
          if (hasForest) applyForestBackup(pendingBackup.forest);
          if (window.Daily && pendingBackup.daily && typeof pendingBackup.daily === 'object') { window.Daily.set(pendingBackup.daily); window.Daily.save(); }
          else if (Array.isArray(pendingBackup.items)) reconcileForest();
          pickId = null;
          save();
          saveS();
          pendingBackup = null;
          closeSheet();
          render();
          toast('已经恢复');
        });
        cancel.addEventListener('click', () => { pendingBackup = null; closeSheet(); });
        panel.appendChild(ok);
        panel.appendChild(cancel);
      });
    }).catch(() => toast('这个文件读不了'));
  });
}

$('plantSlot').appendChild(makeTree('sprout'));
let groveMoved = false;
let groveX = 0;
let groveScrollRaf = 0;
$('grove').addEventListener('pointerdown', e => { groveX = e.clientX; groveMoved = false; });
$('grove').addEventListener('pointermove', e => { if (Math.abs(e.clientX - groveX) > 8) groveMoved = true; });
$('grove').addEventListener('click', e => {
  if (groveMoved) return;
  const btn = e.target.closest('.grove-tree');
  if (!btn) return;
  openTreeCard(btn.dataset.pid);
});
$('groveWorld').addEventListener('scroll', () => {
  if (groveScrollRaf) return;
  groveScrollRaf = requestAnimationFrame(() => { groveScrollRaf = 0; syncGrovePager(); });
}, { passive: true });
$('groveDots').addEventListener('click', e => {
  const dot = e.target.closest('.grove-dot');
  if (dot) showGrovePage(+dot.dataset.page, true);
});
$('openCodex').addEventListener('click', openCodex);
$('closeCodex').addEventListener('click', closeCodex);
$('revealOk').addEventListener('click', closeReveal);
$('reveal').addEventListener('click', e => { if (e.target === $('reveal')) closeReveal(); });
$('treeCardBack').addEventListener('click', closeTreeCard);
$('treeSheetClose').addEventListener('click', closeTreeCard);
migrateForest();
bind();
growInput();
syncComposer();
render();
restoreSession();
window.addEventListener('resize', () => {
  if (view === 'stats' && !locked) maybeRenderGrove();
});
if ('serviceWorker' in navigator && location.search.indexOf('nosw=1') === -1) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
