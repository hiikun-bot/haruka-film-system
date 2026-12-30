/* 場所の小さな地図：ビデオ通話に誘うとき、選んだ部屋がどこかを見せる。上が奥。部屋の形は、サーバーから届く部屋の枠をそのまま使う。HFS の中（/office/）だけ */
(() => {
  const O = window.__office, box = document.querySelector('#cl-map'); if (!O || !box) return;
  const NS = 'http://www.w3.org/2000/svg', X = 2.5, Z = 4.1, x0 = -29, z0 = -25.5, px = x => (x - x0) * X, pz = z => (z - z0) * Z; // 個室が細くなりすぎないよう、奥行きを少しのばす
  const ICON = { meet: '📋', cafe: '☕', edit: '🎬', design: '🎨', shoot: '📷', lab: '🤖' };
  const el = (t, a, s) => { const e = document.createElementNS(NS, t); for (const k in a) e.setAttribute(k, a[k]); if (s) e.textContent = s; return e; };
  const mid = b => [px((b[0] + b[2]) / 2), pz((b[1] + b[3]) / 2)];
  /** on=光らせる部屋、pick(部屋)=押したとき。押せるのは can の部屋だけ */
  function draw(rooms, on, can, pick) {
    const svg = el('svg', { viewBox: '0 0 194 178', 'aria-hidden': 'true' }); // 場所は下の文でも伝えるので、読み上げは飛ばす
    svg.append(el('rect', { x: 0, y: 0, width: 194, height: 178, rx: 12, class: 'mp-floor' }));
    for (const [id, r] of Object.entries(rooms)) {
      const b = r.box, lit = on.includes(id), g = el('g', { class: (lit ? 'on' : '') + (can(id) ? ' can' : '') }), [cx, cy] = mid(b);
      g.append(el('rect', { x: px(b[0]), y: pz(b[1]), width: (b[2] - b[0]) * X, height: (b[3] - b[1]) * Z, rx: 3 }), el('text', { x: cx, y: cy, class: r.cap ? 'n' : '' }, r.cap ? String(r.cap) : ICON[id] ?? ''));
      if (can(id)) g.addEventListener('click', () => pick(id)); svg.append(g);
    }
    svg.append(el('text', { x: px(0), y: 170, class: 'in' }, '入口'));
    const [mx, mz] = O.pos(); svg.append(el('circle', { cx: Math.max(5, Math.min(189, px(mx))), cy: Math.max(5, Math.min(173, pz(mz))), r: 4.5, class: 'me' }));
    if (on.length === 1) { const [cx, cy] = mid(rooms[on[0]].box); const g = el('g', { class: 'pin', transform: `translate(${Math.max(20, Math.min(174, cx))},${Math.max(24, cy - 9)})` }); g.append(el('path', { d: 'M-17-15h34a4 4 0 0 1 4 4v7a4 4 0 0 1-4 4h-12l-5 6-5-6h-12a4 4 0 0 1-4-4v-7a4 4 0 0 1 4-4z' }), el('text', { x: 0, y: -7.5 }, 'ここ')); svg.append(g); }
    box.replaceChildren(svg);
  }
  window.officeMap = { draw };
})();
