/* 画面・操作・キャラの行動 */
(() => {
  const $ = s => document.querySelector(s), canvas = $('#view');
  let renderer;
  try { renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' }); }
  catch (e) { $('#load').textContent = 'この端末では3Dを表示できませんでした。ブラウザを新しくするか、別の端末で開いてください。'; return; }
  const small = Math.min(innerWidth, innerHeight) < 560, store = { get: k => { try { return localStorage.getItem('hvo-' + k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem('hvo-' + k, v); } catch { /* 保存できなくても動く */ } } };
  renderer.setPixelRatio(Math.min(devicePixelRatio, small ? 1.5 : 2)); renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap; renderer.toneMapping = THREE.ACESFilmicToneMapping;

  const scene = new THREE.Scene(); scene.background = new THREE.Color(); scene.fog = new THREE.Fog(0xffffff, 70, 150);
  const cam = new THREE.PerspectiveCamera(36, 1, .5, 220);
  const hemi = new THREE.HemisphereLight(0xffffff, 0xd9b98c, 1); scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xffffff, 2); sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048); Object.assign(sun.shadow.camera, { left: -24, right: 24, top: 24, bottom: -24, near: 1, far: 90 }); sun.shadow.bias = -.0006; sun.shadow.normalBias = .05; scene.add(sun, sun.target);
  const lamps = [[0, -10], [-17, -9], [17, -9], [-17, 5], [17, 5], [0, 3]].map(([x, z]) => { const l = new THREE.PointLight(0xffd9a0, 0, 17, 1.4); l.position.set(x, 4.4, z); scene.add(l); return l; });

  /* フェルトの毛羽立ち */
  const n = document.createElement('canvas'); n.width = n.height = 128; const g = n.getContext('2d'); g.fillStyle = '#808080'; g.fillRect(0, 0, 128, 128);
  for (let i = 0; i < 1500; i++) { const v = 90 + Math.random() * 90 | 0, x = Math.random() * 128, y = Math.random() * 128, a = Math.random() * 6.3; g.strokeStyle = `rgba(${v},${v},${v},.6)`; g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.cos(a) * 7, y + Math.sin(a) * 7); g.stroke(); }
  const fuzz = new THREE.CanvasTexture(n); fuzz.wrapS = fuzz.wrapT = THREE.RepeatWrapping; fuzz.repeat.set(4, 3);
  const felt = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .96, bumpMap: fuzz, bumpScale: 1.1 });
  const plain = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .92 });

  const office = buildOffice(scene, plain);

  /* 自分で作ったキャラの顔写真は、開くたびに3Dから撮る */
  const shots = new Map(), pic = d => shots.get(d.id) ?? `img/${d.id}.png`, esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
  if (CHARS.some(d => d.made)) {
    const r = new THREE.WebGLRenderer({ alpha: true, antialias: true, preserveDrawingBuffer: true }), s = new THREE.Scene(), c = new THREE.PerspectiveCamera(24, 1, .1, 30); r.setSize(300, 300); r.toneMapping = THREE.ACESFilmicToneMapping;
    const l = new THREE.DirectionalLight(0xfff0d8, 2.4); l.position.set(-3, 5, 6); s.add(l, new THREE.HemisphereLight(0xffffff, 0xd9b98c, 1.6)); c.position.set(1.2, 1.5, 6.3); c.lookAt(0, 1.08, 0);
    for (const d of CHARS) if (d.made) { const k = buildChar(d, felt); k.root.scale.setScalar(.95); for (let i = 0; i < 30; i++) animate(k, 'wave', .25, .05); s.add(k.root); r.render(s, c); shots.set(d.id, r.domElement.toDataURL()); s.remove(k.root); k.root.traverse(o => o.geometry?.dispose()); }
    r.dispose(); r.forceContextLoss();
  }

  /* ---- キャラ ---- */
  const tags = $('#tags');
  const folk = CHARS.map((d, i) => {
    const r = buildChar(d, felt), el = document.createElement('div'); el.className = 'tag'; el.innerHTML = '<p></p><b></b>'; el.lastChild.textContent = d.name; tags.append(el);
    r.root.position.set(d.home[0], 0, d.home[1]); scene.add(r.root);
    return { ...r, i, el, bub: el.firstChild, bubT: 0, path: [], face: 0, mode: 'home', wait: 4 + Math.random() * 16, emote: null, emoteT: 0, t: Math.random() * 20, speed: 2.1 + (120 - d.cm) / 90 };
  });
  let me = folk.find(f => f.d.id === store.get('me')) ?? folk[25];
  const seat = f => ['edit', 'design', 'lab', 'desk', 'meet', 'cafe'].includes(f.d.zone);
  const P = f => f.root.position, dist = (a, b) => Math.hypot(P(a).x - P(b).x, P(a).z - P(b).z);
  const say = (f, s, sec = 2.6) => { f.bub.className = ''; f.bub.textContent = s; f.bubT = sec; };
  // 近くで話した言葉：ピンと弾んで出る吹き出し。長い言葉ほど、長く出しておく
  const speak = (f, s, hush) => { say(f, s.length > 80 ? s.slice(0, 80) + '…' : s, hush ? 4 : Math.min(12, 5 + s.length / 9)); f.bub.hidden = true; void f.bub.offsetWidth; f.bub.className = hush ? 'pop hush' : 'pop'; f.bub.hidden = false; };
  /* ロック中の部屋（自分が中の人でないとき）は、自分だけ通れない。ほかの子の歩き方は変えない */
  let shut = [], barred = null; const ropes = new THREE.Group(); scene.add(ropes);
  const within = (b, x, z, m = 0) => x > b[0] - m && x < b[2] + m && z > b[1] - m && z < b[3] + m, closed = (x, z) => shut.find(r => !r.open && within(r.box, x, z, .3) && !within(r.box, P(me).x, P(me).z, .3));
  function setShut(rows) {
    if (JSON.stringify(rows) === JSON.stringify(shut)) return; const sig = l => l.map(r => r.id + r.open).join(), drew = sig(shut); shut = rows; const no = rows.filter(r => !r.open && !within(r.box, P(me).x, P(me).z, .3)); barred = null;
    if (no.length) { const old = [Nav.solids, Nav.g]; Nav.solids = [...old[0], ...no.map(r => r.box)]; Nav.bake(); barred = [Nav.solids, Nav.g]; [Nav.solids, Nav.g] = old; if (me.path.length && no.some(r => within(r.box, ...me.path[me.path.length - 1]))) me.path = []; }
    if (drew === sig(rows)) return; ropes.traverse(o => { o.geometry?.dispose(); o.material?.map?.dispose(); }); ropes.clear();
    for (const r of rows) { // ロープと札で、ロック中だと外から分かるようにする
      const [a, b, c, d] = r.box, g = new Bag(), w = c - a, h = d - b; for (const y of [.55, .95]) g.add(G.box, C.yellow, [(a + c) / 2, y, b], [0, 0, 0], [w, .07, .07]).add(G.box, C.yellow, [(a + c) / 2, y, d], [0, 0, 0], [w, .07, .07]).add(G.box, C.yellow, [a, y, (b + d) / 2], [0, 0, 0], [.07, .07, h]).add(G.box, C.yellow, [c, y, (b + d) / 2], [0, 0, 0], [.07, .07, h]);
      for (const [x, z] of [[a, b], [c, b], [a, d], [c, d], [(a + c) / 2, d], [(a + c) / 2, b]]) g.add(G.cyl, C.teal, [x, .55, z], [0, 0, 0], [.09, 1.1, .09]).add(G.ball, C.yellow, [x, 1.14, z], [0, 0, 0], .13); ropes.add(g.mesh(plain)); if (r.open) continue; // 中の人の手前は、札でふさがない
      const k = document.createElement('canvas'); k.width = 384; k.height = 96; const q = k.getContext('2d'); q.fillStyle = '#22315a'; q.beginPath(); q.roundRect(4, 4, 376, 88, 44); q.fill(); q.fillStyle = '#fffaf0'; q.font = '800 38px "M PLUS Rounded 1c","Hiragino Maru Gothic ProN",sans-serif'; q.textAlign = 'center'; q.textBaseline = 'middle'; q.fillText('🔐 ノックして入る', 192, 52);
      const m = new THREE.CanvasTexture(k); m.colorSpace = THREE.SRGBColorSpace; const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: m, transparent: true, depthWrite: false, toneMapped: false })); s.scale.set(2.6, .65, 1); s.position.set((a + c) / 2, 1.95, d); ropes.add(s);
    }
  }
  const door = (r, id) => window.officeTalk ? officeTalk.door(r.id, id) : toast(`${r.name}はロック中です`);
  const go = (f, x, z) => {
    if (f !== me || !barred) { f.path = Nav.path(P(f).x, P(f).z, x, z); return f.path.length > 0; }
    const old = [Nav.solids, Nav.g]; [Nav.solids, Nav.g] = barred; try { const r = closed(x, z); if (r) door(r); f.path = Nav.path(P(f).x, P(f).z, x, z); } finally { [Nav.solids, Nav.g] = old; } return f.path.length > 0;
  };
  const turn = (f, x, z) => { f.face = Math.atan2(x - P(f).x, z - P(f).z); };
  const emote = (f, k, sec = 2.4) => { f.emote = k; f.emoteT = sec; };

  /* ---- いま入っているメンバー（HFS の中だけ）：本人のキャラで歩く。同じキャラの置き人形はその間だけ隠す ---- */
  const guests = [], everyone = () => folk.filter(f => !f.away).concat(guests);
  /* なかよし度のごほうび：レベル2＝ふたりで飛びはねてあいさつ／3＝おそろいの星かざり／5＝記念写真を飾る（どれも自分の画面だけ） */
  const pinMat = new THREE.MeshStandardMaterial({ color: 0xff7f96, roughness: .7 });
  function charm(f, on) { if (!!f.pin === on) return; if (on) { f.pin = new THREE.Mesh(STAR, pinMat); f.pin.position.set(-.34, .4, .4); f.pin.rotation.set(-.4, -.5, .2); f.pin.scale.setScalar(.13); f.head.add(f.pin); } else { f.head.remove(f.pin); f.pin = null; } }
  const look = (id, code) => { const s = code && fromCode(code); return s ? selToChar(s, 'g') : CHARS.find(c => c.id === id && !c.made) ?? CHARS[25]; };
  function photo(a, b) {
    const r = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true }), s = new THREE.Scene(), c = new THREE.PerspectiveCamera(24, 4 / 3, .1, 30); r.setSize(480, 360); r.toneMapping = THREE.ACESFilmicToneMapping; s.background = new THREE.Color(0xffe3a8);
    const l = new THREE.DirectionalLight(0xfff0d8, 2.4); l.position.set(-3, 5, 6); s.add(l, new THREE.HemisphereLight(0xffffff, 0xd9b98c, 1.6)); c.position.set(0, 1.3, 6.4); c.lookAt(0, 1, 0);
    [a, b].forEach((d, i) => { const k = buildChar(d, felt); k.root.scale.setScalar(.85); k.root.position.x = i ? .72 : -.72; k.root.rotation.y = i ? -.25 : .25; charm(k, true); for (let n = 0; n < 30; n++) animate(k, i ? 'cheer' : 'wave', .25, .05); s.add(k.root); });
    r.render(s, c); const u = r.domElement.toDataURL('image/jpeg', .88); r.dispose(); r.forceContextLoss(); return u;
  }
  const deco = new THREE.Group(); scene.add(deco); let decoKey = '';
  function photos(rows) { // rows: [{id, char, code}] カフェに写真立てを並べる（4枚まで）
    const key = me.d.id + JSON.stringify(rows); if (key === decoKey) return; decoKey = key; deco.clear();
    for (const [i, p] of rows.slice(0, 4).entries()) { // カフェのソファの両わき。入ってすぐ目に入る場所
      const g = new THREE.Group(), img = new THREE.TextureLoader().load(photo(me.d, look(p.char, p.code))); img.colorSpace = THREE.SRGBColorSpace;
      const frame = new THREE.Mesh(new THREE.BoxGeometry(1.24, .96, .07), new THREE.MeshStandardMaterial({ color: C.yellow })), pic = new THREE.Mesh(new THREE.PlaneGeometry(1.12, .84), new THREE.MeshBasicMaterial({ map: img })), leg = new THREE.Mesh(new THREE.BoxGeometry(.08, .6, .08), new THREE.MeshStandardMaterial({ color: C.brown }));
      frame.position.y = pic.position.y = 1.02; pic.position.z = .04; leg.position.y = .3; g.add(frame, pic, leg); g.position.set([-2.75, 2.75, -4.35, 4.35][i], 0, -4.2); g.scale.setScalar(1.15); g.rotation.x = -.1; deco.add(g);
    }
  }
  const boxes = Array.from({ length: 3 }, (_, i) => { const b = new Bag(), c = [0xf7938f, C.yellow, 0x55b98a][i]; b.add(G.box, c, [0, .2, 0], [0, 0, 0], [.4, .4, .4]).add(G.box, C.cream, [0, .2, 0], [0, 0, 0], [.42, .42, .09]).add(G.box, C.cream, [0, .2, 0], [0, 0, 0], [.09, .42, .42]); for (const s of [-1, 1]) b.add(G.ball, C.cream, [s * .09, .46, 0], [0, 0, s * .5], [.1, .06, .06]); const m = b.mesh(plain); m.visible = false; scene.add(m); return m; });
  const gifts = n => boxes.forEach((m, i) => { m.visible = i < n; m.position.set(me.d.home[0] + .95, i === 2 ? .4 : 0, me.d.home[1] + .75 + (i === 1 ? .5 : i === 2 ? .2 : 0)); });

  function setGuests(rows) {
    for (const f of [...guests]) if (!rows.some(r => r.id === f.guest && r.char + r.code === f.look)) { scene.remove(f.root); f.root.traverse(o => o.geometry?.dispose()); f.el.remove(); guests.splice(guests.indexOf(f), 1); if (goal === f) goal = null; }
    for (const r of rows) {
      let f = guests.find(x => x.guest === r.id);
      if (!f) {
        const d = look(r.char, r.code), el = document.createElement('div');
        el.className = 'tag guest'; el.innerHTML = '<p></p><b></b>'; el.lastChild.textContent = r.name; tags.append(el);
        f = { ...buildChar(d, felt), guest: r.id, look: r.char + r.code, i: -1, el, bub: el.firstChild, bubT: 0, path: [], face: r.face, mode: 'guest', wait: 0, emote: null, emoteT: 0, t: Math.random() * 20, speed: 5 };
        f.d = { ...d, name: r.name }; f.root.position.set(r.x, 0, r.z); scene.add(f.root); guests.push(f); emote(f, 'wave', 2);
      }
      const e = f.path.length ? f.path[f.path.length - 1] : [P(f).x, P(f).z];
      if (Math.hypot(e[0] - r.x, e[1] - r.z) > .3 && !go(f, r.x, r.z)) f.root.position.set(r.x, 0, r.z);
      if (!f.path.length) f.face = r.face; if (r.emote && r.emote !== f.sent) emote(f, r.emote); f.sent = r.emote; f.lv = r.lv ?? 1; charm(f, f.lv >= 3);
    }
    folk.forEach(f => { f.away = f !== me && guests.some(g => g.look === f.d.id); charm(f, f === me && guests.some(g => g.lv >= 3)); });
  }

  let meeting = false, talk = null, goal = null, user = null;
  /* 庭の「みんなの木」（js/tree.js）に貸す口。場面のあいだ、出演する子は木の側が動かし、終わったら元の場所へもどす */
  let acting = null; const stageOf = { scene, mat: plain, onFrame: null, onTap: null, lens: null, ticks: [], taps: [], now: 0,
    project: v => { v.project(cam); return { x: (v.x + 1) / 2 * innerWidth, y: (1 - v.y) / 2 * innerHeight, behind: v.z > 1 }; },
    begin(ids, n) { closeTalk(); hideList(); hideCast(); hideCall(); keys.clear(); goal = null; mark.visible = false; acting = [me, ...ids.map(id => folk.find(f => f.d.id === id)).filter(f => f && f !== me && !f.away)].slice(0, n); for (const f of acting) { f.cast = { x: P(f).x, z: P(f).z, ry: f.root.rotation.y, face: f.face }; f.path = []; f.emote = null; } return acting; },
    end() { for (const f of acting ?? []) { const c = f.cast; f.cast = null; f.root.position.set(c.x, 0, c.z); f.root.rotation.y = c.ry; f.face = c.face; f.bubT = 0; if (f !== me) { f.mode = meeting ? 'meet' : 'back'; f.wait = 1 + Math.random() * 4; } } acting = null; },
    // いまの場面を、画面の形に関係なく横長の写真にする（同じ処理の中で画面用に描き直すので、ちらつかない）
    snap(w, h) { const pr = renderer.getPixelRatio(), c = document.createElement('canvas'); c.width = w; c.height = h; try { renderer.setPixelRatio(1); renderer.setSize(w, h, false); cam.aspect = w / h; cam.updateProjectionMatrix(); stageOf.lens(cam); renderer.render(scene, cam); c.getContext('2d').drawImage(renderer.domElement, 0, 0, w, h); } finally { renderer.setPixelRatio(pr); fit(); stageOf.lens(cam); renderer.render(scene, cam); } return c; },
    say: (f, s, sec) => say(f, s, sec), go: (x, z) => { closeTalk(); goal = null; view.all = false; showAll(); return go(me, x, z); }, arrived: () => !me.path.length,
    gap: (x, y, z) => { V.set(P(me).x, .9, P(me).z); const d = cam.position.clone().sub(V), q = new THREE.Vector3(x, y, z), k = Math.max(0, Math.min(1, q.clone().sub(V).dot(d) / d.lengthSq())); return q.distanceTo(d.multiplyScalar(k).add(V)); } };
  function gather() {
    meeting = !meeting; $('#call').setAttribute('aria-pressed', meeting); $('#call span').textContent = meeting ? '解散する' : 'みんな集合';
    if (!meeting) { say(me, 'ありがとう、解散！'); folk.forEach(f => { if (f !== me) { f.mode = 'home'; go(f, ...f.d.home); emote(f, 'wave', 1.2); } }); return; }
    closeTalk(); me.path = []; goal = null; say(me, me.d.phrase, 4); emote(me, 'cheer', 3);
    const spots = [], used = [];
    for (let r = 2; r < 13 && spots.length < folk.length; r += 1.25) { const m = Math.floor(r * 4.4); for (let a = 0; a < m; a++) { const q = a / m * 6.283 + r, x = P(me).x + Math.sin(q) * r, z = P(me).z + Math.cos(q) * r; if (Nav.hit(x, z, .45) || used.some(u => Math.hypot(u[0] - x, u[1] - z) < 1.15)) continue; const p = Nav.path(P(me).x, P(me).z, x, z); if (!p.length || p.length > 3) continue; used.push([x, z]); spots.push([x, z]); } }
    folk.filter(f => f !== me).sort((a, b) => dist(a, me) - dist(b, me)).forEach((f, i) => { if (!spots[i]) return; f.mode = 'meet'; go(f, ...spots[i]); f.speed2 = 5.2; setTimeout(() => meeting && say(f, f.d.phrase), 300 + i * 260); });
    toast('みんなが集まってきます'); view.dist = Math.max(view.dist, 21);
  }

  function think(f, dt) { // 自分で動く子の一日
    if (f === me || f.away || talk === f || f.mode === 'meet') return;
    if (f.path.length) return; f.wait -= dt; if (f.wait > 0) return;
    if (f.mode === 'home') { // ひとやすみ：近くを散歩するか、カフェへ
      const cafe = Math.random() < .35, [cx, cz] = cafe ? [0, 3] : f.d.home, R = cafe ? 5 : 4;
      for (let k = 0; k < 12; k++) { const x = cx + (Math.random() - .5) * 2 * R, z = cz + (Math.random() - .5) * 2 * R; if (!Nav.hit(x, z, .5) && go(f, x, z)) break; }
      f.mode = 'break'; f.wait = 4 + Math.random() * 6;
    } else { const m = folk.find(o => o !== f && o !== me && !o.away && dist(o, f) < 2.6 && !o.path.length); if (m && Math.random() < .6 && f.mode === 'break') { turn(f, P(m).x, P(m).z); say(f, f.d.phrase); emote(f, Math.random() < .5 ? 'wave' : 'think'); f.mode = 'back'; f.wait = 3; } else { f.mode = 'home'; go(f, ...f.d.home); f.wait = 14 + Math.random() * 24; } }
  }

  /* ---- カメラ ---- */
  const view = { yaw: 0, pitch: .72, dist: small ? 17 : 14.5, all: false, at: new THREE.Vector3(P(me).x, 0, P(me).z), d: 40 };
  const fit = () => { const w = innerWidth, h = innerHeight; renderer.setSize(w, h, false); cam.aspect = w / h; cam.updateProjectionMatrix(); }; addEventListener('resize', fit); fit();
  /* 近くで話しているとき：ふたりが横に並び、会話の画面に隠れないよう、少し上に映す */
  let buddy = null, lift = 0;
  function beside(f) {
    const right = [Math.cos(view.yaw), -Math.sin(view.yaw)], side = (P(me).x - P(f).x) * right[0] + (P(me).z - P(f).z) * right[1]; if (Math.abs(side) > 1.7 && dist(f, me) < 3.4) return;
    const room = shut.find(r => within(r.box, P(f).x, P(f).z)), s = side < 0 ? -1 : 1;
    for (const [k, r, d] of [[s, 2.3, 0], [-s, 2.3, 0], [s, 2.2, .9], [-s, 2.2, .9], [s, 2, -.9], [-s, 2, -.9], [s, 3, 0], [-s, 3, 0]]) {
      const x = P(f).x + right[0] * k * r + Math.sin(view.yaw) * d, z = P(f).z + right[1] * k * r + Math.cos(view.yaw) * d; if (Nav.hit(x, z, .4) || closed(x, z) || (room && !within(room.box, x, z, -.2)) || !Nav.clear([P(f).x, P(f).z], [x, z])) continue; go(me, x, z); return;
    }
  }
  function camera(dt) {
    const by = buddy && guests.includes(buddy) && !acting && !view.all && dist(buddy, me) < 9.5 ? buddy : null;
    if (by && !me.path.length && !keys.size && !me.emote) turn(me, P(by).x + Math.sin(view.yaw) * 1.6, P(by).z + Math.cos(view.yaw) * 1.6);
    lift += ((by ? (small ? .14 : .11) : 0) - lift) * (1 - Math.exp(-dt * 6)); if (acting) lift = 0; if (lift > .002) cam.setViewOffset(innerWidth, innerHeight, 0, lift * innerHeight, innerWidth, innerHeight); else if (cam.view?.enabled) cam.clearViewOffset();
    const k = 1 - Math.exp(-dt * 6), wide = Math.max(1, 1.45 / cam.aspect);
    view.at.lerp(view.all ? V.set(0, 0, 2.5) : by ? V.set((P(me).x + P(by).x) / 2, .7, (P(me).z + P(by).z) / 2) : V.set(P(me).x, .7, P(me).z), k); view.d += ((view.all ? 62 * wide : view.dist) - view.d) * k;
    const p = view.all ? Math.max(view.pitch, .8) : view.pitch;
    cam.position.set(view.at.x + Math.sin(view.yaw) * Math.cos(p) * view.d, view.at.y + Math.sin(p) * view.d, view.at.z + Math.cos(view.yaw) * Math.cos(p) * view.d); cam.lookAt(view.at);
    if (acting) { stageOf.lens(cam); view.at.set(-14, .7, 21.4); }
    for (const w of office.walls) w.m.visible = cam.position.x * w.nx + cam.position.z * w.nz < w.d - .5;
    for (const z of ZONES) z.sprite.material.opacity = view.all ? 1 : Math.min(1, Math.max(0, (Math.hypot(z.at[0] - P(me).x, z.at[1] - P(me).z) - 2) / 3), Math.max(0, (z.sprite.position.distanceTo(cam.position) - view.d) / 3));
    for (const z of ZONES) { const q = view.all ? 1.9 * Math.min(wide, 1.7) : 1; z.sprite.scale.set(4.1 * q, .96 * q, 1); }
  }
  const V = new THREE.Vector3();

  /* ---- 昼・夕・夜（日本時間） ---- */
  const SKY = { day: ['昼', 0xbfe6ee, 0xffffff, 1.5, 0xfff2dc, 2.5, 0], eve: ['夕方', 0xf7bd92, 0xffdcc4, 1.15, 0xffa860, 2.3, 14], night: ['夜', 0x1b2750, 0x8fa2e0, .75, 0x9db2ff, .75, 42] };
  const jst = () => new Date().toLocaleTimeString('ja-JP', { timeZone: 'Asia/Tokyo', hour: '2-digit', minute: '2-digit', hour12: false });
  let sky = null; const auto = () => { const h = +jst().slice(0, 2); return h >= 6 && h < 16 ? 'day' : h >= 16 && h < 18 ? 'eve' : 'night'; };
  function paint() { const s = SKY[sky ?? auto()]; scene.background.set(s[1]); scene.fog.color.set(s[1]); hemi.color.set(s[2]); hemi.intensity = s[3]; sun.color.set(s[4]); sun.intensity = s[5]; lamps.forEach(l => l.intensity = s[6]); $('#sky').textContent = s[0]; $('#clock').textContent = jst(); }
  paint(); setInterval(paint, 5000);
  $('#sky').onclick = () => { const o = ['day', 'eve', 'night']; sky = o[(o.indexOf(sky ?? auto()) + 1) % 3]; paint(); };

  /* ---- 会話 ---- */
  const box = $('#talk'); let typing;
  function openTalk(f) {
    hideCall();
    if (f.guest) { const close = f.lv >= 2; goal = null; me.path = []; turn(me, P(f).x, P(f).z); emote(me, close ? 'cheer' : 'wave', 1.8); if (close) { emote(f, 'cheer', 1.8); say(f, 'やっほー！'); } if (window.officeTalk) officeTalk.open(f.guest); else if (window.officeChat) officeChat.open(f.guest); else toast('チャットを準備しています'); return; }
    talk = f; goal = null; me.path = []; f.path = []; f.emote = null; turn(f, P(me).x, P(me).z); turn(me, P(f).x, P(f).z); emote(f, 'wave', 1.8);
    const d = f.d; $('#face').src = pic(d); $('#face').alt = `${d.animal}の${d.name}`; $('#who').textContent = d.name; $('#role').textContent = `${d.animal}・${d.role}${who(d.id) ? `　担当メンバー ${san(who(d.id))}` : ''}`;
    $('#facts').textContent = `性格 ${d.trait}　得意 ${d.skill}　持ちもの ${d.item}　身長 ${d.cm}cm`;
    const s = `${d.phrase}${/[！？。]$/.test(d.phrase) ? '' : '。'}${d.say}`; let i = 0; clearInterval(typing); $('#words').textContent = ''; typing = setInterval(() => { $('#words').textContent = s.slice(0, ++i); if (i >= s.length) clearInterval(typing); }, 32);
    box.hidden = false; document.body.classList.add('talking');
  }
  function closeTalk() { if (!talk) return; clearInterval(typing); talk.wait = 3; if (talk.mode !== 'meet') { talk.mode = 'back'; } talk = null; box.hidden = true; document.body.classList.remove('talking'); }
  $('#bye').onclick = closeTalk; $('#become').onclick = () => { const f = talk; closeTalk(); become(f); };
  function become(f) { if (f === me) return; const old = me; me = f; f.path = []; goal = null; old.mode = meeting ? 'meet' : 'back'; old.wait = 4; if (f.mode === 'meet') f.mode = 'back'; store.set('me', f.d.id); emote(f, 'cheer', 1.6); mine(); drawCast(); toast(`${f.d.name}になりました`); }
  function visit(f) { if (f === me) return; closeTalk(); if (f.guest && closed(P(f).x, P(f).z)) { door(closed(P(f).x, P(f).z), f.guest); return; } view.all = false; showAll(); goal = f; go(me, P(f).x, P(f).z); hideList(); }
  const nearest = () => everyone().filter(f => f !== me && dist(f, me) < 2.3).sort((a, b) => dist(a, me) - dist(b, me))[0];

  /* ---- 一覧 ---- */
  const list = $('#list'), rows = $('#rows');
  rows.innerHTML = CHARS.map(c => `<li data-k="${esc(c.name + c.animal + c.role + c.skill)}"><button data-id="${c.id}"><img src="${pic(c)}" alt="" loading="lazy"><b>${esc(c.name)}</b><span>${esc(c.role)}</span></button></li>`).join('');
  rows.onclick = e => { const b = e.target.closest('button'); if (b) visit(folk.find(f => f.d.id === b.dataset.id)); };
  $('#find').oninput = e => { const q = e.target.value.trim(); let c = 0; for (const li of rows.children) { li.hidden = !li.dataset.k.includes(q); c += !li.hidden; } $('#none').hidden = c > 0; };
  const hideList = () => { list.hidden = true; $('#who-btn').setAttribute('aria-expanded', false); };
  $('#who-btn').onclick = () => { list.hidden = !list.hidden; $('#who-btn').setAttribute('aria-expanded', !list.hidden); if (!list.hidden) { closeTalk(); hideCast(); } }; $('#list-x').onclick = hideList;
  $('#rooms').innerHTML = ZONES.map((z, i) => `<button data-i="${i}">${z.name}</button>`).join('');
  $('#rooms').onclick = e => { const b = e.target.closest('button'); if (!b) return; closeTalk(); goal = null; view.all = false; showAll(); go(me, ...ZONES[b.dataset.i].view); hideList(); };
  const mine = () => { $('#me-img').src = pic(me.d); $('#me-name').textContent = me.d.name; for (const b of rows.querySelectorAll('button')) b.disabled = b.dataset.id === me.d.id; folk.forEach(f => f.el.classList.toggle('me', f === me)); }; mine();

  /* ---- キャラ決め：だれがどのキャラか ---- */
  let cast; try { cast = JSON.parse(store.get('cast')); } catch { /* 壊れていたら案に戻す */ }
  if (!Array.isArray(cast)) cast = MEMBERS.map(m => ({ ...m, ok: true }));
  function who(id) { return cast.find(m => m.pick === id)?.name ?? ''; }
  function san(n) { return /ちゃん$|さん$|本人$/.test(n) ? n : n + 'さん'; }
  const castBox = $('#cast'), castRows = $('#cast-rows');
  function drawCast() {
    castRows.replaceChildren(...cast.map((m, i) => {
      const li = document.createElement('li'), c = CHARS.find(x => x.id === m.pick);
      li.innerHTML = `<img alt="" ${c ? `src="${pic(c)}"` : 'hidden'}><i ${c ? 'hidden' : ''}>？</i><div><b></b><small></small><select id="cast-${i}"><option value="">まだ決めていない</option>${CHARS.map(x => `<option value="${x.id}"></option>`).join('')}</select></div><label><input type="checkbox" id="cast-ok-${i}">決定</label>`;
      li.querySelector('b').textContent = san(m.name); li.querySelector('small').textContent = m.why;
      const s = li.querySelector('select'); s.setAttribute('aria-label', san(m.name) + 'のキャラ');
      [...s.options].slice(1).forEach((o, k) => { const x = CHARS[k], w = who(x.id); o.textContent = `${x.animal}「${x.name}」${x.role}${w && w !== m.name ? `（いま${san(w)}）` : ''}`; });
      s.value = m.pick; s.onchange = () => { const o = s.value && cast.find(q => q !== m && q.pick === s.value); if (o) { o.pick = m.pick; o.ok = false; toast(`${san(o.name)}と入れかえました`); } m.pick = s.value; m.ok = false; saveCast(); };
      const k = li.querySelector('input'); k.checked = m.ok; k.disabled = !m.pick; k.onchange = () => { m.ok = k.checked; saveCast(); };
      return li;
    }));
    $('#cast-n').textContent = `${cast.length}人中 ${cast.filter(m => m.ok).length}人が決定`;
    folk.forEach(f => { const w = f === me && user ? user.call : who(f.d.id) === 'ひーくん本人' ? '' : who(f.d.id); f.el.lastChild.textContent = w ? `${f.d.name}｜${w}` : f.d.name; });
  }
  function saveCast() { store.set('cast', JSON.stringify(cast)); drawCast(); }
  drawCast();
  const hideCast = () => { castBox.hidden = true; $('#cast-btn').setAttribute('aria-expanded', false); };
  $('#cast-btn').onclick = () => { const o = castBox.hidden; closeTalk(); hideList(); castBox.hidden = !o; $('#cast-btn').setAttribute('aria-expanded', o); }; $('#cast-x').onclick = hideCast;
  $('#cast-add').onsubmit = e => { e.preventDefault(); const v = $('#cast-name').value.trim(); if (!v) return; if (cast.some(m => m.name === v)) return toast(`${v}さんは、もう一覧にいます`); cast.push({ name: v, pick: '', why: '追加したメンバー', ok: false }); $('#cast-name').value = ''; saveCast(); castRows.lastChild.scrollIntoView({ block: 'nearest' }); };
  $('#cast-copy').onclick = async () => { const s = cast.map(m => { const c = CHARS.find(x => x.id === m.pick); return `${san(m.name)}：${c ? `${c.animal}「${c.name}」（${c.role}）${m.ok ? '' : ' ※案'}` : '未定'}`; }).join('\n'); try { await navigator.clipboard.writeText(s); toast('割り当てをコピーしました'); } catch { toast('コピーできませんでした。もう一度押してください'); } };

  const showAll = () => { $('#all').setAttribute('aria-pressed', view.all); $('#all span').textContent = view.all ? '近くで見る' : '全体を見る'; };
  $('#all').onclick = () => { view.all = !view.all; showAll(); }; $('#call').onclick = gather;
  let toastT; function toast(s) { const t = $('#toast'); t.textContent = s; t.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), 2600); }
  const act = k => { me.path = []; emote(me, k); if (k === 'cheer') say(me, me.d.phrase); folk.forEach(f => { if (f !== me && !f.path.length && dist(f, me) < 5) setTimeout(() => { turn(f, P(me).x, P(me).z); emote(f, k === 'think' ? 'think' : k); f.wait = Math.max(f.wait, 3); }, 350 + Math.random() * 500); }); };
  $('#acts').onclick = e => { const b = e.target.closest('button'); if (b) act(b.dataset.a); };

  /* ---- 操作 ---- */
  const keys = new Set(), MOVE = { KeyW: [0, -1], ArrowUp: [0, -1], KeyS: [0, 1], ArrowDown: [0, 1], KeyA: [-1, 0], ArrowLeft: [-1, 0], KeyD: [1, 0], ArrowRight: [1, 0] };
  addEventListener('keydown', e => {
    if (picking) { if (e.key === 'Escape') making ? closeMake() : closePick(); else if (making) return; else if (!/INPUT|TEXTAREA/.test(e.target.tagName) && $('#pick-done').hidden) { if (e.code === 'ArrowLeft') choose(cur - 1); if (e.code === 'ArrowRight') choose(cur + 1); } return; }
    if (e.key === 'Escape') { closeTalk(); hideList(); hideCast(); hideCall(); return; } if (/INPUT|TEXTAREA|SELECT/.test(e.target.tagName) || e.metaKey || e.ctrlKey) return;
    if (MOVE[e.code]) { keys.add(e.code); e.preventDefault(); }
    if (e.code === 'KeyE' || (e.code === 'Space' && e.target.tagName !== 'BUTTON')) { e.preventDefault(); if (talk) closeTalk(); else { const f = nearest(); f ? openTalk(f) : toast('近くに仲間がいません。近づいてから話しかけてください'); } }
    const a = { Digit1: 'wave', Digit2: 'bow', Digit3: 'cheer', Digit4: 'think' }[e.code]; if (a) act(a);
    if (e.code === 'KeyQ') view.yaw -= Math.PI / 8; if (e.code === 'KeyR') view.yaw += Math.PI / 8;
  });
  addEventListener('keyup', e => keys.delete(e.code)); addEventListener('blur', () => keys.clear());
  const ptr = new Map(); let moved = 0, pinch = 0;
  canvas.addEventListener('pointerdown', e => { canvas.setPointerCapture(e.pointerId); ptr.set(e.pointerId, [e.clientX, e.clientY]); if (ptr.size === 1) moved = 0; else moved = 99; pinch = 0; });
  canvas.addEventListener('pointermove', e => {
    const p = ptr.get(e.pointerId); if (!p) return; const dx = e.clientX - p[0], dy = e.clientY - p[1]; ptr.set(e.pointerId, [e.clientX, e.clientY]); moved += Math.abs(dx) + Math.abs(dy);
    if (ptr.size === 2) { const [a, b] = [...ptr.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]); if (pinch) zoom(pinch / d); pinch = d; }
    else if (picking) { spin += dx * .011; spinV = dx * .011; }
    else if (moved > 8) { view.yaw -= dx * .006; view.pitch = Math.max(.22, Math.min(1.35, view.pitch + dy * .004)); }
  });
  const zoom = k => { if (view.all && k < 1) { view.all = false; view.dist = 30; showAll(); } view.dist = Math.max(6, Math.min(34, view.dist * k)); };
  canvas.addEventListener('wheel', e => { e.preventDefault(); if (picking) return; zoom(Math.exp(e.deltaY * .0012)); }, { passive: false });
  const up = e => { const tap = ptr.size === 1 && moved < 8 && e.type === 'pointerup'; ptr.delete(e.pointerId); if (tap && !making) (picking ? tapPick : press)(e.clientX, e.clientY); }; canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up);
  const ray = new THREE.Raycaster(), ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const mark = new THREE.Mesh(new THREE.RingGeometry(.28, .42, 28), new THREE.MeshBasicMaterial({ color: C.yellow, transparent: true })); mark.rotation.x = -Math.PI / 2; mark.position.y = .07; mark.visible = false; scene.add(mark);
  function press(x, y) {
    if (acting) return;
    let hit = null, best = 1; const unit = innerHeight / (2 * Math.tan(cam.fov * Math.PI / 360));
    for (const f of everyone()) { if (f === me) continue; V.set(P(f).x, f.height * .55, P(f).z); const d = V.distanceTo(cam.position); V.project(cam); if (V.z > 1) continue; const px = unit / d, q = Math.hypot(((V.x + 1) / 2 * innerWidth - x) / Math.max(20, px * .7), ((1 - V.y) / 2 * innerHeight - y) / Math.max(22, px * f.height * .6)); if (q < best) { best = q; hit = f; } }
    hideList(); if (hit) { visit(hit); return; }
    ray.setFromCamera(new THREE.Vector2(x / innerWidth * 2 - 1, 1 - y / innerHeight * 2), cam); if (stageOf.taps.some(f => f(ray)) || stageOf.onTap?.(ray)) return; const p = ray.ray.intersectPlane(ground, new THREE.Vector3()); if (!p || p.x < WORLD.x0 || p.x > WORLD.x1 || p.z < WORLD.z0 || p.z > WORLD.z1) return;
    closeTalk(); goal = null; if (go(me, p.x, p.z)) { const e = me.path[me.path.length - 1]; mark.position.x = e[0]; mark.position.z = e[1]; mark.visible = true; }
  }

  /* ---- 毎フレーム ---- */
  function step(f, dt) {
    f.t += dt; let pose = 'idle'; const p = P(f);
    if (f === me && keys.size && !talk) {
      let x = 0, z = 0; for (const k of keys) { x += MOVE[k][0]; z += MOVE[k][1]; }
      if (x || z) { f.path = []; goal = null; f.emote = null; view.all && (view.all = false, showAll()); const a = Math.atan2(x, z) + view.yaw, v = 5 * dt, nx = p.x + Math.sin(a) * v, nz = p.z + Math.cos(a) * v; f.face = a; pose = 'walk'; if (!Nav.hit(nx, p.z) && !closed(nx, p.z)) p.x = nx; if (!Nav.hit(p.x, nz) && !closed(p.x, nz)) p.z = nz; }
    } else if (f.path.length) {
      const [x, z] = f.path[0], dx = x - p.x, dz = z - p.z, d = Math.hypot(dx, dz), v = (f === me ? 5 : f.mode === 'meet' ? 5.2 : f.speed) * dt; pose = 'walk'; f.emote = null;
      if (d <= v) { p.x = x; p.z = z; f.path.shift(); if (!f.path.length) { if (f.mode === 'meet' && f !== me) { turn(f, P(me).x, P(me).z); emote(f, 'cheer', 1.8); } else if (f.mode === 'home' && f !== me) f.face = 0; } } else { p.x += dx / d * v; p.z += dz / d * v; f.face = Math.atan2(dx, dz); }
    } else if (f !== me && f.mode === 'home' && f !== talk && seat(f)) pose = 'work';
    if (f.emoteT > 0 && pose !== 'walk') { pose = f.emote ?? pose; if ((f.emoteT -= dt) <= 0) f.emote = null; }
    let q = (f.face - f.root.rotation.y) % 6.28318; if (q > Math.PI) q -= 6.28318; if (q < -Math.PI) q += 6.28318; f.root.rotation.y += q * Math.min(1, dt * 11);
    animate(f, pose, f.t, dt);
  }
  function label(f, dt) {
    if (f.bubT > 0) f.bubT -= dt; V.set(P(f).x, f.height + .25 + f.lean.position.y, P(f).z); const d = V.distanceTo(cam.position); V.project(cam);
    const near = dist(f, me) < (small ? 5 : 8), on = V.z < 1 && Math.abs(V.x) < 1.05 && Math.abs(V.y) < 1.05 && !view.all && (near || f.bubT > 0 || f === me);
    f.el.style.display = on ? '' : 'none'; if (!on) return; f.bub.hidden = f.bubT <= 0;
    if (f.bubT > 0 && f.bub.className) { // となりの吹き出しと重ならないように、左右へよける
      const x = (V.x + 1) / 2 * innerWidth, y = (1 - V.y) / 2 * innerHeight, w = f.bub.offsetWidth; f.sx = x; f.sy = y; f.st = T; let o = 0;
      for (const g of [me, ...guests]) if (g !== f && g.bubT > 0 && g.bub.className && T - (g.st ?? -9) < .2 && Math.abs(g.sy - y) < 110) { const gap = (w + g.bub.offsetWidth) / 2 + 10 - Math.abs(g.sx - x); if (gap > 0) o += (x < g.sx || (x === g.sx && f === me) ? -1 : 1) * gap / 2; }
      const lim = Math.max(0, w / 2 - 24), m = Math.max(w / 2 + 8 - x, Math.min(innerWidth - 8 - w / 2 - x, Math.max(-lim, Math.min(lim, o)))); f.shift = (f.shift ?? m) + (m - (f.shift ?? m)) * Math.min(1, dt * 10); f.bub.style.setProperty('--s', f.shift.toFixed(1) + 'px');
    } else f.shift = undefined;
    f.el.style.transform = `translate(${((V.x + 1) / 2 * innerWidth).toFixed(1)}px,${Math.max((1 - V.y) / 2 * innerHeight, f.bubT > 0 && f.bub.className ? f.el.offsetHeight + (small ? 8 : 70) : 0).toFixed(1)}px) translate(-50%,-100%)`; f.el.style.zIndex = 1000 - d * 8 | 0;
  }


  /* ---- ビデオ通話：部屋ごとに HARUKA TALK の参加URLを1本つなぐ ---- */
  const TALK_ORIGIN = 'https://example.invalid', callBox = $('#room-call'); let callZone = null, callWith = null, links = {};
  // 参加URLの形だけ通し、#host= など後ろに付いたものは捨てる（主催者の鍵を残さない）
  const cleanLink = s => { try { const u = new URL(String(s).trim()); return u.origin === TALK_ORIGIN && /^\/r\/[0-9a-f]{32}$/.test(u.pathname) ? u.origin + u.pathname : ''; } catch { return ''; } };
  try { for (const [k, v] of Object.entries(JSON.parse(store.get('calls')) ?? {})) if (cleanLink(v)) links[k] = cleanLink(v); } catch { /* 読めなければ未設定 */ }
  const zoneNow = () => ZONES.map(z => [Math.hypot(z.view[0] - P(me).x, z.view[1] - P(me).z), z]).sort((a, b) => a[0] - b[0])[0][1];
  function drawCall() {
    const u = links[callZone.id]; $('#rc-title').textContent = `${callZone.name}で通話`; $('#rc-on').hidden = !u; $('#rc-off').hidden = !!u; if (u) $('#rc-go').href = u;
    $('#rc-lead').textContent = callWith ? `${callWith}に送る文章をコピーして、先に通話へ入って待ちましょう。` : '同じ部屋のリンクを開いた人どうしで、ビデオ通話ができます。';
  }
  function openCall(name) { callZone = zoneNow(); callWith = name ?? null; closeTalk(); hideList(); hideCast(); $('#rc-in').value = ''; callBox.hidden = false; drawCall(); }
  const hideCall = () => { callBox.hidden = true; };
  $('#call-btn').onclick = () => callBox.hidden ? openCall() : hideCall(); $('#rc-x').onclick = hideCall; $('#t-call').onclick = () => { const id = talk.d.id; openCall(who(id) ? san(who(id)) : null); };
  $('#rc-off').onsubmit = e => { e.preventDefault(); const u = cleanLink($('#rc-in').value); if (!u) { toast('HARUKA TALKの参加URLを貼ってください'); return; } links[callZone.id] = u; store.set('calls', JSON.stringify(links)); drawCall(); toast(`${callZone.name}に通話をつなぎました`); };
  $('#rc-del').onclick = () => { delete links[callZone.id]; store.set('calls', JSON.stringify(links)); drawCall(); };
  $('#rc-copy').onclick = async () => { const s = `${callWith ? callWith + '\n' : ''}いま${callZone.name}で話しませんか？\nこのURLを開いて、名前を入れるだけで入れます！\n${links[callZone.id]}`; try { await navigator.clipboard.writeText(s); toast('さそう文章をコピーしました'); } catch { toast('コピーできませんでした。もう一度押してください'); } };

  /* ---- 3Dのキャラ選び：みんなが輪になって並ぶステージ ---- */
  const stage = new THREE.Scene(); stage.background = new THREE.Color(0x17706c); stage.fog = new THREE.Fog(0x17706c, 11, 27);
  const pcam = new THREE.PerspectiveCamera(32, 1, .1, 80), RING = 9.5, pickUI = $('#pick'), wish = [null, null];
  let picking = false, cur = 25, ringA = 0, spin = 0, spinV = 0, saved = null;
  {
    stage.add(new THREE.HemisphereLight(0xffffff, 0x2f8f88, 1.5));
    const key = new THREE.DirectionalLight(0xfff0d8, 2.6); key.position.set(-4, 9, RING + 7); key.target.position.set(0, .8, RING); key.castShadow = true; key.shadow.mapSize.set(1024, 1024); key.shadow.normalBias = .04; Object.assign(key.shadow.camera, { left: -6, right: 6, top: 6, bottom: -6 }); stage.add(key, key.target);
    const b = new Bag(), disc = new THREE.CylinderGeometry(1, 1, 1, 64);
    b.add(disc, 0x1f8580, [0, -.3, 0], [0, 0, 0], [40, .1, 40]).add(disc, C.cream, [0, -.2, 0], [0, 0, 0], [RING + 1.5, .16, RING + 1.5]).add(disc, 0xf2c14b, [0, -.17, 0], [0, 0, 0], [RING + 1.3, .16, RING + 1.3]).add(STAR, 0xffdf85, [0, -.08, 0], [-Math.PI / 2, 0, 0], [7.6, 7.6, .04]);
    b.add(disc, C.cream, [0, .02, RING + 1], [0, 0, 0], [1.42, .2, 1.42]).add(disc, C.teal, [0, .07, RING + 1], [0, 0, 0], [1.3, .2, 1.3]);
    stage.add(b.mesh(plain));
  }

  /* ---- 自分で作る ---- */
  let making = false, sel = newSel(), editId = null, doll = null; const mk = $('#make');
  function redoll() { if (doll) { stage.remove(doll.root); doll.root.traverse(o => o.geometry?.dispose()); } const d = selToChar(sel, 'x'); doll = { ...buildChar(d, felt), t: doll?.t ?? 0, emote: 'cheer', emoteT: .9 }; stage.add(doll.root); $('#m-title').textContent = sel.name || 'あなたのキャラ'; }
  function drawMake() {
    $('#m-parts').innerHTML = TINTS.map(([k, n]) => `<fieldset><legend>${n}</legend><div class="chips">${SWATCH.map((c, i) => `<button type="button" class="sw" data-k="${k}" data-v="${i}" aria-pressed="${sel[k] === i}" aria-label="${n} ${i + 1}" style="--c:#${c.toString(16).padStart(6, '0')}"></button>`).join('')}</div></fieldset>`).join('')
      + PARTS.map(([k, n, o]) => `<fieldset><legend>${n}</legend><div class="chips">${o.map(([, l], i) => `<button type="button" data-k="${k}" data-v="${i}" aria-pressed="${sel[k] === i}">${l}</button>`).join('')}</div></fieldset>`).join('');
    for (const k of ['name', 'role', 'phrase', 'cm']) $('#m-' + k).value = sel[k];
  }
  $('#m-parts').onclick = e => { const b = e.target.closest('button'); if (!b) return; sel[b.dataset.k] = +b.dataset.v; for (const x of b.parentNode.children) x.setAttribute('aria-pressed', x === b); redoll(); };
  for (const k of ['name', 'role', 'phrase']) $('#m-' + k).oninput = e => { sel[k] = e.target.value; $('#m-title').textContent = sel.name || 'あなたのキャラ'; };
  $('#m-cm').oninput = e => { sel.cm = +e.target.value; redoll(); };
  const callAnimal = text => {
    const s = summon(text, sel); if (!s) { toast(text.trim() ? `「${text.trim().slice(0, 12)}」はまだ作れません。近い動物の名前で試してください` : '動物の名前を入れてください'); return; }
    sel = s; $('#m-animal').value = text; drawMake(); redoll(); doll.emoteT = 1.6; spin = spinV = 0; toast(`${s.kind}の原型ができました。色や服を選んでください`);
  };
  $('#m-call').onclick = () => callAnimal($('#m-animal').value); $('#m-animal').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); if (!e.isComposing) callAnimal(e.target.value); } };
  $('#m-ideas').innerHTML = ['パンダ', 'うさぎ', '猫', '虎', '豚', '恐竜'].map(x => `<button type="button">${x}</button>`).join(''); $('#m-ideas').onclick = e => { const b = e.target.closest('button'); if (b) callAnimal(b.textContent); };
  $('#m-rand').onclick = () => { sel.kind = ''; randSel(sel); drawMake(); redoll(); };
  function openMake() { const m = Made.all().find(x => x.id === folk[cur].d.id); editId = m?.id ?? null; sel = m ? { ...m.sel } : newSel(); making = true; spin = spinV = 0; $('#m-animal').value = sel.kind; document.body.classList.add('making'); mk.hidden = false; $('#m-edit').hidden = false; $('#m-done').hidden = true; folk.forEach(f => f.root.visible = false); drawMake(); redoll(); }
  function closeMake() { if (!making) return; making = false; document.body.classList.remove('making'); mk.hidden = true; folk.forEach(f => f.root.visible = true); stage.remove(doll.root); }
  $('#p-make').onclick = openMake; $('#m-x').onclick = closeMake; $('#m-back').onclick = () => { $('#m-edit').hidden = false; $('#m-done').hidden = true; };
  $('#m-form').onsubmit = e => {
    e.preventDefault(); sel = cleanSel(sel); if (!sel.name) { toast('キャラの名前を入れてください'); $('#m-name').focus(); return; }
    editId = Made.put(sel, editId); if (!editId) { toast('このブラウザでは保存できませんでした'); return; } store.set('me', editId); doll.emote = 'cheer'; doll.emoteT = 5;
    $('#m-text').value = `${user ? user.call + 'です！\n' : ''}オリジナルのキャラを作りました！\n名前は「${sel.name}」です。\n\n${toCode(sel)}`; $('#m-edit').hidden = true; $('#m-done').hidden = false;
  };
  $('#m-copy').onclick = async () => { try { await navigator.clipboard.writeText($('#m-text').value); toast('コピーしました'); } catch { $('#m-text').select(); toast('文章を選びました。長押しか ⌘C でコピーしてください'); } };
  const restart = () => { store.set('skip', '1'); history.replaceState(null, '', location.pathname); location.reload(); }; $('#m-enter').onclick = restart;
  $('#code-form').onsubmit = e => { e.preventDefault(); const s = fromCode($('#code-in').value); if (!s?.name) { toast('コードを読み取れませんでした。文章を全部貼り付けてください'); return; } if (Made.put(s)) restart(); else toast('このブラウザでは保存できませんでした'); };
  const slot = i => i / folk.length * Math.PI * 2;
  function openPick() {
    if (picking) return; closeTalk(); hideList(); hideCast(); hideCall(); keys.clear(); me.path = []; goal = null; picking = true; document.body.classList.add('picking'); pickUI.hidden = false; $('#pick-done').hidden = true; $('#pick-main').hidden = false;
    folk.forEach(f => { f.root.visible = true; }); saved = folk.map(f => [P(f).x, P(f).z, f.root.rotation.y]); folk.forEach(f => { stage.add(f.root); f.emote = null; });
    cur = me.i; ringA = -slot(cur); choose(cur);
  }
  function closePick() {
    if (!picking) return; closeMake(); picking = false; document.body.classList.remove('picking'); pickUI.hidden = true;
    folk.forEach((f, i) => { scene.add(f.root); f.root.position.set(saved[i][0], 0, saved[i][1]); f.root.rotation.y = saved[i][2]; f.root.scale.setScalar(.62 + f.d.cm / 190); f.emote = null; });
    if (location.hash === '#choose') history.replaceState(null, '', location.pathname);
  }
  function choose(i) {
    cur = (i + folk.length) % folk.length; const f = folk[cur], d = f.d, own = cast.find(m => m.ok && m.pick === d.id); spin = spinV = 0; emote(f, 'wave', 1.8);
    $('#p-name').textContent = d.name; $('#p-role').textContent = `${d.animal}・${d.role}`; $('#p-say').textContent = `「${d.phrase}」`; $('#p-facts').textContent = `性格 ${d.trait}　得意 ${d.skill}　持ちもの ${d.item}`;
    $('#p-make').textContent = d.made ? 'このキャラを直す' : '自分で作る'; $('#p-own').hidden = !own; $('#p-own').textContent = own ? `${san(own.name)}に決まっています` : ''; for (const k of [0, 1]) { const b = $('#wish-' + k); b.disabled = !!own; b.setAttribute('aria-pressed', wish[k] === d.id); } $('#p-quick').disabled = !!own;
    for (const b of $('#strip').children) { const on = b.dataset.id === d.id; b.setAttribute('aria-current', on); if (on) $('#strip').scrollTo({ left: b.offsetLeft - $('#strip').clientWidth / 2 + b.clientWidth / 2, behavior: 'smooth' }); }
  }
  $('#strip').innerHTML = CHARS.map(c => `<button data-id="${c.id}" aria-label="${esc(c.animal + "の" + c.name)}"><img src="${pic(c)}" alt=""><em></em></button>`).join('');
  $('#strip').onclick = e => { const b = e.target.closest('button'); if (b) choose(CHARS.findIndex(c => c.id === b.dataset.id)); };
  function drawWish() {
    for (const b of $('#strip').children) { const k = wish.indexOf(b.dataset.id); b.lastChild.textContent = k < 0 ? '' : k + 1; }
    for (const k of [0, 1]) { const c = CHARS.find(x => x.id === wish[k]); $('#wish-' + k).textContent = `第${k + 1}希望${c ? `：${c.name}` : 'にする'}`; $('#wish-' + k).setAttribute('aria-pressed', wish[k] === folk[cur].d.id); }
    $('#p-go').disabled = !wish[0];
  }
  const setWish = k => { const id = folk[cur].d.id; if (wish[k] === id) wish[k] = null; else { if (wish[1 - k] === id) wish[1 - k] = null; wish[k] = id; emote(folk[cur], 'cheer', 1.8); } drawWish(); };
  $('#wish-0').onclick = () => setWish(0); $('#wish-1').onclick = () => setWish(1); drawWish();
  $('#p-prev').onclick = () => choose(cur - 1); $('#p-next').onclick = () => choose(cur + 1); $('#pick-x').onclick = closePick; $('#pick-btn').onclick = openPick;
  $('#p-pose').onclick = () => { const o = ['wave', 'bow', 'cheer', 'think'], f = folk[cur]; f.poseN = ((f.poseN ?? 0) + 1) % 4; emote(f, o[f.poseN], 2.4); };
  $('#pick-form').onsubmit = e => {
    e.preventDefault(); const name = $('#p-me').value.trim(); if (!name) { toast('お名前を入れてください'); $('#p-me').focus(); return; } if (!wish[0]) return;
    const [a, b] = wish.map(id => CHARS.find(c => c.id === id)); let m = cast.find(x => san(x.name) === san(name)); if (!m) cast.push(m = { name, pick: '', ok: false });
    m.why = `第1希望 ${a.name}${b ? `・第2希望 ${b.name}` : ''}`; if (!m.ok) { const free = [a, b].find(c => c && !cast.some(x => x !== m && x.ok && x.pick === c.id)); if (free) { const o = cast.find(x => x !== m && x.pick === free.id); if (o) o.pick = ''; m.pick = free.id; } } saveCast();
    $('#p-text').value = `${name}です！\nキャラの第1希望は${a.animal}の「${a.name}」${b ? `、第2希望は${b.animal}の「${b.name}」` : ''}でお願いします🙏`;
    choose(folk.findIndex(f => f.d.id === a.id)); emote(folk[cur], 'cheer', 6); $('#pick-main').hidden = true; $('#pick-done').hidden = false;
  };
  $('#p-copy').onclick = async () => { try { await navigator.clipboard.writeText($('#p-text').value); toast('コピーしました'); } catch { $('#p-text').select(); toast('文章を選びました。長押しか ⌘C でコピーしてください'); } };
  $('#p-enter').onclick = () => { const f = folk.find(x => x.d.id === wish[0]); closePick(); become(f); };
  $('#p-back').onclick = () => { $('#pick-done').hidden = true; $('#pick-main').hidden = false; };
  function tapPick(x, y) { let best = 90, hit = -1; folk.forEach((f, i) => { V.setFromMatrixPosition(f.root.matrixWorld); if (V.z < 3) return; V.y += .9; V.project(pcam); const q = Math.hypot((V.x + 1) / 2 * innerWidth - x, (1 - V.y) / 2 * innerHeight - y); if (q < best) { best = q; hit = i; } }); if (hit >= 0 && hit !== cur) choose(hit); }
  function pickFrame(dt) {
    let q = (-slot(cur) - ringA) % 6.28318; if (q > Math.PI) q -= 6.28318; if (q < -Math.PI) q += 6.28318; ringA += q * Math.min(1, dt * 7); if (!ptr.size) { spin += spinV; spinV *= .93; }
    if (making) { doll.t += dt; if (doll.emoteT > 0 && (doll.emoteT -= dt) <= 0) doll.emote = null; doll.root.position.set(0, .12, RING + 1); doll.root.rotation.y = spin; doll.root.scale.setScalar((.62 + sel.cm / 190) * 1.28); animate(doll, doll.emote ?? 'idle', doll.t, dt); }
    folk.forEach((f, i) => {
      const a = slot(i) + ringA, c = i === cur, near = Math.max(0, 1 - Math.abs(q) * 3), o = c ? near : 0, r = RING + o; f.t += dt; if (f.emoteT > 0 && (f.emoteT -= dt) <= 0) f.emote = null;
      f.root.position.set(Math.sin(a) * r, o * .17 - .05, Math.cos(a) * r); f.root.rotation.y = a + (c ? spin : 0); f.root.scale.setScalar((.62 + f.d.cm / 190) * (1 + o * .28)); animate(f, f.emote ?? 'idle', f.t, dt);
    });
    const as = innerWidth / innerHeight, tall = as < .9; pcam.aspect = as; pcam.position.set(0, tall ? 2.6 : 2.4, RING + (tall ? 17 : 12.6)); pcam.lookAt(0, tall ? .3 : .75, RING + 1); stage.fog.near = tall ? 19 : 14.5; stage.fog.far = tall ? 36 : 31; if (making) pcam.setViewOffset(innerWidth, innerHeight, tall ? 0 : Math.min(innerWidth * .19, 250), tall ? innerHeight * .03 : -innerHeight * .1, innerWidth, innerHeight); else pcam.clearViewOffset(); pcam.updateProjectionMatrix(); renderer.render(stage, pcam);
  }

  let last = performance.now(), T = 0;
  function frame(now) {
    const dt = Math.min(.05, (now - last) / 1000); last = now; T += dt;
    if (picking) { pickFrame(dt); requestAnimationFrame(frame); return; }
    for (const f of folk) { f.root.visible = !f.away || !!f.cast; if (f.cast) continue; think(f, dt); step(f, dt); } for (const f of guests) step(f, dt);
    if (goal && closed(P(goal).x, P(goal).z)) goal = null;
    if (goal) { if (dist(goal, me) < 1.75) openTalk(goal); else if (!me.path.length || (T % 1 < dt && goal.path.length)) { if (!go(me, P(goal).x, P(goal).z) || (!goal.path.length && dist(goal, me) < 2.9 && me.path.length < 2 && Math.hypot(me.path[0][0] - P(me).x, me.path[0][1] - P(me).z) < .3)) { dist(goal, me) < 3.2 ? openTalk(goal) : goal = null; } } }
    if (talk && dist(talk, me) > 4.5) closeTalk();
    const s = folk[9], w = folk[22]; office.drone.position.set(13 + Math.sin(T * .7) * 2.2, 3.4 + Math.sin(T * 1.9) * .3, 21.4 + Math.cos(T * .7) * 1.6); office.drone.rotation.set(Math.cos(T * .7) * .12, T * .7 + 1.57, 0); office.props.forEach((p, i) => p.rotation.y = T * 34 * (i % 2 ? 1 : -1)); if (s !== me && !s.path.length && !s.emote && s.mode === 'home' && s !== talk) turn(s, office.drone.position.x, office.drone.position.z);
    const rx = P(w).x + Math.sin(w.root.rotation.y + 1.9) * 1.05, rz = P(w).z + Math.cos(w.root.rotation.y + 1.9) * 1.05; office.robot.position.x += (rx - office.robot.position.x) * Math.min(1, dt * 4); office.robot.position.z += (rz - office.robot.position.z) * Math.min(1, dt * 4); office.robot.position.y = Math.abs(Math.sin(T * 3)) * .08; office.robot.rotation.y = w.root.rotation.y;
    office.clouds.forEach((c, i) => { c.position.x += dt * (.25 + i * .05); if (c.position.x > 60) c.position.x = -60; });
    if (mark.visible) { mark.scale.setScalar(1 + Math.sin(T * 8) * .12); if (!me.path.length) mark.visible = false; }
    stageOf.onFrame?.(dt); camera(dt); const R = view.all ? 40 : 24, sc = sun.shadow.camera; if (sc.right !== R) { sc.left = sc.bottom = -R; sc.right = sc.top = R; sc.updateProjectionMatrix(); }
    sun.target.position.copy(view.at); sun.position.set(view.at.x - 14, 32, view.at.z + 17);
    stageOf.now = now; for (const f of stageOf.ticks) f(dt); renderer.render(scene, cam); for (const f of folk) f.away ? f.el.style.display = 'none' : label(f, dt); for (const f of guests) label(f, dt);
    const nr = !talk && !goal && !view.all && !acting && nearest(); $('#hint').hidden = !nr; if (nr) $('#hint-n').textContent = nr.d.name;
    requestAnimationFrame(frame);
  }
  $('#hint').onclick = () => { const f = nearest(); if (f) openTalk(f); };
  turn(me, P(me).x, 99); requestAnimationFrame(frame); $('#load').remove(); setTimeout(() => { say(me, me.d.phrase, 4); emote(me, 'wave', 3); }, 700);
  /* HFS の中で開いたとき（/office/）：ログイン中の人の名前とニックネームを、最初から入れておく */
  if (window.HFS_OFFICE) {
    document.body.classList.add('hfs');
    fetch('/auth/me', { credentials: 'same-origin' }).then(r => { if (r.status === 401) { location.href = '/login.html?next=' + encodeURIComponent('/office/'); return null; } return r.ok ? r.json() : Promise.reject(new Error('me')); }).then(u => {
      if (!u) return; const full = String(u.full_name ?? '').trim(), nick = String(u.nickname ?? '').trim(); user = { full, nick, call: nick || full }; window.officeUser = user;
      $('#p-user').hidden = false; $('#p-user').textContent = `名前　${full || '未登録'}　／　ニックネーム　${nick || '未登録'}`; if (!$('#p-me').value) $('#p-me').value = user.call;
      if (/ひーくん|さとる|聖/.test(nick + full)) for (const m of cast) if (m.name === 'ひーくん本人') m.ok = false;
      if (picking) choose(cur); drawCast(); mine();
    }).catch(() => { $('#p-user').hidden = false; $('#p-user').textContent = '名前を読み込めませんでした。下の欄に入れてください'; });
    $('#p-quick').onclick = () => { const f = folk[cur]; closePick(); if (f === me) { store.set('me', f.d.id); emote(f, 'cheer', 1.6); } else become(f); };
  }
  const byHash = () => location.hash === '#choose' && openPick(); addEventListener('hashchange', byHash); const skip = store.get('skip'); store.set('skip', ''); if (!skip && (window.HFS_OFFICE || !store.get('me'))) openPick(); else byHash();
  window.__office = { stage: stageOf, talkOrigin: TALK_ORIGIN, gifts, photos, goZone: id => { closeTalk(); goal = null; view.all = false; showAll(); const [x, z] = ZONES.find(z => z.id === id).view; for (let i = 0; i < 12; i++) { const a = x + (Math.random() - .5) * 5, b = z + (Math.random() - .5) * 1.4; if (!Nav.hit(a, b, .4) && !everyone().some(f => f !== me && Math.hypot(P(f).x - a, P(f).z - b) < 1.3)) { go(me, a, b); return; } } go(me, x, z); }, setGuests, guests, toast, picking: () => picking, visitGuest: id => { const f = guests.find(g => g.guest === id); if (f) visit(f); },
    speak: (id, s, hush) => { const f = id ? guests.find(g => g.guest === id) : me; if (f) speak(f, s, hush); }, far: id => { const f = guests.find(g => g.guest === id); return f ? dist(f, me) : Infinity; }, nearby: r => guests.filter(g => dist(g, me) <= r).map(g => g.guest), face: id => { const f = guests.find(g => g.guest === id); if (f && !me.path.length) turn(me, P(f).x, P(f).z); }, shut: setShut, buddy: (id, step) => { buddy = guests.find(g => g.guest === id) ?? null; if (buddy && step) beside(buddy); },
    say: (id, s) => { const f = id ? guests.find(g => g.guest === id) : me; if (f) say(f, s.length > 24 ? s.slice(0, 24) + '…' : s, 5); },
    state: () => { const m = me.d.made && Made.all().find(x => x.id === me.d.id); const e = me.path.length ? me.path[me.path.length - 1] : [P(me).x, P(me).z]; return { char: me.d.id, code: m ? toCode(m.sel) : '', x: me.cast?.x ?? e[0], z: me.cast?.z ?? e[1], face: me.face, emote: me.emoteT > 0 ? me.emote : null }; },
    openPick, folk, view, info: () => renderer.info.render, visit: id => visit(folk.find(f => f.d.id === id)), pos: () => [P(me).x, P(me).z], talking: () => talk?.d.name ?? null, gather, setSky: s => { sky = s; paint(); } };
})();
