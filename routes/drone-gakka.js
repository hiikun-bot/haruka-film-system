// routes/drone-gakka.js
// =============================================================
// 🚁 ドローン二等 学科トレーニング：人ごとの学習記録 API（ADR 061）
//
// mount: server.js で app.use('/api/haruka/drone-gakka', require('./routes/drone-gakka'))
//        を app.use('/api/haruka', harukaRouter) より前に置く。
//
//   GET /progress … 自分の記録 { me: {id, name}, state, updated_at }（まだ無ければ state は null）
//   PUT /progress … 前回の保存から増えた分（回答ごとの差分）を足し込む
//                   { deltas: {問題ID: {n, ok, last, at}}, results: {キー: 結果}, lastmock }
//                   → 足し込んだ後の記録全体 { state, updated_at } を返す（アプリはそれを取り込む）。
//                   記録全体を上書きしないので、スマホとパソコンを同時に使っても片方の分が消えない。
//                   古いアプリが送る { state }（記録全体）は「回数の多い方・新しい方」で合わせるだけ（上書きしない）。
//                   同時に保存が来たときは updated_at を見て読み直し、最大 4 回やり直す。
//   POST /progress/reset … 学習記録のリセット（忘れたころに解き直す用。2026-12-08）
//                   { all: true } … 全部 ／ { ids: [問題ID…], keys: [結果のキー…] } … 分野の分だけ
//                   消した時刻を state.cut に残し、ほかの端末が後から送ってくる「リセット前の回答」は足さない。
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

// ---- 記録の足し込み（純関数。テスト用に分けてある） ----
const MAX_DELTAS = 2000;
const at = (x) => (x && Number.isFinite(Number(x.at)) ? Number(x.at) : 0);
const newer = (a, b) => (!a ? b || null : !b ? a : at(b) > at(a) ? b : a);
const isObj = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
const intIn = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;

/** 送られてきた変更を検証する。おかしければ null */
function parseChanges(body) {
  if (!isObj(body)) return null;
  if (isObj(body.state)) return { legacy: body.state };
  if (!isObj(body.deltas) && !isObj(body.results) && !isObj(body.lastmock)) return null;
  const deltas = isObj(body.deltas) ? body.deltas : {};
  const keys = Object.keys(deltas);
  if (keys.length > MAX_DELTAS) return null;
  for (const id of keys) {
    const d = deltas[id];
    if (id.length > 60 || !isObj(d) || !intIn(d.n, 1, 1000) || !intIn(d.ok, 0, d.n) || !Number.isFinite(Number(d.at))) return null;
  }
  const results = isObj(body.results) ? body.results : {};
  if (Object.keys(results).length > 200 || Object.values(results).some((r) => r != null && !isObj(r))) return null;
  if (body.lastmock != null && !isObj(body.lastmock)) return null;
  if (body.bid != null && (typeof body.bid !== 'string' || !/^[\w-]{6,40}$/.test(body.bid))) return null;
  return { deltas, results, lastmock: body.lastmock || null, bid: body.bid || null };
}

// ---- リセット：消した時刻（cut）。これ以前の回答・結果は、ほかの端末から届いても足さない ----
const readCut = (c) => ({ all: isObj(c) && Number.isFinite(Number(c.all)) ? Number(c.all) : 0, q: Object.assign({}, isObj(c) && isObj(c.q) ? c.q : {}), r: Object.assign({}, isObj(c) && isObj(c.r) ? c.r : {}) });
const cutQ = (cut, id) => Math.max(cut.all, Number(cut.q[id]) || 0);
const cutR = (cut, k) => Math.max(cut.all, Number(cut.r[k]) || 0);
const after = (x, c) => !c || at(x) > c;          // リセットしていなければ、時刻が無い古い記録もそのまま通す

/** リセットの指定を検証する。おかしければ null */
function parseReset(body) {
  if (!isObj(body)) return null;
  if (body.all === true) return { all: true };
  const ids = Array.isArray(body.ids) ? body.ids : null;
  const keys = Array.isArray(body.keys) ? body.keys : [];
  if (!ids || !ids.length || ids.length > MAX_DELTAS || keys.length > 200) return null;
  if (ids.some((id) => typeof id !== 'string' || !id || id.length > 60) || keys.some((k) => typeof k !== 'string' || !k || k.length > 200)) return null;
  return { ids, keys };
}

/** 記録をリセットした新しい記録を返す（元は変えない）。now はサーバーの時刻 */
function applyReset(state, rs, now) {
  const cur = isObj(state) ? state : {};
  const bids = Array.isArray(cur.bids) ? cur.bids.slice() : [];
  if (rs.all) return { v: 1, progress: {}, lastmock: null, results: {}, bids, cut: { all: now, q: {}, r: {} } };
  const out = { v: 1, progress: Object.assign({}, cur.progress || {}), lastmock: cur.lastmock || null, results: Object.assign({}, cur.results || {}), bids, cut: readCut(cur.cut) };
  for (const id of rs.ids) { delete out.progress[id]; out.cut.q[id] = now; }
  for (const k of rs.keys) { delete out.results[k]; out.cut.r[k] = now; }
  return out;
}

/** いまの記録に変更を足し込んだ新しい記録を返す（元は変えない） */
function applyChanges(state, ch) {
  const cur = isObj(state) ? state : {};
  const cut = readCut(cur.cut);
  const out = { v: 1, progress: Object.assign({}, cur.progress || {}), lastmock: cur.lastmock || null, results: Object.assign({}, cur.results || {}), bids: Array.isArray(cur.bids) ? cur.bids.slice() : [] };
  if (isObj(cur.cut)) out.cut = cut;
  const freshR = (k, r) => isObj(r) && after(r, cutR(cut, k));
  const freshLm = (r) => (isObj(r) && after(r, cut.all) ? r : null);
  if (ch.legacy) {                     // 古いアプリ：回数の多い方・同じなら新しい方（上書きはしない）
    for (const [id, p] of Object.entries(ch.legacy.progress || {})) {
      const q = out.progress[id];
      if (isObj(p) && after(p, cutQ(cut, id)) && (!q || (p.n || 0) > (q.n || 0) || ((p.n || 0) === (q.n || 0) && at(p) > at(q)))) out.progress[id] = p;
    }
    for (const [k, r] of Object.entries(ch.legacy.results || {})) if (freshR(k, r)) out.results[k] = newer(out.results[k], r);
    out.lastmock = newer(out.lastmock, freshLm(ch.legacy.lastmock));
    return out;
  }
  // 同じ送信（通信が切れて送り直したもの）は 2 回足さない。送信ごとの ID を最近 50 件だけ覚えておく
  if (ch.bid) {
    if (out.bids.includes(ch.bid)) return out;
    out.bids = out.bids.concat(ch.bid).slice(-50);
  }
  for (const [id, d] of Object.entries(ch.deltas)) {
    if (!after(d, cutQ(cut, id))) continue;                           // リセットより前の回答（ほかの端末に残っていた分）は足さない
    const q = Object.assign({ n: 0, ok: 0, last: false, at: 0 }, out.progress[id] || {});
    q.n += d.n; q.ok += d.ok;
    if (Number(d.at) >= at(q)) { q.last = !!d.last; q.at = Number(d.at); }   // 「直近が正解か」は新しい方
    out.progress[id] = q;
  }
  for (const [k, r] of Object.entries(ch.results)) if (freshR(k, r)) out.results[k] = newer(out.results[k], r);
  out.lastmock = newer(out.lastmock, freshLm(ch.lastmock));
  return out;
}

router.get('/progress', async (req, res) => {
  const { data, error } = await supabase.from('drone_gakka_progress').select('state, updated_at').eq('user_id', req.user.id).maybeSingle();
  if (error) {
    if (isMissingTable(error)) return res.status(503).json({ error: 'not_ready' });
    console.error('[drone-gakka] get progress', error.message);
    return res.status(500).json({ error: '記録を読み込めませんでした' });
  }
  res.set('Cache-Control', 'no-store');
  res.json({ me: { id: String(req.user.id), name: myName(req.user) }, state: data ? data.state : null, updated_at: data ? data.updated_at : null });
});

/** 自分の記録を読み、make(いまの記録) で作った記録を書く。同時に保存が来たら読み直して最大 4 回やり直す */
async function saveWith(req, res, make) {
  const fail = (error) => {
    if (isMissingTable(error)) return res.status(503).json({ error: 'not_ready' });
    console.error('[drone-gakka] save progress', error.message);
    return res.status(500).json({ error: '記録を保存できませんでした' });
  };
  for (let attempt = 0; attempt < 4; attempt++) {
    const { data: row, error } = await supabase.from('drone_gakka_progress').select('state, updated_at').eq('user_id', req.user.id).maybeSingle();
    if (error) return fail(error);
    const state = make(row && row.state);
    if (Buffer.byteLength(JSON.stringify(state)) > MAX_STATE_BYTES) return res.status(413).json({ error: '記録が大きすぎます' });
    const updated_at = new Date(Math.max(Date.now(), row ? Date.parse(row.updated_at) + 1 : 0)).toISOString();
    if (!row) {
      const { error: e2 } = await supabase.from('drone_gakka_progress').insert({ user_id: req.user.id, state, updated_at });
      if (!e2) return res.json({ ok: true, state, updated_at });
      if (e2.code === '23505') continue;                     // ほかの端末が先に作った → 読み直す
      return fail(e2);
    }
    // 読んだ時から誰も書いていないときだけ書く（同時に保存されたら読み直して足し直す）
    const { data: upd, error: e3 } = await supabase.from('drone_gakka_progress').update({ state, updated_at })
      .eq('user_id', req.user.id).eq('updated_at', row.updated_at).select('user_id');
    if (e3) return fail(e3);
    if (upd && upd.length) return res.json({ ok: true, state, updated_at });
  }
  res.status(409).json({ error: '保存が混み合っています。少し待ってからもう一度お試しください' });
}

router.put('/progress', async (req, res) => {
  if (Buffer.byteLength(JSON.stringify(req.body || {})) > MAX_STATE_BYTES) return res.status(413).json({ error: '記録が大きすぎます' });
  const ch = parseChanges(req.body);
  if (!ch) return res.status(400).json({ error: '記録の形が正しくありません' });
  return saveWith(req, res, (state) => applyChanges(state, ch));
});

router.post('/progress/reset', async (req, res) => {
  const rs = parseReset(req.body);
  if (!rs) return res.status(400).json({ error: 'リセットする範囲が正しくありません' });
  const now = Date.now();
  return saveWith(req, res, (state) => applyReset(state, rs, now));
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
module.exports._test = { isMissingTable, MAX_STATE_BYTES, withVideos, parseChanges, applyChanges, parseReset, applyReset };
