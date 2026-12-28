// routes/passkeys.js
// =============================================================
// 🔐 パスキーの登録・一覧・削除（ADR 062）。ログインそのものは server.js の /auth/passkey/login/*
//
// mount: server.js で app.use('/api/haruka/passkeys', require('./routes/passkeys'))
//        を app.use('/api/haruka', harukaRouter) より前に置く。
//
//   GET    /                  … 自分のパスキーの一覧
//   POST   /register/options  … 登録を始める（端末に渡す問い合わせ）
//   POST   /register/verify   … 端末の答えを確かめて保存 { response, name? }
//   DELETE /:id               … 自分のパスキーを消す
//
// 権限: ログインしている本人のパスキーだけ（req.user.id・VIEW AS の影響なし。管理者でも他人のものは触れない）。
// 顔認証・指紋などの本人確認（userVerification）を必須にする。
// 登録の前に HFS アカウントの再認証（Google かパスワード・10 分以内。ADR 054 と同じ reauth_at）を必須にする。
//   端末の顔認証は「端末の持ち主」の確認で、HFS アカウント本人の確認ではない。IP 自動ログインや
//   開きっぱなしのセッションから、別の場所でも使える鍵を作られないようにするため。
// =============================================================
const express = require('express');
const supabase = require('../supabase');
const { requireAuth } = require('../auth');
const P = require('../utils/passkey');
const { reauthStatus } = require('../utils/bank-transfer');
const googleLogin = require('../utils/google-login');

const router = express.Router();
router.use(requireAuth);

let swa = null;
const lib = () => (swa = swa || require('@simplewebauthn/server'));
const isMissingTable = (err) => !!err && (err.code === '42P01' || err.code === 'PGRST205');
const host = (req) => String(req.get('host') || '').split(',')[0].trim();

/** 再認証が 10 分以内でなければ 401 reauth_required（画面は本人確認の欄を出す） */
function requireReauth(req, res, next) {
  if (reauthStatus(req).ok) return next();
  res.status(401).json({
    error: 'パスキーを登録する前に、HFS アカウントの本人確認（Google かパスワード）をしてください',
    code: 'reauth_required',
    google_reauth_available: googleLogin.isEnabled() && !!googleLogin.resolveCallbackUrl(host(req)),
  });
}

router.get('/', async (req, res) => {
  const { data, error } = await supabase.from('user_passkeys').select('id, device_name, backed_up, created_at, last_used_at')
    .eq('user_id', req.user.id).order('created_at', { ascending: true });
  if (error) {
    if (isMissingTable(error)) return res.json({ items: [], ready: false });
    console.error('[passkeys] list', error.message);
    return res.status(500).json({ error: 'パスキーの一覧を読み込めませんでした' });
  }
  res.json({ items: data || [], ready: true, rp_ok: !!P.resolveRp(host(req)), reauth: reauthStatus(req) });
});

router.post('/register/options', requireReauth, async (req, res) => {
  const rp = P.resolveRp(host(req));
  if (!rp) return res.status(400).json({ error: 'このアドレスからはパスキーを登録できません。いつもの HFS のアドレスで開き直してください' });
  const { data: mine, error } = await supabase.from('user_passkeys').select('credential_id, transports').eq('user_id', req.user.id);
  if (error) {
    if (isMissingTable(error)) return res.status(503).json({ error: 'パスキーはまだ準備中です' });
    return res.status(500).json({ error: 'パスキーの登録を始められませんでした' });
  }
  if ((mine || []).length >= P.MAX_PASSKEYS_PER_USER) return res.status(400).json({ error: `パスキーは ${P.MAX_PASSKEYS_PER_USER} 個までです。使っていないものを消してください` });
  const u = req.user;
  const options = await lib().generateRegistrationOptions({
    rpName: P.RP_NAME,
    rpID: rp.rpID,
    userName: u.email || String(u.id),
    userDisplayName: u.nickname || u.full_name || u.email || '',
    userID: Buffer.from(String(u.id), 'utf8'),
    attestationType: 'none',
    excludeCredentials: (mine || []).map((c) => ({ id: c.credential_id, transports: c.transports || undefined })),
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
  });
  req.session.passkey_reg = { challenge: options.challenge, at: Date.now() };
  res.json(options);
});

router.post('/register/verify', requireReauth, async (req, res) => {
  const rp = P.resolveRp(host(req));
  const c = P.takeChallenge(req.session, 'passkey_reg');
  if (!rp || !c) return res.status(400).json({ error: '登録の有効期限が切れました。もう一度お試しください' });
  let v;
  try {
    v = await lib().verifyRegistrationResponse({
      response: req.body && req.body.response,
      expectedChallenge: c.challenge,
      expectedOrigin: rp.origin,
      expectedRPID: rp.rpID,
      requireUserVerification: true,
    });
  } catch (e) {
    console.warn('[passkeys] register verify failed:', e.message);
    return res.status(400).json({ error: 'パスキーを確かめられませんでした。もう一度お試しください' });
  }
  if (!v.verified || !v.registrationInfo) return res.status(400).json({ error: 'パスキーを確かめられませんでした' });
  const cred = v.registrationInfo.credential;
  const row = {
    user_id: req.user.id,
    credential_id: cred.id,
    public_key: Buffer.from(cred.publicKey).toString('base64url'),
    counter: cred.counter || 0,
    transports: cred.transports || [],
    backed_up: !!v.registrationInfo.credentialBackedUp,
    device_name: P.cleanName(req.body && req.body.name, req.headers['user-agent']),
  };
  const { data, error } = await supabase.from('user_passkeys').insert(row).select('id, device_name, backed_up, created_at, last_used_at').single();
  if (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'このパスキーは登録済みです' });
    console.error('[passkeys] save', error.message);
    return res.status(500).json({ error: 'パスキーを保存できませんでした' });
  }
  res.json({ ok: true, item: data });
});

router.delete('/:id', async (req, res) => {
  const { data, error } = await supabase.from('user_passkeys').delete().eq('id', req.params.id).eq('user_id', req.user.id).select('id');
  if (error) return res.status(500).json({ error: 'パスキーを消せませんでした' });
  if (!data || !data.length) return res.status(404).json({ error: 'パスキーが見つかりません' });
  res.json({ ok: true });
});

module.exports = router;
