// routes/office-quest.js — 🏢 クエストボードと、機能のスイッチ（ADR 074）。routes/office.js から組み込む
//   GET  /quests           … 板に貼ってあるもの（全員が見られる）
//   POST /quests           … {kind: help|join, title, body} 貼る
//   POST /quests/:id       … {act: hand|unhand|done|remove}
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
    const helpers = rows.length ? ok(await supabase.from('office_quest_helpers').select('quest_id, user_id').in('quest_id', rows.map((q) => q.id))) : [];
    return { quests: K.toBoard(rows, helpers) };
  }

  router.get('/quests', gate('quest'), wrap(async (req, res) => res.json(await board())));

  router.post('/quests', gate('quest'), wrap(async (req, res, me) => {
    const q = K.cleanQuest(req.body);
    if (!q) return res.status(400).json({ error: 'タイトルを1〜40文字で入れてください（くわしい話は300文字まで）' });
    const mine = ok(await supabase.from('office_quests').select('id').eq('author_id', me).is('done_at', null).gte('created_at', ago(K.KEEP_DAYS)).limit(K.MAX_OPEN));
    if (mine.length >= K.MAX_OPEN) return res.status(429).json({ error: `貼れるのは${K.MAX_OPEN}枚までです。終わったものを「できた！」にすると、また貼れます` });
    ok(await supabase.from('office_quests').insert({ author_id: me, ...q }));
    res.json(await board());
    const now = Date.now();
    if (U.canAnnounce(now) && now - lastPush > 3600000) {   // 全員へのお知らせは、許可した端末だけ・1 時間に 1 回まで
      lastPush = now;
      push.pushTo((await members()).map((u) => u.id).filter((id) => id !== me && !isOnline(id)), { title: `クエストボード：${K.KINDS[q.kind]}`, body: `${U.withSan(U.callName(req.user))}「${q.title}」`, tag: 'office-quest', url: '/office/?quest=1' });
    }
  }));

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
    if (own || !['hand', 'unhand'].includes(act)) return res.status(400).json({ error: '操作が正しくありません' });
    if (act === 'unhand') { ok(await supabase.from('office_quest_helpers').delete().eq('quest_id', id).eq('user_id', me)); return res.json(await board()); }
    const had = ok(await supabase.from('office_quest_helpers').select('user_id').eq('quest_id', id).eq('user_id', me).maybeSingle());
    if (!had) ok(await supabase.from('office_quest_helpers').upsert({ quest_id: id, user_id: me }));
    res.json(await board());
    if (had) return;
    const from = U.withSan(U.callName(req.user));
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
};
