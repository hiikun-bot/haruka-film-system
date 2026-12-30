// server.js — HARUKA FILM SYSTEM バックエンドサーバー
// Express（エクスプレス）: Node.js用の軽量Webサーバーフレームワーク
// このファイルは認証・セッション・静的配信のみを担当し、
// アプリケーションロジックは routes/haruka.js（Supabase 経由）に集約されている。

// Railway から Supabase への接続が IPv6 経路 (AAAA) で詰まるため、
// DNS 解決を IPv4 優先に固定する。schema-sync も Supabase REST もこれで救済。
require('dns').setDefaultResultOrder('ipv4first');

require('dotenv').config();
// Railway の本番環境では NODE_ENV=production に固定する（express を読む前に決める）。
// Railway の変数名に不可視のタブが混入して NODE_ENV が効いていなかったため（cookie の Secure・
// SESSION_SECRET 必須チェック・localhost への戻り先禁止が本番で効いていなかった）。手元・他環境は変えない。
require('./utils/runtime-env').applyRuntimeEnv(process.env, console);
// 手元（NODE_ENV≠production）なのに本番DBを向いていたら大きな警告を出す（止めない・docs/dev-db-setup.md）。
// 本番の判定は PROD_SUPABASE_PROJECT_REF。ALLOW_PROD_DB_FROM_LOCAL=1 で黙る。schema-sync より前に出す。
require('./utils/prod-db-guard').warnIfLocalPointsToProd(process.env, console);
const { logEnvCredentialsHealth } = require('./lib/google-service-account');
const harukaRouter = require('./routes/haruka');
// 案件収支機能（feature flag: ENABLE_PROJECT_ACCOUNTING）— Step B
const accountingEnabled = ['true', '1', 'on', 'yes'].includes(String(process.env.ENABLE_PROJECT_ACCOUNTING || '').toLowerCase());
const accountingRouter = accountingEnabled ? require('./routes/accounting') : null;
const supabase = require('./supabase');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const compression = require('compression');
const path = require('path');

const { passport: passportInstance, requireAuth, requirePermission, isSuperAdminUser } = require('./auth');
const { replaceAvatarDataUrls } = require('./utils/avatar-ref');
// haruka.html 配信最適化（インラインJSミニファイ + brotli/gzip事前圧縮 + ETag/304）
// 準備完了までは従来どおり元ファイルを sendFile するため起動はブロックしない
const harukaHtmlDelivery = require('./utils/haruka-html-delivery');
harukaHtmlDelivery.init();
const session    = require('express-session');
const bcrypt     = require('bcryptjs');
const { validateNewPassword } = require('./utils/password');
const { v4: uuidv4 } = require('uuid');
const { SupabaseSessionStore } = require('./lib/supabase-session-store');

const app = express();
const PORT = process.env.PORT || 3000;

// ==================== ビルド ID ====================
// クライアント (`/api/build-info` + `X-Server-Build` ヘッダ) から参照される。
// Railway のビルド時環境変数があればそれを優先。なければ起動時に git から取得。
// git も失敗したら起動時刻を fallback として使い、いずれも module-level でキャッシュ。
const BUILD_ID = (() => {
  const fromEnv = process.env.RAILWAY_GIT_COMMIT_SHA
               || process.env.GIT_COMMIT_SHA
               || process.env.COMMIT_SHA
               || process.env.GIT_COMMIT
               || process.env.SOURCE_VERSION;
  if (fromEnv) return String(fromEnv).slice(0, 12);
  try {
    const { execSync } = require('child_process');
    const sha = execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString().trim();
    if (sha) return sha;
  } catch (_) { /* git 取れなければ次の fallback */ }
  return Date.now().toString();
})();
console.log(`[build] BUILD_ID = ${BUILD_ID}`);
logEnvCredentialsHealth('server:start');
console.info('[video-org] gemini-env', JSON.stringify({
  google_cloud_project: process.env.GOOGLE_CLOUD_PROJECT || null,
  google_cloud_location: process.env.GOOGLE_CLOUD_LOCATION || 'asia-northeast1',
  gemini_model: process.env.GEMINI_MODEL || 'gemini-3.8-flash',
}));

// ==================== ミドルウェア ====================
// ミドルウェア: リクエストとレスポンスの間で処理を挟む仕組み

// 壊さない範囲のセキュリティヘッダのみ。CSP は既存のインライン script/style を割るため
// 本 PR では入れない（report-only 含めて段階導入は別 PR で扱う）。
app.use(helmet({
  contentSecurityPolicy: false,
  crossOriginEmbedderPolicy: false,
  crossOriginOpenerPolicy: false,
  crossOriginResourcePolicy: false,
  // HSTS は Railway 経由で常時 HTTPS のため有効化したいが、独自ドメイン側で
  // HTTPS 切れに弱いユーザーが残る可能性があるので別 PR で扱う
  strictTransportSecurity: false,
  referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
  frameguard: { action: 'sameorigin' },
}));

app.use(cors({ origin: process.env.APP_URL || 'http://localhost:3000', credentials: true }));

// gzip 圧縮（haruka.html は 2.2MB あるため転送量・体感速度の改善が大きい）。
// - 動画ストリーミング（/api/haruka/files/:id/stream 等の Range リクエスト経路）は
//   圧縮対象から除外する。206 Partial Content の Content-Range/Content-Length を
//   壊さないため、Range ヘッダ付きリクエストは無条件でスキップ。
// - それ以外はデフォルト filter（compressible な Content-Type のみ圧縮。
//   video/mp4 等のバイナリと Cache-Control: no-transform は自動でスキップ）。
app.use(compression({
  filter: (req, res) => {
    if (req.headers.range) return false; // 動画等の Range 配信は素通し
    return compression.filter(req, res);
  },
}));

// すべてのレスポンスに X-Server-Build ヘッダを付与（クライアント側のバージョン照合用）
app.use((req, res, next) => {
  res.setHeader('X-Server-Build', BUILD_ID);
  next();
});

// クライアント (haruka.html) が起動時に呼ぶ軽量エンドポイント。
// 認証不要（ヘッダ値と同じ build しか返さない）。404 ノイズを止めるための実装。
// セッション/認証 middleware より前に登録して負荷を避ける。
app.get('/api/build-info', (req, res) => {
  res.json({ build: BUILD_ID });
});

// Supabase サーキットブレーカー連動の工事中モード。
// require した瞬間に listener が登録され、open/closed 遷移時に Slack 通知される。
const supabaseFetch = require('./utils/supabase-fetch');
const { validateGoogleAccountEmail } = require('./utils/google-email');
require('./utils/maintenance-notifier');

// ヘルスチェック: Supabase 接続が open でなければ 200、open のときは 503。
// Railway の health check と工事中画面の自動リロードから叩かれる。
app.get('/healthz', (req, res) => {
  const status = supabaseFetch.getStatus();
  const ok = status !== 'open';
  res.status(ok ? 200 : 503).json({ ok, supabase: status });
});

// 工事中ページは middleware より前に静的配信（middleware で巻き戻されないよう）
app.use('/maintenance.html', express.static(path.join(__dirname, 'public/maintenance.html')));
// プライバシーポリシー / 利用規約 は Google OAuth 審査要件として常時 publicly accessible である必要があるため
// 認証ミドルウェアもサーキットブレーカーも経由させない
app.use('/privacy.html', express.static(path.join(__dirname, 'public/privacy.html')));
app.use('/terms.html',   express.static(path.join(__dirname, 'public/terms.html')));
// 🎬 プロモ動画の紹介ページ（ADR 056）。営業メールの相手（メンバーではない人）が開くので
// セッション・認証より前に置く。URL は推測できない token（/pv/<token>）・noindex
app.use('/pv', require('./routes/promo-public'));
// 📇 名刺アプリからの受け皿（ADR 064）。相手は人ではなく別システムの名刺アプリなので、
// セッション・認証・JSON 読み取りより前に置く（署名の確かめに、届いた本文そのままのバイト列が要る）。
// 合言葉 MEISHI_INTAKE_SECRET が無いあいだは休眠（404）
app.use('/intake/meishi', require('./routes/meishi-intake'));

// サーキットブレーカーが open のとき:
//  - /healthz, /maintenance.html, 静的アセット (画像/CSS/フォント) は素通し
//  - API は 503 JSON
//  - それ以外（HTML 系）は maintenance.html
app.use((req, res, next) => {
  if (supabaseFetch.getStatus() !== 'open') return next();
  const p = req.path;
  if (
    p === '/healthz' ||
    p === '/maintenance.html' ||
    p.startsWith('/icon-') ||
    p.endsWith('.png') ||
    p.endsWith('.jpg') ||
    p.endsWith('.svg') ||
    p.endsWith('.css') ||
    p.endsWith('.woff2') ||
    p === '/manifest.json' ||
    p === '/service-worker.js'
  ) return next();
  if (p.startsWith('/api/')) {
    return res.status(503).json({ error: 'maintenance', message: 'データベース接続が一時的に不安定です。少し待って再試行してください。' });
  }
  res.status(503).sendFile(path.join(__dirname, 'public', 'maintenance.html'));
});

// セッション設定
// セッション: ログイン状態をサーバー側で管理する仕組み
// 本番では SESSION_SECRET 必須。未設定で起動するとフォールバック値で署名されてしまうため即時失敗させる。
const SESSION_SECRET = process.env.SESSION_SECRET;
if (process.env.NODE_ENV === 'production' && !SESSION_SECRET) {
  console.error('[FATAL] SESSION_SECRET is required in production. Refusing to start.');
  process.exit(1);
}
// セッション寿命: 通常 7 日。admin ロール保有者は 24 時間（ログイン時に applySessionLifetime が決める。ADR 054 Stage E）
const DEFAULT_SESSION_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const ADMIN_SESSION_MAX_AGE_MS = 24 * 60 * 60 * 1000;
// セッションストアは Supabase の http_sessions テーブル（ADR 040）。
// 以前は connect-sqlite3 で Railway Volume（/app/data/sessions.db）に置いていたが、Volume 付きサービスは
// デプロイが「旧停止 → 新起動」の順次切替になり、デプロイのたびに約 13 秒の 502 が出ていた。
// Supabase に移して Volume を外すことで healthcheck 経由の重なり切替（ゼロダウンタイム）にする。
// 行の寿命（expired_at）はセッションごとの cookie.expires から決まるので、admin の 24 時間もそのまま効く。
const sessionStore = new SupabaseSessionStore({ supabase, logger: console });
sessionStore.cleanupExpired().catch((e) => console.warn('[session-store] 起動時の失効セッション掃除に失敗:', e.message));
app.use(session({
  store: sessionStore,
  secret: require('./utils/google-login').getStateSecret(), // SESSION_SECRET（dev フォールバックは google-login.js の 1 箇所だけ）
  resave: false,
  saveUninitialized: false,
  cookie: {
    secure: process.env.NODE_ENV === 'production', // 本番ではHTTPS必須
    httpOnly: true, // JavaScriptからCookieを読めないようにしてXSS対策
    sameSite: 'lax', // 通常の遷移ログインを壊さずに CSRF 耐性を底上げ
    maxAge: DEFAULT_SESSION_MAX_AGE_MS, // 7日間
  },
}));

// 本番は CNAME で Railway に直結（間に CDN・プロキシ無し）。Railway のエッジ 1 段だけを信頼し、
// req.ip ＝ エッジが X-Forwarded-For の末尾に付けた接続元にする。
// ★ 前段に CDN／プロキシ（Cloudflare 等）を足したら、この段数と utils/rate-limit.js・utils/login-guard.js の
//   IP 単位の制限を必ず見直すこと（段数がずれると全員が同じ IP 扱いになり、ログインが止まる）
app.set('trust proxy', 1);

app.use(passportInstance.initialize());
app.use(passportInstance.session());

// ログインからの絶対有効期間（ADR 054 Stage E）。
// express-session はセッションを保存するたびに期限を延ばしうるので、cookie.maxAge だけでは
// 「ログインから 24 時間」にならない。ログイン時に session.login_at / login_max_age_ms を記録し
// （applySessionLifetime）、毎リクエストここで超過を見てログアウトさせる。
// 以降の requireAuth が API には 401、画面にはログイン画面へのリダイレクトを返す。
// この変更より前にログインしたセッション（login_at 無し）は従来どおり cookie の期限だけで切れる。
app.use((req, res, next) => {
  const s = req.session;
  if (!req.isAuthenticated?.() || !s?.login_at) return next();
  const maxAge = Number(s.login_max_age_ms) || DEFAULT_SESSION_MAX_AGE_MS;
  if (Date.now() - Number(s.login_at) <= maxAge) return next();
  console.log(`[auth] session expired (absolute lifetime ${Math.round(maxAge / 3600000)}h): user=${req.user?.id}`);
  req.logout(err => {
    // 失敗しても req.user は passport が既に null にしているので、このリクエストは未ログインとして進む
    // （requireAuth が API は 401・画面はログイン画面へ）。保存先にログイン状態が残っていても、
    // login_at は古いままなので次のリクエストでもここで弾かれ、再度失効を試みる
    if (err) console.warn('[auth] logout on session expiry failed:', err.message);
    next();
  });
});

// ==================== IPベース自動ログイン ====================
// 環境変数:
//   AUTO_LOGIN_IPS    = 許可IPカンマ区切り（例: "203.0.113.5,198.51.100.7"）
//   AUTO_LOGIN_EMAIL  = 自動ログイン対象のユーザーメールアドレス
// クッキー auto_login_off=1 が立っている場合は自動ログインを抑止（ログアウト直後など）
const AUTO_LOGIN_IPS = (process.env.AUTO_LOGIN_IPS || '').split(',').map(s => s.trim()).filter(Boolean);
const AUTO_LOGIN_EMAIL = (process.env.AUTO_LOGIN_EMAIL || '').trim().toLowerCase();
function normalizeIP(ip) {
  if (!ip) return '';
  // IPv6 でラップされた IPv4（::ffff:1.2.3.4）を IPv4 に正規化
  const m = String(ip).match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  return m ? m[1] : String(ip).trim();
}
// 接続元 IP。trust proxy 設定済みの req.ip（Railway のエッジが X-Forwarded-For の末尾に付けた値）だけを使う。
// ★ X-Forwarded-For の先頭はクライアントが自由に書けるので使わない。以前は自動ログインの許可 IP 判定に
//   先頭を使っていたため、許可 IP を書いたヘッダーを送るだけで自動ログインできてしまっていた。
function getClientIP(req) {
  return normalizeIP(req.ip || req.connection?.remoteAddress || '');
}
// ログイン失敗ロックの鍵に使う IP（getClientIP と同じ値。未取得なら null）。
function getLockIP(req) {
  return getClientIP(req) || null;
}

// 自分のIPを確認するためのデバッグエンドポイント。
// 認証不要だった頃は AUTO_LOGIN_IPS / AUTO_LOGIN_EMAIL 等の内部設定を未認証で返していたため、
// 最高管理者（admin かつ SUPER_ADMIN_EMAILS）以外は 404 扱いに変更。
app.get('/auth/debug-ip', async (req, res) => {
  if (!req.isAuthenticated?.() || !isSuperAdminUser(req.user)) {
    return res.status(404).json({ error: 'Not Found' });
  }
  const ip = getClientIP(req);
  const cookieOff = !!(req.headers.cookie && /(?:^|;\s*)auto_login_off=1/.test(req.headers.cookie));
  let user_lookup = null;
  if (AUTO_LOGIN_EMAIL) {
    try {
      const { data: u, error } = await supabase
        .from('users').select('id, email, role, is_active').eq('email', AUTO_LOGIN_EMAIL).maybeSingle();
      user_lookup = error ? { error: error.message } : (u ? { found: true, id: u.id, email: u.email, role: u.role, is_active: u.is_active } : { found: false, searched_email: AUTO_LOGIN_EMAIL });
    } catch(e) { user_lookup = { error: e.message }; }
  }
  res.json({
    your_ip:        ip,
    raw_x_fwd_for:  req.headers['x-forwarded-for'] || null,
    raw_req_ip:     req.ip,
    raw_remote:     req.connection?.remoteAddress || null,
    auto_login_configured: AUTO_LOGIN_IPS.length > 0 && !!AUTO_LOGIN_EMAIL,
    auto_login_email_env:  AUTO_LOGIN_EMAIL,
    auto_login_ips_env:    AUTO_LOGIN_IPS,
    your_ip_in_allowlist:  AUTO_LOGIN_IPS.includes(ip),
    auto_login_off_cookie: cookieOff,
    is_authenticated:      req.isAuthenticated?.() || false,
    session_user_id:       req.user?.id || null,
    user_lookup,
  });
});

app.use(async (req, res, next) => {
  if (!AUTO_LOGIN_IPS.length || !AUTO_LOGIN_EMAIL) return next();
  if (req.isAuthenticated?.()) return next();
  if (req.headers.cookie && /(?:^|;\s*)auto_login_off=1/.test(req.headers.cookie)) return next();
  if (req.path.startsWith('/auth/') || req.path.startsWith('/api/')) return next();
  const ip = getClientIP(req);
  if (!AUTO_LOGIN_IPS.includes(ip)) {
    if (req.path === '/' || req.path === '/login.html' || req.path === '/haruka.html') {
      console.log(`[AUTO-LOGIN] skip: IP=${ip} not in allowlist=${AUTO_LOGIN_IPS.join(',')}`);
    }
    return next();
  }
  try {
    const { data: user } = await supabase.from('users').select('*').eq('email', AUTO_LOGIN_EMAIL).maybeSingle();
    if (!user) { console.log(`[AUTO-LOGIN] skip: user not found for email=${AUTO_LOGIN_EMAIL}`); return next(); }
    if (!user.is_active) { console.log(`[AUTO-LOGIN] skip: user is_active=false`); return next(); }
    req.login(user, async (err) => {
      if (err) { console.log(`[AUTO-LOGIN] login error:`, err.message); return next(); }
      await applySessionLifetime(req, user); // admin なら 24 時間（/auth/login と同じ）
      console.log(`[AUTO-LOGIN] success: ${user.email} from IP ${ip}`);
      // ログイン直後はログイン画面に来た場合 haruka.html へリダイレクト
      // ?next=/haruka.html?creative=xxx 形式で指定があれば、許可済みパターンに限り尊重する
      if (req.path === '/login.html' || req.path === '/') {
        const nextParam = String(req.query?.next || '');
        const safeNext = googleLogin.safeNext(nextParam);
        return res.redirect(safeNext);
      }
      next();
    });
  } catch(e) {
    console.log(`[AUTO-LOGIN] exception:`, e.message);
    next();
  }
});

// limit を上げる: バグ報告のスクリーンショット (data URL) が 1〜数 MB になるため。
// デフォルト 100kb だと bug_reports POST が 413 (request entity too large) で失敗する。
app.use(express.json({ limit: '15mb' }));

// last_seen_at 更新ミドルウェア（認証済みAPIリクエストのみ、5分ごと）
const _lastSeenCache = new Map();
app.use('/api/', (req, res, next) => {
  if (!req.isAuthenticated?.() || !req.user?.id) return next();
  const uid = req.user.id;
  const now = Date.now();
  if (!_lastSeenCache.has(uid) || now - _lastSeenCache.get(uid) > 5 * 60 * 1000) {
    _lastSeenCache.set(uid, now);
    supabase.from('users').update({ last_seen_at: new Date().toISOString() }).eq('id', uid).then(() => {});
  }
  next();
});

// 契約管理 API（ADR 035）。/api/haruka の汎用ルートより前に mount する
app.use('/api/haruka/contracts', require('./routes/contracts'));
// 🧾 源泉徴収台帳（ADR 054 §5 Stage D）: payout.page ＋ 最高管理者のみ
app.use('/api/haruka/admin/withholding', require('./routes/withholding'));
// 🏦 月末の支払い準備（ADR 060）: 未払い一覧・GMOあおぞら一括振込 CSV・支払い記録の一括付与。payout.page ＋ 最高管理者のみ
app.use('/api/haruka/admin/payout-prep', require('./routes/payout-prep'));
// 🎞 思い出アルバム API（ADR 052）。保存先は Drive のみ・DB テーブルなし
app.use('/api/haruka/memories', require('./routes/memories'));
// 🤝 営業・名刺管理 API（ADR 056）。メール送信は本人か代理のみ・AI は ENABLE_SALES_AI=true のときだけ
app.use('/api/haruka/sales', require('./routes/sales'));
// 🧾 クライアントへの請求書 API（ADR 068）。だれにも自動では送らない
app.use('/api/haruka/client-documents', require('./routes/client-documents'));
// 🏦 あおぞら銀行 API 総合振込（ADR 054）。/admin/bank/* と /admin/payouts/transfer/* だけを受け、
// それ以外の /api/haruka/admin/* は next() で harukaRouter へ流れる。ENABLE_AOZORA_TRANSFER=true でなければ 404
app.use('/api/haruka/admin', require('./routes/bank-transfer'));

// 🔐 パスキーの登録・一覧・削除（ADR 062）。本人のパスキーだけ。ログインは /auth/passkey/login/*
app.use('/api/haruka/passkeys', require('./routes/passkeys'));
// 💬 チェック依頼などを本人の名前で Chatwork へ送る設定（ADR 087）。本人の分だけ
app.use('/api/haruka/chatwork-name', require('./routes/chatwork-name'));
// 🚁 ドローン二等 学科トレーニングの人ごとの学習記録（ADR 061）。本人の記録だけを読み書き
app.use('/api/haruka/drone-gakka', require('./routes/drone-gakka'));
// 🏢 バーチャルオフィスの在室・チャット・お知らせ（ADR 065）。個別チャットは当人どうしだけ
app.use('/api/haruka/office', require('./routes/office'));
// 🧠 マインドマップ（ADR 070）。本人だけ。公開したものだけ、ほかの人が見る・写すことができる
app.use('/api/haruka/mindmaps', require('./routes/mindmap'));
// 声とAIを動かす本人のMacが、鍵で使う入口（ハルカトークの「マップ」もここを通る）
app.use('/api/mindmap-mac', require('./routes/mindmap').mac);
// 🚁 飛行日誌・飛行申請（ADR 076）。機体の持ち主だけ。共有した機体だけ、ほかの人が見る・記録を足すことができる
app.use('/api/haruka/drone-log', require('./routes/drone-log'));

// HARUKA FILM SYSTEM API
app.use('/api/haruka', harukaRouter);

// 通知API（Phase 1 段階1）
// /api/notifications 配下: 一覧 / 未読件数 / 既読化 / 全体通知発火
app.use('/api/notifications', require('./routes/notifications'));

// ADR 017 Phase 0: Google Calendar 連携基盤
//   /api/auth/google-calendar/start | /callback | /disconnect | /connection-status
//   /api/auth/google-calendar/preview-events （動作確認用）
// Phase 1: グリッド・同期 API は /api/availability/* 配下にエイリアス公開（同じ router を再 mount）。
//   /api/availability/sync-self | /grid | /daily | /preview-events | /connection-status
app.use('/api/auth/google-calendar', require('./routes/google-calendar'));
app.use('/api/availability',         require('./routes/google-calendar'));

// クライアント設定 API（Phase 1 段階2）
// Supabase Realtime 接続用に anon key（公開可能な公開鍵）と URL をフロントへ渡す。
// service_role キーは絶対に渡さない。anon キーは Supabase の RLS（行レベルセキュリティ）で
// 守られる前提のフロント公開鍵で、ブラウザに置いて問題ないキー。
app.get('/api/config', requireAuth, (req, res) => {
  res.json({
    supabase_url: process.env.SUPABASE_URL || '',
    supabase_anon_key: process.env.SUPABASE_ANON_KEY || '',
  });
});

// 案件収支 API（feature flag が有効な時のみマウント。flag OFF 時はそもそもエンドポイントが存在しない）
if (accountingRouter) {
  app.use('/api/accounting', accountingRouter);
  console.log('[accounting] feature flag ENABLED — /api/accounting/* available');
} else {
  console.log('[accounting] feature flag DISABLED — set ENABLE_PROJECT_ACCOUNTING=true to enable');
}

// Google OAuth（ユーザー本人のDrive直送アップロード用）。常時マウント。
// 実際の連携可否は GOOGLE_OAUTH_CLIENT_ID 等の env 設定有無で判定される。
app.use('/oauth', require('./routes/oauth'));

// 素材広場 / 動画整理ツール API（feature flag: ENABLE_VIDEO_ORGANIZATION_TEST）
// test / experimental。flag OFF 時はマウント自体しない（事故防止のため）。
const videoOrgEnabled = ['true', '1', 'on', 'yes'].includes(String(process.env.ENABLE_VIDEO_ORGANIZATION_TEST || '').toLowerCase());
if (videoOrgEnabled) {
  app.use('/api/admin/video-organization-test', require('./routes/video-organization-test'));
  console.log('[video-org] feature flag ENABLED — /api/admin/video-organization-test/* available (all logged-in users)');
} else {
  console.log('[video-org] feature flag DISABLED — set ENABLE_VIDEO_ORGANIZATION_TEST=true to enable');
}

// login.html: 認証済みユーザーは haruka.html へリダイレクト
// （?next=/haruka.html?creative=xxx で来た場合はディープリンク先へ）
app.get('/login.html', (req, res) => {
  if (req.isAuthenticated?.()) {
    const nextParam = String(req.query?.next || '');
    const safeNext = googleLogin.safeNext(nextParam);
    return res.redirect(safeNext);
  }
  res.sendFile(path.join(__dirname, 'public', 'login.html'));
});
// ルート: 認証済みなら haruka.html、未認証なら login.html
app.get('/', (req, res) => {
  if (req.isAuthenticated?.()) return res.redirect('/haruka.html');
  res.redirect('/login.html');
});
// invite.html は認証不要
app.use('/invite.html', express.static(path.join(__dirname, 'public/invite.html')));
// PWA: manifest・service-workerは認証不要
app.use('/manifest.json',     express.static(path.join(__dirname, 'public/manifest.json')));
app.use('/service-worker.js', express.static(path.join(__dirname, 'public/service-worker.js')));
app.use('/icon-192.png',      express.static(path.join(__dirname, 'public/icon-192.png')));
app.use('/icon-512.png',      express.static(path.join(__dirname, 'public/icon-512.png')));
app.use('/icon-180.png',      express.static(path.join(__dirname, 'public/icon-180.png')));
// 🎯 マイゴール: 進捗・ストリーク計算の純関数（utils/personal-goals.js・UMD形式）を
// フロントにも同一実装で配信する（jest テスト済みロジックの二重実装を避けるため）
app.use('/js/personal-goals.js', express.static(path.join(__dirname, 'utils/personal-goals.js')));
// 🧾 請求書エディタ（ADR 046）: 計算（消費税・源泉・差引）と行の判定（utils/invoice-editor.js・UMD形式）を
//   画面にも同一実装で配信する（提出時のサーバー再計算と 1 円もずれないように）
app.use('/js/invoice-editor-calc.js', express.static(path.join(__dirname, 'utils/invoice-editor.js')));
// 💭 つぶやきの「@メンション」解決（utils/mention-resolve.js・UMD形式）を
//   フロントの「@」補完・本文ハイライトと共有する（サーバーの通知先解決と同じロジック）
app.use('/js/mention-resolve.js', express.static(path.join(__dirname, 'utils/mention-resolve.js')));
// #️⃣ つぶやきの「#ハッシュタグ」切り出し（utils/hashtags.js・UMD形式）を
//   フロントの本文タグリンク化・タグ検索と共有する（サーバーの ?tag= 絞り込みと同じ切り出し）
app.use('/js/hashtags.js', express.static(path.join(__dirname, 'utils/hashtags.js')));
// 📡 通知 Realtime 用 supabase-js（ブラウザ UMD ビルド）を自オリジンから配信する。
// 以前は notification-realtime.js が https://esm.sh/@supabase/supabase-js@2 を動的 import していたが、
//   ・iPhone Safari で別オリジン script 内の例外が「Script error.」に伏せられ原因を追えない（#haruka-error-report 4件）
//   ・@2 がバージョン固定なしで、esm.sh 側の更新で挙動が勝手に変わる
// の2点を解消するため、package.json で固定された node_modules のビルドをそのまま出す。
// サーバー側 SDK と同一バージョンになるので、依存更新時にフロントだけ取り残されることもない。
app.use('/js/vendor/supabase-js.umd.js', express.static(
  path.join(__dirname, 'node_modules/@supabase/supabase-js/dist/umd/supabase.js'),
  { maxAge: '1h' }
));
// 📊 ダッシュボードのグラフ用 chart.js（UMD ビルド）も同じ方式で自オリジンから配信する。
// 以前は haruka.html が https://cdn.jsdelivr.net/npm/chart.js@4.4.0/... を <script> で読んでいたが、
// 広告ブロック／プライベート DNS 等で CDN ホストだけ遮断される端末があり（Android Chrome・#haruka-error-report
// 2026-09-15 同一端末 2 件の resource.error）、その端末ではグラフが一切描けなかった。
// バージョンは package.json の "chart.js"（exact 固定）で管理する。public/service-worker.js の CACHE_NAME も参照。
app.use('/js/vendor/chart.umd.js', express.static(
  path.join(__dirname, 'node_modules/chart.js/dist/chart.umd.js'),
  { maxAge: '1h' }
));
// リアクションの定義（基本 5 種 👍 ❤️ 👏 😊 😳 ＋ つぶやき用の拡張パレット。utils/reactions.js・UMD形式）。
// つぶやきと作品ギャラリーのフロント・サーバーで同じ定義を使う（二重定義しない）
app.use('/js/reactions.js', express.static(path.join(__dirname, 'utils/reactions.js')));
// メンバーのポートフォリオ URL の解析・表示（utils/member-portfolio-urls.js・UMD形式）。
// メンバー編集モーダルの入力解析とサーバーの保存時検証で同じロジックを使う
app.use('/js/member-portfolio-urls.js', express.static(path.join(__dirname, 'utils/member-portfolio-urls.js')));
// クリエイティブの素材フォルダURL（Google ドライブのみ）の検証・安全なリンク化（utils/drive-folder-url.js・UMD形式）。
// 入力欄の事前チェック・詳細モーダルのリンク表示とサーバーの保存時検証で同じロジックを使う
app.use('/js/drive-folder-url.js', express.static(path.join(__dirname, 'utils/drive-folder-url.js')));
// 🧾 請求書の「提出後に直すためのロック解除」（utils/invoice-unlock.js・UMD形式・ADR 046 追補 2026-11-22）。
// ロック解除／差し戻しの見分け（rejection_reason の先頭の固定文言）と理由の検証を画面とサーバーで共有する
app.use('/js/invoice-unlock.js', express.static(path.join(__dirname, 'utils/invoice-unlock.js')));
// 📨 アップロードに続けてチェック依頼まで送る: 出してよい場面の判定と文面の下書き（utils/upload-submit.js・UMD形式）。
// 画面（public/js/cd-auto-submit.js）と jest で同じロジックを使う
app.use('/js/upload-submit.js', express.static(path.join(__dirname, 'utils/upload-submit.js')));
// 🧾 クライアントへの請求の計算・検査（ADR 068・UMD形式）。画面とサーバーで同じものを使う
app.use('/js/client-documents-calc.js', express.static(path.join(__dirname, 'utils/client-documents.js')));
app.use('/js/client-document-stats.js', express.static(path.join(__dirname, 'utils/client-document-stats.js')));
// haruka.html は認証後のみ配信（ミニファイ + 事前圧縮 + ETag/304 の最適化配信）
app.get('/haruka.html', requireAuth, (req, res) => {
  harukaHtmlDelivery.serve(req, res);
});
// ドローン二等 学科トレーニング（ドローン部の学習アプリ・1ページ＋data.json）。
// 講習動画（YouTube 限定公開）へのリンクを含むので、public/ には置かず、ログインした人だけに配信する。
// 中身は別リポジトリ drone-gakka-app で組み立てて private/drone-gakka/ に置く（README 参照）。
// 末尾の / が無い入口だけ / 付きへ（Express は /drone-gakka/ もこのルートに当てるので、そのときは素通し）
app.get('/drone-gakka', (req, res, next) => (req.originalUrl.split('?')[0] === '/drone-gakka' ? res.redirect('/drone-gakka/') : next()));
// 問題データは動画の ID（限定公開・DB にだけある）を足して配る（routes/drone-gakka.js。ADR 061）
app.get('/drone-gakka/data.json', requireAuth, require('./routes/drone-gakka').serveData);
app.use('/drone-gakka', requireAuth, express.static(path.join(__dirname, 'private/drone-gakka'), {
  setHeaders: (res) => { res.setHeader('Cache-Control', 'no-cache'); },
}));
// バーチャルオフィス（3D・メンバーのキャラ選択）。ログインした人だけに配信し、名前とニックネームは画面が /auth/me から読む。
// 中身は別フォルダ haruka-virtual-office で組み立てて private/office/ に置く（README 参照）。
app.get('/office', (req, res, next) => (req.originalUrl.split('?')[0] === '/office' ? res.redirect('/office/') : next()));
app.use('/office', requireAuth, express.static(path.join(__dirname, 'private/office'), {
  setHeaders: (res) => { res.setHeader('Cache-Control', 'no-cache'); },
}));
// 🧠 マインドマップ（ADR 070）。ログインした人だけに配信する別ページ。木の計算はサーバーと同じ utils/mindmap.js を使う
app.get('/mindmap', (req, res, next) => (req.originalUrl.split('?')[0] === '/mindmap' ? res.redirect('/mindmap/' + req.originalUrl.slice('/mindmap'.length)) : next()));
app.get('/mindmap/core.js', requireAuth, (req, res) => { res.setHeader('Cache-Control', 'no-cache'); res.sendFile(path.join(__dirname, 'utils/mindmap.js')); });
app.use('/mindmap', requireAuth, express.static(path.join(__dirname, 'private/mindmap'), {
  setHeaders: (res) => { res.setHeader('Cache-Control', 'no-cache'); },
}));
// 🚁 飛行日誌・飛行申請（ADR 076）。ログインした人だけに配信する別ページ。検査と計算はサーバーと同じ utils/drone-log.js を使う
app.get('/drone-log', (req, res, next) => (req.originalUrl.split('?')[0] === '/drone-log' ? res.redirect('/drone-log/' + req.originalUrl.slice('/drone-log'.length)) : next()));
app.get('/drone-log/core.js', requireAuth, (req, res) => { res.setHeader('Cache-Control', 'no-cache'); res.sendFile(path.join(__dirname, 'utils/drone-log.js')); });
app.use('/drone-log', requireAuth, express.static(path.join(__dirname, 'private/drone-log'), {
  setHeaders: (res) => { res.setHeader('Cache-Control', 'no-cache'); },
}));
// その他の静的ファイル（ロゴ・/js・/css 等）
// 静的アセットは 1時間キャッシュさせて再訪時の読み込みを高速化する。
// ただし HTML（login.html / guide.html 等）と service-worker.js は
// デプロイ後すぐ最新を取らせたいので no-cache（毎回再検証）を維持する。
// ※ haruka.html 本体は上の requireAuth 付き sendFile ルートが先に処理するため
//   ここには到達しない（Cache-Control 未付与＝キャッシュされない）。/api も対象外。
app.use(express.static(path.join(__dirname, 'public'), {
  maxAge: '1h',
  setHeaders: (res, filePath) => {
    if (filePath.endsWith('.html') || filePath.endsWith('service-worker.js')) {
      res.setHeader('Cache-Control', 'no-cache');
    }
  },
}));


// ==================== 認証ルート ====================

// ---- ログイン強化（ADR 054 §1 末尾 / Stage E）----
// 1) 失敗ロック（utils/login-guard.js・メモリ保持）:
//      メール×IP で 5 回失敗 → 15 分ロック／メール単独は 5 回で 2 秒の減速のみ（本人を締め出さない）／
//      IP 単独は 20 回で 15 分ロック（NAT の巻き込み対策で緩め）。同時照合はメール 2 件・IP 10 件まで
// 2) 管理者セッション: admin ロール保有者（または最高管理者）は 24 時間、他は従来の 7 日。
//    ログインからの絶対時間で切る（session.login_at。上の共通ミドルウェア参照）
const loginGuardUtil = require('./utils/login-guard');
const rolesUtil = require('./utils/roles');
const loginGuard = loginGuardUtil.createLoginGuard();
// 3) アクセス回数制限（utils/rate-limit.js・メモリ保持）: ログイン系だけに掛ける。上限と根拠は同ファイル先頭。
//    失敗ロックとは別枠で、普通の使い方（現場 Wi-Fi から大勢が一斉ログイン等）では届かない緩さにしてある
const rateLimitUtil = require('./utils/rate-limit');
const loginRateLimit = rateLimitUtil.createLoginRateLimit();
const registerRateLimit = rateLimitUtil.createRegisterRateLimit();
const reauthPwRateLimit = rateLimitUtil.createReauthPasswordRateLimit();
// Google は開始（/auth/google・IP ごと）と再認証（/auth/google/reauth・ユーザーごと）だけ数え、戻り（callback）には掛けない。
// 超過時は既存の検証済み経路（googleLoginFail / reauthRedirect）で戻す。
// これらはこの下で定義されるので、リクエスト時に参照する（ここで直接渡すと TDZ になる）
const googleLimitOnLimit = rateLimitUtil.buildGoogleLoginOnLimit({
  loginFail: (res, code, next) => googleLoginFail(res, code, next),
  reauthRedirect: (res, next, params) => reauthRedirect(res, next, params),
});
const googleLoginRateLimit = rateLimitUtil.createGoogleLoginRateLimit({ onLimit: googleLimitOnLimit });
const googleReauthRateLimit = rateLimitUtil.createGoogleReauthRateLimit({ onLimit: googleLimitOnLimit });

// reason: 'locked'（失敗が続いて 15 分）/ 'busy'（同一メール・IP の照合が同時に重なりすぎ）
function loginLockResponse(res, { reason, retryAfterSec }) {
  res.setHeader('Retry-After', String(retryAfterSec));
  const error = reason === 'busy' ? loginGuardUtil.BUSY_MESSAGE : loginGuardUtil.LOCK_MESSAGE;
  return res.status(429).json({ error, retry_after_sec: retryAfterSec });
}

// user_activity_logs に失敗・ロックを記録する（パスワードや入力メールは書かない）。
// 既存の login 記録と同じ列だけ使う。未登録メールのときは user_id が無いので null。
// 本番の列制約で失敗しても認証処理は止めない（warn のみ）。
async function logLoginEvent(req, action, userId) {
  try {
    const ip = getClientIP(req) || null;
    const ua = req.headers['user-agent'] || '';
    const { error } = await supabase.from('user_activity_logs')
      .insert({ user_id: userId || null, action, ip_address: ip, user_agent: ua });
    if (error) console.warn(`[auth] ${action} log failed:`, error.message);
  } catch (e) {
    console.warn(`[auth] ${action} log failed:`, e?.message);
  }
}

// ログイン成功直後に、そのユーザーのセッション寿命を決める。
// ここは VIEW AS（X-View-As）とは無関係に「実アカウントが admin か」で決めるべき箇所なので、
// getEffectiveRoleCodes ではなく getUserRoleCodes（user_roles が空なら users.role に dual-read）を使う（ADR 015 の例外: 実ユーザー判定）。
// cookie.maxAge と、絶対期限判定用の session.login_at / login_max_age_ms の両方を設定する。
// req.login / req.logIn を使う全経路（/auth/login・/auth/google/callback・IP 自動ログイン・招待登録）から呼ぶこと。
async function applySessionLifetime(req, user) {
  if (!req.session) return;
  let isAdmin = isSuperAdminUser(user);
  if (!isAdmin) {
    try {
      const codes = await rolesUtil.getUserRoleCodes(user.id);
      const effective = codes.length ? codes : [user.role].filter(Boolean);
      isAdmin = effective.includes('admin');
    } catch (e) {
      console.warn('[auth] role lookup for session lifetime failed:', e?.message);
      isAdmin = user.role === 'admin';
    }
  }
  const maxAge = isAdmin ? ADMIN_SESSION_MAX_AGE_MS : DEFAULT_SESSION_MAX_AGE_MS;
  if (req.session.cookie) req.session.cookie.maxAge = maxAge;
  req.session.login_at = Date.now();
  req.session.login_max_age_ms = maxAge;
}

// メール＋パスワード ログイン
app.post('/auth/login', loginRateLimit, (req, res, next) => {
  // 認証（passport-local は body → query の順で拾う）とロック判定が同じ入力を見るよう、ここで body に 1 本化し query 側は消す
  const input = loginGuardUtil.resolveLoginInput(req);
  if (!input.ok) return res.status(400).json({ error: 'メールアドレスとパスワードを入力してください' });
  const guardIdent = { email: input.guardEmail, ip: getLockIP(req) };

  // ロック中・同時照合が多すぎるときはパスワード照合に進まない
  // （存在しないメールでも同じ 429 を返す＝登録有無を漏らさない）。
  // allowed のときは鍵ごとに「照合中」を予約するので、照合が終わったら必ず endAttempt する
  const attempt = loginGuard.beginAttempt(guardIdent);
  if (!attempt.allowed) return loginLockResponse(res, attempt);
  let attemptEnded = false;
  const endAttempt = () => { if (!attemptEnded) { attemptEnded = true; loginGuard.endAttempt(attempt.token); } };
  res.once('close', endAttempt); // 照合中に切断されても予約を返す

  const authenticate = () => passportInstance.authenticate('local', (err, user, info) => {
    endAttempt();
    if (err)    return next(err);
    if (!user) {
      // DB 接続障害など本人の入力ミスでない失敗（info.transient）は回数に数えない
      if (info?.transient) return res.status(401).json({ error: info?.message || 'ログインに失敗しました' });
      const r = loginGuard.recordFailure(guardIdent);
      logLoginEvent(req, 'login_failed', info?.user_id);
      if (r.lockedNow) {
        console.warn(`[auth] login locked: ${r.lockedKeys.join(',')} (${r.failures} failures)`);
        logLoginEvent(req, 'login_locked', info?.user_id);
      }
      if (r.locked) return loginLockResponse(res, { reason: 'locked', retryAfterSec: r.retryAfterSec });
      return res.status(401).json({ error: info?.message || 'ログインに失敗しました' });
    }
    req.logIn(user, async err => {
      if (err) return next(err);
      loginGuard.recordSuccess(guardIdent);
      await applySessionLifetime(req, user);
      // 手動ログインしたので自動ログイン抑止クッキーをクリア
      res.setHeader('Set-Cookie', `auto_login_off=; Max-Age=0; Path=/`);
      // ログイン記録
      const ip = getClientIP(req);
      const ua = req.headers['user-agent'] || '';
      await supabase.from('user_activity_logs').insert({ user_id: user.id, action: 'login', ip_address: ip, user_agent: ua });
      await supabase.from('users').update({ login_count: (user.login_count || 0) + 1, last_seen_at: new Date().toISOString() }).eq('id', user.id);
      res.json({ ok: true, user: safeUser(user) });
    });
  })(req, res, next);

  // メール単独で失敗が続いているときは照合の前に少し待たせる（総当たりの減速。本人は別 IP からでも入れる）
  if (attempt.delayMs > 0) {
    setTimeout(() => { if (!res.destroyed) authenticate(); }, attempt.delayMs);
  } else {
    authenticate();
  }
});

// ==================== Google でログイン（招待済みメンバーのみ） ====================
// 詳細は utils/google-login.js の先頭コメント。users.email と Google の確認済みメールが一致した
// 有効ユーザーだけをログインさせる。新規作成・ロール付与はしない（招待フローが唯一の入口）。
const googleLogin = require('./utils/google-login');
const { google } = require('googleapis');

// next は safeNext を通したものだけ付ける（既定の /haruka.html なら付けない）。login.html も ?next= を同じ規則で検証する
function googleLoginFail(res, code, next) {
  const safe = next ? googleLogin.safeNext(next) : '/haruka.html';
  const nextQs = safe !== '/haruka.html' ? `&next=${encodeURIComponent(safe)}` : '';
  return res.redirect(`/login.html?error=${encodeURIComponent(code)}${nextQs}`);
}

// ブラウザが開いているホスト（Railway は Host ヘッダをそのまま渡す）。許可リスト外は resolveCallbackUrl が弾く
function googleLoginHost(req) {
  return String(req.get('host') || '').split(',')[0].trim();
}

// ログイン画面がボタンを出すかどうか
app.get('/auth/google/status', (req, res) => {
  const enabled = googleLogin.isEnabled() && !!googleLogin.resolveCallbackUrl(googleLoginHost(req));
  res.json({ enabled });
});

app.get('/auth/google', googleLoginRateLimit, (req, res) => {
  if (!googleLogin.isEnabled()) return googleLoginFail(res, 'google_disabled');
  const callbackUrl = googleLogin.resolveCallbackUrl(googleLoginHost(req));
  if (!callbackUrl) return googleLoginFail(res, 'google_host');
  const { id, secret } = googleLogin.getClientConfig();
  const { nonce, state } = googleLogin.newState({ secret: googleLogin.getStateSecret(), next: req.query.next });
  // state をこのブラウザのセッションに結びつける（他人が用意したログインリンクを踏ませる攻撃の対策）
  req.session.googleLoginNonce = nonce;
  const client = new google.auth.OAuth2(id, secret, callbackUrl);
  const url = client.generateAuthUrl({
    scope: ['openid', 'email', 'profile'],
    prompt: 'select_account',
    state,
  });
  // セッション保存（Supabase http_sessions・ADR 040）に失敗したまま Google へ飛ばすと、戻りで必ず google_state になるのでここで止める
  req.session.save((err) => {
    if (err) { console.warn('[auth/google] session save failed:', err.message); return googleLoginFail(res, 'google_failed'); }
    res.redirect(url);
  });
});

// ==================== 再認証（ADR 054 §1-3: 総合振込の依頼直前に本人確認） ====================
// 成功すると req.session.reauth_at = Date.now() が立ち、10 分間だけ /admin/payouts/transfer/request が通る。
// Google ログインが有効なら /auth/google/reauth（ログイン中ユーザーと Google のメールが一致しないと失敗）、
// 無効ならフロントは POST /auth/reauth-password（bcrypt 照合）にフォールバックする。
// 有効期間（10 分）と判定・戻り先の組み立ては utils/bank-transfer.js と共有（routes/bank-transfer.js も同じ関数を使う）
const { reauthStatus, reauthRedirect } = require('./utils/bank-transfer');
const REAUTH_PW_MAX_FAILURES = 5;
const REAUTH_PW_LOCK_MS = 15 * 60 * 1000;
const _reauthPwFailures = new Map(); // user_id → { count, lockedUntil }

// 再認証の状態（フロントが「再認証が必要か」を判断する用）
app.get('/auth/reauth/status', requireAuth, (req, res) => {
  res.json({ ...reauthStatus(req), google_reauth_available: googleLogin.isEnabled() && !!googleLogin.resolveCallbackUrl(googleLoginHost(req)) });
});

// Google で再認証: 成功時は next（/haruka.html 始まりのみ）へ ?reauth=ok、失敗時は ?reauth_error=<code> を付けて戻す
app.get('/auth/google/reauth', requireAuth, googleReauthRateLimit, (req, res) => {
  if (!googleLogin.isEnabled()) return reauthRedirect(res, req.query.next, { reauth_error: 'google_disabled' });
  const callbackUrl = googleLogin.resolveCallbackUrl(googleLoginHost(req));
  if (!callbackUrl) return reauthRedirect(res, req.query.next, { reauth_error: 'google_host' });
  const { id, secret } = googleLogin.getClientConfig();
  const { nonce, state } = googleLogin.newState({ secret: googleLogin.getStateSecret(), next: req.query.next });
  req.session.googleLoginNonce = nonce;
  req.session.googleReauthUserId = req.user.id; // callback で「再認証モード」と分かるように
  const client = new google.auth.OAuth2(id, secret, callbackUrl);
  const url = client.generateAuthUrl({
    scope: ['openid', 'email', 'profile'],
    prompt: 'select_account',
    login_hint: req.user.email || undefined,
    state,
  });
  req.session.save((err) => {
    if (err) { console.warn('[auth/google/reauth] session save failed:', err.message); return reauthRedirect(res, req.query.next, { reauth_error: 'google_failed' }); }
    res.redirect(url);
  });
});

// パスワードで再認証（Google ログイン無効時のフォールバック）。5 回失敗で 15 分ロック
app.post('/auth/reauth-password', requireAuth, reauthPwRateLimit, async (req, res) => {
  const uid = req.user.id;
  const now = Date.now();
  const st = _reauthPwFailures.get(uid) || { count: 0, lockedUntil: 0 };
  if (st.lockedUntil > now) {
    return res.status(429).json({ error: 'パスワードの再入力に失敗が続いたため、しばらく待ってからやり直してください', code: 'reauth_locked', retry_after_sec: Math.ceil((st.lockedUntil - now) / 1000) });
  }
  try {
    const { data: u } = await supabase.from('users').select('password_hash').eq('id', uid).maybeSingle();
    if (!u?.password_hash) return res.status(400).json({ error: 'パスワードが設定されていないため、Google で再認証してください', code: 'no_password' });
    const ok = await bcrypt.compare(String(req.body?.password ?? ''), u.password_hash);
    if (!ok) {
      st.count += 1;
      if (st.count >= REAUTH_PW_MAX_FAILURES) { st.count = 0; st.lockedUntil = now + REAUTH_PW_LOCK_MS; }
      _reauthPwFailures.set(uid, st);
      try { await supabase.from('user_activity_logs').insert({ user_id: uid, action: 'reauth_failed', ip_address: getClientIP(req), user_agent: req.headers['user-agent'] || '' }); } catch (_) { /* noop */ }
      return res.status(401).json({ error: 'パスワードが正しくありません', code: 'reauth_failed', remaining_attempts: st.lockedUntil > now ? 0 : REAUTH_PW_MAX_FAILURES - st.count });
    }
    _reauthPwFailures.delete(uid);
    req.session.reauth_at = Date.now();
    req.session.save((err) => {
      // reauth_at が保存できていないのに ok を返すと、直後の振込依頼が reauth_required で弾かれる
      if (err) { console.warn('[auth/reauth-password] session save failed:', err.message); return res.status(500).json({ error: '再認証に失敗しました。もう一度お試しください' }); }
      res.json({ ok: true, method: 'password', ...reauthStatus(req) });
    });
  } catch (e) {
    console.warn('[auth/reauth-password] 失敗:', e?.message);
    res.status(500).json({ error: '再認証に失敗しました' });
  }
});

app.get('/auth/google/callback', async (req, res) => {
  // 再認証モード（/auth/google/reauth から来た）: ログイン中ユーザーと Google のメールが一致したら reauth_at を立てて戻す
  const reauthUserId = req.session?.googleReauthUserId || null;
  if (req.session) delete req.session.googleReauthUserId;
  // state を先に検証して next を取り出す（Google 側でキャンセルされても元の画面へ戻せるように。レビュー #9）
  const payload = googleLogin.verifyState(String(req.query.state || ''), googleLogin.getStateSecret());
  const fail = (code) => (reauthUserId ? reauthRedirect(res, payload?.next, { reauth_error: code }) : googleLoginFail(res, code, payload?.next));

  if (!googleLogin.isEnabled()) return fail('google_disabled');
  if (req.query.error) return fail(req.query.error === 'access_denied' ? 'google_cancel' : 'google_failed');
  const callbackUrl = googleLogin.resolveCallbackUrl(googleLoginHost(req));
  if (!callbackUrl) return fail('google_host');
  const expectedNonce = req.session?.googleLoginNonce;
  if (req.session) delete req.session.googleLoginNonce;
  if (!payload || !expectedNonce || payload.nonce !== expectedNonce) return fail('google_state');
  if (!req.query.code) return fail('google_failed');

  try {
    const { id, secret } = googleLogin.getClientConfig();
    const client = new google.auth.OAuth2(id, secret, callbackUrl);
    const { tokens } = await client.getToken(String(req.query.code));
    if (!tokens?.id_token) return fail('google_failed');
    // 署名・発行者・宛先（自分のクライアントID）・期限を Google の公開鍵で検証
    const ticket = await client.verifyIdToken({ idToken: tokens.id_token, audience: id });
    const em = googleLogin.extractVerifiedEmail(ticket.getPayload());
    if (em.error) return fail(em.error);

    if (reauthUserId) {
      if (!req.isAuthenticated?.() || String(req.user?.id) !== String(reauthUserId)) return reauthRedirect(res, payload.next, { reauth_error: 'session' });
      if (String(req.user.email || '').trim().toLowerCase() !== em.email) {
        console.log('[auth/google/reauth] rejected: email mismatch');
        return reauthRedirect(res, payload.next, { reauth_error: 'email_mismatch' });
      }
      req.session.reauth_at = Date.now();
      try {
        const ip = getClientIP(req);
        await supabase.from('user_activity_logs').insert({ user_id: req.user.id, action: 'reauth', ip_address: ip, user_agent: req.headers['user-agent'] || '' });
      } catch (e) { console.warn('[auth/google/reauth] log failed:', e?.message); }
      return req.session.save((err) => {
        if (err) { console.warn('[auth/google/reauth] session save failed:', err.message); return reauthRedirect(res, payload.next, { reauth_error: 'google_failed' }); }
        reauthRedirect(res, payload.next, { reauth: 'ok' });
      });
    }

    const { data: rows, error } = await supabase
      .from('users').select('*').ilike('email', googleLogin.escapeLike(em.email)).limit(5);
    if (error) {
      console.warn('[auth/google] supabase error:', error.message);
      return googleLoginFail(res, 'google_failed');
    }
    const picked = googleLogin.pickLoginUser(rows, em.email);
    if (picked.error) {
      console.log(`[auth/google] rejected: ${picked.error}`);
      return googleLoginFail(res, picked.error);
    }
    const user = picked.user;
    req.logIn(user, async err => {
      if (err) { console.warn('[auth/google] login error:', err.message); return googleLoginFail(res, 'google_failed'); }
      // 管理者は 24 時間セッション（/auth/login と同じ）。失敗ロックは Google ログインには掛けない
      await applySessionLifetime(req, user);
      // 手動ログインしたので自動ログイン抑止クッキーをクリア（/auth/login と同じ）
      res.setHeader('Set-Cookie', `auto_login_off=; Max-Age=0; Path=/`);
      const ip = getClientIP(req);
      const ua = req.headers['user-agent'] || '';
      try {
        await supabase.from('user_activity_logs').insert({ user_id: user.id, action: 'login', ip_address: ip, user_agent: ua });
        await supabase.from('users').update({ login_count: (user.login_count || 0) + 1, last_seen_at: new Date().toISOString() }).eq('id', user.id);
      } catch (e) { console.warn('[auth/google] login log failed:', e?.message); }
      res.redirect(googleLogin.safeNext(payload.next));
    });
  } catch (e) {
    console.warn('[auth/google] callback failed:', e?.message);
    return fail('google_failed');
  }
});

// ==================== パスキーでログイン（顔認証・指紋。ADR 062） ====================
// 登録はログイン後に本人が行う（routes/passkeys.js）。ここはログイン画面の「パスキーでログイン」用。
// 端末に保存された鍵（discoverable credential）を選んでもらうので、メールアドレスの入力は要らない。
// 本人確認（顔・指紋・端末のパスコード）を必須にし、鍵の持ち主が有効なメンバーのときだけログインさせる。
const passkeyUtil = require('./utils/passkey');
let _swa = null;
const swaLib = () => (_swa = _swa || require('@simplewebauthn/server'));

app.post('/auth/passkey/login/options', loginRateLimit, async (req, res) => {
  const rp = passkeyUtil.resolveRp(googleLoginHost(req));
  if (!rp) return res.status(400).json({ error: 'このアドレスからはパスキーでログインできません。いつもの HFS のアドレスで開き直してください' });
  try {
    const options = await swaLib().generateAuthenticationOptions({ rpID: rp.rpID, userVerification: 'required', allowCredentials: [] });
    req.session.passkey_auth = { challenge: options.challenge, at: Date.now() };
    res.json(options);
  } catch (e) {
    console.warn('[auth/passkey] options failed:', e?.message);
    res.status(500).json({ error: 'パスキーでのログインを始められませんでした' });
  }
});

app.post('/auth/passkey/login/verify', loginRateLimit, async (req, res, next) => {
  const fail = (status, error) => res.status(status).json({ error });
  const rp = passkeyUtil.resolveRp(googleLoginHost(req));
  const c = passkeyUtil.takeChallenge(req.session, 'passkey_auth');
  const response = req.body && req.body.response;
  if (!rp || !c) return fail(400, 'ログインの有効期限が切れました。もう一度「パスキーでログイン」を押してください');
  if (!response || typeof response.id !== 'string') return fail(400, 'パスキーの情報が届きませんでした');
  try {
    const { data: pk, error } = await supabase.from('user_passkeys').select('*').eq('credential_id', response.id).maybeSingle();
    if (error) { console.warn('[auth/passkey] lookup:', error.message); return fail(500, 'ログインに失敗しました'); }
    if (!pk) return fail(401, 'このパスキーは HFS に登録されていません。メールアドレスか Google でログインしてから、パスキーを登録し直してください');
    const { data: user, error: uerr } = await supabase.from('users').select('*').eq('id', pk.user_id).maybeSingle();
    if (uerr || !user) return fail(401, 'ログインに失敗しました');
    if (!user.is_active) { logLoginEvent(req, 'login_failed', user.id); return fail(401, 'このアカウントは現在使えません'); }
    let v;
    try {
      v = await swaLib().verifyAuthenticationResponse({
        response,
        expectedChallenge: c.challenge,
        expectedOrigin: rp.origin,
        expectedRPID: rp.rpID,
        credential: { id: pk.credential_id, publicKey: new Uint8Array(Buffer.from(pk.public_key, 'base64url')), counter: Number(pk.counter) || 0, transports: pk.transports || undefined },
        requireUserVerification: true,
      });
    } catch (e) {
      console.warn('[auth/passkey] verify failed:', e?.message);
      logLoginEvent(req, 'login_failed', user.id);
      return fail(401, 'パスキーを確かめられませんでした。もう一度お試しください');
    }
    if (!v.verified) { logLoginEvent(req, 'login_failed', user.id); return fail(401, 'パスキーを確かめられませんでした'); }
    await supabase.from('user_passkeys').update({ counter: v.authenticationInfo.newCounter || 0, last_used_at: new Date().toISOString() }).eq('id', pk.id);
    req.logIn(user, async (err) => {
      if (err) return next(err);
      await applySessionLifetime(req, user);
      res.setHeader('Set-Cookie', `auto_login_off=; Max-Age=0; Path=/`);
      try {
        const ip = getClientIP(req);
        const ua = req.headers['user-agent'] || '';
        await supabase.from('user_activity_logs').insert({ user_id: user.id, action: 'login', ip_address: ip, user_agent: ua });
        await supabase.from('users').update({ login_count: (user.login_count || 0) + 1, last_seen_at: new Date().toISOString() }).eq('id', user.id);
      } catch (e) { console.warn('[auth/passkey] login log failed:', e?.message); }
      res.json({ ok: true, next: googleLogin.safeNext(req.body && req.body.next) });
    });
  } catch (e) {
    console.warn('[auth/passkey] login failed:', e?.message);
    return fail(500, 'ログインに失敗しました');
  }
});

// ログアウト
app.post('/auth/logout', (req, res) => {
  // 保存先（http_sessions）で失効に失敗したら成功を返さない（画面側はログイン画面へ遷移せずエラー表示）
  req.logout((err) => {
    if (err) {
      console.error('[auth/logout] logout failed:', err.message);
      return res.status(500).json({ error: 'ログアウトに失敗しました。時間をおいてもう一度お試しください' });
    }
    // 自動ログイン抑止（1時間）。再度ログイン画面で手動ログインすると無効化される（ログアウトできたときだけ付ける）
    res.append('Set-Cookie', `auto_login_off=1; Max-Age=3600; Path=/; HttpOnly; SameSite=Lax${process.env.NODE_ENV === 'production' ? '; Secure' : ''}`);
    res.json({ ok: true });
  });
});

// 現在のログインユーザー情報（fetchからも呼ばれるのでリダイレクトせずJSON返却）
// deserializeUser (auth.js) は毎リクエストの軽量化のため列を絞っている（avatar_url 等を含まない）。
// フロントは avatar_url / creative_default_* / default_creative_tab 等の全列を currentUser として
// 参照するため、このエンドポイントだけは DB から全列を取り直して従来のレスポンス契約を維持する。
app.get('/auth/me', async (req, res) => {
  if (!req.isAuthenticated()) return res.status(401).json({ error: 'not authenticated' });
  // has_onboarding: 自分に紐付いたオンボーディングレコードの有無。
  // 権限（onboarding.page / onboarding.view）が無い本人にもナビを出すためのフラグ。
  // ユーザー取得と並列で引き、テーブル未作成などで失敗しても /auth/me 自体は落とさない。
  const onboardingPromise = supabase
    .from('onboarding_records').select('id').eq('user_id', req.user.id).limit(1)
    .then(({ data }) => Array.isArray(data) && data.length > 0, () => false);
  try {
    const [{ data: user, error }, hasOnboarding] = await Promise.all([
      supabase.from('users').select('*').eq('id', req.user.id).maybeSingle(),
      onboardingPromise,
    ]);
    if (error || !user) return res.json({ ...safeUser(req.user), has_onboarding: hasOnboarding }); // 取得失敗時は絞り済みの req.user で代替
    res.json({ ...safeUser(user), has_onboarding: hasOnboarding });
  } catch (e) {
    res.json({ ...safeUser(req.user), has_onboarding: false });
  }
});

// ==================== 招待 API ====================
// 管理者のみ招待発行可能

// ==================== 招待管理 API（Supabase永続化） ====================

app.get('/api/invitations', requireAuth, requirePermission('member.edit_password'), async (req, res) => {
  const { data } = await supabase.from('invitations')
    .select('*').order('created_at', { ascending: false });
  res.json(data || []);
});

app.post('/api/invitations', requireAuth, requirePermission('member.edit_password'), async (req, res) => {
  const { email, role } = req.body;
  if (!email) return res.status(400).json({ error: 'メールアドレスは必須です' });

  // Googleアカウント以外のメールアドレスを弾く（utils/google-email.js）。
  // 招待の時点で止めておかないと、登録完了後に請求書フォルダの Drive 共有だけが
  // silent に失敗する状態が出来上がってしまう。
  const emailCheck = await validateGoogleAccountEmail(email);
  if (!emailCheck.ok) return res.status(400).json({ error: emailCheck.error });

  const { data: existing } = await supabase.from('users').select('id').eq('email', email).maybeSingle();
  if (existing) return res.status(409).json({ error: 'このメールアドレスはすでに登録済みです' });

  const token = uuidv4();
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  const { data: inv, error } = await supabase.from('invitations').insert({
    token, email, role: role || 'editor',
    invited_by_email: req.user.email,
    expires_at: expiresAt
  }).select().single();

  if (error) return res.status(500).json({ error: error.message });
  const baseUrl = process.env.APP_URL || `${req.protocol}://${req.get('host')}`;
  const link = `${baseUrl}/invite.html?token=${token}`;
  res.json({ ...inv, inviteLink: link });
});

app.delete('/api/invitations/:id', requireAuth, requirePermission('member.delete'), async (req, res) => {
  await supabase.from('invitations').delete().eq('id', req.params.id);
  res.json({ ok: true });
});

// 招待トークン検証（招待ページで呼ぶ）
app.get('/api/invitations/verify/:token', async (req, res) => {
  const { data: inv } = await supabase.from('invitations')
    .select('*').eq('token', req.params.token).maybeSingle();
  if (!inv) return res.status(410).json({ error: '招待リンクが無効または期限切れです' });
  if (inv.used) return res.status(410).json({ error: 'この招待リンクはすでに使用されています' });
  if (new Date(inv.expires_at) < new Date()) return res.status(410).json({ error: '招待リンクの有効期限が切れています（24時間）' });
  res.json({ email: inv.email, role: inv.role });
});

// 招待経由の新規登録
app.post('/api/invitations/register', registerRateLimit, async (req, res) => {
  const { token, name, password } = req.body;
  if (!token || !name || !password) return res.status(400).json({ error: '名前・パスワード・トークンは必須です' });
  const invalidPassword = validateNewPassword(password);
  if (invalidPassword) return res.status(400).json({ error: invalidPassword });
  try {
    const { data: inv } = await supabase.from('invitations')
      .select('*').eq('token', token).maybeSingle();
    if (!inv) throw new Error('招待リンクが無効です');
    if (inv.used) throw new Error('この招待リンクはすでに使用されています');
    if (new Date(inv.expires_at) < new Date()) throw new Error('招待リンクの有効期限が切れています（24時間）');

    // Supabase に既存ユーザーがいないか確認
    const { data: existing } = await supabase.from('users').select('id').eq('email', inv.email).maybeSingle();
    if (existing) throw new Error('このメールアドレスはすでに登録済みです');

    // 二重防御: バリデーション導入前に発行済みの招待リンクが残っている場合に備え、
    // 登録実行時にも Google アカウントかどうかを確認する。
    const emailCheck = await validateGoogleAccountEmail(inv.email);
    if (!emailCheck.ok) throw new Error(emailCheck.error);

    // パスワードハッシュ化してSupabaseに登録（SQLite不要）
    const passwordHash = await bcrypt.hash(password, 12);
    const { data: newUser, error: sbErr } = await supabase.from('users').insert({
      email: inv.email, full_name: name, role: inv.role,
      is_active: true, password_hash: passwordHash
    }).select().single();
    if (sbErr) throw new Error('アカウントの作成に失敗しました: ' + sbErr.message);

    // 招待を使用済みにする
    await supabase.from('invitations').update({ used: true, used_at: new Date().toISOString() }).eq('token', token);

    // オンボーディング自動紐付け（名前一致で user_id 紐付け＋招待タスク自動チェック、
    // 一致なしなら editor/designer はレコード自動作成）。失敗しても登録は止めない。
    try {
      require('./utils/onboarding-autolink').handleNewHfsUser(newUser)
        .catch(e => console.warn('[invitations/register] onboarding-autolink 失敗:', e?.message));
    } catch (e) { console.warn('[invitations/register] onboarding-autolink 呼び出し失敗:', e?.message); }

    req.logIn(newUser, async err => {
      if (err) return res.status(500).json({ error: 'ログインに失敗しました' });
      await applySessionLifetime(req, newUser); // 招待登録直後のログインにも同じ寿命（admin なら 24 時間）
      res.json({ ok: true, user: safeUser(newUser) });
    });
  } catch(e) {
    res.status(400).json({ error: e.message });
  }
});

// ==================== ユーザー管理 API ====================
// ユーザー一覧 / 更新 / 削除は routes/haruka.js の /api/haruka/* (Supabase) に統合済み。
// ここに残るのはパスワード変更のみ（本人のみ・Supabase）。

app.post('/api/users/change-password', requireAuth, async (req, res) => {
  const { currentPassword, newPassword } = req.body;
  const invalid = validateNewPassword(newPassword);
  if (invalid) return res.status(400).json({ error: invalid });
  const { data: u } = await supabase.from('users').select('password_hash').eq('id', req.user.id).single();
  if (u?.password_hash) {
    // currentPassword 未指定（API直叩き等）でも bcrypt.compare が例外を投げないよう文字列に正規化。
    // Express 4 は async ハンドラの reject を捕捉しないため、投げるとレスポンスが返らずクライアントがハングする。
    const ok = await bcrypt.compare(String(currentPassword ?? ''), u.password_hash);
    if (!ok) return res.status(400).json({ error: '現在のパスワードが正しくありません' });
  }
  const hash = await bcrypt.hash(newPassword, 12);
  await supabase.from('users').update({ password_hash: hash }).eq('id', req.user.id);
  res.json({ ok: true });
});


// ==================== 既存APIに認証ガードを追加 ====================
// requireAuthはすでに静的ファイル配信に適用済み
// APIルートには役割に応じたガードを設定

// セーフユーザー: パスワードハッシュなど機密情報を除いたユーザーオブジェクト
function safeUser(u) {
  if (!u) return null;
  const { password_hash, google_id, ...safe } = u;
  // フロントエンドが参照する name フィールドを補完
  if (!safe.name && safe.full_name) safe.name = safe.full_name;
  // avatar_url の base64 data URL（最大300KB）は配信エンドポイント URL に置換して
  // 転送量を削減する（/auth/me はログイン毎・タブ毎に呼ばれる）。utils/avatar-ref.js 参照
  return replaceAvatarDataUrls(safe);
}

// フロントエンドのすべてのルートをindex.htmlに向ける（SPA対応）
// haruka.html 本体と同じ最適化配信（ミニファイ + 事前圧縮 + ETag/304）を通す
app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api/')) return next();
  requireAuth(req, res, () => {
    harukaHtmlDelivery.serve(req, res);
  });
});

// ==================== 自動エラー通知（サーバ側） ====================
// 1) Express error-handling middleware
//    next(err) されたエラーのうち 5xx 相当を Slack に流す。
//    既存の res.status(500).json(...) は握りつぶさない（middleware には渡らない）。
//    HTTP ループを避けるため /api/haruka/auto-error 経由ではなく直接ヘルパを呼ぶ。
// 2) process-level handlers
//    uncaughtException / unhandledRejection を Slack へ。
//    通知後もプロセスは継続（既存挙動の維持）。notify 内部は完全に try/catch されている。
const { notifyAutoError } = require('./notifications');
app.use((err, req, res, next) => {
  try {
    const status = (err && (err.status || err.statusCode)) || 500;
    if (status >= 500) {
      // 投げっぱなしで OK（fire & forget）。await しない。
      notifyAutoError({
        source: 'server',
        kind: 'express-error',
        message: err?.message || String(err),
        stack: err?.stack || null,
        url: req?.originalUrl || null,
        apiPath: req?.originalUrl || null,
        statusCode: status,
        userEmail: req?.user?.email || null,
        userAgent: req?.headers?.['user-agent'] || null,
      }).catch(() => {});
    }
  } catch (_) { /* notify 失敗で 2 重例外にしない */ }
  // レスポンス未送信ならデフォルト挙動（500）に倒す
  if (res.headersSent) return next(err);
  res.status((err && (err.status || err.statusCode)) || 500)
     .json({ error: err?.message || 'Internal Server Error' });
});

process.on('uncaughtException', (err) => {
  try { console.error('[uncaughtException]', err); } catch (_) {}
  try {
    notifyAutoError({
      source: 'server',
      kind: 'uncaughtException',
      message: err?.message || String(err),
      stack: err?.stack || null,
    }).catch(() => {});
  } catch (_) { /* 通知失敗でプロセスを巻き込まない */ }
});
process.on('unhandledRejection', (reason) => {
  try { console.error('[unhandledRejection]', reason); } catch (_) {}
  try {
    const err = reason instanceof Error ? reason : new Error(String(reason));
    notifyAutoError({
      source: 'server',
      kind: 'unhandledRejection',
      message: err.message,
      stack: err.stack || null,
    }).catch(() => {});
  } catch (_) { /* 通知失敗でプロセスを巻き込まない */ }
});
// ==================== 初期管理者作成 ====================
async function seedAdminIfNeeded() {
  try {
    const adminEmail = process.env.ADMIN_EMAIL;
    const adminPassword = process.env.ADMIN_PASSWORD;
    console.log(`[SEED] ADMIN_EMAIL=${adminEmail || '未設定'} ADMIN_PASSWORD=${adminPassword ? '設定済み' : '未設定'}`);
    if (!adminEmail || !adminPassword) {
      console.log('[SEED] スキップ: 環境変数が未設定');
      return;
    }
    // Supabase で既存確認（認証は Supabase users テーブルを使用するため）
    const { data: existing } = await supabase.from('users').select('id').eq('email', adminEmail).maybeSingle();
    if (existing) {
      console.log(`[SEED] スキップ: ${adminEmail} はすでに登録済み`);
      return;
    }
    const hash = await bcrypt.hash(adminPassword, 12);
    const { data: created, error } = await supabase.from('users').insert({
      full_name: '管理者',
      email: adminEmail,
      role: 'admin',
      password_hash: hash,
      is_active: true,
    }).select('id').single();
    if (error) throw error;
    console.log(`[SEED] 管理者アカウントを Supabase に作成しました: ${adminEmail} (id=${created?.id})`);
  } catch(e) {
    console.error('[SEED] エラー:', e.message);
  }
}

// ==================== サーバー起動 ====================
// 起動時に supabase_schema.sql を自動適用する
// SCHEMA_AUTO_SYNC=false で無効化可能
const runSchemaSync = require('./db/migrate');

(async () => {
  if (process.env.SCHEMA_AUTO_SYNC !== 'false') {
    await runSchemaSync();
  } else {
    console.log('[schema-sync] SCHEMA_AUTO_SYNC=false により自動同期スキップ');
  }
  const server = app.listen(PORT, async () => {
    console.log(`
  ╔═══════════════════════════════════════╗
  ║   HARUKA FILM SYSTEM サーバー起動     ║
  ║   http://localhost:${PORT}              ║
  ╚═══════════════════════════════════════╝
  `);
    await seedAdminIfNeeded();
    // 通知 Phase 1: 予約配信ワーカを起動（1分ごとに scheduled_send_at <= now の予約を配信扱いにする）
    try {
      const { startNotificationScheduler } = require('./workers/notification-scheduler');
      startNotificationScheduler();
    } catch (e) {
      console.error('[startup] notification-scheduler 起動失敗:', e.message);
    }
    // バグ報告: 24h トリアージSLA チェッカ（1時間ごとに admin へ通知）
    try {
      const { startBugTriageSlaChecker } = require('./workers/bug-triage-sla-checker');
      startBugTriageSlaChecker();
    } catch (e) {
      console.error('[startup] bug-triage-sla-checker 起動失敗:', e.message);
    }
    // R2 再生キャッシュ: 納品済み複製の排出 sweep（6時間ごと。R2_PLAYBACK_ENABLED=true でなければ no-op）
    try {
      const { startR2EvictionSweep } = require('./workers/r2-eviction-sweep');
      startR2EvictionSweep();
    } catch (e) {
      console.error('[startup] r2-eviction-sweep 起動失敗:', e.message);
    }
    // 請求書案内: 毎月20日 10時 JST に Chatwork/Slack 全体チャットへ自動送信（旧秘書業務の自動化）
    try {
      const { startInvoiceAnnounceScheduler } = require('./workers/invoice-announce-scheduler');
      startInvoiceAnnounceScheduler();
    } catch (e) {
      console.error('[startup] invoice-announce-scheduler 起動失敗:', e.message);
    }
    // オンボーディング: 相手待ちタスクの停滞催促（既定3日・JST日中のみ）
    try {
      const { startOnboardingStallReminder } = require('./workers/onboarding-stall-reminder');
      startOnboardingStallReminder();
    } catch (e) {
      console.error('[startup] onboarding-stall-reminder 起動失敗:', e.message);
    }
    // 制作本数ヒアリング: 毎月末日 10時 JST に対象 Chatwork ルームへ自動送信（よたさん請求用の定型質問）
    try {
      const { startBillingInquiryScheduler } = require('./workers/billing-count-inquiry-scheduler');
      startBillingInquiryScheduler();
    } catch (e) {
      console.error('[startup] billing-count-inquiry-scheduler 起動失敗:', e.message);
    }
    // 契約管理（ADR 035）: 未対応催促・回答期限・有効期限・自動更新・管理者日次サマリ（毎日 JST 10時台）
    try {
      const { startContractReminder } = require('./workers/contract-reminder');
      startContractReminder();
    } catch (e) {
      console.error('[startup] contract-reminder 起動失敗:', e.message);
    }
    // 提出遅れ（ADR 049）: 最終納品日超過のクリエイティブを担当 D/P へ平日 JST 10時台に日次まとめ通知
    try {
      const { startOverdueNotifier } = require('./workers/overdue-notifier');
      startOverdueNotifier();
    } catch (e) {
      console.error('[startup] overdue-notifier 起動失敗:', e.message);
    }
    // 単価の承認待ち（ADR 037 追補）: 残っていれば平日 JST 10時台に管理者のマイチャットへまとめて 1 通
    try {
      const { startPricingPendingReminder } = require('./workers/pricing-pending-reminder');
      startPricingPendingReminder();
    } catch (e) {
      console.error('[startup] pricing-pending-reminder 起動失敗:', e.message);
    }
    // 納品カウントの自動突合（ADR 055 追補）: 毎月 1〜3 日の JST 10時台に前月分を Slack / Chatwork と DB で読み比べ、管理者マイチャットへ
    try {
      const { startDeliveryLedgerRecon } = require('./workers/delivery-ledger-recon');
      startDeliveryLedgerRecon();
    } catch (e) {
      console.error('[startup] delivery-ledger-recon 起動失敗:', e.message);
    }
    // 総合振込（ADR 054）: 承認待ち・手続中の依頼を 10 分ごとに銀行へ照会（ENABLE_AOZORA_TRANSFER=true のときだけ）
    if (require('./utils/aozora-api').isEnabled()) {
      try {
        const { startBankTransferPoller } = require('./workers/bank-transfer-poller');
        startBankTransferPoller();
      } catch (e) {
        console.error('[startup] bank-transfer-poller 起動失敗:', e.message);
      }
      // 期限切れの銀行 API トークンを 1 時間ごとに DB から消す（接続取得時にも同じ判定で消す）
      try {
        const { startBankTokenExpirySweeper } = require('./workers/bank-token-expiry-sweeper');
        startBankTokenExpirySweeper();
      } catch (e) {
        console.error('[startup] bank-token-expiry-sweeper 起動失敗:', e.message);
      }
    }
    // 源泉所得税（ADR 054 §5）: 毎月1日 JST 10時以降に前月分の集計を管理者のマイチャットへ 1 通
    try {
      const { startWithholdingMonthlyReminder } = require('./workers/withholding-monthly-reminder');
      startWithholdingMonthlyReminder();
    } catch (e) {
      console.error('[startup] withholding-monthly-reminder 起動失敗:', e.message);
    }
    // やめた人に残っているつながり（Chatwork・Google・パスキーなど）の見回り（ADR 089）
    try {
      require('./workers/offboard-sweeper').startOffboardSweeper();
    } catch (e) {
      console.error('[startup] offboard-sweeper 起動失敗:', e.message);
    }
  });

  // Node 18+ の server.requestTimeout デフォルト 300000ms (5分) のままだと
  // 遅い回線（家庭用 Wi-Fi で 1Mbps 程度）から数十MBの動画/画像をアップロードする際、
  // 5分経過した瞬間にサーバが connection をリセットし
  // 「進捗60%付近で 不明なエラー」になる（バグ報告 #9f208f5d）。
  // 動画素材のアップロードは数百MBに達するため十分長めにしておく。
  // - 0 にすると無効化できるが、本物のスタックした接続を残し続けるリスクがあるため 30分上限とする
  // - headersTimeout は req body より先のヘッダ受信限界。デフォルト 60s のままで OK
  // - keepAliveTimeout もデフォルトのまま（5s）
  server.requestTimeout = 30 * 60 * 1000;

  // ==================== graceful shutdown ====================
  // Railway はデプロイ時に旧コンテナへ SIGTERM を送る。即死せず、
  // 処理中のリクエスト（アップロード等）を完了させてから終了する。
  // 30秒以内に終わらなければ強制終了（Railway 側の kill より先に自決）。
  process.on('SIGTERM', () => {
    console.log('[shutdown] SIGTERM 受信: graceful shutdown を開始します');
    // ワーカの setInterval を停止（新規ジョブの発火を止める）
    try {
      const { stopNotificationScheduler } = require('./workers/notification-scheduler');
      stopNotificationScheduler();
    } catch (e) {
      console.error('[shutdown] notification-scheduler 停止失敗:', e.message);
    }
    try {
      const { stopBugTriageSlaChecker } = require('./workers/bug-triage-sla-checker');
      stopBugTriageSlaChecker();
    } catch (e) {
      console.error('[shutdown] bug-triage-sla-checker 停止失敗:', e.message);
    }
    try {
      const { stopOverdueNotifier } = require('./workers/overdue-notifier');
      stopOverdueNotifier();
    } catch (e) {
      console.error('[shutdown] overdue-notifier 停止失敗:', e.message);
    }
    try {
      const { stopPricingPendingReminder } = require('./workers/pricing-pending-reminder');
      stopPricingPendingReminder();
    } catch (e) {
      console.error('[shutdown] pricing-pending-reminder 停止失敗:', e.message);
    }
    try {
      const { stopWithholdingMonthlyReminder } = require('./workers/withholding-monthly-reminder');
      stopWithholdingMonthlyReminder();
    } catch (e) {
      console.error('[shutdown] withholding-monthly-reminder 停止失敗:', e.message);
    }
    try {
      const { stopR2EvictionSweep } = require('./workers/r2-eviction-sweep');
      stopR2EvictionSweep();
    } catch (e) {
      console.error('[shutdown] r2-eviction-sweep 停止失敗:', e.message);
    }
    try {
      const { stopInvoiceAnnounceScheduler } = require('./workers/invoice-announce-scheduler');
      stopInvoiceAnnounceScheduler();
    } catch (e) {
      console.error('[shutdown] invoice-announce-scheduler 停止失敗:', e.message);
    }
    try {
      const { stopOnboardingStallReminder } = require('./workers/onboarding-stall-reminder');
      stopOnboardingStallReminder();
    } catch (e) {
      console.error('[shutdown] onboarding-stall-reminder 停止失敗:', e.message);
    }
    try {
      const { stopBillingInquiryScheduler } = require('./workers/billing-count-inquiry-scheduler');
      stopBillingInquiryScheduler();
    } catch (e) {
      console.error('[shutdown] billing-count-inquiry-scheduler 停止失敗:', e.message);
    }
    try {
      const { stopContractReminder } = require('./workers/contract-reminder');
      stopContractReminder();
    } catch (e) {
      console.error('[shutdown] contract-reminder 停止失敗:', e.message);
    }
    try {
      const { stopBankTransferPoller } = require('./workers/bank-transfer-poller');
      stopBankTransferPoller();
    } catch (e) {
      console.error('[shutdown] bank-transfer-poller 停止失敗:', e.message);
    }
    try {
      const { stopBankTokenExpirySweeper } = require('./workers/bank-token-expiry-sweeper');
      stopBankTokenExpirySweeper();
    } catch (e) {
      console.error('[shutdown] bank-token-expiry-sweeper 停止失敗:', e.message);
    }
    try {
      require('./workers/offboard-sweeper').stopOffboardSweeper();
    } catch (e) {
      console.error('[shutdown] offboard-sweeper 停止失敗:', e.message);
    }
    // 新規接続の受付を止め、処理中のリクエスト完了を待って終了
    server.close((err) => {
      if (err) {
        console.error('[shutdown] server.close エラー:', err.message);
        process.exit(1);
      }
      console.log('[shutdown] 全リクエスト完了: プロセスを終了します');
      process.exit(0);
    });
    // 30秒待っても閉じきらない場合は強制終了（スタックした接続対策）
    const forceTimer = setTimeout(() => {
      console.error('[shutdown] 30秒以内に完了しなかったため強制終了します');
      process.exit(1);
    }, 30 * 1000);
    forceTimer.unref();
  });
})();
