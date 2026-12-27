/* クエストボードと、機能のスイッチ：HFS の中（/office/）だけ。困っていること・募集していることを板に貼り、気づいた人が手をあげる。
   達成した数や順位は出さない。使わなくなった機能は、最高管理者の画面（オフィスの設定）から閉じられる */
(() => {
  const Q = window.officeChat, O = window.__office; if (!Q || !O) return;
  const $ = s => document.querySelector(s), el = (t, c, s) => { const e = document.createElement(t); if (c) e.className = c; if (s != null) e.textContent = s; return e; };
  const X = O.stage, { scene, mat } = X, AT = [-4.7, 6.5], FONT = '"M PLUS Rounded 1c","Hiragino Maru Gothic ProN",sans-serif', W = 1024, H = 640;
  const name = id => Q.san(Q.nameOf(id)), KIND = { help: ['🙏', '困ってます', '手伝えそう！'], join: ['🙌', '募集中', '参加したい！'] }, state = q => q.done ? 'done' : q.helpers.length ? 'going' : q.kind;
  const EX = { help: ['このカットのつなぎ、見てほしいです', '素材の探し方を教えてください', '5分だけ相談にのってほしいです'], join: ['いっしょに作業する人、いませんか？', 'サムネの感想を聞かせてください', '勉強会をひらきたいです！'] };
  let list = null, root, face, lamp, ctx, tex, want = false, check = 0, glow = 0, kind = 'help';

  /* ---- 板 ---- */
  function build() {
    root = new THREE.Group(); const b = new Bag(), c = document.createElement('canvas'); c.width = W; c.height = H; ctx = c.getContext('2d'); tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
    for (const s of [-1, 1]) b.add(G.cyl, C.brown, [AT[0] + s * 1.3, .8, AT[1] - .1], [0, 0, 0], [.09, 1.6, .09]).add(G.box, C.brown, [AT[0] + s * 1.3, .05, AT[1]], [0, 0, 0], [.22, .1, .9]);
    b.add(G.box, C.brown, [AT[0], 1.75, AT[1] - .06], [-.3, 0, 0], [3.1, 2.02, .1]).add(G.box, 0xe5533d, [AT[0], 2.76, AT[1] - .37], [-.3, 0, 0], [3.4, .16, .3]);
    root.add(b.mesh(mat)); face = new THREE.Mesh(new THREE.PlaneGeometry(2.9, 1.8125), new THREE.MeshBasicMaterial({ map: tex })); face.position.set(AT[0], 1.77, AT[1] + .005); face.rotation.x = -.3; root.add(face);
    lamp = new THREE.Mesh(G.ball, new THREE.MeshStandardMaterial({ color: 0xffe07a, emissive: 0xffc23a, emissiveIntensity: .2, roughness: .4 })); lamp.position.set(AT[0] + 1.62, 2.95, AT[1] - .4); lamp.scale.setScalar(.12); root.add(lamp);
    scene.add(root); X.sign('🗺 クエストボード', AT[0], 3.55, AT[1] - .5); Nav.block(...AT, 3.1, .9); Nav.bake();
    const btn = el('button', '', 'クエストボード'); btn.onclick = e => { e.stopPropagation(); $('#list-x').click(); walk(); }; $('#rooms').prepend(btn);
  }
  function lines(s, w, n) { const out = []; let t = ''; for (const ch of s) { if (ctx.measureText(t + ch).width > w) { out.push(t); t = ch; if (out.length === n) return [...out.slice(0, -1), out[n - 1].slice(0, -1) + '…']; } else t += ch; } return t ? [...out, t] : out; }
  function paint() {
    const g = ctx, open = list.filter(q => !q.done), show = [...open, ...list.filter(q => q.done)].slice(0, 6); g.fillStyle = '#d9a970'; g.fillRect(0, 0, W, H); g.fillStyle = '#cf9c60'; for (let i = 0; i < 260; i++) g.fillRect((i * 397) % W, (i * 211) % H, 5, 3); g.textBaseline = 'middle';
    if (!show.length) { g.fillStyle = '#fffaf0'; g.fillRect(212, 170, 600, 300); g.fillStyle = '#22315a'; g.textAlign = 'center'; g.font = `800 48px ${FONT}`; g.fillText('最初の1枚を', W / 2, 285); g.fillText('貼ってみよう！', W / 2, 355); }
    show.forEach((q, i) => {
      const x = 24 + (i % 3) * 330, y = 26 + (i / 3 | 0) * 300, s = state(q), col = { help: '#ffe08a', join: '#bfe8df', going: '#cfe0ff', done: '#eee6d6' }[s]; g.save(); g.translate(x + 158, y + 140); g.rotate([-.025, .02, -.012, .022, -.02, .015][i]); g.fillStyle = '#0002'; g.fillRect(-152, -132, 312, 276); g.fillStyle = col; g.fillRect(-158, -138, 312, 276);
      g.fillStyle = '#d6402b'; g.beginPath(); g.arc(0, -124, 12, 0, 7); g.fill(); g.textAlign = 'left'; g.fillStyle = '#14615d'; g.font = `800 30px ${FONT}`; g.fillText({ help: '🙏 困ってます', join: '🙌 募集中', going: '🏃 進行中', done: '🎉 できた！' }[s], -140, -84);
      g.fillStyle = '#22315a'; g.font = `800 34px ${FONT}`; lines(q.title, 280, 4).forEach((t, k) => g.fillText(t, -140, -34 + k * 42)); g.restore();
    }); tex.needsUpdate = true;
  }

  /* ---- 読む ---- */
  const seenKey = () => 'hvo-quest-' + Q.me(), seen = () => { try { return +localStorage.getItem(seenKey()) || 0; } catch { return 0; } }, remember = () => { try { localStorage.setItem(seenKey(), Math.max(seen(), ...list.map(q => q.id))); } catch { /* 覚えられなければ、次も知らせる */ } };
  function take(d) {
    const old = list, me = Q.me(); list = d.quests; if (!root) build(); paint(); if ($('#dl-quest').open) draw();
    const news = list.filter(q => !q.done && q.author !== me && q.id > Math.max(seen(), ...(old ?? []).map(x => x.id))), was = id => old?.find(x => x.id === id);
    const hand = old && list.find(q => q.author === me && was(q.id) && q.helpers.some(h => !was(q.id).helpers.includes(h))), done = old && list.find(q => q.done && was(q.id) && !was(q.id).done && q.author !== me);
    if (hand) { glow = 40; O.toast(`🙋 ${name(hand.helpers.at(-1))}が「${hand.title}」に手をあげました！`); }
    else if (done) O.toast(done.helpers.includes(me) ? `🎉 「${done.title}」達成！手伝ってくれて、ありがとうございます` : `🎉 「${done.title}」が達成されました！`);
    else if (news.length && !$('#dl-quest').open) { glow = 40; O.toast(news.length > 1 ? `🗺 新しいクエストが${news.length}枚あります` : `🗺 ${name(news[0].author)}のクエスト「${news[0].title}」`); }
  }
  let busy = false, turn = 0;
  async function read() { if (busy) return; busy = true; const n = turn; try { const d = await Q.api('/quests'); if (n === turn) take(d); } catch { /* 読めないときは、いまのまま */ } finally { busy = false; } } // 押したあとに届いた、古い返事は使わない

  /* ---- 札 ---- */
  const walk = () => { want = true; X.go(AT[0] + (Math.random() < .5 ? -1.8 : 1.8) + Math.random() * .4 - .2, 8.1 + Math.random() * .8); }; // 板をかくさないよう、左右どちらかの前に立つ
  const act = (q, a, b, said) => async () => { if (b.disabled) return; b.disabled = true; $('#qb-err').textContent = ''; turn++; try { const d = await Q.api('/quests/' + q.id, { act: a }); turn++; take(d); if (said) O.toast(said); } catch (e) { $('#qb-err').textContent = e.message; b.disabled = false; read(); } };
  function card(q) {
    const me = Q.me(), own = q.author === me, li = el('li', state(q)), row = el('div', 'row'), k = KIND[q.kind], btn = (t, f, go) => { const b = el('button', go ? 'go' : '', t); b.type = 'button'; b.onclick = f(b); row.append(b); return b; }, talk = id => () => () => { $('#dl-quest').close(); Q.open(id); };
    li.append(el('small', 'qb-k', q.done ? '🎉 できた！' : q.helpers.length ? `🏃 進行中（${k[1]}）` : `${k[0]} ${k[1]}`), el('b', '', q.title)); if (q.body) li.append(el('p', '', q.body)); li.append(el('small', '', `${own ? 'あなた' : name(q.author)}${q.helpers.length ? `　🙋 ${q.helpers.map(h => h === me ? 'あなた' : name(h)).join('・')}` : ''}`));
    if (!q.done) {
      if (own) { btn('🎉 できた！', b => act(q, 'done', b), true); for (const h of q.helpers.slice(0, 3)) btn(`💬 ${name(h)}`, talk(h)); btn('はがす', b => { let sure = false; return () => { if (!sure) { sure = true; b.textContent = 'もう一度押すとはがします'; return; } act(q, 'remove', b)(); }; }); }
      else { if (q.helpers.includes(me)) btn('手をおろす', b => act(q, 'unhand', b)); else btn(`🙋 ${k[2]}`, b => act(q, 'hand', b, `${name(q.author)}に伝わりました！`), true); btn('💬 話を聞く', talk(q.author)); }
    } if (!own && Q.boss()) btn('はがす（管理者）', b => { let sure = false; return () => { if (!sure) { sure = true; b.textContent = 'もう一度押すとはがします'; return; } act(q, 'remove', b)(); }; });
    if (row.children.length) li.append(row); return li;
  }
  function draw() { $('#qb-list').replaceChildren(...list.map(card)); $('#qb-none').hidden = list.length > 0; }
  function open() { if (!list) return; glow = 0; $('#qb-err').textContent = ''; draw(); remember(); $('#dl-quest').showModal(); read(); }
  $('#dl-quest').addEventListener('close', () => { if (list) remember(); });

  /* ---- 貼る ---- */
  function pick(k) {
    kind = k; for (const b of $('#qn-kind').children) b.setAttribute('aria-pressed', b.dataset.k === k); $('#qn-title').placeholder = '例：' + EX[k][0];
    $('#qn-ex').replaceChildren(...EX[k].map(t => { const b = el('button', '', t); b.type = 'button'; b.onclick = () => { $('#qn-title').value = t; $('#qn-title').focus(); }; return b; }));
  }
  $('#qn-kind').append(...Object.entries(KIND).map(([k, [i, t]]) => { const b = el('button', '', `${i} ${t}`); b.type = 'button'; b.dataset.k = k; b.onclick = () => pick(k); return b; }));
  $('#qb-new').onclick = () => { $('#qn-title').value = $('#qn-body').value = $('#qn-err').textContent = ''; pick('help'); $('#dl-quest-new').showModal(); };
  $('#dl-quest-new form').onsubmit = async e => {
    e.preventDefault(); const b = $('#qn-go'); if (b.disabled) return; b.disabled = true; $('#qn-err').textContent = ''; turn++;
    try { const d = await Q.api('/quests', { kind, title: $('#qn-title').value, body: $('#qn-body').value }); turn++; $('#dl-quest-new').close(); take(d); O.toast('クエストを貼りました！'); } catch (x) { $('#qn-err').textContent = x.message; } finally { b.disabled = false; }
  };

  const calm = matchMedia('(prefers-reduced-motion:reduce)').matches;
  X.ticks.push(dt => {
    if (!root) return; if (want && X.arrived()) { const [x, z] = O.pos(); want = false; if (Math.hypot(x - AT[0], z - AT[1]) < 4 && !O.picking() && !document.querySelector('dialog[open]')) open(); }
    glow = Math.max(0, glow - dt); lamp.material.emissiveIntensity = glow ? (calm ? 2 : 1.4 + Math.sin(glow * 5)) : .2; lamp.scale.setScalar(glow ? .19 : .12);
  });
  X.taps.push(ray => { if (root && ray.intersectObject(face).length) { walk(); return true; } want = false; return false; });
  const asked = new URLSearchParams(location.search).has('quest'); if (asked) history.replaceState(null, '', location.pathname);
  const wait = setInterval(async () => { if (!Q.me() || O.picking()) return; clearInterval(wait); if (!Q.has('quest')) return; await read(); if (asked) walk(); setInterval(() => { if (!document.hidden && !O.picking()) read(); }, 30000); }, 500);

  /* ---- 機能のスイッチ（最高管理者だけに出る。サーバーでも確かめる） ---- */
  const put = async (key, open) => { const r = await fetch('/api/haruka/office/features', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key, open }) }), d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || '通信に失敗しました'); return d; };
  function sheet(d) {
    $('#of-list').replaceChildren(...d.features.map(f => { const li = el('li'), l = el('label'), i = el('input'), s = el('span', '', f.name); i.type = 'checkbox'; i.checked = f.open; i.dataset.k = f.key; s.append(el('small', '', f.note)); l.append(i, s, el('em', '', f.open ? 'ひらいています' : 'お休み中'));
      i.onchange = async () => { for (const x of $('#of-list').querySelectorAll('input')) x.disabled = true; $('#of-err').textContent = ''; try { sheet(await put(f.key, i.checked)); } catch (e) { i.checked = !i.checked; $('#of-err').textContent = e.message; for (const x of $('#of-list').querySelectorAll('input')) x.disabled = false; } }; li.append(l); return li; }));
  }
  $('#set-btn').onclick = async () => { $('#of-err').textContent = ''; try { sheet(await Q.api('/features')); $('#list-x').click(); $('#dl-set').showModal(); } catch (e) { O.toast(e.message); } };
  const boss = setInterval(() => { if (!Q.me()) return; clearInterval(boss); $('#set-btn').hidden = !Q.boss(); }, 500);
  window.officeQuest = { read, open, list: () => list, glow: () => glow, at: AT };
})();
