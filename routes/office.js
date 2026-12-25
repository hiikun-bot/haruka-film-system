// routes/office.js
// =============================================================
// 🏝 ハルカ島オフィス API（ADR 065）。mount: /api/haruka/office（harukaRouter より前）
//   GET  /          上映会の時刻・花壇の花
//   POST /presence  いま島にいることを知らせ、ほかの人の居場所を受け取る（メモリ上だけ）
//   POST /leave     島を出る
// 上映する作品は GET /showcase、花束は POST /portfolio/:id/comments、拍手は /reactions を
// そのまま使う（同じ役割の表と通知を二重に作らない）。
//
// 入れるのは HARUKA FILM のメンバーだけ: ログイン済み ＋ 在籍中（is_active）＋ 社外でない（is_external=false）。
// ロールによる出し分けは無い（全員同じ）。本人の判定なので req.user.id を使う（VIEW AS の影響なし）。
// =============================================================
const express = require('express');
const supabase = require('../supabase');
const { requireAuth } = require('../auth');
const { MAKER_ASSIGNMENT_ROLES } = require('../utils/portfolio-reactions');
const { screeningTimes, buildFlowers, createPresence } = require('../utils/office');

const FLOWER_MAX = 100;
const MEMBER_CACHE_MS = 60 * 1000;

const router = express.Router();
const presence = createPresence();
const memberCache = new Map();   // user_id → { ok, until }

// 確かめられなかったときは通さない
async function requireMember(req, res, next) {
  try {
    const id = req.user?.id;
    if (!id) return res.status(401).json({ error: 'ログインが必要です' });
    let hit = memberCache.get(id);
    if (!hit || hit.until < Date.now()) {
      const { data, error } = await supabase.from('users').select('id, is_active, is_external').eq('id', id).maybeSingle();
      if (error) throw new Error(error.message);
      hit = { ok: !!data && data.is_active === true && data.is_external === false, until: Date.now() + MEMBER_CACHE_MS };
      if (memberCache.size > 1000) memberCache.clear();
      memberCache.set(id, hit);
    }
    if (!hit.ok) {
      presence.leave(id);
      return res.status(403).json({ error: 'ハルカ島に入れるのは HARUKA FILM のメンバーだけです' });
    }
    next();
  } catch (e) {
    console.error('[office] メンバーの確認に失敗:', e.message);
    res.status(503).json({ error: 'メンバーの確認ができませんでした。少し待ってからもう一度お試しください' });
  }
}
router.use(requireAuth, requireMember);

router.get('/', async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('portfolio_comments')
      .select(`
        id, user_id, body, created_at, users!user_id(id, full_name, nickname),
        creatives!inner(id, file_name, delivered_director_ids,
          projects!inner(name, showcase_hidden),
          creative_assignments(role, user_id, users(id, full_name, nickname)))
      `)
      .is('deleted_at', null)
      .eq('creatives.projects.showcase_hidden', false)
      .order('created_at', { ascending: false })
      .limit(FLOWER_MAX);
    if (error) throw new Error(error.message);
    const ids = [...new Set((data || []).flatMap(r => r.creatives?.delivered_director_ids || []).filter(Boolean))];
    const userById = new Map();
    for (let i = 0; i < ids.length; i += 100) {
      const { data: us, error: uErr } = await supabase.from('users').select('id, full_name, nickname').in('id', ids.slice(i, i + 100));
      if (uErr) throw new Error(uErr.message);
      for (const u of (us || [])) userById.set(u.id, u);
    }
    res.json({
      me: { id: req.user.id, full_name: req.user.full_name || '', nickname: req.user.nickname || '' },
      now: new Date().toISOString(),
      screening: screeningTimes(),
      flowers: buildFlowers(data, userById, MAKER_ASSIGNMENT_ROLES),
    });
  } catch (e) {
    console.error('[office] failed:', e.message);
    res.status(500).json({ error: e.message });
  }
});

router.post('/presence', (req, res) => {
  presence.touch(req.user, req.body);
  res.json({ people: presence.list(req.user.id) });
});
router.post('/leave', (req, res) => { presence.leave(req.user.id); res.json({ ok: true }); });

module.exports = router;
