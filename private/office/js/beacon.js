/* この指とまれ：会議をひらいている部屋に、大きな指のオブジェを立てる。オブジェか札を押すと、そのまま HARUKA TALK に入れる。HFS の中（/office/）だけ */
(() => {
  const Q = window.officeChat, O = window.__office, L = window.officePlay; if (!Q || !O || !L) return;
  const $ = s => document.querySelector(s), X = O.stage, { scene, mat } = X, calm = matchMedia('(prefers-reduced-motion:reduce)').matches, layer = $('#beacons'), name = id => Q.san(Q.nameOf(id));
  const el = (t, c, s) => { const e = document.createElement(t); if (c) e.className = c; if (s != null) e.textContent = s; return e; };
  const elastic = k => k <= 0 ? 0 : k >= 1 ? 1 : Math.pow(2, -10 * k) * Math.sin((k * 10 - .75) * 2.0944) + 1, V = new THREE.Vector3(), up = new Map(); let first = true;

  /* ---- 指のオブジェ ---- */
  const BASE = 1.95;   // 机の上に立つ高さ。カメラが近くても、指の先まで画面に入る
  const skin = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .75, emissive: 0xffa51f, emissiveIntensity: .22 });
  const beamTex = (() => { const c = document.createElement('canvas'); c.width = 4; c.height = 128; const x = c.getContext('2d'), g = x.createLinearGradient(0, 0, 0, 128); g.addColorStop(0, 'rgba(255,255,255,0)'); g.addColorStop(1, 'rgba(255,255,255,.85)'); x.fillStyle = g; x.fillRect(0, 0, 4, 128); return new THREE.CanvasTexture(c); })();
  function build(zone) {
    const g = new THREE.Group(), hand = new THREE.Group(), b = new Bag(), Y = 0xffcb1f, D = 0xf2b20c, N = 0x1f8580;
    b.add(G.ball, Y, [0, 0, 0], [0, 0, 0], [.62, .56, .44]).add(new THREE.CapsuleGeometry(.2, .95, 8, 18), Y, [-.24, .86, 0]).add(G.ball, 0xffe07a, [-.24, 1.36, .1], [0, 0, 0], [.12, .14, .1]); // こぶしと、立てた人さし指
    for (let i = 0; i < 3; i++) b.add(G.ball, D, [.06 + i * .23, .2 - i * .05, .3], [0, 0, 0], [.16, .25, .2]); b.add(new THREE.CapsuleGeometry(.14, .4, 6, 14), D, [-.12, -.1, .45], [0, 0, 1.25]);
    b.add(G.cyl, 0xfffaf0, [0, -.62, 0], [0, 0, 0], [.42, .22, .36]).add(G.cyl, N, [0, -.86, 0], [0, 0, 0], [.46, .34, .4]); hand.add(b.mesh(skin)); hand.scale.setScalar(1.25); hand.position.y = BASE; g.add(hand);
    const beam = new THREE.Mesh(new THREE.CylinderGeometry(1.2, 1.5, 9, 40, 1, true), new THREE.MeshBasicMaterial({ map: beamTex, color: 0xffcb1f, transparent: true, opacity: .4, side: THREE.DoubleSide, depthWrite: false, fog: false })); beam.position.y = 4.5; g.add(beam);
    const rings = [0, 1].map(() => { const r = new THREE.Mesh(new THREE.RingGeometry(.9, 1, 56), new THREE.MeshBasicMaterial({ color: 0xffcb1f, transparent: true, side: THREE.DoubleSide, depthWrite: false })); r.rotation.x = -Math.PI / 2; r.position.y = .08; g.add(r); return r; });
    const s = new Bag(); for (let i = 0; i < 6; i++) s.add(STAR, i % 2 ? 0xfff3b0 : 0xff97aa, [Math.sin(i * 1.047) * 1.5, Math.sin(i * 2.1) * .35, Math.cos(i * 1.047) * 1.5], [0, i * 1.047, 0], .17); const stars = s.mesh(mat); stars.position.y = 2.3; g.add(stars);
    const su = SUITES.find(r => r.id === zone), at = su ? [su.cx, su.z] : ZONES.find(z => z.id === zone).at, k = su ? .6 : 1; g.scale.setScalar(k); g.position.set(at[0], 0, at[1]); scene.add(g); return { g, hand, beam, rings, stars, k, t: 0 };
  }
  function drop(o) { scene.remove(o.g); o.g.traverse(m => { m.geometry?.dispose(); if (m.material && m.material !== skin && m.material !== mat) m.material.dispose(); }); o.tag.remove(); }

  /* ---- 札：画面の外にあるときは、端に寄せて小さく出す ---- */
  function paint(o) {
    const c = o.c, ids = Object.keys(c.who).filter(i => c.who[i] === 'join'), all = c.open ? ids : [...new Set([c.from, ...ids])], me = c.who[Q.me()] === 'join' || (!c.open && c.from === Q.me()), key = JSON.stringify([c.note, !!c.url, c.shut, all, me]); if (c.url) o.tag.href = c.url; else o.tag.removeAttribute('href'); if (key === o.key) return; // 入場券はときどき変わるので、行き先だけ差しかえる
    o.key = key; o.me = me;
    const names = all.length > 3 ? `${all.slice(0, 2).map(name).join('・')}ほか${all.length - 2}人` : all.map(name).join('・');
    o.tag.replaceChildren(el('i', '', c.shut ? '🔐' : '☝️'), el('b', '', c.shut ? 'ロック中' : me ? '参加中' : c.open ? 'だれでもどうぞ！' : 'ビデオ通話に誘われています'), el('span', 'bc-note', c.note ? `「${c.note}」` : ''), el('span', 'bc-who', all.length ? `${names}が参加中` : 'いちばんのりで待ってみませんか？'), el('span', 'bc-far', c.shut ? `${c.room}・ロック中` : me ? `${c.room}・${all.length}人で参加中` : `${c.room}・${c.open ? 'だれでもどうぞ！' : '会議中'}${all.length ? ` ${all.length}人` : ''}`), el('em', '', c.shut ? '押してノック' : me ? 'もう一度ひらく' : c.url ? '押して参加' : '押して集まる'));
    o.tag.className = (c.shut ? 'shut' : '') + (me ? ' in' : ''); o.tag.setAttribute('aria-label', `${c.room}。${c.shut ? 'ロック中です。押すとノックできます' : `${all.length ? `${names}が参加中。` : ''}押すと参加します`}`); 
  }
  // 通話は、押したその場で開く（あとから開くと、ブラウザに止められる）。札はリンクなので、そのまま開く
  function enter(o, open) {
    const c = o.c; if (c.shut) { window.officeTalk?.door(c.zone); return; }
    if (open && c.url) window.open(c.url, '_blank', 'noopener'); O.goZone(c.zone); if (!o.me) L.join(c); else L.again(c); if (!c.url) O.toast(`${c.room}に集まりましょう！`);
  }
  function set(list) {
    for (const [id, o] of up) if (!list.some(c => c.id === id)) { drop(o); up.delete(id); }
    for (const c of list) {
      let o = up.get(c.id); if (!o) { o = { ...build(c.zone), tag: el('a') }; o.tag.target = '_blank'; o.tag.rel = 'noopener'; o.tag.setAttribute('role', 'button'); o.tag.tabIndex = 0; o.tag.onclick = e => { e.stopPropagation(); enter(up.get(c.id), false); }; o.tag.onkeydown = e => { if (!o.tag.href && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); enter(o, false); } e.stopPropagation(); };
        layer.append(o.tag); up.set(c.id, o); if (first || calm) o.t = 9; else if (c.open && c.from !== Q.me()) O.toast(`☝️ ${name(c.from)}が${c.room}で、みんなをビデオ通話に誘っています`); }
      o.c = c; paint(o);
    } first = false;
  }
  function tick(dt) {
    const W = innerWidth, H = innerHeight, small = W < 820, top = up.size ? Math.max(small ? 74 : 84, ...['#day', '#mail', '#home-tip'].map(s => ($(s)?.getBoundingClientRect().bottom || 0) + 8)) : 0, /* 上に出ている知らせの下に置く */ bottom = H - (small ? 134 : 100); let row = 0;
    for (const o of up.values()) {
      o.t += dt; const k = elastic(o.t / 1.3); o.hand.scale.setScalar(1.25 * Math.max(.001, k)); const lock = !!o.c.shut; o.beam.visible = o.stars.visible = !lock; o.beam.material.opacity = .4 * Math.min(1, o.t / .5) * (calm ? 1 : .85 + Math.sin(o.t * 2.4) * .15);
      if (!calm) { o.hand.position.y = BASE + Math.abs(Math.sin(o.t * 2.2)) * .22; o.hand.rotation.y = Math.sin(o.t * 1.1) * .45; o.stars.rotation.y = o.t * .8; }
      o.rings.forEach((r, i) => { const p = calm ? .5 : (o.t * .45 + i * .5) % 1; r.scale.setScalar(1.2 + p * 3.2); r.material.opacity = lock ? 0 : (1 - p) * .8; });
      const p = o.g.position; V.set(p.x, 2.2, p.z); const s = X.project(V), w = o.tag.offsetWidth / 2 + 8, h = o.tag.offsetHeight, away = s.behind || s.x < 30 || s.x > W - 30 || s.y < 40 || s.y > bottom || Math.hypot(p.x - O.pos()[0], p.z - O.pos()[1]) > 15 || o.me; o.tag.classList.toggle('far', away); o.tag.style.visibility = o.me && !s.behind && s.x > 30 && s.x < W - 30 && s.y > 40 && s.y < bottom ? 'hidden' : ''; // 参加中で指が見えているときは、札でかくさない
      let x = s.behind ? W - s.x : s.x, y = s.behind ? bottom : s.y;
      if (away && !s.behind && s.y > 40 && s.y < bottom) { V.set(p.x, 4.1, p.z); y = X.project(V).y; } // 画面の中なら、指の上
      else if (!away) { V.set(p.x + 1, 2.2, p.z); const u = Math.abs(X.project(V).x - s.x); if (small) { V.set(p.x, .4, p.z); y = X.project(V).y + h + u * .8; } else { x += (x + u * 1.5 + w * 2 < W ? 1 : -1) * (u * 1.35 + w); y += h / 2; } } // 指をかくさないよう、横（スマホは下）に出す
      x = Math.max(w, Math.min(W - w, x)); y = Math.max(top + h, Math.min(bottom, y)); if (away) { for (const q of up.values()) if (q !== o && q.t0 === X.now && Math.abs(q.px - x) < 180 && Math.abs(q.py - y) < 46) y = q.py + 48; } o.px = x; o.py = y; o.t0 = X.now; row++;
      o.tag.style.transform = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px) translate(-50%,-100%)`;
    }
    layer.hidden = !row;
  }
  X.ticks.push(tick); X.taps.push(ray => { for (const o of up.values()) { V.set(o.g.position.x, (BASE + .5) * o.k, o.g.position.z); if (ray.ray.distanceToPoint(V) < 1.3 * o.k) { enter(o, true); return true; } } return false; });
  // 通話のタブに移っているあいだも、参加中だと知らせる（画面が裏でも 1 分に 1 回は動く）
  setInterval(() => { for (const o of up.values()) if (o.me && document.hidden) Q.api('/calls/' + o.c.id, { answer: 'here' }).catch(() => { /* 次の回に送り直す */ }); }, 45000);
  window.officeBeacon = { set, list: () => [...up.values()].map(o => ({ id: o.c.id, x: o.px, y: o.py, far: o.tag.classList.contains('far') })) };
})();
