/* オフィスの建物・家具・庭と、歩ける場所の地図（道さがしつき） */
const WORLD = { x0: -34, x1: 34, z0: -28, z1: 26 };
const ZONES = [
  { id: 'meet', name: '作戦会議室', at: [0, -15.5], view: [0, -8.1] },
  { id: 'edit', name: '編集スタジオ', at: [-21, -14], view: [-22, -12.6] },
  { id: 'design', name: 'デザイン工房', at: [-21, 5], view: [-22, 4.8] },
  { id: 'cafe', name: 'ひらめきカフェ', at: [0, 2], view: [0, 3.4] },
  { id: 'shoot', name: '撮影スタジオ', at: [21, -14], view: [21, -12.4] },
  { id: 'lab', name: 'AI・システムラボ', at: [21, 5], view: [22, 4.8] },
  { id: 'desk', name: '受付', at: [0, 11], view: [0, 12.6] },
  { id: 'drone', name: 'ドローン広場', at: [13, 20], view: [11, 21] },
];

/* 作戦会議室の円卓：メンバー全員（30人）が、顔を見ながら囲める。北側は、スクリーンの前に立つ人のためにあけてある */
const MEET = (() => {
  const at = [0, -15.5], rx = 11.4, rz = 6.3, g = .3, N = 30, pt = (t, k = 0) => [at[0] - Math.sin(t) * (rx + k), at[1] - Math.cos(t) * (rz + k)];
  const M = 720, len = [0]; for (let i = 1; i <= M; i++) { const [a, b] = [i - 1, i].map(j => pt(g + (6.28318 - 2 * g) * j / M)); len.push(len[i - 1] + Math.hypot(b[0] - a[0], b[1] - a[1])); }
  const ts = Array.from({ length: N }, (_, i) => g + (6.28318 - 2 * g) * len.findIndex(l => l >= len[M] * i / (N - 1) - 1e-6) / M);
  return { at, pt, ts, seats: ts.map(t => pt(t)) };
})();

const Nav = {
  S: .5, solids: [],
  block(x, z, w, d) { this.solids.push([x - w / 2, z - d / 2, x + w / 2, z + d / 2]); },
  bake() {
    const { x0, x1, z0, z1 } = WORLD, S = this.S, R = .36;
    this.w = (x1 - x0) / S; this.h = (z1 - z0) / S; this.g = new Uint8Array(this.w * this.h);
    for (let j = 0; j < this.h; j++) for (let i = 0; i < this.w; i++) if (this.hit(x0 + (i + .5) * S, z0 + (j + .5) * S, R)) this.g[j * this.w + i] = 1;
  },
  hit(x, z, r = .34) {
    if (x < WORLD.x0 + .6 || x > WORLD.x1 - .6 || z < WORLD.z0 + .6 || z > WORLD.z1 - .6) return true;
    for (const [a, b, c, d] of this.solids) { const dx = x - Math.max(a, Math.min(x, c)), dz = z - Math.max(b, Math.min(z, d)); if (dx * dx + dz * dz < r * r) return true; }
    return false;
  },
  cell(x, z) { const c = (v, m) => Math.max(0, Math.min(m - 1, Math.floor(v))); return c((z - WORLD.z0) / this.S, this.h) * this.w + c((x - WORLD.x0) / this.S, this.w); },
  pos(k) { return [WORLD.x0 + (k % this.w + .5) * this.S, WORLD.z0 + (Math.floor(k / this.w) + .5) * this.S]; },
  free(k) { // いちばん近い、歩けるマス
    if (!this.g[k]) return k; const seen = new Set([k]), q = [k];
    for (let a = 0; a < q.length; a++) for (const n of this.near(q[a])) { if (seen.has(n)) continue; if (!this.g[n]) return n; seen.add(n); q.push(n); }
    return k;
  },
  near(k) { const x = k % this.w, y = Math.floor(k / this.w), o = []; if (x) o.push(k - 1); if (x < this.w - 1) o.push(k + 1); if (y) o.push(k - this.w); if (y < this.h - 1) o.push(k + this.w); return o; },
  clear(a, b) { const n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / .2); for (let i = 1; i < n; i++) { const t = i / n; if (this.hit(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, .35)) return false; } return true; },
  path(sx, sz, tx, tz) {
    const s = this.free(this.cell(sx, sz)), t = this.free(this.cell(tx, tz)), W = this.w, dist = new Map([[s, 0]]), from = new Map(), done = new Set();
    const h = k => Math.hypot(k % W - t % W, Math.floor(k / W) - Math.floor(t / W)), heap = [[h(s), s]];
    const push = e => { let i = heap.push(e) - 1; while (i) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
    const pop = () => { const r = heap[0], l = heap.pop(); if (heap.length) { heap[0] = l; let i = 0; for (;;) { let m = i; for (const c of [2 * i + 1, 2 * i + 2]) if (c < heap.length && heap[c][0] < heap[m][0]) m = c; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return r; };
    while (heap.length) {
      const k = pop()[1]; if (k === t) break; if (done.has(k)) continue; done.add(k);
      const x = k % W, y = Math.floor(k / W);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue; const nx = x + dx, ny = y + dy; if (nx < 0 || ny < 0 || nx >= W || ny >= this.h) continue;
        const n = ny * W + nx; if (this.g[n] || (dx && dy && (this.g[y * W + nx] || this.g[ny * W + x]))) continue;
        const c = dist.get(k) + (dx && dy ? 1.414 : 1); if (c < (dist.get(n) ?? 1e9)) { dist.set(n, c); from.set(n, k); push([c + h(n), n]); }
      }
    }
    if (s !== t && !from.has(t)) return [];
    const raw = []; for (let k = t; k !== undefined; k = from.get(k)) raw.push(this.pos(k)); raw.reverse();
    if (!this.hit(tx, tz, .35)) raw.push([tx, tz]);
    const out = []; let a = [sx, sz], i = 0;
    while (i < raw.length) { let j = raw.length - 1; while (j > i && !this.clear(a, raw[j])) j--; out.push(raw[j]); a = raw[j]; i = j + 1; }
    return out;
  },
};

function buildOffice(scene, felt) {
  const S = new Bag(), L = new Bag(), PI = Math.PI, B = PI / 2;        // S=動かない家具  L=光る部分
  const wood = 0xc98f57, wood2 = 0x9b6738, wallC = 0xf6ead6, metal = 0x59606e;
  const at = (x, z, ry, fn) => { const m = new THREE.Matrix4().makeRotationY(ry).setPosition(x, 0, z); S.base = L.base = m; fn(); S.base = L.base = new THREE.Matrix4(); };
  const canvas = (w, h, f) => { const c = document.createElement('canvas'); c.width = w; c.height = h; f(c.getContext('2d'), w, h); const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return t; };

  /* 地面（フェルトの台座）と床 */
  S.add(G.box, 0x7fb069, [0, -.6, -1], [0, 0, 0], [70, 1, 56]).add(G.box, C.cream, [0, -1.25, -1], [0, 0, 0], [70.6, .35, 56.6]).add(G.box, wood2, [0, -1.9, -1], [0, 0, 0], [69, 1, 55]);
  for (let i = 0; i < 68; i++) for (const z of [-28.4, 26.4]) S.add(G.box, C.white, [-33.5 + i, -.095, z], [0, 0, 0], [.5, .02, .09]);
  for (let i = 0; i < 54; i++) for (const x of [-34.4, 34.4]) S.add(G.box, C.white, [x, -.095, -27.5 + i], [0, 0, 0], [.09, .02, .5]);
  const plank = canvas(512, 512, (g) => { const col = ['#e5b983', '#deb079', '#ebc18d', '#d9a970']; for (let r = 0; r < 8; r++) for (let q = -1; q < 3; q++) { g.fillStyle = col[(r * 3 + q * 5 + 9) % 4]; g.fillRect(q * 256 + (r % 2) * 128, r * 64, 254, 62); } });
  plank.wrapS = plank.wrapT = THREE.RepeatWrapping; plank.repeat.set(10.5, 7.5);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(56, 40), new THREE.MeshStandardMaterial({ map: plank, roughness: .85 })); floor.rotation.x = -B; floor.position.z = -4; floor.receiveShadow = true; scene.add(floor);
  S.add(G.box, wood2, [0, -.06, -4], [0, 0, 0], [56.6, .1, 40.6]);
  const rug = (x, z, w, d, c, edge = C.cream) => { S.add(G.box, edge, [x, .012, z], [0, 0, 0], [w + .4, .02, d + .4]).add(G.box, c, [x, .02, z], [0, 0, 0], [w, .03, d]); };
  rug(0, -15.6, 25.4, 15.2, 0x34508a); rug(-21, -13.4, 12.6, 18, 0x3f8f96); rug(-21, 5, 12.6, 10.6, 0xf0a58f); rug(21, 5, 12.6, 10.6, 0x6e86c4); rug(21, -8.2, 9.6, 6.4, 0xe9a08c);
  const disc = new THREE.CylinderGeometry(1, 1, 1, 56);
  S.add(disc, C.cream, [0, .015, 2], [0, 0, 0], [6.7, .02, 6.7]).add(disc, 0xf2c14b, [0, .025, 2], [0, 0, 0], [6.4, .02, 6.4]).add(STAR, 0xffdf85, [0, .035, 2], [-B, 0, 0], [4.6, 4.6, .03]);
  rug(0, 14.4, 5, 2.2, C.teal);

  /* 外の壁：カメラ側の壁は自動で隠れる */
  const walls = [];
  const wall = (len, nx, nz, x, z, ry, gap) => {
    const W = new Bag(), seg = gap ? [[-(len + gap) / 4, (len - gap) / 2], [(len + gap) / 4, (len - gap) / 2]] : [[0, len]];
    for (const [cx, l] of seg) {
      W.add(G.box, wallC, [cx, .5, 0], [0, 0, 0], [l, 1, .3]).add(G.box, wallC, [cx, 3.3, 0], [0, 0, 0], [l, .6, .3]).add(G.box, C.teal, [cx, 3.66, 0], [0, 0, 0], [l + .1, .14, .44]);
      const n = Math.max(2, Math.round(l / 4)); for (let i = 0; i <= n; i++) W.add(G.box, wallC, [cx - l / 2 + i * l / n, 2, 0], [0, 0, 0], [.7, 2.2, .3]);
      W.add(G.box, wood, [cx, 1.03, 0], [0, 0, 0], [l, .08, .42]);
    }
    const m = W.mesh(felt); m.position.set(x, 0, z); m.rotation.y = ry; scene.add(m); walls.push({ m, nx, nz, d: Math.abs(nx ? x : z) });
    S.base = new THREE.Matrix4().makeRotationY(ry).setPosition(x, 0, z); for (const [cx, l] of seg) S.add(G.box, wallC, [cx, .16, 0], [0, 0, 0], [l, .32, .3]); S.base = new THREE.Matrix4();
  };
  wall(56, 0, -1, 0, -24, 0); wall(56, 0, 1, 0, 16, 0, 5); wall(40, -1, 0, -28, -4, B); wall(40, 1, 0, 28, -4, B);
  Nav.block(0, -24, 56.4, .5); Nav.block(-28, -4, .5, 40.4); Nav.block(28, -4, .5, 40.4); Nav.block(-15.25, 16, 25.5, .5); Nav.block(15.25, 16, 25.5, .5);

  /* 低い仕切り */
  const part = (x, z, w, d) => { S.add(G.box, 0xeed9b8, [x, .5, z], [0, 0, 0], [w, 1, d]).add(G.box, C.teal, [x, 1.03, z], [0, 0, 0], [w + .1, .1, d + .1]); Nav.block(x, z, w, d); };
  for (const s of [-1, 1]) { part(s * 13.6, -16, .24, 15.6); part(s * 13.6, -3.6, .24, 3.2); part(s * 13.6, 6.8, .24, 6.4); part(s * 25, -2.4, 5.6, .24); part(s * 16.4, -2.4, 5.4, .24); part(s * 8.3, -6.3, 10.4, .24); }

  /* 家具 */
  const plant = (x, z, k = 1) => { S.add(G.cyl, C.cream, [x, .25 * k, z], [0, 0, 0], [.28 * k, .5 * k, .28 * k]).add(G.cyl, C.teal, [x, .42 * k, z], [0, 0, 0], [.295 * k, .1 * k, .295 * k]); for (let i = 0; i < 9; i++) { const a = i * 2.4, r = .16 + (i % 3) * .1; S.add(G.ball, i % 2 ? 0x4b9a5b : 0x3c8450, [x + Math.cos(a) * r * k, (.8 + i * .075) * k, z + Math.sin(a) * r * k], [Math.sin(a) * .7, 0, -Math.cos(a) * .7], [.11 * k, .34 * k, .11 * k]); } Nav.block(x, z, .55 * k, .55 * k); };
  const chair = (x, z, ry, c) => at(x, z, ry, () => S.add(G.box, c, [0, .3, 0], [0, 0, 0], [.7, .14, .62]).add(G.box, c, [0, .62, -.3], [0, 0, 0], [.7, .6, .13]).add(G.cyl, metal, [0, .13, 0], [0, 0, 0], [.06, .26, .06]));
  const screens = [0x4fc3e8, 0x7bd6a4, 0xffc95c, 0xff9a8a, 0xa99be8];
  /* 机：人は奥(-z)に立ち、手前を向く */
  const desk = (x, z, n, two) => {
    S.add(G.box, wood, [x, .62, z], [0, 0, 0], [2.7, .12, 1.05]).add(G.box, wood2, [x, .32, z + .42], [0, 0, 0], [2.5, .5, .08]);
    for (const s of [-1, 1]) S.add(G.box, wood2, [x + s * 1.2, .3, z], [0, 0, 0], [.12, .6, .9]);
    for (const s of two ? [-1, 1] : [1]) { const mx = x + s * .82; S.add(G.box, metal, [mx, 1.02, z + .22], [0, -s * .3, 0], [.84, .54, .07]).add(G.box, metal, [mx, .73, z + .24], [0, 0, 0], [.1, .16, .1]).add(STAR, C.yellow, [mx + s * .012, 1.03, z + .27], [0, -s * .3, 0], .1); L.add(G.box, screens[(n + (s > 0 ? 0 : 2)) % 5], [mx - s * .01, 1.02, z + .178], [0, -s * .3, 0], [.76, .46, .02]); }
    S.add(G.box, C.white, [x, .7, z - .18], [0, 0, 0], [.62, .04, .22]).add(G.cyl, screens[n % 5], [x - .6 - (two ? -.0 : .3), .76, z - .25], [0, 0, 0], [.08, .16, .08]);
    Nav.block(x, z, 2.7, 1.05); chair(x, z - 1.55, 0, n % 2 ? C.teal : C.navy);
  };
  const rack = (x, z, ry, n = 0) => { at(x, z, ry, () => { S.add(G.box, wood2, [0, .95, -.2], [0, 0, 0], [2.4, 1.9, .06]); for (const s of [-1, 1]) S.add(G.box, wood, [s * 1.2, .95, 0], [0, 0, 0], [.08, 1.9, .46]); for (let r = 0; r < 4; r++) { S.add(G.box, wood, [0, .06 + r * .6, 0], [0, 0, 0], [2.4, .07, .46]); if (r < 3) for (let i = 0; i < 10; i++) if ((i * 7 + r * 5 + n) % 9) S.add(G.box, [C.teal, C.navy, C.yellow, 0xf0a58f, C.cream][(i + r * 2 + n) % 5], [-1 + i * .21, .3 + r * .6 + (i % 3) * .015, 0], [0, 0, 0], [.15, .38 + (i % 3) * .04, .3]); } }); Nav.block(x, z, ry ? .5 : 2.5, ry ? 2.5 : .5); };
  for (const c of CHARS) if (['edit', 'design', 'lab'].includes(c.zone)) desk(c.home[0], c.home[1] + 1.15, +c.id, c.zone !== 'design');

  // 作戦会議室：30人で囲む円卓と、大きなスクリーン
  const [MX, MZ] = MEET.at, ring = (k, w, h, y, c) => { const sh = new THREE.Shape(), n = 72, T = i => MEET.ts[0] - .06 + (6.28318 - 2 * MEET.ts[0] + .12) * i / n, P2 = (i, e) => { const [x, z] = MEET.pt(T(i), k + e); return [x - MX, MZ - z]; }; for (let i = 0; i <= n; i++) sh[i ? 'lineTo' : 'moveTo'](...P2(i, w / 2)); for (let i = n; i >= 0; i--) sh.lineTo(...P2(i, -w / 2)); S.add(new THREE.ExtrudeGeometry(sh, { depth: h, bevelEnabled: false }), c, [MX, y, MZ], [-B, 0, 0]); };
  ring(-1.5, 1.3, .13, .56, wood); ring(-1.5, .22, .02, .69, C.yellow); ring(-1.5, .5, .5, .06, wood2);
  for (let i = 0; i <= 60; i++) { const [x, z] = MEET.pt(MEET.ts[0] + (6.28318 - 2 * MEET.ts[0]) * i / 60, -1.5); Nav.block(x, z, 1, 1); }
  MEET.ts.forEach((t, i) => { const [x, z] = MEET.pt(t), [a, b] = MEET.pt(t, -1.35), c = [C.yellow, C.teal, 0xf0a58f, C.cream][i % 4]; S.add(G.cyl, c, [x, .34, z], [0, 0, 0], [.42, .14, .42]).add(G.cyl, metal, [x, .15, z], [0, 0, 0], [.07, .3, .07]).add(G.box, C.white, [a, .7, b], [0, Math.atan2(MX - a, MZ - b), 0], [.5, .02, .34]).add(G.cyl, c, [a + (a > MX ? -.1 : .1), .76, b + .42], [0, 0, 0], [.08, .14, .08]); });
  S.add(disc, C.cream, [MX, .04, MZ], [0, 0, 0], [5.6, .02, 3]).add(disc, C.teal, [MX, .05, MZ], [0, 0, 0], [5.4, .02, 2.8]).add(STAR, C.yellow, [MX, .06, MZ], [-B, 0, 0], [1.9, 1.9, .03]);
  S.add(G.box, wood2, [MX, 2.1, -23.55], [0, 0, 0], [12.6, 3, .14]); for (const s of [-1, 1]) S.add(G.box, C.dark, [s * 6.9, 1.5, -23.4], [0, 0, 0], [.7, 1.9, .5]).add(G.cyl, metal, [s * 6.9, 1.9, -23.14], [B, 0, 0], [.22, .04, .22]).add(G.cyl, metal, [s * 6.9, 1.2, -23.14], [B, 0, 0], [.28, .04, .28]);
  const scr = canvas(1024, 232, (g, w, h) => { const q = g.createLinearGradient(0, 0, w, h); q.addColorStop(0, '#1f8580'); q.addColorStop(1, '#22315a'); g.fillStyle = q; g.fillRect(0, 0, w, h); g.fillStyle = 'rgba(255,203,31,.9)'; for (let i = 0; i < 26; i++) { g.beginPath(); g.arc((i * 397) % w, (i * 151) % h, 2 + i % 4, 0, 7); g.fill(); } g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = '#fffaf0'; g.font = '800 76px "M PLUS Rounded 1c","Hiragino Maru Gothic ProN",sans-serif'; g.fillText('みんなの作戦会議', w / 2, h / 2 - 24); g.fillStyle = '#ffcb1f'; g.font = '800 34px "M PLUS Rounded 1c","Hiragino Maru Gothic ProN",sans-serif'; g.fillText('HARUKA FILM', w / 2, h / 2 + 54); });
  const screen = new THREE.Mesh(new THREE.PlaneGeometry(12.2, 2.76), new THREE.MeshBasicMaterial({ map: scr, toneMapped: false })); screen.position.set(MX, 2.1, -23.46); scene.add(screen); Nav.block(MX, -23.5, 15, .5);
  at(10.4, -23.4, 0, () => { S.add(G.box, wood2, [0, 1.75, 0], [0, 0, 0], [3.6, 1.9, .1]).add(G.box, C.white, [0, 1.75, .06], [0, 0, 0], [3.4, 1.7, .04]); [.4, .65, .95, 1.25].forEach((h, i) => S.add(G.box, [C.teal, C.navy, 0xf0a58f, C.yellow][i], [-1.2 + i * .42, 1.05 + h / 2, .1], [0, 0, 0], [.28, h, .03])); S.add(tube([[-1.4, 1.5, .13], [-.7, 1.9, .13], [.1, 2.45, .13]], .03), 0xd9534a).add(STAR, C.yellow, [1, 1.95, .12], [0, 0, 0], .34); for (let i = 0; i < 3; i++) S.add(G.box, 0xaab0bd, [1, 1.4 - i * .16, .1], [0, 0, 0], [.95 - i * .2, .05, .03]); }); Nav.block(10.4, -23.4, 3.7, .5);
  rack(-10.4, -23.5, 0, 3); plant(12.7, -23); plant(-12.7, -23); plant(12.8, -8.6, .9); plant(-12.8, -8.6, .9);
  // 円卓のまん中には入れない（まちがって入ると、みんなと離れてしまうため）。北のあいた所は、花の箱でふさぐ
  for (let z = -5; z <= 5; z += .5) Nav.block(MX, MZ + z, 2 * 9.9 * Math.sqrt(1 - (z / 5.3) ** 2), .5);
  S.add(G.box, wood2, [MX, .3, -20.35], [0, 0, 0], [4, .5, .8]).add(G.box, wood, [MX, .57, -20.35], [0, 0, 0], [4.2, .08, 1]); for (let i = 0; i < 14; i++) S.add(G.ball, i % 2 ? 0x4b9a5b : 0x5aa866, [MX - 1.8 + i * .277, .7, -20.35 + (i % 3 - 1) * .2], [0, 0, 0], [.26, .2, .24]).add(G.lowball, [C.yellow, C.white, 0xf0a58f][i % 3], [MX - 1.8 + i * .277, .92, -20.3 + (i % 3 - 1) * .22], [0, 0, 0], [.12, .1, .12]);
  // 席の番号：30枚を1つの形にまとめて、1枚の絵を貼る（描く回数は1回だけ増える）
  { const nums = canvas(768, 640, g => { g.textAlign = 'center'; g.textBaseline = 'middle'; MEET.seats.forEach((_, i) => { const x = (i % 6) * 128 + 64, y = Math.floor(i / 6) * 128 + 64; g.fillStyle = '#fffaf0'; g.beginPath(); g.arc(x, y, 52, 0, 7); g.fill(); g.lineWidth = 7; g.strokeStyle = '#22315a'; g.stroke(); g.fillStyle = '#22315a'; g.font = '800 62px "M PLUS Rounded 1c","Hiragino Maru Gothic ProN",sans-serif'; g.fillText(i + 1, x, y + 4); }); }), p = [], u = [], ix = [];
    MEET.ts.forEach((t, i) => { const [x, z] = MEET.pt(t), r = .4, a = (i % 6) / 6, b = 1 - Math.floor(i / 6) / 5; p.push(x - r, .425, z - r, x + r, .425, z - r, x + r, .425, z + r, x - r, .425, z + r); u.push(a, b, a + 1 / 6, b, a + 1 / 6, b - .2, a, b - .2); ix.push(i * 4, i * 4 + 2, i * 4 + 1, i * 4, i * 4 + 3, i * 4 + 2); });
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(u, 2)); g.setIndex(ix); scene.add(new THREE.Mesh(g, new THREE.MeshBasicMaterial({ map: nums, transparent: true, depthWrite: false, toneMapped: false }))); }
  // 編集スタジオ・デザイン工房・ラボのまわり
  rack(-27.4, -14, B, 1); rack(-16.6, -23.5, 0, 5); rack(-20.4, -23.5, 0, 2); plant(-27, -23); plant(-14.6, -4, .9); plant(-27, -3.4, .9);
  rack(-27.4, 4.6, B, 2); plant(-27, 10.6); plant(-14.6, 10.8, .9);
  at(-16.1, 12.4, 0, () => { S.add(G.box, wood, [0, .9, 0], [.12, 0, 0], [1.9, 1.4, .08]).add(G.box, 0xfffaf0, [0, .92, .06], [.12, 0, 0], [1.7, 1.2, .04]); [0xf0a58f, C.teal, C.yellow, 0xa57fce].forEach((c, i) => S.add(G.ball, c, [-.45 + i * .3, .9 + (i % 2) * .22, .1], [0, 0, 0], [.22, .22, .02])); }); Nav.block(-16.1, 12.4, 2, .6);
  at(-21.5, 12.6, 0, () => { S.add(G.box, wood, [0, .6, 0], [0, 0, 0], [4, .12, 1.5]); for (const s of [-1, 1]) S.add(G.box, wood2, [s * 1.7, .3, 0], [0, 0, 0], [.14, .6, 1.2]); for (let i = 0; i < 12; i++) S.add(G.box, screens[i % 5], [-1.6 + (i % 6) * .62, .68 + (i % 2) * .01, i < 6 ? -.3 : .3], [0, i * .7, 0], [.42, .02, .3]); }); Nav.block(-21.5, 12.6, 4, 1.5);
  for (let i = 0; i < 4; i++) { const x = 17.2 + i * 1.5; S.add(G.box, 0x3b4457, [x, 1.1, 12.9], [0, 0, 0], [1.2, 2.2, .9]); for (let k = 0; k < 6; k++) { S.add(G.box, 0x4d5870, [x, .35 + k * .32, 13.36], [0, 0, 0], [1.04, .22, .03]); L.add(G.box, k % 3 === i % 3 ? C.yellow : 0x68e0b8, [x + .36, .35 + k * .32, 13.39], [0, 0, 0], [.1, .06, .02]).add(G.box, 0x4fc3e8, [x + .2, .35 + k * .32, 13.39], [0, 0, 0], [.08, .06, .02]); } } Nav.block(19.45, 12.9, 5.8, 1);
  plant(27, 11, 1); plant(14.6, 10.8, .9); rack(27.4, 4.6, -B, 4); plant(27, -3.4, .9);
  // 撮影スタジオ：背景紙・ライト・三脚
  at(21, -22.6, 0, () => { S.add(G.box, 0x8fd0c8, [0, 1.6, 0], [0, 0, 0], [7, 3.2, .08]).add(G.box, 0x8fd0c8, [0, .03, 1.9], [0, 0, 0], [7, .05, 3.8]).add(G.cyl, metal, [0, 3.2, .05], [0, 0, B], [.1, 7.4, .1]).add(STAR, C.yellow, [0, 1.9, .1], [0, 0, 0], .75); S.add(G.cyl, wood, [0, .22, 1.6], [0, 0, 0], [.55, .44, .55]).add(G.cyl, C.teal, [0, .47, 1.6], [0, 0, 0], [.6, .1, .6]); }); Nav.block(21, -22.6, 7.2, .5); Nav.block(21, -21, 1.1, 1.1);
  for (const s of [-1, 1]) { const x = 21 + s * 4.4, z = -19.2; S.add(G.cyl, metal, [x, 1.1, z], [0, 0, 0], [.05, 2.2, .05]); for (let i = 0; i < 3; i++) S.add(G.cyl, metal, [x + Math.cos(i * 2.1) * .3, .2, z + Math.sin(i * 2.1) * .3], [Math.sin(i * 2.1) * -.8, 0, Math.cos(i * 2.1) * .8], [.035, .7, .035]); S.add(G.box, C.dark, [x, 2.3, z], [.3, -s * .6, 0], [1.1, .85, .3]); L.add(G.box, 0xfff2c8, [x - s * .09, 2.25, z - .14], [.3, -s * .6, 0], [1, .75, .1]); Nav.block(x, z, .7, .7); }
  at(22.6, -17.2, PI, () => { for (let i = 0; i < 3; i++) S.add(G.cyl, metal, [Math.cos(i * 2.1) * .3, .6, Math.sin(i * 2.1) * .3], [-Math.sin(i * 2.1) * .42, 0, Math.cos(i * 2.1) * .42], [.04, 1.35, .04]); S.add(G.box, C.dark, [0, 1.4, 0], [0, 0, 0], [.4, .4, .7]).add(G.cyl, 0x1f1f26, [0, 1.4, .48], [B, 0, 0], [.17, .3, .17]).add(G.box, C.dark, [0, 1.68, 0], [0, 0, 0], [.08, .1, .5]); }); Nav.block(22.6, -17.2, .8, .8);
  for (let i = 0; i < 3; i++) S.add(G.box, [C.navy, C.teal, C.navy][i], [26.6, .3 + i * .5, -21.6 + (i % 2) * .1], [0, i * .15, 0], [1.3, .48, .9]); Nav.block(26.6, -21.6, 1.4, 1.1); plant(15, -23); plant(27, -14.6, .9);
  // カフェ
  for (const [x, z] of [[-3.6, .9], [3.6, .9]]) { S.add(G.cyl, C.white, [x, .62, z], [0, 0, 0], [.85, .09, .85]).add(G.cyl, metal, [x, .3, z], [0, 0, 0], [.09, .6, .09]).add(G.cyl, metal, [x, .05, z], [0, 0, 0], [.42, .06, .42]).add(G.cyl, C.teal, [x - .25, .74, z], [0, 0, 0], [.1, .17, .1]).add(G.ball, 0xe7a35c, [x + .25, .72, z + .1], [0, 0, 0], [.17, .08, .13]); Nav.block(x, z, 1.5, 1.5); chair(x + 1.35, z, -B, C.teal); chair(x - 1.35, z, B, C.navy); }
  const sofa = (x, z, ry, c) => { at(x, z, ry, () => { S.add(G.box, c, [0, .3, 0], [0, 0, 0], [3.2, .4, 1]).add(G.box, c, [0, .75, -.42], [0, 0, 0], [3.2, .75, .28]); for (const s of [-1, 1]) S.add(G.ball, c, [s * 1.62, .5, 0], [0, 0, 0], [.22, .34, .58]).add(G.box, s > 0 ? C.yellow : C.cream, [s * 1.05, .68, -.14], [-.3, 0, s * .15], [.55, .5, .18]); }); Nav.block(x, z, ry % PI ? 1.1 : 3.6, ry % PI ? 3.6 : 1.1); };
  // ひろくなった分：撮影スタジオの対談セットと、編集スタジオの試写ソファ
  sofa(21, -10.2, 0, C.navy); for (const s of [-1, 1]) chair(21 + s * 3, -8, -s * B, C.yellow); S.add(G.cyl, C.white, [21, .5, -8.2], [0, 0, 0], [.95, .09, .95]).add(G.cyl, metal, [21, .25, -8.2], [0, 0, 0], [.1, .5, .1]).add(G.cyl, C.teal, [20.7, .62, -8.2], [0, 0, 0], [.1, .17, .1]).add(G.cyl, C.yellow, [21.3, .62, -8], [0, 0, 0], [.1, .17, .1]); Nav.block(21, -8.2, 1.7, 1.7);
  sofa(-22.5, -12.4, PI, 0xf0a58f); plant(12.6, -4.4, .9); plant(-12.6, -4.4, .9); plant(12.6, 9.4, .9);
  sofa(-7.6, 5.4, B, C.teal); sofa(0, -4.3, 0, 0xf0a58f);
  S.add(G.box, wood, [7.9, .5, -2.4], [0, 0, 0], [1.4, 1, 3.4]).add(G.box, C.white, [7.9, 1.04, -2.4], [0, 0, 0], [1.6, .1, 3.6]).add(G.box, 0xc9483f, [8, 1.42, -3.2], [0, 0, 0], [.7, .68, .75]).add(G.box, C.dark, [7.6, 1.3, -3.2], [0, 0, 0], [.18, .1, .5]); for (let i = 0; i < 4; i++) S.add(G.cyl, i % 2 ? C.yellow : C.cream, [7.8 + (i % 2) * .3, 1.2, -1.9 + i * .3], [0, 0, 0], [.1, .2, .1]); Nav.block(7.9, -2.4, 1.6, 3.6);
  // 受付
  S.add(G.box, C.teal, [0, .5, 10.9], [0, 0, 0], [5, 1, .75]).add(G.box, C.cream, [0, 1.04, 10.9], [0, 0, 0], [5.3, .1, 1]).add(STAR, C.yellow, [-2, .55, 11.3], [0, 0, 0], .24).add(STAR, C.yellow, [2, .55, 11.3], [0, 0, 0], .24); Nav.block(0, 10.9, 5.3, 1);
  S.add(G.cyl, C.yellow, [2.2, 1.14, 10.9], [0, 0, 0], [.13, .08, .13]).add(G.ball, C.yellow, [2.2, 1.2, 10.9], [0, 0, 0], .08);
  plant(-3.8, 11, 1.05); plant(3.8, 11, 1.05); sofa(-7.4, 13.6, 0, C.navy);

  /* 庭 */
  for (let i = 0; i < 5; i++) S.add(G.cyl, 0xe8dcc6, [Math.sin(i * 2) * .5, -.08, 17.6 + i * 1.7], [0, i, 0], [1.2, .06, .8]);
  const tree = (x, z, k, c) => { S.add(G.cyl, wood2, [x, .5 * k, z], [0, 0, 0], [.2 * k, 1.2 * k, .2 * k]); for (const [a, b, r] of [[0, 1.7, .95], [.5, 1.35, .7], [-.5, 1.4, .72], [.1, 2.4, .66]]) S.add(G.ball, c, [x + a * k, b * k, z + a * .5 * k], [0, 0, 0], r * k); Nav.block(x, z, .7, .7); };
  tree(-32, -25, 1.4, 0x4b9a5b); tree(-31.4, -15, 1.2, 0x5aa866); tree(-31.6, -5, 1.1, 0xf2b0b8); tree(-32, 6, 1.3, 0x5aa866); tree(-31, 18, 1.4, 0x4b9a5b); tree(-22.6, 23.6, 1.2, 0xf2b0b8); tree(-6, 24.2, 1, 0x5aa866); tree(31.6, -23, 1.3, 0x5aa866); tree(31.4, -12, 1.1, 0xf2b0b8); tree(32, -1, 1.2, 0x4b9a5b); tree(31.6, 10, 1.1, 0xf2b0b8); tree(32, 23, 1.3, 0x4b9a5b); tree(-13, -26.4, 1, 0x4b9a5b); tree(12, -26.4, 1.1, 0x5aa866);
  for (let i = 0; i < 56; i++) { const a = i * 12.9898, x = ((Math.sin(a) * 43758.5) % 1) * 33, s = i % 2 ? 1 : -1, z = i % 3 ? 17.4 + Math.abs((Math.sin(a * 3) * 9631) % 1) * 7.6 : -26.5; if (Math.abs(x) < 2.6 || Math.hypot(x - 13, z - 20.6) < 4.6 || Math.hypot(x * s + 14, z - 21.4) < 2.6) continue; // ドローン広場と、みんなの木（js/tree.js）の場所はあける
    S.add(G.lowball, [C.yellow, C.white, 0xf0a58f][i % 3], [x * s, .1, z], [0, 0, 0], [.13, .09, .13]).add(G.cyl, 0x4b9a5b, [x * s, -.02, z], [0, 0, 0], [.03, .2, .03]); }
  S.add(disc, C.cream, [13, -.08, 21.4], [0, 0, 0], [3.5, .06, 3.5]).add(disc, C.teal, [13, -.06, 21.4], [0, 0, 0], [3.2, .06, 3.2]).add(STAR, C.yellow, [13, -.02, 21.4], [-B, 0, 0], [1.7, 1.7, .04]);
  // 看板
  for (const s of [-1, 1]) S.add(G.cyl, wood2, [s * 3.1, 1.9, 16.6], [0, 0, 0], [.14, 3.8, .14]);
  const signTex = canvas(1024, 192, (g, w, h) => { g.fillStyle = '#1f8580'; g.fillRect(0, 0, w, h); g.strokeStyle = '#f8e8d0'; g.lineWidth = 6; g.setLineDash([22, 14]); g.strokeRect(14, 14, w - 28, h - 28); g.fillStyle = '#f8e8d0'; g.font = '800 104px "M PLUS Rounded 1c","Hiragino Maru Gothic ProN",sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('HARUKA FILM', w / 2, h / 2 + 6); });
  const sign = new THREE.Mesh(new THREE.BoxGeometry(6.8, 1.28, .2), [0, 1, 2, 3, 4, 5].map(i => i > 3 ? new THREE.MeshStandardMaterial({ map: signTex, roughness: .9 }) : new THREE.MeshStandardMaterial({ color: C.teal }))); sign.position.set(0, 3.7, 16.6); sign.castShadow = true; scene.add(sign);

  /* 部屋の札 */
  for (const z of ZONES) {
    const t = canvas(640, 150, (g, w, h) => { g.fillStyle = '#fffaf0'; g.beginPath(); g.roundRect(8, 8, w - 16, h - 16, 60); g.fill(); g.lineWidth = 8; g.strokeStyle = '#1f8580'; g.stroke(); g.fillStyle = '#22315a'; g.font = '800 62px "M PLUS Rounded 1c","Hiragino Maru Gothic ProN",sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(z.name, w / 2, h / 2 + 4); });
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, transparent: true, depthWrite: false, toneMapped: false })); s.scale.set(4.1, .96, 1); z.id === 'meet' ? s.position.set(0, 4.9, -23.6) : s.position.set(z.at[0], 4.1, z.at[1] - (z.id === 'desk' ? 0 : 2)); scene.add(s); z.sprite = s;
  }

  scene.add(S.mesh(felt));
  const glow = new THREE.Mesh(L.mesh(null).geometry, new THREE.MeshBasicMaterial({ vertexColors: true })); scene.add(glow);

  /* 動くもの：ドローン・ロボット・雲（雲は横に流れ続けるので、建物の奥か、地面より下に置く。部屋の中を通らせない） */
  const DR = new Bag(), prop = new Bag(); DR.add(G.ball, C.white, [0, 0, 0], [0, 0, 0], [.42, .17, .3]).add(G.ball, C.dark, [0, -.1, .28], [0, 0, 0], .1).add(STAR, C.yellow, [0, .16, 0], [-B, 0, 0], .13);
  const drone = new THREE.Group(), props = [];
  for (const [x, z] of [[.55, .45], [-.55, .45], [.55, -.45], [-.55, -.45]]) { DR.add(tube([[0, 0, 0], [x, .06, z]], .045, 2), C.white).add(G.cyl, C.dark, [x, .1, z], [0, 0, 0], [.07, .14, .07]); const p = new THREE.Mesh(new THREE.BoxGeometry(.7, .015, .06), new THREE.MeshBasicMaterial({ color: 0x59606e })); p.position.set(x, .19, z); drone.add(p); props.push(p); }
  drone.add(DR.mesh(felt)); scene.add(drone);
  const RB = new Bag(); RB.add(G.ball, C.white, [0, .72, 0], [0, 0, 0], [.32, .27, .28]).add(G.ball, 0x1f2b4a, [0, .72, .1], [0, 0, 0], [.25, .18, .2]).add(G.ball, C.white, [0, .32, 0], [0, 0, 0], [.22, .24, .2]).add(STAR, C.yellow, [0, .34, .2], [0, 0, 0], .07).add(G.cyl, C.teal, [0, 1.03, 0], [0, 0, 0], [.02, .15, .02]).add(G.lowball, C.yellow, [0, 1.12, 0], [0, 0, 0], .055); for (const s of [-1, 1]) RB.add(G.smile, 0x74f0e0, [s * .09, .7, .295], [0, s * .2, 0], .55).add(G.ball, C.teal, [s * .27, .35, 0], [0, 0, s * .3], [.06, .13, .06]).add(G.ball, C.teal, [s * .1, .07, .02], [0, 0, 0], [.1, .07, .12]);
  const robot = RB.mesh(felt); scene.add(robot);
  const CL = new Bag(); for (const [x, y, z, r] of [[-1.3, 0, 0, .8], [0, .3, 0, 1.2], [1.3, 0, .1, .9], [.4, -.1, .7, .8], [2.2, -.1, 0, .5]]) CL.add(G.ball, C.white, [x, y, z], [0, 0, 0], [r, r * .8, r]);
  const cloudMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1 }), clouds = [[-38, 4, -42], [-6, 7, -50], [26, 3, -46], [50, 6, -44], [-56, 4, -38], [46, -9, 32], [-46, -10, 38]].map(([x, y, z], i) => { const m = CL.mesh(cloudMat, false); m.position.set(x, y, z); m.scale.setScalar(1.6 + i % 3 * .6); scene.add(m); return m; });

  Nav.bake();
  return { walls, glow, drone, props, robot, clouds };
}
