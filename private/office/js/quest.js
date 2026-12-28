/* クエストボードと、機能のスイッチ：HFS の中（/office/）だけ。困っていること・募集していることを板に貼り、気づいた人が手をあげる。
   達成した数や順位は出さない。使わなくなった機能は、最高管理者の画面（オフィスの設定）から閉じられる */
(() => {
  const Q = window.officeChat, O = window.__office; if (!Q || !O) return;
  const $ = s => document.querySelector(s), el = (t, c, s) => { const e = document.createElement(t); if (c) e.className = c; if (s != null) e.textContent = s; return e; };
  const X = O.stage, { scene, mat } = X, AT = [-4.7, 6.5], FONT = '"M PLUS Rounded 1c","Hiragino Maru Gothic ProN",sans-serif', W = 1024, H = 640;
  const name = id => Q.san(Q.nameOf(id)), KIND = { help: ['🙏', '困ってます', '手伝えそう！'], join: ['🙌', '募集中', '参加したい！'] }, state = q => q.done ? 'done' : q.helpers.length ? 'going' : q.kind;
  const EX = { help: ['このカットのつなぎ、見てほしいです', '素材の探し方を教えてください', '5分だけ相談にのってほしいです'], join: ['いっしょに作業する人、いませんか？', 'サムネの感想を聞かせてください', '勉強会をひらきたいです！'] };
  let list = null, fresh = new Set(), root, face, lamp, ctx, tex, ink, want = false, check = 0, glow = 0, kind = 'help';

  /* ---- 板 ---- */
  function build() {
    root = new THREE.Group(); const b = new Bag(), c = document.createElement('canvas'); c.width = W; c.height = H; ctx = c.getContext('2d'); tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
    for (const s of [-1, 1]) b.add(G.cyl, C.brown, [AT[0] + s * 1.3, .8, AT[1] - .1], [0, 0, 0], [.09, 1.6, .09]).add(G.box, C.brown, [AT[0] + s * 1.3, .05, AT[1]], [0, 0, 0], [.22, .1, .9]);
    b.add(G.box, C.brown, [AT[0], 1.75, AT[1] - .06], [-.3, 0, 0], [3.14, 2.06, .1]).add(G.box, 0x14615d, [AT[0], 2.76, AT[1] - .37], [-.3, 0, 0], [3.5, .16, .36]).add(G.box, 0xf0b429, [AT[0], 2.66, AT[1] - .2], [-.3, 0, 0], [3.5, .05, .05]);
    for (const s of [-1, 1]) b.add(G.box, C.brown, [AT[0] + s * 1.72, 2.62, AT[1] - .3], [0, 0, 0], [.3, .07, .07]).add(G.cyl, 0x4a2c17, [AT[0] + s * 1.82, 2.53, AT[1] - .3], [0, 0, 0], [.13, .05, .13]).add(G.cyl, 0x4a2c17, [AT[0] + s * 1.82, 2.17, AT[1] - .3], [0, 0, 0], [.13, .05, .13]);
    root.add(b.mesh(mat)); face = new THREE.Mesh(new THREE.PlaneGeometry(2.9, 1.8125), new THREE.MeshBasicMaterial({ map: tex })); face.position.set(AT[0], 1.77, AT[1] + .005); face.rotation.x = -.3; root.add(face);
    const lm = new THREE.MeshStandardMaterial({ color: 0xffe07a, emissive: 0xffb02a, emissiveIntensity: .7, roughness: .4 }); lamp = [-1, 1].map(s => { const m = new THREE.Mesh(G.ball, lm); m.position.set(AT[0] + s * 1.82, 2.35, AT[1] - .3); m.scale.setScalar(.13); root.add(m); return m; });
    ink = new Image(); ink.onload = () => list && paint(); ink.src = 'img/guild-ink.webp';
    scene.add(root); X.sign('📜 クエストボード', AT[0], 3.55, AT[1] - .5); Nav.block(...AT, 3.1, .9); Nav.bake();
    const btn = el('button', '', 'クエストボード'); btn.onclick = e => { e.stopPropagation(); $('#list-x').click(); walk(); }; $('#rooms').prepend(btn);
  }
  function lines(s, w, n) { const out = []; let t = ''; for (const ch of s) { if (ctx.measureText(t + ch).width > w) { out.push(t); t = ch; if (out.length === n) return [...out.slice(0, -1), out[n - 1].slice(0, -1) + '…']; } else t += ch; } return t ? [...out, t] : out; }
  const COL = { help: '#a8321f', join: '#14615d', going: '#2f4f8f', done: '#8a5a12' }, CELL = { help: [0, 0], join: [1, 0], going: [0, 1], done: [1, 1] };
  function sheet_(g, w, h) { // 羊皮紙：ふちを少しぎざぎざに
    g.beginPath(); const P = [[-w, -h], [w, -h], [w, h], [-w, h]]; P.forEach(([x, y], i) => { const [u, v] = P[(i + 1) % 4]; for (let k = 0; k < 8; k++) { const j = k % 2 ? 3 : 0; g.lineTo(x + (u - x) * k / 8 + (x === u ? j : 0), y + (v - y) * k / 8 + (y === v ? j : 0)); } }); g.closePath();
  }
  function paint() {
    const g = ctx, show = [...list.filter(q => !q.done), ...list.filter(q => q.done)].slice(0, 6); g.globalCompositeOperation = 'source-over'; g.fillStyle = '#5b3018'; g.fillRect(0, 0, W, H); g.textBaseline = 'middle';
    for (let i = 0; i < 8; i++) { g.fillStyle = i % 2 ? '#653720' : '#54290f'; g.fillRect(0, i * 80, W, 78); g.fillStyle = '#3b1d1055'; for (let k = 0; k < 5; k++) g.fillRect((i * 331 + k * 217) % W, i * 80 + 12 + k * 13, 150, 2); }
    if (!show.length) { g.save(); g.translate(W / 2, H / 2); g.fillStyle = '#f7e6bb'; sheet_(g, 300, 160); g.fill(); g.fillStyle = '#3b2413'; g.textAlign = 'center'; g.font = `800 50px ${FONT}`; g.fillText('最初の1枚を', 0, -36); g.fillText('貼ってみよう！', 0, 36); g.restore(); }
    show.forEach((q, i) => {
      const s = state(q); g.save(); g.translate(182 + (i % 3) * 330, 166 + (i / 3 | 0) * 306); g.rotate([-.025, .02, -.012, .022, -.02, .015][i]);
      g.fillStyle = '#0005'; g.save(); g.translate(6, 8); sheet_(g, 154, 140); g.fill(); g.restore(); const r = g.createRadialGradient(0, 0, 60, 0, 0, 215); r.addColorStop(0, '#fbeecb'); r.addColorStop(1, '#dcb676'); g.fillStyle = r; sheet_(g, 154, 140); g.fill();
      if (ink.naturalWidth) { const c = ink.naturalWidth / 2; g.globalCompositeOperation = 'multiply'; g.drawImage(ink, CELL[s][0] * c, CELL[s][1] * c, c, c, -66, -112, 132, 132); g.globalCompositeOperation = 'source-over'; }
      g.fillStyle = '#e8a922'; g.beginPath(); g.arc(0, -128, 12, 0, 7); g.fill(); g.textAlign = 'center'; g.font = `800 25px ${FONT}`; const k = { help: '困ってます', join: '募集中', going: '進行中', done: 'できた！' }[s], w = g.measureText(k).width + 26; g.fillStyle = COL[s]; g.fillRect(-w / 2, 16, w, 36); g.fillStyle = '#fff6e0'; g.fillText(k, 0, 35);
      g.fillStyle = '#3b2413'; g.font = `800 31px ${FONT}`; const L = lines(q.title, 280, 2); L.forEach((t, n) => g.fillText(t, 0, (L.length > 1 ? 76 : 94) + n * 38));
      if (q.done) { g.translate(74, -66); g.rotate(-.24); g.strokeStyle = g.fillStyle = '#c22a1a'; g.lineWidth = 6; g.strokeRect(-56, -30, 112, 60); g.font = `800 42px ${FONT}`; g.fillText('達成', 0, 2); } g.restore();
    }); tex.needsUpdate = true;
  }

  /* ---- 読む ---- */
  const seenKey = () => 'hvo-quest-' + Q.me(), seen = () => { try { return +localStorage.getItem(seenKey()) || 0; } catch { return 0; } }, remember = () => { try { localStorage.setItem(seenKey(), Math.max(seen(), ...list.map(q => q.id))); } catch { /* 覚えられなければ、次も知らせる */ } };
  function take(d) {
    const old = list, me = Q.me(); list = d.quests; if (!root) build(); paint(); if (old) fresh = new Set(list.filter(q => { const o = old.find(x => x.id === q.id); return !o || (q.done && !o.done); }).map(q => q.id)); if ($('#dl-quest').open) draw();
    const news = list.filter(q => !q.done && q.author !== me && q.id > Math.max(seen(), ...(old ?? []).map(x => x.id))), was = id => old?.find(x => x.id === id);
    const told = old && list.find(q => q.author === me && was(q.id) && (q.answers || []).length > (was(q.id).answers || []).length);
    const hand = old && list.find(q => q.author === me && was(q.id) && q.helpers.some(h => !was(q.id).helpers.includes(h))), done = old && list.find(q => q.done && was(q.id) && !was(q.id).done && q.author !== me);
    if (told) { glow = 40; O.toast(`💡 ${name(told.answers.at(-1).by)}が「${told.title}」に答えてくれました！`); }
    else if (hand) { glow = 40; O.toast(`🙋 ${name(hand.helpers.at(-1))}が「${hand.title}」に手をあげました！`); }
    else if (done) O.toast(done.helpers.includes(me) ? `🎉 「${done.title}」達成！手伝ってくれて、ありがとうございます` : `🎉 「${done.title}」が達成されました！`);
    else if (news.length && !$('#dl-quest').open) { glow = 40; O.toast(news.length > 1 ? `🗺 新しいクエストが${news.length}枚あります` : `🗺 ${name(news[0].author)}のクエスト「${news[0].title}」`); }
  }
  let busy = false, turn = 0;
  async function read() { if (busy) return; busy = true; const n = turn; try { const d = await Q.api('/quests'); if (n === turn) take(d); } catch { /* 読めないときは、いまのまま */ } finally { busy = false; } } // 押したあとに届いた、古い返事は使わない

  /* ---- 札 ---- */
  const T = window.guildTune, walk = () => { T.wake(); want = true; X.go(AT[0] + (Math.random() < .5 ? -1.8 : 1.8) + Math.random() * .4 - .2, 8.1 + Math.random() * .8); }; // 板をかくさないよう、左右どちらかの前に立つ
  const act = (q, a, b, said) => async () => { if (b.disabled) return; b.disabled = true; $('#qb-err').textContent = ''; turn++; try { const d = await Q.api('/quests/' + q.id, { act: a }); turn++; take(d); if (said) O.toast(said); } catch (e) { $('#qb-err').textContent = e.message; b.disabled = false; read(); } };
  function card(q) {
    const me = Q.me(), own = q.author === me, li = el('li', state(q)), row = el('div', 'row'), k = KIND[q.kind], btn = (t, f, go) => { const b = el('button', go ? 'go' : '', t); b.type = 'button'; b.onclick = f(b); row.append(b); return b; }, talk = id => () => () => { $('#dl-quest').close(); Q.open(id); };
    const paper = el('div', 'qb-paper'), art = el('div', 'qb-ink'), meta = el('div', 'qb-meta'), day = new Date(q.at).toLocaleDateString('ja-JP', { month: 'numeric', day: 'numeric', timeZone: 'Asia/Tokyo' }); art.setAttribute('aria-hidden', 'true');
    paper.append(art, el('span', 'qb-k', q.done ? 'できた！' : q.helpers.length ? '進行中' : k[1]), el('b', '', q.title)); if (q.body) paper.append(el('p', '', q.body)); for (const a of q.answers || []) paper.append(el('p', 'qb-ans', `💡 ${a.by === me ? 'あなた' : name(a.by)}：${a.text}`));
    meta.append(el('small', '', `🪶 ${q.kind === 'help' ? '依頼人' : 'リーダー'}：${own ? 'あなた' : name(q.author)}（${day}）`)); if (q.helpers.length) meta.append(el('small', '', `🙋 仲間：${q.helpers.map(h => h === me ? 'あなた' : name(h)).join('・')}`)); if (!q.done && Q.has('bond')) meta.append(el('small', '', '🎁 ほうび：いっしょに達成すると、なかよし度アップ')); paper.append(meta); li.append(paper);
    if (q.done) { const s = el('span', 'qb-stamp', '達成'); s.setAttribute('aria-hidden', 'true'); li.append(s); } if (fresh.has(q.id)) li.classList.add(q.done ? 'now' : 'new');
    if (!q.done) {
      if (own) { btn('🎉 できた！', b => act(q, 'done', b), true); for (const h of q.helpers.slice(0, 3)) btn(`💬 ${name(h)}`, talk(h)); btn('はがす', b => { let sure = false; return () => { if (!sure) { sure = true; b.textContent = 'もう一度押すとはがします'; return; } act(q, 'remove', b)(); }; }); }
      else { const mine = (q.answers || []).find(a => a.by === me); if (q.kind === 'help' && Q.has('ask')) btn(mine ? '💡 答えを直す' : '💡 答えを書く', () => () => reply(q, mine?.text || ''), !mine); if (q.helpers.includes(me)) btn(mine ? '答えを消す' : '手をおろす', b => act(q, 'unhand', b)); else btn(`🙋 ${k[2]}`, b => act(q, 'hand', b, `${name(q.author)}に伝わりました！`), true); btn('💬 話を聞く', talk(q.author)); }
    } if (!own && Q.boss()) btn('はがす（管理者）', b => { let sure = false; return () => { if (!sure) { sure = true; b.textContent = 'もう一度押すとはがします'; return; } act(q, 'remove', b)(); }; });
    if (row.children.length) paper.append(row); return li;
  }
  function draw() { $('#qb-list').replaceChildren(...list.map(card)); $('#qb-none').hidden = list.length > 0; fresh.clear(); }
  function open() { if (!list) return; glow = 0; $('#qb-err').textContent = ''; draw(); remember(); $('#dl-quest').showModal(); T.show(true); read(); }
  $('#dl-quest').addEventListener('close', () => { T.show(false); if (list) remember(); });

  /* ---- 答える ---- */
  let to = 0; const reply = (q, text) => { to = q.id; $('#qa-q').textContent = `${name(q.author)}「${q.body || q.title}」`; $('#qa-text').value = text; $('#qa-err').textContent = ''; $('#dl-quest-ans').showModal(); };
  $('#dl-quest-ans form').onsubmit = async e => {
    e.preventDefault(); const b = $('#qa-go'); if (b.disabled) return; b.disabled = true; $('#qa-err').textContent = ''; turn++;
    try { const d = await Q.api('/quests/' + to, { act: 'answer', text: $('#qa-text').value }); turn++; $('#dl-quest-ans').close(); take(d); O.toast('答えを届けました！ありがとうございます'); } catch (x) { $('#qa-err').textContent = x.message; } finally { b.disabled = false; }
  };

  const note = () => { $('#qb-tune').textContent = T.on() ? '♪ 音楽を止める' : '♪ 音楽を流す'; }; note(); $('#qb-tune').onclick = () => { T.set(!T.on()); note(); };
  for (const d of ['#dl-quest', '#dl-quest-new']) $(d).addEventListener('click', T.sync);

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
    if (!root) return; if (want && X.arrived() && !document.querySelector('dialog[open]')) { const [x, z] = O.pos(); want = false; if (Math.hypot(x - AT[0], z - AT[1]) < 4 && !O.picking()) open(); }
    glow = Math.max(0, glow - dt); lamp[0].material.emissiveIntensity = glow ? (calm ? 2 : 1.6 + Math.sin(glow * 5)) : .7; for (const m of lamp) m.scale.setScalar(glow ? .19 : .13);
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
  // お知らせ係に貸す：自分のに手があがったもの・まだ板で見ていないもの・いま募集中のもの（自分のは除く）
  const news = () => { if (!list) return null; const me = Q.me(), info = q => ({ id: q.id, title: q.title, kind: q.kind, who: name(q.author) }), open = list.filter(q => !q.done && q.author !== me), h = list.find(q => !q.done && q.author === me && q.helpers.length); return { hand: h && { title: h.title, who: name(h.helpers.at(-1)) }, fresh: open.filter(q => q.id > seen()).map(info), open: open.filter(q => !q.helpers.includes(me)).map(info) }; };
  window.officeQuest = { news, walk, read, open, list: () => list, glow: () => glow, at: AT };
})();
