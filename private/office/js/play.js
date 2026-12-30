/* 置き手紙・なかよし度・会議に呼ぶ：HFS の中（/office/）だけ。順位は出さず、なかよし度はふたりだけに見せる */
(() => {
  const Q = window.officeChat, O = window.__office; if (!Q || !O) return;
  const $ = s => document.querySelector(s), el = (t, c, s) => { const e = document.createElement(t); if (c) e.className = c; if (s != null) e.textContent = s; return e; };
  const name = id => Q.san(Q.nameOf(id)), ITEM = { letter: ['✉️', '手紙'], coffee: ['☕', 'コーヒー'], donut: ['🍩', 'ドーナツ'], choco: ['🍫', 'チョコ'], flower: ['💐', '花束'] };
  const TODAY = [['hello', 'あいさつ'], ['ask', '質問する'], ['answer', '質問に答える'], ['thanks', 'お礼'], ['meet', '会議']];
  const PRIZE = ['', '', 'ふたりだけのあいさつ', 'おそろいの星かざり', 'もうすこしで記念写真', 'ふたりの記念写真'];
  let places = {}, sizes = {}, adding = null, bonds = {}, letters = [], zones = {}, peer = null, mode = null, calls = [], ringKey = '', opened = null;
  for (const d of document.querySelectorAll('dialog')) { d.addEventListener('click', e => { if (e.target.closest('[data-close]')) d.close(); }); d.addEventListener('keydown', e => e.stopPropagation()); }
  const chips = (box, list, on) => { box.replaceChildren(...list.map(([k, t]) => { const b = el('button', '', t); b.type = 'button'; b.dataset.k = k; b.setAttribute('aria-pressed', k === on); b.onclick = () => { for (const x of box.children) x.setAttribute('aria-pressed', x === b); }; return b; })); };
  const picked = box => box.querySelector('[aria-pressed=true]')?.dataset.k;
  const guard = (b, f) => async e => { e?.preventDefault(); if (b.disabled) return; b.disabled = true; try { await f(); } catch (x) { O.toast(x.message); } finally { b.disabled = false; } };

  /* ---- なかよし度 ---- */
  const photos = () => O.photos(Q.people().filter(p => bonds[p.id] >= 5).map(p => ({ id: p.id, char: p.char, code: p.code })));
  async function drawBond() {
    const p = peer, box = $('#ch-bond'); if (!p || p === 'all' || !Q.has('bond')) { box.hidden = true; return; }
    try {
      const d = await Q.api('/bond/' + p); if (p !== peer) return; const up = d.level > (bonds[p] ?? 1); bonds[p] = d.level; box.hidden = false;
      $('#cb-hearts').textContent = '♥'.repeat(d.level) + '♡'.repeat(5 - d.level); $('#cb-hearts').setAttribute('aria-label', `なかよし度 レベル${d.level}`);
      $('#cb-next').textContent = d.level < 5 ? `なかよし度 レベル${d.level}。あと${d.left}で「${PRIZE[d.level + 1]}」` : 'なかよし度は最高です！カフェに記念写真が飾られています';
      $('#cb-today').replaceChildren(...TODAY.map(([k, t]) => el('li', d.today.includes(k) ? 'done' : '', (d.today.includes(k) ? '✓ ' : '・') + t)));
      if (up && d.level > 1) { O.toast(`${name(p)}と、なかよし度がレベル${d.level}になりました！`); photos(); }
    } catch { box.hidden = true; }
  }
  const setMode = k => { mode = k; $('#ct-ask').setAttribute('aria-pressed', k === 'ask'); $('#ct-thanks').setAttribute('aria-pressed', k === 'thanks'); $('#ch-in').placeholder = k === 'ask' ? '聞きたいことを書く（小さなことでも！）' : k === 'thanks' ? 'お礼を書く' : peer === 'all' ? 'みんなに話しかける' : 'メッセージを書く'; };
  for (const k of ['ask', 'thanks']) $('#ct-' + k).onclick = () => { setMode(mode === k ? null : k); $('#ch-in').focus(); };

  /* ---- 置き手紙 ---- */
  let to = null;
  const gift = () => { $('#lw-gift').textContent = ITEM[picked($('#lw-items'))][0]; };
  const face = id => { to = id; const src = O.faceOf(Q.people().find(p => p.id === id)), i = $('#lw-face'); i.hidden = !src; if (src) i.src = src; $('#lw-none').hidden = !!src; $('#lw-title').textContent = `${name(id)}に渡す`; };
  $('#lw-items').addEventListener('click', gift); $('#lw-other').onclick = () => window.officePick(face); // 書きかけの文は残る
  function write(id = null) { // 相手が決まっていないとき（ポストから）は、キャラの一覧から選ぶ
    if (!id) return window.officePick(write);
    face(id); $('#lw-in').value = ''; $('#lw-hand').className = ''; chips($('#lw-items'), Object.entries(ITEM).map(([k, [i, n]]) => [k, `${i} ${n}`]), 'coffee'); gift(); $('#dl-write').showModal(); }
  $('#ct-letter').onclick = () => write(peer);
  $('#dl-write form').onsubmit = guard($('#lw-go'), async () => { await Q.api('/letters', { to, item: picked($('#lw-items')), body: $('#lw-in').value }); if (!matchMedia('(prefers-reduced-motion:reduce)').matches) { $('#lw-hand').className = 'go'; await new Promise(r => setTimeout(r, 900)); } $('#dl-write').close(); O.toast(`${name(to)}の席に置きました`); });
  function mail() { const n = letters.length; $('#mail').hidden = !n; $('#mail').textContent = `🎁 あなたの席に おみやげが${n}つ　開ける`; O.gifts(n); }
  async function openNext() {
    const l = letters[0]; if (!l) return; const { letter } = await Q.api(`/letters/${l.id}/open`, {}); letters.shift(); mail(); opened = letter.sender_id; const [i, n] = ITEM[letter.item] ?? ITEM.letter;
    $('#lo-item').textContent = i; $('#lo-title').textContent = `${name(opened)}から${n}`; $('#lo-body').textContent = letter.body; $('#lo-next').hidden = !letters.length; if (!$('#dl-open').open) $('#dl-open').showModal(); if (peer === opened) drawBond();
  }
  $('#mail').onclick = guard($('#mail'), openNext); $('#lo-next').onclick = guard($('#lo-next'), openNext);
  $('#lo-thanks').onclick = () => { $('#dl-open').close(); Q.open(opened); setMode('thanks'); Q.write('ありがとうございます！'); };
  setInterval(async () => { if (document.hidden || O.picking() || !Q.me()) return; try { const d = await Q.api('/letters'); if (d.letters.length > letters.length) O.toast('あなたの席に、おみやげが届きました！'); letters = d.letters; mail(); } catch { /* 次の回に取り直す */ } }, 30000);

  /* ---- ビデオ通話に誘う ---- */
  // open=true は「この指とまれ」：人を選ばず、だれでも入れる
  const setKind = k => { // pick：人を選んで呼ぶ／open：この指とまれ／book：日時を決めて予約する
    const book = k === 'book'; for (const b of $('#cl-mode').children) b.setAttribute('aria-pressed', b.dataset.k === k); $('#cl-pick').hidden = k === 'open'; $('#cl-how').hidden = k !== 'open'; $('#cl-book').hidden = !book; $('#cl-pick .hint').hidden = book; $('#cl-go').textContent = { pick: '誘う', open: 'みんなを誘う', book: '予約する' }[k];
    for (const i of $('#cl-who').querySelectorAll('input')) { const no = !!i.dataset.no && !book; if (no) i.checked = false; i.disabled = no; i.closest('li').className = no ? 'no' : ''; } // いま席にいない人も、先の予約には呼べる
    chosen(); if (book) window.officeBook.fill(); where(); };
  /* どこで話すか：広い3部屋か、個室（人数で選ぶと、空いている部屋をサーバーが割り当てる）。右の地図で場所を見せる */
  const HINT = { meet: '奥のまん中。広い部屋です', cafe: 'まん中。気軽に話せます', edit: '左の奥にあります' }, sizeOf = id => id.replace(/\d+$/, '');
  const isFree = id => !(O.occ(id).length || calls.some(c => c.zone === id) || window.officeTalk?.shutOut(id));
  let spot = 'meet'; const kindNow = () => picked($('#cl-mode')), anyone = () => kindNow() === 'open' || (kindNow() === 'book' && window.officeBook.any());
  function where() {
    const open = anyone(), book = kindNow() === 'book', rooms = window.officeTalk?.rooms() ?? {}, ofSize = k => Object.keys(rooms).filter(id => rooms[id].cap > 1 && sizeOf(id) === k), free = k => book ? ofSize(k) : ofSize(k).filter(isFree);
    if (open && sizes[spot]) spot = Object.keys(places)[0];
    const put = (box, list) => box.replaceChildren(...list.map(([k, t, s, no]) => { const b = el('button', '', t); b.type = 'button'; b.dataset.k = k; b.disabled = !!no; if (s) b.append(el('small', '', s)); b.setAttribute('aria-pressed', k === spot); b.onclick = () => { spot = k; $('#cl-err').textContent = ''; where(); }; return b; }));
    put($('#cl-zone'), Object.entries(places)); $('#cl-suite').hidden = $('#cl-key').hidden = open || !ofSize('duo').length;
    put($('#cl-suite'), Object.entries(sizes).map(([k, v]) => [k, v.name, book ? '' : free(k).length ? `空き${free(k).length}` : '満室', !free(k).length]));
    const on = sizes[spot] ? free(spot) : [spot];
    $('#cl-spot').textContent = sizes[spot] ? `右はしの${sizes[spot].name}。${book ? 'その時間に空いている部屋を、自動で選びます' : '空いている部屋へ、自動で案内します'}。${Q.has('lock') ? '鍵がかかり、誘った人だけが入れます。' : ''}` : `${places[spot]}：${HINT[spot] ?? ''}`;
    if (Object.keys(rooms).length) window.officeMap?.draw(rooms, on, id => !!places[id] || (!open && rooms[id].cap > 1 && free(sizeOf(id)).includes(id)), id => { spot = places[id] ? id : sizeOf(id); $('#cl-err').textContent = ''; where(); });
  }
  // 名前でさがす。えらんだ人は、しぼり込んでも外れない。上に札で出して、押すと外せる
  const sift = () => { let n = 0; for (const li of $('#cl-who').children) { const p = Q.people().find(x => x.id === li.dataset.id); li.hidden = !Q.find(p, $('#cl-find').value); n += !li.hidden; } $('#cl-zero').hidden = n > 0; $('#cl-who').scrollTop = 0; };
  const chosen = () => { const on = [...document.querySelectorAll('#cl-who input:checked')]; $('#cl-on').hidden = !on.length; $('#cl-on').replaceChildren(...on.map(i => { const b = el('button', '', `${name(i.value)} ×`); b.type = 'button'; b.setAttribute('aria-label', `${name(i.value)}をはずす`); b.onclick = () => { i.checked = false; chosen(); }; return b; })); };
  $('#cl-find').oninput = sift; $('#cl-who').addEventListener('change', chosen);
  $('#cl-find').addEventListener('keydown', e => { if (e.key !== 'Enter' || e.isComposing) return; e.preventDefault(); const hit = [...document.querySelectorAll('#cl-who li:not([hidden]) input:not(:disabled)')]; if ($('#cl-find').value.trim() && hit.length === 1) { hit[0].checked = true; $('#cl-find').value = ''; sift(); chosen(); } }); // 1人にしぼれたら、Enterでえらぶ
  function invite(id, open = false, zone, more = null) { // more：もう始まっている会議に、人を足す
    adding = more; for (const s of ['#cl-mode', '#cl-where', '#cl-place', '#cl-note']) $(s).hidden = !!more; $('#cl-title').textContent = more ? `${more.room}に人を誘う` : 'ビデオ通話に誘う';
    const with_ = id ?? window.officeTalk?.peer() ?? peer; window.officeTalk?.close();
    const list = Q.people().filter(p => p.id !== Q.me()).sort((a, b) => Q.isOn(b.id) - Q.isOn(a.id) || a.name.localeCompare(b.name, 'ja'));
    $('#cl-who').replaceChildren(...list.map(p => { const li = el('li'), l = el('label'), i = el('input'); i.type = 'checkbox'; i.value = p.id; const st = O.statusOf(p.id), said = more && (more.from === p.id ? 'host' : more.who[p.id]), no = ['host', 'wait'].includes(said) || ['work', 'chat', 'quiet', 'rest'].includes(st); /* もう呼んだ人も消さずに、いまの様子を出す。参加ずみの人は、通話に入れていないことがあるので、もう一度呼べる */ i.disabled = no; if (no) i.dataset.no = 1; i.checked = p.id === with_ && !no; li.className = no ? 'no' : ''; li.dataset.id = p.id; l.append(i, el('span', '', Q.san(p.name) + (p.real ? `（${p.real}）` : '')), el('small', '', { host: '📣 ひらいた人', wait: '⏳ 返事待ち', join: '✅ 参加ずみ・もう一度呼べます' }[said] ?? { open: '📞 会議もOK', chat: '💬 いまはチャットだけOK', work: '🎧 作業中', call: '🔴 通話中', away: '☕ 席をはずし中', rest: '💤 離席中', quiet: '🌙 そっとしています' }[st] ?? (Q.isOn(p.id) ? 'オフィスにいます' : ''))); li.append(l); return li; }));
    const at = zone ?? window.officeTalk?.zoneAt(...O.pos()); spot = places[at] ? at : window.officeTalk?.rooms()[at]?.cap > 1 ? sizeOf(at) : Object.keys(places)[0]; chips($('#cl-mode'), [['pick', '相手を選ぶ'], ...(Q.has('finger') ? [['open', '☝️ みんな']] : []), ...(Q.has('book') ? [['book', '📅 予約']] : [])], 'pick'); $('#cl-mode').hidden = !!more || $('#cl-mode').children.length < 2; for (const b of $('#cl-mode').children) b.onclick = () => setKind(b.dataset.k); setKind(open === true ? 'open' : open || 'pick'); $('#cl-note').value = $('#cl-find').value = $('#cl-err').textContent = ''; sift(); chosen(); $('#dl-call').showModal();
  }
  const inside = f => async () => { $('#cl-err').textContent = ''; try { await f(); } catch (e) { $('#cl-err').textContent = e.message; } }; // うしろのお知らせは暗くて読みにくいので、画面の中に出す
  $('#dl-call form').onsubmit = guard($('#cl-go'), inside(async () => {
    const who = [...document.querySelectorAll('#cl-who input:checked')].map(i => i.value); const open = picked($('#cl-mode')) === 'open'; if (!open && picked($('#cl-mode')) !== 'book' && !who.length) throw new Error('誘う人を選んでください'); if (adding) { const d = await Q.api('/calls/' + adding.id, { answer: 'invite', to: who }); $('#dl-call').close(); ring(d.calls); O.toast('ビデオ通話に誘いました'); return; } const zone = spot; if (picked($('#cl-mode')) === 'book') return window.officeBook.save({ to: who, zone, note: $('#cl-note').value.trim() });
    const d = await Q.api('/calls', { ...(open ? { open } : { to: who }), zone, note: $('#cl-note').value.trim() }); $('#dl-call').close(); Q.close(); ring(d.calls); O.goZone(d.calls.find(c => c.from === Q.me())?.zone ?? zone);
  }));
  // 自分がひらいた会議か。「☝️ だれでも」の予約は時間になると先にひらくので、入るまでは呼ばれた人と同じにあつかう
  const hosting = c => c.from === Q.me() && (!c.open || c.who[Q.me()] === 'join');
  const answer = (c, a) => async () => { try { const d = await Q.api('/calls/' + c.id, { answer: a }); if (a === 'join') { Q.close(); O.goZone(c.zone); } ring(d.calls); } catch (e) { O.toast(e.message); } };
  // ひらいた入場券は 1 回きりなので、次の分をもらっておく
  const again = c => Q.api('/calls/' + c.id, { answer: 'here' }).then(d => ring(d.calls)).catch(() => { /* 次の同期で新しくなる */ });
  function ring(list) {
    calls = list; window.officeBeacon?.set(list); const me = Q.me(), c = list.find(x => x.who[me] === 'wait') ?? list.find(x => x.from === me) ?? list.find(x => x.who[me] === 'join'), key = JSON.stringify(c ? { ...c, url: !!c.url } : ''); if (key === ringKey) { const a = $('#rg-row a'); if (a && c?.url) a.href = c.url; return; } ringKey = key;
    const box = $('#ring'); box.hidden = !c; if (!c) return; const mine = hosting(c), own = c.from === me, st = c.who[me], row = $('#rg-row'); row.replaceChildren();
    const btn = (t, f, go) => { const b = el('button', go ? 'go' : '', t); b.onclick = f; row.append(b); }, link = (t, f) => { const a = el('a', 'go', t); a.href = c.url; a.target = '_blank'; a.rel = 'noopener'; if (f) a.addEventListener('click', f); row.append(a); };
    $('#rg-title').textContent = mine ? c.open ? `☝️ ${c.room}でみんなを誘っています` : `${c.room}で待っています` : st === 'join' ? `${c.room}で会議中` : own ? '予約した時間です！' : `${name(c.from)}がビデオ通話に誘っています`; $('#rg-note').textContent = [mine || st === 'join' ? '' : c.room, c.note && `「${c.note}」`].filter(Boolean).join('　');
    $('#rg-who').replaceChildren(...(mine ? Object.entries(c.who).filter(([id]) => id !== me).map(([id, s]) => el('li', '', `${name(id)}：${{ wait: '返事待ち', join: '参加します！', later: 'あとで行きます' }[s]}`)) : []));
    // 通話を開くのは、押したその場で（あとから開くと、ブラウザに止められる）
    if (mine || st === 'join') { c.url ? link('ビデオ通話を開く', () => again(c)) : btn('チャットで話す', () => Q.open(mine ? 'all' : c.from), true); if (!c.shut) btn('＋ 人を誘う', () => invite(null, false, null, calls.find(x => x.id === c.id) ?? c)); btn(mine ? '終わりにする' : '抜ける', answer(c, mine ? 'end' : 'later')); }
    else { c.url ? link('参加する', answer(c, 'join')) : btn('参加する', answer(c, 'join'), true); own ? btn('終わりにする', answer(c, 'end')) : btn('あとで', answer(c, 'later')); }
  }

  /* 会議の案内のリンク（/office/?go=部屋）：開いた人は、その部屋の会議に入る（ADR 086）。まだ早い予約なら一覧を出す */
  async function goTo(z) {
    if (!zones[z]) return; const me = Q.me(), live = () => calls.find(x => x.zone === z && (x.open || x.from === me || x.who[me]));
    if (live()) { window.officePlay.enter(calls, live().id); return; }
    if (Q.has('book')) try {
      const b = (await Q.api('/book')).bookings.find(x => x.zone === z);
      if (b && Date.parse(b.start) - Date.now() > 15 * 60000) { window.officeBook?.open(); O.toast(`${b.room}に入れるのは、始まる15分前からです`); return; }
      if (b) { const d = await Q.api('/book/' + b.id, { act: 'go' }); window.officePlay.enter(d.calls, d.call); return; }
    } catch (e) { O.toast(e.message); return; }
    Q.close(); O.goZone(z); O.toast(`${zones[z]}へ向かいます。会議は、もう終わっているかもしれません`);
  }
  const box = v => { try { if (v === undefined) return sessionStorage.getItem('hvo-go'); v ? sessionStorage.setItem('hvo-go', v) : sessionStorage.removeItem('hvo-go'); } catch { return null; } }; // キャラを作って画面が開き直しても、忘れない
  let going = 0;
  function goLater(z) { // キャラを選びおわり、入り方も決まって、ほかの画面が閉じてから
    clearInterval(going); let calm = 0; box(z); going = setInterval(() => { calm = Q.me() && Q.entered() && !O.picking() && !document.querySelector('dialog[open]') ? calm + 1 : 0; if (calm < 3) return; clearInterval(going); box(''); goTo(z); }, 400);
  }
  const wish = new URLSearchParams(location.search).get('go'); if (wish) history.replaceState(null, '', location.pathname); if (wish || box()) goLater(wish || box());
  navigator.serviceWorker?.addEventListener('message', e => { if (e.data?.type === 'office-chat' && e.data.go) goLater(e.data.go); }); // もう開いているときに、端末のお知らせを押した

  window.officePlay = {
    invite, write, zones: () => places, where, mineAt: z => calls.some(c => c.zone === z && (c.from === Q.me() || c.who[Q.me()] === 'join')), chips, picked, enter: (list, id) => { ring(list); const c = list.find(x => x.id === id); if (!c) return; if (hosting(c) || c.who[Q.me()] === 'join') { Q.close(); O.goZone(c.zone); } else answer(c, 'join')(); }, busyZone: z => calls.some(c => c.zone === z), join: c => answer(c, 'join')(), again,
    init(d) { bonds = d.bonds ?? {}; letters = d.letters ?? []; zones = d.zones ?? {}; places = d.places ?? {}; sizes = d.sizes ?? {}; $('#ct-letter').hidden = !Q.has('letter'); mail(); photos(); $('#call span').textContent = 'ビデオ通話に誘う'; $('#call').removeAttribute('aria-pressed'); $('#call').onclick = () => invite(); },
    peer(p) { peer = p; setMode(null); $('#ch-tools').hidden = !p || p === 'all'; drawBond(); },
    kind: () => mode, sent(p) { if (p === peer) { setMode(null); setTimeout(drawBond, 600); } }, level: id => bonds[id] ?? 1, calls: ring,
  };
})();
