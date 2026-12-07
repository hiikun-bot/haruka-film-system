// routes/drone-gakka.js
// =============================================================
// 🚁 ドローン二等 学科トレーニング：人ごとの学習記録 API（ADR 061）
//
// mount: server.js で app.use('/api/haruka/drone-gakka', require('./routes/drone-gakka'))
//        を app.use('/api/haruka', harukaRouter) より前に置く。
//
//   GET /progress … 自分の記録 { me: {name}, state, updated_at }（まだ無ければ state は null）
//   PUT /progress … 自分の記録を上書き保存 { state }。端末どうしの合わせ込みはアプリ側で
//                   「取得 → 合わせる → 保存」してから送る
//
// 権限: ログインしている本人の記録だけ（req.user.id。VIEW AS の影響なし）。他人の記録は読めない。
// テーブルがまだ無い（migration 未適用）ときは 503 を返し、アプリは端末の中の記録だけで動く。
// =============================================================

const express = require('express');
const supabase = require('../supabase');
const { requireAuth } = require('../auth');

const router = express.Router();
router.use(requireAuth);

const MAX_STATE_BYTES = 512 * 1024;   // 385問ぶんの記録で数十KB。大きすぎる送信ははじく

const isMissingTable = (err) => !!err && (err.code === '42P01' || err.code === 'PGRST205' || /drone_gakka_progress/.test(err.message || '') && /does not exist|schema cache/.test(err.message || ''));
const myName = (u) => (u && (u.nickname || u.name || u.full_name)) || '';

router.get('/progress', async (req, res) => {
  const { data, error } = await supabase.from('drone_gakka_progress').select('state, updated_at').eq('user_id', req.user.id).maybeSingle();
  if (error) {
    if (isMissingTable(error)) return res.status(503).json({ error: 'not_ready' });
    console.error('[drone-gakka] get progress', error.message);
    return res.status(500).json({ error: '記録を読み込めませんでした' });
  }
  res.set('Cache-Control', 'no-store');
  res.json({ me: { name: myName(req.user) }, state: data ? data.state : null, updated_at: data ? data.updated_at : null });
});

router.put('/progress', async (req, res) => {
  const state = req.body && req.body.state;
  if (!state || typeof state !== 'object' || Array.isArray(state)) return res.status(400).json({ error: 'state がありません' });
  if (Buffer.byteLength(JSON.stringify(state)) > MAX_STATE_BYTES) return res.status(413).json({ error: '記録が大きすぎます' });
  const updated_at = new Date().toISOString();
  const { error } = await supabase.from('drone_gakka_progress').upsert({ user_id: req.user.id, state, updated_at }, { onConflict: 'user_id' });
  if (error) {
    if (isMissingTable(error)) return res.status(503).json({ error: 'not_ready' });
    console.error('[drone-gakka] save progress', error.message);
    return res.status(500).json({ error: '記録を保存できませんでした' });
  }
  res.json({ ok: true, updated_at });
});

// ---- /drone-gakka/data.json：問題データに講習動画の ID を足して配る（server.js が requireAuth の後に呼ぶ） ----
// リポジトリ（公開）の data.json には「第何話の何秒」しか入っていない。ID は drone_gakka_videos から。
// テーブルが無い・空のときは動画のリンクを出さない（unit.video を外す）だけで、アプリはそのまま動く。
const fs = require('fs');
const path = require('path');
const DATA_FILE = path.join(__dirname, '../private/drone-gakka/data.json');
const VIDEO_CACHE_MS = 5 * 60 * 1000;
let baseCache = null;                       // { mtimeMs, records }
let videoCache = { at: 0, map: null };

function readBase() {
  const st = fs.statSync(DATA_FILE);
  if (!baseCache || baseCache.mtimeMs !== st.mtimeMs) baseCache = { mtimeMs: st.mtimeMs, records: JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')) };
  return baseCache.records;
}
async function loadVideos() {
  if (videoCache.map && Date.now() - videoCache.at < VIDEO_CACHE_MS) return videoCache.map;
  const { data, error } = await supabase.from('drone_gakka_videos').select('episode, youtube_id, title, duration_sec');
  if (error) { if (!isMissingTable(error)) console.error('[drone-gakka] videos', error.message); return {}; }
  const map = {};
  for (const v of data || []) map[v.episode] = { id: v.youtube_id, title: v.title || '', dur: v.duration_sec || 0 };
  videoCache = { at: Date.now(), map };
  return map;
}
/** 動画の ID を足した問題データ（純関数。テスト用に分けてある） */
function withVideos(records, videos) {
  const has = Object.keys(videos).length > 0;
  return records.map((r) => {
    if (r.type === 'meta') return has ? Object.assign({}, r, { videos }) : r;
    if (r.type === 'unit' && r.video) {
      const v = videos[r.video.episode];
      return Object.assign({}, r, { video: v ? { youtube_id: v.id, duration_sec: r.video.duration_sec || v.dur } : null });
    }
    return r;
  });
}
async function serveData(req, res) {
  try {
    const out = withVideos(readBase(), await loadVideos());
    res.set('Cache-Control', 'private, no-cache');
    res.json(out);
  } catch (e) {
    console.error('[drone-gakka] data.json', e.message);
    res.status(500).json({ error: '問題のデータを読み込めませんでした' });
  }
}

module.exports = router;
module.exports.serveData = serveData;
module.exports._test = { isMissingTable, MAX_STATE_BYTES, withVideos };
