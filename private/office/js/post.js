/* 作品スクリーンと、おてがみポスト：納品された作品がスクリーンに流れ、その場で「ナイス！」できる。ポストからは、相手を選んで置き手紙を出せる（2026-12-27 に「納品」の入口はやめた）。HFS の中（/office/）だけ。
   作品は HFS の「新着納品」（/api/haruka/showcase）から読む。遅れ・修正回数・順位は来ないし、出さない。読めないときは、スクリーンを出さずに何もしない */
(() => {
  const Q = window.officeChat, O = window.__office; if (!Q || !O) return;
  const $ = s => document.querySelector(s), X = O.stage, { scene, mat } = X, AT = [9.2, 8.6], SW = 6.6, SH = 4.125, SY = 2.95, POST = [4.1, 6.5], FONT = '"M PLUS Rounded 1c","Hiragino Maru Gothic ProN",sans-serif', W = 1280, H = 800;
  const get = async (url, body) => { const r = await fetch(url, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : undefined), d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || '通信に失敗しました'); return d; };
  const keep = (k, v) => { try { localStorage.setItem(`hvo-post-${k}-${Q.me()}`, JSON.stringify(v)); } catch { /* 覚えられなくても動く */ } }, kept = k => { try { return JSON.parse(localStorage.getItem(`hvo-post-${k}-${Q.me()}`)); } catch { return null; } };
  let works = [], at = 0, view = 0, root, screen, lamp, flowers, ctx, tex, want = false, age = 0, glow = 0, check = 0, drawn = 0, back, bctx, btex, fade = 0, ghost = 1; const cine = [];

  /* ---- 大きなスクリーン：舞台・スピーカー・光る枠。動かない部品は1つの形にまとめ、光る所も1つにまとめる ---- */
  function theater() {
    const [x, z] = AT, b = new Bag(), l = new Bag(), fl = (o, w = 1) => { const m = o.material; m.transparent = true; cine.push([m, w]); return o; };
    b.add(G.box, C.navy, [x, .1, z + .1], [0, 0, 0], [8.6, .2, 1.5]).add(G.box, 0x16203f, [x, SY, z - .1], [0, 0, 0], [SW + .5, SH + .5, .22]).add(G.box, C.navy, [x, .5, z - .15], [0, 0, 0], [5, .8, .3]);
    for (const s of [-1, 1]) { const q = x + s * 3.85; b.add(G.box, 0x1b2444, [q, 1.3, z], [0, -s * .16, 0], [.62, 2.2, .6]); for (const [y, r] of [[.72, .23], [1.35, .23], [1.95, .15]]) b.add(G.cyl, 0x59606e, [q - s * .05, y, z + .31], [Math.PI / 2, 0, 0], [r, .05, r]).add(G.cyl, 0x11182f, [q - s * .05, y, z + .335], [Math.PI / 2, 0, 0], [r * .7, .05, r * .7]); }
    const T = SY + SH / 2 + .14, D = SY - SH / 2 - .14, R = SW / 2 + .14; for (const y of [T, D]) l.add(G.box, 0xffcb1f, [x, y, z + .03], [0, 0, 0], [SW + .36, .07, .07]); for (const s of [-1, 1]) l.add(G.box, 0xffcb1f, [x + s * R, SY, z + .03], [0, 0, 0], [.07, SH + .28, .07]); l.add(G.box, 0x4fe0d0, [x, .21, z + .86], [0, 0, 0], [8.5, .05, .05]).add(STAR, 0xffcb1f, [x, T + .32, z], [0, 0, 0], .34);
    const m = b.mesh(mat.clone()); root.add(fl(m)); const g = new THREE.Mesh(l.mesh(null).geometry, new THREE.MeshBasicMaterial({ vertexColors: true })); root.add(fl(g)); neon = g.material;
    const pl = map => { const q = new THREE.Mesh(new THREE.PlaneGeometry(SW, SH), new THREE.MeshBasicMaterial({ map, toneMapped: false })); q.position.set(x, SY, z + .03); return q; }; root.add(fl(screen = pl(tex)));
    const c = document.createElement('canvas'); c.width = W; c.height = H; bctx = c.getContext('2d'); btex = new THREE.CanvasTexture(c); btex.colorSpace = THREE.SRGBColorSpace; back = pl(btex); back.material.transparent = true; back.position.z += .015; back.visible = false; root.add(back); // 作品が変わるとき、前の絵がふわっと消える
    const k = document.createElement('canvas'); k.width = k.height = 128; const q = k.getContext('2d'), r = q.createRadialGradient(64, 8, 4, 64, 8, 118); r.addColorStop(0, 'rgba(120,235,225,.75)'); r.addColorStop(1, 'rgba(120,235,225,0)'); q.fillStyle = r; q.fillRect(0, 0, 128, 128); // 床に落ちる、スクリーンの明かり
    halo = new THREE.Mesh(new THREE.PlaneGeometry(8.4, 4.6), new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(k), transparent: true, depthWrite: false, toneMapped: false })); halo.rotation.x = -Math.PI / 2; halo.position.set(x, .045, z + 3.1); root.add(halo); cine.push([halo.material, .5]);
  }
  let neon, halo;
  /* ---- スクリーンとポスト ---- */
  function build() {
    root = new THREE.Group(); const b = new Bag(), c = document.createElement('canvas'); c.width = W; c.height = H; ctx = c.getContext('2d'); tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
    const scr = Q.has('screen'), box_ = Q.has('letter'); if (scr) theater();
    if (box_) b.add(G.cyl, C.navy, [POST[0], .3, POST[1]], [0, 0, 0], [.13, .6, .13]).add(G.cyl, C.navy, [POST[0], .04, POST[1]], [0, 0, 0], [.4, .08, .4]).add(G.box, 0xe5533d, [POST[0], 1, POST[1]], [0, 0, 0], [.86, .9, .66]).add(G.ball, 0xe5533d, [POST[0], 1.45, POST[1]], [0, 0, 0], [.43, .26, .33])
      .add(G.box, C.dark, [POST[0], 1.22, POST[1] + .335], [0, 0, 0], [.56, .1, .02]).add(G.box, C.cream, [POST[0], .9, POST[1] + .335], [0, 0, 0], [.5, .34, .02]).add(STAR, C.yellow, [POST[0], .9, POST[1] + .35], [0, 0, 0], .13);
    if (box_) root.add(b.mesh(mat));
    lamp = new THREE.Mesh(G.ball, new THREE.MeshStandardMaterial({ color: 0xffe07a, emissive: 0xffc23a, emissiveIntensity: .2, roughness: .4 })); lamp.position.set(POST[0], 1.8, POST[1]); lamp.scale.setScalar(.13); if (box_) root.add(lamp);
    scene.add(root); if (scr) { Nav.block(AT[0], AT[1], 8.3, 1); X.focus = () => Math.abs(O.pos()[0] - AT[0]) < 3.8 && O.pos()[1] > AT[1] + 1 && O.pos()[1] < AT[1] + 6 ? [AT[0], 2.5, AT[1] + 1.2] : null; } if (box_) { X.sign('📮 おてがみポスト', POST[0], 2.55, POST[1]); Nav.block(...POST, .9, .8); } Nav.bake();
    for (const [t, k] of [['作品スクリーン', 'screen'], ['おてがみポスト', 'post']]) { if (!(k === 'screen' ? scr : box_)) continue; const btn = document.createElement('button'); btn.textContent = t; btn.onclick = e => { e.stopPropagation(); $('#list-x').click(); walk(k); }; $('#rooms').append(btn); }
  }
  // 自分の作品に届いた「ナイス！」のぶんだけ、席に花が咲く（5本まで。数は出さない）
  function bloom(n) {
    if (flowers) { scene.remove(flowers); flowers.geometry.dispose(); flowers = null; } const home = O.folk.find(f => f.d.id === O.state().char)?.d.home; if (!n || !home) return;
    const b = new Bag(), col = [0xffa9b8, 0xffd86b, 0xffffff, 0xf7938f, 0xc7a6ee]; b.add(G.cyl, C.cream, [0, .16, 0], [0, 0, 0], [.2, .32, .2]).add(G.cyl, C.teal, [0, .26, 0], [0, 0, 0], [.21, .07, .21]);
    for (let i = 0; i < Math.min(5, n); i++) { const a = i * 2.4, r = i ? .17 : 0, x = Math.cos(a) * r, z = Math.sin(a) * r, y = .74 + (i % 3) * .08; b.add(G.cyl, 0x4b9a5b, [x * .7, y / 2 + .1, z * .7], [0, 0, 0], [.02, y - .2, .02]).add(G.lowball, C.yellow, [x, y, z + .05], [0, 0, 0], .055); for (let k = 0; k < 5; k++) b.add(G.lowball, col[i], [x + Math.cos(k * 1.2566) * .09, y + Math.sin(k * 1.2566) * .09, z], [0, 0, 0], [.062, .062, .04]); }
    flowers = b.mesh(mat); flowers.position.set(home[0] - .95, 0, home[1] + .75); scene.add(flowers);
  }

  /* ---- 作品 ---- */
  const thumb = (w, s, again) => `/api/haruka/portfolio/thumbnail/${encodeURIComponent(w.file_id)}?s=${s}${again ? '&r=1' : ''}`;
  const load = (w, s) => { const one = again => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = thumb(w, s, again); }); return one().catch(() => one(true)).catch(() => null); }; // 納品してすぐは、縮小画像がまだ無いことがある
  const makers = w => { const n = [...new Set((w.creators || []).map(c => Q.people().find(p => p.id === c.id)?.name || c.nickname || String(c.full_name || '').split(/[\s　]+/)[0]).filter(Boolean))].map(Q.san); return n.length > 3 ? `${n.slice(0, 3).join('・')}ほか` : n.join('・'); };
  const fitText = (s, w) => { if (ctx.measureText(s).width <= w) return s; while (s && ctx.measureText(s + '…').width > w) s = s.slice(0, -1); return s + '…'; };
  let painted = false;
  async function paint(w) {
    const n = ++drawn, img = w && await load(w, 800); if (n !== drawn) return; if (bctx && painted) { bctx.drawImage(ctx.canvas, 0, 0); btex.needsUpdate = true; fade = 1; } painted = true; const g = ctx; g.fillStyle = '#101a38'; g.fillRect(0, 0, W, H); g.textBaseline = 'middle'; g.textAlign = 'center';
    if (img?.naturalWidth) { const put = (k, x, y, bw, bh) => { const s = k * Math[k === 1 ? 'min' : 'max'](bw / img.naturalWidth, bh / img.naturalHeight), iw = img.naturalWidth * s, ih = img.naturalHeight * s; g.drawImage(img, x + (bw - iw) / 2, y + (bh - ih) / 2, iw, ih); }; g.save(); g.beginPath(); g.rect(0, 0, W, H); g.clip(); g.globalAlpha = .3; put(1.05, 0, 0, W, H); g.globalAlpha = 1; put(1, 0, 0, W, H); g.restore(); }
    else { g.fillStyle = '#ffcb1f'; g.font = `800 84px ${FONT}`; g.fillText(w ? '新しい作品' : 'ここに作品が届きます', W / 2, 340); }
    const sh = g.createLinearGradient(0, H - 230, 0, H); sh.addColorStop(0, 'rgba(10,16,38,0)'); sh.addColorStop(.55, 'rgba(10,16,38,.82)'); sh.addColorStop(1, 'rgba(10,16,38,.95)'); g.fillStyle = sh; g.fillRect(0, H - 230, W, 230);
    g.textAlign = 'left'; const who = w ? makers(w) : ''; g.fillStyle = '#ffcb1f'; g.fillRect(44, H - 112, 10, who ? 84 : 50); g.fillStyle = '#ffffff'; g.font = `800 52px ${FONT}`; g.fillText(fitText(w ? w.project_name : '作品スクリーン', W - 130), 76, who ? H - 90 : H - 86); if (who) { g.fillStyle = '#8ff0e4'; g.font = `800 36px ${FONT}`; g.fillText(fitText(who, W - 130), 76, H - 42); }
    if (w) { g.fillStyle = 'rgba(16,26,56,.88)'; g.beginPath(); g.roundRect(36, 34, 330, 64, 32); g.fill(); g.fillStyle = '#ffcb1f'; g.beginPath(); g.arc(70, 66, 10, 0, 7); g.fill(); g.font = `800 32px ${FONT}`; g.fillText('NOW SHOWING', 94, 68); }
    tex.needsUpdate = true;
  }
  const flat = items => { const seen = new Set(); return (items || []).flatMap(i => i.type === 'bundle' ? i.creatives : [i.creative]).filter(w => w?.file_id && !seen.has(w.creative_id) && seen.add(w.creative_id)); };
  let busy = false;
  async function read() {
    if (busy) return; busy = true;
    try {
      const d = await get('/api/haruka/showcase?days=7&office=1'), now = view && $('#dl-post').open ? works[view - 1]?.creative_id : null, next = flat(d.items), old = kept('seen'), fresh = Array.isArray(old) ? next.filter(w => !old.includes(w.creative_id)) : [];
      if (!root) build(); const first = !works.length, here = works[at]?.creative_id; works = next; if (now) view = Math.max(0, works.findIndex(w => w.creative_id === now)) + 1; // 見ている途中で、別の作品に変わらないようにする
      keep('seen', next.map(w => w.creative_id));
      if (fresh.length) { at = works.indexOf(fresh[0]); age = 0; glow = 40; paint(works[at]); const who = makers(fresh[0]); O.toast(fresh.length > 1 ? `🎬 新しい作品が${fresh.length}本届きました！` : `🎬 ${who ? `${who}の` : ''}新しい作品が届きました！`); }
      else { at = Math.max(0, works.findIndex(w => w.creative_id === here)); if (first || works[at]?.creative_id !== here) paint(works[at]); }
    } catch { /* 読めないときは、いまのまま */ } finally { busy = false; }
  }
  // 自分の作品への「ナイス！」。お知らせベルの既読には触らない
  async function claps() {
    try {
      const d = await get('/api/notifications?type=portfolio_reaction&limit=100'), week = Date.now() - 7 * 864e5, rows = (d.notifications || []).filter(n => Date.parse(n.created_at) > week), last = kept('clap') || 0, who = r => new Set(r.map(n => n.sender_id)).size, fresh = rows.filter(n => Date.parse(n.created_at) > last);
      bloom(who(rows)); if (fresh.length) { keep('clap', Math.max(...fresh.map(n => Date.parse(n.created_at)))); setTimeout(() => O.toast(`💐 ${who(fresh)}人から、あなたの作品に「ナイス！」が届いています`), 3500); }
    } catch { /* 次の回に */ }
  }

  /* ---- 札 ---- */
  const SPOT = { post: [3.3, 7.7], screen: [9.2, 12] }, walk = k => { want = k; X.go(...SPOT[k]); };
  function show() {
    const w = works[view - 1], img = $('#po-img'); $('#po-work').hidden = !w; $('#po-none').hidden = !!w; if (!w) return; const who = makers(w);
    img.removeAttribute('src'); load(w, 800).then(i => { if (works[view - 1] === w && i) img.src = i.src; }); img.alt = `${w.project_name}の作品`;
    $('#po-name').textContent = w.project_name; $('#po-who').textContent = who; $('#po-who').hidden = !who; $('#po-n').textContent = `${view} / ${works.length}`; $('#po-open').href = '/haruka.html?portfolio=' + encodeURIComponent(w.creative_id);
    const on = (w.my_reactions || []).includes('clap'); $('#po-clap').disabled = on; $('#po-clap').textContent = on ? '👏 伝えました！' : '👏 ナイス！'; for (const b of ['#po-prev', '#po-next']) $(b).disabled = works.length < 2;
  }
  const turn = n => { view = (view - 1 + n + works.length) % works.length + 1; $('#po-err').textContent = ''; show(); };
  function open() {
    view = works.length ? at + 1 : 0; glow = 0; $('#po-err').textContent = ''; show(); $('#dl-post').showModal();
    const q = $('#po-quiet'); q.disabled = true; Q.api('/post').then(d => { q.checked = d.quiet; q.disabled = false; }).catch(() => { /* 読めないときは、変えられないまま */ });
  }
  $('#po-prev').onclick = () => turn(-1); $('#po-next').onclick = () => turn(1);
  $('#po-clap').onclick = async () => {
    const w = works[view - 1]; $('#po-clap').disabled = true; $('#po-err').textContent = '';
    try { await get('/api/haruka/portfolio/reactions/bulk', { creative_ids: [w.creative_id], reaction_type: 'clap' }); for (const x of works) if (x.creative_id === w.creative_id) x.my_reactions = [...(x.my_reactions || []), 'clap']; } catch (e) { $('#po-err').textContent = e.message; } show();
  };
  $('#po-quiet').onchange = async e => { const q = e.target, v = q.checked; q.disabled = true; $('#po-err').textContent = ''; try { await Q.api('/post', { quiet: v }); await read(); paint(works[at]); show(); } catch (x) { q.checked = !v; $('#po-err').textContent = x.message; } q.disabled = false; };

  const calm = matchMedia('(prefers-reduced-motion:reduce)').matches;
  X.ticks.push(dt => {
    if (!root) return; if (want && X.arrived()) { const k = want, [x, z] = O.pos(); want = false; if (Math.hypot(x - SPOT[k][0], z - SPOT[k][1]) < 3 && !O.picking() && !document.querySelector('dialog[open]')) k === 'post' ? window.officePlay?.write() : open(); }
    age += dt; if (age > 9) { age = 0; if (works.length > 1 && Math.hypot(O.pos()[0] - AT[0], O.pos()[1] - AT[1]) < 18) { at = (at + 1) % works.length; paint(works[at]); } }
    if (screen) { // 前の絵を消す・枠の光をゆっくり明るくする・うしろに自分がいるときは、すけて見えるようにする
      if (fade > 0) { fade = Math.max(0, fade - dt / .9); back.visible = fade > 0; } const [px, pz] = O.pos(), hid = Math.abs(px - AT[0]) < 5 && pz < AT[1] && pz > AT[1] - 7 && Math.cos(O.view.yaw) > .3 && !O.view.all; ghost += ((hid ? .22 : 1) - ghost) * Math.min(1, dt * 6); if (ghost > .995) ghost = 1;
      for (const [m, w] of cine) { m.opacity = ghost * w; } back.material.opacity = fade * ghost; if (!calm) { neon.color.setScalar(.88 + Math.sin(X.now / 700) * .12); halo.material.opacity *= .85 + Math.sin(X.now / 900) * .15; }
    }
    glow = Math.max(0, glow - dt); lamp.material.emissiveIntensity = glow ? (calm ? 2 : 1.4 + Math.sin(glow * 5)) : .2; lamp.scale.setScalar(glow ? .2 : .13);
    if (Q.has('screen') && (check += dt) > 180) { check = 0; if (!document.hidden) { read(); claps(); } }
  });
  const box = new THREE.Box3(new THREE.Vector3(POST[0] - .55, 0, POST[1] - .5), new THREE.Vector3(POST[0] + .55, 2, POST[1] + .5)), hit = new THREE.Vector3();
  X.taps.push(ray => { if (root) for (const [k, on] of [['post', Q.has('letter') && ray.ray.intersectBox(box, hit)], ['screen', Q.has('screen') && screen && ray.intersectObject(screen).length]]) if (on) { walk(k); return true; } want = false; return false; });
  const wait = setInterval(() => { if (!Q.me() || O.picking()) return; clearInterval(wait); if (Q.has('screen')) { read(); claps(); } else if (Q.has('letter')) build(); }, 500);
  window.officePost = { read, open, claps, works: () => works, at: () => at, glow: () => glow, flowers: () => !!flowers };
})();
