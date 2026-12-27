// routes/office-play.js — 🏢 置き手紙・なかよし度・会議に呼ぶ（ADR 066）。routes/office.js から組み込む
//   POST /letters          … {to, item, body} 相手の席に置く
//   GET  /letters          … 自分に届いた、まだ開けていないもの（中身は返さない）
//   POST /letters/:id/open … 開ける（中身が返る・自分あてだけ）
//   GET  /bond/:peer       … ふたりのなかよし度。ふたり以外には出さない（管理者も）
//   POST /calls            … {to: [id], zone, note} 会議に呼ぶ
//   POST /calls/:id        … {answer: join|later|end}
//   GET/PUT /rooms         … 部屋の通話 URL（最高管理者だけ）
// 呼びかけは 15 分で消えるので、サーバーのメモリだけに持つ。順位や、だれかの点の一覧は作らない。
const { randomUUID } = require('crypto');
const supabase = require('../supabase');
const { requireSuperAdmin } = require('../auth');
const U = require('../utils/office');
const P = require('../utils/office-play');
const push = require('../utils/office-push');

const calls = new Map();   // id → {id, from, zone, note, at, who: {user_id: 'wait'|'join'|'later'}}
let rooms = null; let roomsAt = 0;

module.exports = function officePlay(router, { wrap, ok, isOnline, members }) {
  /** なかよし度を足す。失敗しても、手紙やチャットそのものは止めない */
  async function bond(user, peer, kind) {
    try { ok(await supabase.rpc('office_bond_add', { p_user: user, p_peer: peer, p_kind: kind, p_day: U.jst(Date.now()).date, p_points: P.POINTS[kind] })); } catch (e) { console.error('[office] なかよし度', e.message); }
  }
  async function levels(me) {
    const rows = ok(await supabase.from('office_bonds').select('user_a, user_b, points').or(`user_a.eq.${me},user_b.eq.${me}`));
    return Object.fromEntries(rows.map((r) => [r.user_a === me ? r.user_b : r.user_a, P.levelOf(r.points).level]));
  }
  const letters = async (me) => ok(await supabase.from('office_letters').select('id, sender_id, item').eq('recipient_id', me).is('opened_at', null).order('id').limit(50));
  async function roomUrls() {
    if (!rooms || Date.now() - roomsAt > 60000) { rooms = Object.fromEntries(ok(await supabase.from('office_rooms').select('zone, url')).map((r) => [r.zone, r.url])); roomsAt = Date.now(); }
    return rooms;
  }
  /** 自分が呼んだ・呼ばれた会議。関係のない人には出さない */
  async function callsFor(me) {
    for (const c of calls.values()) if (Date.now() - c.at > P.CALL_MS) calls.delete(c.id);
    const mine = [...calls.values()].filter((c) => c.from === me || c.who[me]);
    if (!mine.length) return [];
    const urls = await roomUrls();
    return mine.map((c) => ({ ...c, room: P.ZONES[c.zone], url: urls[c.zone] || null }));
  }
  const active = async (id) => U.isUuid(id) && ok(await supabase.from('users').select('id').eq('id', id).eq('is_active', true).maybeSingle());

  router.get('/letters', wrap(async (req, res, me) => res.json({ letters: await letters(me) })));

  router.post('/letters', wrap(async (req, res, me) => {
    const l = P.cleanLetter(req.body); const { to } = req.body;
    if (!l) return res.status(400).json({ error: 'ひとことを1〜200文字で入れてください' });
    if (to === me || !(await active(to))) return res.status(404).json({ error: '相手が見つかりませんでした' });
    const today = new Date(`${U.jst(Date.now()).date}T00:00:00+09:00`).toISOString();
    const sent = ok(await supabase.from('office_letters').select('recipient_id').eq('sender_id', me).gte('created_at', today));
    if (sent.filter((x) => x.recipient_id === to).length >= 3 || sent.length >= 30) return res.status(429).json({ error: '今日はもうたくさん置きました。続きは明日にしましょう' });
    ok(await supabase.from('office_letters').insert({ sender_id: me, recipient_id: to, ...l }));
    res.json({ ok: true });
    if (!isOnline(to)) push.pushTo([to], { title: `${U.withSan(U.callName(req.user))}が、あなたの席に${P.ITEMS[l.item]}を置きました`, body: 'オフィスで開けてみてください！', tag: 'office-letter', url: '/office/' });
  }));

  router.post('/letters/:id/open', wrap(async (req, res, me) => {
    if (!/^\d{1,15}$/.test(req.params.id)) return res.status(404).json({ error: '手紙が見つかりませんでした' });
    const l = ok(await supabase.from('office_letters').update({ opened_at: new Date().toISOString() }).eq('id', Number(req.params.id)).eq('recipient_id', me).is('opened_at', null).select('id, sender_id, item, body, created_at'))[0];
    if (!l) return res.status(404).json({ error: 'この手紙は、もう開いています' });
    await bond(l.sender_id, me, 'letter');   // 置いただけでなく、読まれたときに上がる
    res.json({ letter: l });
  }));

  router.get('/bond/:peer', wrap(async (req, res, me) => {
    const { peer } = req.params;
    if (!U.isUuid(peer) || peer === me) return res.status(400).json({ error: '相手が正しくありません' });
    const [a, b] = P.pair(me, peer);
    const [row, log] = await Promise.all([
      supabase.from('office_bonds').select('points').eq('user_a', a).eq('user_b', b).maybeSingle().then(ok),
      supabase.from('office_bond_log').select('kind').eq('user_id', me).eq('peer_id', peer).eq('day', U.jst(Date.now()).date).then(ok),
    ]);
    res.json({ ...P.levelOf(row?.points), today: log.map((x) => x.kind) });
  }));

  router.post('/calls', wrap(async (req, res, me) => {
    const { zone } = req.body; const now = Date.now(); const note = req.body.note ? U.cleanBody(req.body.note) : '';
    const all = new Set((await members()).map((u) => u.id));
    const to = Array.isArray(req.body.to) ? [...new Set(req.body.to)].filter((id) => id !== me && all.has(id)) : [];
    if (!Object.hasOwn(P.ZONES, String(zone)) || !to.length || to.length > 20 || note === null || note.length > 60) return res.status(400).json({ error: '呼ぶ人と部屋を選んでください（20人まで・ひとことは60文字まで）' });
    await callsFor(me);   // 期限切れを片づける
    if ([...calls.values()].some((c) => c.zone === zone)) return res.status(409).json({ error: `${P.ZONES[zone]}は、いま使われています。別の部屋を選んでください` });
    if ([...calls.values()].some((c) => c.from === me)) return res.status(409).json({ error: 'ほかの会議に呼んでいる途中です。先にそちらを終わりにしてください' });
    const c = { id: randomUUID(), from: me, zone, note, at: now, who: Object.fromEntries(to.map((id) => [id, 'wait'])) };
    calls.set(c.id, c);
    res.json({ calls: await callsFor(me) });
    push.pushTo(to.filter((id) => !isOnline(id)), { title: `${U.withSan(U.callName(req.user))}が会議に呼んでいます`, body: `${P.ZONES[zone]}${note ? `「${note}」` : ''}`, tag: 'office-call', url: '/office/' });
  }));

  router.post('/calls/:id', wrap(async (req, res, me) => {
    await callsFor(me);
    const c = calls.get(req.params.id); const { answer } = req.body;
    if (!c || (c.from !== me && !c.who[me])) return res.status(404).json({ error: 'この呼びかけは終わりました' });
    if (answer === 'end' && c.from === me) calls.delete(c.id);
    else if ((answer === 'join' || answer === 'later') && c.who[me]) {
      const first = answer === 'join' && c.who[me] !== 'join'; c.who[me] = answer;
      if (first) for (const id of [c.from, ...Object.keys(c.who).filter((x) => x !== me && c.who[x] === 'join')]) await bond(me, id, 'meet');
    } else return res.status(400).json({ error: '返事が正しくありません' });
    res.json({ calls: await callsFor(me) });
  }));

  router.get('/rooms', requireSuperAdmin, wrap(async (req, res) => res.json({ zones: P.ZONES, rooms: await roomUrls() })));
  router.put('/rooms', requireSuperAdmin, wrap(async (req, res) => {
    const { zone } = req.body; const url = P.cleanRoomUrl(req.body.url);
    if (!Object.hasOwn(P.ZONES, String(zone)) || (req.body.url && !url)) return res.status(400).json({ error: '部屋か、参加URLの形が正しくありません' });
    ok(url ? await supabase.from('office_rooms').upsert({ zone, url, updated_at: new Date().toISOString() }) : await supabase.from('office_rooms').delete().eq('zone', zone));
    rooms = null; res.json({ ok: true, rooms: await roomUrls() });
  }));

  /** その部屋の会議に呼ばれているか（ロック中でも入ってよい人） */
  const called = (me, zone) => [...calls.values()].some((c) => c.zone === zone && Date.now() - c.at <= P.CALL_MS && (c.from === me || !!c.who[me]));

  return { bond, levels, letters, callsFor, called };
};
