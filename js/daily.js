'use strict';

/* Habits, check-ins, the week island, the journal, plans, settings and the phone gate.
   Loaded after app.js and uses its helpers (store, el, toast, openSheet, plant, today ...).
   Storage: eureka-daily-v1 = {
     habits: [{ id, name, min, ifThen, time:'HH:MM', unit, link, order, remind, color?, archived?, updatedAt }],
     checks: { 'YYYY-MM-DD': { habitId: { at, qty, note, hard, u? } } },   (days turn at 04:00, see today())
     gates:  [{ id, app, at, choice: null|'do'|'close'|'pass', habitId? }],
     journal:{ 'YYYY-MM-DD': { win, mood, text, at } },
     plans:  [{ id, text, date, done, at, doneAt?, u? }],
     vision: { text, at },
     settings: { pushOn, seeded, weekSeen?, evi? }
   } */
(function () {
  const DAILY_KEY = 'eureka-daily-v1';
  const HABIT_GOAL = 66;
  const MILESTONES = [HABIT_GOAL, 100, 200, 365, 500, 1000, 2000, 5000];
  const MAX_HABITS = 9;
  const EVIDENCE = [
    ['伦敦出租车司机', '要记住全城两万多条街的出租车司机，海马体后部比普通人更大，开车年数越久差别越明显。', 'Maguire 等，PNAS 2000'],
    ['弦乐手的左手', '小提琴、大提琴手管左手手指的大脑区域比不拉琴的人更大，越早开始练越明显。', 'Elbert 等，Science 1995'],
    ['中风后重新学动作', '限制好的那只手、每天反复用受影响的那只手练习，很多病人能恢复动作。大脑会为反复做的事重新分配地方。', '限制诱导运动疗法的临床研究'],
    ['平均 66 天', '新的每日习惯平均约 66 天变得自动；中间漏掉一次，对形成过程没有明显影响。', 'Lally 等，European Journal of Social Psychology 2010'],
    ['可以选择不打开', '在打开社交 App 前停一下、并且可以选择不打开，6 周后打开次数少了一半多。', 'Grüning 等，PNAS 2023']
  ];
  const MOODS = ['很好', '不错', '一般', '有点累', '难'];
  const WEEKDAYS = '一二三四五六日';

  let D;
  let gateId = null;
  let weekAt = '';        // Monday of the week shown on the progress page, '' for this week
  let dayShown = '';      // the day whose sheet is open
  let pastShown = 7;
  let slapped = '';       // the sticker that was just earned, animated once
  let drawnDay = '';

  /* ---------- data ---------- */
  /* updatedAt 0 marks "never touched here": on a new device the server's version then always wins. */
  function defaults() {
    return [
      { id: 'h-aes', name: '审美课程', min: '学 10 分钟', ifThen: '如果到了下午，我就学 10 分钟审美课', time: '15:00', unit: '分钟', link: '', order: 1 },
      { id: 'h-echo', name: '英语', min: '打开 Echo 开口说 1 分钟', ifThen: '如果吃完晚饭，我就打开 Echo 练英语', time: '19:00', unit: '分钟', link: 'https://echo.lucasai.cn', order: 2 },
      { id: 'h-kor', name: '多邻国韩语', min: '1 课', ifThen: '如果到了晚上 10 点，我就做 1 课多邻国', time: '22:00', unit: '课', link: 'duolingo://', order: 3 },
      { id: 'h-med', name: '冥想', min: '2 分钟', ifThen: '如果准备睡觉，我就先冥想 2 分钟', time: '23:00', unit: '分钟', link: '', order: 4 }
    ].map(h => Object.assign(h, { remind: true, updatedAt: 0 }));
  }
  function fix(v) {
    const d = isObj(v) ? v : {};
    ['habits', 'gates', 'plans'].forEach(k => { d[k] = Array.isArray(d[k]) ? d[k].filter(isObj) : []; });
    ['checks', 'journal'].forEach(k => { if (!isObj(d[k])) d[k] = {}; });
    if (!isObj(d.vision)) d.vision = { text: '', at: 0 };
    if (!isObj(d.settings)) d.settings = { pushOn: true };
    if (!d.settings.seeded && !d.habits.length) {
      d.habits = defaults();
      d.settings.seeded = true;
    }
    upgradeHabits(d);
    d.habits.sort((a, b) => (a.order || 0) - (b.order || 0));
    return d;
  }
  /* The first habit list had two English habits: they become one, kept on the Echo record, and the
     aesthetics course takes the afternoon. Past check-ins stay under the archived habit. */
  function upgradeHabits(d) {
    const talk = d.habits.find(h => h.id === 'h-talk');
    const echo = d.habits.find(h => h.id === 'h-echo');
    if (!talk || talk.archived || talk.name !== '开口说英语' || !echo || d.habits.some(h => h.id === 'h-aes')) return;
    const now = Date.now();
    const next = defaults();
    Object.assign(talk, { archived: true, updatedAt: now });
    Object.assign(echo, next.find(h => h.id === 'h-echo'), { remind: echo.remind, updatedAt: now });
    d.habits.push(next.find(h => h.id === 'h-aes'));
    d.habits.forEach(h => {
      const o = { 'h-aes': 1, 'h-echo': 2, 'h-kor': 3, 'h-med': 4 }[h.id];
      if (o && h.order !== o) Object.assign(h, { order: o, updatedAt: now });
    });
  }
  function load() { take(loadRaw(DAILY_KEY)); }
  /* Earlier versions left the tree standing when a check-in was cancelled. */
  function take(v) {
    D = fix(v);
    forest.planted = forest.planted.filter(p => {
      const m = /^h:([^:]+):(.+)$/.exec(p.taskId || '');
      return !m || checkOf(m[1], m[2]);
    });
  }
  function saveD() { store(DAILY_KEY, D); }
  load();

  function habits() { return D.habits.filter(h => !h.archived); }
  function habitById(id) { return D.habits.find(h => h.id === id) || null; }
  function checkOf(day, hid) { return (D.checks[day] || {})[hid] || null; }
  function countOn(day) { return habits().filter(h => checkOf(day, h.id)).length; }
  function daysOf(hid) { return Object.keys(D.checks).filter(day => isObj(D.checks[day]) && D.checks[day][hid]); }
  function weekDays(ws) { return [0, 1, 2, 3, 4, 5, 6].map(i => addDays(ws, i)); }
  function firstDay() {
    return Object.keys(D.checks).filter(k => /^\d{4}-\d{2}-\d{2}$/.test(k) && Object.keys(D.checks[k] || {}).length).sort()[0] || today();
  }
  function gatesIn(from, to) { return D.gates.filter(g => { const k = dayOf(g.at); return k >= from && k <= to; }); }
  function turned(g) { return g.filter(x => x.choice === 'do' || x.choice === 'close').length; }
  function hardWins(from, to) {
    let n = gatesIn(from, to).filter(g => g.choice === 'close').length;
    Object.keys(D.checks).forEach(day => {
      if (day >= from && day <= to) Object.values(D.checks[day] || {}).forEach(c => { if (c && c.hard) n++; });
    });
    return n;
  }
  /* Minutes into the day; a time before 04:00 belongs to the end of the day. */
  function mins(t) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(t || '');
    if (!m) return 9999;
    return (+m[1] < DAY_START ? 1440 : 0) + (+m[1]) * 60 + (+m[2]);
  }
  function amount(h, q) { return q ? (Math.round(q * 10) / 10 + ' ' + (h.unit || '')).trim() : ''; }
  function paint(node, h) {
    const k = Stickers.colorOf(h);
    node.style.setProperty('--c', k.c);
    node.style.setProperty('--soft', k.soft);
  }
  function art(h, cls) {
    const s = el('span', cls);
    s.innerHTML = Stickers.habitArt(h);
    return s;
  }
  function treeOf(taskId) {
    const p = treeFor(taskId);
    return p ? treeById(p.treeId) : null;
  }

  /* ---------- check-ins ---------- */
  /* When a check-in for an earlier day is filled in later, it is stamped with the habit's time. */
  function stampFor(h, day) {
    if (day === today()) return Date.now();
    const m = mins(h.time);
    return dayDate(day).getTime() + ((m === 9999 ? 720 : m) - 720) * 60000;
  }
  function check(hid, opts, day) {
    const h = habitById(hid);
    day = day || today();
    if (!h || checkOf(day, hid)) return;
    const rec = Object.assign({ at: stampFor(h, day), qty: 0, note: '', hard: false }, opts);
    D.checks[day] = Object.assign({}, D.checks[day], { [hid]: rec });
    saveD();
    const key = 'h:' + day + ':' + hid;
    const info = plant(key, rec.at, rec.hard);
    slapped = key;
    const isToday = day === today();
    const all = isToday && countOn(day) === habits().length;
    if (all) { grantBonus(day); confetti(); }
    vibrate(20);
    render();
    slapped = '';
    toast(all ? '全部完成，下一张贴纸更可能是稀有的'
      : !isToday ? dateText(day) + '补上了'
      : D.vision.text ? '又为「' + shortVision() + '」投了一票'
      : info ? '得到「' + info.tree.name + '」贴纸' : '打卡了',
    { tree: info && info.tree, undo: () => { uncheck(hid, day, true); if (dayShown === day) openDay(day); } });
    celebrate(info);
    if (window.EurekaSync) window.EurekaSync.schedule(0);
  }
  function uncheck(hid, day, quiet) {
    const rec = checkOf(day, hid);
    if (!rec) return;
    const key = 'h:' + day + ':' + hid;
    const tree = treeFor(key);
    const before = [forest.focusBonus, forest.bonusFrom];
    delete D.checks[day][hid];
    if (!Object.keys(D.checks[day]).length) delete D.checks[day];
    saveD();
    revokeBonus(day);
    unplant(key);
    const after = [forest.focusBonus, forest.bonusFrom];
    render();
    // undo puts back exactly what was there, sticker and bonus included
    if (!quiet) toast('取消了', { undo: () => {
      if (checkOf(day, hid)) return;
      D.checks[day] = Object.assign({}, D.checks[day], { [hid]: Object.assign(rec, { u: Date.now() }) });   // u: so another device can tell it is back
      saveD();
      if (tree && !treeFor(key)) forest.planted.push(tree);
      if (forest.focusBonus === after[0] && forest.bonusFrom === after[1]) [forest.focusBonus, forest.bonusFrom] = before;
      saveForest();
      render();
      if (dayShown === day) openDay(day);
      if (window.EurekaSync) window.EurekaSync.schedule(0);
    } });
    if (window.EurekaSync) window.EurekaSync.schedule(0);
  }
  function shortVision() {
    const t = (D.vision.text || '').split(/[\n，,。；;]/)[0].trim();
    return t.length > 14 ? t.slice(0, 14) + '…' : t;
  }
  function go(h) {
    if (/^https?:\/\//.test(h.link)) window.open(h.link, '_blank', 'noopener');
    else location.href = h.link;
    setTimeout(() => toast('做完回来点一下格子'), 400);
  }

  /* ---------- one habit on one day ---------- */
  function field(panel, label, type, value) {
    const row = el('label', 'field');
    const inp = el('input', 'field-input');
    inp.type = type;
    inp.value = value || '';
    row.append(el('span', null, label), inp);
    panel.appendChild(row);
    return inp;
  }
  function pressChip(label, on) {
    const b = el('button', 'chip', label);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
    b.addEventListener('click', () => b.setAttribute('aria-pressed', b.getAttribute('aria-pressed') === 'true' ? 'false' : 'true'));
    return b;
  }
  function isPressed(b) { return b.getAttribute('aria-pressed') === 'true'; }
  function openDetail(hid, day, back) {
    const h = habitById(hid);
    if (!h) return;
    const rec = checkOf(day, hid);
    const leave = () => { if (back) openDay(day); else closeSheet(); };
    openSheet(panel => {
      panel.appendChild(el('h3', 'sheet-title', h.name));
      if (h.ifThen) panel.appendChild(el('p', 'sheet-note', h.ifThen));
      if (h.link && !rec) sheetButton(panel, '打开', 'btn soft block', () => { closeSheet(); go(h); });
      const qty = field(panel, h.unit ? '做了多少（' + h.unit + '）' : '做了多少', 'number', rec && rec.qty);
      qty.inputMode = 'decimal';
      qty.min = '0';
      const note = field(panel, '一句话', 'text', rec && rec.note);
      const hard = pressChip('有点难', rec && rec.hard);
      panel.appendChild(hard);
      sheetButton(panel, rec ? '保存' : '打卡', 'btn primary block', () => {
        const opts = { qty: Math.max(0, Number(qty.value) || 0), note: note.value.trim(), hard: isPressed(hard) };
        const now = checkOf(day, hid);
        leave();
        if (now) {
          Object.assign(now, opts);
          saveD();
          render();
          if (back) openDay(day);
          toast('改好了');
        } else check(hid, opts, day);
      });
      if (rec) sheetButton(panel, '取消这次打卡', 'sheet-action danger', () => { uncheck(hid, day); leave(); });
      sheetButton(panel, '修改这件事', 'sheet-action', () => openEdit(hid));
    });
  }

  /* ---------- one day ---------- */
  function openDay(day) {
    const t = today();
    let j = null;
    openSheet(panel => {
      const head = el('div', 'day-head');
      const step = (n, label, d) => {
        const b = el('button', 'step-btn');
        b.setAttribute('aria-label', label);
        b.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="' + d + '" fill="none" stroke="currentColor" stroke-width="2.800" stroke-linecap="round" stroke-linejoin="round"/></svg>';
        b.disabled = n > 0 && day >= t;
        b.addEventListener('click', () => openDay(addDays(day, n)));
        return b;
      };
      head.append(step(-1, '前一天', 'M15 5l-7 7 7 7'), el('h3', 'sheet-title', dayLabel(day)), step(1, '后一天', 'M9 5l7 7-7 7'));
      panel.appendChild(head);
      shownHabits([day]).forEach(h => {
        const rec = checkOf(day, h.id);
        const b = el('button', 'day-row' + (rec ? ' done' : ''));
        paint(b, h);
        b.innerHTML = Stickers.habitArt(h);
        const copy = el('span');
        copy.appendChild(el('b', null, h.name));
        const bits = rec ? [amount(h, rec.qty), rec.hard ? '有点难' : '', rec.note].filter(Boolean).join('，') : day === t ? '打卡' : '补上';
        if (bits) copy.appendChild(el('small', null, bits));
        b.appendChild(copy);
        const tree = rec && treeOf('h:' + day + ':' + h.id);
        if (tree) b.appendChild(Stickers.treeImg(tree));
        b.addEventListener('click', () => {
          if (checkOf(day, h.id)) { openDetail(h.id, day, true); return; }
          check(h.id, null, day);
          openDay(day);
        });
        panel.appendChild(b);
      });
      const box = el('div');
      panel.appendChild(box);
      j = journal(box, day);
    }, () => { dayShown = ''; j.commit(); render(); });
    dayShown = day;
  }

  /* ---------- journal ---------- */
  /* The one line, the mood and the longer text of one day. Typing is saved after a short pause and
     always to the day it was written for, even if the page stays open past the end of that day. */
  const journals = new Set();
  function journal(box, day) {
    const uid = 'j' + day + (box.id || 'sheet');
    box.replaceChildren();
    const rec = () => D.journal[day] || {};
    const win = el('input', 'field-input');
    win.type = 'text';
    win.maxLength = 200;
    win.placeholder = '比如：组会前没刷手机';
    win.enterKeyHint = 'done';
    win.setAttribute('aria-label', dayLabel(day) + '的小胜利');
    const moods = el('div', 'moods');
    moods.setAttribute('role', 'group');
    moods.setAttribute('aria-label', '心情');
    MOODS.forEach(m => {
      const b = el('button');
      b.dataset.mood = m;
      b.innerHTML = Stickers.face(m);
      b.appendChild(el('span', null, m));
      moods.appendChild(b);
    });
    const text = el('textarea', 'sheet-input j-more');
    text.rows = 3;
    text.placeholder = '想多写一点就写在这里';
    text.setAttribute('aria-label', '多写一点');
    text.id = uid;
    box.append(win, moods, text);
    let timer = 0;
    const put = patch => {
      const next = Object.assign({}, rec(), patch, { at: Date.now() });
      if (next.win || next.mood || next.text) D.journal[day] = next;
      else delete D.journal[day];
      saveD();
    };
    const api = {
      day,
      commit() {
        clearTimeout(timer);
        timer = 0;
        if (!api.dirty) return;
        api.dirty = false;
        const v = { win: win.value.trim(), text: text.value.trim() };
        if (v.win !== (rec().win || '') || v.text !== (rec().text || '')) put(v);
      },
      refresh() {
        if (!box.isConnected) { journals.delete(api); return; }
        if (!api.dirty) {
          if (win.value.trim() !== (rec().win || '')) win.value = rec().win || '';
          if (text.value.trim() !== (rec().text || '')) text.value = rec().text || '';
        }
        moods.classList.toggle('picked', !!rec().mood);
        moods.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', b.dataset.mood === rec().mood ? 'true' : 'false'));
        text.hidden = !(text.value || win.value || rec().mood || box.contains(document.activeElement));
      },
      dirty: false
    };
    const typed = () => {
      api.dirty = true;
      clearTimeout(timer);
      timer = setTimeout(api.commit, 500);
      api.refresh();
    };
    win.addEventListener('input', typed);
    text.addEventListener('input', typed);
    win.addEventListener('keydown', e => { if (e.key === 'Enter' && !inIme(e)) win.blur(); });
    box.addEventListener('focusin', () => api.refresh());
    box.addEventListener('focusout', () => { api.commit(); setTimeout(() => api.refresh(), 200); });
    moods.addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b) return;
      api.commit();
      put({ mood: rec().mood === b.dataset.mood ? '' : b.dataset.mood });
      api.refresh();
    });
    journals.add(api);
    api.refresh();
    return api;
  }
  function commitJournals() { journals.forEach(j => j.commit()); }

  /* ---------- today page ---------- */
  const TILE_GO = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 16 17 7M9.500 7H17v7.500" fill="none" stroke="currentColor" stroke-width="2.600" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  let todayJournal = null;
  function tile(h, day) {
    const rec = checkOf(day, h.id);
    const key = 'h:' + day + ':' + h.id;
    const li = el('li', 'tile' + (rec ? ' done' : ''));
    li.dataset.hid = h.id;
    paint(li, h);
    const main = el('button', 'tile-main');
    main.dataset.act = 'toggle';
    const n = daysOf(h.id).length;
    const sub = rec ? ['第 ' + n + ' 次', amount(h, rec.qty)].filter(Boolean).join('，') : h.min || '';
    main.setAttribute('aria-label', rec ? h.name + '，已完成，' + sub : '打卡：' + h.name + (h.time ? '，' + h.time : ''));
    main.append(el('span', 'tile-t', h.time || '今天'), art(h, 'tile-art'), el('span', 'tile-n', h.name));
    if (sub) main.appendChild(el('span', 'tile-s', sub));
    li.appendChild(main);
    const tree = rec && treeOf(key);
    if (tree) {
      const img = Stickers.treeImg(tree, 'tile-tree' + (slapped === key ? ' slap' : ''));
      img.style.setProperty('--tilt', (h.id.length % 2 ? 7 : -5) + 'deg');
      li.appendChild(img);
    }
    if (h.link && !rec) {
      const b = el('button', 'tile-go');
      b.dataset.act = 'go';
      b.setAttribute('aria-label', '打开' + h.name);
      b.innerHTML = TILE_GO;
      li.appendChild(b);
    }
    li.appendChild(iconButton('more', h.name + '的详情', 'tile-more'));
    return li;
  }
  function renderToday() {
    const t = today();
    const list = habits();
    const done = countOn(t);
    $('bandDate').textContent = dateText(t) + ' 周' + '日一二三四五六'[dayDate(t).getDay()];
    $('ritCount').textContent = String(done);
    $('ritTotal').textContent = '/' + list.length;
    $('ritLabel').textContent = list.length && done === list.length ? '今天全部完成' : '今天完成';
    const nth = dayDiff(firstDay(), t) + 1;
    $('pill').textContent = '第 ' + nth + ' 天';
    $('ritNote').hidden = new Date().getHours() >= DAY_START;
    $('ritNote').textContent = '凌晨 ' + DAY_START + ' 点前做的，都算在 ' + dateText(t) + '。';

    const ul = $('ritList');
    const at = document.activeElement && ul.contains(document.activeElement)
      ? [document.activeElement.closest('li').dataset.hid, document.activeElement.dataset.act] : null;
    ul.dataset.day = t;
    ul.replaceChildren(...list.map(h => tile(h, t)));
    if (at) {
      const li = Array.from(ul.children).find(x => x.dataset.hid === at[0]);
      const b = li && (li.querySelector('[data-act="' + at[1] + '"]') || li.querySelector('.tile-main'));
      if (b) b.focus({ preventScroll: true });
    }

    if (!todayJournal || todayJournal.day !== t) {
      if (todayJournal) todayJournal.commit();
      journals.delete(todayJournal);
      todayJournal = journal($('todayJournal'), t);
    } else todayJournal.refresh();

    const g = gatesIn(t, t);
    $('todayGate').hidden = !g.length;
    $('todayGateWant').textContent = String(g.length);
    $('todayGateN').textContent = String(turned(g));

    renderDays(t, nth);
    const end = addDays(t, 7);
    const soon = D.plans.filter(p => !p.done && p.date >= t && p.date <= end).sort((a, b) => a.date < b.date ? -1 : 1);
    $('upcoming').hidden = !soon.length;
    $('upList').replaceChildren(...soon.map(p => rowItem(p.date, p.text)));
    $('weekBanner').hidden = dayDate(t).getDay() !== 1 || D.settings.weekSeen === t || firstDay() >= t;
  }
  function rowItem(day, text, mood, onTap, label) {
    const li = el('li');
    const box = onTap ? el('button') : li;
    box.append(el('span', 'row-day', label || dayLabel(day)), el('span', 'row-text', text));
    if (mood) {
      const f = el('span', 'row-face');
      f.innerHTML = Stickers.face(mood);
      box.appendChild(f);
    }
    if (onTap) { box.addEventListener('click', onTap); li.appendChild(box); }
    return li;
  }
  /* One block per habit; a stopped habit still shows on the days it was done. */
  function dayCell(day, t) {
    const blocks = shownHabits([day]).map(h => checkOf(day, h.id) ? Stickers.colorOf(h).c : '');
    return { key: day, blocks, any: blocks.some(Boolean), today: day === t, future: day > t };
  }
  function shownHabits(days) { return D.habits.filter(h => !h.archived || days.some(d => checkOf(d, h.id))); }
  function putQuilt(box, opts, label) {
    const q = Stickers.quilt(opts);
    q.svg.setAttribute('aria-label', label);
    q.svg.addEventListener('click', e => { const c = q.at(e); if (c && !c.future) openDay(c.key); });
    box.replaceChildren(q.svg);
  }
  function renderDays(t, nth) {
    const start = nth <= HABIT_GOAL ? firstDay() : addDays(t, 1 - HABIT_GOAL);
    const cells = [];
    for (let i = 0; i < HABIT_GOAL; i++) cells.push(dayCell(addDays(start, i), t));
    const active = cells.filter(c => c.any).length;
    $('daysTitle').textContent = nth <= HABIT_GOAL ? '66 天' : '最近 66 天';
    $('daysNote').textContent = active ? active + ' 天做过' : '';
    putQuilt($('days66'), { cells, cols: 11, size: 26, gap: 5 }, '66 天里有 ' + active + ' 天做过至少一件');
  }

  /* ---------- progress page ---------- */
  function renderProgress() {
    const t = today();
    const ws = weekStart(t);
    const vt = (D.vision.text || '').trim();
    $('visionText').textContent = vt || '写下你想成为的人';
    const votes = weekDays(ws).reduce((n, d) => n + Object.keys(D.checks[d] || {}).length, 0);
    $('visionVotes').textContent = vt ? '这周投了 ' + votes + ' 票，每次打卡算一票' : '比如：能用韩语聊天、英语口语流利的我';
    renderWeek(t);
    renderYear(t);

    $('pathList').replaceChildren(...D.habits.filter(h => !h.archived || daysOf(h.id).length).map(h => {
      const days = daysOf(h.id);
      const n = days.length;
      const goal = MILESTONES.find(m => n < m) || n;
      const li = el('li', 'path');
      paint(li, h);
      const top = el('div', 'path-top');
      const count = el('span', null, String(n));
      count.appendChild(el('small', null, ' / ' + goal + ' 次'));
      top.append(el('b', null, h.name), count);
      const bar = el('div', 'path-bar');
      const fill = el('i');
      fill.style.width = Math.min(100, n / goal * 100) + '%';
      bar.appendChild(fill);
      const total = amount(h, days.reduce((s, d) => s + (Number(D.checks[d][h.id].qty) || 0), 0));
      li.append(art(h, 'path-art'), top, bar);
      const bits = [h.archived ? '已停用' : '', total && h.unit ? '累计 ' + total : ''].filter(Boolean);
      if (bits.length) { const p = el('p', 'meta', bits.join('，')); p.style.gridColumn = '2'; li.appendChild(p); }
      return li;
    }));

    const recent = [];
    forest.planted.slice().sort((a, b) => b.at - a.at).forEach(p => { if (recent.length < 6 && !recent.includes(p.treeId)) recent.push(p.treeId); });
    $('codexFrac').textContent = new Set(forest.planted.map(p => p.treeId)).size + '/' + TREES.length;
    const strip = recent.filter(treeById).map(id => Stickers.treeImg(treeById(id)));
    TREES.filter(x => !recent.includes(x.id)).slice(0, 6 - strip.length).forEach(x => strip.push(Stickers.treeImg(x, 'locked')));
    $('openCodex').replaceChildren(...strip);
    renderEvidence();
  }
  /* The day a tree belongs to: its check-in's day, otherwise the day it was planted. */
  function plantDay(p) {
    const m = /^h:(\d{4}-\d{2}-\d{2}):/.exec(p.taskId || '');
    return m ? m[1] : dayOf(p.at || 0);
  }
  function weekName(ws, t) {
    const n = dayDiff(ws, weekStart(t)) / 7;
    if (n < 2) return n ? '上周' : '这周';
    const end = addDays(ws, 6);
    return dateText(ws) + ' 到 ' + (end.slice(5, 7) === ws.slice(5, 7) ? dayDate(end).getDate() + '日' : dateText(end));
  }
  function renderWeek(t) {
    const now = weekStart(t);
    const at = weekAt && weekAt < now ? weekAt : now;
    const days = weekDays(at);
    const end = days[6];
    const firstTree = forest.planted.reduce((m, p) => { const k = plantDay(p); return p.at && k < m ? k : m; }, firstDay());
    $('wkTitle').textContent = weekName(at, t);
    $('wkPrev').disabled = at <= weekStart(firstTree);
    $('wkNext').disabled = at >= now;

    const trees = forest.planted.filter(p => { const k = plantDay(p); return k >= at && k <= end && treeById(p.treeId); })
      .sort((a, b) => a.at - b.at)
      .map(p => ({ id: p.id, tree: treeById(p.treeId), flip: p.flip, label: treeById(p.treeId).name + '，' + dayLabel(plantDay(p)) }));
    Island.draw($('island'), trees, at === now ? new Date().getHours() : 12, openTree);
    if (!trees.length) $('island').appendChild(el('p', 'isle-empty', at === now ? '这周做完的第一件事，会种在这里' : '这一周没有贴纸'));

    const table = $('wkTable');
    table.replaceChildren(el('span'));
    days.forEach((d, i) => table.appendChild(el('span', 'wt-day' + (d === t ? ' today' : ''), WEEKDAYS[i])));
    shownHabits(days).forEach(h => {
      table.appendChild(el('span', 'wt-name', h.name));
      days.forEach(d => {
        const done = !!checkOf(d, h.id);
        const b = el('button', 'wt-cell' + (done ? ' done' : ''));
        paint(b, h);
        b.disabled = d > t;
        b.setAttribute('aria-label', dayLabel(d) + '，' + h.name + (done ? '，做了' : '，没有记录'));
        b.appendChild(el('i'));
        b.addEventListener('click', () => openDay(d));
        table.appendChild(b);
      });
    });

    const rows = [];
    const hard = hardWins(at, end);
    const line = text => { const li = el('li'); li.appendChild(el('span', null, text)); rows.push(li); };
    if (hard) line('赢了 ' + hard + ' 次难的，累计 ' + hardWins('', '9999') + ' 次');
    const g = gatesIn(at, end);
    if (g.length) line('想刷手机 ' + g.length + ' 次，' + turned(g) + ' 次关掉或转去做事');
    days.forEach((d, i) => {
      const j = D.journal[d];
      if (j && j.win) rows.push(rowItem(d, j.win, j.mood, () => openDay(d), '周' + WEEKDAYS[i]));
    });
    $('wkList').replaceChildren(...rows);
  }
  /* One column a week, starting with the first week of use, so a young year is not one empty wall. */
  function renderYear(t) {
    const box = $('year');
    const size = 18, gap = 4;
    const fit = Math.max(10, Math.floor((box.clientWidth - 32) / (size + gap)));
    const now = weekStart(t);
    const used = dayDiff(weekStart(firstDay()), now) / 7 + 1;
    const weeks = Math.min(53, Math.max(used, fit));
    const start = used > 53 ? addDays(now, -52 * 7) : weekStart(firstDay());
    const cells = [], labels = [];
    let active = 0;
    for (let i = 0; i < weeks * 7; i++) {
      const c = dayCell(addDays(start, i), t);
      cells.push(c);
      if (c.any) active++;
      const day = +c.key.slice(8);
      if (i % 7 === 0 && (i === 0 ? day <= 21 : day <= 7)) labels.push({ i, text: +c.key.slice(5, 7) + '月' });
    }
    $('heatNote').textContent = active ? active + ' 天做过' : '';
    putQuilt(box, { cells, rows: 7, size, gap, labels }, '这一年有 ' + active + ' 天做过至少一件');
    box.scrollLeft = used > fit ? box.scrollWidth : 0;
  }
  function renderEvidence() {
    const e = EVIDENCE[(D.settings.evi || 0) % EVIDENCE.length];
    $('eviTitle').textContent = e[0];
    $('eviBody').textContent = e[1];
    $('eviSrc').textContent = e[2];
  }
  function openVision() {
    openSheet(panel => {
      panel.append(el('h3', 'sheet-title', '想成为的我'), el('p', 'sheet-note', '每次打卡，都算为这个人投了一票。'));
      const ta = sheetText(panel, 'visionInput', D.vision.text || '', '能用韩语聊天、英语口语流利、晚上能安静下来的我', 3);
      sheetButton(panel, '保存', 'btn primary block', () => {
        D.vision = { text: ta.value.trim(), at: Date.now() };
        saveD();
        closeSheet();
        render();
      });
    });
  }

  /* ---------- notes page: plans and past days ---------- */
  function renderNotes() {
    const t = today();
    const past = Object.keys(D.journal).filter(k => k < t && D.journal[k] && (D.journal[k].win || D.journal[k].text)).sort().reverse();
    const rows = past.slice(0, pastShown).map(k => rowItem(k, D.journal[k].win || D.journal[k].text, D.journal[k].mood, () => openDay(k)));
    if (past.length > pastShown) {
      const li = el('li');
      sheetButton(li, '再往前看', 'text-btn', () => { pastShown += 30; renderNotes(); });
      rows.push(li);
    }
    $('jPast').replaceChildren(...rows);
    $('jPastBox').hidden = !past.length;

    const open = D.plans.filter(p => !p.done).sort((a, b) => (a.date || '9') < (b.date || '9') ? -1 : 1);
    const done = D.plans.filter(p => p.done).sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0)).slice(0, 5);
    $('planList').replaceChildren(...open.concat(done).map(p => {
      const li = el('li', 'item' + (p.done ? ' done' : ''));
      li.dataset.pid = p.id;
      const main = el('button', 'row-main');
      main.dataset.act = 'edit';
      const copy = el('span', 'copy');
      const late = !p.done && p.date && p.date < t;
      copy.append(el('span', 'title', p.text), el('span', 'tag', p.date ? dayLabel(p.date) + (late ? '，日期过了' : '') : '没定日期'));
      main.appendChild(copy);
      li.append(checkButton((p.done ? '恢复：' : '完成：') + p.text), main);
      return li;
    }));
  }
  function planById(id) { return D.plans.find(p => p.id === id) || null; }
  function togglePlan(p) {
    p.done = !p.done;
    p.doneAt = p.done ? Date.now() : 0;
    p.u = Date.now();
    saveD();
    if (!p.done) { unplant('p:' + p.id); render(); return; }
    const info = plant('p:' + p.id, p.doneAt);
    confetti();
    render();
    toast(info ? '计划完成，得到「' + info.tree.name + '」' : '计划完成', { tree: info && info.tree, undo: () => { const x = planById(p.id); if (x && x.done) togglePlan(x); } });
    celebrate(info);
  }
  function openPlan(id) {
    const p = planById(id);
    if (!p) return;
    openSheet(panel => {
      panel.appendChild(el('h3', 'sheet-title', '修改计划'));
      const text = field(panel, '计划', 'text', p.text);
      const date = field(panel, '日期', 'date', p.date);
      sheetButton(panel, '保存', 'btn primary block', () => {
        const x = planById(id);
        if (!text.value.trim()) { text.focus(); return; }
        if (x) Object.assign(x, { text: text.value.trim(), date: date.value, u: Date.now() });
        saveD();
        closeSheet();
        render();
      });
      sheetButton(panel, '删除', 'sheet-action danger', () => {
        const x = planById(id);
        D.plans = D.plans.filter(y => y !== x);
        saveD();
        closeSheet();
        render();
        if (x) toast('已删除', { undo: () => { D.plans.push(Object.assign(x, { u: Date.now() })); saveD(); render(); } });
      });
    });
  }

  /* ---------- export ---------- */
  function markdown() {
    const t = today();
    const lines = ['# Eureka 记录', ''];
    if (D.vision.text) lines.push('想成为的我：' + D.vision.text, '');
    const days = Array.from(new Set(Object.keys(D.checks).concat(Object.keys(D.journal)))).sort();
    for (let ws = weekStart(days[0] || t); ws <= t; ws = addDays(ws, 7)) {
      const wd = weekDays(ws);
      if (!wd.some(d => days.includes(d))) continue;
      lines.push('## ' + ws + ' 那周', '');
      D.habits.forEach(h => {
        const got = wd.filter(d => checkOf(d, h.id));
        if (!got.length && h.archived) return;
        const total = amount(h, got.reduce((s, d) => s + (Number(checkOf(d, h.id).qty) || 0), 0));
        lines.push('- ' + h.name + '：' + got.length + ' 天' + (total ? '，共 ' + total : ''));
      });
      const hard = hardWins(ws, wd[6]);
      if (hard) lines.push('- 赢了 ' + hard + ' 次难的');
      const g = gatesIn(ws, wd[6]);
      if (g.length) lines.push('- 想刷手机 ' + g.length + ' 次，' + turned(g) + ' 次关掉或转去做事');
      lines.push('');
      wd.forEach(d => {
        const j = D.journal[d] || {};
        const did = D.habits.filter(h => checkOf(d, h.id)).map(h => {
          const c = checkOf(d, h.id);
          const more = [amount(h, c.qty), c.hard ? '有点难' : '', c.note].filter(Boolean).join('，');
          return h.name + (more ? '（' + more + '）' : '');
        });
        if (!did.length && !j.win && !j.text && !j.mood) return;
        lines.push('### ' + d + (j.mood ? '（' + j.mood + '）' : ''));
        if (did.length) lines.push('做了：' + did.join('、'));
        if (j.win) lines.push('小胜利：' + j.win);
        if (j.text) lines.push('', j.text);
        lines.push('');
      });
    }
    const list = (title, rows) => { if (rows.length) lines.push('## ' + title, '', ...rows, ''); };
    list('计划', D.plans.map(p => '- [' + (p.done ? 'x' : ' ') + '] ' + p.text + (p.date ? '（' + p.date + '）' : '')));
    list('念头', items.map(i => '- [' + (i.done ? 'x' : ' ') + '] ' + textOf(i) + (i.cat === 'long' ? '（长期）' : '')));
    return lines.join('\n');
  }

  /* ---------- settings ---------- */
  function sortHabits() {
    D.habits.sort((a, b) => mins(a.time) - mins(b.time) || (a.order || 0) - (b.order || 0));
    D.habits.forEach((x, i) => { if (x.order !== i + 1) Object.assign(x, { order: i + 1, updatedAt: Date.now() }); });
  }
  function freeColor() {
    const used = habits().map(h => Stickers.colorIndex(h));
    const i = Stickers.COLORS.findIndex((c, k) => !used.includes(k));
    return i < 0 ? D.habits.length % Stickers.COLORS.length : i;
  }
  function openEdit(hid) {
    const h = hid ? habitById(hid) : { name: '', remind: true };
    if (!h) return;
    openSheet(panel => {
      panel.appendChild(el('h3', 'sheet-title', hid ? '修改这件事' : '加一件每天的事'));
      const name = field(panel, '名字', 'text', h.name);
      const min = field(panel, '最小版本，做到这个就算', 'text', h.min);
      const time = field(panel, '时间', 'time', h.time);
      const unit = field(panel, '记数单位，比如 课、分钟', 'text', h.unit);
      const link = field(panel, '打开的地址', 'text', h.link);
      const ifThen = field(panel, '如果…就…', 'text', h.ifThen);
      link.autocapitalize = 'off';
      const remind = pressChip('到点还没做就提醒', h.remind !== false);
      panel.appendChild(remind);
      sheetButton(panel, '保存', 'btn primary block', () => {
        if (!name.value.trim()) { name.focus(); return; }
        const address = link.value.trim();
        const next = {
          name: name.value.trim(), min: min.value.trim(), ifThen: ifThen.value.trim(),
          time: /^\d{2}:\d{2}/.test(time.value) ? time.value.slice(0, 5) : '', unit: unit.value.trim(),
          link: address && !/^[a-z][a-z0-9+.-]*:/i.test(address) ? 'https://' + address : /^(javascript|data):/i.test(address) ? '' : address,
          remind: isPressed(remind), updatedAt: Date.now()
        };
        const x = hid && habitById(hid);
        if (x) Object.assign(x, next);
        else D.habits.push(Object.assign({ id: 'h-' + Date.now().toString(36), color: freeColor(), order: D.habits.length + 1 }, next));
        sortHabits();
        saveD();
        closeSheet();
        render();
        toast(hid ? '改好了' : '加上了');
      });
      if (hid) sheetButton(panel, '停用这件事', 'sheet-action danger', () => setArchived(hid, true));
    });
  }
  function setArchived(hid, off) {
    const h = habitById(hid);
    if (!h) return;
    if (!off && habits().length >= MAX_HABITS) { toast('最多放 ' + MAX_HABITS + ' 件'); return; }
    Object.assign(h, { archived: off, updatedAt: Date.now() });
    saveD();
    closeSheet();
    render();
    toast(off ? '停用了，以前的记录都在' : '恢复了', off ? { undo: () => setArchived(hid, false) } : null);
  }
  function renderSettings() {
    $('habitList').replaceChildren(...habits().concat(D.habits.filter(h => h.archived)).map(h => {
      const li = el('li', h.archived ? 'off' : '');
      const b = el('button');
      b.innerHTML = Stickers.habitArt(h);
      const copy = el('span');
      copy.append(el('b', null, h.name), el('span', 'meta', h.archived ? '已停用，点一下恢复' : [h.time, h.remind === false ? '不提醒' : ''].filter(Boolean).join('，') || '不定时'));
      b.appendChild(copy);
      b.addEventListener('click', () => h.archived ? setArchived(h.id, false) : openEdit(h.id));
      li.appendChild(b);
      return li;
    }));
    $('habitAdd').hidden = habits().length >= MAX_HABITS;
    renderSync();
  }
  function renderSync() {
    const S = window.EurekaSync && window.EurekaSync.state;
    if (!S) return;
    $('syncOff').hidden = !(S.loggedIn === false && S.loginEnabled && S.wasIn);
    $('syncLogin').hidden = S.loggedIn !== false || !S.loginEnabled;
    $('syncIn').hidden = !S.loggedIn;
    const last = S.last ? new Date(S.last) : null;
    $('syncLine').textContent = S.loggedIn === null ? '现在连不上服务器，数据先存在这台设备，连上后会自动同步。'
      : !S.loggedIn ? (S.loginEnabled ? '登录后，手机和电脑用同一份数据，到点还没做会提醒。' : '服务器还没设置密码，数据只存在这台设备。')
      : S.error ? S.error
      : last ? '已同步，' + pad(last.getHours()) + ':' + pad(last.getMinutes()) : '正在同步…';
    $('pushOn').textContent = pushIsOn() ? '关掉提醒' : '打开提醒';
  }
  function pushIsOn() { return !!(window.EurekaSync.state.push && D.settings.pushOn !== false); }
  function bindSettings() {
    $('habitAdd').addEventListener('click', () => openEdit(null));
    $('syncLogin').addEventListener('submit', async e => {
      e.preventDefault();
      const pw = $('syncPw').value;
      if (!pw) { $('syncPw').focus(); return; }
      $('syncGo').disabled = true;
      const err = await window.EurekaSync.login(pw);
      $('syncGo').disabled = false;
      if (!err) $('syncPw').value = '';
      toast(err || '登录了');
      renderSettings();
    });
    $('syncOut').addEventListener('click', async () => {
      const err = await window.EurekaSync.logout();
      toast(err || '退出了，数据还在这台设备');
      renderSync();
    });
    $('pushOn').addEventListener('click', async () => {
      const off = pushIsOn();
      $('pushOn').disabled = true;
      try {
        const err = off ? '' : await window.EurekaSync.enablePush();
        if (!err) { D.settings.pushOn = !off; saveD(); }
        toast(err || (off ? '提醒关掉了' : '提醒打开了，马上会收到一条测试'));
      } catch (e) { toast('提醒没有打开成功，再试一次'); }
      $('pushOn').disabled = false;
      renderSync();
    });
    $('mdExport').addEventListener('click', () => giveFile('eureka-记录-' + today() + '.md', markdown(), 'text/markdown'));
    $('syncOff').addEventListener('click', () => $('openSettings').click());
  }

  /* ---------- gate page (opened by the iPhone shortcut) ---------- */
  function openGate(app) {
    app = String(app || '').slice(0, 30) || '这个 App';
    const g = { id: newId(), app, at: Date.now(), choice: null };
    D.gates.push(g);
    if (D.gates.length > 3000) D.gates = D.gates.slice(-3000);
    saveD();
    gateId = g.id;
    const t = today();
    $('gateApp').textContent = '你想打开 ' + app + '。';
    const todo = habits().filter(h => !checkOf(t, h.id)).slice(0, 3);
    $('gateTodoBox').hidden = !todo.length;
    $('gateTodo').replaceChildren(...todo.map(h => {
      const b = el('button', 'gate-do');
      b.dataset.hid = h.id;
      b.innerHTML = Stickers.habitArt(h);
      const copy = el('span');
      copy.appendChild(el('b', null, h.name));
      if (h.min) copy.appendChild(el('small', null, h.min));
      b.appendChild(copy);
      return b;
    }));
    $('gateNone').hidden = !!todo.length;
    $('gateDone').hidden = true;
    $('gateChoices').hidden = false;
    showLayer('gate');
  }
  function chooseGate(choice, hid) {
    const g = D.gates.find(x => x.id === gateId);
    if (!g || g.choice) return g;
    g.choice = choice;
    if (hid) g.habitId = hid;
    saveD();
    return g;
  }
  function closeGate() {
    hideLayer('gate');
    const u = new URL(location.href);
    u.searchParams.delete('gate');
    history.replaceState(null, '', u.pathname + u.search + u.hash);
    render();
  }
  function bindGate() {
    $('gateTodo').addEventListener('click', e => {
      const b = e.target.closest('.gate-do');
      const h = b && habitById(b.dataset.hid);
      if (!h) return;
      chooseGate('do', h.id);
      closeGate();
      if (h.link) location.href = h.link;
      else openDetail(h.id, today());
    });
    $('gateClose').addEventListener('click', () => {
      chooseGate('close');
      const info = plant('g:' + gateId, Date.now());
      const t = today();
      $('gateChoices').hidden = true;
      $('gateTodoBox').hidden = true;
      $('gateNone').hidden = true;
      $('gateDone').hidden = false;
      $('gateSticker').replaceChildren(...(info ? [Stickers.treeImg(info.tree)] : []));
      $('gateWins').textContent = '这周赢了 ' + hardWins(weekStart(t), t) + ' 次难的。';
      celebrate(info);
    });
    $('gatePass').addEventListener('click', () => {
      const g = chooseGate('pass');
      closeGate();
      location.href = 'shortcuts://run-shortcut?name=' + encodeURIComponent('Eureka 放行') + '&input=text&text=' + encodeURIComponent(g ? g.app : '');
    });
    $('gateBack').addEventListener('click', closeGate);
  }

  /* ---------- wiring ---------- */
  function draw(v) {
    drawnDay = today();
    if (v === 'home') renderToday();
    else if (v === 'stats') renderProgress();
    else renderNotes();
    if (isOpen('settings')) renderSettings();
  }
  function onNewDay() {
    if (document.visibilityState === 'visible' && today() !== drawnDay) { commitJournals(); render(); }
  }
  function bind() {
    $('ritList').addEventListener('click', e => {
      const btn = e.target.closest('[data-act]');
      if (!btn) return;
      const day = today();
      if ($('ritList').dataset.day !== day) { render(); return; }   // the page still showed yesterday
      const h = habitById(btn.closest('li').dataset.hid);
      if (!h) return;
      if (btn.dataset.act === 'go') go(h);
      else if (btn.dataset.act === 'toggle' && !checkOf(day, h.id)) check(h.id);
      else openDetail(h.id, day);
    });
    $('pill').addEventListener('click', () => { weekAt = ''; setView('stats'); });
    $('weekBanner').addEventListener('click', () => {
      D.settings.weekSeen = today();
      saveD();
      weekAt = addDays(weekStart(today()), -7);
      setView('stats');
      $('weekCard').scrollIntoView({ block: 'start' });
    });
    const step = n => {
      const now = weekStart(today());
      const next = addDays(weekAt || now, n);
      weekAt = next < now ? next : '';
      renderWeek(today());
    };
    $('wkPrev').addEventListener('click', () => step(-7));
    $('wkNext').addEventListener('click', () => step(7));
    $('visionEdit').addEventListener('click', openVision);
    $('eviNext').addEventListener('click', () => {
      D.settings.evi = ((D.settings.evi || 0) + 1) % EVIDENCE.length;
      saveD();
      renderEvidence();
    });
    $('planForm').addEventListener('submit', e => {
      e.preventDefault();
      const text = $('planText').value.trim();
      if (!text) { $('planText').focus(); return; }
      D.plans.push({ id: newId(), text, date: $('planDate').value || '', done: false, at: Date.now() });
      saveD();
      $('planText').value = '';
      $('planDate').value = '';
      render();
    });
    $('planList').addEventListener('click', e => {
      const btn = e.target.closest('[data-act]');
      const p = btn && planById(btn.closest('li').dataset.pid);
      if (!p) return;
      if (btn.dataset.act === 'toggle') togglePlan(p);
      else openPlan(p.id);
    });
    let width = window.innerWidth;
    window.addEventListener('resize', () => {
      if (window.innerWidth === width) return;
      width = window.innerWidth;
      if (view === 'stats') renderYear(today());
    });
    document.addEventListener('visibilitychange', () => { if (document.hidden) commitJournals(); else onNewDay(); });
    window.addEventListener('pagehide', commitJournals);
    window.addEventListener('pageshow', onNewDay);
    setInterval(onNewDay, 30000);
    // Another tab of the same browser changed something: take it over instead of overwriting it later.
    window.addEventListener('storage', reloadIfChanged);
    bindGate();
    bindSettings();
  }
  function reloadIfChanged() {
    const changed = [ITEM_KEY, STAT_KEY, FOREST_KEY, DAILY_KEY].some(k => localStorage.getItem(k) !== lastRaw[k] && localStorage.getItem(k) !== null);
    if (!changed) return;
    loadAll();
    load();
    render();
  }

  window.Daily = {
    get: () => D,
    set: take,
    fix,
    save: saveD,
    render: draw,
    renderSettings,
    renderSync,
    toThisWeek: () => { weekAt = ''; },
    reloadIfChanged,
    commitJournals,
    habitName: id => { const h = habitById(id); return h ? h.name : ''; },
    openGate,
    markdown
  };

  bind();
  setView({ '#notes': 'notes', '#stats': 'stats' }[location.hash] || 'home');
  restoreSession();
  const q = new URL(location.href).searchParams;
  if (q.has('gate')) openGate(q.get('gate'));
})();
