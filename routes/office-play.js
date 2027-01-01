// routes/office-play.js — 🏢 置き手紙・なかよし度・会議に呼ぶ（ADR 066）。routes/office.js から組み込む
//   POST /letters          … {to, item, body} 相手の席に置く
//   GET  /letters          … 自分に届いた、まだ開けていないもの（中身は返さない）
//   POST /letters/:id/open … 開ける（中身が返る・自分あてだけ）
//   GET  /bond/:peer       … ふたりのなかよし度。ふたり以外には出さない（管理者も）
//   POST /calls            … {to: [id], zone, note} 会議に呼ぶ ／ {open: true, zone, note} この指とまれ（だれでも入れる・ADR 068）
//   POST /calls/:id        … {answer: join|later|end|here|invite, to} here は、通話中（画面が裏）でも参加中だと知らせる
//   GET/PUT /rooms         … 部屋の通話 URL（最高管理者だけ）
// 呼びかけは 15 分で消えるので、サーバーのメモリだけに持つ。順位や、だれかの点の一覧は作らない。
const { randomUUID } = require('crypto');
const supabase = require('../supabase');
const { requireSuperAdmin } = require('../auth');
const U = require('../utils/office');
const P = require('../utils/office-play');
const push = require('../utils/office-push');
const N = require('../utils/office-notify');
const L = require('../utils/office-lock');
const { notifyMember } = require('../utils/member-notify');
const F = require('../utils/office-features');
const { sendCall } = require('../utils/office-chatwork');

const calls = new Map();   // id → {id, from, zone, note, at, open, who: {user_id: 'wait'|'join'|'later'}, seen: {user_id: 時刻}, again: {user_id: 呼び直した時刻}}
const tickets = new Map(); // `会議の id:user_id` → {url, ticket, at} まだ使っていない入場券（ADR 069）
const pinged = new Map();  // `種類:user_id` → 最後に Chatwork で知らせた時刻（同じ人へ続けて送らない）
let rooms = null; let roomsAt = 0;

module.exports = function officePlay(router, { wrap, ok, gate, isOnline, isHere, noCall, members, barred, keepLock, locked, reserved, inside }) {
  /** なかよし度を足す。失敗しても、手紙やチャットそのものは止めない */
  async function bond(user, peer, kind) {
    if (!(await F.isOpen('bond'))) return;
    try { ok(await supabase.rpc('office_bond_add', { p_user: user, p_peer: peer, p_kind: kind, p_day: U.jst(Date.now()).date, p_points: P.POINTS[kind] })); } catch (e) { console.error('[office] なかよし度', e.message); }
  }
  async function levels(me) {
    if (!(await F.isOpen('bond'))) return {};
    const rows = ok(await supabase.from('office_bonds').select('user_a, user_b, points').or(`user_a.eq.${me},user_b.eq.${me}`));
    return Object.fromEntries(rows.map((r) => [r.user_a === me ? r.user_b : r.user_a, P.levelOf(r.points).level]));
  }
  const letters = async (me) => ok(await supabase.from('office_letters').select('id, sender_id, item').eq('recipient_id', me).is('opened_at', null).order('id').limit(50));
  async function roomUrls() {
    if (!rooms || Date.now() - roomsAt > 60000) { rooms = Object.fromEntries(ok(await supabase.from('office_rooms').select('zone, url')).map((r) => [r.zone, r.url])); roomsAt = Date.now(); }
    return rooms;
  }
  /** 通話の URL。ロック中は、入れる人だけに 1 回きりの入場券を付ける。ロックしていないときに配ると、あとでロックしても入れてしまうので付けない */
  function talkUrl(c, me, url, now) {
    const key = L.secret(); const m = L.meetingOf(url); if (!key || !m || !locked(c.zone)) return url;
    const k = `${c.id}:${me}`; let t = tickets.get(k);
    if (!t || t.url !== url || now - t.at > L.TICKET_KEEP_MS) { t = { url, at: now, ticket: L.makeTicket(key, m, now) }; tickets.set(k, t); }
    return `${url}#office=${t.ticket}`;
  }
  /** 自分が呼んだ・呼ばれた会議と、「この指とまれ」。人を選んで呼んだ会議は、関係のない人には出さない */
  async function callsFor(me) {
    const now = Date.now();
    for (const [k, t] of tickets) if (now - t.at > L.TICKET_MS) tickets.delete(k);
    for (const c of calls.values()) {
      if (c.who[me] === 'join') c.seen[me] = now;
      if (c.open) for (const id of Object.keys(c.who)) if (now - c.seen[id] > P.LIVE_MS) delete c.who[id];
      if (!P.isLive(c, now)) calls.delete(c.id);
    }
    const mine = [...calls.values()].filter((c) => c.open || c.from === me || c.who[me]);
    if (!mine.length) return [];
    const urls = await roomUrls();
    return mine.map(({ seen, again, ...c }) => {
      const shut = barred(me, c.zone);   // ロックの外の人には、話の中身も通話 URL も渡さない
      return { ...c, note: shut ? '' : c.note, room: P.ZONES[c.zone], url: !shut && urls[c.zone] ? talkUrl(c, me, urls[c.zone], now) : null, ...(shut ? { shut: true } : {}) };
    });
  }
  const active = async (id) => U.isUuid(id) && ok(await supabase.from('users').select('id').eq('id', id).eq('is_active', true).maybeSingle());

  router.get('/letters', wrap(async (req, res, me) => res.json({ letters: await letters(me) })));

  router.post('/letters', gate('letter'), wrap(async (req, res, me) => {
    const l = P.cleanLetter(req.body); const { to } = req.body;
    if (!l) return res.status(400).json({ error: 'ひとことを1〜200文字で入れてください' });
    if (to === me || !(await active(to))) return res.status(404).json({ error: '相手が見つかりませんでした' });
    const today = new Date(`${U.jst(Date.now()).date}T00:00:00+09:00`).toISOString();
    const sent = ok(await supabase.from('office_letters').select('recipient_id').eq('sender_id', me).gte('created_at', today));
    if (sent.filter((x) => x.recipient_id === to).length >= 3 || sent.length >= 30) return res.status(429).json({ error: '今日はもうたくさん置きました。続きは明日にしましょう' });
    ok(await supabase.from('office_letters').insert({ sender_id: me, recipient_id: to, ...l }));
    res.json({ ok: true });
    if (!isOnline(to)) push.pushTo([to], { title: `${U.withSan(U.callName(req.user))}が、あなたの席に${P.ITEMS[l.item]}を置きました`, body: 'オフィスで開けてみてください！', tag: 'office-letter', url: '/office/' });
    await reach('letter', P.LETTER_PING_MS, [to], (name, url) => P.letterText(name, U.withSan(U.callName(req.user)), P.ITEMS[l.item], url));   // 1 日 1 回まで。中身は書かない
  }));

  router.post('/letters/:id/open', wrap(async (req, res, me) => {
    if (!/^\d{1,15}$/.test(req.params.id)) return res.status(404).json({ error: '手紙が見つかりませんでした' });
    const l = ok(await supabase.from('office_letters').update({ opened_at: new Date().toISOString() }).eq('id', Number(req.params.id)).eq('recipient_id', me).is('opened_at', null).select('id, sender_id, item, body, created_at'))[0];
    if (!l) return res.status(404).json({ error: 'この手紙は、もう開いています' });
    await bond(l.sender_id, me, 'letter');   // 置いただけでなく、読まれたときに上がる
    res.json({ letter: l });
  }));

  router.get('/bond/:peer', gate('bond'), wrap(async (req, res, me) => {
    const { peer } = req.params;
    if (!U.isUuid(peer) || peer === me) return res.status(400).json({ error: '相手が正しくありません' });
    const [a, b] = P.pair(me, peer);
    const [row, log] = await Promise.all([
      supabase.from('office_bonds').select('points').eq('user_a', a).eq('user_b', b).maybeSingle().then(ok),
      supabase.from('office_bond_log').select('kind').eq('user_id', me).eq('peer_id', peer).eq('day', U.jst(Date.now()).date).then(ok),
    ]);
    res.json({ ...P.levelOf(row?.points), today: log.map((x) => x.kind) });
  }));

  /** 呼ばれた人に知らせる。端末のお知らせに加えて、オフィスにいない人には Chatwork（なければ Slack）の個別でも送る。
   *  夜 22 時〜朝 8 時は送らない・同じ人へは 10 分に 1 回まで・届かないときも管理者へは転送しない。話の中身と通話 URL は書かない */
  async function summon(user, c, to) {
    const who = U.withSan(U.callName(user)); const room = P.ZONES[c.zone];
    push.pushTo(to.filter((id) => !isOnline(id)), { title: `${who}がビデオ通話に誘っています`, body: `${room}${c.note ? `「${c.note}」` : ''}`, tag: 'office-call', url: P.roomPath(c.zone) });
    await reach('call', P.PING_MS, to, null, (rows) => sendCall(user, rows, room, U.appBase() + P.roomPath(c.zone)));   // 本人の名前 → 全体チャット → 今までどおり（ADR 075）
  }
  /** オフィスにいない人へ、Chatwork（なければ Slack）の個別で知らせる。all を渡すと、送り方をまるごと任せる。key は「同じ知らせ」を見分ける名前 */
  async function reach(kind, gap, to, text, all, key = kind) {
    const now = Date.now(); const base = U.appBase();
    if (!base.startsWith('https://') || !U.canAnnounce(now) || !(await F.isOpen('ping'))) return;
    for (const [k, at] of pinged) if (now - at > P.LETTER_PING_MS) pinged.delete(k);
    const far = to.filter((id) => !isHere(id) && !(now - pinged.get(`${key}:${id}`) < gap)); if (!far.length) return;
    far.forEach((id) => pinged.set(`${key}:${id}`, now));
    try {
      const rows = ok(await supabase.from('users').select('id, full_name, nickname, chatwork_dm_id, chatwork_direct_room_id, slack_dm_id').in('id', await N.wanting(far, kind)).eq('is_active', true));
      if (!rows.length) return;
      if (all) return await all(rows);
      for (const u of rows) {
        const body = text(U.withSan(U.callName(u)), `${base}/office/`);
        const r = await notifyMember(u, { chatwork: body, slack: body }, { privateOnly: true, noForward: true });
        if (!r.ok) console.warn('[office] お知らせが届きませんでした', r.reason);
      }
    } catch (e) { console.error('[office] お知らせ', e.message); }
  }

  router.post('/calls', wrap(async (req, res, me) => {
    const open = req.body.open === true; const now = Date.now(); const note = req.body.note ? U.cleanBody(req.body.note) : ''; const list = P.roomsFor(req.body.zone);
    const all = new Set((await members()).map((u) => u.id));
    const to = !open && Array.isArray(req.body.to) ? [...new Set(req.body.to)].filter((id) => id !== me && all.has(id)) : [];
    if (!list.length || (!open && !to.length) || to.length > 20 || note === null || note.length > 60) return res.status(400).json({ error: '誘う人と部屋を選んでください（20人まで・ひとことは60文字まで）' });
    const issue = P.roomIssue(list, to.length + 1, open); if (issue) return res.status(400).json({ error: issue });
    const shy = to.filter(noCall); if (shy.length) return res.status(409).json({ error: await shyText(shy) });
    if (open && !(await F.isOpen('finger'))) return res.status(410).json({ error: '「みんなを誘う」は、いまお休みしています' });
    await callsFor(me);   // 期限切れを片づける
    const zone = P.capOf(list[0]) ? await freeSuite(list, me, to) : list[0];
    if (!zone) return res.status(409).json({ error: `${P.capOf(list[0])}人部屋は、いま全部使われています。別の部屋を選んでください` });
    if ([...calls.values()].some((c) => c.zone === zone)) return res.status(409).json({ error: `${P.ZONES[zone]}は、いま使われています。別の部屋を選んでください` });
    if (barred(me, zone)) return res.status(409).json({ error: `${P.ZONES[zone]}は、いまロック中です。別の部屋を選んでください` });
    const held = await reserved(zone, me); if (held) return res.status(409).json({ error: `${P.ZONES[zone]}は、${held}に予約が入っています。別の部屋を選んでください` });
    if ([...calls.values()].some((c) => c.zone === zone)) return res.status(409).json({ error: `${P.ZONES[zone]}は、いま使われています。別の部屋を選んでください` });   // 予約を見ているあいだに、だれかがひらいたとき
    if ([...calls.values()].some((c) => c.from === me)) return res.status(409).json({ error: 'ほかのビデオ通話に誘っている途中です。先にそちらを終わりにしてください' });
    const c = { id: randomUUID(), from: me, zone, note, at: now, open, who: open ? { [me]: 'join' } : Object.fromEntries(to.map((id) => [id, 'wait'])), seen: { [me]: now } };
    if (open) quit(me);
    calls.set(c.id, c);
    res.json({ calls: await callsFor(me) });
    if (!open) await summon(req.user, c, to);
  }));

  router.post('/calls/:id', wrap(async (req, res, me) => {
    await callsFor(me);
    const c = calls.get(req.params.id); const { answer } = req.body;
    tickets.delete(`${req.params.id}:${me}`);   // 通話をひらくたびに届く。入場券は 1 回きりなので、次の分を作り直す
    if (!c || (!c.open && c.from !== me && !c.who[me])) return res.status(404).json({ error: 'この呼びかけは終わりました' });
    if (c.open && answer === 'join' && barred(me, c.zone)) return res.status(409).json({ error: 'この部屋は、いまロック中です' });
    if (answer === 'invite') {   // 始まっている会議に、人を足す（中にいる人だけ）
      if (c.from !== me && c.who[me] !== 'join') return res.status(403).json({ error: '人を誘えるのは、ビデオ通話に入っている人だけです' });
      if (barred(me, c.zone)) return res.status(409).json({ error: 'この部屋は、いまロック中です' });
      const all = new Set((await members()).map((u) => u.id));
      // 参加ずみでも、通話に入れていないことがあるので、もう一度呼べる（同じ人へは 1 分に 1 回）。自分が抜けた会議では、残っている人を呼び直さない
      const now = Date.now(); const again = c.again || (c.again = {}); const back = (id) => c.who[id] === 'join' && (!c.open || c.who[me] === 'join');
      const add = Array.isArray(req.body.to) ? [...new Set(req.body.to)].filter((id) => id !== me && id !== c.from && all.has(id) && (back(id) || !['wait', 'join'].includes(c.who[id]))) : [];
      if (!add.length || new Set([...Object.keys(c.who), ...add]).size > 20) return res.status(400).json({ error: '誘う人を選んでください（全部で20人まで）' });
      const shy = add.filter(noCall); if (shy.length) return res.status(409).json({ error: await shyText(shy) });
      const cap = P.capOf(c.zone); if (cap && new Set([c.from, ...Object.keys(c.who).filter((id) => c.who[id] !== 'later'), ...add]).size > cap) return res.status(409).json({ error: `${P.ZONES[c.zone]}は、${cap}人までです。広い部屋でひらき直してください` });
      if (add.some((id) => back(id) && now - again[id] < 60000)) return res.status(429).json({ error: 'いま呼び直したところです。1分ほど待ってください' });
      for (const id of add) { if (back(id)) again[id] = now; c.who[id] = 'wait'; }
      if (!c.open) c.at = Date.now();   // 呼ばれた人が返事をする 15 分を、数え直す
      res.json({ calls: await callsFor(me) });
      return summon(req.user, c, add);
    }
    if (answer === 'end' && c.from === me) calls.delete(c.id);
    else if (answer === 'here') { if (c.who[me] === 'join' || c.from === me) keepLock(me); }   // 時刻は callsFor で付いている
    else if (c.open && answer === 'later') { delete c.who[me]; tidy(c); }
    else if (c.open && answer === 'join' && c.who[me] !== 'join') { quit(me); c.who[me] = 'join'; c.seen[me] = Date.now(); for (const id of Object.keys(c.who)) if (id !== me && c.who[id] === 'join') await bond(me, id, 'meet'); }
    else if (c.open && answer === 'join') c.seen[me] = Date.now();
    else if ((answer === 'join' || answer === 'later') && c.who[me]) {
      const first = answer === 'join' && c.who[me] !== 'join'; c.who[me] = answer;
      if (first) for (const id of [c.from, ...Object.keys(c.who).filter((x) => x !== me && c.who[x] === 'join')]) await bond(me, id, 'meet');
    } else return res.status(400).json({ error: '返事が正しくありません' });
    res.json({ calls: await callsFor(me) });
  }));

  router.get('/rooms', requireSuperAdmin, wrap(async (req, res) => res.json({ zones: P.ZONES, rooms: await roomUrls() })));
  router.put('/rooms', requireSuperAdmin, wrap(async (req, res) => {
    const { zone } = req.body; const url = await P.roomUrlOf(req.body.url);
    if (!Object.hasOwn(P.ZONES, String(zone)) || (req.body.url && !url)) return res.status(400).json({ error: '部屋か、参加URLの形が正しくありません' });
    ok(url ? await supabase.from('office_rooms').upsert({ zone, url, updated_at: new Date().toISOString() }) : await supabase.from('office_rooms').delete().eq('zone', zone));
    rooms = null; res.json({ ok: true, rooms: await roomUrls() });
  }));

  /** 個室の空きを1つ選ぶ。関係のない人がいる・会議中・鍵がかかっている・もうすぐ予約がある部屋は飛ばす。自分がいる部屋を先に */
  async function freeSuite(list, me, to) {
    const ok_ = (z) => ![...calls.values()].some((c) => c.zone === z) && !barred(me, z) && inside(z).every((id) => id === me || to.includes(id));
    for (const z of [...list].sort((a, b) => inside(b).includes(me) - inside(a).includes(me))) if (ok_(z) && !(await reserved(z, me)) && ok_(z)) return z;
    return null;
  }
  async function shyText(ids) { const by = new Map((await members()).map((u) => [u.id, u])); return `${ids.map((id) => U.withSan(U.callName(by.get(id)))).join('・')}は、いまビデオ通話には誘えません。まずはチャットで声をかけてみましょう`; }
  /** まだ返事をしていないお誘い。別のタブを見ている本人へ、だれからかだけを渡す（ひとこと・URLは渡さない） */
  const waiting = (me) => [...calls.values()].filter((c) => !c.open && c.who[me] === 'wait' && P.isLive(c, Date.now())).map((c) => ({ kind: c.booking ? 'book' : 'call', from: c.from, at: c.at }));
  /** 会議に参加しているか（名札に「通話中」と出す） */
  const inCall = (id) => [...calls.values()].some((c) => P.isLive(c, Date.now()) && (c.who[id] === 'join' || (c.from === id && !c.open && Object.values(c.who).includes('join'))));
  /** ほかの「この指とまれ」から抜ける（同時に入れるのは 1 つ） */
  function quit(me) { for (const c of calls.values()) if (c.open && c.who[me]) { delete c.who[me]; tidy(c); } }
  /** だれもいなくなった「この指とまれ」を片づける。予約からひらいたものは、来る人を待つ */
  function tidy(c) { if (!Object.keys(c.who).length && !(c.booking && P.isLive(c, Date.now()))) calls.delete(c.id); }
  /** オフィスを閉じた。通話には残っていることがあるので、5 分だけ待つ */
  function leave(me) { for (const c of calls.values()) if (c.who[me] === 'join') c.seen[me] = Math.min(c.seen[me] || 0, Date.now() - P.LIVE_MS + 5 * 60000); }
  /** その部屋の会議に呼ばれているか（ロック中でも入ってよい人） */
  const called = (me, zone) => [...calls.values()].some((c) => c.zone === zone && P.isLive(c, Date.now()) && (c.from === me || !!c.who[me]));

  /** 予約した会議をひらく（ADR 086）。もうひらいていれば、それを返す。だれが先に来ても、呼んだ人は予約した人。open は「☝️ だれでも」＝この指とまれ */
  function openCall(b, to, me) {
    const now = Date.now(); for (const c of calls.values()) if (!P.isLive(c, now)) calls.delete(c.id);
    const was = [...calls.values()].find((c) => c.booking === b.id);
    if (was) { if (me && me !== b.host_id && !was.who[me]) was.who[me] = 'wait'; return was; }
    if ([...calls.values()].some((c) => c.zone === b.zone)) return { error: `${P.ZONES[b.zone]}は、まだ前の会議で使われています。終わるまで、少し待ってください` };
    const c = { id: randomUUID(), booking: b.id, from: b.host_id, zone: b.zone, note: b.note, at: b.open ? Math.max(now, Date.parse(b.starts_at)) : now, open: !!b.open, who: Object.fromEntries([...new Set([...to, ...(me && me !== b.host_id ? [me] : [])])].map((id) => [id, 'wait'])), seen: { [b.host_id]: now } };
    calls.set(c.id, c); return c;
  }

  return { waiting, openCall, bond, reach, levels, letters, callsFor, called, inCall, leave, roomUrls };
};
