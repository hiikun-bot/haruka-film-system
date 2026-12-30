// routes/office.js — 🏢 バーチャルオフィスの在室・チャット・お知らせ（ADR 065）
//
// mount: server.js で app.use('/api/haruka/office', …) を harukaRouter より前に置く。
//   GET  /state            … メンバー一覧・未読の数・お知らせの公開鍵
//   POST /enter            … 入室。キャラを保存し、1 人 1 日 1 回だけ、許可した人の端末へ知らせる
//   POST /sync             … 3 秒ごと。自分の位置を伝え、在室の人と after より新しいチャットを受け取る
//   POST /hide             … 画面が裏にまわった（別のタブ・スマホの画面を閉じた）。すぐに端末のお知らせへ切りかえる（ADR 092）
//   POST /leave            … 退室
//   GET  /messages?peer=   … all（全体）か相手の id。before で古い方へ 50 件ずつ
//   POST /messages         … {to: null|id, body, image?, near?} near は、近くの相手に吹き出しで話すとき（ADR 067）
//   POST /read             … {peer, id} ここまで読んだ
//   GET  /unread           … 未読の合計（HFS のメニューの赤い数字）
//   POST /push, /push/off  … この端末でお知らせを受け取る／やめる。/push/test は、この端末をためしに鳴らす
//   GET・POST /home        … スマホのホーム画面に追加ずみか（本人の分だけ・ADR 093）
//   GET・POST /notify      … お知らせの種類ごとの設定（本人の分だけ・ADR 081）
//
// ホームの「オフィスの窓」（ADR 083）には、いまいる人数だけを出す。名前は出さず、「そっといる」人は人数にも入れない。
//
// 個別チャットは、送った人と受け取った人だけが読める。管理者も読めない（req.user.id で絞る。VIEW AS の影響なし）。
// ただし near で話した言葉は、その瞬間に近くにいた人の画面にも吹き出しで出る（routes/office-talk.js）。
// テーブルがまだ無いときは 503 を返し、画面はチャットを出さずに動く。
const express = require('express');
const supabase = require('../supabase');
const { requireAuth, isSuperAdminUser } = require('../auth');
const U = require('../utils/office');
const push = require('../utils/office-push');
const N = require('../utils/office-notify');
const { isAnswer, ZONES, PUBLIC, SIZES } = require('../utils/office-play');
const { ROOMS, NEAR, REACH, MAX_TALK } = require('../utils/office-talk');
const F = require('../utils/office-features');

const router = express.Router();
router.use(requireAuth);

const COLS = 'id, sender_id, recipient_id, body, kind, img, created_at';
const online = new Map();     // user_id → {at, char, code, x, z, face, emote}。サーバーが再起動したら数秒で戻る
const sent = new Map();       // user_id → 直近 1 分の送信時刻（連投の歯止め）
const dms = new Map();        // user_id → Map(送った人 → 時刻)。画面を見ていない間に届いた個別。中身は持たない
const tried = new Map();      // user_id → ためしに鳴らした時刻
let lastAllPush = 0;

// 画面を見ているか。別のタブにいる人（bg）は「席にはいるが見ていない」ので、お知らせは端末へ送る
const isOnline = (id) => { const s = online.get(id); return !!s && !s.bg && Date.now() - s.at < U.ONLINE_MS; };
const isHere = (id) => { const s = online.get(id); return !!s && Date.now() - s.at < (s.bg ? U.HIDE_MS : U.ONLINE_MS); };
/** 画面の前にいるか。「離席中」の人は、画面を開いたままでも前にいないので、お知らせは端末へ送る */
const watching = (id) => isOnline(id) && online.get(id).st !== 'rest';
/** 会議に呼んでよいか。「チャットだけOK」「そっといる」「作業中」「離席中」の人は呼ばない */
const noCall = (id) => isHere(id) && ['chat', 'quiet', 'work', 'rest'].includes(online.get(id).st);
const notReady = (e) => e.code === '42P01' || e.code === 'PGRST205';
const ok = ({ data, error }) => { if (error) throw error; return data; };
const wrap = (fn) => async (req, res) => {
  try { res.set('Cache-Control', 'no-store'); await fn(req, res, req.user.id); } catch (e) {
    if (res.headersSent) return console.error('[office] 返事のあと', e.message);
    if (notReady(e)) return res.status(503).json({ error: 'not_ready' });
    console.error('[office]', req.method, req.path, e.message);
    res.status(500).json({ error: '通信に失敗しました。少し待ってからもう一度お試しください' });
  }
};
/** 閉じた機能の API を止める（ADR 074）。画面で隠すだけでなく、古い画面から押されても動かない */
const gate = (key) => async (req, res, next) => { try { if (await F.isOpen(key)) return next(); } catch (e) { return next(e); } return res.status(410).json({ error: 'この機能は、いまお休みしています', closed: key }); };
const members = async () => ok(await supabase.from('users').select('id, full_name, nickname').eq('is_active', true));
const play = require('./office-play')(router, { wrap, ok, gate, isOnline: watching, isHere, noCall, members, barred: (me, zone) => talk.barred(me, zone), keepLock: (me) => talk.keep(me), locked: (zone) => talk.locked(zone), inside: (zone) => talk.inside(zone), reserved: (zone, me) => book.reserved(zone, me) });   // 置き手紙・なかよし度・会議（ADR 066）
const talk = require('./office-talk')(router, { wrap, gate, online, isOnline, called: play.called, roomUrls: play.roomUrls });   // 近くで話す・部屋のロック（ADR 067）
const quest = require('./office-quest')(router, { wrap, ok, gate, isOnline: watching, members, bond: play.bond, reach: play.reach, unlockAll: talk.unlockAll });   // クエストボード・機能のスイッチ（ADR 074）
const book = require('./office-book')(router, { wrap, ok, gate, members, openCall: play.openCall, callsFor: play.callsFor });   // 会議の予約（ADR 086）
const tap = require('./office-tap')(router, { wrap, gate, online, isOnline, watching, isHere, inCall: play.inCall, barred: talk.barred });   // 肩をたたく（ADR 077）
const msg = require('./office-message')(router, { wrap, ok });   // チャットのリアクションと画像（ADR 082）
const daily = require('./office-daily')(router, { wrap, ok, gate });   // 机に毎日ひとつ届く（ADR 079）
require('./office-chatwork')(router, { wrap });   // 会議の呼び出しを本人の名前で送る（ADR 075）

async function unread(me) {
  const reads = {};
  for (const r of ok(await supabase.from('office_reads').select('peer, last_id').eq('user_id', me))) reads[r.peer] = Number(r.last_id);
  const q = () => supabase.from('office_messages').select('id, sender_id, recipient_id').order('id', { ascending: false });
  const [dm, all] = await Promise.all([
    q().eq('recipient_id', me).limit(500),
    // 一度もオフィスに入っていない人には、全体チャットの未読を出さない
    reads.all == null ? { data: [] } : q().is('recipient_id', null).gt('id', reads.all).limit(100),
  ]);
  return U.countUnread([...ok(dm), ...ok(all)], reads, me);
}

router.get('/state', wrap(async (req, res, me) => {
  // 先に最後の番号を取る。このあと届いた分は /sync で受け取るので、取りこぼさない
  const last = ok(await supabase.from('office_messages').select('id').order('id', { ascending: false }).limit(1))[0]?.id || 0;
  const [users, profiles, counts, keys, bonds, letters, closed] = await Promise.all([
    members(), supabase.from('office_profiles').select('user_id, char_id, char_code').then(ok), unread(me), push.getKeys(), play.levels(me), play.letters(me), F.closed(),
  ]);
  const by = new Map(profiles.map((p) => [p.user_id, p]));
  // 「こんなキャラがほしい」の届け先（最高管理者）。判定に使うメールと役割は、画面へ返さない
  const maker = ok(await supabase.from('users').select('id, full_name, nickname, email, role').eq('is_active', true).eq('role', 'admin')).find((u) => isSuperAdminUser(u));
  res.json({
    helper: maker && maker.id !== me ? { id: maker.id, name: U.callName(maker) } : null, me, last, closed, boss: isSuperAdminUser(req.user), unread: counts, push_key: keys.public_key, reactions: msg.TYPES, bonds, letters, zones: ZONES, places: PUBLIC, sizes: SIZES, talk: { rooms: ROOMS, near: NEAR, reach: REACH, max: MAX_TALK },
    members: users.map((u) => ({ id: u.id, name: U.callName(u), real: U.realName(u), char: by.get(u.id)?.char_id || null, code: by.get(u.id)?.char_code || '' })),
  });
}));

router.post('/enter', wrap(async (req, res, me) => {
  const s = U.cleanState(req.body); const now = Date.now();
  online.set(me, { ...s, at: now });
  ok(await supabase.from('office_profiles').upsert({ user_id: me, char_id: s.char, char_code: s.code, updated_at: new Date(now).toISOString() }));
  // はじめての人は、これまでの全体チャットを既読にしておく
  const last = ok(await supabase.from('office_messages').select('id').is('recipient_id', null).order('id', { ascending: false }).limit(1));
  ok(await supabase.from('office_reads').upsert({ user_id: me, peer: 'all', last_id: last[0]?.id || 0 }, { onConflict: 'user_id,peer', ignoreDuplicates: true }));
  let announced = false;
  if (s.st !== 'quiet' && U.canAnnounce(now)) {   // 「そっと入る」人が来たことは、だれにも知らせない（日付も書かない）
    // 「今日まだ出していない」ときだけ日付を書けた 1 回が、お知らせを出す（同時に来ても 1 回）
    const { date } = U.jst(now);
    announced = ok(await supabase.from('office_profiles').update({ announced_on: date }).eq('user_id', me).or(`announced_on.is.null,announced_on.lt.${date}`).select('user_id')).length > 0;
  }
  res.json({ ok: true });
  if (announced) {
    const to = (await members()).map((u) => u.id).filter((id) => id !== me && !isOnline(id));
    push.pushTo(to, { title: `${U.withSan(U.callName(req.user))}がオフィスに来ました`, body: 'バーチャルオフィスで話しかけてみましょう！', tag: 'office-enter', url: '/office/' });
  }
}));

/** 別のタブを見ている本人へ：いま呼ばれていること（種類・だれから・いつ だけ）。本人が「受け取らない」にした種類は出さない */
async function alertsFor(me) {
  const st = online.get(me)?.st;
  const list = [...play.waiting(me), ...talk.knocking(me), ...(['work', 'quiet'].includes(st) ? [] : [...(dms.get(me) || [])].map(([from, at]) => ({ kind: 'dm', from, at })))];
  if (!list.length) return list;
  try { const off = await N.offOf(me); return list.filter((a) => !off.includes(a.kind)); } catch (e) { console.error('[office] お知らせの設定', e.message); return []; }
}
router.post('/hide', wrap(async (req, res, me) => { const s = online.get(me); if (s) s.bg = true; res.json({ ok: true }); }));   // 別の画面でも見ていれば、次の /sync ですぐ戻る

router.post('/sync', wrap(async (req, res, me) => {
  const after = Number(req.body.after);
  if (!Number.isSafeInteger(after) || after < 0) return res.status(400).json({ error: '形が正しくありません' });
  if (req.body.bg === true) {   // 別のタブを見ている。席に残すだけで、中身は返さない（同じ人が別の画面で見ていれば、そちらを優先）
    if (!isOnline(me) || Date.now() - online.get(me).at > 5000) online.set(me, { ...U.cleanState(req.body), at: Date.now(), bg: true });
    return res.json({ online: [], messages: [], last: after, calls: [], alerts: await alertsFor(me), ...tap.peek(me) });
  }
  online.set(me, { ...U.cleanState(req.body), at: Date.now() }); dms.delete(me);
  const rows = ok(await supabase.from('office_messages').select(COLS).or(`recipient_id.is.null,recipient_id.eq.${me},sender_id.eq.${me}`).gt('id', after).order('id').limit(100));
  for (const id of online.keys()) if (!isHere(id)) online.delete(id);
  res.json({
    online: [...online].filter(([id]) => id !== me).map(([id, { at, bg, ...s }]) => ({ id, ...s, st: play.inCall(id) ? 'call' : bg && !['work', 'quiet', 'rest'].includes(s.st) ? 'away' : s.st })),
    messages: rows, last: rows.length ? rows[rows.length - 1].id : after, calls: await play.callsFor(me), closed: await F.closed(), ...talk.sync(me), ...tap.sync(me), reacts: msg.sync(me),
  });
}));

router.post('/leave', wrap(async (req, res, me) => { online.delete(me); talk.leave(me); play.leave(me); res.json({ ok: true }); talk.tellAll(); }));

router.get('/messages', wrap(async (req, res, me) => {
  const { peer } = req.query; const before = Number(req.query.before);
  if (peer !== 'all' && !U.isUuid(peer)) return res.status(400).json({ error: '相手が正しくありません' });
  let q = supabase.from('office_messages').select(COLS);
  q = peer === 'all' ? q.is('recipient_id', null) : q.or(`and(sender_id.eq.${me},recipient_id.eq.${peer}),and(sender_id.eq.${peer},recipient_id.eq.${me})`);
  if (Number.isSafeInteger(before) && before > 0) q = q.lt('id', before);
  const rows = ok(await q.order('id', { ascending: false }).limit(50));
  let reacts = {}; try { reacts = await msg.of(rows.map((r) => r.id)); } catch (e) { console.error('[office] リアクション', e.message); }   // 読めなくても、会話は出す
  res.json({ messages: rows.reverse().map((r) => ({ ...r, reacts: reacts[r.id] || [] })), more: rows.length === 50 });
}));

router.post('/messages', wrap(async (req, res, me) => {
  const image = req.body.image ? msg.clean(req.body.image) : null; const to = req.body.to ?? null;
  if (req.body.image && !image) return res.status(400).json({ error: 'この画像は送れませんでした。PNG・JPEGなどの画像を選んでください' });
  const body = U.cleanBody(req.body.body) || (image && !String(req.body.body || '').trim() ? msg.ONLY_IMAGE : null);
  if (!body) return res.status(400).json({ error: `メッセージは1〜${U.MAX_BODY}文字で入れてください` });
  if (to !== null && (!U.isUuid(to) || to === me)) return res.status(400).json({ error: '相手が正しくありません' });
  const now = Date.now(); const recent = (sent.get(me) || []).filter((t) => now - t < 60000);
  if (recent.length >= 20) return res.status(429).json({ error: '続けて送りすぎです。1分ほど待ってください' });
  sent.set(me, [...recent, now]);
  if (to && !ok(await supabase.from('users').select('id').eq('id', to).eq('is_active', true).maybeSingle())) return res.status(404).json({ error: '相手が見つかりませんでした' });
  const kind = to && ['ask', 'thanks'].includes(req.body.kind) ? req.body.kind : null;
  const before = to ? ok(await supabase.from('office_messages').select('sender_id, kind').or(`and(sender_id.eq.${me},recipient_id.eq.${to}),and(sender_id.eq.${to},recipient_id.eq.${me})`).order('id', { ascending: false }).limit(20)) : [];
  const m = ok(await supabase.from('office_messages').insert({ sender_id: me, recipient_id: to, body, kind, ...(image && { img: image.size }) }).select(COLS).single());
  if (image) await msg.save(m.id, image);
  const near = !!to && req.body.near === true && body.length <= MAX_TALK && talk.close(me, to);
  if (near) talk.say(m);
  res.json({ message: m, near });
  if (to) for (const k of ['hello', kind, isAnswer(before, me) && 'answer']) if (k) await play.bond(me, to, k);
  const name = U.withSan(U.callName(req.user));
  // 個別の中身は、待ち受け画面に出さない（聞きにくい相談もあるため）
  if (to) { if (!watching(to)) { if (!dms.has(to)) dms.set(to, new Map()); dms.get(to).set(me, now); push.pushTo([to], { title: `${name}からメッセージ`, body: '個別チャットに届いています', tag: `office-dm-${me}`, url: `/office/?chat=${me}` }); } }
  else if (now - lastAllPush > 10 * 60000) {   // 全体は 10 分に 1 回まで
    lastAllPush = now;
    push.pushTo((await members()).map((u) => u.id).filter((id) => id !== me && !watching(id)), { title: `${name}（全体チャット）`, body: body.slice(0, 80), tag: 'office-all', url: '/office/?chat=all' });
  }
}));

router.post('/read', wrap(async (req, res, me) => {
  const { peer } = req.body; const id = Number(req.body.id);
  if ((peer !== 'all' && !U.isUuid(peer)) || !Number.isSafeInteger(id) || id < 0) return res.status(400).json({ error: '形が正しくありません' });
  // 古い番号で上書きしない（別の端末が先に進んでいることがある）
  const row = { user_id: me, peer, last_id: id };
  ok(await supabase.from('office_reads').upsert(row, { onConflict: 'user_id,peer', ignoreDuplicates: true }));
  ok(await supabase.from('office_reads').update({ last_id: id }).eq('user_id', me).eq('peer', peer).lt('last_id', id));
  res.json({ ok: true });
}));

router.get('/unread', wrap(async (req, res, me) => {
  const [counts, letters, gift, seat, open, ask] = await Promise.all([unread(me), play.letters(me), daily.waiting(me), supabase.from('office_profiles').select('char_id').eq('user_id', me).maybeSingle().then(ok), F.isOpen('window'), quest.asks(me)]);
  const here = open ? [...online].filter(([id, s]) => id !== me && isHere(id) && s.st !== 'quiet').length : 0;
  // ホームには、だれから届いたかまで出す（中身はオフィスで開けてのお楽しみ）
  const from = [...new Set(letters.map((l) => l.sender_id))].slice(0, 3);
  const users = from.length ? ok(await supabase.from('users').select('id, full_name, nickname').in('id', from)) : [];
  res.json({ total: Object.values(counts).reduce((a, b) => a + b, letters.length), daily: gift, here, ask, fresh: open && !seat?.char_id, letters: letters.length, letters_from: users.map((u) => U.withSan(U.callName(u))) });
}));

// 📮 そっと納品する（ADR 071）：オフィスのスクリーンで、作品に自分の名前を出さない
router.get('/post', wrap(async (req, res, me) => {
  const row = ok(await supabase.from('office_profiles').select('quiet_post').eq('user_id', me).maybeSingle());
  res.json({ quiet: !!row?.quiet_post });
}));

router.post('/post', wrap(async (req, res, me) => {
  if (typeof req.body.quiet !== 'boolean') return res.status(400).json({ error: '形が正しくありません' });
  ok(await supabase.from('office_profiles').upsert({ user_id: me, quiet_post: req.body.quiet }));
  res.json({ quiet: req.body.quiet });
}));

router.post('/push', wrap(async (req, res, me) => {
  const s = U.cleanSubscription(req.body);
  if (!s) return res.status(400).json({ error: 'このブラウザのお知らせには対応していません' });
  // 同じ端末を別の人が使い始めたら、いまログインしている人の端末に付け替える
  ok(await supabase.from('office_push_subscriptions').upsert({ ...s, user_id: me }));
  res.json({ ok: true });
}));
router.post('/push/off', wrap(async (req, res, me) => {
  ok(await supabase.from('office_push_subscriptions').delete().eq('user_id', me).eq('endpoint', String(req.body.endpoint || '')));
  res.json({ ok: true });
}));
router.post('/push/test', wrap(async (req, res, me) => {
  const now = Date.now(); if (now - (tried.get(me) || 0) < 5000) return res.status(429).json({ error: '少し待ってから、もう一度押してください' });
  const endpoint = String(req.body.endpoint || ''); if (!endpoint) return res.status(400).json({ error: '先に「お知らせを受け取る」を押してください' });
  tried.set(me, now);
  if (!await push.pushTo([me], { title: '🔔 ためしのお知らせです', body: 'ビデオ通話に誘われると、このように届きます', tag: 'office-test', url: '/office/' }, { endpoint })) return res.status(502).json({ error: '送れませんでした。「この端末では止める」を押してから、もう一度受け取ってください' });
  res.json({ ok: true });
}));

// 📲 ホーム画面に追加（ADR 093）：アイコンから開いた日時を、端末の種類ごとに残す。60日開いていなければ、はずしたとみなす
const HOME_OS = ['ios', 'android']; const HOME_MS = 60 * 864e5;
const homeOf = async (me) => ok(await supabase.from('office_profiles').select('home_seen').eq('user_id', me).maybeSingle())?.home_seen || {};
router.get('/home', wrap(async (req, res, me) => {
  if (!HOME_OS.includes(req.query.os)) return res.status(400).json({ error: '形が正しくありません' });
  res.json({ added: Date.now() - (Date.parse((await homeOf(me))[req.query.os]) || 0) < HOME_MS });
}));
router.post('/home', wrap(async (req, res, me) => {
  if (!HOME_OS.includes(req.body.os)) return res.status(400).json({ error: '形が正しくありません' });
  ok(await supabase.from('office_profiles').upsert({ user_id: me, home_seen: { ...await homeOf(me), [req.body.os]: new Date(Date.now()).toISOString() } }));
  res.json({ ok: true });
}));

router.get('/notify', wrap(async (req, res, me) => res.json({ kinds: N.toList(await N.offOf(me), await F.closed()) })));
router.post('/notify', wrap(async (req, res, me) => {
  const { kind, on } = req.body;
  if (!N.has(kind) || typeof on !== 'boolean') return res.status(400).json({ error: '形が正しくありません' });
  res.json({ kinds: N.toList(await N.set(me, kind, on), await F.closed()) });
}));

module.exports = router;
