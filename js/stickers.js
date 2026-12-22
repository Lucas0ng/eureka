'use strict';

/* Everything that is drawn as a sticker: the habit pictures, the die-cut trees, the mood faces
   and the day cells. Loaded after trees.js and before app.js; pure drawing, no app state. */
(function () {
  const INK = '#1D1B33';

  /* One color per habit. c fills a finished tile and its day cells, soft is the paler tint. */
  const COLORS = [
    { c: '#FFD84D', soft: '#FFF3C4' },
    { c: '#6CB8FF', soft: '#DDEEFF' },
    { c: '#4FE0A0', soft: '#D6F8E8' },
    { c: '#B9A2FF', soft: '#ECE5FF' },
    { c: '#FF8FB1', soft: '#FFE3EC' },
    { c: '#45D6CB', soft: '#D5F6F3' },
    { c: '#FF9A5C', soft: '#FFE6D6' },
    { c: '#C5E34B', soft: '#F1F8CF' }
  ];
  const HOME_COLOR = { 'h-aes': 0, 'h-echo': 1, 'h-talk': 1, 'h-kor': 2, 'h-med': 3 };
  function colorIndex(h) {
    if (h && Number.isInteger(h.color)) return h.color % COLORS.length;
    if (h && h.id in HOME_COLOR) return HOME_COLOR[h.id];
    let n = 0;
    String(h && h.id).split('').forEach(ch => { n = (n * 31 + ch.charCodeAt(0)) >>> 0; });
    return n % COLORS.length;
  }
  function colorOf(h) { return COLORS[colorIndex(h)]; }

  /* ---------- habit pictures, 64 x 64 ---------- */
  const S = 'stroke="' + INK + '" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"';
  const ART = {
    // a framed composition: circle, triangle, square
    'h-aes': '<rect x="8" y="10" width="48" height="42" rx="7" fill="#fff" ' + S + '/>' +
      '<circle cx="24" cy="26" r="8.5" fill="#FF7A6B" ' + S + '/>' +
      '<rect x="36" y="18" width="13" height="13" rx="2" fill="#6CB8FF" ' + S + '/>' +
      '<path d="M17 45 30 31l12 14Z" fill="#FFD84D" ' + S + '/>' +
      '<path d="M22 52v5M42 52v5" fill="none" ' + S + '/>',
    // two speech bubbles
    'h-echo': '<path d="M27 25h25a6 6 0 0 1 6 6v13a6 6 0 0 1-6 6h-2v7l-8-7H27a6 6 0 0 1-6-6V31a6 6 0 0 1 6-6Z" fill="#6CB8FF" ' + S + '/>' +
      '<path d="M12 8h28a6 6 0 0 1 6 6v14a6 6 0 0 1-6 6H22l-8 7v-7h-2a6 6 0 0 1-6-6V14a6 6 0 0 1 6-6Z" fill="#fff" ' + S + '/>' +
      '<path d="M15 27l4.6-12h1.8L26 27M17 23h7" fill="none" ' + S + '/>' +
      '<circle cx="33.5" cy="23.5" r="3.6" fill="none" ' + S + '/><path d="M37.500 19.500V27" fill="none" ' + S + '/>',
    // a hangul syllable block: ㅎ ㅏ ㄴ
    'h-kor': '<rect x="8" y="7" width="48" height="50" rx="11" fill="#fff" ' + S + '/>' +
      '<g fill="none" stroke="#12A56B" stroke-width="4.600" stroke-linecap="round" stroke-linejoin="round">' +
      '<path d="M24 14.500h5M18 20.500h17"/><circle cx="26.500" cy="29.500" r="4.800"/><path d="M43 14.500v22M43 25.500h5.500"/><path d="M20 40v9h26"/></g>',
    // a sleeping moon
    'h-med': '<path d="M40 7A26 26 0 1 0 57 41 21 21 0 0 1 40 7Z" fill="#FFD84D" ' + S + '/>' +
      '<path d="M17 33c2 2.600 5 2.600 7 0M29 40c2 2.600 5 2.600 7 0M21 44c1.500 1.600 3.500 2 5 1.300" fill="none" ' + S + '/>' +
      '<path d="M50 10l1.800 4.200L56 16l-4.200 1.800L50 22l-1.800-4.200L44 16l4.200-1.800Z" fill="#fff" ' + S.replace('"3"', '"2.4"') + '/>'
  };
  ART['h-talk'] = ART['h-echo'];
  function esc(s) { return String(s).replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch])); }
  /* Habits the user adds get a star badge with the first character of the name. */
  function habitArt(h) {
    const body = ART[h.id] || '<path d="M32 5l7.400 8 10.600-1.800 1 10.800 9 6-5.200 9.500 3.200 10.300-10.500 2.700L42.500 60 32 55.500 21.500 60l-5-9.500L6 47.800l3.200-10.300L4 28l9-6 1-10.800L24.600 13Z" fill="' + colorOf(h).c + '" ' + S + '/>' +
      '<text x="32" y="41" text-anchor="middle" font-size="24" font-weight="800" fill="' + INK + '">' + esc(Array.from(h.name || '·')[0] || '·') + '</text>';
    return '<svg viewBox="0 0 64 64" aria-hidden="true">' + body + '</svg>';
  }

  /* ---------- trees as die-cut stickers ---------- */
  /* The drawing goes on top of a fat white copy of itself, so it looks cut out of sticker paper.
     Rendered as an <img> from a data URL: one decode per kind, however many are on the page. */
  const treeUrl = {};
  function treeSrc(tree) {
    if (treeUrl[tree.id]) return treeUrl[tree.id];
    // drop the ground shadow: a sticker has none
    const body = (tree.svg || '').replace(/<ellipse cx="40" cy="100"[^>]*fill="#14261d"[^>]*\/>/, '');
    const cut = body.replace(/\bid="([^"]+)"/g, 'id="w$1"').replace(/url\(#([^)]+)\)/g, 'url(#w$1)');
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="-7 -7 94 116" width="188" height="232">' +
      '<style>.w *{fill:#fff!important;stroke:#fff!important;stroke-width:' + (tree.style === 'pixel' ? 4.5 : 9) + 'px!important;stroke-linejoin:round!important;stroke-linecap:round!important;opacity:1!important;fill-opacity:1;stroke-opacity:1!important;filter:none!important}' +
      '.w [fill="none"]{fill:none!important}</style>' +
      '<g class="w">' + cut + '</g>' + body + '</svg>';
    treeUrl[tree.id] = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    return treeUrl[tree.id];
  }
  function treeImg(tree, cls) {
    const img = new Image();
    img.className = 'tree-img' + (cls ? ' ' + cls : '');
    img.alt = '';
    img.draggable = false;
    img.decoding = 'async';
    img.src = treeSrc(tree);
    return img;
  }

  /* ---------- mood faces ---------- */
  const FACES = {
    '很好': ['#FFD84D', '<path d="M13 17c1.200-2 3.300-2 4.500 0M22.500 17c1.200-2 3.300-2 4.500 0"/><path d="M12 23c2 7 14 7 16 0Z" fill="#fff"/>'],
    '不错': ['#4FE0A0', '<path d="M15 16.500v1M25 16.500v1"/><path d="M13.500 24c3 3.500 10 3.500 13 0"/>'],
    '一般': ['#6CB8FF', '<path d="M15 16.500v1M25 16.500v1"/><path d="M14 25.500h12"/>'],
    '有点累': ['#B9A2FF', '<path d="M12.500 17h5M22.500 17h5"/><path d="M15.500 26c2.500-1.500 6.500-1.500 9 0"/>'],
    '难': ['#FF8FB1', '<path d="M12 16.500 16.500 14M28 16.500 23.500 14M15 19v.6M25 19v.6"/><path d="M14.500 27.500c3-3.500 8-3.500 11 0"/>']
  };
  function face(mood) {
    const f = FACES[mood];
    if (!f) return '';
    return '<svg viewBox="0 0 40 40" aria-hidden="true"><circle cx="20" cy="20" r="16.500" fill="' + f[0] + '" stroke="' + INK + '" stroke-width="2.400"/>' +
      '<g fill="none" stroke="' + INK + '" stroke-width="2.600" stroke-linecap="round" stroke-linejoin="round">' + f[1] + '</g></svg>';
  }

  /* ---------- day cells ---------- */
  /* A day is a small square cut into one block per habit, always in the same place, so a glance
     tells which habit was done. Many days are drawn as one path per color. */
  function dayGrid(n) { return n <= 1 ? [1, 1] : n === 2 ? [2, 1] : n <= 4 ? [2, 2] : n <= 6 ? [3, 2] : n <= 9 ? [3, 3] : [4, Math.ceil(n / 4)]; }
  function N(v) { return String(Math.round(v * 100) / 100); }
  function box(x, y, w, h, r) {
    r = Math.round(r * 100) / 100;
    return 'M' + N(x + r) + ' ' + N(y) + 'h' + N(w - 2 * r) + 'a' + r + ' ' + r + ' 0 0 1 ' + r + ' ' + r + 'v' + N(h - 2 * r) +
      'a' + r + ' ' + r + ' 0 0 1 -' + r + ' ' + r + 'h-' + N(w - 2 * r) + 'a' + r + ' ' + r + ' 0 0 1 -' + r + ' -' + r +
      'v-' + N(h - 2 * r) + 'a' + r + ' ' + r + ' 0 0 1 ' + r + ' -' + r + 'Z';
  }
  /* opts: { cells:[{ key, blocks:[color or ''], today, future }], cols | rows, size, gap, labels }
     cols fills row by row (66 days); rows fills column by column (the year, one column a week). */
  function quilt(opts) {
    const size = opts.size, gap = opts.gap, step = size + gap;
    const top = opts.labels ? 18 : 2;
    const pos = i => opts.rows
      ? [2 + Math.floor(i / opts.rows) * step, top + (i % opts.rows) * step]
      : [2 + (i % opts.cols) * step, top + Math.floor(i / opts.cols) * step];
    const n = opts.cells.length;
    const cols = opts.rows ? Math.ceil(n / opts.rows) : opts.cols;
    const rows = opts.rows || Math.ceil(n / opts.cols);
    const w = cols * step - gap + 4;
    const h = top + rows * step - gap + 2;
    const inner = size >= 20 ? 1.5 : 1;
    const r = Math.min(size * 0.14, 4);
    let empty = '', future = '', mark = '';
    const fills = {};
    opts.cells.forEach((cell, i) => {
      const p = pos(i);
      if (cell.future) { future += box(p[0] + 0.5, p[1] + 0.5, size - 1, size - 1, r + 1); return; }
      const grid = dayGrid(cell.blocks.length);
      const bw = (size - inner * (grid[0] - 1)) / grid[0];
      const bh = (size - inner * (grid[1] - 1)) / grid[1];
      cell.blocks.forEach((color, j) => {
        const b = box(p[0] + (j % grid[0]) * (bw + inner), p[1] + Math.floor(j / grid[0]) * (bh + inner), bw, bh, Math.min(r, bw / 2.5));
        if (color) fills[color] = (fills[color] || '') + b; else empty += b;
      });
      if (cell.today) mark = '<path class="q-today" d="' + box(p[0] - 2, p[1] - 2, size + 4, size + 4, r + 2) + '"/>';
    });
    const text = (opts.labels || []).map(l => '<text x="' + N(pos(l.i)[0]) + '" y="11">' + esc(l.text) + '</text>').join('');
    const holder = document.createElement('template');
    holder.innerHTML = '<svg class="quilt" viewBox="0 0 ' + N(w) + ' ' + N(h) + '" role="img">' + text +
      '<path class="q-future" d="' + future + '"/><path class="q-empty" d="' + empty + '"/>' +
      Object.keys(fills).map(c => '<path d="' + fills[c] + '" fill="' + c + '"/>').join('') + mark + '</svg>';
    const svg = holder.content.firstElementChild;
    svg.setAttribute('width', N(w));
    svg.setAttribute('height', N(h));
    /* which day is under this pointer event; the gaps belong to the nearest day */
    const at = e => {
      const b = svg.getBoundingClientRect();
      const x = (e.clientX - b.left) / b.width * w - 2 + gap / 2;
      const y = (e.clientY - b.top) / b.height * h - top + gap / 2;
      const cx = Math.floor(x / step), cy = Math.floor(y / step);
      if (cx < 0 || cy < 0 || cx >= cols || cy >= rows) return null;
      return opts.cells[opts.rows ? cx * opts.rows + cy : cy * opts.cols + cx] || null;
    };
    return { svg, at };
  }

  window.Stickers = { INK, COLORS, colorOf, colorIndex, habitArt, treeImg, treeSrc, face, quilt };
})();
