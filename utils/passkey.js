// utils/passkey.js
// =============================================================
// 🔐 パスキー（顔認証・指紋でログイン）の共通部品（ADR 062）
//
// パスキーは「どのサイトのものか（rpID＝ホスト名）」に結び付く。HFS を開いているホストが
// Google ログインと同じ許可リスト（utils/google-login.js の getAllowedHosts）に入っているときだけ使う。
// 別のホスト（例: railway.app と独自ドメイン）で登録したパスキーは、もう一方では使えない。
// =============================================================
const { getAllowedHosts, normalizeHost } = require('./google-login');

const RP_NAME = 'HARUKA FILM SYSTEM';
const CHALLENGE_TTL_MS = 5 * 60 * 1000;      // 顔認証の画面を出してから 5 分以内に終える
const MAX_PASSKEYS_PER_USER = 10;

/** 開いているホストから rpID と origin を決める。許可外は null */
function resolveRp(host, env = process.env) {
  const h = normalizeHost(host);
  if (!h || !getAllowedHosts(env).includes(h)) return null;
  const rpID = h.replace(/:\d+$/, '');
  const origin = (h.startsWith('localhost') ? 'http://' : 'https://') + h;
  return { rpID, origin };
}

/** セッションに置いた challenge を 1 回だけ取り出す（期限切れは null） */
function takeChallenge(session, key, now = Date.now()) {
  const c = session && session[key];
  if (session) delete session[key];
  if (!c || !c.challenge || !c.at || now - c.at > CHALLENGE_TTL_MS) return null;
  return c;
}

/** 一覧に出す端末の名前（User-Agent からおおまかに） */
function deviceLabel(ua) {
  const s = String(ua || '');
  const os = /iPhone/.test(s) ? 'iPhone' : /iPad/.test(s) ? 'iPad' : /Android/.test(s) ? 'Android'
    : /Macintosh|Mac OS X/.test(s) ? 'Mac' : /Windows/.test(s) ? 'Windows' : /Linux/.test(s) ? 'Linux' : '端末';
  const br = /Edg\//.test(s) ? 'Edge' : /CriOS|Chrome\//.test(s) ? 'Chrome' : /FxiOS|Firefox\//.test(s) ? 'Firefox' : /Safari\//.test(s) ? 'Safari' : '';
  return br ? `${os}（${br}）` : os;
}

/** 名前の入力を整える（空なら端末名） */
function cleanName(name, ua) {
  const n = String(name || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 40);
  return n || deviceLabel(ua);
}

module.exports = { RP_NAME, CHALLENGE_TTL_MS, MAX_PASSKEYS_PER_USER, resolveRp, takeChallenge, deviceLabel, cleanName };
