/* 画面・操作・キャラの行動 */
(() => {
  const $ = s => document.querySelector(s), canvas = $('#view');
  let renderer;
  try { renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' }); }
  catch (e) { $('#load').textContent = 'この端末では3Dを表示できませんでした。ブラウザを新しくするか、別の端末で開いてください。'; return; }
  const small = Math.min(innerWidth, innerHeight) < 560, store = { get: k => { try { return localStorage.getItem('hvo-' + k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem('hvo-' + k, v); } catch { /* 保存できなくても動く */ } } };
  renderer.setPixelRatio(Math.min(devicePixelRatio, small ? 1.5 : 2)); renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap; renderer.toneMapping = THREE.ACESFilmicToneMapping;

  const scene = new THREE.Scene(); scene.background = new THREE.Color(); scene.fog = new THREE.Fog(0xffffff, 85, 175);
  const cam = new THREE.PerspectiveCamera(36, 1, .5, 420);
  const hemi = new THREE.HemisphereLight(0xffffff, 0xd9b98c, 1); scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xffffff, 2); sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048); Object.assign(sun.shadow.camera, { left: -24, right: 24, top: 24, bottom: -24, near: 1, far: 110 }); sun.shadow.bias = -.0006; sun.shadow.normalBias = .05; scene.add(sun, sun.target);
  const lamps = [[0, -15.5, 25], [-21, -13], [21, -13], [-21, 5], [21, 5], [0, 3]].map(([x, z, far = 18]) => { const l = new THREE.PointLight(0xffd9a0, 0, far, 1.4); l.position.set(x, 4.4, z); scene.add(l); return l; });

  /* フェルトの毛羽立ち */
  const n = document.createElement('canvas'); n.width = n.height = 128; const g = n.getContext('2d'); g.fillStyle = '#808080'; g.fillRect(0, 0, 128, 128);
  for (let i = 0; i < 1500; i++) { const v = 90 + Math.random() * 90 | 0, x = Math.random() * 128, y = Math.random() * 128, a = Math.random() * 6.3; g.strokeStyle = `rgba(${v},${v},${v},.6)`; g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.cos(a) * 7, y + Math.sin(a) * 7); g.stroke(); }
  const fuzz = new THREE.CanvasTexture(n); fuzz.wrapS = fuzz.wrapT = THREE.RepeatWrapping; fuzz.repeat.set(4, 3);
  const felt = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .96, bumpMap: fuzz, bumpScale: 1.1 });
  const plain = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .92 });

  const office = buildOffice(scene, plain);

  /* 自分で作ったキャラの顔写真は、開くたびに3Dから撮る */
  const shots = new Map(), pic = d => shots.get(d.id) ?? `img/${d.id}.png`, esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
  function shoot(list) { // [覚える名前, キャラ] をまとめて撮る
    const r = new THREE.WebGLRenderer({ alpha: true, antialias: true, preserveDrawingBuffer: true }), s = new THREE.Scene(), c = new THREE.PerspectiveCamera(24, 1, .1, 30); r.setSize(300, 300); r.toneMapping = THREE.ACESFilmicToneMapping;
    const l = new THREE.DirectionalLight(0xfff0d8, 2.4); l.position.set(-3, 5, 6); s.add(l, new THREE.HemisphereLight(0xffffff, 0xd9b98c, 1.6)); c.position.set(1.2, 1.5, 6.3); c.lookAt(0, 1.08, 0);
    for (const [id, d] of list) { const k = buildChar(d, felt); k.root.scale.setScalar(.95); for (let i = 0; i < 30; i++) animate(k, 'wave', .25, .05); s.add(k.root); r.render(s, c); shots.set(id, r.domElement.toDataURL()); s.remove(k.root); k.root.traverse(o => o.geometry?.dispose()); }
    r.dispose(); r.forceContextLoss();
  }
  if (CHARS.some(d => d.made)) shoot(CHARS.filter(d => d.made).map(d => [d.id, d]));

  /* ---- キャラ ---- */
  const tags = $('#tags');
  const folk = CHARS.map((d, i) => {
    const r = buildChar(d, felt), el = document.createElement('div'); el.className = 'tag'; el.innerHTML = '<p></p><b></b>'; el.lastChild.textContent = d.name; tags.append(el);
    r.root.position.set(d.home[0], 0, d.home[1]); scene.add(r.root);
    return { ...r, i, el, bub: el.firstChild, bubT: 0, path: [], face: d.zone === 'meet' ? Math.atan2(MEET.at[0] - d.home[0], MEET.at[1] - d.home[1]) : 0, mode: 'home', wait: 4 + Math.random() * 16, emote: null, emoteT: 0, t: Math.random() * 20, speed: 2.1 + (120 - d.cm) / 90 };
  });
  let me = folk.find(f => f.d.id === store.get('me')) ?? folk[25];
  const seat = f => ['edit', 'design', 'lab', 'desk', 'meet', 'cafe'].includes(f.d.zone);
  const P = f => f.root.position, dist = (a, b) => Math.hypot(P(a).x - P(b).x, P(a).z - P(b).z);
  /* 作戦会議室の席：だれもいない席のうち、もう座っている人のとなりから。ひとりめは、入口から近い手前のまん中（同時に入っても離れないように） */
  // 鍵つきの部屋：座れる場所と、いる人（歩いて向かっている人も数える）
  const perch = f => { const { x, z } = P(f); if (x < 28) return; for (const r of SUITES) for (const q of r.seats) if (Math.hypot(q[0] - x, q[1] - z) < .35) return q; }, end = f => f.path.length ? f.path[f.path.length - 1] : [P(f).x, P(f).z];
  const suiteAt = (x, z) => x < 28 ? undefined : SUITES.find(r => within(r.box, x, z)), occ = id => { const r = SUITES.find(r => r.id === id); return r ? guests.filter(g => within(r.box, ...end(g))) : []; };
  const inMeet = (x, z) => x > -13 && x < 13 && z > -23.4 && z < -7.6, sat = f => MEET.seats.find(q => Math.hypot(q[0] - P(f).x, q[1] - P(f).z) < .35);
  function freeSeat() {
    const ends = everyone().filter(f => f !== me).map(f => f.path.length ? f.path[f.path.length - 1] : [P(f).x, P(f).z]).filter(q => inMeet(...q)), free = MEET.seats.filter(q => !ends.some(e => Math.hypot(e[0] - q[0], e[1] - q[1]) < 1.2)); if (!free.length) return null;
    const by = free.map(q => [ends.length ? Math.min(...ends.map(e => Math.hypot(e[0] - q[0], e[1] - q[1]))) : Math.hypot(q[0], q[1] + 9.2), q]).sort((a, b) => a[0] - b[0]); return by[Math.random() * Math.min(ends.length ? 4 : 3, by.length) | 0][1];
  }
  // 席を選ぶ：番号の椅子を押すか、「席をえらぶ」の一覧から。だれかがいる席・向かっている席は選べない
  const holder = i => { const q = MEET.seats[i]; return everyone().find(f => f !== me && !gone(f) && Math.hypot((f.path.length ? f.path[f.path.length - 1][0] : P(f).x) - q[0], (f.path.length ? f.path[f.path.length - 1][1] : P(f).z) - q[1]) < 1.2); };
  let chosen = -1;
  // ふつうの椅子・ソファ：押すと歩いていって、ちょこんとすわる
  const chairAt = (x, z) => SEATS.find(s => Math.abs(s.x - x) < .3 && Math.abs(s.z - z) < .3), chairOf = f => chairAt(P(f).x, P(f).z);
  const whoAt = s => everyone().find(f => f !== me && Math.hypot(end(f)[0] - s.x, end(f)[1] - s.z) < .8), openChair = (x, z, r) => SEATS.filter(s => Math.hypot(s.x - x, s.z - z) < r && !closed(s.x, s.z) && !whoAt(s)).sort((a, b) => Math.hypot(a.x - x, a.z - z) - Math.hypot(b.x - x, b.z - z));
  const downOf = f => Nav.hit(P(f).x, P(f).z, .3) ? SEATS.filter(s => s.hop && Math.hypot(s.x - P(f).x, s.z - P(f).z) < 1.7).sort((a, b) => Math.hypot(a.x - P(f).x, a.z - P(f).z) - Math.hypot(b.x - P(f).x, b.z - P(f).z))[0]?.hop : undefined; // ソファの上にいるとき、おりる場所
  function sitOn(s) {
    if (chairOf(me) === s && !me.path.length) return true; const f = whoAt(s);
    if (f?.guest) { const q = openChair(s.x, s.z, 1.8)[0]; if (q) return sitOn(q); toast(`そこは、${san(f.d.name)}の席です`); return false; }
    if (f) { say(f, 'どうぞ、すわって！', 3); f.emote = null; f.mode = 'break'; f.wait = 6; for (let i = 0; i < 20; i++) { const a = Math.random() * 6.28, x = s.x + Math.sin(a) * 2.6, z = s.z + Math.cos(a) * 2.6; if (!Nav.hit(x, z, .5) && !chairAt(x, z) && go(f, x, z)) break; } } // いつもいる仲間は、席をゆずる
    closeTalk(); goal = null; mark.visible = false; if (!go(me, s.x, s.z)) { if (!closed(s.x, s.z)) toast('そこまで行けませんでした'); return false; } return true;
  }
  // はじめての練習：近くの空いた椅子と、その画面の上での場所（見えていないときは null）
  const nearChair = () => { // 円卓の席も入れて、画面に見えている中でいちばん近いもの。見えていなければ、ただ近いもの
    const far = s => Math.hypot(s.x - P(me).x, s.z - P(me).z), all = [...openChair(P(me).x, P(me).z, 60), ...MEET.seats.map(([x, z], i) => ({ x, z, no: i })).filter(s => !holder(s.no) && !closed(s.x, s.z))].sort((a, b) => far(a) - far(b)); return all.slice(0, 12).find(chairBox) ?? all[0] ?? null;
  }, sitNear = s => s.no == null ? sitOn(s) : sitAt(s.no), seated = () => !me.path.length && !!(chairOf(me) || sat(me) || perch(me));
  function chairBox(s) {
    if (!s || whoAt(s)) return null; const v = new THREE.Vector3(s.x, .45, s.z), far = v.distanceTo(cam.position); v.project(cam); if (v.z > 1 || Math.abs(v.x) > .92 || Math.abs(v.y) > .8) return null;
    const r = Math.max(26, innerHeight / (2 * Math.tan(cam.fov * Math.PI / 360)) / far * .75), x = (v.x + 1) / 2 * innerWidth, y = (1 - v.y) / 2 * innerHeight;
    const m = new THREE.Vector3(P(me).x, me.height * .5, P(me).z), px = innerHeight / (2 * Math.tan(cam.fov * Math.PI / 360)) / m.distanceTo(cam.position); m.project(cam); if (Math.abs((m.x + 1) / 2 * innerWidth - x) < r * .6 + px * .8 && Math.abs((1 - m.y) / 2 * innerHeight - y) < r * .6 + px * me.height * .55) return null; // 自分のキャラの陰になる椅子は、光らせない
    return { left: x - r, top: y - r, right: x + r, bottom: y + r, width: r * 2, height: r * 2 };
  }
  const seatFace = f => sat(f) && inMeet(P(f).x, P(f).z) ? Math.atan2(MEET.at[0] - P(f).x, MEET.at[1] - P(f).z) : perch(f)?.[2] ?? chairOf(f)?.ry;
  function sitAt(i) {
    const f = holder(i); if (f) { toast(`${i + 1}番は、${san(f.d.name)}の席です。ほかの番号を選んでください`); return false; }
    closeTalk(); goal = null; view.all = false; showAll(); mark.visible = false; if (sat(me) === MEET.seats[i] && !me.path.length) return true; if (!go(me, ...MEET.seats[i])) { toast('そこまで行けませんでした'); return false; } chosen = i; return true;
  }
  const say = (f, s, sec = 2.6) => { f.bub.className = ''; f.bub.textContent = s; f.bubT = sec; };
  // 近くで話した言葉：ピンと弾んで出る吹き出し。長い言葉ほど、長く出しておく
  const speak = (f, s, hush) => { say(f, s.length > 80 ? s.slice(0, 80) + '…' : s, hush ? 4 : Math.min(12, 5 + s.length / 9)); f.bub.hidden = true; void f.bub.offsetWidth; f.bub.className = hush ? 'pop hush' : 'pop'; f.bub.hidden = false; };
  /* ロック中の部屋（自分が中の人でないとき）は、自分だけ通れない。ほかの子の歩き方は変えない */
  let shut = [], barred = null; const ropes = new THREE.Group(); scene.add(ropes);
  const within = (b, x, z, m = 0) => x > b[0] - m && x < b[2] + m && z > b[1] - m && z < b[3] + m, closed = (x, z) => shut.find(r => !r.open && within(r.box, x, z, .3) && !within(r.box, P(me).x, P(me).z, .3));
  function setShut(rows) {
    if (JSON.stringify(rows) === JSON.stringify(shut)) return; const sig = l => l.map(r => r.id + r.open).join(), drew = sig(shut); shut = rows; const no = rows.filter(r => !r.open && !within(r.box, P(me).x, P(me).z, .3)); barred = null;
    if (no.length) { const old = [Nav.solids, Nav.g]; Nav.solids = [...old[0], ...no.map(r => r.box)]; Nav.bake(true); barred = [Nav.solids, Nav.g]; [Nav.solids, Nav.g] = old; if (me.path.length && no.some(r => within(r.box, ...me.path[me.path.length - 1]))) me.path = []; }
    if (drew === sig(rows)) return; ropes.traverse(o => { o.geometry?.dispose(); o.material?.map?.dispose(); }); ropes.clear();
    const doors = new Bag(); let any = false;
    for (const r of rows) { const u = SUITES.find(s => s.id === r.id); if (!u) continue; any = true; // 鍵つきの部屋：入口に、錠前のついた扉が閉まる
      const [x, z] = u.door, h = r.open ? 1.2 : 2; doors.add(G.box, C.navy, [x, h / 2, z], [0, 0, 0], [.14, h, 1.9]); for (const s of [-1, 1]) doors.add(G.box, C.cream, [x + s * .08, h * .55, z], [0, 0, 0], [.02, h * .7, 1.5]).add(G.box, C.yellow, [x + s * .12, h * .5, z], [0, 0, 0], [.06, .34, .42]).add(G.box, C.yellow, [x + s * .12, h * .5 + .3, z - .13], [0, 0, 0], [.05, .3, .07]).add(G.box, C.yellow, [x + s * .12, h * .5 + .3, z + .13], [0, 0, 0], [.05, .3, .07]).add(G.box, C.yellow, [x + s * .12, h * .5 + .45, z], [0, 0, 0], [.05, .07, .33]).add(G.ball, C.navy, [x + s * .16, h * .5, z], [0, 0, 0], .06); }
    if (any) ropes.add(doors.mesh(plain));
    for (const r of rows) { if (SUITES.some(s => s.id === r.id)) continue; // ロープと札で、ロック中だと外から分かるようにする
      const [a, b, c, d] = r.box, g = new Bag(), w = c - a, h = d - b; for (const y of [.72]) g.add(G.box, C.yellow, [(a + c) / 2, y, b], [0, 0, 0], [w, .07, .07]).add(G.box, C.yellow, [(a + c) / 2, y, d], [0, 0, 0], [w, .07, .07]).add(G.box, C.yellow, [a, y, (b + d) / 2], [0, 0, 0], [.07, .07, h]).add(G.box, C.yellow, [c, y, (b + d) / 2], [0, 0, 0], [.07, .07, h]);
      for (const [x, z] of [[a, b], [c, b], [a, d], [c, d], ...(r.open ? [[(a + c) / 2, d]] : []), [(a + c) / 2, b]]) g.add(G.cyl, C.teal, [x, .55, z], [0, 0, 0], [.09, 1.1, .09]).add(G.ball, C.yellow, [x, 1.14, z], [0, 0, 0], .13); if (!r.open) { const X = (a + c) / 2; g.add(G.box, C.brown, [X, 1.05, d], [0, 0, 0], [1.3, 2.1, .12]).add(G.box, C.cream, [X, 1.45, d + .065], [0, 0, 0], [.8, .7, .03]).add(G.ball, C.yellow, [X + .48, .95, d + .12], [0, 0, 0], .08).add(G.box, C.navy, [X, 2.17, d], [0, 0, 0], [1.62, .16, .2]); for (const q of [-1, 1]) g.add(G.box, C.navy, [X + q * .73, 1.08, d], [0, 0, 0], [.16, 2.16, .2]); } ropes.add(g.mesh(plain)); if (r.open) continue; // 中の人の手前は、札でふさがない
      const k = document.createElement('canvas'); k.width = 384; k.height = 96; const q = k.getContext('2d'); q.fillStyle = '#22315a'; q.beginPath(); q.roundRect(4, 4, 376, 88, 44); q.fill(); q.fillStyle = '#fffaf0'; q.font = '800 38px "M PLUS Rounded 1c","Hiragino Maru Gothic ProN",sans-serif'; q.textAlign = 'center'; q.textBaseline = 'middle'; q.fillText('🔐 ノックして入る', 192, 52);
      const m = new THREE.CanvasTexture(k); m.colorSpace = THREE.SRGBColorSpace; const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: m, transparent: true, depthWrite: false, toneMapped: false })); s.scale.set(2.6, .65, 1); s.position.set((a + c) / 2, 2.7, d); ropes.add(s);
    }
  }
  const door = (r, id) => window.officeTalk ? officeTalk.door(r.id, id) : toast(`${r.name}はロック中です`);
  const walk = (f, x, z) => {
    const down = downOf(f), from = down ?? [P(f).x, P(f).z], done = () => { if (down && f.path.length) f.path.unshift(down); return f.path.length > 0; };
    if (f !== me || !barred) { f.path = Nav.path(...from, x, z); return done(); }
    const old = [Nav.solids, Nav.g]; [Nav.solids, Nav.g] = barred; try { const r = closed(x, z); if (r) door(r); f.path = Nav.path(...from, x, z); } finally { [Nav.solids, Nav.g] = old; } return done();
  };
  const go = (f, x, z) => { // 行き先がソファなら、手前まで歩いて、跳び乗る
    const s = chairAt(x, z); if (!s?.hop) return walk(f, x, z); if (chairOf(f) === s && !f.path.length) return true; if (!walk(f, ...s.hop)) return false; f.path.push([s.x, s.z]); return true;
  };
  const walkTo = f => walk(me, ...(chairOf(f)?.hop ?? [P(f).x, P(f).z]));
  const turn = (f, x, z) => { f.face = Math.atan2(x - P(f).x, z - P(f).z); };
  const emote = (f, k, sec = 2.4) => { f.emote = k; f.emoteT = sec; f.big = false; };
  /* リアクションのボタン：大きく動いて、吹き出しと絵がはじける。相手の画面でも同じように見える */
  const REACT = { wave: ['👋 やっほー！', '👋✨👋💛'], bow: ['🙇 ぺこり！', '🌸✨🙏🌸'], cheer: ['🎉 やったー！', '🎉⭐🔥🎊'], think: ['🤔 うーん…', '❓💭❔💡'] }, calm = matchMedia('(prefers-reduced-motion:reduce)');
  function react(f, k, hush) { // hush: まわりの仲間がまねするとき。動きだけ
    emote(f, k, 3.7); f.big = true; f.bt = 0; if (hush) return; if (!(f.bubT > 0 && f.bub.className === 'pop')) { say(f, REACT[k][0], 3.4); f.bub.hidden = true; void f.bub.offsetWidth; f.bub.className = 'pop act'; f.bub.hidden = false; }
    f.el.querySelectorAll('.fx').forEach(e => e.remove()); if (calm.matches) return; const c = [...REACT[k][1]];
    for (let i = 0; i < 14; i++) { const e = document.createElement('i'), a = (i / 14 + Math.random() * .05) * 6.283, r = 70 + Math.random() * 75; e.className = 'fx'; e.textContent = c[i % c.length]; e.style.cssText = `--x:${(Math.cos(a) * r).toFixed(0)}px;--y:${(Math.sin(a) * r * .75 - 30).toFixed(0)}px;--r:${(Math.random() * 90 - 45).toFixed(0)}deg;animation-delay:${(i % 2 * .55 + Math.random() * .15).toFixed(2)}s`; setTimeout(() => e.remove(), 2600); f.el.append(e); }
  }

  /* ---- いま入っているメンバー（HFS の中だけ）：本人のキャラで歩く。同じキャラの置き人形はその間だけ隠す ---- */
  const guests = [], everyone = () => folk.filter(f => !gone(f)).concat(guests);
  /* HFS の中では、いつもいる仲間（人が動かしていないキャラ）は 3 体だけで、それぞれ役割がある。本人やメンバーが使っているキャラは選ばず、うしろの候補に代わる */
  const HFS = !!window.HFS_OFFICE, gone = f => f.away || f.off, JOBS = { guide: ['案内係', ['20', '22', '13']], news: ['お知らせ係', ['19', '10', '23']], care: ['応援係', ['17', '04', '13', '23']] };
  function residents() {
    if (!HFS) return; const used = new Set([me.d.id, ...guests.map(g => g.look)]); for (const f of folk) f.job = '';
    for (const [k, [, ids]] of Object.entries(JOBS)) { const id = ids.find(i => !used.has(i)); if (id) { used.add(id); folk.find(f => f.d.id === id).job = k; } }
    for (const f of folk) { f.off = f !== me && !f.job; if (f.job) f.el.children[1].textContent = `${f.d.name}｜${JOBS[f.job][0]}`; }
  }
  const pickOf = a => a[Math.floor(Math.random() * a.length)];
  const isOpen = k => window.officeChat?.has(k) !== false; // 閉じた機能のことは、話さない
  const today = () => { const [mo, day, h] = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric', hour: 'numeric', hourCycle: 'h23' }).formatToParts(new Date()).filter(p => p.type !== 'literal').map(p => +p.value), y = +new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Tokyo', year: 'numeric' }); return { mo, day, h, end: new Date(Date.UTC(y, mo, 0)).getUTCDate() }; };
  const SEASON = ['寒い日が続くね。あたたかくしてね', '節分やバレンタインの季節だね', '年度末だね。忙しい人も多いかな', '新しいことを始めたくなる季節だね', '連休の予定は、早めに共有しておくと安心だよ', '雨の日が多いね。機材の湿気に気をつけて', '暑くなってきたね。水分をとってね', '夏まっさかり。撮影は熱中症に気をつけて', '涼しくなってきたね。芸術の秋がくるよ', 'ハロウィンの季節だね', '年末の予定、そろそろ決めておくと安心だよ', '今年もあと少し。年内の納期、いっしょに確かめておこう'];
  function seasonal() { // 日付で変わる話
    const { mo, day, end } = today(); if (mo === 1 && day <= 7) return 'あけましておめでとう！今年もよろしくね';
    if (mo === 12 && day >= 26 && Math.random() < .5) return day === 31 ? '今日で今年もおしまい。一年ありがとう！' : `今年もあと${32 - day}日。やり残したこと、ないかな？`;
    return (day >= end - 4 || day <= 2) && Math.random() < .6 ? pickOf(['月末月初だね。請求書の準備、できてるかな？', '請求書、出し忘れてないかな？', '請求書でわからないことは、早めに聞こうね']) : SEASON[mo - 1];
  }
  const board = () => (HFS && isOpen('quest') && window.officeQuest?.news()) || null, short = s => s.length > 18 ? s.slice(0, 18) + '…' : s;
  // 貼り紙の知らせ：自分のクエストに手があがった → まだ見ていない貼り紙 → 募集中の貼り紙
  function poster() {
    const b = board(); if (!b) return ''; const q = b.fresh[0] ?? (b.open.length && pickOf(b.open)); if (b.hand) return `「${short(b.hand.title)}」に、${b.hand.who}が手をあげてくれてるよ！`; if (!q) return '';
    return `${b.fresh.length ? '新しい貼り紙だよ！' : ''}${q.who}が「${short(q.title)}」って${q.kind === 'help' ? '困ってるみたい' : '仲間を探してるよ'}`;
  }
  /* 応援係の言葉。山札のように引き、ひとまわりするまで同じ言葉は出ない（引いた分は端末に覚える） */
  const CHEER = [
    'ここまで進めただけでも、すごいことだよ', '完璧じゃなくて大丈夫。まず出してみよう', 'うまくいかない日もあるよ。また明日があるからね', 'だれかに聞くのは、かっこいいことだよ', 'いつも見えないところで、がんばってくれてるよね',
    '今日ここに来ただけで、もう一歩進んでるよ', 'ゆっくりでも、進んでいれば大丈夫', 'あなたのペースが、いちばんいいペースだよ', '小さな「できた」も、ちゃんと数えようね', 'むかしの自分より、ずっとできることが増えてるよ',
    '迷うのは、よくしたいと思っているからだね', 'ていねいな仕事は、見てくれる人に伝わるよ', '失敗は、次のヒントを見つけた印だよ', 'やり直しは、前より良くなる途中だよ', 'その一本を待っている人が、きっといるよ',
    'あなたらしさは、作品のいちばんの魅力だよ', '比べるなら、だれかじゃなくて昨日の自分とね', '静かにがんばる人も、とってもかっこいいよ', 'しゃべらなくても、ここにいていいんだよ', '得意なことは、自分では気づきにくいものだよ',
    '最初の1分だけ、やってみない？動きだすと楽になるよ', 'できない理由より、できたところを見てみよう', '「まあいいか」も、大事な技だよ', '深呼吸をひとつ。はい、上手！', '今日の自分に、まるをひとつあげよう',
    'がんばりすぎてない？休むのも前に進む力だよ', '大きな木も、はじめは小さな種だったよ', '光を当てるお仕事って、すてきだよね', '続けていること、それがもう才能だよ', 'あなたがいると、チームがあたたかくなるよ',
    '想像していなかった未来に、いっしょに行こうね', '1つ終わったら、好きな飲みものでお祝いしよう', '今日はうまくいく気がするな。わたしの勘だけどね！', 'ぎゅーっと応援のパワーを送ったよ。届いた？', 'フレー、フレー！ここから応援してるよ', '困ったら、いつでもここに来てね。待ってるよ',
  ];
  const TIRED = [
    'おつかれさま。まずは、肩の力をふーっと抜こう', 'よくここまで来たね。5分だけ休もう', '疲れるのは、それだけ力を出した印だよ', '今日やらなくていいこと、1つ決めちゃおう', '目を閉じて10秒。それだけでも少し楽になるよ', 'あたたかいもの、飲んでおいで', '何もしない時間も、ちゃんと役に立ってるよ', '窓の外を見てみて。遠くを見ると目が休まるよ',
    '立ち上がって、うーんとのびをしよう', 'しんどいときは、しんどいって言っていいんだよ', '甘いもの、ひとくちどう？', '今日はもう十分がんばったよ。わたしが保証する', '早く寝た日の朝は、いいアイデアが出るよ', '元気がない日があるのは、ふつうのことだよ',
  ];
  const STUCK = [
    '止まったところに、ヒントがあることも多いよ', '一度はなれてみよう。戻ると見え方が変わるよ', 'いちばん小さい作業を、1つだけやってみよう', '「だれに見てほしい？」に戻ってみるのはどう？', 'だれかに話すだけで、答えが出ることもあるよ', 'まず下手に作ってみよう。直すほうが簡単だよ', '15分なやんだら、聞いていい合図だよ',
    'ほかの人の作品を見てみるのも、いい気分転換だよ', '順番を入れかえると、動きだすかもしれないよ', '全部じゃなくて、最初の3秒だけ考えてみよう', '紙に書き出すと、頭の中がすっきりするよ', '「何に困ってるか」をひとことにしてみよう', '行きづまるのは、むずかしいことに挑んでる印だよ', '答えは1つじゃないよ。どれを選んでも大丈夫',
  ];
  const DECK = { cheer: CHEER, tired: TIRED, stuck: STUCK };
  function draw(k) { const all = DECK[k]; let m; try { m = JSON.parse(store.get('cheer')); } catch { /* 読めなければ、はじめから */ } m = m && typeof m === 'object' ? m : {}; let used = Array.isArray(m[k]) ? m[k] : [], left = all.map((_, i) => i).filter(i => !used.includes(i)); if (!left.length) { const last = used.at(-1); used = []; left = all.map((_, i) => i).filter(i => i !== last); } const i = pickOf(left); m[k] = [...used, i]; store.set('cheer', JSON.stringify(m)); return all[i]; }
  function mutter(job) { // 日本時間の日付と時刻、役割で変わる、ひとりごと
    const { h } = today(); if (h >= 23 || h < 4) return pickOf(['遅くまでありがとう。今日はここまでにしない？', '続きは明日でも大丈夫だよ', 'あたたかくして、ゆっくり休んでね']);
    if (job === 'news') { const s = poster(), b = board(); return s && (b.hand || b.fresh.length || Math.random() < .7) ? s : seasonal(); }
    if (job === 'guide') return pickOf(['使い方でわからないことは、わたしに聞いてね', '床を押すと、好きなところへ歩けるよ', '集中したいときは「作業中」にしておくと安心だよ', ...(isOpen('letter') ? ['いない人には、置き手紙ができるよ'] : []), ...(isOpen('quest') ? ['困りごとは、クエストボードに貼ってみてね'] : [])]);
    const a = ['ひとりで悩むより、だれかに聞いてみようね', '5分だけ相談、って言いやすいよね', 'ちょっと肩を回してみない？'];
    if (h < 10) a.push('おはよう！今日もゆっくりいこう', '朝の一杯がおいしいね'); else if (h === 12) a.push('お昼、なに食べよう？', 'お昼休みにしよう'); else if (h >= 21) a.push('今日もおつかれさま', '早めに休むのも仕事のうちだよ'); else if (h >= 18) a.push('今日はなにが進んだ？', 'ひと息いれようか');
    return Math.random() < .6 ? draw('cheer') : pickOf(a);
  }
  /* 話しかけたときの、役割ごとのひとことと、選べるボタン */
  const OFFER = {
    guide: () => ({ say: 'オフィスの使い方、いっしょにやってみる？知りたいものを選んでね！', acts: [['🔰 はじめから', () => officeGuide.start()], ...Object.entries(window.officeGuide?.TOPICS ?? {}).filter(([, t]) => !t.on || isOpen(t.on)).map(([k, t]) => [t.name, () => officeGuide.start(k)])] }),
    news: () => { const s = poster(); return { say: s || `いまは新しい貼り紙はないよ。${seasonal()}`, acts: board() ? [['📜 クエストボードへ行く', () => officeQuest.walk()]] : [] }; },
    care: f => ({ say: mutter('care'), acts: [...[['🌷 はげまして', 'cheer', ['cheer', 'wave']], ['🍵 ちょっと疲れた', 'tired', ['bow', 'wave']], ['🧩 行きづまった', 'stuck', ['think', 'cheer']]].map(([t, k, e]) => [t, () => { emote(f, pickOf(e), 2); words(draw(k)); }, true]), ['💬 だれかに相談する', () => officeChat.open(null)]] }),
  };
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

  const ST = { open: '　📞 会議もOK', chat: '　💬 チャットだけOK', work: '　🎧 作業中', quiet: '　🌙 そっとしています', away: '　☕ 席をはずし中', rest: '　💤 離席中', call: '　🔴 通話中' }; let napping = false, napPath = null, working = false, hush = false;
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
      f.st = r.st ?? ''; const nm = r.name + (ST[f.st] ?? ''); f.nm = nm; if (!sat(me) && f.el.children[1].textContent !== nm) f.el.children[1].textContent = nm; f.el.classList.toggle('quiet', ['work', 'quiet', 'away', 'rest', 'call'].includes(f.st)); f.el.classList.toggle('nap', f.st === 'rest'); f.el.classList.toggle('chat', f.st === 'chat'); if (!f.path.length) f.face = r.face; if (r.emote && r.emote !== f.sent) react(f, r.emote); f.sent = r.emote; f.lv = r.lv ?? 1; charm(f, f.lv >= 3);
    }
    residents(); folk.forEach(f => { f.away = f !== me && guests.some(g => g.look === f.d.id); charm(f, f === me && guests.some(g => g.lv >= 3)); });
    const nb = $('#here-n'); nb.hidden = !rows.length; nb.textContent = `${rows.length}人`; if (!$('#list').hidden) drawMates();
  }

  let meeting = false, talk = null, goal = null, user = null;
  /* 庭の「みんなの木」（js/tree.js）に貸す口。場面のあいだ、出演する子は木の側が動かし、終わったら元の場所へもどす */
  const sign = (text, x, y, z) => { const c = document.createElement('canvas'); c.width = 512; c.height = 128; const q = c.getContext('2d'); q.fillStyle = '#ffcb1f'; q.beginPath(); q.roundRect(8, 8, 496, 112, 56); q.fill(); q.lineWidth = 7; q.strokeStyle = '#fffaf0'; q.stroke(); q.fillStyle = '#22315a'; q.font = '800 54px "M PLUS Rounded 1c","Hiragino Maru Gothic ProN",sans-serif'; q.textAlign = 'center'; q.textBaseline = 'middle'; q.fillText(text, 256, 68); const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, transparent: true, depthWrite: false, toneMapped: false })); s.scale.set(2.8, .7, 1); s.position.set(x, y, z); scene.add(s); return s; };
  let acting = null; const stageOf = { focus: null, sign, scene, mat: plain, onFrame: null, onTap: null, lens: null, ticks: [], taps: [], now: 0,
    project: v => { v.project(cam); return { x: (v.x + 1) / 2 * innerWidth, y: (1 - v.y) / 2 * innerHeight, behind: v.z > 1 }; },
    begin(ids, n) { closeTalk(); hideList(); hideCast(); hideCall(); keys.clear(); goal = null; mark.visible = false; acting = [me, ...ids.map(id => folk.find(f => f.d.id === id)).filter(f => f && f !== me && !f.away)].slice(0, n); for (const f of acting) { f.cast = { x: P(f).x, z: P(f).z, ry: f.root.rotation.y, face: f.face }; f.path = []; f.emote = null; } return acting; },
    end() { for (const f of acting ?? []) { const c = f.cast; f.cast = null; f.root.position.set(c.x, 0, c.z); f.root.rotation.y = c.ry; f.face = c.face; f.bubT = 0; if (f !== me) { f.mode = meeting ? 'meet' : 'back'; f.wait = 1 + Math.random() * 4; } } acting = null; },
    // いまの場面を、画面の形に関係なく横長の写真にする（同じ処理の中で画面用に描き直すので、ちらつかない）
    shoot() { const c = document.createElement('canvas'); c.width = renderer.domElement.width; c.height = renderer.domElement.height; renderer.render(scene, cam); c.getContext('2d').drawImage(renderer.domElement, 0, 0); return c; }, // いま見えているままの写真
    snap(w, h) { const pr = renderer.getPixelRatio(), c = document.createElement('canvas'); c.width = w; c.height = h; try { renderer.setPixelRatio(1); renderer.setSize(w, h, false); cam.aspect = w / h; cam.updateProjectionMatrix(); stageOf.lens(cam); renderer.render(scene, cam); c.getContext('2d').drawImage(renderer.domElement, 0, 0, w, h); } finally { renderer.setPixelRatio(pr); fit(); stageOf.lens(cam); renderer.render(scene, cam); } return c; },
    say: (f, s, sec) => say(f, s, sec), go: (x, z) => { closeTalk(); goal = null; view.all = false; showAll(); return go(me, x, z); }, arrived: () => !me.path.length,
    gap: (x, y, z) => { V.set(P(me).x, .9, P(me).z); const d = cam.position.clone().sub(V), q = new THREE.Vector3(x, y, z), k = Math.max(0, Math.min(1, q.clone().sub(V).dot(d) / d.lengthSq())); return q.distanceTo(d.multiplyScalar(k).add(V)); } };
  function gather() {
    meeting = !meeting; $('#call').setAttribute('aria-pressed', meeting); $('#call span').textContent = meeting ? '解散する' : 'みんな集合';
    if (!meeting) { say(me, 'ありがとう、解散！'); folk.forEach(f => { if (f !== me) { f.mode = 'home'; go(f, ...f.d.home); emote(f, 'wave', 1.2); } }); return; }
    closeTalk(); me.path = []; goal = null; say(me, me.d.phrase, 4); emote(me, 'cheer', 3);
    const spots = inMeet(P(me).x, P(me).z) ? MEET.seats.filter(q => Math.hypot(q[0] - P(me).x, q[1] - P(me).z) > 1.2).sort((a, b) => Math.hypot(a[0] - P(me).x, a[1] - P(me).z) - Math.hypot(b[0] - P(me).x, b[1] - P(me).z)) : [], used = [];
    for (let r = 2; r < 13 && spots.length < folk.length; r += 1.25) { const m = Math.floor(r * 4.4); for (let a = 0; a < m; a++) { const q = a / m * 6.283 + r, x = P(me).x + Math.sin(q) * r, z = P(me).z + Math.cos(q) * r; if (Nav.hit(x, z, .45) || used.some(u => Math.hypot(u[0] - x, u[1] - z) < 1.15)) continue; const p = Nav.path(P(me).x, P(me).z, x, z); if (!p.length || p.length > 3) continue; used.push([x, z]); spots.push([x, z]); } }
    folk.filter(f => f !== me).sort((a, b) => dist(a, me) - dist(b, me)).forEach((f, i) => { if (!spots[i]) return; f.mode = 'meet'; go(f, ...spots[i]); f.speed2 = 5.2; setTimeout(() => meeting && say(f, f.d.phrase), 300 + i * 260); });
    toast('みんなが集まってきます'); view.dist = Math.max(view.dist, 21);
  }

  /* 思いやりのある住人：長くいる人・夜おそくまでいる人のところへ、ひとりが歩いてきて、ねぎらう。
     来るのは応援係。貼り紙の知らせは、お知らせ係が来る（同じ貼り紙は1回だけ・10分に1回まで）。
     しつこくしない：同じ話は1日1回（休憩のすすめだけは2回まで）、次に来るまで1時間はあける。会話中・会議中・作品を見ている間は来ない */
  const came = Date.now(); let carer = null, careT = 0;
  function careFor() {
    const now = new Date(), h = +now.toLocaleTimeString('en-GB', { timeZone: 'Asia/Tokyo', hour: '2-digit' }).slice(0, 2), day = new Date(now - 5 * 36e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Tokyo' }); // 朝5時までは、前の日の続きとして数える
    let m; try { m = JSON.parse(store.get('care')); } catch { /* 読めなければ、はじめから */ } if (m?.day !== day) m = { day, at: 0, n: {} };
    const nb = board(), top = nb?.fresh[0]?.id ?? 0, told = +store.get('told') || 0; if (top > told && now - came > 25e3 && now - (m.news ?? 0) > 6e5) return { job: 'news', text: poster(), done: () => { m.news = +now; store.set('told', String(top)); store.set('care', JSON.stringify(m)); } };
    if (now - m.at < 36e5) return null; const stay = (now - came) / 6e4, call = user?.call ? (/(さん|ちゃん|くん)$/.test(user.call) ? user.call : user.call + 'さん') + '、' : '', done = k => m.n[k] ?? 0;
    const k = (h >= 22 || h < 5) && stay > 5 && !done('late') ? 'late' : stay > 75 * (done('rest') + 1) && done('rest') < 2 ? 'rest' : stay > 2 && h >= 5 && h < 22 && !done('thanks') ? 'thanks' : stay > 35 && h >= 5 && h < 22 && !done('cheer') ? 'cheer' : null; if (!k) return null;
    const words = pickOf({ late: ['夜おそくまで、おつかれさま。続きは明日でも大丈夫だよ', 'もうこんな時間。あたたかくして休んでね', '遅くまで、いつも本当にありがとう。むりしないでね', 'こんな時間までありがとう。あなたのおかげで助かっているよ'], rest: ['ずっと集中してたね。立ち上がって、のびをしよう', '目と肩、疲れてない？5分だけお休みしよう', '長い時間おつかれさま。そろそろ、ひと休みしない？', 'たくさんがんばったね。お茶でも飲んで、少し休もう'], thanks: ['顔が見られて、ほっとしたよ。来てくれてありがとう', '今日もよろしくね。ゆっくりしていってね', '来てくれてありがとう。今日も会えてうれしいな', 'いつもありがとう。困ったら、いつでも声をかけてね'], cheer: ['その調子！ここから応援してるよ', '一歩ずつ進んでるね。えらい！', 'いい調子だね。応援してるよ！', 'コツコツ進めてて、すごいな。むりせずいこうね'] }[k]);
    return { job: 'care', text: call + words, done: () => { m.at = +now; m.n[k] = done(k) + 1; store.set('care', JSON.stringify(m)); } };
  }
  // 画面で見て、自分の横に立つ（うしろに隠れない）
  const near = () => { const x = Math.cos(view.yaw), z = -Math.sin(view.yaw), s = [2.1, -2.1, 2.7, -2.7].find(k => { const a = P(me).x + x * k, b = P(me).z + z * k; return !Nav.hit(a, b, .4) && !everyone().some(o => o !== me && o !== carer?.f && Math.hypot(P(o).x - a, P(o).z - b) < APART); }) ?? 2.1; return [P(me).x + x * s, P(me).z + z * s]; };
  function care(dt) {
    if (!HFS || hush || !isOpen('care') || (careT += dt) < 1) return; careT = 0; const busy = P(me).x > 28 || talk || meeting || acting || buddy || goal || !box.hidden || document.querySelector('dialog[open]') || !$('#guide').hidden || !$('#ring').hidden || !$('#chat').hidden;
    if (carer) { // 歩いている途中
      const { f, c, until } = carer; if (f === me || gone(f) || Date.now() > until || busy) { if (f !== me) f.mode = 'back'; carer = null; return; }
      if (!f.path.length && dist(f, me) < 3.4) { f.path = []; turn(f, P(me).x, P(me).z); emote(f, 'bow', 1.8); say(f, c.text, 10); f.bub.className = 'pop'; c.done(); f.mode = 'back'; f.wait = 11; carer = null; } else if (!f.path.length) go(f, ...near()) || (f.mode = 'back', carer = null); return;
    }
    if (busy || me.path.length) return; const c = careFor(), f = c && folk.find(x => x.job === c.job && x !== me && !gone(x)); if (!f) return;
    f.mode = 'care'; f.emote = null; carer = { f, c, until: Date.now() + 40000 }; if (!go(f, ...near())) { f.mode = 'back'; carer = null; }
  }

  function think(f, dt) { // 自分で動く子の一日
    if (f === me || gone(f) || talk === f || f.mode === 'meet' || f.mode === 'care') return;
    if (HFS && isOpen('care') && (f.mut = (f.mut ?? 15 + Math.random() * 120) - dt) < 0) { f.mut = 200 + Math.random() * 200; if (dist(f, me) < 14 && !working && !hush && !guests.some(g => g.bubT > 0)) say(f, mutter(f.job), 6); }
    if (f.path.length) return; f.wait -= dt; if (f.wait > 0) return;
    if (f.mode === 'home') { // ひとやすみ：近くを散歩するか、カフェへ
      const cafe = Math.random() < .35, desk = f.job === 'news' && board() && window.officeQuest.at, [cx, cz] = desk ? [desk[0], desk[1] + 2.4] : cafe ? [0, 3] : f.d.home, R = desk ? 2.2 : cafe ? 5 : 4; // お知らせ係は、掲示板のまわりにいる
      const rest = !desk && Math.random() < .5 && pickOf(openChair(cx, cz, R + 1.5).filter(s => s.x < 27 && Math.hypot(s.x - P(me).x, s.z - P(me).z) > APART)); // ときどき、空いている椅子でひとやすみ
      if (rest && go(f, rest.x, rest.z)) { f.mode = 'break'; f.wait = 12 + Math.random() * 14; return; }
      for (let k = 0; k < 12; k++) { const x = cx + (Math.random() - .5) * 2 * R, z = cz + (Math.random() - .5) * 2 * R; if (x < 27 && !Nav.hit(x, z, .5) && go(f, x, z)) break; }
      f.mode = 'break'; f.wait = 4 + Math.random() * 6;
    } else { const m = folk.find(o => o !== f && o !== me && !gone(o) && dist(o, f) < 2.6 && !o.path.length); if (m && Math.random() < .6 && f.mode === 'break') { turn(f, P(m).x, P(m).z); say(f, f.d.phrase); emote(f, Math.random() < .5 ? 'wave' : 'think'); f.mode = 'back'; f.wait = 3; } else { f.mode = 'home'; go(f, ...f.d.home); f.wait = 14 + Math.random() * 24; } }
  }

  /* 重ならない：いつもいる仲間は、近づいた人から自分でよける。メンバーどうしは、あとから来たほうの画面が、自分を横へずらす（位置は本人の画面が決めているため） */
  const APART = 1.8; let spot = [0, 0], still = 0, crowd = 0;
  function apart(f, dt) {
    if (!HFS || f === me || gone(f) || f.cast || f === talk || f.mode === 'meet') return; if (!f.path.length) f.jam = 0; const p = P(f);
    for (const o of everyone()) {
      if (o === f || o.cast) continue; let x = p.x - P(o).x, z = p.z - P(o).z, d = Math.hypot(x, z); if (d >= APART || (d > .9 && !f.path.length && chairOf(f))) continue;
      if (d < .05) { x = Math.sin(f.i + 1); z = Math.cos(f.i + 1); d = 1; } const e = f.path[f.path.length - 1]; if (e && Math.hypot(e[0] - P(o).x, e[1] - P(o).z) < APART) f.path = [];
      if (f.path.length) { // 歩いている途中は、押し返さずに、相手のまわりを回り込む。長く進めないときは、そのまま通る
        if (d >= 1.2) continue; f.jam = (f.jam ?? 0) + dt; if (f.jam > 5) continue; const [tx, tz] = f.path[0], side = x * (tz - p.z) - z * (tx - p.x) > 0 ? -1 : 1, q = Math.atan2(x, z);
        for (const s of [side, -side]) { const nx = P(o).x + Math.sin(q + s * 2.6 * dt) * 1.2, nz = P(o).z + Math.cos(q + s * 2.6 * dt) * 1.2; if (Nav.hit(nx, nz, .36)) continue; p.x = nx; p.z = nz; break; } continue;
      }
      const v = Math.min(APART - Math.min(d, APART) + .02, 3.2 * dt), a = Math.atan2(x, z); for (const k of [0, .8, -.8, 1.5, -1.5]) { const nx = p.x + Math.sin(a + k) * v, nz = p.z + Math.cos(a + k) * v; if (Nav.hit(nx, nz, .36)) continue; p.x = nx; p.z = nz; f.slide = .15; break; }
      if (f.mode === 'home') { f.mode = 'break'; f.wait = 5 + Math.random() * 5; }
    }
  }
  function settle(dt) { // 自分が、ほかのメンバーと重なって止まったとき
    if (Math.hypot(P(me).x - spot[0], P(me).z - spot[1]) > .02) { spot = [P(me).x, P(me).z]; still = 0; crowd = 0; return; } still += dt; if (still < .35 || me.path.length || keys.size || working || napping || acting || goal || buddy) return;
    const ch = chairOf(me); if (ch && !perch(me)) { const g = guests.find(g => !g.path.length && chairOf(g) === ch); crowd = g ? crowd + dt : 0; if (!g || crowd < (String(window.officeChat?.me()) > String(g.guest) ? .4 : 6)) return; crowd = 0; const q = openChair(ch.x, ch.z, 5)[0]; if (q) go(me, q.x, q.z); else walk(me, ...(ch.hop ?? [ch.x + Math.cos(ch.ry) * 2, ch.z - Math.sin(ch.ry) * 2])); return; } // 同じ椅子を同時に選んだら、片方が空いている椅子へ移る
    const g = guests.find(g => !g.path.length && dist(g, me) < APART - .15); if (!g) { crowd = 0; return; } crowd += dt; const pe = perch(me); if (pe) { if (perch(g) !== pe || crowd < (String(window.officeChat?.me()) > String(g.guest) ? .4 : 6)) return; crowd = 0; const q = openSeat(suiteAt(pe[0], pe[1])); if (q) go(me, q[0], q[1]); return; } if (sat(me)) { if (crowd < (sat(g) !== sat(me) ? 9 : String(window.officeChat?.me()) > String(g.guest) ? .4 : 6)) return; } else if (crowd < .1 || (still > 1.5 && crowd < 4 + (String(window.officeChat?.me()) < String(g.guest) ? 0 : 3))) return; crowd = 0; // 同じ席を選んだら、決まった片方がすぐ、となりの空席へ移る。止まっていたところへ相手が来たなら、相手の画面がずれるのを待つ
    if (sat(me)) { const q = freeSeat(); if (q) { go(me, ...q); return; } }
    const a = Math.atan2(P(me).x - P(g).x, P(me).z - P(g).z), room = shut.find(r => within(r.box, P(me).x, P(me).z)), at = (x, z) => window.officeTalk?.zoneAt(x, z) ?? '', here = at(P(me).x, P(me).z);
    for (const r of [2, 2.4]) for (const k of [0, .6, -.6, 1.2, -1.2, 1.9, -1.9, 2.6, -2.6, 3.14]) { const x = P(g).x + Math.sin(a + k) * r, z = P(g).z + Math.cos(a + k) * r; if (Nav.hit(x, z, .4) || closed(x, z) || at(x, z) !== here || (room && !within(room.box, x, z, -.2)) || guests.some(o => Math.hypot(P(o).x - x, P(o).z - z) < APART) || !Nav.clear([P(me).x, P(me).z], [x, z])) continue; go(me, x, z); return; }
  }

  /* ---- カメラ ---- */
  const view = { yaw: 0, pitch: .72, dist: small ? 17 : 14.5, all: false, at: new THREE.Vector3(P(me).x, 0, P(me).z), d: 40, was: 0 };
  const fit = () => { const w = innerWidth, h = innerHeight; renderer.setSize(w, h, false); cam.aspect = w / h; cam.updateProjectionMatrix(); }; addEventListener('resize', fit); fit();
  /* 近くで話しているとき：ふたりが横に並び、会話の画面に隠れないよう、少し上に映す */
  let buddy = null, lift = 0;
  function beside(f) {
    if (chairOf(me) && !me.path.length) return; // すわったまま話せる
    const right = [Math.cos(view.yaw), -Math.sin(view.yaw)], side = (P(me).x - P(f).x) * right[0] + (P(me).z - P(f).z) * right[1]; if (Math.abs(side) > 1.7 && dist(f, me) < 3.4) return;
    const room = shut.find(r => within(r.box, P(f).x, P(f).z)), s = side < 0 ? -1 : 1;
    for (const [k, r, d] of [[s, 2.3, 0], [-s, 2.3, 0], [s, 2.2, .9], [-s, 2.2, .9], [s, 2, -.9], [-s, 2, -.9], [s, 3, 0], [-s, 3, 0]]) {
      const x = P(f).x + right[0] * k * r + Math.sin(view.yaw) * d, z = P(f).z + right[1] * k * r + Math.cos(view.yaw) * d; if (Nav.hit(x, z, .4) || closed(x, z) || (room && !within(room.box, x, z, -.2)) || !Nav.clear(chairOf(f)?.hop ?? [P(f).x, P(f).z], [x, z])) continue; go(me, x, z); return;
    }
  }
  function camera(dt) {
    const east = P(me).x > 27.4 && !view.all; if (east !== view.east) { view.east = east; lamps[2].position.x = lamps[4].position.x = east ? 37.5 : 21; } // 灯りは増やさず、近い2つを個室棟へ移す
    const by = buddy && guests.includes(buddy) && !acting && !view.all && dist(buddy, me) < 9.5 ? buddy : null;
    if (by && !me.path.length && !keys.size && !me.emote) turn(me, P(by).x + Math.sin(view.yaw) * 1.6, P(by).z + Math.cos(view.yaw) * 1.6);
    lift += ((by ? (small ? .14 : .11) : 0) - lift) * (1 - Math.exp(-dt * 6)); if (acting) lift = 0; if (lift > .002) cam.setViewOffset(innerWidth, innerHeight, 0, lift * innerHeight, innerWidth, innerHeight); else if (cam.view?.enabled) cam.clearViewOffset();
    const k = 1 - Math.exp(-dt * 6), wide = Math.max(1, 1.45 / cam.aspect);
    const desk = !me.path.length && !keys.size && !acting && sat(me); if (desk && !view.was) { view.was = view.dist; view.dist = Math.max(view.dist, small ? 30 : 23); } else if (!desk && view.was) { view.dist = view.was; view.was = 0; } // 席につくと、円卓のみんなの顔が見えるところまで引く
    const fo = !me.path.length && !keys.size && !acting && !view.all && !by && !desk && !talk && Math.cos(view.yaw) > .5 && stageOf.focus?.(), F = view.f = (view.f ?? 0) + ((fo ? 1 : 0) - (view.f ?? 0)) * (1 - Math.exp(-dt * 3)); // 大きなスクリーンの前に立つと、全体が入るところまで引いて、見上げる
    view.at.lerp(fo ? V.set((P(me).x + fo[0] * 2) / 3, fo[1], fo[2]) : view.all ? V.set(9.5, 0, -1.5) : desk && !by ? V.set((P(me).x + MEET.at[0]) / 2, .7, (P(me).z + MEET.at[1]) / 2) : by ? V.set((P(me).x + P(by).x) / 2, .7, (P(me).z + P(by).z) / 2) : V.set(P(me).x, .7, P(me).z), k); view.d += ((view.all ? 88 * wide : fo ? Math.max(view.dist, cam.aspect < 1 ? 27 : 17) : view.dist) - view.d) * k;
    const p = view.all ? Math.max(view.pitch, .8) : view.pitch + (Math.min(view.pitch, .42) - view.pitch) * F;
    cam.position.set(view.at.x + Math.sin(view.yaw) * Math.cos(p) * view.d, view.at.y + Math.sin(p) * view.d, view.at.z + Math.cos(view.yaw) * Math.cos(p) * view.d); cam.lookAt(view.at);
    scene.fog.near = Math.max(100, view.d + 20); scene.fog.far = scene.fog.near + 90;
    if (acting) { stageOf.lens(cam); view.at.set(-14, .7, 21.4); }
    for (const w of office.walls) w.m.visible = cam.position.x * w.nx + cam.position.z * w.nz < w.d - .5 && !(east && w.d === 28);
    for (const z of ZONES) z.sprite.material.opacity = view.all ? 1 : z.id === 'meet' && inMeet(P(me).x, P(me).z) ? 0 : Math.min(1, Math.max(0, (Math.hypot(z.at[0] - P(me).x, z.at[1] - P(me).z) - 2) / 3), Math.max(0, (z.sprite.position.distanceTo(cam.position) - view.d) / 3));
    for (const z of ZONES) { const q = view.all ? 1.9 * Math.min(wide, 1.7) : 1; z.sprite.scale.set(4.1 * q, .96 * q, 1); }
  }
  const V = new THREE.Vector3();

  /* ---- 昼・夕・夜（日本時間） ---- */
  const SKY = { day: ['昼', 0xbfe6ee, 0xffffff, 1.5, 0xfff2dc, 2.5, 0], eve: ['夕方', 0xf7bd92, 0xffdcc4, 1.15, 0xffa860, 2.3, 14], night: ['夜', 0x1b2750, 0x8fa2e0, .75, 0x9db2ff, .75, 42] };
  const jst = () => new Date().toLocaleTimeString('ja-JP', { timeZone: 'Asia/Tokyo', hour: '2-digit', minute: '2-digit', hour12: false });
  let sky = null; const auto = () => { const h = +jst().slice(0, 2); return h >= 6 && h < 16 ? 'day' : h >= 16 && h < 18 ? 'eve' : 'night'; };
  // [変わり始める時刻, 変わり終わる時刻, 前, 後]。一気に変えず、1時間あまりかけて少しずつ
  const FADE = [[5, 6.5, 'night', 'day'], [15.5, 16.75, 'day', 'eve'], [17.5, 18.75, 'eve', 'night']];
  const mixed = h => { const f = FADE.find(([a, b]) => h >= a && h < b); if (!f) return SKY[h < 5 || h >= 18.75 ? 'night' : h < 15.5 ? 'day' : 'eve']; const k = (h - f[0]) / (f[1] - f[0]), a = SKY[f[2]], b = SKY[f[3]]; return a.map((v, i) => i === 0 ? (k < .5 ? v : b[0]) : [1, 2, 4].includes(i) ? new THREE.Color(v).lerp(new THREE.Color(b[i]), k) : v + (b[i] - v) * k); };
  function paint() { const [hh, mm] = jst().split(':').map(Number), s = sky ? SKY[sky] : mixed(hh + mm / 60); scene.background.set(s[1]); scene.fog.color.set(s[1]); hemi.color.set(s[2]); hemi.intensity = s[3]; sun.color.set(s[4]); sun.intensity = s[5]; lamps.forEach(l => l.intensity = s[6]); $('#sky').textContent = s[0]; $('#clock').textContent = jst(); }
  paint(); setInterval(paint, 5000);
  $('#sky').onclick = () => { const o = ['day', 'eve', 'night']; sky = o[(o.indexOf(sky ?? auto()) + 1) % 3]; paint(); };

  /* ---- 会話 ---- */
  const box = $('#talk'), row = box.querySelector('.row'); let typing;
  const words = s => { let i = 0; clearInterval(typing); $('#words').textContent = ''; typing = setInterval(() => { $('#words').textContent = s.slice(0, ++i); if (i >= s.length) clearInterval(typing); }, 32); };
  function openTalk(f) {
    hideCall();
    if (f.guest && ['work', 'quiet', 'away', 'rest'].includes(f.st) && window.officeChat) { goal = null; me.path = []; turn(me, P(f).x, P(f).z); officeChat.open(f.guest); toast(f.st === 'work' ? `${f.d.name}さんは作業中です。急ぎでなければ、ここに書いておくと、あとで読めます` : f.st === 'quiet' ? `${f.d.name}さんは、いま静かにすごしています。ここに書いておくと、あとで読めます` : `${f.d.name}さんは席をはずしています。ここに書いておくと、あとで読めます`); return; }
    if (f.guest) { const close = f.lv >= 2; goal = null; me.path = []; turn(me, P(f).x, P(f).z); emote(me, close ? 'cheer' : 'wave', 1.8); if (close) { emote(f, 'cheer', 1.8); say(f, 'やっほー！'); } if (f.st === 'call') toast(`${f.d.name}さんは会議に参加中です。返事は、少しあとになるかもしれません`); if (window.officeTalk) officeTalk.open(f.guest); else if (window.officeChat) officeChat.open(f.guest); else toast('チャットを準備しています'); return; }
    talk = f; goal = null; me.path = []; f.path = []; f.emote = null; turn(f, P(me).x, P(me).z); turn(me, P(f).x, P(f).z); emote(f, 'wave', 1.8);
    const d = f.d; $('#face').src = pic(d); $('#face').alt = `${d.animal}の${d.name}`; $('#who').textContent = d.name; const o = HFS && f.job ? OFFER[f.job](f) : null; $('#role').textContent = o ? `${d.animal}・オフィスの${JOBS[f.job][0]}` : `${d.animal}・${d.role}${who(d.id) ? `　担当メンバー ${san(who(d.id))}` : ''}`;
    $('#facts').textContent = `性格 ${d.trait}　得意 ${d.skill}　持ちもの ${d.item}　身長 ${d.cm}cm`;
    row.querySelectorAll('.offer').forEach(b => b.remove()); $('#become').hidden = $('#facts').hidden = !!o; words(o ? o.say : `${d.phrase}${/[！？。]$/.test(d.phrase) ? '' : '。'}${HFS ? mutter() : d.say}`);
    for (const [n, fn, stay] of o?.acts ?? []) { const b = document.createElement('button'); b.className = 'offer'; b.textContent = n; b.onclick = () => { if (!stay) closeTalk(); fn(); }; $('#bye').before(b); }
    box.hidden = false; document.body.classList.add('talking');
  }
  function closeTalk() { if (!talk) return; clearInterval(typing); talk.wait = 3; if (talk.mode !== 'meet') { talk.mode = 'back'; } talk = null; box.hidden = true; document.body.classList.remove('talking'); }
  $('#bye').onclick = closeTalk; $('#become').onclick = () => { const f = talk; closeTalk(); become(f); };
  function become(f, quiet) { if (f === me) return; const old = me; me = f; f.path = []; goal = null; old.mode = meeting ? 'meet' : 'back'; old.wait = 4; if (f.mode === 'meet') f.mode = 'back'; store.set('me', f.d.id); if (!quiet) emote(f, 'cheer', 1.6); residents(); mine(); drawCast(); if (!quiet) toast(`${f.d.name}になりました`); }
  function visit(f) { if (f === me) return; closeTalk(); if (f.guest && closed(P(f).x, P(f).z)) { door(closed(P(f).x, P(f).z), f.guest); return; } view.all = false; showAll(); goal = f; walkTo(f); hideList(); }
  const nearest = () => everyone().filter(f => f !== me && dist(f, me) < 2.3).sort((a, b) => dist(a, me) - dist(b, me))[0];

  /* ---- 一覧 ---- */
  const list = $('#list'), rows = $('#rows');
  rows.innerHTML = CHARS.map(c => `<li data-k="${esc(c.name + c.animal + c.role + c.skill)}"><button data-id="${c.id}"><img src="${pic(c)}" alt="" loading="lazy"><b>${esc(c.name)}</b><span>${esc(c.role)}</span></button></li>`).join('');
  rows.onclick = e => { const b = e.target.closest('button'); if (b) visit(folk.find(f => f.d.id === b.dataset.id)); };
  $('#find').oninput = e => { const q = e.target.value.trim(); let c = 0; for (const li of rows.children) { li.hidden = !li.dataset.k.includes(q); c += !li.hidden; } $('#none').hidden = HFS || c > 0; };
  const hideList = () => { list.hidden = true; $('#who-btn').setAttribute('aria-expanded', false); };
  /* いま入っているメンバー：名前でさがせる。いない人も見つかり、そのままチャットや置き手紙へ進める */
  const mates = $('#mates'); let matesKey = '';
  function drawMates() {
    mates.hidden = !HFS; if (!HFS) return; $('#mates-t').hidden = $('#rows-t').hidden = false; $('#mates-t').textContent = `いま入っているメンバー（${guests.length}人）`;
    folk.forEach((f, i) => { if (rows.children[i]) rows.children[i].classList.toggle('off', !!f.off || f === me); });
    const norm = s => String(s).normalize('NFKC').toLowerCase().replace(/[ァ-ヶ]/g, c => String.fromCharCode(c.charCodeAt(0) - 96)).replace(/\s/g, ''), q = norm($('#find').value), Q = window.officeChat, on = guests.filter(g => norm(g.d.name).includes(q));
    const out = q && Q ? Q.people().filter(p => p.id !== Q.me() && !guests.some(g => g.guest === p.id) && norm(p.name).includes(q)).slice(0, 6) : [];
    const key = JSON.stringify([q, on.map(g => [g.guest, g.d.name, g.d.id, g.st]), out.map(p => p.id)]); if (key === matesKey) return; matesKey = key;
    const row = (name, note, img, f) => { const li = document.createElement('li'), b = document.createElement('button'), i = document.createElement('img'), n = document.createElement('b'), s = document.createElement('span'); i.alt = ''; if (/^\d\d$/.test(img)) i.src = `img/${img}.png`; else i.style.visibility = 'hidden'; n.textContent = name; s.textContent = note; b.append(i, n, s); b.onclick = f; li.append(b); return li; };
    const none = s => Object.assign(document.createElement('li'), { className: 'none', textContent: s });
    mates.replaceChildren(...on.map(g => row(g.d.name, (ST[g.st] ?? 'オフィスにいます').trim(), g.d.id, () => visit(g))), ...out.map(p => row(p.name, 'いまはいません（チャットや手紙は送れます）', p.char, () => { hideList(); Q.open(p.id); })), ...(on.length + out.length ? [] : [none(q ? 'その名前のメンバーは見つかりませんでした' : 'いまは、ほかにだれもいません')]));
  }
  $('#find').addEventListener('input', drawMates);
  $('#who-btn').onclick = () => { list.hidden = !list.hidden; if (!list.hidden) drawMates(); $('#who-btn').setAttribute('aria-expanded', !list.hidden); if (!list.hidden) { closeTalk(); hideCast(); } }; $('#list-x').onclick = hideList;
  $('#rooms').innerHTML = ZONES.map((z, i) => `<button data-i="${i}">${z.name}</button>`).join('');
  $('#rooms').onclick = e => { const b = e.target.closest('button'); if (!b) return; goZone(ZONES[b.dataset.i].id); hideList(); };
  /* ---- 鍵つきの部屋：人数で選ぶ一覧。いま何人いるか・鍵がかかっているかも出す ---- */
  const dlSuite = $('#dl-suite'); let suiteKey = '';
  const openSeat = r => r?.seats.filter(q => !guests.some(g => { const [x, z] = end(g); return Math.hypot(x - q[0], z - q[1]) < 1; })).sort((a, b) => Math.hypot(a[0] - r.door[0], a[1] - r.door[1]) - Math.hypot(b[0] - r.door[0], b[1] - r.door[1]))[0];
  function enterSuite(r) {
    closeTalk(); goal = null; view.all = false; showAll(); if (perch(me) && suiteAt(P(me).x, P(me).z) === r && !me.path.length) return true; const no = closed(r.cx, r.z); if (no) { door(no, occ(r.id)[0]?.guest); return false; }
    const q = openSeat(r); if (!q) { toast(`${r.name}は、いま満室です。ほかの部屋を選んでください`); return false; } mark.visible = false; if (!go(me, q[0], q[1])) { toast('そこまで行けませんでした'); return false; } return true;
  }
  function drawSuites() {
    const st = SUITES.map(r => { const w = occ(r.id), me1 = suiteAt(...end(me)) === r, n = w.length + me1, k = shut.find(s => s.id === r.id); return { r, me1, full: !me1 && n >= r.cap, note: me1 ? `あなたがいます（${n}/${r.cap}人）` : k && !k.full && !k.open ? `🔒 ロック中（${n}/${r.cap}人）` : n >= r.cap ? '使用中' : n ? `${n}/${r.cap}人　${san(w[0].d.name)}${n > 1 ? 'ほか' : ''}` : '空いています' }; });
    const key = st.map(s => s.note).join(); if (key === suiteKey) return; suiteKey = key;
    $('#su-list').replaceChildren(...[[1, '1人で集中する', '入ると、自動で鍵がかかります'], [2, '2人で話す', ''], [4, '4人まで', ''], [6, '6人まで', '']].flatMap(([cap, t, s]) => { const h = document.createElement('h3'), d = document.createElement('div'); h.textContent = t; if (s) { const x = document.createElement('small'); x.textContent = s; h.append(x); }
      d.append(...st.filter(q => q.r.cap === cap).map(({ r, me1, full, note }) => { const b = document.createElement('button'), n = document.createElement('b'), i = document.createElement('small'); b.type = 'button'; b.dataset.id = r.id; n.textContent = r.name; i.textContent = note; b.append(n, i); b.disabled = full; b.setAttribute('aria-pressed', me1); b.onclick = () => { dlSuite.close(); enterSuite(r); }; return b; })); return [h, d]; }));
  }
  $('#dl-suite [data-close]').onclick = () => dlSuite.close(); setInterval(() => { if (dlSuite.open) drawSuites(); }, 700);
  function goZone(id) {
    if (id === 'suite') { hideList(); suiteKey = ''; drawSuites(); dlSuite.showModal(); return; } const su = SUITES.find(r => r.id === id); if (su) { enterSuite(su); return; }
    closeTalk(); goal = null; view.all = false; showAll(); if (id === 'meet' && sat(me) && !me.path.length) return; const q = id === 'meet' && freeSeat(); if (q) { go(me, ...q); return; } const [x, z] = ZONES.find(z => z.id === id).view;
    for (let i = 0; i < 12; i++) { const a = x + (Math.random() - .5) * 5, b = z + (Math.random() - .5) * 1.4; if (!Nav.hit(a, b, .4) && !everyone().some(f => f !== me && Math.hypot(P(f).x - a, P(f).z - b) < APART)) { go(me, a, b); return; } } go(me, x, z);
  }
  const mine = () => { $('#me-img').src = pic(me.d); $('#me-name').textContent = me.d.name; for (const b of rows.querySelectorAll('button')) b.disabled = b.dataset.id === me.d.id; folk.forEach(f => f.el.classList.toggle('me', f === me)); }; mine();

  /* ---- キャラ決め：だれがどのキャラか ---- */
  let cast; try { cast = JSON.parse(store.get('cast')); } catch { /* 壊れていたら案に戻す */ }
  if (!Array.isArray(cast)) cast = MEMBERS.map(m => ({ ...m, ok: true && !!m.pick }));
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
    folk.forEach(f => { const w = f === me && user ? user.call : HFS && f.job ? JOBS[f.job][0] : who(f.d.id) === 'ひーくん本人' ? '' : who(f.d.id); f.el.children[1].textContent = w ? `${f.d.name}｜${w}` : f.d.name; });
  }
  function saveCast() { store.set('cast', JSON.stringify(cast)); drawCast(); }
  drawCast();
  const hideCast = () => { castBox.hidden = true; $('#cast-btn').setAttribute('aria-expanded', false); };
  $('#cast-btn').onclick = () => { const o = castBox.hidden; closeTalk(); hideList(); castBox.hidden = !o; $('#cast-btn').setAttribute('aria-expanded', o); }; $('#cast-x').onclick = hideCast;
  $('#cast-add').onsubmit = e => { e.preventDefault(); const v = $('#cast-name').value.trim(); if (!v) return; if (cast.some(m => m.name === v)) return toast(`${v}さんは、もう一覧にいます`); cast.push({ name: v, pick: '', why: '追加したメンバー', ok: false }); $('#cast-name').value = ''; saveCast(); castRows.lastChild.scrollIntoView({ block: 'nearest' }); };
  $('#cast-copy').onclick = async () => { const s = cast.map(m => { const c = CHARS.find(x => x.id === m.pick); return `${san(m.name)}：${c ? `${c.animal}「${c.name}」（${c.role}）${m.ok ? '' : ' ※案'}` : '未定'}`; }).join('\n'); try { await navigator.clipboard.writeText(s); toast('割り当てをコピーしました'); } catch { toast('コピーできませんでした。もう一度押してください'); } };

  const showAll = () => { $('#all').setAttribute('aria-pressed', view.all); $('#all span').textContent = view.all ? '近くで見る' : '全体を見る'; $('#more-btn').classList.toggle('on', view.all); };
  /* 上のボタン：せまい画面では、たまにしか使わないものを「⋯」に入れて、1段にする */
  { const btn = $('#more-btn'), box = $('#more'), head = btn.parentElement, kids = [...head.children], mid = matchMedia('(max-width:1240px)'), tiny = matchMedia('(max-width:1100px)');
    const open = v => { box.hidden = !v; btn.setAttribute('aria-expanded', v); };
    const lay = () => { open(false); for (const k of kids) ((mid.matches && k.matches('#all,#pick-btn,#cast-btn')) || (tiny.matches && k.matches('.time,#gauge')) ? box : head).append(k); }; mid.addEventListener('change', lay); tiny.addEventListener('change', lay); lay();
    btn.onclick = () => open(box.hidden); box.addEventListener('click', e => { if (e.target.closest('button:not(#sky)')) open(false); }); addEventListener('pointerdown', e => { if (!e.target.closest('#more,#more-btn')) open(false); }, true); addEventListener('keydown', e => { if (e.key === 'Escape') open(false); }); }
  $('#all').onclick = () => { view.all = !view.all; showAll(); if (view.all && $('#more').contains($('#all'))) toast('もどるときは、「⋯」の「近くで見る」を押してください'); }; $('#call').onclick = gather;
  let toastT; function toast(s) { const t = $('#toast'); t.textContent = s; t.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), 2600); }
  let told_ = 0; const act = k => { if (!me.air) me.path = []; const to = !talk && everyone().filter(f => f !== me && dist(f, me) < 16 && !closed(P(f).x, P(f).z)).sort((a, b) => dist(a, me) - dist(b, me))[0]; if (to) turn(me, P(to).x, P(to).z); react(me, k); /* いちばん近くの仲間のほうを向く */ if (window.officeChat && Date.now() - told_ > 1200) { told_ = Date.now(); officeChat.sync().catch(() => { /* 次の回に伝わる */ }); } folk.forEach(f => { if (f !== me && !f.path.length && dist(f, me) < 5) setTimeout(() => { turn(f, P(me).x, P(me).z); react(f, k, true); f.wait = Math.max(f.wait, 3); }, 350 + Math.random() * 500); }); };
  $('#acts').onclick = e => { const b = e.target.closest('button'); if (b) act(b.dataset.a); };

  /* ---- 操作 ---- */
  const keys = new Set(), MOVE = { KeyW: [0, -1], ArrowUp: [0, -1], KeyS: [0, 1], ArrowDown: [0, 1], KeyA: [-1, 0], ArrowLeft: [-1, 0], KeyD: [1, 0], ArrowRight: [1, 0] };
  addEventListener('keydown', e => {
    if (picking) { if (document.querySelector('dialog[open]')) return; if (e.key === 'Escape') making ? closeMake() : must || closePick(); else if (making) return; else if (!/INPUT|TEXTAREA/.test(e.target.tagName) && $('#pick-done').hidden) { if (e.code === 'ArrowLeft') choose(cur - 1); if (e.code === 'ArrowRight') choose(cur + 1); } return; }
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
  let tapped = [0, 0, 0]; // 続けて2回押すと、そこまで走る
  const up = e => { const tap = ptr.size === 1 && moved < 8 && e.type === 'pointerup'; ptr.delete(e.pointerId); if (!tap || making) return; if (picking) return tapPick(e.clientX, e.clientY); const now = performance.now(), twice = now - tapped[0] < 380 && Math.hypot(e.clientX - tapped[1], e.clientY - tapped[2]) < 28; tapped = [now, e.clientX, e.clientY]; press(e.clientX, e.clientY); me.run = twice && me.path.length > 0; }; canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up);
  const ray = new THREE.Raycaster(), ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), cushion = new THREE.Plane(new THREE.Vector3(0, 1, 0), -.4);
  const mark = new THREE.Mesh(new THREE.RingGeometry(.28, .42, 28), new THREE.MeshBasicMaterial({ color: C.yellow, transparent: true })); mark.rotation.x = -Math.PI / 2; mark.position.y = .07; mark.visible = false; scene.add(mark);
  function press(x, y) {
    if (acting) return;
    let hit = null, best = 1; const unit = innerHeight / (2 * Math.tan(cam.fov * Math.PI / 360));
    for (const f of everyone()) { if (f === me) continue; V.set(P(f).x, f.height * .55, P(f).z); const d = V.distanceTo(cam.position); V.project(cam); if (V.z > 1) continue; const px = unit / d, q = Math.hypot(((V.x + 1) / 2 * innerWidth - x) / Math.max(20, px * .7), ((1 - V.y) / 2 * innerHeight - y) / Math.max(22, px * f.height * .6)); if (q < best) { best = q; hit = f; } }
    hideList(); if (hit) { visit(hit); return; }
    ray.setFromCamera(new THREE.Vector2(x / innerWidth * 2 - 1, 1 - y / innerHeight * 2), cam); { const c = ray.ray.intersectPlane(cushion, new THREE.Vector3()), i = c ? MEET.seats.findIndex(q => Math.hypot(q[0] - c.x, q[1] - c.z) < .7) : -1; if (i >= 0 && !view.all) { sitAt(i); return; } const u = c && !view.all && suiteAt(c.x, c.z), q = u && u.seats.find(q => Math.hypot(q[0] - c.x, q[1] - c.z) < .6); if (q) { const f = guests.find(g => { const [a, b] = end(g); return Math.hypot(a - q[0], b - q[1]) < 1; }); if (f) toast(`そこは、${san(f.d.name)}の席です`); else { closeTalk(); goal = null; go(me, q[0], q[1]); } return; } const s = c && !view.all && SEATS.map(s => [Math.hypot(s.x - c.x, s.z - c.z), s]).filter(([d, s]) => d < (s.hop ? .85 : .6)).sort((a, b) => a[0] - b[0])[0]; if (s) { sitOn(s[1]); return; } } if (stageOf.taps.some(f => f(ray)) || stageOf.onTap?.(ray)) return; const p = ray.ray.intersectPlane(ground, new THREE.Vector3()); if (!p || p.x < WORLD.x0 || p.x > WORLD.x1 || p.z < WORLD.z0 || p.z > WORLD.z1) return;
    closeTalk(); goal = null; if (go(me, p.x, p.z) && me.path.length) { const e = me.path[me.path.length - 1]; mark.position.x = e[0]; mark.position.z = e[1]; mark.visible = true; }
  }

  /* ---- 席の一覧：作戦会議室にいるときだけ、ボタンが出る ---- */
  const seatBtn = $('#seat-btn'), dlSeat = $('#dl-seat');
  let drawn = ''; // 変わったときだけ描き直す（押している途中で作り直すと、押せなくなるため）
  function drawSeats() {
    const key = MEET.seats.map((q, i) => sat(me) === q ? 'me' : holder(i)?.d.name ?? '').join('|'); if (key === drawn) return; drawn = key;
    $('#st-list').replaceChildren(...MEET.seats.map((q, i) => { const f = holder(i), mine = sat(me) === q, b = document.createElement('button'), n = document.createElement('b'), t = document.createElement('small'); b.type = 'button'; n.textContent = i + 1; t.textContent = mine ? 'あなた' : f?.d.name ?? ''; b.append(n, t); b.disabled = !!f; b.setAttribute('aria-pressed', mine); b.setAttribute('aria-label', `${i + 1}番　${mine ? 'あなたの席' : f ? san(f.d.name) : 'あいています'}`); const k = .1, [x, z] = [(q[0] - MEET.at[0]) / 11.7, (q[1] - MEET.at[1]) / 6.6]; b.style.left = (x * (1 - k) + 1) * 50 + '%'; b.style.top = (z * (1 - k) + 1) * 50 + '%'; b.onclick = () => { if (sitAt(i)) dlSeat.close(); }; return b; }));
  }
  $('#dl-seat [data-close]').onclick = () => dlSeat.close();
  seatBtn.onclick = () => { drawSeats(); dlSeat.showModal(); };
  setInterval(() => { const on = HFS && !picking && !acting && inMeet(P(me).x, P(me).z); if (seatBtn.hidden === on) seatBtn.hidden = !on; if (dlSeat.open) drawSeats(); }, 700);

  /* ---- 毎フレーム ---- */
  function step(f, dt) {
    if (f.run && !f.path.length) f.run = false; f.t += f.run ? dt * 1.9 : dt; if (f === me && napping && (keys.size || (f.path.length && f.path !== napPath))) { window.__office.setNap(false); window.officeChat?.wake?.(); } // 動いたら、目をさます
    let pose = 'idle'; const p = P(f), dn = !f.guest && !(f.path.length && SEATS.some(s => s.hop === f.path[0])) && ((f === me && keys.size && !talk) || (!f.path.length && !chairOf(f))) && downOf(f); if (dn) f.path = [dn]; // ソファから、まず床へおりる
    const hs = f.path.length ? chairAt(...f.path[0]) ?? SEATS.find(s => s.hop === f.path[0]) : null, air = hs?.hop && hs; f.air = air ? Math.min(1, Math.hypot(p.x - air.hop[0], p.z - air.hop[1]) / Math.hypot(air.x - air.hop[0], air.z - air.hop[1])) : 0; if (air) f.seatH = air.h;
    if (f === me && keys.size && !talk && !air) {
      let x = 0, z = 0; for (const k of keys) { x += MOVE[k][0]; z += MOVE[k][1]; }
      if (x || z) { f.path = []; goal = null; f.emote = null; view.all && (view.all = false, showAll()); const a = Math.atan2(x, z) + view.yaw, v = 5 * dt, nx = p.x + Math.sin(a) * v, nz = p.z + Math.cos(a) * v; f.face = a; pose = 'walk'; if (!Nav.hit(nx, p.z) && !closed(nx, p.z)) p.x = nx; if (!Nav.hit(p.x, nz) && !closed(p.x, nz)) p.z = nz; }
    } else if (f.path.length) {
      const [x, z] = f.path[0], dx = x - p.x, dz = z - p.z, d = Math.hypot(dx, dz), v = (air ? 2.6 : f === me ? (f.run ? 10.5 : 5) : f.mode === 'meet' ? 5.2 : f.speed) * dt; pose = 'walk'; f.emote = null;
      if (d <= v) { p.x = x; p.z = z; f.path.shift(); if (!f.path.length) { f.run = false; if (f.mode === 'meet' && f !== me) { turn(f, P(me).x, P(me).z); emote(f, 'cheer', 1.8); } else if (sat(f)) { turn(f, ...MEET.at); if (f === me && chosen >= 0 && sat(me) === MEET.seats[chosen]) toast(`🪑 ${chosen + 1}番の席に着きました`); if (f === me) chosen = -1; } else if (perch(f)) f.face = perch(f)[2]; else if (f.mode === 'home' && f !== me) f.face = 0; } } else { p.x += dx / d * v; p.z += dz / d * v; f.face = Math.atan2(dx, dz); }
    } else if ((f === me && napping) || f.st === 'rest') pose = 'nap';
    else if ((f !== me && f.mode === 'home' && f !== talk && seat(f)) || (f === me && working) || f.st === 'work' || perch(f)?.[3]) pose = 'work';
    if (f.slide > 0) { f.slide -= dt; pose = 'walk'; }
    if (f.emoteT > 0 && pose !== 'walk') { pose = f.emote ?? pose; if ((f.emoteT -= dt) <= 0) { f.emote = null; if (f === me && !buddy && !talk) f.face = seatFace(f) ?? f.face; } }
    let q = (f.face - f.root.rotation.y) % 6.28318; if (q > Math.PI) q -= 6.28318; if (q < -Math.PI) q += 6.28318; f.root.rotation.y += q * Math.min(1, dt * 11);
    const ch = pose !== 'walk' && !f.cast && !f.path.length && chairOf(f); if (ch && !f.seatT && !f.guest && !f.emote) f.face = ch.ry; f.seatH = ch ? ch.h : air ? air.h : .3;
    f.seatT = pose !== 'walk' && !f.cast && (ch || (inMeet(p.x, p.z) ? sat(f) : perch(f))) ? (f.seatT || (ch?.hop ? .3 : 0)) + dt : 0;
    f.bt = (f.bt ?? 0) + dt; animate(f, f.big && f.emoteT > 0 && pose === f.emote ? pose + '!' : pose, f.t, dt);
  }
  function label(f, dt) {
    if (f.bubT > 0) f.bubT -= dt; V.set(P(f).x, f.height + .25 + f.lean.position.y, P(f).z); const d = V.distanceTo(cam.position); V.project(cam);
    const near = dist(f, me) < (sat(me) ? (small ? 8 : 24) : small ? 5 : 8), on = V.z < 1 && Math.abs(V.x) < 1.05 && Math.abs(V.y) < 1.05 && !view.all && (near || f.bubT > 0 || f === me);
    f.el.style.display = on ? '' : 'none'; if (!on) return; if (f.guest) { const nm = sat(me) && inMeet(P(f).x, P(f).z) ? f.d.name : f.nm; if (f.el.children[1].textContent !== nm) f.el.children[1].textContent = nm; } // 円卓では名札が重ならないよう、名前だけにする
    f.bub.hidden = f.bubT <= 0;
    if (f.bubT > 0 && f.bub.className) { // となりの吹き出しと重ならないように、左右へよける
      const x = (V.x + 1) / 2 * innerWidth, y = (1 - V.y) / 2 * innerHeight, w = f.bub.offsetWidth; f.sx = x; f.sy = y; f.said = T; let o = 0;
      for (const g of [me, ...guests]) if (g !== f && g.bubT > 0 && g.bub.className && T - (g.said ?? -9) < .2 && Math.abs(g.sy - y) < 110) { const gap = (w + g.bub.offsetWidth) / 2 + 10 - Math.abs(g.sx - x); if (gap > 0) o += (x < g.sx || (x === g.sx && f === me) ? -1 : 1) * gap / 2; }
      const lim = Math.max(0, w / 2 - 24), m = Math.max(w / 2 + 8 - x, Math.min(innerWidth - 8 - w / 2 - x, Math.max(-lim, Math.min(lim, o)))); f.shift = (f.shift ?? m) + (m - (f.shift ?? m)) * Math.min(1, dt * 10); f.bub.style.setProperty('--s', f.shift.toFixed(1) + 'px');
    } else f.shift = undefined;
    f.el.style.transform = `translate(${((V.x + 1) / 2 * innerWidth).toFixed(1)}px,${Math.max((1 - V.y) / 2 * innerHeight, f.bubT > 0 && f.bub.className ? f.el.offsetHeight + (small ? 8 : 70) : 0).toFixed(1)}px) translate(-50%,-100%)`; f.el.style.zIndex = 1000 - d * 8 | 0;
  }


  /* ---- ビデオ通話：部屋ごとに HARUKA TALK の参加URLを1本つなぐ ---- */
  const TALK_ORIGIN = 'https://example.invalid', TALK_NEW = 'https://example.invalid', callBox = $('#room-call'); let callZone = null, callWith = null, links = {};
  // 参加URLの形だけ通し、#host= など後ろに付いたものは捨てる（主催者の鍵を残さない）
  const cleanLink = s => { try { const u = new URL(String(s).trim()); return [TALK_ORIGIN, TALK_NEW].includes(u.origin) && /^\/(r\/[0-9a-f]{32}|[a-z]{3}-[a-z]{4}-[a-z]{3})$/.test(u.pathname) ? u.origin + u.pathname : ''; } catch { return ''; } };
  try { for (const [k, v] of Object.entries(JSON.parse(store.get('calls')) ?? {})) if (cleanLink(v)) links[k] = cleanLink(v); } catch { /* 読めなければ未設定 */ }
  const zoneNow = () => ZONES.find(z => z.id === window.officeTalk?.zoneAt(P(me).x, P(me).z)) ?? ZONES.map(z => [Math.hypot(z.view[0] - P(me).x, z.view[1] - P(me).z), z]).sort((a, b) => a[0] - b[0])[0][1];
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
    const s = summon(text, sel); if (!s) { toast(text.trim() ? `「${text.trim().slice(0, 12)}」はまだ作れません。近い動物の名前で試してください${HFS ? '。「ひーくんにお願い」もできます' : ''}` : '動物の名前を入れてください'); return; }
    sel = s; $('#m-animal').value = text; drawMake(); redoll(); doll.emoteT = 1.6; spin = spinV = 0; toast(`${s.kind}ができました！名前を付けてください。色や服も変えられます`);
  };
  $('#m-call').onclick = () => callAnimal($('#m-animal').value); $('#m-animal').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); if (!e.isComposing) callAnimal(e.target.value); } };
  $('#m-ideas').innerHTML = ['パンダ', 'うさぎ', '猫', '虎', '豚', '恐竜'].map(x => `<button type="button">${x}</button>`).join(''); $('#m-ideas').onclick = e => { const b = e.target.closest('button'); if (b) callAnimal(b.textContent); };
  $('#m-rand').onclick = () => { sel.kind = ''; randSel(sel); drawMake(); redoll(); };
  function openMake(fresh) { const m = fresh !== true && Made.all().find(x => x.id === folk[cur].d.id); editId = m?.id ?? null; sel = m ? { ...m.sel } : newSel(); making = true; spin = spinV = 0; $('#m-animal').value = sel.kind; document.body.classList.add('making'); mk.hidden = false; $('#m-edit').hidden = false; $('#m-done').hidden = true; folk.forEach(f => f.root.visible = false); drawMake(); redoll(); }
  function closeMake() { if (!making) return; making = false; document.body.classList.remove('making'); mk.hidden = true; folk.forEach(f => f.root.visible = true); stage.remove(doll.root); }
  $('#p-make').onclick = () => openMake(); $('#p-prompt').onclick = () => { openMake(true); $('#m-animal').focus(); }; $('#m-x').onclick = closeMake; $('#m-back').onclick = () => { $('#m-edit').hidden = false; $('#m-done').hidden = true; };
  $('#m-form').onsubmit = e => {
    e.preventDefault(); sel = cleanSel(sel); if (!sel.name) { toast('キャラの名前を入れてください'); $('#m-name').focus(); return; }
    editId = Made.put(sel, editId); if (!editId) { toast('このブラウザでは保存できませんでした'); return; } store.set('me', editId); doll.emote = 'cheer'; doll.emoteT = 5; if (HFS) { restart(); return; }
    $('#m-text').value = `${user ? user.call + 'です！\n' : ''}オリジナルのキャラを作りました！\n名前は「${sel.name}」です。\n\n${toCode(sel)}`; $('#m-edit').hidden = true; $('#m-done').hidden = false;
  };
  $('#m-copy').onclick = async () => { try { await navigator.clipboard.writeText($('#m-text').value); toast('コピーしました'); } catch { $('#m-text').select(); toast('文章を選びました。長押しか ⌘C でコピーしてください'); } };
  const restart = () => { store.set('skip', '1'); history.replaceState(null, '', location.pathname); location.reload(); }; $('#m-enter').onclick = restart;
  $('#code-form').onsubmit = e => { e.preventDefault(); const s = fromCode($('#code-in').value); if (!s?.name) { toast('コードを読み取れませんでした。文章を全部貼り付けてください'); return; } if (Made.put(s)) restart(); else toast('このブラウザでは保存できませんでした'); };
  const slot = i => i / folk.length * Math.PI * 2;
  function openPick() {
    if (picking) return; closeTalk(); hideList(); hideCast(); hideCall(); keys.clear(); me.path = []; goal = null; picking = true; document.body.classList.add('picking'); pickUI.hidden = false; $('#pick-done').hidden = true; $('#pick-main').hidden = false;
    document.body.classList.toggle('must', must); window.__office?.onPick?.(); folk.forEach(f => { f.root.visible = true; }); saved = folk.map(f => [P(f).x, P(f).z, f.root.rotation.y]); folk.forEach(f => { stage.add(f.root); f.emote = null; });
    cur = me.i; ringA = -slot(cur); choose(cur);
  }
  function closePick() {
    if (!picking) return; closeMake(); picking = false; document.body.classList.remove('picking'); pickUI.hidden = true;
    folk.forEach((f, i) => { scene.add(f.root); f.root.position.set(saved[i][0], 0, saved[i][1]); f.root.rotation.y = saved[i][2]; f.root.scale.setScalar(.62 + f.d.cm / 190); f.emote = null; });
    if (location.hash === '#choose') history.replaceState(null, '', location.pathname);
  }
  /* だれが、どのキャラを使っているか（HFS の中だけ）。重ならないように、選ぶ画面に名前を出す。自作のキャラは本人だけのものなので、ここには出さない */
  /** その人のキャラの顔。まだ選んでいなければ空。自分で作ったキャラは、はじめて見るときに撮って覚える */
  const faceOf = p => { if (!p?.char) return ''; if (!p.code) return `img/${/^\d\d$/.test(p.char) ? p.char : '26'}.png`; if (!shots.has(p.code)) shoot([[p.code, look(p.char, p.code)]]); return shots.get(p.code); };
  let users = [], must = false; const usersOf = id => users.filter(u => !u.code && u.char === id), othersOf = id => usersOf(id).filter(u => !u.me), names = l => l.slice(0, 3).map(u => san(u.name)).join('・') + (l.length > 3 ? ` ほか${l.length - 3}人` : '');
  function drawOwn() {
    const d = folk[cur].d, l = othersOf(d.id), mine_ = usersOf(d.id).some(u => u.me), p = $('#p-own'); p.hidden = false; p.className = l.length ? 'used' : 'free';
    p.textContent = l.length ? `👤 ${names(l)}が使っています${mine_ ? '（あなたも同じキャラです）' : ''}` : d.made ? '✨ あなたが作ったキャラです' : mine_ ? '🟢 あなたのキャラです' : '🟢 まだだれも使っていません';
    $('#p-quick').textContent = l.length && !mine_ ? '同じキャラで入る' : 'このキャラで入る'; $('#p-quick').classList.toggle('same', l.length > 0 && !mine_);
  }
  function setUsers(l) { users = l; for (const b of $('#strip').children) { const o = usersOf(b.dataset.id); b.querySelector('small')?.remove(); if (!o.length) continue; const s = document.createElement('small'); s.textContent = o.some(u => u.me) ? 'あなた' : o[0].name + (o.length > 1 ? `+${o.length - 1}` : ''); b.append(s); } if (picking) drawOwn(); }
  const nextFree = i => { for (let k = 1; k <= folk.length; k++) { const n = (i + k) % folk.length; if (!folk[n].d.made && !usersOf(folk[n].d.id).length) return n; } return -1; };
  $('#p-free').onclick = () => { const n = nextFree(cur); if (n < 0) toast('いまは、どのキャラもだれかが使っています。文章で作るか、ひーくんにお願いしてください'); else choose(n); };
  /* 前に選んだキャラで、そのまま入る。覚えているのはサーバー（別の端末で開いても同じ）。はじめての人だけ、選ぶ画面を開く */
  function keep(mine) {
    const skip = store.get('skip'), had = store.get('me'), by = store.get('kept'), off = mine.id === 'offline'; store.set('skip', ''); if (!off) store.set('kept', mine.id);
    if (picking) return; const local = folk.find(f => f.d.id === had), first = () => { must = true; openPick(); const n = nextFree(folk.length - 1); if (n >= 0) choose(n); };
    if (off) { if (!local) first(); return; } if (local && (skip || !by || (by === mine.id && !mine.char))) return; // 作った直後・この仕組みになって最初の1回は、この端末で選んであるものを使う
    if (!mine.char) return first();
    if (mine.code) { const s = fromCode(mine.code); if (!s) return first(); const m = Made.all().find(x => toCode(x.sel) === toCode(s)), id = m?.id ?? Made.put(s); if (!id) return first(); store.set('me', id); if (!folk.some(f => f.d.id === id)) return restart(); return become(folk.find(f => f.d.id === id), true); }
    const f = folk.find(f => f.d.id === mine.char && !f.d.made); if (!f) return first(); store.set('me', f.d.id); become(f, true);
  }
  function choose(i) {
    cur = (i + folk.length) % folk.length; const f = folk[cur], d = f.d, own = !HFS && cast.find(m => m.ok && m.pick === d.id); spin = spinV = 0; emote(f, 'wave', 1.8);
    $('#p-name').textContent = d.name; $('#p-role').textContent = `${d.animal}・${d.role}`; $('#p-say').textContent = `「${d.phrase}」`; $('#p-facts').textContent = `性格 ${d.trait}　得意 ${d.skill}　持ちもの ${d.item}`;
    $('#p-make').textContent = d.made ? 'このキャラを直す' : '自分で作る'; $('#p-own').hidden = !own; $('#p-own').textContent = own ? `${san(own.name)}に決まっています` : ''; for (const k of [0, 1]) { const b = $('#wish-' + k); b.disabled = !!own; b.setAttribute('aria-pressed', wish[k] === d.id); } $('#p-quick').disabled = !!own; if (HFS) drawOwn();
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
  /* 重い端末のための自動調整：なめらかに動かない状態が続いたら、解像度 → 影の順に軽くする（見えているのに遅いときだけ） */
  let slow = 0, light = 0;
  function ease(ms) {
    if (light > 2 || document.hidden || !document.hasFocus() || acting) { slow = 0; return; } slow = Math.max(0, slow + (ms > 42 ? Math.min(ms, 200) : -ms * 1.5)); if (slow < 4000) return; slow = 0; light++;
    if (light < 3) { renderer.setPixelRatio(Math.min(renderer.getPixelRatio(), light === 1 ? 1.2 : .9)); fit(); } else { sun.castShadow = false; }
  }
  function frame(now) {
    if (!document.hasFocus() && now - last < 62) { requestAnimationFrame(frame); return; } // 通話など別の画面を使っているあいだは、描く回数を減らしてPCを軽くする
    if (!picking) ease(now - last); const dt = Math.min(.1, (now - last) / 1000); last = now; T += dt;
    if (picking) { pickFrame(dt); requestAnimationFrame(frame); return; }
    for (const f of folk) { f.root.visible = !gone(f) || !!f.cast; if (f.cast) continue; think(f, dt); step(f, dt); apart(f, dt); } for (const f of guests) step(f, dt);
    care(dt); if (HFS) settle(dt); if (goal && closed(P(goal).x, P(goal).z)) goal = null;
    if (goal) { if (dist(goal, me) < 1.75) openTalk(goal); else if (!me.path.length || (T % 1 < dt && goal.path.length)) { if (!walkTo(goal) || (!goal.path.length && dist(goal, me) < 2.9 && me.path.length < 2 && Math.hypot(me.path[0][0] - P(me).x, me.path[0][1] - P(me).z) < .3)) { dist(goal, me) < 3.2 ? openTalk(goal) : goal = null; } } }
    if (talk && dist(talk, me) > 4.5) closeTalk();
    const s = folk[9], w = folk[22]; office.drone.position.set(13 + Math.sin(T * .7) * 2.2, 3.4 + Math.sin(T * 1.9) * .3, 21.4 + Math.cos(T * .7) * 1.6); office.drone.rotation.set(Math.cos(T * .7) * .12, T * .7 + 1.57, 0); office.props.forEach((p, i) => p.rotation.y = T * 34 * (i % 2 ? 1 : -1)); if (s !== me && !s.path.length && !s.emote && s.mode === 'home' && s !== talk) turn(s, office.drone.position.x, office.drone.position.z);
    const rx = P(w).x + Math.sin(w.root.rotation.y + 1.9) * 1.05, rz = P(w).z + Math.cos(w.root.rotation.y + 1.9) * 1.05; office.robot.position.x += (rx - office.robot.position.x) * Math.min(1, dt * 4); office.robot.position.z += (rz - office.robot.position.z) * Math.min(1, dt * 4); office.robot.position.y = Math.abs(Math.sin(T * 3)) * .08; office.robot.rotation.y = w.root.rotation.y;
    office.clouds.forEach((c, i) => { c.position.x += dt * (.25 + i * .05); if (c.position.x > 68) c.position.x = -68; });
    if (mark.visible) { mark.scale.setScalar(1 + Math.sin(T * 8) * .12); if (!me.path.length) mark.visible = false; }
    stageOf.onFrame?.(dt); camera(dt); const R = view.all ? 58 : view.was ? 28 : 24, sc = sun.shadow.camera; if (sc.right !== R) { sc.left = sc.bottom = -R; sc.right = sc.top = R; sc.updateProjectionMatrix(); }
    sun.target.position.copy(view.at); sun.position.set(view.at.x - 14, 32, view.at.z + 17);
    stageOf.now = now; for (const f of stageOf.ticks) f(dt); renderer.render(scene, cam); for (const f of folk) gone(f) && !f.cast ? f.el.style.display = 'none' : label(f, dt); for (const f of guests) label(f, dt);
    const nr = !talk && !goal && !view.all && !acting && nearest(); $('#hint').hidden = !nr; if (nr) $('#hint-n').textContent = nr.d.name;
    requestAnimationFrame(frame);
  }
  $('#hint').onclick = () => { const f = nearest(); if (f) openTalk(f); };
  residents(); turn(me, P(me).x, 99); requestAnimationFrame(frame); $('#load').remove(); setTimeout(() => { say(me, me.d.phrase, 4); emote(me, 'wave', 3); }, 700);
  /* HFS の中で開いたとき（/office/）：ログイン中の人の名前とニックネームを、最初から入れておく */
  if (window.HFS_OFFICE) {
    document.body.classList.add('hfs');
    fetch('/auth/me', { credentials: 'same-origin' }).then(r => { if (r.status === 401) { location.href = '/login.html?next=' + encodeURIComponent('/office/'); return null; } return r.ok ? r.json() : Promise.reject(new Error('me')); }).then(u => {
      if (!u) return; const full = String(u.full_name ?? '').trim(), nick = String(u.nickname ?? '').trim(); user = { full, nick, call: nick || full }; window.officeUser = user;
      $('#p-user').hidden = false; $('#p-user').textContent = `名前　${full || '未登録'}　／　ニックネーム　${nick || '未登録'}`; if (!$('#p-me').value) $('#p-me').value = user.call;
      if (/ひーくん|さとる|聖/.test(nick + full)) for (const m of cast) if (m.name === 'ひーくん本人') m.ok = false;
      if (picking) choose(cur); drawCast(); mine();
    }).catch(() => { $('#p-user').hidden = false; $('#p-user').textContent = '名前を読み込めませんでした。下の欄に入れてください'; });
    $('#p-quick').onclick = () => { const f = folk[cur]; must = false; closePick(); if (f === me) { store.set('me', f.d.id); emote(f, 'cheer', 1.6); } else become(f); };
  }
  const byHash = () => location.hash === '#choose' && openPick(); addEventListener('hashchange', byHash); if (window.HFS_OFFICE) byHash(); else { const skip = store.get('skip'); store.set('skip', ''); if (!skip && !store.get('me')) openPick(); else byHash(); }
  /* 招待のURLで来たとき：その場所のとなりに着く。円卓なら近い席、鍵つきの部屋なら入口から（ロック中はノック） */
  const placeName = () => { const { x, z } = P(me); return suiteAt(x, z)?.name ?? (z > 16.5 ? (Math.hypot(x + 14, z - 21.4) < 7 ? 'みんなの木' : x > 7 && x < 20 ? 'ドローン広場' : '庭') : Math.hypot(x - 9.2, z - 11.5) < 4.5 ? '作品スクリーンの前' : zoneNow().name); };
  function arrive(x, z) {
    closeTalk(); goal = null; view.all = false; showAll(); const su = suiteAt(x, z); if (su) return enterSuite(su) ? 'walk' : 'door'; const no = closed(x, z); if (no) { door(no); return 'door'; }
    const put = (a, b) => { P(me).x = a; P(me).z = b; me.path = []; view.at.set(a, .7, b); }, busy = (a, b, r) => everyone().some(f => f !== me && Math.hypot(P(f).x - a, P(f).z - b) < r);
    if (inMeet(x, z)) { const q = MEET.seats.filter(q => !busy(...q, 1.2)).sort((a, b) => Math.hypot(a[0] - x, a[1] - z) - Math.hypot(b[0] - x, b[1] - z))[0]; if (q) { put(...q); turn(me, ...MEET.at); return 'here'; } }
    const from = Nav.pos(Nav.free(Nav.cell(x, z))); let spot = from;
    out: for (const r of [2, 2.4, 3, 3.6]) for (let i = 0; i < 12; i++) { const a = x + Math.sin(i * .524) * r, b = z + Math.cos(i * .524) * r; if (Nav.hit(a, b, .45) || closed(a, b) || busy(a, b, APART) || !Nav.clear(from, [a, b])) continue; spot = [a, b]; break out; }
    put(...spot); turn(me, x, z); emote(me, 'wave', 2.4); return 'here';
  }
  window.__office = { spot: id => { const f = guests.find(g => g.guest === id); return f ? [P(f).x, P(f).z] : null; }, faceOf, running: () => !!me.run, arrive, placeName, occ: id => occ(id).map(g => g.guest), suiteEnd: () => suiteAt(...end(me))?.id ?? null, still: () => !me.path.length && !keys.size, step: (x, z) => { goal = null; return go(me, x, z); }, beside: () => { if (napping || talk || goal || view.all || acting || me.path.length) return null; const f = guests.filter(g => !g.path.length && dist(g, me) < 2.3 && !closed(P(g).x, P(g).z)).sort((a, b) => dist(a, me) - dist(b, me))[0]; return f?.guest ?? null; },
    pat: id => { const f = guests.find(g => g.guest === id); if (!f) return; turn(me, P(f).x, P(f).z); emote(me, 'pat', 1.5); say(me, 'とんとん', 2.4); setTimeout(() => { emote(f, 'jolt', 1.3); f.bt = 0; }, 450); }, patted: id => { const f = guests.find(g => g.guest === id); if (f) { turn(f, P(me).x, P(me).z); emote(f, 'pat', 1.7); say(f, '👋 とんとん', 5); } emote(me, 'jolt', 1.4); me.bt = 0; if (f && !me.path.length) setTimeout(() => { if (!me.path.length) turn(me, P(f).x, P(f).z); }, 900); },
    sitOn, sitNear, nearChair, chairBox, seated, chair: () => SEATS.indexOf(chairOf(me)), sitAt, seatAt: () => MEET.seats.indexOf(sat(me)), holder: i => holder(i)?.d.name ?? '', keep, setUsers, onPick: null, restart, care, came, stage: stageOf, talkOrigin: TALK_ORIGIN, gifts, photos, goZone, setGuests, guests, toast, picking: () => picking, visitGuest: id => { const f = guests.find(g => g.guest === id); if (f) visit(f); },
    napping: () => napping, setNap: v => { napping = !!v; me.el.classList.toggle('nap', napping); if (napping) { closeTalk(); goal = null; keys.clear(); napPath = me.path; me.emoteT = 0; } },
    working: () => working, hush: () => working || hush, setHush: v => { hush = !!v; }, setWorking: v => { working = !!v; if (working) { closeTalk(); goal = null; view.all = false; showAll(); if (P(me).x < 28) go(me, ...me.d.home); } }, draw, deck: DECK, statusOf: id => guests.find(g => g.guest === id)?.st ?? '',
    speak: (id, s, hush) => { const f = id ? guests.find(g => g.guest === id) : me; if (f) speak(f, s, hush); }, far: id => { const f = guests.find(g => g.guest === id); return f ? dist(f, me) : Infinity; }, nearby: r => guests.filter(g => dist(g, me) <= r).map(g => g.guest), face: id => { const f = guests.find(g => g.guest === id); if (f && !me.path.length) turn(me, P(f).x, P(f).z); }, shut: setShut, buddy: (id, step) => { buddy = guests.find(g => g.guest === id) ?? null; if (buddy && step) beside(buddy); },
    say: (id, s) => { const f = id ? guests.find(g => g.guest === id) : me; if (f) say(f, s.length > 24 ? s.slice(0, 24) + '…' : s, 5); },
    state: () => { const m = me.d.made && Made.all().find(x => x.id === me.d.id); const e = me.path.length ? me.path[me.path.length - 1] : [P(me).x, P(me).z]; return { char: me.d.id, code: m ? toCode(m.sel) : '', x: me.cast?.x ?? e[0], z: me.cast?.z ?? e[1], face: me.face, emote: me.emoteT > 0 ? me.emote : null }; },
    openPick, folk, view, light: () => light, info: () => renderer.info.render, visit: id => visit(folk.find(f => f.d.id === id)), pos: () => [P(me).x, P(me).z], talking: () => talk?.d.name ?? null, gather, setSky: s => { sky = s; paint(); } };
})();
