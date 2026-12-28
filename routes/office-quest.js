// routes/office-quest.js — 🏢 クエストボードと、機能のスイッチ（ADR 074）。routes/office.js から組み込む
//   GET  /quests           … 板に貼ってあるもの（全員が見られる）
//   POST /quests           … {kind: help|join, title, body} 貼る
//   POST /quests/:id       … {act: hand|unhand|done|remove|answer, text}
//   POST /ask              … {text} ホームの「ちょっと聞く」から貼る（ADR 085）
//   GET/PUT /features      … 機能をひらく／閉じる（最高管理者だけ）
// 達成した数・順位は出さない（だれかと比べる場所にしない）。
const supabase = require('../supabase');
const { requireSuperAdmin, isSuperAdminUser } = require('../auth');
const U = require('../utils/office');
const K = require('../utils/office-quest');
const F = require('../utils/office-features');
const push = require('../utils/office-push');

const COLS = 'id, author_id, kind, title, body, created_at, done_at';
let lastPush = 0;

module.exports = function officeQuest(router, { wrap, ok, gate, isOnline, members, bond, reach, unlockAll }) {
  const ago = (days) => new Date(Date.now() - days * 864e5).toISOString();
  async function board() {
    const [open, done] = await Promise.all([
      supabase.from('office_quests').select(COLS).is('done_at', null).gte('created_at', ago(K.KEEP_DAYS)).order('id', { ascending: false }).limit(100).then(ok),
      supabase.from('office_quests').select(COLS).gte('done_at', ago(K.DONE_DAYS)).order('id', { ascending: false }).limit(20).then(ok),
    ]);
    const rows = [...open, ...done];
    const helpers = rows.length ? ok(await supabase.from('office_quest_helpers').select('quest_id, user_id, answer').in('quest_id', rows.map((q) => q.id))) : [];
    return { quests: K.toBoard(rows, helpers) };
  }

  router.get('/quests', gate('quest'), wrap(async (req, res) => res.json(await board())));

  /** 自分が聞いていることと、届いた答え（ホーム用）。閉じているとき・読めないときは null＝ホームに出さない */
  async function asks(me) {
    try {
      if (!(await F.isOpen('quest')) || !(await F.isOpen('ask'))) return null;
      const rows = ok(await supabase.from('office_quests').select(COLS).eq('author_id', me).eq('kind', 'help').is('done_at', null).gte('created_at', ago(K.KEEP_DAYS)).order('id', { ascending: false }).limit(K.MAX_OPEN));
      if (!rows.length) return [];
      const helpers = ok(await supabase.from('office_quest_helpers').select('quest_id, user_id, answer').in('quest_id', rows.map((q) => q.id)));
      const users = helpers.length ? ok(await supabase.from('users').select('id, full_name, nickname').in('id', [...new Set(helpers.map((h) => h.user_id))])) : [];
      const name = (id) => { const u = users.find((x) => x.id === id); return u ? U.withSan(U.callName(u)) : 'メンバー'; };
      return K.toBoard(rows, helpers).map((q) => ({ id: q.id, title: q.title, answers: q.answers.map((a) => ({ by: name(a.by), text: a.text })), hands: q.helpers.filter((id) => !q.answers.some((a) => a.by === id)).map(name) }));
    } catch (e) { console.error('[office] ちょっと聞く', e.message); return null; }
  }

  router.post('/ask', gate('quest'), gate('ask'), wrap(async (req, res, me) => paste(req, res, me, K.fromAsk(req.body.text), '聞きたいことを、300文字までで入れてください', async () => ({ ask: await asks(me) }))));
  router.post('/quests', gate('quest'), wrap(async (req, res, me) => paste(req, res, me, K.cleanQuest(req.body), 'タイトルを1〜40文字で入れてください（くわしい話は300文字まで）', board)));

  async function paste(req, res, me, q, hint, reply) {
    if (!q) return res.status(400).json({ error: hint });
    const mine = ok(await supabase.from('office_quests').select('id').eq('author_id', me).is('done_at', null).gte('created_at', ago(K.KEEP_DAYS)).limit(K.MAX_OPEN));
    if (mine.length >= K.MAX_OPEN) return res.status(429).json({ error: `貼れるのは${K.MAX_OPEN}枚までです。終わったものを片づけると、また貼れます` });
    ok(await supabase.from('office_quests').insert({ author_id: me, ...q }));
    res.json(await reply());
    const now = Date.now();
    if (U.canAnnounce(now) && now - lastPush > 3600000) {   // 全員へのお知らせは、許可した端末だけ・1 時間に 1 回まで
      lastPush = now;
      push.pushTo((await members()).map((u) => u.id).filter((id) => id !== me && !isOnline(id)), { title: `クエストボード：${K.KINDS[q.kind]}`, body: `${U.withSan(U.callName(req.user))}「${q.title}」`, tag: 'office-quest', url: '/office/?quest=1' });
    }
  }

  router.post('/quests/:id', gate('quest'), wrap(async (req, res, me) => {
    const { act } = req.body; const id = /^\d{1,15}$/.test(req.params.id) ? Number(req.params.id) : 0;
    const q = id && ok(await supabase.from('office_quests').select(COLS).eq('id', id).maybeSingle());
    if (!q) return res.status(404).json({ error: 'このクエストは、もう板にありません' });
    const own = q.author_id === me;
    if (act === 'remove') {
      if (!own && !isSuperAdminUser(req.user)) return res.status(403).json({ error: 'はがせるのは、貼った人だけです' });
      ok(await supabase.from('office_quests').delete().eq('id', id));
      return res.json(await board());
    }
    if (q.done_at) return res.status(409).json({ error: 'このクエストは、もう達成しています' });
    if (act === 'done') {
      if (!own) return res.status(403).json({ error: '「できた！」を押せるのは、貼った人だけです' });
      const won = ok(await supabase.from('office_quests').update({ done_at: new Date(Date.now()).toISOString() }).eq('id', id).is('done_at', null).select('id'));
      // 2 回押しても、なかよし度は 1 回だけ
      if (won.length) for (const h of ok(await supabase.from('office_quest_helpers').select('user_id').eq('quest_id', id))) await bond(h.user_id, me, 'quest');
      return res.json(await board());
    }
    if (own || !['hand', 'unhand', 'answer'].includes(act)) return res.status(400).json({ error: '操作が正しくありません' });
    if (act === 'unhand') { ok(await supabase.from('office_quest_helpers').delete().eq('quest_id', id).eq('user_id', me)); return res.json(await board()); }
    const from = U.withSan(U.callName(req.user));
    if (act === 'answer') {
      const text = K.cleanAnswer(req.body.text);
      if (!text) return res.status(400).json({ error: '答えを、500文字までで入れてください' });
      const old = ok(await supabase.from('office_quest_helpers').select('answer').eq('quest_id', id).eq('user_id', me).maybeSingle());
      ok(await supabase.from('office_quest_helpers').upsert({ quest_id: id, user_id: me, answer: text, answered_at: new Date(Date.now()).toISOString() }));
      res.json(await board());
      if (old?.answer) return;   // 書き直しでは、もう一度は知らせない
      if (!isOnline(q.author_id)) push.pushTo([q.author_id], { title: `${from}が、答えてくれました`, body: 'ホームで、すぐ読めます', tag: 'office-quest', url: '/haruka.html' });
      return await reach('quest', K.PING_MS, [q.author_id], (name, url) => K.answerText(name, from, url.replace(/office\/$/, 'haruka.html')), null, `answer:${id}:${me}`);
    }
    const had = ok(await supabase.from('office_quest_helpers').select('user_id').eq('quest_id', id).eq('user_id', me).maybeSingle());
    if (!had) ok(await supabase.from('office_quest_helpers').upsert({ quest_id: id, user_id: me }));
    res.json(await board());
    if (had) return;
    if (!isOnline(q.author_id)) push.pushTo([q.author_id], { title: `${from}が、クエストに手をあげました`, body: 'オフィスで声をかけてみましょう！', tag: 'office-quest', url: '/office/?quest=1' });
    await reach('quest', K.PING_MS, [q.author_id], (name, url) => K.handText(name, from, url));
  }));

  const sheet = async () => { const shut = await F.closed(); return { features: Object.entries(F.FEATURES).map(([key, [name, note]]) => ({ key, name, note, open: !shut.includes(key) })) }; };
  router.get('/features', requireSuperAdmin, wrap(async (req, res) => res.json(await sheet())));
  router.put('/features', requireSuperAdmin, wrap(async (req, res) => {
    const { key, open } = req.body;
    if (!Object.hasOwn(F.FEATURES, String(key)) || typeof open !== 'boolean') return res.status(400).json({ error: '形が正しくありません' });
    await F.set(key, open); if (key === 'lock' && !open) unlockAll();
    res.json(await sheet());
  }));
  return { asks };
};
