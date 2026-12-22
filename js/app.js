'use strict';

/* Storage contract — do not rename the keys.
   eureka-items-v1: [{ id, text, cat:'now'|'long', done, t, m?, dt?, u? }]   (u: last edited)
   eureka-forest-v1: { planted:[{ id, taskId, treeId, at, flip, boost? }], migrated, focusBonus }
     taskId is an idea's id, 'h:<day>:<habit>' (check-in), 'p:<plan id>' or 'g:<gate id>'.
   eureka-session-v1: { focusId, mode:'focus'|'break', len, endAt, left? } — the running
     (endAt > 0) or paused (endAt 0, left in seconds) timer; removed on exit/finish. Not in backups.
   eureka-stats-v1: points and counters of earlier versions; carried along, no longer changed.
   Backup file: { items, st, forest?, daily? }. */
const ITEM_KEY = 'eureka-items-v1';
const STAT_KEY = 'eureka-stats-v1';
const FOREST_KEY = 'eureka-forest-v1';
const SESSION_KEY = 'eureka-session-v1';
const ODDS = {
  normal: [['common', 58], ['rare', 27], ['epic', 12], ['legendary', 3]],
  boosted: [['common', 34], ['rare', 36], ['epic', 20], ['legendary', 10]]
};
const RING_C = 2 * Math.PI * 46;
const DOC_TITLE = 'Eureka！';

const $ = id => document.getElementById(id);

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (tag === 'button') n.type = 'button';
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}
function newId() { return Date.now() + '' + Math.random(); }

/* ---------- storage ---------- */
const lastRaw = {};   // what this tab last read or wrote, to notice another tab's changes
function loadRaw(key) {
  try {
    const raw = localStorage.getItem(key);
    lastRaw[key] = raw;
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null;
  }
}
let storeWarned = false;
function store(key, value) {
  try {
    const raw = JSON.stringify(value);
    localStorage.setItem(key, raw);
    lastRaw[key] = raw;
    return true;
  } catch (e) {
    if (!storeWarned) {
      storeWarned = true;
      setTimeout(() => toast('存不下了，先在设置里备份一下'), 0);
    }
    return false;
  }
}

let items, st, forest;
function loadAll() {
  items = loadRaw(ITEM_KEY);
  st = loadRaw(STAT_KEY);
  forest = loadRaw(FOREST_KEY);
  tidyData();
}
function isObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
function tidyData() {
  if (!Array.isArray(items)) items = [];
  items = items.filter(isObj);
  items.forEach(i => { if (i.id != null) i.id = String(i.id); });
  if (!isObj(st)) st = {};
  if (!isObj(forest)) forest = {};
  if (!Array.isArray(forest.planted)) forest.planted = [];
  if (typeof forest.focusBonus !== 'number') forest.focusBonus = 0;
}
loadAll();
function save() { store(ITEM_KEY, items); }
function saveS() { store(STAT_KEY, st); }
function saveForest() { store(FOREST_KEY, forest); }

/* Backup items: keep objects with string text; cat/done coerced; missing ids filled in. */
function sanitizeItems(raw) {
  return raw.filter(i => isObj(i) && typeof i.text === 'string').map(i => Object.assign({}, i, {
    id: i.id == null || i.id === '' ? newId() : String(i.id),
    cat: i.cat === 'long' ? 'long' : 'now',
    done: i.done === true || i.done === 'true' || i.done === 1
  }));
}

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

/* ---------- days ---------- */
/* The day turns at 4 in the morning: a meditation finished at 00:20 still belongs to the evening.
   The server uses the same rule (server/app.py, DAY_START). */
const DAY_START = 4;
function pad(n) { return String(n).padStart(2, '0'); }
function dk(d) {
  const x = new Date(d);
  return x.getFullYear() + '-' + pad(x.getMonth() + 1) + '-' + pad(x.getDate());
}
function dayOf(ms) {
  const x = new Date(ms);
  if (x.getHours() < DAY_START) x.setDate(x.getDate() - 1);
  return dk(x);
}
function today() { return dayOf(Date.now()); }
function dayDate(key) { return new Date(key + 'T12:00:00'); }
function addDays(key, n) {
  const d = dayDate(key);
  d.setDate(d.getDate() + n);
  return dk(d);
}
function weekStart(key) { return addDays(key, -((dayDate(key).getDay() + 6) % 7)); }
function dayDiff(a, b) { return Math.round((dayDate(b) - dayDate(a)) / 864e5); }
function dateText(key) {
  const d = dayDate(key);
  return (d.getMonth() + 1) + '月' + d.getDate() + '日';
}
function dayLabel(key) {
  const n = dayDiff(today(), key);
  if (n >= -1 && n <= 1) return ['昨天', '今天', '明天'][n + 1];
  return dateText(key) + ' 周' + '日一二三四五六'[dayDate(key).getDay()];
}

/* ---------- tree stickers ---------- */
const TREES = window.EUREKA_TREES || [];
const TREE_BY_ID = {};
TREES.forEach(t => { TREE_BY_ID[t.id] = t; });
function treeById(id) { return TREE_BY_ID[id] || null; }
function treeFor(taskId) { return forest.planted.find(p => p.taskId === String(taskId)) || null; }

/* The same thing done always earns the same tree, so cancelling and tapping again cannot reroll it. */
function seeded(text) {
  let h = 1779033703;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 3432918353) >>> 0;
  return () => {
    h = (h + 0x6D2B79F5) >>> 0;
    let t = Math.imul(h ^ (h >>> 15), 1 | h);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function pickTree(rnd, boosted) {
  let r = rnd() * 100;
  let tier = 'common';
  for (const [name, share] of boosted ? ODDS.boosted : ODDS.normal) {
    r -= share;
    if (r < 0) { tier = name; break; }
  }
  const pool = TREES.filter(t => t.tier === tier);
  return pool[Math.floor(rnd() * pool.length)] || TREES[0];
}
/* Plant the tree for one finished thing. Returns { tree, planted, first } or null if it has one.
   The id comes from the task, so two devices that record the same thing end up with one tree. */
function plant(taskId, at, hard) {
  const key = String(taskId);
  if (!key || treeFor(key)) return null;
  const bonus = !hard && forest.focusBonus > 0;
  const rnd = seeded(key);
  const tree = pickTree(rnd, hard || bonus);
  if (!tree) return null;
  const first = !forest.planted.some(p => p.treeId === tree.id);
  const planted = { id: key, taskId: key, treeId: tree.id, at: at || Date.now(), flip: rnd() < 0.45 };
  if (bonus) { planted.boost = 1; planted.boostFrom = forest.bonusFrom || ''; forest.focusBonus = 0; }
  forest.planted.push(planted);
  saveForest();
  return { tree, planted, first };
}
function unplant(taskId) {
  const p = treeFor(taskId);
  if (!p) return;
  if (p.boost) { forest.focusBonus = 1; forest.bonusFrom = p.boostFrom || ''; }
  forest.planted = forest.planted.filter(x => x !== p);
  saveForest();
}
/* from: the day whose completion earned it, so undoing that check-in takes it back. */
function grantBonus(from) {
  if (forest.focusBonus && from) return;
  forest.focusBonus = 1;
  forest.bonusFrom = from || '';   // one earned by a focus round stays whatever happens to the day
  saveForest();
}
function revokeBonus(from) {
  if (!forest.focusBonus || forest.bonusFrom !== from) return;
  forest.focusBonus = 0;
  saveForest();
}
/* Ideas finished before there were trees get one each, once. */
function migrateForest() {
  if (forest.migrated) return;
  items.filter(i => i.done).slice(0, 24).forEach(i => plant(i.id, i.dt));
  forest.migrated = true;
  saveForest();
}
function applyForestBackup(raw) {
  forest = {
    planted: raw.planted.filter(p => isObj(p) && treeById(p.treeId)).map(p => Object.assign({}, p, {
      id: String(p.id || newId()),
      taskId: p.taskId == null ? '' : String(p.taskId),
      at: Number(p.at) || 0
    })),
    migrated: true,
    focusBonus: Number(raw.focusBonus) || 0
  };
}
/* An old backup without trees: ideas that did not come back lose theirs, finished ones get one.
   Trees of check-ins and phone gates stay, their records are not in such a file. */
function reconcileForest() {
  const ids = new Set(items.map(i => i.id));
  forest.planted = forest.planted.filter(p => /^[hgp]:/.test(p.taskId || '') || ids.has(p.taskId));
  forest.migrated = false;
  migrateForest();
}

function openCodex() {
  const owned = {};
  forest.planted.forEach(p => { owned[p.treeId] = (owned[p.treeId] || 0) + 1; });
  $('codexNote').textContent = Object.keys(owned).length + '/' + TREES.length;
  $('codexGrid').replaceChildren(...['common', 'rare', 'epic', 'legendary'].map(tier => {
    const list = TREES.filter(t => t.tier === tier);
    const group = el('section', 'album-group');
    const head = el('h3', null, window.EUREKA_TIER_NAME[tier]);
    head.appendChild(el('span', null, list.filter(t => owned[t.id]).length + '/' + list.length));
    const grid = el('div', 'album-grid');
    list.forEach(tree => {
      const n = owned[tree.id];
      const slot = el('div', 'album-slot' + (n ? '' : ' locked'));
      slot.append(Stickers.treeImg(tree), el('b', null, n ? tree.name : '还没遇到'));
      if (n) slot.appendChild(el('span', 'meta', n + ' 张'));
      grid.appendChild(slot);
    });
    group.append(head, grid);
    return group;
  }));
  $('codex').scrollTop = 0;
  showLayer('codex');
}
/* Only epic and legendary trees stop the screen; the others land on the page or in a toast. */
let pendingReveal = null;
function celebrate(info) {
  if (!info || (info.tree.tier !== 'epic' && info.tree.tier !== 'legendary')) return;
  if (isOpen('focus')) { pendingReveal = info; return; }
  const tree = info.tree;
  $('toast').classList.remove('show', 'act');   // it would lie over the button
  $('reveal').classList.toggle('legendary', tree.tier === 'legendary');
  $('revealKicker').textContent = info.first ? '第一次遇到' : '又遇到了';
  $('revealArt').replaceChildren(Stickers.treeImg(tree));
  $('revealName').textContent = tree.name;
  $('revealMeta').textContent = window.EUREKA_TIER_NAME[tree.tier] + '贴纸';
  showLayer('reveal');
  vibrate(tree.tier === 'legendary' ? [80, 40, 120] : 40);
}
function openTree(plantId) {
  const p = forest.planted.find(x => x.id === plantId);
  const tree = p && treeById(p.treeId);
  if (!tree) return;
  const task = items.find(i => i.id === p.taskId);
  const habit = /^h:([^:]+):(.+)$/.exec(p.taskId || '');
  const plan = /^p:/.test(p.taskId) && window.Daily.get().plans.find(x => 'p:' + x.id === p.taskId);
  const from = task ? textOf(task) : habit ? window.Daily.habitName(habit[2]) : plan ? plan.text : /^g:/.test(p.taskId) ? '忍住没刷手机' : '';
  openSheet(panel => {
    const art = el('div', 'sheet-art');
    art.appendChild(Stickers.treeImg(tree));
    panel.append(art, el('h3', 'sheet-title', tree.name),
      el('p', 'sheet-note', [from, p.at ? dayLabel(habit ? habit[1] : dayOf(p.at)) : ''].filter(Boolean).join('，')));
    panel.appendChild(el('p', 'sheet-note', window.EUREKA_TIER_NAME[tree.tier] + '贴纸，一共有 ' + forest.planted.filter(x => x.treeId === tree.id).length + ' 张'));
  });
}

/* ---------- small helpers ---------- */
function reduceMotion() { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; }
function clampN(n, lo, hi) { return Math.min(hi, Math.max(lo, n)); }
function textOf(i) { return i && typeof i.text === 'string' ? i.text : ''; }
function openCat(cat) { return items.filter(i => !i.done && i.cat === cat); }
function itemById(id) { return items.find(i => i.id === String(id)) || null; }
function vibrate(pattern) {
  if (!navigator.vibrate) return;
  if (navigator.userActivation && !navigator.userActivation.hasBeenActive) return;
  navigator.vibrate(pattern);
}
function fmt(s) {
  s = Math.max(0, s | 0);
  return pad(Math.floor(s / 60)) + ':' + pad(s % 60);
}
function mLabel(m) { return !m ? '' : m >= 60 ? '1 小时+' : m + ' 分钟'; }
function durationFor(item) {
  const m = item && Number(item.m);
  if (m && m <= 5) return 5;
  if (m && m <= 15) return 15;
  return 25;
}
/* opts: { undo, tree } — undo adds a 撤销 button, tree shows the sticker just earned. */
let toastTimer = 0;
function toast(text, opts) {
  opts = opts || {};
  const t = $('toast');
  const hide = () => t.classList.remove('show', 'act');
  t.replaceChildren();
  if (opts.tree) t.appendChild(Stickers.treeImg(opts.tree));
  t.appendChild(el('span', null, text));
  if (opts.undo) {
    const b = el('button', null, '撤销');
    b.addEventListener('click', () => { hide(); opts.undo(); });
    t.appendChild(b);
  }
  t.classList.toggle('act', !!opts.undo);
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hide, opts.undo ? 5000 : Math.max(2200, text.length * 140));
}
function confetti() {
  if (reduceMotion()) return;
  for (let i = 0; i < 26; i++) {
    const c = el('i', 'confetti');
    c.style.left = (Math.random() * 100) + '%';
    c.style.background = Stickers.COLORS[i % Stickers.COLORS.length].c;
    c.style.animationDelay = (Math.random() * 0.25) + 's';
    c.style.width = (7 + Math.random() * 6) + 'px';
    c.style.height = (9 + Math.random() * 7) + 'px';
    document.body.appendChild(c);
    setTimeout(() => c.remove(), 1800);
  }
}
/* The iPhone home-screen app cannot download a file; there the share panel offers 存储到文件. */
function giveFile(name, text, type) {
  const file = new File([text], name, { type });
  if (navigator.maxTouchPoints > 0 && navigator.canShare && navigator.canShare({ files: [file] })) {
    navigator.share({ files: [file] }).catch(e => { if (e.name !== 'AbortError') toast('没有导出成功，再试一次'); });
    return;
  }
  const a = el('a');
  a.href = URL.createObjectURL(file);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

/* ---------- layers ---------- */
/* Everything that covers the page, top first. The top one gets the focus and the keyboard;
   the rest of the page is inert until it closes. */
const LAYERS = ['reveal', 'sheet', 'gate', 'codex', 'settings', 'focus'];
const openers = {};
let locked = false;
let lockY = 0;
function isOpen(id) {
  const n = $(id);
  return id === 'focus' || id === 'sheet' ? n.classList.contains('show') : !n.hidden;
}
function syncLayers() {
  const top = LAYERS.find(isOpen);
  Array.from(document.body.children).forEach(n => {
    if (n.id !== 'toast' && n.tagName !== 'SCRIPT') n.inert = !!top && n.id !== top;
  });
  if (!!top === locked) return;
  locked = !!top;
  if (locked) {
    lockY = window.scrollY || 0;
    document.body.style.top = '-' + lockY + 'px';
  }
  document.body.classList.toggle('lock', locked);
  if (!locked) {
    document.body.style.top = '';
    window.scrollTo(0, lockY);
  }
}
function showLayer(id) {
  const n = $(id);
  if (!isOpen(id)) openers[id] = document.activeElement;
  n.hidden = false;
  if (id === 'focus' || id === 'sheet') n.classList.add('show');
  syncLayers();
  const target = id === 'sheet' ? $('sheetPanel') : n;
  if (!target.contains(document.activeElement)) {
    target.tabIndex = -1;
    target.focus({ preventScroll: true });
  }
}
function hideLayer(id) {
  if (!isOpen(id)) return;
  const n = $(id);
  if (id === 'focus' || id === 'sheet') n.classList.remove('show');
  else n.hidden = true;
  syncLayers();
  const back = openers[id];
  if (back && back.isConnected) back.focus({ preventScroll: true });
}

let sheetTimer = 0;
let sheetClosed = null;
function closeSheet() {
  hideLayer('sheet');
  clearTimeout(sheetTimer);
  sheetTimer = setTimeout(() => { if (!isOpen('sheet')) $('sheet').hidden = true; }, 320);
  const done = sheetClosed;
  sheetClosed = null;
  if (done) done();
}
/* onClose runs however the sheet goes away, also when another sheet replaces it. */
function openSheet(build, onClose) {
  const panel = $('sheetPanel');
  clearTimeout(sheetTimer);
  if (!isOpen('sheet')) $('toast').classList.remove('show', 'act');
  if (sheetClosed) sheetClosed();
  sheetClosed = onClose || null;
  panel.replaceChildren(el('div', 'grab'));
  build(panel);
  const title = panel.querySelector('.sheet-title');
  if (title) panel.setAttribute('aria-label', title.textContent);
  panel.scrollTop = 0;
  if ($('sheet').hidden) {
    $('sheet').hidden = false;
    $('sheet').getBoundingClientRect();   // so the slide-in starts from below
  }
  showLayer('sheet');
}
function sheetButton(panel, label, cls, fn) {
  const b = el('button', cls, label);
  b.addEventListener('click', fn);
  panel.appendChild(b);
  return b;
}

/* ---------- views ---------- */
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
  render();
  if (!locked) window.scrollTo(0, 0);
}
/* Only the view on screen is drawn; setView draws the next one. */
function render() {
  window.Daily.render(view);
  if (view === 'notes') {
    renderPick();
    renderTabs();
    renderList();
  }
}

/* ---------- ideas ---------- */
/* Long-term ideas come up now and then, otherwise the quick ones always win. */
function choose() {
  const now = openCat('now'), long = openCat('long');
  const pool = !now.length || (long.length && Math.random() < 0.28) ? long : now;
  const others = pool.filter(i => i.id !== pickId);
  const src = others.length ? others : now.concat(long).filter(i => i.id !== pickId);
  if (src.length) pickId = src[Math.floor(Math.random() * src.length)].id;
}
function renderPick() {
  const open = i => i.id === pickId && !i.done;
  if (!items.some(open)) { pickId = null; choose(); }
  const p = items.find(open);
  $('pick').hidden = !p;
  if (!p) return;
  $('pickShuffle').hidden = items.filter(i => !i.done).length < 2;
  $('pickText').textContent = textOf(p);
  $('pickMeta').textContent = [p.cat === 'long' ? '长期想做' : '立刻去做', mLabel(p.m)].filter(Boolean).join('，');
  $('pickSplit').hidden = p.cat !== 'long';
}
function renderTabs() {
  const count = { now: openCat('now').length, long: openCat('long').length, hist: items.filter(i => i.done).length };
  $('segs').querySelectorAll('button').forEach(b => {
    const on = b.dataset.tab === tab;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
    b.replaceChildren(document.createTextNode({ now: '立刻去做', long: '长期想做', hist: '已完成' }[b.dataset.tab]));
    if (count[b.dataset.tab]) b.appendChild(el('span', 'count', String(count[b.dataset.tab])));
  });
}
function checkButton(label) {
  const b = el('button', 'chk');
  b.dataset.act = 'toggle';
  b.setAttribute('aria-label', label);
  const dot = el('i', 'dot');
  dot.innerHTML = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.2 6.2 4.8 8.8 9.8 3.4" fill="none" stroke="currentColor" stroke-width="2.200" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  b.appendChild(dot);
  return b;
}
function iconButton(act, label, cls) {
  const b = el('button', cls || 'icon-btn');
  b.dataset.act = act;
  b.setAttribute('aria-label', label);
  if (act === 'del') b.textContent = '×';
  else b.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><g fill="currentColor"><circle cx="6" cy="12" r="1.900"/><circle cx="12" cy="12" r="1.900"/><circle cx="18" cy="12" r="1.900"/></g></svg>';
  return b;
}
function renderList() {
  const ul = $('list');
  ul.replaceChildren();
  if (tab === 'hist') {
    const done = items.filter(i => i.done).sort((a, b) => (b.dt || 0) - (a.dt || 0));
    if (!done.length) ul.appendChild(el('li', 'empty', '做完的事会留在这里'));
    let last = null;
    done.forEach(i => {
      const day = i.dt ? dayOf(i.dt) : '';
      if (day !== last) ul.appendChild(el('li', 'day', day ? dayLabel(day) : '更早'));
      last = day;
      const li = el('li', 'item done');
      li.dataset.id = i.id;
      const copy = el('div', 'copy');
      copy.appendChild(el('span', 'title', textOf(i)));
      li.append(checkButton('恢复：' + textOf(i)), copy, iconButton('del', '删除：' + textOf(i)));
      ul.appendChild(li);
    });
    return;
  }
  const list = openCat(tab).sort((a, b) => (b.t || 0) - (a.t || 0));
  if (!list.length) ul.appendChild(el('li', 'empty', tab === 'now' ? '立刻要做的会在这里' : '先放着的想法会在这里'));
  list.forEach(i => {
    const li = el('li', 'item');
    li.dataset.id = i.id;
    const main = el('button', 'row-main');
    main.dataset.act = 'focus';
    const copy = el('span', 'copy');
    copy.appendChild(el('span', 'title', textOf(i)));
    if (i.m) copy.appendChild(el('span', 'tag', mLabel(i.m)));
    main.append(copy, el('span', 'go', '专注'));
    li.append(checkButton('完成：' + textOf(i)), main, iconButton('more', '更多：' + textOf(i)));
    ul.appendChild(li);
  });
}

/* Composer: just the textarea until it is focused or has text; then chips and add buttons. */
let composerHold = false;
let composerTimer = 0;
const INPUT_MAX_ROWS = 5;
function growInput() {
  const ta = $('input');
  ta.style.height = 'auto';
  const cs = getComputedStyle(ta);
  const extra = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom) + 4;
  const max = Math.ceil((parseFloat(cs.lineHeight) || 23) * INPUT_MAX_ROWS + extra);
  ta.style.height = Math.min(ta.scrollHeight + 4, max) + 'px';
  ta.style.overflowY = ta.scrollHeight + 4 > max ? 'auto' : 'hidden';
}
function syncComposer() {
  const box = $('composer');
  const open = composerHold || selM !== 0 || $('input').value !== '' || box.contains(document.activeElement);
  box.classList.toggle('open', open);
  $('composerMore').toggleAttribute('inert', !open);
}
function markEsts(box, m) {
  box.querySelectorAll('button').forEach(b => {
    const on = +b.dataset.m === m;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
}
function putItem(text, cat, m) {
  const it = { id: newId(), text, cat, done: false, t: Date.now() };
  if (m) it.m = m;
  items.push(it);
  save();
  return it;
}
function addItem(cat) {
  const v = $('input').value.trim();
  if (!v) { $('input').focus(); return; }
  putItem(v, cat, selM);
  selM = 0;
  markEsts($('ests'), 0);
  $('input').value = '';
  $('input').blur();
  growInput();
  syncComposer();
  tab = cat;
  render();
  toast(cat === 'now' ? '记下了，先回到手头的事' : '先放着，以后再做');
}
function toggleItem(it) {
  it.done = !it.done;
  it.dt = it.done ? Date.now() : 0;
  it.u = Date.now();
  save();
  if (!it.done) {
    unplant(it.id);
    render();
    toast('放回「' + (it.cat === 'long' ? '长期想做' : '立刻去做') + '」了');
    return;
  }
  const info = plant(it.id, it.dt);
  confetti();
  render();
  toast(info ? '做完了，得到「' + info.tree.name + '」' : '做完了', { tree: info && info.tree, undo: () => { const x = itemById(it.id); if (x && x.done) toggleItem(x); } });
  celebrate(info);
}
function deleteItem(it) {
  const idx = items.indexOf(it);
  if (idx < 0) return;
  items.splice(idx, 1);
  save();
  render();
  toast('已删除', { undo: () => {
    items.splice(Math.min(idx, items.length), 0, Object.assign(it, { u: Date.now() }));
    save();
    render();
  } });
}
/* A sheet can stay open while a sync replaces the data, so it keeps the id and looks the idea up again. */
function withItem(id, fn) {
  const it = itemById(id);
  if (it) fn(it);
  else toast('这条已经在别的设备上删掉了');
}
function sheetText(panel, id, value, placeholder, rows) {
  const ta = el('textarea', 'sheet-input');
  ta.id = id;
  ta.rows = rows;
  ta.value = value;
  if (placeholder) ta.placeholder = placeholder;
  ta.setAttribute('aria-label', placeholder || '内容');
  panel.appendChild(ta);
  setTimeout(() => { if (ta.isConnected && isOpen('sheet')) ta.focus(); }, 280);
  return ta;
}
/* A key that belongs to the Chinese input method; Safari only marks it with 229. */
function inIme(e) { return e.isComposing || e.keyCode === 229; }
function onEnter(ta, fn) {
  ta.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey && !inIme(e)) { e.preventDefault(); fn(); }
  });
}
function openSplit(it) {
  const id = it.id;
  openSheet(panel => {
    panel.append(el('h3', 'sheet-title', '拆出 5 分钟的第一步'), el('p', 'sheet-note', textOf(it)));
    const ta = sheetText(panel, 'splitInput', '', '比如：只打开文档，写第一句', 3);
    const go = () => {
      const v = ta.value.trim();
      if (!v) { ta.focus(); return; }
      pickId = putItem(v + '（' + textOf(itemById(id) || it) + '）', 'now', 5).id;
      tab = 'now';
      closeSheet();
      setView('notes');
      toast('第一步放进立刻去做了');
    };
    onEnter(ta, go);
    sheetButton(panel, '放进立刻去做', 'btn primary block', go);
  });
}
function openRewrite(it) {
  const id = it.id;
  let m = Number(it.m) || 0;
  openSheet(panel => {
    panel.appendChild(el('h3', 'sheet-title', '修改'));
    const ta = sheetText(panel, 'editInput', textOf(it), '', 3);
    const row = $('ests').cloneNode(true);
    row.removeAttribute('id');
    markEsts(row, m);
    row.addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b) return;
      m = m === +b.dataset.m ? 0 : +b.dataset.m;
      markEsts(row, m);
    });
    panel.appendChild(row);
    const go = () => {
      const v = ta.value.trim();
      if (!v) { ta.focus(); return; }
      closeSheet();
      withItem(id, x => {
        Object.assign(x, { text: v, u: Date.now() });
        if (m) x.m = m;
        else delete x.m;
        save();
        render();
        toast('改好了');
      });
    };
    onEnter(ta, go);
    sheetButton(panel, '保存', 'btn primary block', go);
  });
}
function openActions(it) {
  const id = it.id;
  openSheet(panel => {
    panel.appendChild(el('h3', 'sheet-title', textOf(it)));
    if (it.cat === 'long') sheetButton(panel, '拆出 5 分钟的第一步', 'sheet-action', () => openSplit(it));
    sheetButton(panel, '修改', 'sheet-action', () => openRewrite(it));
    sheetButton(panel, it.cat === 'now' ? '移到长期想做' : '移到立刻去做', 'sheet-action', () => {
      closeSheet();
      withItem(id, x => {
        x.cat = x.cat === 'now' ? 'long' : 'now';
        x.u = Date.now();
        save();
        render();
        toast(x.cat === 'long' ? '移到长期想做了' : '移到立刻去做了');
      });
    });
    sheetButton(panel, '删除', 'sheet-action danger', () => { closeSheet(); withItem(id, deleteItem); });
  });
}
/* A thought during a focus round: written down without stopping the timer. */
function openQuickNote() {
  openSheet(panel => {
    panel.append(el('h3', 'sheet-title', '记一下'), el('p', 'sheet-note', '计时没有停，记完接着做。'));
    const ta = sheetText(panel, 'noteInput', '', '突然想到的事', 2);
    const add = cat => {
      const v = ta.value.trim();
      if (!v) { ta.focus(); return; }
      putItem(v, cat);
      closeSheet();
      toast('记下了');
    };
    onEnter(ta, () => add('now'));
    const pair = el('div', 'pair');
    sheetButton(pair, '立刻去做', 'btn now', () => add('now'));
    sheetButton(pair, '长期想做', 'btn soft', () => add('long'));
    panel.appendChild(pair);
  });
}

/* ---------- focus timer ---------- */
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
  if (!isOpen('focus')) { document.title = DOC_TITLE; return; }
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
  $('fKicker').textContent = { focus: '专注', done: '这一轮完成', break: '休息', ask: '休息好了' }[mode] || '专注';
  if (mode === 'done') {
    $('fPrimary').textContent = '休息 5 分钟';
    $('fDone').textContent = '标记做完';
    $('fHint').textContent = forest && forest.focusBonus
      ? '先休息一下，再决定继续还是换一件。下一张贴纸更可能是稀有的。'
      : '先休息一下，再决定继续还是换一件。';
  } else if (mode === 'break') {
    $('fPrimary').textContent = running ? '暂停' : '继续';
    $('fHint').textContent = '起来走走，喝口水，看看远处。';
  } else if (mode === 'ask') {
    $('fHint').textContent = '';
  } else {
    $('fPrimary').textContent = running ? '暂停' : (started ? '继续' : '开始');
    $('fDone').textContent = '做完了';
    $('fHint').textContent = '只做这一件。想到别的，点右上角记一下。';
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
  grantBonus();
  clearSession();
  mode = 'done';
  left = 0;
  setRing(1);
  applyStage('tree');
  syncFocusUI();
  setDocTitle();
  confetti();
  chime();
  vibrate([300, 150, 300]);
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
  const it = items.find(i => i.id === id && !i.done);
  if (!it) return;
  if (isOpen('sheet')) closeSheet();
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
  markLens();
  applyStage('sprout');
  setRing(0);
  syncFocusUI();
  setDocTitle();
  showLayer('focus');
}
function endFocus() {
  stopTick();
  running = false;
  dropWake();
  clearSession();
  hideLayer('focus');
  document.title = DOC_TITLE;
  render();
  if (pendingReveal) {
    const info = pendingReveal;
    pendingReveal = null;
    setTimeout(() => celebrate(info), 280);
  }
}
function completeFocused() {
  const it = itemById(focusId);
  if (it && !it.done) toggleItem(it);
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
  if (document.hidden || !running || !isOpen('focus')) return;
  step();
  if (!running) return;
  if (!tick) tick = setInterval(step, 500);
  holdWake();
}
function restoreSession() {
  const s = loadRaw(SESSION_KEY);
  if (!s || typeof s !== 'object') return;
  const it = items.find(i => i.id === String(s.focusId) && !i.done);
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
  const others = (openCat('now').length ? openCat('now') : openCat('long')).filter(i => i.id !== current);
  if (!others.length) {
    endFocus();
    toast('没有别的事了');
    return;
  }
  const p = others[Math.floor(Math.random() * others.length)];
  pickId = p.id;
  startFocus(p.id);
}


/* ---------- backup ---------- */
function exportBackup() {
  giveFile('eureka-backup-' + today() + '.json', JSON.stringify({ items, st, forest, daily: window.Daily.get() }), 'application/json');
}
async function readBackup(file) {
  let data = null;
  try { data = JSON.parse(await file.text()); } catch (e) { /* not JSON */ }
  if (!isObj(data) || (!Array.isArray(data.items) && !isObj(data.st) && !isObj(data.daily))) { toast('这个文件读不了'); return; }
  const hasForest = isObj(data.forest) && Array.isArray(data.forest.planted);
  openSheet(panel => {
    panel.appendChild(el('h3', 'sheet-title', '用备份替换现在的数据？'));
    panel.appendChild(el('p', 'sheet-note', isObj(data.daily)
      ? '打卡、小胜利、念头、计划和贴纸都会换成备份里的。'
      : '这份备份只有念头' + (hasForest ? '和贴纸' : '') + '，会换成备份里的；打卡和小胜利不变。'));
    sheetButton(panel, '替换', 'btn primary block', () => {
      if (Array.isArray(data.items)) items = sanitizeItems(data.items);
      if (isObj(data.st)) st = data.st;
      if (hasForest) {
        // check-in trees belong to the check-ins, which this file may not have
        const kept = isObj(data.daily) ? [] : forest.planted.filter(p => /^[hgp]:/.test(p.taskId || ''));
        applyForestBackup(data.forest);
        kept.forEach(p => { if (!treeFor(p.taskId)) forest.planted.push(p); });
      } else if (Array.isArray(data.items)) reconcileForest();
      if (isObj(data.daily)) { window.Daily.set(data.daily); window.Daily.save(); }
      tidyData();
      pickId = null;
      save();
      saveS();
      saveForest();
      closeSheet();
      render();
      toast('已经恢复');
    });
    sheetButton(panel, '取消', 'btn soft block', closeSheet);
  });
}

/* ---------- wiring ---------- */
function bind() {
  document.querySelectorAll('.tabbar button').forEach(b => {
    b.addEventListener('click', () => { window.Daily.toThisWeek(); setView(b.dataset.view); });
  });
  document.querySelectorAll('[data-add]').forEach(b => {
    b.addEventListener('click', () => addItem(b.dataset.add));
  });
  $('ests').addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    selM = selM === +b.dataset.m ? 0 : +b.dataset.m;
    markEsts($('ests'), selM);
    syncComposer();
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
  onEnter($('input'), () => addItem(selM >= 60 ? 'long' : 'now'));
  $('segs').addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    tab = b.dataset.tab;
    renderTabs();
    renderList();
  });
  $('list').addEventListener('click', e => {
    const btn = e.target.closest('[data-act]');
    const li = btn && btn.closest('li');
    const it = li && itemById(li.dataset.id);
    if (!it) return;
    ({ toggle: toggleItem, focus: x => startFocus(x.id), more: openActions, del: deleteItem })[btn.dataset.act](it);
  });
  $('pickShuffle').addEventListener('click', () => { choose(); renderPick(); });
  $('pickFocus').addEventListener('click', () => { if (pickId) startFocus(pickId); });
  $('pickSplit').addEventListener('click', () => { const it = itemById(pickId); if (it) openSplit(it); });
  $('fPrimary').addEventListener('click', onPrimary);
  $('fDone').addEventListener('click', completeFocused);
  $('fExit').addEventListener('click', endFocus);
  $('fNote').addEventListener('click', openQuickNote);
  $('fCont').addEventListener('click', () => {
    const it = itemById(focusId);
    if (it && !it.done) { startFocus(focusId, true); return; }
    endFocus();
    toast('这件已经做完或删掉了');
  });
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
    if (e.key !== 'Escape' || inIme(e)) return;
    const top = LAYERS.find(isOpen);
    if (top === 'sheet') closeSheet();
    else if (top === 'focus') endFocus();
    else if (top && top !== 'gate') hideLayer(top);
  });
  document.addEventListener('visibilitychange', onVisible);
  window.addEventListener('pageshow', onVisible);
  window.addEventListener('focus', onVisible);
  $('openCodex').addEventListener('click', openCodex);
  $('closeCodex').addEventListener('click', () => hideLayer('codex'));
  $('revealOk').addEventListener('click', () => hideLayer('reveal'));
  $('openSettings').addEventListener('click', () => { $('settings').scrollTop = 0; window.Daily.renderSettings(); showLayer('settings'); });
  $('closeSettings').addEventListener('click', () => { hideLayer('settings'); render(); });
  $('exp').addEventListener('click', exportBackup);
  $('imp').addEventListener('click', () => $('impF').click());
  $('impF').addEventListener('change', e => {
    const f = e.target.files && e.target.files[0];
    e.target.value = '';
    if (f) readBackup(f);
  });
}

$('plantSlot').appendChild(makeTree('sprout'));
bind();
migrateForest();
// Ask the browser not to clear this site's data when space runs low.
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

/* A new version takes over by itself: at once if the page was only just opened, otherwise the
   next time the app comes back to the screen with nothing open. */
if ('serviceWorker' in navigator && location.search.indexOf('nosw=1') === -1) {
  const hadWorker = !!navigator.serviceWorker.controller;
  const idle = () => !LAYERS.some(isOpen) && !/^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName) && !$('input').value;
  let fresh = false;
  let reloading = false;
  const reload = () => {
    if (!fresh || reloading || !idle()) return;
    reloading = true;
    location.reload();
  };
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadWorker) return;
    fresh = true;
    if (performance.now() < 8000) reload();
  });
  let checked = Date.now();
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    reload();
    if (Date.now() - checked < 36e5) return;
    checked = Date.now();
    navigator.serviceWorker.getRegistration().then(r => r && r.update()).catch(() => {});
  });
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
