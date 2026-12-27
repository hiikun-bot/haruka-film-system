// routes/office-chatwork.js — 🏢 会議の呼び出しを、本人の名前で Chatwork へ送る設定（ADR 075）。routes/office.js から組み込む
//   GET  /chatwork      … {ready, connected} 自分がつないでいるか。最高管理者には room（全体チャットの番号）も返す
//   POST /chatwork/off  … つなぐのをやめる（保存した許可を消す）
//   PUT  /chatwork/room … {url} 個別に送れないときに出す部屋（最高管理者だけ。空で「出さない」）
// つなぐ入口は routes/oauth.js の /oauth/chatwork/start。
const { requireSuperAdmin, isSuperAdminUser } = require('../auth');
const CW = require('../lib/chatwork-oauth');
const C = require('../utils/office-chatwork');

module.exports = function officeChatwork(router, { wrap }) {
  router.get('/chatwork', wrap(async (req, res, me) => {
    const ready = CW.isConfigured();
    res.json({ ready, connected: ready && !!(await CW.stored(me)), ...(isSuperAdminUser(req.user) ? { room: await C.getRoom() } : {}) });
  }));
  router.post('/chatwork/off', wrap(async (req, res, me) => { await CW.remove(me); res.json({ ok: true }); }));
  router.put('/chatwork/room', requireSuperAdmin, wrap(async (req, res) => {
    const id = req.body.url === '' ? '' : C.cleanRoom(req.body.url);
    if (id === null) return res.status(400).json({ error: 'Chatworkの部屋のURL（https://www.chatwork.com/#!rid…）を貼ってください' });
    await C.setRoom(id); res.json({ room: id });
  }));
};
