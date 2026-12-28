/* みんなの木：HARUKA TALK の会議で話すほど育つ、全員で1本の木。HFS の中（/office/）だけ。
   木の状態は HARUKA TALK の /api/tree から読む（個人の数字・名前・順位は来ないし、出さない）。読めないときは、木を出さずに何もしない */
(() => {
  const Q = window.officeChat, O = window.__office; if (!Q || !O) return;
  const $ = s => document.querySelector(s), X = O.stage, { scene, mat } = X, PI = Math.PI, AT = [-14, 21.4], MY = .34;
  const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v)), lerp = (a, b, k) => a + (b - a) * k, ss = k => { k = clamp(k); return k * k * (3 - 2 * k); }, prog = (t, a, b) => clamp((t - a) / (b - a));
  const backOut = k => { k = clamp(k) - 1; return 1 + 2.70158 * k * k * k + 1.70158 * k * k; }, elastic = k => { k = clamp(k); return k === 0 || k === 1 ? k : Math.pow(2, -10 * k) * Math.sin((k * 10 - .75) * 2.0944) + 1; };
  const mul = seed => () => { let t = seed += 0x6D2B79F5; t = Math.imul(t ^ t >>> 15, t | 1); t ^= t + Math.imul(t ^ t >>> 7, t | 61); return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  const keys = (t, ks) => { if (t <= ks[0][0]) return ks[0][1]; let i = 0; while (i < ks.length - 1 && ks[i + 1][0] < t) i++; if (i === ks.length - 1) return ks[i][1]; const [a, u] = ks[i], [b, v] = ks[i + 1], k = ss((t - a) / (b - a)); return u.map((x, j) => lerp(x, v[j], k)); };
  const GR = [0x7cc46a, 0x8fd46f, 0x5fae5a, 0x4f9c57, 0x6dbb63], BARK = [0x8a5432, 0x7a4a2c, 0x96603a];
  let root, plants = {}, mound, board, cur = null, seenKey, show = null, want = false, leafMat;

  /* ---- 姿（0=種 … 7=大樹）。使うものだけ、そのとき作る ---- */
  const leafAt = (b, p, yaw, up, len, wid, c) => { const q = Math.cos(up); b.base.compose(new THREE.Vector3(p[0] + Math.sin(yaw) * q * len, p[1] + Math.sin(up) * len, p[2] + Math.cos(yaw) * q * len), new THREE.Quaternion().setFromEuler(new THREE.Euler(-up, yaw, 0, 'YXZ')), new THREE.Vector3(1, 1, 1)); b.add(G.ball, c, [0, 0, 0], [0, 0, 0], [wid, wid * .3, len]); b.base.identity(); };
  function seed() { const g = new THREE.Group(), b = new Bag(); b.add(G.ball, 0xe6c088, [0, .14, 0], [0, 0, .5], [.24, .17, .18]).add(G.lowball, 0xf6dcae, [.05, .21, .08], [0, 0, .5], [.09, .05, .06]).add(G.lowball, 0xb98a54, [-.17, .05, 0], [0, 0, .5], [.05, .04, .05]); g.add(b.mesh(mat)); return g; }
  function sprout() {
    const g = new THREE.Group(), b = new Bag(); b.add(tube([[0, 0, 0], [.04, .3, .01], [-.03, .62, 0], [0, .92, 0]], .05), GR[0]); g.add(b.mesh(mat));
    for (const i of [0, 1]) { const p = new THREE.Group(), l = new Bag(); p.position.set(0, .9, 0); p.rotation.order = 'YXZ'; p.rotation.set(-.3, i ? PI / 2 : -PI / 2, 0); l.add(G.ball, 0x9be07a, [0, 0, .4], [0, 0, 0], [.27, .06, .4]).add(G.ball, GR[2], [0, .025, .4], [0, 0, 0], [.025, .055, .35]); p.add(l.mesh(mat)); g.add(p); } return g;
  }
  function flower() {
    const g = new THREE.Group(), b = new Bag(), top = 1.6, head = new THREE.Group(), petals = []; b.add(tube([[0, 0, 0], [.06, .5, .02], [-.05, 1.08, -.01], [0, top, 0]], .06), GR[2]);
    for (const [y, yaw] of [[.42, .9], [.8, 3.9], [1.12, 2.1]]) leafAt(b, [0, y, 0], yaw, .5, .3, .17, GR[1]); g.add(b.mesh(mat)); head.position.set(0, top, 0); g.add(head);
    const s = new Bag(); for (let i = 0; i < 5; i++) leafAt(s, [0, 0, 0], i * 1.2566, .95, .13, .08, GR[3]); s.add(G.ball, GR[3], [0, -.01, 0], [0, 0, 0], [.11, .08, .11]); head.add(s.mesh(mat));
    const c = new Bag(); c.add(G.ball, 0xffcb1f, [0, .09, 0], [0, 0, 0], [.14, .09, .14]); for (let i = 0; i < 8; i++) c.add(G.lowball, 0xf2a01e, [Math.sin(i * .785) * .08, .16, Math.cos(i * .785) * .08], [0, 0, 0], .024); const core = c.mesh(mat); head.add(core);
    const layer = (n, len, wid, off, cols, inner) => { for (let i = 0; i < n; i++) { const p = new THREE.Group(), q = new THREE.Group(), pb = new Bag(); p.rotation.y = off + i * PI * 2 / n; q.position.set(0, .05, .05); pb.add(G.ball, cols[i % 2], [0, 0, len], [0, 0, 0], [wid, .04, len]); q.add(pb.mesh(mat)); p.add(q); head.add(p); petals.push([q, inner]); } };
    layer(8, .27, .15, 0, [0xffa9b8, 0xff97aa], 0); layer(6, .2, .12, .4, [0xffc3ce, 0xffb3c1], 1);
    g.userData.bloom = k => { for (const [q, inner] of petals) q.rotation.x = -lerp(inner ? 1.8 : 1.72, inner ? .62 : .2, k); core.scale.setScalar(lerp(.4, 1, clamp(k))); head.scale.setScalar(lerp(1, 1.8, k)); head.rotation.x = lerp(0, .8, clamp(k)); }; return g;
  }
  function tree(o) {
    leafMat ??= Object.assign(mat.clone(), { transparent: true });
    const g = new THREE.Group(), b = new Bag(), r = mul(o.seed), { h, rt, rb, R } = o, cy = h + R * .45, balls = []; b.add(new THREE.CylinderGeometry(rt, rb, h, 18), BARK[0], [0, h / 2, 0]);
    for (let i = 0; i < (o.roots || 0); i++) { const a = i / o.roots * 6.283 + r() * .5, L = rb * (.7 + r() * .6), s = Math.sin(a), c = Math.cos(a); b.add(tube([[s * rb * .5, rb * 1.7, c * rb * .5], [s * rb * 1.05, rb * .6, c * rb * 1.05], [s * (rb + L), -.12, c * (rb + L)]], rb * .34, 10), BARK[1 + i % 2]); }
    const shade = u => u > .45 ? GR[1] : u < -.1 ? GR[3] : GR[[0, 4, 2][balls.length % 3]];
    const blob = (x, y, z, rad, n, flat) => { balls.push([x, y, z, rad * .62]); b.add(G.ball, GR[0], [x, y, z], [0, 0, 0], [rad * .62, rad * .56, rad * .62]); for (let i = 0; i < n; i++) { const a = r() * 6.283, u = r() * 1.5 - .5, s = Math.sqrt(1 - Math.min(1, u * u)), d = rad * (.3 + r() * .45), br = rad * (.38 + r() * .2), p = [x + Math.sin(a) * s * d, y + u * d * flat, z + Math.cos(a) * s * d]; b.add(G.ball, shade(u), p, [0, 0, 0], [br, br * .9, br]); balls.push([...p, br]); } };
    blob(0, cy, 0, R, o.n, .85);
    for (let j = 0; j < (o.tiers || 0); j++) { const a = j / o.tiers * 6.283 + .4, y = h * (.56 + (j % 2) * .16), d = R * .8, c = [Math.sin(a) * d, y + R * .16, Math.cos(a) * d]; b.add(tube([[0, y - R * .2, 0], [c[0] * .5, y - R * .05, c[2] * .5], c], rt * .3, 10), BARK[2]); blob(...c, R * .4, 6, .8); }
    for (let i = 0; i < (o.flowers || 0); i++) { const q = balls[1 + (r() * (balls.length - 1) | 0)], a = r() * 6.283, u = r() * 1.1 - .1, s = Math.sqrt(1 - Math.min(1, u * u)); b.add(G.lowball, [0xffb3c1, 0xffffff, 0xffd86b, 0xff9db0][i % 4], [q[0] + Math.sin(a) * s * q[3], q[1] + u * q[3] * .9, q[2] + Math.cos(a) * s * q[3]], [0, 0, 0], Math.max(.07, R * .034)); }
    g.add(b.mesh(leafMat)); if (o.fruits) { const m = new THREE.MeshStandardMaterial({ color: 0xffe9a8, emissive: 0xffc23a, emissiveIntensity: 1.7, roughness: .5 }); for (let i = 0; i < o.fruits; i++) { const a = r() * 6.283, d = R * (.25 + r() * .62), f = new THREE.Mesh(G.lowball, m); f.position.set(Math.sin(a) * d, cy - R * (.5 + r() * .12), Math.cos(a) * d); f.scale.setScalar(.2 + r() * .1); g.add(f); } } return g;
  }
  // k: 大きさ / y: 根元の高さ / top: 光る高さ / far: 場面のときのカメラの遠さ
  const FORM = [
    { key: 'seed', make: seed, k: 1.3, y: MY - .03, top: .9, far: 1 }, { key: 'sprout', make: sprout, k: 1.3, y: MY - .05, top: 1.5, far: 1 },
    { key: 'flower', make: flower, k: 1, y: MY - .05, top: 2, far: 1.05 }, { key: 'flower', make: flower, k: 1.1, y: MY - .05, top: 2.1, far: 1.05 },
    { key: 'young', make: () => tree({ h: 1.3, rt: .06, rb: .1, R: .74, n: 6, seed: 11 }), k: 1.25, y: .2, top: 2.3, far: 1.1 },
    { key: 'tree', make: () => tree({ h: 2.5, rt: .2, rb: .32, R: 1.9, n: 13, seed: 12, flowers: 18, roots: 4 }), k: .95, y: .12, top: 3.6, far: 1.4 },
    { key: 'big', make: () => tree({ h: 4.4, rt: .48, rb: .8, R: 3.7, n: 24, seed: 13, flowers: 48, roots: 6 }), k: .75, y: 0, top: 4.8, far: 1.85 },
    { key: 'giant', make: () => tree({ h: 9, rt: 1.5, rb: 2.5, R: 8, n: 46, seed: 14, flowers: 140, roots: 9, tiers: 6, fruits: 30 }), k: .48, y: 0, top: 6.4, far: 2.3 },
  ];
  const sizeOf = d => { const s = d.stages, i = d.stageIndex, a = s[i]?.fromLevel ?? 1, b = s[i + 1]?.fromLevel ?? a + 50; return FORM[i].k * lerp(.88, 1.08, clamp((d.level - a) / Math.max(1, b - a))); };
  function put(i, size) { for (const p of Object.values(plants)) p.visible = false; const f = FORM[i], g = plants[f.key] ??= root.add(f.make()) && root.children.at(-1); g.visible = true; g.position.y = f.y; g.rotation.set(0, 0, 0); g.scale.setScalar(size); g.userData.bloom?.(i === 3 ? 1 : 0); mound.visible = i < 5; return g; }
  function build() {
    root = new THREE.Group(); root.position.set(AT[0], 0, AT[1]); scene.add(root); const b = new Bag(), r = mul(21); b.add(G.dome, 0x8a5a36, [0, 0, 0], [0, 0, 0], [1.05, .36, 1.05]);
    for (let i = 0; i < 9; i++) { const a = r() * 6.283, d = .35 + r() * .55; b.add(G.lowball, 0x74482a, [Math.sin(a) * d, .36 * Math.sqrt(1 - d * d / 1.1) - .01, Math.cos(a) * d], [0, 0, 0], .06 + r() * .04); } mound = b.mesh(mat); root.add(mound);
    const g = new THREE.Group(), s = new Bag(), c = document.createElement('canvas'); c.width = 512; c.height = 256; s.add(G.box, 0x9a6a3e, [0, .5, 0], [0, 0, 0], [.1, 1, .1]).add(G.box, 0xe9c58f, [0, 1.12, .04], [0, 0, 0], [1.34, .72, .08]); g.add(s.mesh(mat));
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; const p = new THREE.Mesh(new THREE.PlaneGeometry(1.22, .61), new THREE.MeshStandardMaterial({ map: t, roughness: .9 })); p.position.set(0, 1.12, .085); g.add(p); g.position.set(2.35, 0, .9); g.rotation.y = -.25; root.add(g);
    board = lv => { const x = c.getContext('2d'); x.fillStyle = '#fff3d6'; x.fillRect(0, 0, 512, 256); x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillStyle = '#22315a'; x.font = '800 86px "M PLUS Rounded 1c","Hiragino Maru Gothic ProN",sans-serif'; x.fillText('みんなの木', 256, 88); x.fillStyle = '#1f8580'; x.font = '800 62px "M PLUS Rounded 1c","Hiragino Maru Gothic ProN",sans-serif'; x.fillText(`レベル ${lv}`, 256, 188); t.needsUpdate = true; };
    Nav.block(...AT, 2.2, 2.2); Nav.block(AT[0] + 2.35, AT[1] + .9, .5, .3); Nav.bake();
    const btn = document.createElement('button'); btn.textContent = 'みんなの木'; btn.onclick = e => { e.stopPropagation(); $('#list-x').click(); walk(); }; $('#rooms').prepend(btn);
  }

  /* ---- 光・紙ふぶき（場面のあいだだけ） ---- */
  const dot = f => { const c = document.createElement('canvas'); c.width = c.height = 64; f(c.getContext('2d')); return new THREE.CanvasTexture(c); }, soft = (x, mid) => { const g = x.createRadialGradient(32, 32, 0, 32, 32, 32); g.addColorStop(0, '#fff'); g.addColorStop(.28, mid); g.addColorStop(1, 'rgba(255,240,190,0)'); x.fillStyle = g; x.fillRect(0, 0, 64, 64); };
  let fx;
  function makeFx() {
    const N = 420, pos = new Float32Array(N * 3), col = new Float32Array(N * 3), geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(pos, 3)); geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    const pts = new THREE.Points(geo, new THREE.PointsMaterial({ size: .42, map: dot(x => soft(x, 'rgba(255,255,255,.7)')), vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false })); pts.frustumCulled = false;
    const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: dot(x => soft(x, 'rgba(255,250,210,.5)')), color: 0xfff1b0, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
    const halo = new THREE.Mesh(new THREE.RingGeometry(.82, 1, 64), new THREE.MeshBasicMaterial({ color: 0xfff3b0, transparent: true, depthWrite: false, side: THREE.DoubleSide, fog: false })); halo.rotation.x = -PI / 2; halo.position.y = .06;
    const CN = 200, conf = new THREE.InstancedMesh(new THREE.PlaneGeometry(.15, .1), new THREE.MeshStandardMaterial({ side: THREE.DoubleSide, roughness: .95 }), CN), r = mul(51), c = new THREE.Color(), bits = Array.from({ length: CN }, (_, i) => { conf.setColorAt(i, c.set([0x8fd46f, 0xffb3c1, 0xffd86b, 0xffffff, 0x55c4cf][i % 5])); const a = r() * 6.283, q = Math.sqrt(r()) * 5; return { x: Math.sin(a) * q, z: Math.cos(a) * q, y: lerp(4.4, 8, r()), v: lerp(.9, 1.7, r()), d: r() * 3, w: 2 + r() * 3, ph: r() * 6.283 }; }); conf.frustumCulled = false;
    const g = new THREE.Group(), D = new THREE.Object3D(), pal = [0xfff3b0, 0xffd86b, 0xffffff, 0xffb3c1].map(x => new THREE.Color(x)); g.add(pts, glow, halo, conf); root.add(g);
    const spark = Array.from({ length: N }, (_, i) => { const a = r() * 6.283, u = clamp(r() * 2 - .75, -1, 1), s = Math.sqrt(1 - u * u), v = (i < 170 ? 4.6 : 2.6) * (.3 + r() * .7); return { x: Math.sin(a) * s * v, y: u * v, z: Math.cos(a) * s * v, t: i < 170 ? 0 : .8 + (i % 12) * .42, life: .8 + r() }; });
    return { g, at(t, top, big) { // t: ぽんっ からの秒数
      const shake = t < 0 ? prog(t, -1.8, 0) ** 2 : 0; glow.position.set(0, top, 0); glow.material.opacity = t < 0 ? .6 * shake : lerp(.95, .15, ss(t / 1.3)); glow.scale.setScalar((t < 0 ? lerp(.8, 2.4, shake) : lerp(6, 3.4, ss(t / 1.4))) * big);
      const h = clamp(t / .9); halo.material.opacity = t >= 0 && h < 1 ? (1 - h) * .85 : 0; halo.scale.setScalar(lerp(1, 7, 1 - (1 - h) ** 2));
      spark.forEach((p, i) => { const q = t - p.t, on = q > 0 && q < p.life, e = (1 - Math.exp(-2.4 * q)) / 2.4, v = on ? (1 - q / p.life) ** 1.3 : 0, c = pal[i % 4]; pos.set(on ? [p.x * e * big, top + p.y * e * big - .5 * q * q, p.z * e * big] : [0, -50, 0], i * 3); col.set([c.r * v, c.g * v, c.b * v], i * 3); }); geo.attributes.position.needsUpdate = geo.attributes.color.needsUpdate = true;
      bits.forEach((p, i) => { const q = t - .15 - p.d; if (q < 0) D.scale.setScalar(0); else { const tl = (p.y - .08) / p.v, te = Math.min(q, tl); D.scale.setScalar(1); D.position.set(p.x + Math.sin(te * p.w * .5 + p.ph) * .45, p.y - p.v * te, p.z + Math.cos(te * p.w * .4 + p.ph) * .45); D.rotation.set(q >= tl ? -PI / 2 : te * p.w + p.ph, q >= tl ? 0 : te * 2.3, p.ph); } D.updateMatrix(); conf.setMatrixAt(i, D.matrix); }); conf.instanceMatrix.needsUpdate = true;
    } };
  }

  /* ---- レベルアップの場面：みんなが集まる → じっと見る → ぽんっ → 喜びが広がる ---- */
  const POP = 4.4, END = 11.5, HOLD = 24, calm = matchMedia('(prefers-reduced-motion:reduce)').matches;
  const UP = ['', '種から、芽が出ました！', '芽に、つぼみがつきました！', 'つぼみが、ひらきました！', '若木に育ちました！', 'りっぱな木になりました！', '大きな木に育ちました！', 'とうとう、大樹になりました！'], WOW = ['', '芽が出た！', 'つぼみだ！', '咲いた！', '木になった！', '大きくなった！', 'おっきい！', '大樹だ！'];
  function play(from, to) { // from・to: { level, stageIndex, stages }
    if (show) return; fx ??= makeFx(); fx.g.visible = true; const grew = from.stageIndex !== to.stageIndex, cast = X.begin(['26', '14', '19', '09', '01', '13', '20', '17', '03', '21'], 10), r = mul(5), mid = 0; // cast[0] は自分
    const order = cast.length > 1 ? [...cast.slice(1, 1 + (cast.length >> 1)), cast[0], ...cast.slice(1 + (cast.length >> 1))] : cast, centre = order.indexOf(cast[mid]), wide = to.stageIndex > 5 ? 1.25 : 1;
    show = { t: calm ? POP - .4 : 0, from, to, grew, said: 0, list: order.map((f, i) => { const a = lerp(64, 296, order.length > 1 ? i / (order.length - 1) : .5) * PI / 180, R = [2.75, 3.2][i % 2] * wide, t0 = r() * .5; return { f, i, to: [Math.sin(a) * R, Math.cos(a) * R], from: [Math.sin(a) * (R + 2.2), Math.cos(a) * (R + 2.2)], t0, t1: t0 + 1.9 + r() * .4, cheer: POP + .1 + Math.abs(i - centre) * .2, ph: r() * 9 }; }) };
    show.says = [[POP + .45, centre, 'うわー！'], [POP + 1.2, centre + 1, grew ? WOW[to.stageIndex] : '育った！'], [POP + 2, centre - 1, 'すごい！'], [POP + 2.9, centre + 2, 'やったー！']];
    put(from.stageIndex, sizeOf(from)); document.body.classList.add('showing'); $('#tr-up').hidden = false; $('#tr-lv').hidden = true; $('#tr-b').textContent = `レベル ${to.level}`; $('#tr-t').textContent = grew ? UP[to.stageIndex] : '木が、ひとまわり育ちました！'; $('#tr-s').hidden = to.level !== cur.level; $('#tr-s').textContent = `みんなで話した時間　合計 ${hours(cur.talkMinutes)}`; $('#tr-skip').textContent = 'とばす';
  }
  function stop() { if (!show) return; const d = show.to; show = null; fx.g.visible = false; X.end(); document.body.classList.remove('showing'); $('#tr-up').hidden = true; remember(Math.max(seen(), d.level)); const o = old(cur); put(o.stageIndex, sizeOf(o)); gauge(); }
  function act(dt) {
    const s = show, t = s.t += dt, F = FORM[s.to.stageIndex], bloom = s.from.stageIndex === 2 && s.to.stageIndex === 3, shake = t < POP && !calm ? prog(t, POP - 1.8, POP) ** 2 : 0, a = sizeOf(s.from), b = sizeOf(s.to);
    let g; if (t < POP) { g = plants[FORM[s.from.stageIndex].key]; g.rotation.z = Math.sin(t * 42) * (s.from.stageIndex ? .06 : .25) * shake; g.scale.setScalar(a * (1 + .05 * shake * Math.abs(Math.sin(t * 20)))); }
    else { if (!s.popped) { s.popped = true; put(s.to.stageIndex, b); $('#tr-lv').hidden = true; } g = plants[F.key]; const k = elastic(prog(t, POP, POP + 1)); if (bloom) { g.userData.bloom(k); g.scale.setScalar(lerp(a, b, clamp(k))); } else { const v = s.grew ? Math.max(.001, k) : lerp(a / b, 1, k); g.scale.set(b * (s.grew ? Math.max(.001, backOut(prog(t, POP, POP + .6))) : v), b * v, b * (s.grew ? Math.max(.001, backOut(prog(t, POP, POP + .6))) : v)); } g.rotation.z = Math.sin(t * 2.1) * .025; }
    for (const m of s.list) { let x, z, pose; if (t < m.t1) { const k = prog(t, m.t0, m.t1), e = 1 - (1 - k) ** 1.5; x = lerp(m.from[0], m.to[0], e); z = lerp(m.from[1], m.to[1], e); pose = k > 0 ? 'walk' : 'idle'; } else { [x, z] = m.to; pose = t < POP - 1.9 ? 'idle' : t < m.cheer ? (m.i % 3 === 1 ? 'think' : 'idle') : m.i % 4 === 2 && t > m.cheer + 1.8 ? 'wave' : 'cheer'; } m.f.root.position.set(AT[0] + x, 0, AT[1] + z); m.f.root.rotation.y = Math.atan2(-x, -z); animate(m.f, pose, t + m.ph, dt); }
    while (s.says[s.said]?.[0] <= t) { const [, i, w] = s.says[s.said++]; const m = s.list[(i + s.list.length) % s.list.length]; X.say(m.f, w, 1.8); }
    fx.at(t - POP, F.top, clamp(F.far, 1, 1.7)); if (t > POP + 1.3 && $('#tr-lv').hidden) { $('#tr-lv').hidden = false; $('#tr-skip').textContent = '閉じる'; } if (t > HOLD) stop(); // 終わりの場面は、つぶやくか閉じるまで少し待つ
  }
  // 場面のあいだのカメラ。縦長の画面では、横に広がった仲間が入るように引く
  function lens(cam) { const { t, to, from } = show, k = lerp(FORM[from.stageIndex].far, FORM[to.stageIndex].far, ss(prog(t, POP - .3, POP + 1.2))) * Math.max(1, 1.12 / cam.aspect), p = keys(t, [[0, [0, 7.5, 15]], [2.6, [1.6, 4.8, 11.8]], [POP - .6, [.7, 3, 8.4]], [POP, [.4, 2.6, 7.4]], [POP + .7, [.3, 2.8, 8.2]], [8, [-1, 3.4, 9.6]], [END, [-1.6, 4.1, 11]]]), y = lerp(1, FORM[to.stageIndex].top * .55, ss(prog(t, POP, POP + 1.4))); cam.position.set(AT[0] + p[0] * k, p[1] * k, AT[1] + p[2] * k); cam.lookAt(AT[0], y, AT[1]); }

  /* ---- つぶやきで紹介：場面の写真と、同じアニメーションを見られるリンクを付けて、本人が投稿する ---- */
  let photo = null, sharing = 0;
  function share() {
    const { level } = show.to, title = $('#tr-t').textContent, c = X.snap(1200, 675), x = c.getContext('2d'), F = '"M PLUS Rounded 1c","Hiragino Maru Gothic ProN",sans-serif';
    x.textAlign = 'center'; x.textBaseline = 'middle'; x.lineJoin = 'round'; x.fillStyle = '#ffcb1f'; x.beginPath(); x.roundRect(490, 516, 220, 56, 28); x.fill(); x.fillStyle = '#22315a'; x.font = `800 34px ${F}`; x.fillText(`レベル ${level}`, 600, 546); x.font = `800 48px ${F}`; x.strokeStyle = '#14615d'; x.lineWidth = 12; x.strokeText(title, 600, 616); x.fillStyle = '#fff'; x.fillText(title, 600, 616);
    photo = c; sharing = level; $('#ts-img').src = c.toDataURL('image/jpeg', .85); $('#ts-in').value = `みんなの木が、レベル${level}になりました🌱\n${title}\n\nみんなで会話するほど、大きく育っていきます！`; stop(); $('#dl-share').showModal();
  }
  $('#tr-share').onclick = share;
  $('#dl-share form').onsubmit = async e => {
    e.preventDefault(); const b = $('#ts-go'), text = $('#ts-in').value.trim(); if (b.disabled || !text) return; b.disabled = true;
    try {
      const f = new FormData(), jpg = await new Promise(r => photo.toBlob(r, 'image/jpeg', .85)); f.append('body', `${text}\n${location.origin}/office/?tree=${sharing}`); if (jpg) f.append('images', jpg, 'tree.jpg');
      const r = await fetch('/api/haruka/tweets', { method: 'POST', body: f }), d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || '投稿できませんでした。もう一度お試しください'); $('#dl-share').close(); O.toast('つぶやきに投稿しました！');
    } catch (x) { $('#ts-err').textContent = x.message; } finally { b.disabled = false; }
  };
  $('#dl-share').addEventListener('close', () => { photo = null; $('#ts-err').textContent = ''; $('#ts-img').removeAttribute('src'); });
  // つぶやきの「アニメーションを見る」から来たとき（/office/?tree=レベル）：まだ育っていないレベルは見せない
  let asked = +new URLSearchParams(location.search).get('tree') || 0; if (asked) history.replaceState(null, '', location.pathname);
  const atLevel = level => ({ ...cur, level, stageIndex: stageAt(cur, level) });

  /* ---- 木を見る ---- */
  const hours = m => { m = Math.round(m || 0); return m < 60 ? `${m}分` : `${Math.floor(m / 60)}時間${m % 60 ? `${m % 60}分` : ''}`; };
  const walk = () => { want = true; X.go(AT[0] + .3, AT[1] + 2.4); };
  function card() {
    const d = cur; $('#tc-lv').textContent = `レベル ${d.level}　${d.stage}`; $('#tc-bar').style.width = clamp(d.progress) * 100 + '%'; $('#tc-next').textContent = `あと${hours(Math.max(1, Math.ceil(d.remainingMinutes)))}話すと、レベル${d.level + 1}になります。`;
    $('#tc-live').hidden = !d.live?.length; $('#tc-road').replaceChildren(...d.stages.map((s, i) => { const l = document.createElement('li'); l.textContent = s.name; l.className = i === d.stageIndex ? 'on' : i < d.stageIndex ? 'done' : ''; return l; }));
    $('#tc-bonus').textContent = d.rules?.bonus > 1 ? `ひとことでも、全員が話した会議は${d.rules.bonus}倍育ちます！` : ''; $('#tc-again').hidden = d.level < 2; $('#dl-tree').showModal();
  }
  /* ---- 話した時間のゲージ（時計の横にいつも出る）。みんなの合計だけ。だれが何分話したかは来ないし、出さない ---- */
  let shown = null, upTimer = 0;
  function gauge() {
    const d = cur, live = d.live || [], plus = k => live.reduce((n, s) => n + (+s[k] || 0), 0), from = d.levelStartMinutes, span = d.nextLevelMinutes - from, late = seen() < d.level; // まだ見ていないレベルアップは、場面を見るまで「満タン」にしておく
    const now = late ? 1 : span > 0 ? clamp((d.xpMinutes - from) / span) : clamp(d.progress), add = late || !(span > 0) ? 0 : clamp(plus('xpMinutes') / span, 0, 1 - now), total = Math.round((+d.talkMinutes || 0) + plus('talkMinutes')), left = Math.max(1, Math.ceil(d.remainingMinutes - plus('xpMinutes')));
    $('#ga-lv').textContent = `Lv.${late ? seen() : d.level}`; $('#ga-min').textContent = hours(total); $('#ga-now').style.width = now * 100 + '%'; $('#ga-live').style.width = add * 100 + '%';
    const b = $('#gauge'); b.classList.toggle('live', live.length > 0); b.title = `みんなで話した時間　合計 ${hours(total)}。${live.length ? '黄色は、いまの会議で増えている分です。' : ''}${now + add >= 1 ? 'もうすぐ、木が育ちます！' : `あと${hours(left)}話すと、レベル${d.level + 1}になります。`}`; b.setAttribute('aria-label', b.title); b.hidden = false;
    if (shown !== null && total > shown && !show) { const u = $('#ga-up'); u.hidden = true; void u.offsetWidth; u.textContent = `＋${hours(total - shown)}`; u.hidden = false; clearTimeout(upTimer); upTimer = setTimeout(() => { u.hidden = true; }, 4000); }
    shown = total;
  }
  $('#gauge').onclick = () => { if (!show && cur) card(); };
  $('#tr-skip').onclick = stop; $('#tc-again').onclick = () => { $('#dl-tree').close(); play(atLevel(cur.level - 1), cur); };
  const remember = lv => { try { localStorage.setItem(seenKey, lv); } catch { /* 覚えられなければ、次も出る */ } }, seen = () => { try { return Math.max(1, +localStorage.getItem(seenKey) || 1); } catch { return cur.level; } };
  const free = () => !show && !document.hidden && !O.picking() && !O.talking() && $('#chat').hidden && $('#list').hidden && $('#ring').hidden && ![...document.querySelectorAll('dialog')].some(d => d.open) && !window.officeGuide?.pending();
  const ok = d => d && Number.isInteger(d.level) && d.level >= 1 && Number.isInteger(d.stageIndex) && d.stageIndex >= 0 && d.stageIndex < FORM.length && Array.isArray(d.stages);
  const stageAt = (d, lv) => Math.max(0, Math.min(FORM.length, d.stages.filter(s => s.fromLevel <= lv).length) - 1);
  async function read() {
    try { const r = await fetch(O.talkOrigin + '/api/tree', { credentials: 'omit' }); if (r.status !== 200) return; const d = await r.json(); if (!ok(d)) return; cur = d; if (!root) { build(); X.onFrame = tick; X.onTap = tap; X.lens = lens; put(...start(d)); } board(d.level); gauge(); if (!show && seen() >= d.level) put(d.stageIndex, sizeOf(d)); } catch { /* 読めないときは、いまの木のまま */ }
  }
  const old = d => atLevel(Math.min(seen(), d.level)), start = d => { const o = old(d); return [o.stageIndex, sizeOf(o)]; }; // まだ見ていない分は、場面で育つまで前の姿で見せる
  let sway = 0, check = 0;
  function tick(dt) {
    if (show) { if (!$('#ring').hidden) return stop(); return act(dt); }
    sway += dt; const g = plants[FORM[stageNow()].key]; if (g && !calm) g.rotation.z = Math.sin(sway * 1.3) * .012;
    if (leafMat) { const v = X.gap(AT[0], FORM[stageNow()].top, AT[1]) < FORM[stageNow()].top * .62 ? .05 : 1; leafMat.opacity += (v - leafMat.opacity) * Math.min(1, dt * 8); leafMat.depthWrite = leafMat.opacity > .9; } // 自分が木のうしろに入ったら、透かす
    if (want && X.arrived()) { want = false; const [x, z] = O.pos(); if (Math.hypot(x - AT[0], z - AT[1]) < 4 && free()) card(); }
    if ((check += dt) > 1.2) { check = 0; if (!free()) return; if (asked > 1) { const n = Math.min(Math.floor(asked), cur.level); asked = 0; if (n > 1) return play(atLevel(n - 1), n === cur.level ? cur : atLevel(n)); } if (cur.level > seen()) play(old(cur), cur); }
  }
  const stageNow = () => stageAt(cur, Math.min(seen(), cur.level));
  function tap(ray) { if (!ray.intersectObject(root, true).length) { want = false; return false; } walk(); return true; }
  const wait = setInterval(() => { if (!Q.me()) return; clearInterval(wait); if (!Q.has('tree')) return; seenKey = 'hvo-tree-' + Q.me(); read(); setInterval(() => document.hidden || read(), 60000); }, 500);
  window.officeTree = { read, play, stop, card: () => card(), showing: () => !!show, time: () => show?.t ?? null, data: () => cur, at: AT };
})();
