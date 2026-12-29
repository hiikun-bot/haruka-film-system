// routes/office-book.js — 📅 会議の予約（ADR 086）。routes/office.js から組み込む
//   GET  /book       … 自分が予約した・呼ばれている会議と、「☝️ だれでも」の会議（ほかの予約は出さない）
//   POST /book       … {at: '2027-01-07T21:00'（日本時間）, min, zone, to: [id], note, open: true＝だれでも参加できる}
//   POST /book/:id   … {act: cancel（予約した人だけ）| no | yes（呼ばれた人だけ）| go（部屋に入る）}
// 1 分ごとに、予約の知らせ・10 分前の知らせ・時間になったら会議をひらく、を行う。
const supabase = require('../supabase');
const U = require('../utils/office');
const P = require('../utils/office-play');
const K = require('../utils/office-book');
const N = require('../utils/office-notify');
const F = require('../utils/office-features');
const push = require('../utils/office-push');
const { sendCall } = require('../utils/office-chatwork');
const { notifyMember } = require('../utils/member-notify');

const COLS = 'id, host_id, zone, note, open, starts_at, ends_at, invitees, declined, told_at, reminded_at, started_at, cancelled_at, cancel_told_at';
const PEOPLE = 'id, full_name, nickname, chatwork_dm_id, chatwork_direct_room_id, slack_dm_id';

module.exports = function officeBook(router, { wrap, ok, gate, members, openCall, callsFor }) {
  const iso = (t) => new Date(t).toISOString();
  const coming = async () => ok(await supabase.from('office_bookings').select(COLS).gt('ends_at', iso(Date.now())).limit(500)).map((b) => ({ ...b, invitees: b.invitees.filter((id) => id !== b.host_id) })).sort((a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at));
  const live = async () => (await coming()).filter((b) => !b.cancelled_at);
  const going = (b) => b.invitees.filter((id) => !b.declined.includes(id));
  const inIt = (b, me) => b.host_id === me || b.invitees.includes(me);
  // だれでも参加できる会議は全員に見せる。ただし、だれを呼んだか・だれが来られないかは、当人たちだけ
  const toView = (me) => (b) => ({ id: b.id, open: !!b.open, host: b.host_id, zone: b.zone, room: P.ZONES[b.zone], note: b.note, start: b.starts_at, end: b.ends_at, when: K.when(b.starts_at, b.ends_at), to: inIt(b, me) ? b.invitees : [], no: inIt(b, me) ? b.declined : [], cal: K.calUrl(b, P.ZONES[b.zone], U.appBase() + P.roomPath(b.zone)) });
  const mine = async (me) => ({ bookings: (await live()).filter((b) => b.open || inIt(b, me)).map(toView(me)) });

  let line = Promise.resolve();   // 同じ部屋・同じ時間の予約が同時に来ても重ならないよう、1 つずつ順番に
  const inTurn = (f) => { const p = line.then(f); line = p.catch(() => {}); return p; };

  /** その部屋が、もうすぐ・いま予約で使われるか（呼ばれている人・予約した人は使ってよい）。読めないときは止めない */
  async function reserved(zone, me) {
    try {
      if (!(await F.isOpen('book'))) return null;
      const now = Date.now(); const b = (await live()).find((x) => x.zone === zone && Date.parse(x.starts_at) - now < K.HOLD_MS && x.host_id !== me && !x.invitees.includes(me));
      return b ? `${K.hm(b.starts_at)}〜${K.hm(b.ends_at)}` : null;
    } catch (e) { console.error('[office] 予約の確認', e.message); return null; }
  }

  router.get('/book', gate('book'), wrap(async (req, res, me) => res.json(await mine(me))));

  router.post('/book', gate('book'), wrap(async (req, res, me) => {
    const { at, min } = req.body; const rooms = P.roomsFor(req.body.zone); const now = Date.now(); const note = req.body.note ? U.cleanBody(req.body.note) : ''; const open = req.body.open === true;
    const all = new Set((await members()).map((u) => u.id));
    const to = Array.isArray(req.body.to) ? [...new Set(req.body.to)].filter((id) => id !== me && all.has(id)) : [];
    if (!rooms.length || (!open && !to.length) || to.length > K.MAX_WHO || note === null || note.length > 60) return res.status(400).json({ error: '誘う人と部屋を選んでください（20人まで・ひとことは60文字まで）' });
    const issue = P.roomIssue(rooms, to.length + 1, open); if (issue) return res.status(400).json({ error: issue });
    if (open && !(await F.isOpen('finger'))) return res.status(410).json({ error: '「みんなを誘う」は、いまお休みしています' });
    const t = K.checkTime(at, min, now); if (t.error) return res.status(400).json({ error: t.error });
    // 呼ぶ人なしの「だれでも」は、予約した本人だけを入れておく（表の決まりで空にできない。読むときに外す）
    const row = { host_id: me, zone: rooms[0], open, note: note.replace(/\s*\n\s*/g, ' '), starts_at: iso(t.start), ends_at: iso(t.end), invitees: to.length ? to : [me], declined: [] };
    const bad = await inTurn(async () => {
      const list = await live();
      if (list.filter((b) => b.host_id === me).length >= K.MAX_OPEN) return `予約できるのは、1人${K.MAX_OPEN}件までです`;
      const hitOf = (z) => list.find((b) => b.zone === z && K.overlaps(b, row)); const zone = rooms.find((z) => !hitOf(z)) || rooms[0]; row.zone = zone; const hit = hitOf(zone);   // 個室は、その時間に空いている部屋にする
      if (hit) return rooms.length > 1 ? `${P.capOf(zone)}人部屋は、その時間は全部予約が入っています。別の時刻か部屋を選んでください` : `${P.ZONES[zone]}は、${K.when(hit.starts_at, hit.ends_at)}に予約が入っています。別の時刻か部屋を選んでください`;
      ok(await supabase.from('office_bookings').insert(row)); return null;
    });
    if (bad) return res.status(409).json({ error: bad });
    res.json(await mine(me));
    await tick();
  }));

  router.post('/book/:id', gate('book'), wrap(async (req, res, me) => {
    const { act } = req.body; const id = /^\d{1,15}$/.test(req.params.id) ? Number(req.params.id) : 0;
    const find = async () => (await live()).find((x) => x.id === id && (x.open || inIt(x, me)));
    const b = id && await find(); if (!b) return res.status(404).json({ error: 'この予約は、もうありません' });
    const own = b.host_id === me; const set = (v) => supabase.from('office_bookings').update(v).eq('id', id).then(ok);
    if (act === 'cancel' && own) {
      await set({ cancelled_at: iso(Date.now()) }); res.json(await mine(me)); return await tick();
    }
    if ((act === 'no' || act === 'yes') && b.invitees.includes(me)) {
      const first = await inTurn(async () => { const x = await find(); if (!x) return false; const was = x.declined.includes(me); await set({ declined: [...x.declined.filter((v) => v !== me), ...(act === 'no' ? [me] : [])] }); return act === 'no' && !was; });
      res.json(await mine(me));
      if (first) push.pushTo([b.host_id], { title: `${U.withSan(U.callName(req.user))}は、会議に来られないそうです`, body: K.when(b.starts_at, b.ends_at), tag: `office-book-${id}`, url: '/office/?book=1' });
      return undefined;
    }
    if (act === 'go') {
      if (Date.parse(b.starts_at) - Date.now() > K.HOLD_MS) return res.status(409).json({ error: '部屋に入れるのは、始まる15分前からです' });
      const c = openCall(b, going(b), me); if (c.error) return res.status(409).json({ error: c.error });
      return res.json({ call: c.id, calls: await callsFor(me) });
    }
    return res.status(400).json({ error: '操作が正しくありません' });
  }));

  /** 1 回だけ進める印。同じ予約を 2 か所で同時に見ても、印を付けられた 1 回だけが送る */
  const claim = async (b, col) => ok(await supabase.from('office_bookings').update({ [col]: iso(Date.now()) }).eq('id', b.id).is(col, null).select('id')).length > 0;
  const people = async (ids) => (ids.length ? ok(await supabase.from('users').select(PEOPLE).in('id', ids).eq('is_active', true)) : []);
  /** 予約した・とりやめた：本人の名前で個別 → 全体チャット（ひとことは書かない）→ システムの名前で個別（ADR 075 と同じ順番） */
  async function tellAll(b, ids, title, text) {
    const room = P.ZONES[b.zone]; const url = U.appBase() + P.roomPath(b.zone); const host = (await people([b.host_id]))[0]; if (!host || !ids.length) return;
    push.pushTo(ids, { title: `${U.withSan(U.callName(host))}${title}`, body: `${K.when(b.starts_at, b.ends_at)}　${room}`, tag: `office-book-${b.id}`, url: '/office/?book=1' });
    const rows = await reachable(ids); if (rows.length) await sendCall(host, rows, room, url, (to, from, open) => text(to, from, b, room, url, open));
  }
  const reachable = async (ids) => (U.appBase().startsWith('https://') && await F.isOpen('ping') ? people(await N.wanting(ids, 'book')) : []);
  async function remind(b) {
    const room = P.ZONES[b.zone]; const url = U.appBase() + P.roomPath(b.zone); const ids = [b.host_id, ...going(b)];
    push.pushTo(ids, { title: 'もうすぐ、会議の時間です', body: `${K.when(b.starts_at, b.ends_at)}　${room}`, tag: `office-book-${b.id}`, url: P.roomPath(b.zone) });
    for (const u of await reachable(ids)) { const body = K.remindText(U.withSan(U.callName(u)), b, room, url); const r = await notifyMember(u, { chatwork: body, slack: body }, { privateOnly: true, noForward: true }); if (!r.ok) console.warn('[office] お知らせが届きませんでした', r.reason); }
  }
  async function step(b) {
    const now = Date.now(); const start = Date.parse(b.starts_at); const day = U.canAnnounce(now);   // 夜 22 時〜朝 8 時は送らない
    if (b.cancelled_at) {   // まだ知らせていない予約なら、とりやめも知らせない
      if (day && b.told_at && !b.cancel_told_at && await claim(b, 'cancel_told_at')) await tellAll(b, going(b), 'の会議は、とりやめになりました', (to, from, x, room, url, open) => K.cancelText(to, from, x, room, open));
      return;
    }
    let fresh = false;
    if (day && !b.told_at && await claim(b, 'told_at')) { fresh = true; await tellAll(b, going(b), 'が、会議の予約をしました', K.bookText); }
    // 始まる直前に予約したときは、いま知らせたばかりなので、10 分前の知らせは出さない
    if (!b.reminded_at && start - now <= K.REMIND_MS && start > now && await claim(b, 'reminded_at') && day && !fresh) await remind(b);
    if (!b.started_at && start <= now) { const c = openCall(b, going(b)); if (!c.error && await claim(b, 'started_at') && day) push.pushTo([b.host_id, ...going(b)], { title: '会議の時間になりました', body: P.ZONES[b.zone], tag: `office-book-${b.id}`, url: P.roomPath(b.zone) }); }
  }
  let busy = null;
  function tick() {   // 動いている途中に頼まれたら、終わってからもう一度だけ見る
    busy = (busy || Promise.resolve()).then(async () => {
      try { if (!(await F.isOpen('book'))) return; for (const b of await coming()) try { await step(b); } catch (e) { console.error('[office] 予約の知らせ', e.message); } } catch (e) { if (!['42P01', 'PGRST205'].includes(e.code)) console.error('[office] 予約', e.message); }
    });
    return busy;
  }
  if (process.env.NODE_ENV !== 'test') setInterval(tick, 60000).unref();
  return { reserved, tick };
};
