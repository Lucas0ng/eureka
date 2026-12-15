'use strict';

/* Daily rituals, the gate page, progress paths, journal and plans.
   Loaded after app.js and uses its helpers (store, el, toast, openSheet, award, rollTree ...).
   Storage: eureka-daily-v1 = {
     habits: [{ id, name, min, ifThen, time:'HH:MM', unit, link, timer, order, remind, updatedAt }],
     checks: { 'YYYY-MM-DD': { habitId: { at, qty, note, hard } } },
     gates:  [{ id, app, at, choice: null|'do'|'close'|'pass', habitId? }],
     journal:{ 'YYYY-MM-DD': { win, mood, text, at } },
     plans:  [{ id, text, date, done, at }],
     vision: { text, at },
     settings: { pushOn, seeded }
   } */
(function () {
  const DAILY_KEY = 'eureka-daily-v1';
  const HABIT_GOAL = 66;
  const RITUAL_PTS = 5;
  const EVIDENCE = [
    ['伦敦出租车司机', '要记住全城两万多条街的出租车司机，海马体后部比普通人更大，开车年数越久差别越明显。', 'Maguire 等，PNAS 2000'],
    ['弦乐手的左手', '小提琴、大提琴手管左手手指的大脑区域比不拉琴的人更大，越早开始练越明显。', 'Elbert 等，Science 1995'],
    ['中风后重新学动作', '限制好的那只手、每天反复用受影响的那只手练习，很多病人能恢复动作。大脑会为反复做的事重新分配地方。', '限制诱导运动疗法的临床研究'],
    ['平均 66 天', '新的每日习惯平均约 66 天变得自动；中间漏掉一次，对形成过程没有明显影响。', 'Lally 等，European Journal of Social Psychology 2010'],
    ['可以选择不打开', '在打开社交 App 前停一下、并且可以选择不打开，6 周后打开次数少了一半多。', 'Grüning 等，PNAS 2023']
  ];
  const MOODS = ['很好', '不错', '一般', '有点累', '难'];

  let D = loadRaw(DAILY_KEY);
  let gateId = null;
  let timerState = null;

  /* ---------- data ---------- */
  function defaults() {
    const now = Date.now();
    return [
      { id: 'h-talk', name: '开口说英语', min: '开口说 1 分钟', ifThen: '如果到了下午，我就开口说 1 分钟英语', time: '15:00', unit: '分钟', link: '', timer: 1, order: 1 },
      { id: 'h-echo', name: '英语 · Echo', min: '做完 Echo 今日四件事', ifThen: '如果吃完晚饭，我就打开 Echo 做今日四件事', time: '19:00', unit: '', link: 'https://echo.lucasai.cn', timer: 0, order: 2 },
      { id: 'h-kor', name: '多邻国韩语', min: '1 课', ifThen: '如果到了晚上 10 点，我就做 1 课多邻国', time: '22:00', unit: '课', link: 'duolingo://', timer: 0, order: 3 },
      { id: 'h-med', name: '冥想', min: '2 分钟', ifThen: '如果准备睡觉，我就先冥想 2 分钟', time: '23:00', unit: '分钟', link: '', timer: 2, order: 4 }
    ].map(h => Object.assign(h, { remind: true, updatedAt: now }));
  }
  function ensure() {
    if (!D || typeof D !== 'object' || Array.isArray(D)) D = {};
    if (!Array.isArray(D.habits)) D.habits = [];
    if (!D.checks || typeof D.checks !== 'object') D.checks = {};
    if (!Array.isArray(D.gates)) D.gates = [];
    if (!D.journal || typeof D.journal !== 'object') D.journal = {};
    if (!Array.isArray(D.plans)) D.plans = [];
    if (!D.vision || typeof D.vision !== 'object') D.vision = { text: '', at: 0 };
    if (!D.settings || typeof D.settings !== 'object') D.settings = { pushOn: true };
    if (!D.settings.seeded && !D.habits.length) {
      D.habits = defaults();
      D.settings.seeded = true;
    }
    D.habits.sort((a, b) => (a.order || 0) - (b.order || 0));
  }
  function saveD() { store(DAILY_KEY, D); }
  ensure();

  function today() { return dk(Date.now()); }
  function habits() { return D.habits.filter(h => h && !h.archived); }
  function checkOf(day, hid) { return (D.checks[day] || {})[hid] || null; }
  function doneToday(hid) { return !!checkOf(today(), hid); }
  function habitById(id) { return D.habits.find(h => h.id === id) || null; }
  function addDays(key, n) {
    const d = new Date(key + 'T12:00:00');
    d.setDate(d.getDate() + n);
    return dk(d);
  }
  function weekStart(key) {
    const d = new Date(key + 'T12:00:00');
    const back = (d.getDay() + 6) % 7;
    d.setDate(d.getDate() - back);
    return dk(d);
  }
  function daysOf(hid) {
    return Object.keys(D.checks).filter(day => D.checks[day] && D.checks[day][hid]).sort();
  }
  function weekCount(hid, start) {
    let n = 0;
    for (let i = 0; i < 7; i++) if (checkOf(addDays(start, i), hid)) n++;
    return n;
  }
  function totalQty(hid) {
    return daysOf(hid).reduce((s, day) => s + (Number(D.checks[day][hid].qty) || 0), 0);
  }
  function hardFights(fromKey) {
    let n = 0;
    Object.keys(D.checks).forEach(day => {
      if (fromKey && day < fromKey) return;
      Object.values(D.checks[day] || {}).forEach(c => { if (c && c.hard) n++; });
    });
    D.gates.forEach(g => {
      if (g.choice === 'close' && (!fromKey || dk(g.at) >= fromKey)) n++;
    });
    return n;
  }
  function gatesIn(fromKey, toKey) {
    return D.gates.filter(g => { const k = dk(g.at); return k >= fromKey && k < toKey; });
  }
  function nowMinutes() { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); }
  function mins(t) { const m = /^(\d{1,2}):(\d{2})$/.exec(t || ''); return m ? (+m[1]) * 60 + (+m[2]) : null; }

  /* ---------- check-ins ---------- */
  function plantFor(key, hard) {
    ensureForest();
    if (alreadyPlanted(key)) return null;
    const bonus = forest.focusBonus > 0;
    const tree = rollTree(hard || bonus);
    if (!tree) return null;
    if (bonus && !hard) forest.focusBonus = 0;
    const planted = makePlant(key, tree);
    forest.planted.push(planted);
    saveForest();
    scrollGrove = true;
    groveDirty = true;
    return { tree, planted, boosted: hard || bonus, label: hard ? '今天有点难' : bonus ? '四件做完加成' : '' };
  }
  function check(hid, opts) {
    const h = habitById(hid);
    if (!h) return;
    opts = opts || {};
    const day = today();
    const was = checkOf(day, hid);
    D.checks[day] = D.checks[day] || {};
    const rec = Object.assign({ at: Date.now(), qty: 0, note: '', hard: false }, was || {}, opts);
    D.checks[day][hid] = rec;
    saveD();
    if (!was) {
      award(RITUAL_PTS, '又走了一次这条路', rec.at);
      confetti();
      const info = plantFor('h:' + day + ':' + hid, !!rec.hard);
      const all = habits().every(x => doneToday(x.id));
      if (all) {
        grantFocusBonus();
        setTimeout(() => toast('今天四件都做完了，下一棵树更容易稀有'), info ? 2600 : 600);
      } else if (D.vision.text) {
        setTimeout(() => toast('又为「' + shortVision() + '」投了一票'), info ? 2600 : 600);
      }
      queueReveal(info);
    }
    render();
  }
  function uncheck(hid) {
    const day = today();
    const rec = checkOf(day, hid);
    if (!rec) return;
    delete D.checks[day][hid];
    if (!Object.keys(D.checks[day]).length) delete D.checks[day];
    saveD();
    unaward(RITUAL_PTS, rec.at);
    render();
    toast('已取消今天的打卡');
  }
  function shortVision() {
    const t = (D.vision.text || '').split(/[\n，,。；;]/)[0].trim();
    return t.length > 14 ? t.slice(0, 14) + '…' : t;
  }

  /* ---------- go: open the app or run a timer ---------- */
  function go(h, fromGate) {
    if (h.timer) { openTimer(h); return; }
    if (h.link) {
      if (/^https?:\/\//.test(h.link) && !fromGate) window.open(h.link, '_blank', 'noopener');
      else location.href = h.link;
      setTimeout(() => toast('做完回来点一下圆圈'), 400);
      return;
    }
    openDetail(h);
  }
  function openTimer(h) {
    const total = Math.max(1, Number(h.timer) || 1) * 60;
    stopTimer();
    timerState = null;
    openSheet(panel => {
      panel.appendChild(el('h3', 'sheet-title', h.name));
      panel.appendChild(el('p', 'sheet-note', h.min ? '最小版本：' + h.min : ''));
      const clock = el('div', 'timer rit-timer', fmt(total));
      panel.appendChild(clock);
      const startBtn = el('button', 'btn primary block', '开始');
      const doneBtn = el('button', 'btn soft block', '提前做完，打卡');
      panel.appendChild(startBtn);
      panel.appendChild(doneBtn);
      const finish = () => {
        stopTimer();
        closeSheet();
        check(h.id, { qty: Math.max(1, Math.round((total - (timerState ? timerState.left : 0)) / 60)) });
      };
      startBtn.addEventListener('click', () => {
        if (timerState && timerState.run) { stopTimer(); startBtn.textContent = '继续'; return; }
        primeAudio();
        const left = timerState ? timerState.left : total;
        timerState = { run: true, left, end: Date.now() + left * 1000, id: 0 };
        startBtn.textContent = '暂停';
        timerState.id = setInterval(() => {
          timerState.left = Math.max(0, Math.round((timerState.end - Date.now()) / 1000));
          clock.textContent = fmt(timerState.left);
          if (timerState.left <= 0) {
            chime();
            vibrate([120, 60, 120]);
            stopTimer();
            timerState = null;
            closeSheet();
            check(h.id, { qty: Math.round(total / 60) });
          }
        }, 250);
      });
      doneBtn.addEventListener('click', finish);
    });
  }
  function stopTimer() {
    if (timerState) { clearInterval(timerState.id); timerState.run = false; }
  }

  /* ---------- sheets ---------- */
  function openDetail(h) {
    const day = today();
    const rec = checkOf(day, h.id);
    openSheet(panel => {
      panel.appendChild(el('h3', 'sheet-title', h.name));
      panel.appendChild(el('p', 'sheet-note', h.ifThen || ''));
      const qtyRow = el('label', 'field');
      qtyRow.appendChild(el('span', null, h.unit ? '今天做了多少（' + h.unit + '）' : '今天做了多少（可不填）'));
      const qty = el('input', 'sheet-input field-input');
      qty.type = 'number'; qty.inputMode = 'decimal'; qty.min = '0';
      qty.value = rec && rec.qty ? rec.qty : '';
      qtyRow.appendChild(qty);
      panel.appendChild(qtyRow);
      const note = el('textarea', 'sheet-input');
      note.rows = 2;
      note.placeholder = '一句话（可不填）';
      note.value = rec ? rec.note || '' : '';
      panel.appendChild(note);
      const hard = el('button', 'chip' + (rec && rec.hard ? ' on' : ''), '今天有点难');
      hard.setAttribute('aria-pressed', rec && rec.hard ? 'true' : 'false');
      hard.addEventListener('click', () => {
        const on = !hard.classList.contains('on');
        hard.classList.toggle('on', on);
        hard.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
      panel.appendChild(el('p', 'sheet-note', '标了「有点难」的那次，种的树高一档，也算赢了一次硬仗。'));
      panel.appendChild(hard);
      const ok = el('button', 'btn primary block', rec ? '保存' : '打卡');
      ok.addEventListener('click', () => {
        const opts = { qty: Number(qty.value) || 0, note: note.value.trim(), hard: hard.classList.contains('on') };
        closeSheet();
        if (rec) {
          Object.assign(D.checks[day][h.id], opts);
          saveD();
          render();
          toast('改好了');
        } else check(h.id, opts);
      });
      panel.appendChild(ok);
      if (h.timer || h.link) {
        const goBtn = el('button', 'btn soft block', h.timer ? '开始 ' + h.timer + ' 分钟计时' : '打开');
        goBtn.addEventListener('click', () => { closeSheet(); setTimeout(() => go(h), 330); });
        panel.appendChild(goBtn);
      }
      if (rec) {
        const un = el('button', 'sheet-action danger', '取消今天的打卡');
        un.addEventListener('click', () => { closeSheet(); uncheck(h.id); });
        panel.appendChild(un);
      }
      const edit = el('button', 'sheet-action', '修改这个仪式');
      edit.addEventListener('click', () => openEdit(h));
      panel.appendChild(edit);
    });
  }
  function openEdit(h) {
    openSheet(panel => {
      panel.appendChild(el('h3', 'sheet-title', '修改仪式'));
      const fields = [
        ['name', '名字', h.name, 'text'],
        ['min', '最小版本（做到这个就算）', h.min, 'text'],
        ['ifThen', '如果…就…', h.ifThen, 'text'],
        ['time', '提醒时间（过了还没做才提醒）', h.time, 'time'],
        ['unit', '记数单位（课、分钟，可不填）', h.unit, 'text'],
        ['link', '打开的地址（可不填）', h.link, 'text'],
        ['timer', '计时几分钟（0 表示不计时）', String(h.timer || 0), 'number']
      ];
      const inputs = {};
      fields.forEach(([k, label, val, type]) => {
        const row = el('label', 'field');
        row.appendChild(el('span', null, label));
        const inp = el('input', 'sheet-input field-input');
        inp.type = type;
        inp.value = val || '';
        inputs[k] = inp;
        row.appendChild(inp);
        panel.appendChild(row);
      });
      const remind = el('button', 'chip' + (h.remind !== false ? ' on' : ''), '到点还没做时提醒我');
      remind.addEventListener('click', () => remind.classList.toggle('on'));
      panel.appendChild(remind);
      const ok = el('button', 'btn primary block', '保存');
      ok.addEventListener('click', () => {
        const name = inputs.name.value.trim();
        if (!name) { inputs.name.focus(); return; }
        Object.assign(h, {
          name,
          min: inputs.min.value.trim(),
          ifThen: inputs.ifThen.value.trim(),
          time: /^\d{2}:\d{2}$/.test(inputs.time.value) ? inputs.time.value : '',
          unit: inputs.unit.value.trim(),
          link: inputs.link.value.trim(),
          timer: Math.max(0, Math.min(120, Number(inputs.timer.value) || 0)),
          remind: remind.classList.contains('on'),
          updatedAt: Date.now()
        });
        D.habits.sort((a, b) => (mins(a.time) ?? 9999) - (mins(b.time) ?? 9999));
        D.habits.forEach((x, i) => { if (x.order !== i + 1) { x.order = i + 1; x.updatedAt = Date.now(); } });
        saveD();
        closeSheet();
        render();
        toast('改好了');
      });
      panel.appendChild(ok);
      const cancel = el('button', 'btn soft block', '取消');
      cancel.addEventListener('click', closeSheet);
      panel.appendChild(cancel);
    });
  }

  /* ---------- today page ---------- */
  /* Each habit has its own color, picked by its place in the list. c fills a done tile, soft is the
     undone tile, ci is text on soft. Dark mode mixes these in CSS. */
  const COLORS = [
    { c: '#EC6E12', soft: '#FFF1E5', ci: '#A84A06' },
    { c: '#2287E0', soft: '#E7F3FD', ci: '#105FA6' },
    { c: '#3A9B00', soft: '#EBF7E1', ci: '#286E00' },
    { c: '#7560E6', soft: '#EFECFD', ci: '#4F3BB8' },
    { c: '#DE3F74', soft: '#FDE9F0', ci: '#A2244F' },
    { c: '#0F9A8E', soft: '#E1F5F3', ci: '#0A6B63' }
  ];
  function colorOf(h) {
    const i = habits().findIndex(x => x.id === h.id);
    return COLORS[(i < 0 ? 0 : i) % COLORS.length];
  }
  function paint(node, h) {
    const k = colorOf(h);
    node.style.setProperty('--c', k.c);
    node.style.setProperty('--soft', k.soft);
    node.style.setProperty('--ci', k.ci);
  }
  const TICK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  function bandDate() {
    const d = new Date();
    return (d.getMonth() + 1) + '月' + d.getDate() + '日 周' + '日一二三四五六'[d.getDay()];
  }
  function dayDiff(a, b) { return Math.round((new Date(b + 'T12:00:00') - new Date(a + 'T12:00:00')) / 864e5); }
  function firstDay() {
    const keys = Object.keys(D.checks).filter(k => /^\d{4}-\d{2}-\d{2}$/.test(k) && Object.keys(D.checks[k] || {}).length).sort();
    return keys[0] || today();
  }
  function renderDays() {
    const t = today();
    const total = habits().length || 1;
    const nth = dayDiff(firstDay(), t) + 1;
    const start = nth <= HABIT_GOAL ? firstDay() : addDays(t, -(HABIT_GOAL - 1));
    const box = $('days66');
    box.replaceChildren();
    let active = 0;
    for (let i = 0; i < HABIT_GOAL; i++) {
      const k = addDays(start, i);
      const cell = el('i');
      if (k <= t) {
        const n = habits().filter(h => checkOf(k, h.id)).length;
        if (n) { active++; cell.dataset.l = String(Math.min(3, Math.ceil(n / total * 3))); }
      }
      if (k === t) cell.className = 'today';
      box.appendChild(cell);
    }
    box.setAttribute('aria-label', '66 天里有 ' + active + ' 天至少做了一件');
    $('daysTitle').textContent = nth <= HABIT_GOAL ? '66 天' : '最近 66 天';
    $('daysNote').textContent = (nth <= HABIT_GOAL ? '第 ' + nth + ' 天。' : '已经过了 66 天，现在看最近 66 天。') +
      '颜色越深，那天做完的越多。漏掉的日子不清零。';
  }
  function renderTodayGate() {
    const t = today();
    const g = gatesIn(t, addDays(t, 1));
    const turned = g.filter(x => x.choice === 'do' || x.choice === 'close').length;
    $('todayGate').hidden = !g.length;
    $('todayGateN').textContent = String(turned);
    $('todayGateText').textContent = turned
      ? '今天想刷 ' + g.length + ' 次，' + turned + ' 次关掉或转去做事'
      : '今天想刷 ' + g.length + ' 次，下一次试试关掉';
  }
  function renderToday() {
    const list = habits();
    const done = list.filter(h => doneToday(h.id)).length;
    $('ritCount').textContent = String(done);
    $('ritTotal').textContent = '/' + list.length;
    $('ritLabel').textContent = done === list.length && list.length ? '今天全部完成' : '今天完成的习惯';
    $('bandDate').textContent = bandDate();
    const now = nowMinutes();
    const late = now >= 22 * 60;
    $('ritNote').textContent = done === list.length && list.length
      ? '今天的几条路都走过了。'
      : late ? '太晚了就只做最小版本，也算今天走了这条路。' : '时间只是提醒点，今天任何时候做完都算。点格子打卡。';
    const ul = $('ritList');
    ul.replaceChildren();
    list.forEach(h => {
      const rec = checkOf(today(), h.id);
      const li = el('li', 'tile' + (rec ? ' done' : ''));
      li.dataset.hid = h.id;
      paint(li, h);
      const n = daysOf(h.id).length;
      const main = el('button', 'tile-main');
      main.type = 'button';
      main.dataset.act = 'toggle';
      main.setAttribute('aria-label', rec ? h.name + '，今天已完成，查看' : '打卡：' + h.name);
      main.appendChild(el('span', 'tile-t', rec ? '第 ' + n + ' 次' : (h.time || '今天')));
      main.appendChild(el('span', 'tile-n', (h.name || '').replace(/\s*·\s*/g, ' ')));
      let sub;
      if (rec) sub = rec.hard ? '完成，有点难' : rec.qty ? ('完成，' + rec.qty + ' ' + (h.unit || '')).trim() : '完成';
      else sub = '最小：' + (h.min || '做一点');
      main.appendChild(el('span', 'tile-s', sub));
      const tick = el('span', 'tile-tick');
      tick.innerHTML = TICK;
      main.appendChild(tick);
      li.appendChild(main);
      if (!rec && (h.timer || h.link)) {
        const g = el('button', 'tile-go', h.timer ? h.timer + ' 分钟' : '打开');
        g.type = 'button';
        g.dataset.act = 'go';
        g.setAttribute('aria-label', (h.timer ? '开始计时 ' + h.timer + ' 分钟：' : '打开：') + h.name);
        li.appendChild(g);
      }
      const more = el('button', 'tile-more');
      more.type = 'button';
      more.dataset.act = 'detail';
      more.setAttribute('aria-label', h.name + '的详情');
      more.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="6" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="18" cy="12" r="1.8"/></svg>';
      li.appendChild(more);
      ul.appendChild(li);
    });
    renderTodayGate();
    renderDays();
    renderUpcoming();
    renderWeekBanner();
  }
  function renderUpcoming() {
    const t = today();
    const end = addDays(t, 7);
    const soon = D.plans.filter(p => !p.done && p.date && p.date >= t && p.date <= end).sort((a, b) => a.date < b.date ? -1 : 1);
    const box = $('upcoming');
    box.hidden = !soon.length;
    const ul = $('upList');
    ul.replaceChildren();
    soon.slice(0, 5).forEach(p => {
      const li = el('li', 'up-row');
      li.appendChild(el('span', 'up-date', dayLabel(p.date)));
      li.appendChild(el('span', 'up-text', p.text));
      ul.appendChild(li);
    });
  }
  function renderWeekBanner() {
    const t = today();
    const isMonday = new Date(t + 'T12:00:00').getDay() === 1;
    const seen = D.settings.weekSeen === weekStart(t);
    $('weekBanner').hidden = !isMonday || seen;
  }
  function dayLabel(key) {
    const t = today();
    if (key === t) return '今天';
    if (key === addDays(t, 1)) return '明天';
    const d = new Date(key + 'T12:00:00');
    return (d.getMonth() + 1) + '月' + d.getDate() + '日 周' + '日一二三四五六'[d.getDay()];
  }

  /* ---------- progress page ---------- */
  function renderProgress() {
    const t = today();
    const ws = weekStart(t);
    const lastWs = addDays(ws, -7);
    // vision
    const vt = (D.vision.text || '').trim();
    $('visionText').textContent = vt || '写下你想成为的人，比如：能用韩语聊天、英语口语流利的我。';
    $('visionText').classList.toggle('placeholder', !vt);
    let votes = 0;
    for (let i = 0; i < 7; i++) votes += Object.keys(D.checks[addDays(ws, i)] || {}).length;
    $('visionVotes').textContent = vt ? '这周为这个人投了 ' + votes + ' 票，每次打卡算一票。' : '';
    // paths
    const ul = $('pathList');
    ul.replaceChildren();
    habits().forEach(h => {
      const n = daysOf(h.id).length;
      const li = el('li', 'path');
      paint(li, h);
      const top = el('div', 'path-top');
      top.appendChild(el('b', null, h.name));
      top.appendChild(el('span', 'path-n', '这条路走了 ' + n + ' 次'));
      li.appendChild(top);
      const bar = el('div', 'path-bar');
      const fill = el('i');
      fill.style.width = Math.min(100, n / HABIT_GOAL * 100) + '%';
      bar.appendChild(fill);
      li.appendChild(bar);
      const bits = ['本周 ' + weekCount(h.id, ws) + '/7'];
      const q = totalQty(h.id);
      if (q && h.unit) bits.push('累计 ' + (Math.round(q * 10) / 10) + ' ' + h.unit);
      bits.push(n < HABIT_GOAL ? '平均约 66 天才变自动，现在第 ' + n + ' 天' : '已经走过 66 天，很可能快成自动了');
      li.appendChild(el('p', 'meta', bits.join('，')));
      ul.appendChild(li);
    });
    // phone road
    const tw = gatesIn(ws, addDays(ws, 7));
    const lw = gatesIn(lastWs, ws);
    const turned = g => g.choice === 'do' || g.choice === 'close';
    const tTurn = tw.filter(turned).length, lTurn = lw.filter(turned).length;
    const tPass = tw.filter(g => g.choice === 'pass').length, lPass = lw.filter(g => g.choice === 'pass').length;
    const todayG = gatesIn(t, addDays(t, 1));
    $('gateToday').textContent = todayG.length
      ? '今天想刷 ' + todayG.length + ' 次，' + todayG.filter(turned).length + ' 次转去做事或关掉。'
      : '今天还没被拦过。';
    let road;
    if (!tw.length && !lw.length) road = '设置好快捷指令后，这里会显示刷手机这条路走了几次。';
    else if (lw.length) {
      const diff = lPass - tPass;
      road = diff > 0 ? '刷手机这条路本周比上周少走了 ' + diff + ' 次。' : diff < 0 ? '刷手机这条路本周比上周多走了 ' + (-diff) + ' 次，这周还没完。' : '刷手机这条路本周和上周走得一样多。';
    } else road = '刷手机这条路本周走了 ' + tPass + ' 次，转去做事 ' + tTurn + ' 次。';
    $('gateRoad').textContent = road;
    renderGateBars(ws);
    // hard fights
    $('hardWeek').textContent = hardFights(ws);
    $('hardAll').textContent = hardFights('');
    // heatmap + evidence
    renderHeat();
    renderEvidence();
  }
  function renderGateBars(ws) {
    const box = $('gateBars');
    box.replaceChildren();
    const weeks = [];
    for (let i = 7; i >= 0; i--) {
      const s = addDays(ws, -7 * i);
      const g = gatesIn(s, addDays(s, 7));
      weeks.push({ s, pass: g.filter(x => x.choice === 'pass').length, turn: g.filter(x => x.choice === 'do' || x.choice === 'close').length });
    }
    const max = Math.max(1, ...weeks.map(w => w.pass + w.turn));
    if (!weeks.some(w => w.pass + w.turn)) { box.hidden = true; return; }
    box.hidden = false;
    weeks.forEach(w => {
      const col = el('div', 'gb-col');
      col.title = w.s.slice(5) + ' 那周：刷 ' + w.pass + ' 次，转去做事 ' + w.turn + ' 次';
      const stack = el('div', 'gb-stack');
      const a = el('i', 'gb-pass'); a.style.height = (w.pass / max * 100) + '%';
      const b = el('i', 'gb-turn'); b.style.height = (w.turn / max * 100) + '%';
      stack.append(b, a);
      col.append(stack, el('span', null, w.s.slice(5).replace('-', '/')));
      box.appendChild(col);
    });
  }
  function renderHeat() {
    const box = $('heat');
    box.replaceChildren();
    const t = today();
    const total = habits().length || 1;
    const end = addDays(weekStart(t), 6);
    const start = addDays(weekStart(t), -7 * 52);
    let active = 0;
    for (let k = start; k <= end; k = addDays(k, 1)) {
      const n = habits().filter(h => checkOf(k, h.id)).length;
      if (n) active++;
      const cell = el('i', 'hc');
      if (k > t) cell.className = 'hc future';
      else if (n) cell.dataset.l = String(Math.min(4, Math.ceil(n / total * 4)));
      cell.title = k + (n ? '：' + n + ' 件' : '');
      box.appendChild(cell);
    }
    $('heatNote').textContent = active ? '这一年有 ' + active + ' 天走过至少一条路。空着的格子不要紧。' : '每做一件，这里就亮一格。空着的格子不要紧。';
    requestAnimationFrame(() => { const w = box.parentElement; if (w) w.scrollLeft = w.scrollWidth; });
  }
  function renderEvidence() {
    const i = (D.settings.evi || 0) % EVIDENCE.length;
    const e = EVIDENCE[i];
    $('eviTitle').textContent = e[0];
    $('eviBody').textContent = e[1];
    $('eviSrc').textContent = e[2];
  }

  /* ---------- notes page: journal, plans, weekly summary ---------- */
  function renderNotes() {
    const t = today();
    const j = D.journal[t] || {};
    const win = $('jWin');
    if (document.activeElement !== win) win.value = j.win || '';
    const more = $('jText');
    if (document.activeElement !== more) more.value = j.text || '';
    $('jMoods').querySelectorAll('button').forEach(b => {
      const on = b.dataset.mood === j.mood;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    // recent wins
    const past = Object.keys(D.journal).filter(k => k < t && D.journal[k] && D.journal[k].win).sort().reverse().slice(0, 7);
    const ul = $('jPast');
    ul.replaceChildren();
    past.forEach(k => {
      const li = el('li', 'up-row');
      li.appendChild(el('span', 'up-date', dayLabel(k)));
      li.appendChild(el('span', 'up-text', D.journal[k].win + (D.journal[k].mood ? '（' + D.journal[k].mood + '）' : '')));
      ul.appendChild(li);
    });
    $('jPastBox').hidden = !past.length;
    // plans
    const pl = $('planList');
    pl.replaceChildren();
    const open = D.plans.filter(p => !p.done).sort((a, b) => (a.date || '9') < (b.date || '9') ? -1 : 1);
    const doneP = D.plans.filter(p => p.done).sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0)).slice(0, 5);
    if (!open.length && !doneP.length) pl.appendChild(el('li', 'empty', '考试、课题节点这类带日期的事，放在这里'));
    open.concat(doneP).forEach(p => {
      const li = el('li', 'item' + (p.done ? ' done' : ''));
      li.dataset.pid = p.id;
      li.appendChild(checkButton(p.done ? '恢复' : '完成'));
      const copy = el('div', 'copy');
      copy.appendChild(el('span', 'title', p.text));
      const overdue = !p.done && p.date && p.date < t;
      copy.appendChild(el('span', 'tag' + (overdue ? ' soft-warn' : ''), p.date ? dayLabel(p.date) + (overdue ? '，日期过了，可以改一下' : '') : '没定日期'));
      li.appendChild(copy);
      const del = el('button', 'icon-btn quiet', '×');
      del.dataset.act = 'del';
      del.setAttribute('aria-label', '删除');
      li.appendChild(del);
      pl.appendChild(li);
    });
    renderWeekly();
  }
  function weekSummary(ws) {
    const we = addDays(ws, 7);
    const rows = habits().map(h => {
      const n = weekCount(h.id, ws);
      let q = 0;
      for (let i = 0; i < 7; i++) { const c = checkOf(addDays(ws, i), h.id); if (c) q += Number(c.qty) || 0; }
      return { h, n, q };
    });
    const g = gatesIn(ws, we);
    const wins = [];
    for (let i = 0; i < 7; i++) { const j = D.journal[addDays(ws, i)]; if (j && j.win) wins.push([addDays(ws, i), j.win]); }
    let hard = 0;
    for (let i = 0; i < 7; i++) Object.values(D.checks[addDays(ws, i)] || {}).forEach(c => { if (c.hard) hard++; });
    hard += g.filter(x => x.choice === 'close').length;
    return { ws, rows, gates: g.length, turned: g.filter(x => x.choice === 'do' || x.choice === 'close').length, passed: g.filter(x => x.choice === 'pass').length, wins, hard };
  }
  function renderWeekly() {
    const ws = addDays(weekStart(today()), -7);
    const s = weekSummary(ws);
    $('wkTitle').textContent = '上周小结（' + ws.slice(5).replace('-', '/') + ' 起）';
    const ul = $('wkList');
    ul.replaceChildren();
    s.rows.forEach(r => {
      ul.appendChild(el('li', null, r.h.name + '：' + r.n + ' 天' + (r.q && r.h.unit ? '，共 ' + r.q + ' ' + r.h.unit : '')));
    });
    ul.appendChild(el('li', null, '想刷手机 ' + s.gates + ' 次，转去做事或关掉 ' + s.turned + ' 次'));
    ul.appendChild(el('li', null, '赢了 ' + s.hard + ' 次难的'));
    s.wins.forEach(w => ul.appendChild(el('li', 'wk-win', dayLabel(w[0]) + '：' + w[1])));
  }
  function markdown() {
    const lines = ['# Eureka 记录', ''];
    const ws = weekStart(today());
    for (let i = 4; i >= 0; i--) {
      const s = weekSummary(addDays(ws, -7 * i));
      if (!s.gates && !s.hard && s.rows.every(r => !r.n)) continue;   // skip empty weeks
      lines.push('## ' + s.ws + (i === 0 ? ' 这周（到今天）' : ' 那周'), '');
      s.rows.forEach(r => lines.push('- ' + r.h.name + '：' + r.n + ' 天' + (r.q && r.h.unit ? '，共 ' + r.q + ' ' + r.h.unit : '')));
      lines.push('- 想刷手机 ' + s.gates + ' 次，转去做事或关掉 ' + s.turned + ' 次，放行 ' + s.passed + ' 次');
      lines.push('- 赢了 ' + s.hard + ' 次难的', '');
    }
    lines.push('## 每天', '');
    Object.keys(D.journal).sort().forEach(k => {
      const j = D.journal[k];
      if (!j || (!j.win && !j.text)) return;
      lines.push('### ' + k + (j.mood ? '（' + j.mood + '）' : ''));
      if (j.win) lines.push('小胜利：' + j.win);
      if (j.text) lines.push('', j.text);
      lines.push('');
    });
    return lines.join('\n');
  }
  function saveJournal(patch) {
    const t = today();
    D.journal[t] = Object.assign({}, D.journal[t] || {}, patch, { at: Date.now() });
    saveD();
  }

  /* ---------- gate page (opened by the iPhone shortcut) ---------- */
  function cleanAppName(s) { return String(s || '').replace(/[<>]/g, '').slice(0, 30); }
  function openGate(app) {
    app = cleanAppName(app) || '这个 App';
    const g = { id: Date.now() + '' + Math.random(), app, at: Date.now(), choice: null };
    D.gates.push(g);
    if (D.gates.length > 3000) D.gates = D.gates.slice(-3000);
    saveD();
    gateId = g.id;
    $('gateApp').textContent = '你想打开 ' + app + '。';
    const todo = habits().filter(h => !doneToday(h.id));
    const ul = $('gateTodo');
    ul.replaceChildren();
    $('gateTodoBox').hidden = !todo.length;
    todo.slice(0, 3).forEach(h => {
      const b = el('button', 'gate-do');
      b.type = 'button';
      b.dataset.hid = h.id;
      paint(b, h);
      b.appendChild(el('b', null, '先做这个：' + (h.name || '').replace(/\s*·\s*/g, ' ')));
      b.appendChild(el('span', null, h.min ? '最小版本：' + h.min : ''));
      ul.appendChild(b);
    });
    $('gateNone').hidden = !!todo.length;
    $('gateDone').hidden = true;
    $('gateChoices').hidden = false;
    $('gate').hidden = false;
    lockBody();
  }
  function chooseGate(choice, hid) {
    const g = D.gates.find(x => x.id === gateId);
    if (g && !g.choice) {
      g.choice = choice;
      if (hid) g.habitId = hid;
      saveD();
    }
  }
  function closeGate() {
    $('gate').hidden = true;
    unlockBody();
    const u = new URL(location.href);
    if (u.searchParams.has('gate')) {
      u.searchParams.delete('gate');
      history.replaceState(null, '', u.pathname + (u.search || '') + u.hash);
    }
    render();
  }
  function bindGate() {
    $('gateTodo').addEventListener('click', e => {
      const b = e.target.closest('.gate-do');
      if (!b) return;
      const h = habitById(b.dataset.hid);
      if (!h) return;
      chooseGate('do', h.id);
      closeGate();
      setTimeout(() => go(h, true), 120);
    });
    $('gateClose').addEventListener('click', () => {
      chooseGate('close');
      const info = plantFor('g:' + gateId, false);
      award(RITUAL_PTS, '忍住了', Date.now());
      $('gateChoices').hidden = true;
      $('gateTodoBox').hidden = true;
      $('gateNone').hidden = true;
      $('gateDone').hidden = false;
      $('gateWins').textContent = '本周已经赢了 ' + hardFights(weekStart(today())) + ' 次难的。';
      if (info) setTimeout(() => openReveal(info), 300);
    });
    $('gatePass').addEventListener('click', () => {
      const g = D.gates.find(x => x.id === gateId);
      chooseGate('pass');
      const app = g ? g.app : '';
      closeGate();
      location.href = 'shortcuts://run-shortcut?name=' + encodeURIComponent('Eureka 放行') + '&input=text&text=' + encodeURIComponent(app);
    });
    $('gateBack').addEventListener('click', closeGate);
  }

  /* ---------- sync card ---------- */
  function renderSync() {
    const S = window.EurekaSync ? window.EurekaSync.state : null;
    if (!S) return;
    const line = $('syncLine');
    $('syncLogin').hidden = S.loggedIn || !S.loginEnabled;
    $('syncIn').hidden = !S.loggedIn;
    if (!S.loginEnabled && !S.loggedIn) line.textContent = '这个网址没有连上服务器，数据只存在这台设备。';
    else if (!S.loggedIn) line.textContent = '登录后，手机和电脑的数据会同步，拦截页和主页也共用一份数据。';
    else if (S.busy) line.textContent = '正在同步…';
    else if (S.error) line.textContent = S.error;
    else if (S.last) { const d = new Date(S.last); line.textContent = '已同步，' + pad(d.getHours()) + ':' + pad(d.getMinutes()); }
    else line.textContent = '已登录';
  }
  function bindSync() {
    $('syncGo').addEventListener('click', async () => {
      const pw = $('syncPw').value;
      if (!pw) { $('syncPw').focus(); return; }
      $('syncGo').disabled = true;
      const err = await window.EurekaSync.login(pw);
      $('syncGo').disabled = false;
      if (err) toast(err);
      else { $('syncPw').value = ''; toast('登录了，数据开始同步'); }
      renderSync();
    });
    $('syncPw').addEventListener('keydown', e => { if (e.key === 'Enter') $('syncGo').click(); });
    $('syncOut').addEventListener('click', async () => { await window.EurekaSync.logout(); toast('已退出，数据还留在这台设备'); });
    $('pushOn').addEventListener('click', async () => {
      $('pushOn').disabled = true;
      try {
        const err = await window.EurekaSync.enablePush();
        toast(err || '提醒打开了，应该马上会收到一条测试通知');
        if (!err) { D.settings.pushOn = true; saveD(); }
      } catch (e) { toast('提醒没开成功'); }
      $('pushOn').disabled = false;
    });
  }

  /* ---------- wiring ---------- */
  function renderAll() {
    renderToday();
    renderProgress();
    renderNotes();
    renderSync();
  }
  function bind() {
    MOODS.forEach(m => {
      const b = el('button', 'chip', m);
      b.dataset.mood = m;
      b.setAttribute('aria-pressed', 'false');
      $('jMoods').appendChild(b);
    });
    $('ritList').addEventListener('click', e => {
      const btn = e.target.closest('[data-act]');
      if (!btn) return;
      const li = btn.closest('li');
      const h = li && habitById(li.dataset.hid);
      if (!h) return;
      const act = btn.dataset.act;
      if (act === 'toggle') { if (doneToday(h.id)) openDetail(h); else check(h.id); }
      else if (act === 'go') go(h);
      else openDetail(h);
    });
    $('visionEdit').addEventListener('click', () => {
      openSheet(panel => {
        panel.appendChild(el('h3', 'sheet-title', '想成为的我'));
        panel.appendChild(el('p', 'sheet-note', '写下想成为的人。每次打卡，都算为这个人投了一票。'));
        const ta = el('textarea', 'sheet-input');
        ta.rows = 3;
        ta.value = D.vision.text || '';
        ta.placeholder = '比如：能用韩语聊天、英语口语流利、晚上能安静下来的我';
        panel.appendChild(ta);
        const ok = el('button', 'btn primary block', '保存');
        ok.addEventListener('click', () => {
          D.vision = { text: ta.value.trim(), at: Date.now() };
          saveD();
          closeSheet();
          render();
        });
        panel.appendChild(ok);
        setTimeout(() => ta.focus(), 280);
      });
    });
    $('eviNext').addEventListener('click', () => {
      D.settings.evi = ((D.settings.evi || 0) + 1) % EVIDENCE.length;
      saveD();
      renderEvidence();
    });
    $('jWin').addEventListener('change', () => { saveJournal({ win: $('jWin').value.trim() }); toast('记下了'); renderNotes(); });
    $('jText').addEventListener('change', () => saveJournal({ text: $('jText').value.trim() }));
    $('jMoods').addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b) return;
      const cur = (D.journal[today()] || {}).mood;
      saveJournal({ mood: cur === b.dataset.mood ? '' : b.dataset.mood });
      renderNotes();
    });
    $('planAdd').addEventListener('click', () => {
      const text = $('planText').value.trim();
      if (!text) { $('planText').focus(); return; }
      D.plans.push({ id: Date.now() + '' + Math.random(), text, date: $('planDate').value || '', done: false, at: Date.now() });
      saveD();
      $('planText').value = '';
      render();
      toast('放进计划了');
    });
    $('planList').addEventListener('click', e => {
      const btn = e.target.closest('[data-act]');
      const li = btn && btn.closest('li');
      const p = li && D.plans.find(x => x.id === li.dataset.pid);
      if (!p) return;
      if (btn.dataset.act === 'toggle') {
        p.done = !p.done;
        p.doneAt = p.done ? Date.now() : 0;
        if (p.done) { award(10, '计划完成', Date.now()); confetti(); }
        else unaward(10, Date.now());
      } else if (btn.dataset.act === 'del') {
        D.plans = D.plans.filter(x => x !== p);
        toast('删掉了');
      }
      saveD();
      render();
    });
    $('mdExport').addEventListener('click', () => {
      const blob = new Blob([markdown()], { type: 'text/markdown' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'eureka-记录-' + today() + '.md';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 1500);
    });
    $('weekGo').addEventListener('click', () => {
      D.settings.weekSeen = weekStart(today());
      saveD();
      setView('notes');
      render();
    });
    bindGate();
    bindSync();
  }

  window.Daily = {
    get: () => D,
    set: v => { D = v; ensure(); },
    save: saveD,
    render: renderAll,
    renderSync,
    openGate,
    weekSummary,
    markdown
  };

  // app.js render() now also draws the daily parts.
  const baseRender = render;
  render = function () { baseRender(); renderAll(); };

  bind();
  render();
  const q = new URL(location.href).searchParams;
  if (q.has('gate')) openGate(q.get('gate'));
  else if (location.hash === '#notes') setView('notes');
  else if (location.hash === '#stats') setView('stats');
  setInterval(() => { if (document.visibilityState === 'visible' && !document.body.classList.contains('lock')) renderToday(); }, 60000);
})();
