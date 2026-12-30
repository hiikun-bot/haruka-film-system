/* 🎍 季節のかざり（ADR 094・095）：日付（日本時間）に合わせて、作戦会議室のまん中と大きなスクリーンをかざる。お正月はここ、ほかの季節は seasons.js。
   円卓のまん中は、もともと人が入れない場所。歩ける所・席は変えない。形は種類ごとに1つにまとめ、描く回数は5回までしか増やさない */
(() => {
  const O = window.__office, Q = window.officeChat; if (!O?.stage) return;
  const { scene, mat, ticks } = O.stage, calm = matchMedia('(prefers-reduced-motion:reduce)').matches, [MX, MZ] = MEET.at, PI = Math.PI, RED = 0xc62f2c, GOLD = 0xf0b92e, WHITE = 0xfffdf6, PINE = [0x2f7a45, 0x3f8f52, 0x27683b];
  const jst = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Tokyo' }).split('-').map(Number);
  const disc = new THREE.CylinderGeometry(1, 1, 1, 26), wide = new THREE.CylinderGeometry(1, 1, 1, 64), bit = new THREE.SphereGeometry(1, 7, 5);
  let root = null, made = '', move = null;

  const plum = (b, x, y, z, k = 1, c = 0xf28ca0) => { for (let i = 0; i < 5; i++) b.add(bit, c, [x + Math.sin(i * 1.2566) * .085 * k, y + Math.cos(i * 1.2566) * .085 * k, z], [0, 0, 0], [.07 * k, .07 * k, .04 * k]); b.add(bit, 0xffd84f, [x, y, z + .03 * k], [0, 0, 0], .04 * k); };
  const pine = (b, x, y, z, k, n = 11) => { for (let i = 0; i < n; i++) { const a = i * 2.4, t = .35 + (i % 4) * .22; b.add(bit, PINE[i % 3], [x + Math.cos(a) * t * .5 * k, y + .24 * k, z + Math.sin(a) * t * .5 * k], [Math.sin(a) * t, 0, -Math.cos(a) * t], [.05 * k, .36 * k, .05 * k]); } };
  const berry = (b, x, y, z, k = 1) => { for (let i = 0; i < 7; i++) b.add(bit, 0xe0332f, [x + Math.cos(i * 2.4) * .1 * k, y + (i % 3) * .075 * k, z + Math.sin(i * 2.4) * .08 * k], [0, 0, 0], .06 * k); };
  const bamboo = (b, x, z, y, h, r) => { // ななめに切った竹。切り口は手前を向く
    const g = new THREE.CylinderGeometry(r, r, h, 18, 1, true), p = g.attributes.position; for (let i = 0; i < p.count; i++) if (p.getY(i) > 0) p.setY(i, p.getY(i) - p.getZ(i) * 1.5); g.computeVertexNormals(); b.add(g, 0x5da65a, [x, y + h / 2, z]);
    b.add(disc, 0xf4f0c0, [x, y + h - .005, z], [Math.atan(1.5), 0, 0], [r * .99, .02, r * 1.8]).add(disc, 0x8fbf6d, [x, y + h + .012, z + .006], [Math.atan(1.5), 0, 0], [r * .55, .02, r]);
    for (let q = y + .42; q < y + h - r * 1.5; q += .46) b.add(disc, 0x3f7f45, [x, q, z], [0, 0, 0], [r * 1.07, .045, r * 1.07]);
  };
  const kadomatsu = (b, x, z, s) => {
    b.add(disc, 0xd8b068, [x, .5, z], [0, 0, 0], [.66, .84, .66]).add(disc, 0xb98a45, [x, .93, z], [0, 0, 0], [.7, .06, .7]);
    for (const [y, c] of [[.3, PINE[0]], [.5, RED], [.7, GOLD]]) b.add(disc, c, [x, y, z], [0, 0, 0], [.69, .09, .69]);
    bamboo(b, x, z - .12, .9, 1.8, .2); bamboo(b, x - .36 * s, z + .06, .9, 1.4, .18); bamboo(b, x + .34 * s, z + .14, .9, 1.05, .17);
    for (let i = 0; i < 9; i++) { const a = i / 9 * PI * 2; pine(b, x + Math.cos(a) * .52, .92, z + Math.sin(a) * .52, .95, 7); }
    for (const [i, a] of [.3, 1.25, 2.1, 2.85].entries()) plum(b, x + Math.cos(a) * .6, 1.3 + (i % 2) * .16, z + Math.sin(a) * .6 + .12, 1.7, i % 2 ? WHITE : 0xf28ca0);
    berry(b, x + .12, 1.15, z + .72, 1.4); b.add(STAR, GOLD, [x, .5, z + .7], [0, 0, 0], .24);
  };
  function mochi(b) {
    b.add(wide, GOLD, [0, .07, 0], [0, 0, 0], [8.1, .03, 3.15]).add(wide, RED, [0, .09, 0], [0, 0, 0], [7.9, .03, 2.98]);
    b.add(G.box, GOLD, [0, .37, 0], [0, 0, 0], [3.7, .07, 2.2]).add(G.box, 0xa8231f, [0, .22, 0], [0, 0, 0], [3.6, .28, 2.1]).add(G.box, GOLD, [0, .69, -.05], [0, 0, 0], [2.7, .06, 1.7]).add(G.box, RED, [0, .53, -.05], [0, 0, 0], [2.6, .3, 1.6]);
    // 金の扇：赤と金の羽を、うしろに広げる
    for (let i = 0; i < 13; i++) { const a = (i - 6) * .21, r = 2.55; b.add(G.box, i % 2 ? GOLD : 0xe0463c, [Math.sin(a) * r / 2, .72 + Math.cos(a) * r / 2, -.72 + (i % 2) * .03], [0, 0, -a], [.52, r, .035]).add(G.lowball, i % 2 ? RED : GOLD, [Math.sin(a) * (r - .22), .72 + Math.cos(a) * (r - .22), -.67], [0, 0, 0], [.13, .13, .03]); }
    // 三方（白木の台）と、鏡もち
    b.add(G.box, 0xe9c896, [0, .97, 0], [0, 0, 0], [1.25, .52, 1]).add(disc, 0x8a5a30, [0, .98, .5], [PI / 2, 0, 0], [.19, .02, .19]).add(G.box, 0xf3d9ad, [0, 1.29, 0], [0, 0, 0], [2, .13, 1.55]);
    b.add(G.box, WHITE, [0, 1.37, 0], [0, PI / 4, 0], [1.3, .02, 1.3]).add(G.box, WHITE, [0, 1.2, .8], [0, 0, PI / 4], [.5, .5, .02]).add(G.box, RED, [0, 1.2, .79], [0, 0, PI / 4], [.6, .6, .015]);
    b.add(G.ball, WHITE, [0, 1.7, 0], [0, 0, 0], [.92, .37, .78]).add(G.ball, WHITE, [0, 2.22, 0], [0, 0, 0], [.67, .31, .58]).add(G.ball, 0xf58a1f, [0, 2.68, 0], [0, 0, 0], [.3, .27, .3]).add(G.cyl, 0x6b8f3a, [0, 2.96, 0], [0, 0, 0], [.035, .1, .035]);
    for (const s of [-1, 1]) b.add(G.ball, 0x3f8f52, [s * .24, 2.98, .04], [0, 0, -s * .5], [.26, .035, .12]).add(tube([[0, 1.95, .7], [s * .3, 2.12, .72], [s * .52, 1.96, .7], [s * .3, 1.86, .74], [0, 1.95, .74]], .04), RED).add(tube([[0, 1.95, .74], [s * .2, 1.72, .84], [s * .3, 1.5, .86]], .04), GOLD);
    b.add(G.ball, GOLD, [0, 1.95, .76], [0, 0, 0], .09);
  }
  const barrel = (b, x, y, z, c) => { // 祝い酒の樽
    b.add(disc, 0xfbf3df, [x, y + .4, z], [0, 0, 0], [.46, .78, .46]).add(disc, 0xe3c48e, [x, y + .8, z], [0, 0, 0], [.42, .04, .42]).add(STAR, GOLD, [x, y + .42, z + .47], [0, 0, 0], .2).add(disc, c, [x, y + .42, z + .02], [PI / 2, 0, 0], [.3, .9, .3]);
    for (const q of [.1, .7]) b.add(disc, 0xc9974a, [x, y + q, z], [0, 0, 0], [.49, .07, .49]); b.add(disc, c, [x, y + .2, z], [0, 0, 0], [.475, .05, .475]).add(disc, c, [x, y + .62, z], [0, 0, 0], [.475, .05, .475]);
  };
  function daruma(b, x, z, k) {
    const y = .1; b.add(G.ball, 0xd8342e, [x, y + .52 * k, z], [0, 0, 0], [.6 * k, .56 * k, .56 * k]).add(G.ball, 0xfff0dc, [x, y + .66 * k, z + .28 * k], [-.15, 0, 0], [.4 * k, .3 * k, .28 * k]).add(STAR, GOLD, [x, y + .24 * k, z + .52 * k], [.4, 0, 0], .15 * k);
    for (const s of [-1, 1]) b.add(G.ball, WHITE, [x + s * .15 * k, y + .7 * k, z + .52 * k], [0, 0, 0], [.1 * k, .1 * k, .05 * k]).add(G.ball, 0x22252e, [x + s * .15 * k, y + .7 * k, z + .565 * k], [0, 0, 0], [.05 * k, .05 * k, .03 * k]).add(G.ball, 0x22252e, [x + s * .17 * k, y + .85 * k, z + .47 * k], [0, 0, s * .35], [.13 * k, .035 * k, .04 * k]).add(tube([[x + s * .06 * k, y + .55 * k, z + .57 * k], [x + s * .17 * k, y + .52 * k, z + .54 * k], [x + s * .27 * k, y + .57 * k, z + .47 * k]], .022 * k), 0x22252e);
    b.add(tube([[x - .07 * k, y + .48 * k, z + .55 * k], [x, y + .45 * k, z + .56 * k], [x + .07 * k, y + .48 * k, z + .55 * k]], .018 * k), 0xb3262a);
  }
  function sheep(b, x, z, k) { // 2027年は未（ひつじ）年
    const y = .1; for (const [a, c] of [[-.2, .2], [.2, .2], [-.2, -.22], [.2, -.22]]) b.add(G.cyl, 0x6b5346, [x + a * k, y + .13 * k, z + c * k], [0, 0, 0], [.07 * k, .28 * k, .07 * k]);
    b.add(G.ball, WHITE, [x, y + .52 * k, z - .04 * k], [0, 0, 0], [.42 * k, .36 * k, .46 * k]); for (let i = 0; i < 26; i++) { const v = 1 - (i + .5) / 13, r = Math.sqrt(1 - v * v), a = i * 2.4; b.add(G.lowball, i % 3 ? WHITE : 0xf4ead8, [x + Math.cos(a) * r * .42 * k, y + (.52 + v * .33) * k, z + (-.04 + Math.sin(a) * r * .46) * k], [0, 0, 0], .15 * k); }
    const hy = y + .86 * k, hz = z + .4 * k; b.add(G.ball, 0xf6d9bd, [x, hy, hz], [0, 0, 0], [.27 * k, .27 * k, .25 * k]); for (let i = 0; i < 7; i++) b.add(G.lowball, WHITE, [x + (i - 3) * .085 * k, hy + (.24 - Math.abs(i - 3) * .035) * k, hz + .02 * k], [0, 0, 0], .11 * k);
    for (const s of [-1, 1]) b.add(G.ball, 0xe9bf9d, [x + s * .32 * k, hy + .04 * k, hz - .02 * k], [0, 0, -s * .5], [.14 * k, .06 * k, .08 * k]).add(tube([[x + s * .2 * k, hy + .22 * k, hz - .04 * k], [x + s * .4 * k, hy + .27 * k, hz - .06 * k], [x + s * .42 * k, hy + .1 * k, hz + .02 * k], [x + s * .32 * k, hy + .08 * k, hz + .1 * k]], .05 * k), 0xc99a4b).add(G.ball, 0x22252e, [x + s * .1 * k, hy + .02 * k, hz + .235 * k], [0, 0, 0], [.03 * k, .04 * k, .02 * k]).add(G.ball, 0xf5a3a3, [x + s * .17 * k, hy - .07 * k, hz + .2 * k], [0, 0, 0], [.05 * k, .035 * k, .02 * k]);
    b.add(G.ball, 0xd98c7c, [x, hy - .06 * k, hz + .245 * k], [0, 0, 0], [.04 * k, .028 * k, .02 * k]).add(new THREE.TorusGeometry(.2, .05, 8, 20), RED, [x, hy - .24 * k, hz - .04 * k], [PI / 2, 0, 0], k).add(G.ball, GOLD, [x, hy - .3 * k, hz + .19 * k], [0, 0, 0], .075 * k);
  }
  function rope(b) { // スクリーンの上のしめ縄と、紙垂（しで）
    const n = 60, w = 12.4, y = t => 3.72 - Math.sin(t * PI) * .3, z = -23.2; for (const o of [0, PI]) b.add(tube(Array.from({ length: n + 1 }, (_, i) => { const t = i / n, r = .06 + Math.sin(t * PI) * .07, a = t * 60 + o; return [(t - .5) * w, y(t) + Math.sin(a) * r, z + Math.cos(a) * r]; }), .12, 130), o ? 0xe2bf77 : 0xd3a955);
    for (const t of [.14, .32, .5, .68, .86]) { const x = (t - .5) * w; for (let i = 0; i < 3; i++) b.add(G.box, WHITE, [x + (i % 2 ? .07 : -.07), y(t) - .24 - i * .17, z + .16], [0, 0, 0], [.21, .19, .02]); }
    for (const s of [-1, 1]) { const x = s * 6.25; b.add(G.ball, RED, [x, 3.62, z + .05], [0, 0, 0], [.3, .3, .16]).add(STAR, GOLD, [x, 3.62, z + .24], [0, 0, 0], .2); plum(b, x - .34, 3.45, z + .16, 1.8); plum(b, x + .32, 3.42, z + .16, 1.6, WHITE); }
  }
  function box(b) { for (let i = 0; i < 5; i++) { const x = -1.6 + i * .8; pine(b, x, .85, -4.85, .95, 9); berry(b, x + .4, .98, -4.6, 1.2); } }
  function board({ text, mark, ink }) {
    const c = document.createElement('canvas'); c.width = 1024; c.height = 232; const g = c.getContext('2d'), t = new THREE.CanvasTexture(c), F = '"M PLUS Rounded 1c","Hiragino Maru Gothic ProN",sans-serif'; const draw = () => { const q = g.createLinearGradient(0, 0, 1024, 232); q.addColorStop(0, ink[0]); q.addColorStop(1, ink[1]); g.fillStyle = q; g.fillRect(0, 0, 1024, 232);
    for (let i = 0; i < 34; i++) { g.fillStyle = i % 3 ? 'rgba(255,205,80,.85)' : 'rgba(255,240,225,.8)'; g.beginPath(); g.arc(i * 397 % 1024, i * 151 % 232, 2 + i % 4, 0, 7); g.fill(); }
    for (const x of [62, 962]) { g.font = '84px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(mark, x, 124); }
    g.fillStyle = '#fffaf0'; g.font = `800 58px ${F}`; g.fillText(text[0], 512, 116, 780); g.fillStyle = '#ffd24a'; g.font = `800 38px ${F}`; g.fillText(text[1], 512, 184, 780); t.needsUpdate = true; };
    draw(); document.fonts?.load(`800 58px ${F}`, text.join('')).then(draw, () => {}); // 漢字の字体は、使う分だけあとから届く
    t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; const m = new THREE.Mesh(new THREE.PlaneGeometry(12.2, 2.76), new THREE.MeshBasicMaterial({ map: t, toneMapped: false })); m.position.set(MX, 2.1, -23.44); return m;
  }
  function newYear(b, w, f, y) { mochi(b); for (const s of [-1, 1]) { b.base.compose(new THREE.Vector3(s * 4.1, 0, -.1), new THREE.Quaternion(), new THREE.Vector3(1.16, 1.16, 1.16)); kadomatsu(b, 0, 0, -s); b.base.identity(); for (const [q, h, c] of [[5.75, .1, RED], [6.75, .1, 0x1f8580], [6.25, .92, 0x22315a]]) barrel(b, s * q, h, -.05, c); } daruma(b, -2.35, 1.5, .95); if (y === 2027) sheep(b, 2.35, 1.45, 1.05); else daruma(b, 2.35, 1.5, .8); box(b); rope(w); }
  const ALL = [{ id: 'newyear', from: 101, to: 131, text: y => ['あけましておめでとうございます', `${y}年も、みんなでワクワクしよう`], mark: '🎍', ink: ['#b3262a', '#7c1a2c'], build: newYear }, ...officeSeasons];

  /* ただようもの（花びら・雪・ハート・豆・花火）：1つの形をまとめて描くので、数があっても描くのは1回 */
  const V = new THREE.Vector3(), E = new THREE.Euler(), K = new THREE.Quaternion(), S = new THREE.Vector3(), M = new THREE.Matrix4(), rnd = i => { const v = Math.sin(i * 127.1 + 11.7) * 43758.5453; return v - Math.floor(v); };
  const WAYS = {
    fall: (i, t) => { const h = 4.4, u = (t * (.09 + rnd(i) * .07) + rnd(i + .3)) % 1, a = rnd(i + .7) * 6.283, r = Math.sqrt(rnd(i + .5)); V.set(Math.cos(a) * r * 7.8 + Math.sin(t * .8 + i) * .5, h * (1 - u) + .12, Math.sin(a) * r * 3.3 + Math.cos(t * .6 + i) * .25); E.set(t * 1.3 + i, i, t + i); return .085 * Math.min(1, u * 12, (1 - u) * 12); },
    rise: (i, t) => { const u = (t * (.07 + rnd(i) * .06) + rnd(i + .3)) % 1, a = rnd(i + .7) * 6.283; V.set(Math.cos(a) * (1.5 + rnd(i + .5) * 6), .4 + u * 3.4, Math.sin(a) * (1 + rnd(i + .5) * 2)); E.set(0, Math.sin(t + i) * .5, Math.sin(t * .9 + i) * .25); return .13 * Math.sin(u * PI); },
    toss: (i, t) => { const u = (t * .42 + rnd(i)) % 1, a = rnd(i + .7) * 6.283, r = .4 + rnd(i + .5) * 1.7; V.set(Math.cos(a) * r * u * 1.4, 1.35 + u * 5.2 - u * u * 6.3, -.1 + Math.sin(a) * r * u); E.set(0, 0, 0); return .075 * Math.min(1, (1 - u) * 6); },
    bang: (i, t) => { const n = i % 4, k = t / 3.2 + n * .25, u = k % 1, q = Math.floor(k) * 7 + n, v = 1 - 2 * rnd(i + .2), a = i * 2.4, r = Math.sqrt(1 - v * v), R = (1 - (1 - u) ** 3) * 1.35; V.set((n % 2 ? 1 : -1) * (3.2 + rnd(q) * 3) + Math.cos(a) * r * R, 3.7 + rnd(q + .4) * .5 + v * R - u * u * .6, -1.9 + Math.sin(a) * r * R * .4); E.set(0, 0, 0); return .085 * (1 - u) * Math.min(1, u * 20); },
  };
  function drift([way, n, ...cs], id) {
    const m = new THREE.InstancedMesh(id === 'valentine' ? extrude(Array.from({ length: 14 }, (_, i) => { const t = i / 14 * PI * 2; return [Math.sin(t) ** 3, (13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t)) / 16]; }), .3) : way === 'rise' ? new THREE.OctahedronGeometry(.8) : id === 'sakura' || id === 'hina' ? new THREE.CircleGeometry(1, 6) : new THREE.IcosahedronGeometry(1, 0), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }), n), k = new THREE.Color();
    for (let i = 0; i < n; i++) m.setColorAt(i, k.set(cs[(way === 'bang' ? i % 4 : i) % cs.length])); m.frustumCulled = false; m.position.set(MX, 0, MZ); let t = 0;
    move = dt => { t += Math.min(dt, .1); for (let i = 0; i < n; i++) { const z = Math.max(.0001, WAYS[way](i, t)); m.setMatrixAt(i, M.compose(V, K.setFromEuler(E), S.setScalar(z))); } m.instanceMatrix.needsUpdate = true; }; move(0); return m;
  }
  function make(d, y) {
    const r = new THREE.Group(), b = new Bag(), w = new Bag(), f = new Bag(); d.build(b, w, f, y);
    const m = b.mesh(mat), s = w.mesh(mat, false); m.position.set(MX, 0, MZ); s.position.x = MX; r.add(m, s, board({ ...d, text: typeof d.text === 'function' ? d.text(y) : d.text })); move = null; if (d.move && !calm) r.add(drift(d.move, d.id));
    if (f.p.length) { const g = f.mesh(mat), top = 3.6, was = move; g.geometry.translate(0, -top, 0); g.position.set(MX, top, MZ); r.add(g); let t = 0; if (!calm) move = dt => { was?.(dt); t += Math.min(dt, .1); g.rotation.x = Math.sin(t * 1.1) * .035; g.position.y = top + (d.id === 'halloween' ? Math.sin(t * 1.6) * .08 : 0); }; } // 風でゆれる
    return r;
  }
  const clear = () => { root?.traverse(o => { o.geometry?.dispose(); if (o.isInstancedMesh) o.dispose(); if (o.material && o.material !== mat) { o.material.map?.dispose(); o.material.dispose(); } }); if (root) scene.remove(root); root = move = null; made = ''; };
  function paint() { // 季節のあいだだけ形を作り、終わったら捨てる
    const [y, mo, day] = jst(), k = mo * 100 + day, d = !window.HFS_OFFICE || (!!Q?.me() && Q.has('season')) ? ALL.find(s => k >= s.from && k <= s.to) : null, id = d ? d.id + y : '';
    if (id === made) return; clear(); if (d) { root = make(d, y); made = id; scene.add(root); }
  }
  ticks.push(dt => move?.(dt));
  (document.fonts?.ready ?? Promise.resolve()).then(() => { paint(); setInterval(paint, 2000); }); // 開いたまま年や月をまたいでも、その場で変わる
  window.officeSeason = { on: () => !!root, id: () => made, list: ALL.map(s => [s.id, s.from, s.to]) };
})();
