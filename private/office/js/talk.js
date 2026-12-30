/* 近くで話す（吹き出し）と部屋のロック：HFS の中（/office/）だけ。
   近くで話した言葉は、そのとき近くにいた人にも見える。部屋をロックすると、中の人だけに見え、外の人には「🔒 …」だけ出る。
   ロック中の部屋に入るには、ノックして、中の人の「どうぞ」をもらう */
(() => {
  const Q = window.officeChat, O = window.__office; if (!Q || !O) return;
  const $ = s => document.querySelector(s), el = (t, c, s) => { const e = document.createElement(t); if (c) e.className = c; if (s != null) e.textContent = s; return e; };
  const box = $('#tb'), log = $('#tb-log'), input = $('#tb-in'), lockBtn = $('#lock-btn'), name = id => Q.san(Q.nameOf(id));
  const QUICK = ['👍', 'なるほど！', 'ありがとう！', 'あとで返しますね'];
  let cfg = null, peer = null, lines = [], heard = null, quiet = 0, locks = [], last = 0, busy = false, noteKey = '';
  const seen = new Set(), room = ([x, z] = O.pos()) => Object.keys(cfg?.rooms ?? {}).find(k => { const b = cfg.rooms[k].box; return x >= b[0] && x <= b[2] && z >= b[1] && z <= b[3]; }) ?? null;
  const lockOf = z => locks.find(l => l.zone === z), free = () => $('#chat').hidden && !document.querySelector('dialog[open]') && !O.picking() && !O.talking() && !window.officeGuide?.pending();

  // 話せる近さ：そばにいるか、同じ部屋の中（作戦会議室は、向かいの席でも話せる）。サーバーの close と同じ決まり
  const reachable = id => O.far(id) <= cfg.reach || (!!room() && room() === room(O.spot(id) ?? [NaN, NaN])); let later = null;

  function draw() { // 直近だけを、LINE のように左右に並べる
    const rows = peer ? lines : heard?.rows ?? [];
    log.replaceChildren(...(rows.length ? rows.slice(-4).map(m => { const mine = m.from === Q.me(), d = el('div', 'tl' + (mine ? ' mine' : '')); if (!mine) d.append(el('small', '', name(m.from))); d.append(el('p', '', m.body)); return d; }) : [el('p', 'tb-none', '軽くひとこと、話しかけてみましょう！')])); log.scrollTop = log.scrollHeight;
  }
  function note() { // だれに見えるかを、いつも書いておく
    if (!peer) return; const z = room(), k = z && lockOf(z), who = O.nearby(cfg.near).filter(id => id !== peer).map(name), names = who.length > 2 ? `${who.slice(0, 2).join('・')}ほか${who.length - 2}人` : who.join('・');
    const s = k?.open ? '🔒 ロック中。この部屋にいる人だけに見えます' : who.length ? `👀 ${names}にも見えます` : '👀 近くを通った人にも見えます'; if (s !== noteKey) $('#tb-note').textContent = noteKey = s;
  }
  function show(on) { box.hidden = !on; document.body.classList.toggle('chatting', on); }
  async function open(id, focus = true) {
    if (!cfg || !reachable(id)) { close(); Q.open(id); return; }
    Q.close(); if (peer !== id) { lines = []; input.value = ''; } peer = id; heard = null; noteKey = ''; box.classList.remove('listen'); $('#tb-title').textContent = name(id); show(true); O.buddy(id, focus); draw(); note(); if (focus && matchMedia('(pointer:fine)').matches) input.focus();
    try { // きょう話した続きが分かるように、30分以内のやりとりだけ出す
      const d = await Q.api('/messages?peer=' + id); if (peer !== id) return; const had = new Set(lines.map(m => m.id));
      lines = [...d.messages.filter(m => !had.has(m.id) && Date.now() - new Date(m.created_at) < 18e5).map(m => ({ id: m.id, from: m.sender_id, body: m.body })), ...lines].sort((a, b) => a.id - b.id).slice(-12); draw(); if (d.messages.length) Q.read(id, d.messages.at(-1).id);
    } catch { /* 前のやりとりが読めなくても、話すことはできる */ }
  }
  function close() { if (!peer && !heard) return; peer = heard = null; show(false); O.buddy(null); input.blur(); }
  const add = m => { if (!lines.some(x => x.id === m.id)) { lines.push(m); lines = lines.slice(-12); draw(); } };

  async function send(body) {
    body = body.trim(); if (!body || busy || !peer) return; const to = peer; busy = $('#tb-send').disabled = true;
    try {
      const d = await Q.api('/messages', { to, body, near: true }), m = d.message; seen.add(m.id); last = Date.now(); Q.mark(m.id);
      if (peer === to) { if (input.value.trim() === body) input.value = ''; add({ id: m.id, from: m.sender_id, body }); }
      if (d.near) { O.face(to); O.speak(null, body); } else O.toast(`${name(to)}が離れたので、個別チャットに送りました`);
    } catch (e) { O.toast(e.message); } finally { busy = $('#tb-send').disabled = false; }
  }
  $('#tb-form').onsubmit = e => { e.preventDefault(); send(input.value); };
  input.onkeydown = e => { e.stopPropagation(); if (e.key === 'Escape' && !e.isComposing) close(); if (e.key === 'Enter' && (e.isComposing || e.keyCode === 229)) e.preventDefault(); }; // 変換の確定では送らない
  $('#tb-quick').append(...QUICK.map(t => { const b = el('button', '', t); b.type = 'button'; b.onclick = () => send(t); return b; }));
  $('#tb-x').onclick = () => { if (heard) quiet = Date.now() + 60000; close(); };
  $('#tb-more').onclick = () => { const p = peer; close(); Q.open(p); };
  $('#tb-call').onclick = () => { const p = peer; close(); window.officePlay?.invite(p); };
  $('#tb-join').onclick = () => { const f = heard?.rows.at(-1)?.from; close(); if (f) O.visitGuest(f); };
  addEventListener('keydown', e => { if (e.key === 'Escape') close(); });

  /* ---- 部屋のロック ---- */
  function drawLock() {
    const f = room(), fb = $('#finger-btn'); fb.hidden = !f || !Q.has('finger') || !window.officePlay?.zones()[f] || officePlay.busyZone(f) || (lockOf(f) && !lockOf(f).open);
    const z = f, k = z && lockOf(z), on = !!k?.open; lockBtn.hidden = !z || !Q.has('lock') || (k && !on); if (!z) return;
    const s = on ? `🔒 ${cfg.rooms[z].name}：ロック中・はずす` : `🔓 ${cfg.rooms[z].name}をロック`; if (lockBtn.textContent !== s) lockBtn.textContent = s; lockBtn.setAttribute('aria-pressed', on);
  }
  $('#finger-btn').onclick = () => window.officePlay?.invite(null, true, room());
  lockBtn.onclick = async () => {
    const zone = room(); if (!zone || lockBtn.disabled) return; const on = !lockOf(zone)?.open; off = !on; lockBtn.disabled = true;
    try { await Q.sync(); const d = await Q.api('/lock', { zone, on }); acted = Date.now(); setLocks(d.locks); O.toast(on && d.talk === 'fail' ? '部屋はロックしましたが、通話のロックは届きませんでした。通話のURLを知っている人は、入れてしまいます' : on ? 'ロックしました。話し声は中の人だけに見え、入るには中の人のOKがいります' : 'ロックをはずしました'); } catch (e) { O.toast(e.message); } finally { lockBtn.disabled = false; }
  };
  const full = z => { const c = cfg.rooms[z].cap; return !!c && O.suiteEnd() !== z && O.occ(z).length >= c; }; // 定員いっぱいの部屋も、入口を閉める
  function shutAll() { O.shut([...locks.map(l => [l.zone, l.open]), ...Object.keys(cfg.rooms).filter(z => !lockOf(z) && full(z)).map(z => [z, false])].map(([z, open]) => ({ id: z, open, box: cfg.rooms[z].box, name: cfg.rooms[z].name, full: !open && full(z) }))); if (ask?.full && !full(ask.zone)) { ask = null; drawKnock(); } }
  function setLocks(l) { locks = l; shutAll(); drawLock(); note(); }

  /* ---- 鍵つきの部屋：1人部屋は、入ると自動で鍵をかける。定員をこえたら、あとから来た人が通路へ出る ---- */
  let here = null, off = false, tryAt = 0; const first = {};
  async function suites() {
    shutAll(); const now = Date.now(), me = Q.me(), z = room(), end = O.suiteEnd();
    for (const k of Object.keys(cfg.rooms)) if (cfg.rooms[k].cap) { const f = first[k] ??= new Map(), ids = [...O.occ(k), ...(end === k ? [me] : [])]; for (const id of f.keys()) if (!ids.includes(id)) f.delete(id); for (const id of ids) if (!f.has(id)) f.set(id, now); }
    if (z !== here) { here = z; off = false; tryAt = now + 800; } const cap = z && cfg.rooms[z].cap; if (!cap || !O.still()) return;
    const f = first[z], my = f.get(me) ?? now, before = O.occ(z).filter(id => { const t = f.get(id) ?? now; return Math.abs(t - my) < 6000 ? String(id) < String(me) : t < my; });
    const l = lockOf(z), lost = l && !l.open && now > tryAt && O.occ(z).length > 0; // 画面を長く閉じているあいだに、ほかの人が使いはじめて鍵をかけた
    if (before.length >= cap || lost) { const b = cfg.rooms[z].box, x = (b[0] + b[2]) / 2 < 37.5 ? 36.6 : 38.4; O.step(x, (b[1] + b[3]) / 2); O.toast(`${cfg.rooms[z].name}は、先に入った人が使っています。ほかの部屋を選んでください`); return; }
    const talk = cap > 1 && window.officePlay?.mineAt(z); if ((cap === 1 || talk) && !off && now > tryAt && !lockOf(z) && Q.has('lock') && !lockBtn.disabled) { tryAt = now + 5000; try { await Q.sync(); const d = await Q.api('/lock', { zone: z, on: true }); acted = Date.now(); setLocks(d.locks); O.toast(talk ? '🔒 鍵をかけました。誘った人だけが入れます' : '🔒 鍵をかけました。部屋を出ると、自動で開きます'); } catch { /* 少しおいて、もう一度 */ } }
  }

  /* ---- ノック：ロック中の部屋には、中のだれか1人が「どうぞ」を押すと入れる ---- */
  const kn = $('#kn'); let acted = 0, ask = null, mine = null, knocks = [], knKey = '';
  const knock = async on => { const z = on ? ask.zone : mine.zone; try { const d = await Q.api('/knock', { zone: z, on }); acted = Date.now(); ask = null; setKnock(d); } catch (e) { O.toast(e.message); } };
  const reply = (k, ok) => async () => { try { const d = await Q.api('/knock/answer', { ...k, ok }); acted = Date.now(); setKnock(d); O.toast(ok ? `${name(k.user)}に「どうぞ」と伝えました` : `${name(k.user)}に「あとで」と伝えました`); } catch (e) { O.toast(e.message); } };
  function setKnock(d) {
    if (!d) return; const was = mine; if (d.locks) setLocks(d.locks); knocks = d.knocks ?? []; mine = d.knock?.state === 'wait' ? d.knock : null;
    if (was && !mine) {
      const z = was.zone, l = lockOf(z), r = cfg.rooms[z].name;
      if (d.knock?.state === 'ok') { O.toast(`「どうぞ！」と返事がありました。${r}に入ります`); O.goZone(z); }
      else if (d.knock?.state === 'no') O.toast('いまは取り込み中のようです。急ぎのときは、個別チャットで声をかけてください');
      else if (!l) O.toast(`${r}のロックがはずれました。そのまま入れます`);
      else if (!quit) O.toast('返事がありませんでした。時間をおいて、もう一度ノックしてください');
    } quit = false; if (ask && !ask.full && (!lockOf(ask.zone) || lockOf(ask.zone).open)) ask = null; drawKnock();
  }
  let quit = false;
  function drawKnock() {
    const k = knocks[0], key = JSON.stringify([k, knocks.length, mine, ask]); if (key === knKey) return; knKey = key; kn.hidden = !k && !mine && !ask; if (kn.hidden) return;
    const r = z => cfg.rooms[z].name, set = (t, p, ...bs) => { $('#kn-t').textContent = t; $('#kn-p').textContent = p; $('#kn-row').replaceChildren(...bs.map(([s, f, go]) => { const b = el('button', go ? 'go' : '', s); b.onclick = async () => { if (b.disabled) return; b.disabled = true; try { await f(); } finally { b.disabled = false; } }; return b; })); };
    if (k) set(`🚪 ${name(k.user)}がノックしています`, `${r(k.zone)}に入ってもらいますか？${knocks.length > 1 ? `（ほかに${knocks.length - 1}人）` : ''}`, ['どうぞ', reply(k, true), true], ['あとで', reply(k, false)]);
    else if (mine) set(`🚪 ${r(mine.zone)}をノックしました`, '中の人の返事を待っています…', ['やめる', () => { quit = true; return knock(false); }]);
    else if (ask.full) set(`🚪 ${r(ask.zone)}は使用中です`, cfg.rooms[ask.zone].cap === 1 ? 'ひとりで集中しているところです。用があるときは、個別チャットで声をかけてください' : `定員の${cfg.rooms[ask.zone].cap}人がそろっています。ほかの部屋を選んでください`, ...(ask.id ? [['個別チャット', () => { const id = ask.id; ask = null; drawKnock(); Q.open(id); }, true]] : []), ['ほかの部屋を見る', () => { ask = null; drawKnock(); O.goZone('suite'); }], ['とじる', () => { ask = null; drawKnock(); }]);
    else set(`🔐 ${r(ask.zone)}はロック中です`, '中にいる人がOKすると、入れます', ['🚪 ノックする', () => knock(true), true], ...(ask.id ? [['個別チャット', () => { const id = ask.id; ask = null; drawKnock(); Q.open(id); }]] : []), ['とじる', () => { ask = null; drawKnock(); }]);
  }
  function door(zone, id = null) { if (!cfg || mine?.zone === zone) return; ask = { zone, id: id ?? (cfg.rooms[zone].cap === 1 ? O.occ(zone)[0] : null), full: full(zone) }; drawKnock(); }

  function sync(d, sentAt = Infinity) {
    if (!cfg) return; if (sentAt > acted) setKnock(d); // 押す前に出した通信の返事は、古いので使わない
    const me = Q.me();
    for (const t of d.talks ?? []) {
      if (seen.has(t.id)) continue; seen.add(t.id); if (t.from === me) continue; last = Date.now();
      O.speak(t.from, t.body ?? '🔒 …', t.body == null);
      if (t.to === me) { O.face(t.from); if (!peer && !O.hush()) { if (free() && reachable(t.from)) open(t.from, false); /* 相手の姿がまだ遠くに見えているときは、近くに見えてからひらく（チャットの画面を勝手に出さない） */ else if ($('#chat').hidden) later = { id: t.from, at: Date.now() }; } if (peer === t.from) add({ id: t.id, from: t.from, body: t.body }); }
      else if (t.body != null && !peer && !O.hush() && Date.now() > quiet && free()) { // 通りかかった人にも、ふたりの会話が見える
        const pair = [t.from, t.to].sort().join(); if (heard?.pair !== pair) heard = { pair, rows: [] }; heard.rows.push({ id: t.id, from: t.from, body: t.body }); heard.at = Date.now();
        $('#tb-title').textContent = `💬 ${name(t.from)}と${name(t.to)}`; $('#tb-join').textContent = '話しかける'; $('#tb-note').textContent = '近くの話し声が聞こえています'; noteKey = ''; box.classList.add('listen'); show(true); draw();
      }
    }
  }
  setInterval(() => {
    if (!cfg || document.hidden) return; suites(); drawLock(); if (peer) { note(); if (!reachable(peer)) { O.toast(`${name(peer)}から離れたので、会話をとじました`); close(); } else if (!$('#chat').hidden || O.picking()) close(); }
    if (later && (peer || !$('#chat').hidden || Date.now() - later.at > 120000)) later = null; else if (later && free() && reachable(later.id)) { const { id } = later; later = null; open(id, false); } // 確認画面などを閉じたら、話しかけられた会話をひらく
    if (heard && (Date.now() - heard.at > 20000 || !free() || !heard.pair.split(',').some(id => O.far(id) <= cfg.near + 2))) close();
  }, 500);

  window.officeTalk = { rooms: () => cfg?.rooms ?? {}, shutOut: z => { const l = lockOf(z); return !!l && !l.open; }, zoneAt: (x, z) => Object.keys(cfg?.rooms ?? {}).find(k => { const [a, b, c, d] = cfg.rooms[k].box; return x > a && x < c && z > b && z < d; }) ?? '', door, open, close, sync, init(c) { cfg = c ?? null; }, peer: () => peer, take: (id, m) => { if (peer !== id) return false; add({ id: m.id, from: m.sender_id, body: (m.img && !m.body.startsWith('🖼') ? '🖼 ' : '') + m.body }); return true; }, busy: () => !!peer || !!mine || knocks.length > 0 || Date.now() - last < 20000 };
})();
