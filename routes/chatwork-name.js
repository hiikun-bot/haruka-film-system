// routes/chatwork-name.js — 💬 チェック依頼・修正依頼などを、操作した本人の名前で Chatwork へ送る設定（ADR 087）
//   mount: server.js で app.use('/api/haruka/chatwork-name', …) を harukaRouter より前に置く
//   GET  /     … {ready, connected} 自分がつないでいるか
//   POST /off  … つなぐのをやめる（保存した許可を消す）
// つなぐ入口は routes/oauth.js の /oauth/chatwork/start?purpose=notify。
// 権限: ログインしている本人の分だけ（req.user.id。VIEW AS の影響なし・管理者も他人の分は触れない）。
const express = require('express');
const { requireAuth } = require('../auth');
const CW = require('../lib/chatwork-oauth');

const router = express.Router();
router.use(requireAuth);
const wrap = (fn) => async (req, res) => {
  try { await fn(req, res); } catch (e) { console.error('[chatwork-name]', e.message); res.status(500).json({ error: '読み込めませんでした。少し待ってから、もう一度お試しください' }); }
};
router.get('/', wrap(async (req, res) => {
  const ready = CW.isConfigured();
  res.json({ ready, connected: ready && !!(await CW.stored(req.user.id, CW.NOTIFY)) });
}));
router.post('/off', wrap(async (req, res) => { await CW.remove(req.user.id, CW.NOTIFY); res.json({ ok: true }); }));

module.exports = router;
