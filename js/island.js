'use strict';

/* One week = one island. Every tree earned that week stands on it as a sticker.
   Loaded after stickers.js; pure drawing, no app state. */
(function () {
  const W = 360, H = 288;
  const TOP = { x: 180, y: 170, rx: 160, ry: 62 };
  const EDGE = 'stroke="#1D1B33" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round"';

  /* Places to stand, in rows from back to front. They are filled so that every new tree goes where
     there is most room, starting in the middle: three trees look as settled as twenty. The usual
     week (up to 28) keeps the same places all week; a fuller one gets more, tighter rows. */
  function slots(rows) {
    const rest = [];
    rows.forEach((n, r) => {
      const v = -0.78 + 1.6 * r / (rows.length - 1);
      const half = Math.sqrt(1 - v * v) * 0.9;
      for (let i = 0; i < n; i++) rest.push({ u: -half + 2 * half * i / (n - 1), v });
    });
    const gap = (a, b) => Math.hypot((a.u - b.u) * 1.5, a.v - b.v);
    const out = [];
    while (rest.length) {
      const room = p => out.length ? Math.min(...out.map(q => gap(p, q))) - 0.55 * gap(p, { u: 0, v: 0.1 }) : -gap(p, { u: 0, v: 0.1 });
      out.push(rest.splice(rest.reduce((m, p, i) => room(p) > room(rest[m]) + 1e-9 ? i : m, 0), 1)[0]);
    }
    return out;
  }
  const USUAL = slots([4, 6, 7, 6, 5]);
  function placesFor(n) {
    if (n <= USUAL.length) return USUAL;
    const rows = [5, 8, 9, 10, 9, 7].map(k => Math.ceil(k * n / 48));
    return slots(rows);
  }
  function sizeFor(n) { return n <= 3 ? 92 : n <= 8 ? 78 : n <= 16 ? 66 : n <= 28 ? 56 : 46; }

  function ground(hour) {
    const t = TOP;
    const night = hour < 6 || hour >= 18;
    const sky = night
      ? '<path d="M316 28a22 22 0 1 0 14 34 18 18 0 0 1-14-34Z" fill="#FFD84D" ' + EDGE + '/>' +
        '<g fill="#fff"><circle cx="46" cy="38" r="2"/><circle cx="112" cy="22" r="1.500"/><circle cx="206" cy="30" r="2"/><circle cx="262" cy="52" r="1.500"/></g>'
      : '<circle cx="316" cy="46" r="20" fill="#FFD84D" ' + EDGE + '/>';
    const cloud = (x, y, s) => '<path transform="translate(' + x + ' ' + y + ') scale(' + s + ')" d="M8 24a10 10 0 0 1 1-20 14 14 0 0 1 26-1 11 11 0 0 1 9 21Z" fill="#fff" ' + EDGE + '/>';
    const flower = (x, y, c) => '<g transform="translate(' + x + ' ' + y + ')" stroke="#1D1B33" stroke-width="1.300"><circle cx="-3" r="2.800" fill="' + c + '"/><circle cx="3" r="2.800" fill="' + c + '"/><circle cy="-3" r="2.800" fill="' + c + '"/><circle cy="3" r="2.800" fill="' + c + '"/><circle r="1.800" fill="#FFD84D"/></g>';
    const l = t.x - t.rx, r = t.x + t.rx;
    // the side hangs down in soft drips, deepest in the middle
    let side = 'M' + l + ' ' + t.y + 'v16';
    const drips = 7;
    const rim = k => { const a = Math.PI * (1 - k / drips); return [t.x + Math.cos(a) * t.rx, t.y + 16 + Math.sin(a) * t.ry]; };
    for (let k = 1; k <= drips; k++) {
      const p = rim(k), m = rim(k - 0.5);
      side += 'Q' + m[0].toFixed(1) + ' ' + (m[1] + 12 + 46 * Math.sin(Math.PI * (k - 0.5) / drips) * (k % 2 ? 0.75 : 1)).toFixed(1) + ' ' + p[0].toFixed(1) + ' ' + p[1].toFixed(1);
    }
    return '<svg viewBox="0 0 ' + W + ' ' + H + '" aria-hidden="true">' + sky + cloud(26, 46, .9) + cloud(222, 62, .6) +
      '<path d="' + side + 'V' + t.y + 'Z" style="fill:var(--isle-side)" ' + EDGE + '/>' +
      '<path d="M' + l + ' ' + t.y + 'v13a' + t.rx + ' ' + t.ry + ' 0 0 0 ' + (2 * t.rx) + ' 0v-13Z" style="fill:var(--isle-band)" ' + EDGE + '/>' +
      '<ellipse cx="' + t.x + '" cy="' + t.y + '" rx="' + t.rx + '" ry="' + t.ry + '" style="fill:var(--isle-top)" ' + EDGE + '/>' +
      flower(r - 26, t.y + 14, '#FF8FB1') + flower(l + 32, t.y + 22, '#fff') + flower(t.x + 64, t.y + 47, '#FF8FB1') + flower(t.x - 58, t.y + 49, '#B9A2FF') + '</svg>';
  }

  /* trees: [{ id, tree, flip, label }] in the order they were earned; onTap(id). */
  function draw(box, trees, hour, onTap) {
    const holder = document.createElement('template');
    holder.innerHTML = ground(hour);
    box.replaceChildren(holder.content.firstElementChild);
    const places = placesFor(trees.length);
    const size = sizeFor(trees.length);
    trees.map((t, i) => ({ t, p: places[i] })).filter(x => x.p)
      .sort((a, b) => a.p.v - b.p.v || a.p.u - b.p.u)
      .forEach(({ t, p }) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'isle-tree' + (t.flip ? ' flip' : '');
        b.setAttribute('aria-label', t.label);
        b.style.left = ((TOP.x + p.u * TOP.rx) / W * 100).toFixed(2) + '%';
        b.style.top = ((TOP.y + p.v * TOP.ry) / H * 100).toFixed(2) + '%';
        b.style.width = (size * (0.92 + (p.v + 1) * 0.08) / W * 100).toFixed(2) + '%';
        b.appendChild(window.Stickers.treeImg(t.tree));
        b.addEventListener('click', () => onTap(t.id));
        box.appendChild(b);
      });
  }

  window.Island = { draw };
})();
