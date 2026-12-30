/* 会議の予約：HFS の中（/office/）だけ（ADR 086）。日時・部屋・呼ぶ人を決めておく。知らせと、時間になったら会議をひらくのはサーバー。
   見えるのは、自分が予約した・呼ばれている会議と、「☝️ だれでも」の会議だけ */
(() => {
  const Q = window.officeChat, O = window.__office, C = window.officePlay; if (!Q || !O || !C) return;
  const $ = s => document.querySelector(s), el = (t, c, s) => { const e = document.createElement(t); if (c) e.className = c; if (s != null) e.textContent = s; return e; };
  const name = id => id === Q.me() ? 'あなた' : Q.san(Q.nameOf(id)), LONG = { 15: '15分', 30: '30分', 60: '1時間', 90: '1時間半', 120: '2時間' }, HOLD = 15 * 60000;
  const wall = t => new Date(t).toLocaleString('sv-SE', { timeZone: 'Asia/Tokyo' }).slice(0, 16).split(' '); // 端末の時計の地域によらず、日本時間
  let list = null;
  const row = Object.assign(el('button', '', '📅 会議の予約'), { hidden: true }); $('#rooms').prepend(row);
  const soon = b => Date.parse(b.start) - Date.now() <= HOLD;

  function take(d) {
    const old = list, me = Q.me(); list = d.bookings; const n = list.length; row.textContent = n ? `📅 会議の予約（${n}）` : '📅 会議の予約'; row.hidden = false;
    $('#ck-see').hidden = !n; $('#ck-see').textContent = `予約ずみを見る（${n}）`; if ($('#dl-book').open) draw();
    const add = list.find(b => b.host !== me && !b.no.includes(me) && old && !old.some(x => x.id === b.id)); if (add) O.toast(add.to.includes(me) ? `📅 ${name(add.host)}が、${add.when}のビデオ通話に誘っています` : `☝️ ${name(add.host)}が、${add.when}にだれでも参加できる会議を予約しました`);
  }
  async function read() { try { take(await Q.api('/book')); } catch { /* 次の回に取り直す */ } }

  function card(b) {
    const me = Q.me(), own = b.host === me, no = b.no.includes(me), li = el('li', no ? 'no' : ''), box = el('div', 'row');
    const btn = (t, f, go) => { const x = el('button', go ? 'go' : '', t); x.type = 'button'; x.onclick = async () => { if (x.disabled) return; x.disabled = true; $('#bk-err').textContent = ''; try { await f(x); } catch (e) { $('#bk-err').textContent = e.message; } x.disabled = false; }; box.append(x); };
    const act = a => Q.api('/book/' + b.id, { act: a });
    li.append(el('b', '', b.when), el('span', '', `${b.room}${b.note ? `「${b.note}」` : ''}`), el('small', '', `予約した人：${name(b.host)}`), ...(b.open ? [el('small', '', '☝️ だれでも参加できます')] : []), ...(b.to.length ? [el('small', '', `誘われた人：${b.to.map(id => name(id) + (b.no.includes(id) ? '（来られません）' : '')).join('・')}`)] : []));
    if (soon(b) && !no) btn('部屋に入る', async () => { const d = await act('go'); $('#dl-book').close(); C.enter(d.calls, d.call); }, true);
    const a = el('a', '', '📅 カレンダーに登録'); a.href = b.cal; a.target = '_blank'; a.rel = 'noopener'; box.append(a);
    if (own) { let sure = false; btn('とりやめる', async x => { if (!sure) { sure = true; x.textContent = 'もう一度押すと、とりやめます'; return; } take(await act('cancel')); O.toast(b.to.length ? 'とりやめました。誘った人にも知らせます' : 'とりやめました'); }); }
    else if (b.to.includes(me)) btn(no ? 'やっぱり行けます' : '行けません', async () => take(await act(no ? 'yes' : 'no')));
    li.append(box); return li;
  }
  function draw() { $('#bk-list').replaceChildren(...list.map(card)); $('#bk-none').hidden = list.length > 0; }
  function open() { if (!list) return; $('#bk-err').textContent = ''; draw(); if (!$('#dl-book').open) $('#dl-book').showModal(); read(); }
  row.onclick = e => { e.stopPropagation(); $('#list-x').click(); open(); };
  $('#bk-new').onclick = () => { $('#dl-book').close(); C.invite(null, 'book'); }; $('#ck-see').onclick = () => { $('#dl-call').close(); open(); };

  /* ---- 予約する ---- */
  function fill() { // はじめは、次のちょうどの時刻。前に入れた日時が、まだ先ならそのまま
    const next = wall(Math.ceil((Date.now() + 10 * 60000) / 3600000) * 3600000), [d] = wall(Date.now());
    $('#ck-day').min = d; $('#ck-day').max = wall(Date.now() + 60 * 864e5)[0];
    if (!$('#ck-day').value || !$('#ck-time').value || `${$('#ck-day').value} ${$('#ck-time').value}` <= wall(Date.now()).join(' ')) [$('#ck-day').value, $('#ck-time').value] = next;
    if (!$('#ck-min').children.length) C.chips($('#ck-min'), Object.entries(LONG), '30');
    $('#ck-who').hidden = !Q.has('finger'); C.chips($('#ck-open'), [['pick', '誘った人だけ'], ['open', '☝️ みんな']], 'pick'); any();
  }
  const isAny = () => C.picked($('#ck-open')) === 'open', any = () => { $('#ck-any').hidden = !isAny(); }; $('#ck-open').addEventListener('click', () => { any(); C.where(); $('#cl-err').textContent = ''; });
  async function save(b) {
    const free = isAny(); if (!b.to.length && !free) throw new Error('誘う人を選んでください'); if (!$('#ck-day').value || !$('#ck-time').value) throw new Error('日にちと時刻を選んでください');
    const d = await Q.api('/book', { ...b, open: free, at: `${$('#ck-day').value}T${$('#ck-time').value.slice(0, 5)}`, min: Number(C.picked($('#ck-min'))) }); $('#dl-call').close(); take(d); open(); O.toast(b.to.length ? '予約しました！誘った人にも知らせます' : '予約しました！時間になると、だれでも入れます');
  }

  const asked = new URLSearchParams(location.search).has('book'); if (asked) history.replaceState(null, '', location.pathname);
  let first = asked; const wait = setInterval(async () => { if (!Q.me() || O.picking()) return; clearInterval(wait); if (!Q.has('book')) return; await read(); setInterval(() => { if (!document.hidden && !O.picking()) read(); }, 60000); }, 500);
  if (asked) { const t = setInterval(() => { if (!first) return clearInterval(t); if (list && Q.entered() && !O.picking() && !document.querySelector('dialog[open]') && $('#guide').hidden) { first = false; open(); } }, 700); }
  window.officeBook = { any: () => Q.has('finger') && isAny(), fill, save, open, read, list: () => list };
})();
