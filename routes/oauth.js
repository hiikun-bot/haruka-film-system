// routes/oauth.js — ユーザーOAuth（Google）の同意フロー
//
// 役割:
//   - GET  /oauth/google/start     → Google 同意画面へリダイレクト
//   - GET  /oauth/google/callback  → code をトークンに交換して保存し、元の画面へ戻す
//   - GET  /oauth/google/status    → 連携状態と必要スコープを JSON で返す（フロント判定用）
//   - POST /oauth/google/disconnect → 連携解除（refresh_token をDBから消す）
//   - GET  /oauth/chatwork/start・callback → 🏢 会議の呼び出しを本人の名前で Chatwork へ送る許可（ADR 075）
//     ?purpose=notify なら 💬 チェック依頼などの通知を本人の名前で送る許可（ADR 087。別の許可として保存）
//
// すべて requireAuth（haruka セッション必須）。drive.file スコープ前提。

const express = require('express');
const router = express.Router();
const crypto = require('crypto');

const { requireAuth } = require('../auth');
const oauthLib = require('../lib/google-oauth');
const gmailSend = require('../lib/gmail-send');
const chatwork = require('../lib/chatwork-oauth');
const supabase = require('../supabase');

router.use(requireAuth);

// ==================== 開始: 同意画面にリダイレクト ====================
// クエリ:
//   next: 連携完了後に戻したい URL（オプション。/haruka.html 等に制限）
router.get('/google/start', (req, res) => {
  if (!oauthLib.isConfigured()) {
    return res.status(503).send(
      'Google OAuth が未設定です。Railway 環境変数 GOOGLE_OAUTH_CLIENT_ID / GOOGLE_OAUTH_CLIENT_SECRET / GOOGLE_OAUTH_REDIRECT_URI を設定してください。docs/oauth-setup-resumable-upload.md を参照。'
    );
  }
  const next = String(req.query.next || '/haruka.html');
  // オープンリダイレクト防止: /haruka.html 以下しか許可しない
  const safeNext = /^\/haruka\.html(\?|$)/.test(next) ? next : '/haruka.html';

  // CSRF 対策の state: ランダム値をセッションに保存し、callback で照合
  const stateNonce = crypto.randomBytes(16).toString('hex');
  req.session = req.session || {};
  req.session.googleOAuthState = stateNonce;
  req.session.googleOAuthNext = safeNext;
  // purpose=gmail: 🤝 営業メールを本人の Gmail から送るための連携（ADR 056）。
  //   Drive 用とは別の行（scope_key='gmail.send'）に保存する。権限は「送信」と「アドレスの確認」だけ。
  const purpose = String(req.query.purpose || '') === 'gmail' ? 'gmail' : 'drive';
  req.session.googleOAuthPurpose = purpose;

  const url = oauthLib.buildConsentUrl({
    state: stateNonce,
    scopes: purpose === 'gmail' ? gmailSend.SCOPES : oauthLib.getConfiguredScopes(),
    // Gmail 用のトークンに、以前許可した Drive などの権限を混ぜない（送信だけに絞る）
    includeGrantedScopes: purpose !== 'gmail',
  });
  res.redirect(url);
});

// ==================== コールバック ====================
router.get('/google/callback', async (req, res) => {
  try {
    const { code, state, error: oauthError } = req.query || {};
    if (oauthError) {
      // Gmail 連携を同意画面でキャンセルしたときは、行き止まりにせず営業ページへ戻す
      if (req.session?.googleOAuthPurpose === 'gmail') {
        const back = req.session.googleOAuthNext || '/haruka.html';
        try {
          delete req.session.googleOAuthState;
          delete req.session.googleOAuthNext;
          delete req.session.googleOAuthPurpose;
        } catch (_) {}
        return res.redirect(back + (back.includes('?') ? '&' : '?') + 'gmail_oauth=denied');
      }
      return res.status(400).send(`OAuth エラー: ${String(oauthError)}`);
    }
    if (!code) return res.status(400).send('code がありません');

    const expected = req.session?.googleOAuthState;
    if (!expected || String(state) !== String(expected)) {
      return res.status(400).send('state が一致しません（CSRF 検査失敗）');
    }
    const next = req.session?.googleOAuthNext || '/haruka.html';

    const purpose = req.session?.googleOAuthPurpose === 'gmail' ? 'gmail' : 'drive';

    const tokens = await oauthLib.exchangeCode(String(code));
    if (purpose === 'gmail') {
      try {
        delete req.session.googleOAuthState;
        delete req.session.googleOAuthNext;
        delete req.session.googleOAuthPurpose;
      } catch (_) {}
      const sepG = next.includes('?') ? '&' : '?';
      // 同意画面で「メール送信」のチェックを外された場合は保存しない
      if (!gmailSend.hasSendScope(tokens.scope)) {
        return res.redirect(next + sepG + 'gmail_oauth=denied');
      }
      await oauthLib.saveTokens({ userId: req.user.id, tokens, scopeKey: gmailSend.SCOPE_KEY });
      gmailSend.forgetSenderEmail(req.user.id);
      return res.redirect(next + sepG + 'gmail_oauth=connected');
    }
    await oauthLib.saveTokens({
      userId: req.user.id,
      tokens,
      scopeKey: 'drive.file',
    });

    // セッションから一度限りの state を捨てる
    try {
      delete req.session.googleOAuthState;
      delete req.session.googleOAuthNext;
      delete req.session.googleOAuthPurpose;
    } catch (_) {}

    // 戻り先に「連携成功」フラグ付きでリダイレクト
    const sep = next.includes('?') ? '&' : '?';
    res.redirect(next + sep + 'drive_oauth=connected');
  } catch (e) {
    console.error('[oauth/google/callback] error:', e);
    res.status(500).send('OAuth 連携に失敗しました: ' + (e?.message || String(e)));
  }
});

// ==================== 連携状態 ====================
router.get('/google/status', async (req, res) => {
  try {
    if (!oauthLib.isConfigured()) {
      return res.json({
        configured: false,
        connected: false,
        scopes: oauthLib.getConfiguredScopes(),
        message: 'Google OAuth が未設定です（管理者向け: GOOGLE_OAUTH_CLIENT_ID 等の環境変数を設定してください）',
      });
    }
    const stored = await oauthLib.getStoredTokens({
      userId: req.user.id,
      scopeKey: 'drive.file',
    });
    res.json({
      configured: true,
      connected: !!(stored && stored.refresh_token),
      scopes: oauthLib.getConfiguredScopes(),
      granted_scopes: stored?.granted_scopes || null,
      expires_at: stored?.expires_at || null,
    });
  } catch (e) {
    console.error('[oauth/google/status] error:', e);
    res.status(500).json({ error: e?.message || String(e) });
  }
});

// ==================== 連携解除 ====================
router.post('/google/disconnect', async (req, res) => {
  try {
    await oauthLib.clearStoredTokens({ userId: req.user.id, scopeKey: 'drive.file' });
    res.json({ ok: true });
  } catch (e) {
    console.error('[oauth/google/disconnect] error:', e);
    res.status(500).json({ error: e?.message || String(e) });
  }
});

// ==================== Chatwork（バーチャルオフィスの呼び出し・ADR 075） ====================
const chatworkBack = (notify, r) => (notify ? '/haruka.html?page=chatwork&chatwork=' : '/office/?chatwork=') + r;
router.get('/chatwork/start', (req, res) => {
  const notify = req.query.purpose === 'notify';
  if (!chatwork.isConfigured()) return res.redirect(chatworkBack(notify, 'off'));
  req.session.chatworkOAuthNotify = notify;
  req.session.chatworkOAuthState = crypto.randomBytes(16).toString('hex');
  res.redirect(chatwork.consentUrl(req.session.chatworkOAuthState, req.get('host'), notify ? chatwork.NOTIFY : undefined));
});
router.get('/chatwork/callback', async (req, res) => {
  const expected = req.session.chatworkOAuthState; const notify = !!req.session.chatworkOAuthNotify;
  delete req.session.chatworkOAuthState; delete req.session.chatworkOAuthNotify;   // 1 回きり
  const back = (r) => res.redirect(chatworkBack(notify, r));
  const { code, state, error } = req.query;
  if (!expected || typeof state !== 'string' || state !== expected) return back('retry');
  if (error || typeof code !== 'string' || !code) return back('denied');
  try {
    const tokens = await chatwork.exchange(code, req.get('host'));
    // 登録してある Chatwork と違うアカウントなら、つながない（別の人の名前で送るのを防ぐ）
    const { data, error: dbError } = await supabase.from('users').select('chatwork_dm_id').eq('id', req.user.id).maybeSingle();
    if (dbError) throw dbError;
    const known = String(data?.chatwork_dm_id || '').trim();
    if (/^\d+$/.test(known) && known !== await chatwork.me(tokens.access_token)) return back('other');
    await chatwork.save(req.user.id, tokens, notify ? chatwork.NOTIFY : undefined);
    back('connected');
  } catch (e) { console.error('[oauth/chatwork]', e.message); back('retry'); }
});

module.exports = router;
