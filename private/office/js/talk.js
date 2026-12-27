/* 近くで話す（吹き出し）と部屋のロック：HFS の中（/office/）だけ。
   近くで話した言葉は、そのとき近くにいた人にも見える。部屋をロックすると、中の人だけに見え、外の人には「🔒 …」だけ出る */
(() => {
  const Q = window.officeChat, O = window.__office; if (!Q || !O) return;
  const $ = s => document.querySelector(s), el = (t, c, s) => { const e = document.createElement(t); if (c) e.className = c; if (s != null) e.textContent = s; return e; };
  const box = $('#tb'), log = $('#tb-log'), input = $('#tb-in'), lockBtn = $('#lock-btn'), name = id => Q.san(Q.nameOf(id));
  const QUICK = ['👍', 'なるほど！', 'ありがとう！', 'あとで返しますね'];
  let cfg = null, peer = null, lines = [], heard = null, quiet = 0, locks = [], last = 0, busy = false, noteKey = '';
  const seen = new Set(), room = () => { const [x, z] = O.pos(); return Object.keys(cfg?.rooms ?? {}).find(k => { const b = cfg.rooms[k].box; return x >= b[0] && x <= b[2] && z >= b[1] && z <= b[3]; }) ?? null; };
  const lockOf = z => locks.find(l => l.zone === z), free = () => $('#chat').hidden && !document.querySelector('dialog[open]') && !O.picking() && !O.talking() && !window.officeGuide?.pending();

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
    if (!cfg || O.far(id) > cfg.reach) { close(); Q.open(id); return; }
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
    const f = room(), fb = $('#finger-btn'); fb.hidden = !f || !window.officePlay?.zones()[f] || officePlay.busyZone(f) || (lockOf(f) && !lockOf(f).open);
    const z = f, k = z && lockOf(z), on = !!k?.open; lockBtn.hidden = !z || (k && !on); if (!z) return;
    const s = on ? `🔒 ${cfg.rooms[z].name}：ロック中　はずす` : `🔓 ${cfg.rooms[z].name}をロック`; if (lockBtn.textContent !== s) lockBtn.textContent = s; lockBtn.setAttribute('aria-pressed', on);
  }
  $('#finger-btn').onclick = () => window.officePlay?.invite(null, true, room());
  lockBtn.onclick = async () => {
    const zone = room(); if (!zone || lockBtn.disabled) return; const on = !lockOf(zone)?.open; lockBtn.disabled = true;
    try { await Q.sync(); setLocks((await Q.api('/lock', { zone, on })).locks); O.toast(on ? 'ロックしました。話し声は、この部屋の中の人だけに見えます' : 'ロックをはずしました'); } catch (e) { O.toast(e.message); } finally { lockBtn.disabled = false; }
  };
  function setLocks(l) { locks = l; O.shut(l.map(x => ({ id: x.zone, open: x.open, box: cfg.rooms[x.zone].box, name: cfg.rooms[x.zone].name }))); drawLock(); note(); }

  function sync(d) {
    if (!cfg) return; if (d.locks) setLocks(d.locks); const me = Q.me();
    for (const t of d.talks ?? []) {
      if (seen.has(t.id)) continue; seen.add(t.id); if (t.from === me) continue; last = Date.now();
      O.speak(t.from, t.body ?? '🔒 …', t.body == null);
      if (t.to === me) { O.face(t.from); if (!peer && free()) open(t.from, false); if (peer === t.from) add({ id: t.id, from: t.from, body: t.body }); }
      else if (t.body != null && !peer && Date.now() > quiet && free()) { // 通りかかった人にも、ふたりの会話が見える
        const pair = [t.from, t.to].sort().join(); if (heard?.pair !== pair) heard = { pair, rows: [] }; heard.rows.push({ id: t.id, from: t.from, body: t.body }); heard.at = Date.now();
        $('#tb-title').textContent = `💬 ${name(t.from)}と${name(t.to)}`; $('#tb-join').textContent = '話しかける'; $('#tb-note').textContent = '近くの話し声が聞こえています'; noteKey = ''; box.classList.add('listen'); show(true); draw();
      }
    }
  }
  setInterval(() => {
    if (!cfg || document.hidden) return; drawLock(); if (peer) { note(); if (O.far(peer) > cfg.reach) { O.toast(`${name(peer)}から離れたので、会話をとじました`); close(); } else if (!$('#chat').hidden || O.picking()) close(); }
    if (heard && (Date.now() - heard.at > 20000 || !free() || !heard.pair.split(',').some(id => O.far(id) <= cfg.near + 2))) close();
  }, 500);

  window.officeTalk = { open, close, sync, init(c) { cfg = c ?? null; }, peer: () => peer, take: (id, m) => { if (peer !== id) return false; add({ id: m.id, from: m.sender_id, body: m.body }); return true; }, busy: () => !!peer || Date.now() - last < 20000 };
})();
