// lib/chatwork-oauth.js — 本人の名前で Chatwork に送るための許可（OAuth）と送信（ADR 075）
//   環境変数: CHATWORK_OAUTH_CLIENT_ID / CHATWORK_OAUTH_CLIENT_SECRET（無ければ休眠）。戻り先は、いま開いている住所 + /oauth/chatwork/callback（ログインの Cookie は住所ごとなので。使う住所は全部 Chatwork に登録しておく）
//   許可は user_oauth_tokens（provider='chatwork'）に、暗号にして置く。使うのは本人が操作したときだけ。
const axios = require('axios');
const supabase = require('../supabase');
const crypt = require('../utils/crypto-aes');
const { appBase } = require('../utils/office');
const { getAllowedHosts } = require('../utils/google-login');

const API = 'https://api.chatwork.com/v2';
// 自分がだれか・コンタクトの部屋・メッセージの送信だけ。読む権限（rooms.messages:read）は求めない
const SCOPES = ['users.profile.me:read', 'contacts.all:read', 'rooms.messages:write', 'offline_access'];
const KEY = 'office.call';
const TIMEOUT = 10000;

const base = () => appBase();
/** 決まった住所のときだけ、その住所へ戻す。知らない住所なら既定の住所（Host のなりすまし対策） */
const redirectUri = (host) => { const h = String(host || '').trim().toLowerCase(); return `${getAllowedHosts().includes(h) && !h.startsWith('localhost') ? `https://${h}` : base()}/oauth/chatwork/callback`; };
const isConfigured = () => !!(process.env.CHATWORK_OAUTH_CLIENT_ID && process.env.CHATWORK_OAUTH_CLIENT_SECRET && base().startsWith('https://') && crypt.isConfigured());
const consentUrl = (state, host) => 'https://www.chatwork.com/packages/oauth2/login.php?' + new URLSearchParams({ response_type: 'code', client_id: process.env.CHATWORK_OAUTH_CLIENT_ID, redirect_uri: redirectUri(host), scope: SCOPES.join(' '), state });

const seal = (s) => JSON.stringify(crypt.encrypt(s));
const unseal = (s) => crypt.decrypt(JSON.parse(s));
const row = (q, userId) => q.eq('user_id', userId).eq('provider', 'chatwork').eq('scope_key', KEY);
const must = ({ data, error }) => { if (error) throw error; return data; };

/** トークンの受け取り・更新。Chatwork の返事には鍵が入りうるので、失敗は番号と種類だけを投げる */
async function token(params) {
  const r = await axios.post('https://oauth.chatwork.com/token', new URLSearchParams(params), {
    auth: { username: process.env.CHATWORK_OAUTH_CLIENT_ID, password: process.env.CHATWORK_OAUTH_CLIENT_SECRET }, timeout: TIMEOUT, validateStatus: () => true,
  });
  if (r.status !== 200 || !r.data?.access_token) throw Object.assign(new Error(`Chatwork token HTTP ${r.status} ${r.data?.error || ''}`), { dead: r.data?.error === 'invalid_grant' });
  return r.data;
}
const exchange = (code, host) => token({ grant_type: 'authorization_code', code, redirect_uri: redirectUri(host) });

const values = (t, old) => ({
  granted_scopes: t.scope || old?.granted_scopes || null, token_type: t.token_type || 'Bearer', access_token: seal(t.access_token),
  refresh_token: t.refresh_token ? seal(t.refresh_token) : old?.refresh_token || null, expires_at: new Date(Date.now() + (Number(t.expires_in) || 1800) * 1000).toISOString(),
});
const save = async (userId, t) => must(await supabase.from('user_oauth_tokens').upsert({ user_id: userId, provider: 'chatwork', scope_key: KEY, ...values(t) }, { onConflict: 'user_id,provider,scope_key' }));
const remove = async (userId) => must(await row(supabase.from('user_oauth_tokens').delete(), userId));
const stored = async (userId) => must(await row(supabase.from('user_oauth_tokens').select('access_token, refresh_token, granted_scopes, token_type, expires_at'), userId).maybeSingle());

const busy = new Map();   // user_id → 更新の途中（同時に 2 回更新して、片方が無効になるのを防ぐ）
/** 使える鍵。つないでいない・許可が切れているときは null */
async function accessToken(userId) {
  if (!isConfigured()) return null;
  if (busy.has(userId)) return busy.get(userId);
  const p = (async () => {
    const s = await stored(userId); if (!s) return null;
    if (Date.parse(s.expires_at) - Date.now() > 60000) return unseal(s.access_token);
    if (!s.refresh_token) return null;
    try {
      const t = await token({ grant_type: 'refresh_token', refresh_token: unseal(s.refresh_token) });
      // 更新のあいだに本人が解除していたら、書き戻さない（update なので行を作り直さない）
      must(await row(supabase.from('user_oauth_tokens').update(values(t, s)), userId));
      return t.access_token;
    } catch (e) { if (e.dead) await remove(userId); throw e; }
  })();
  busy.set(userId, p);
  try { return await p; } finally { busy.delete(userId); }
}

async function get(path, access) {
  const r = await axios.get(API + path, { headers: { Authorization: `Bearer ${access}` }, timeout: TIMEOUT, validateStatus: () => true });
  if (r.status === 204) return [];
  if (r.status !== 200) throw new Error(`Chatwork ${path} HTTP ${r.status}`);
  return r.data;
}
const me = async (access) => String((await get('/me', access)).account_id || '');
/** コンタクトの account_id → ふたりの個別チャットの部屋 */
const directRooms = async (access) => new Map((await get('/contacts', access)).filter((c) => c.account_id && c.room_id).map((c) => [String(c.account_id), String(c.room_id)]));
async function post(access, roomId, text) {
  const r = await axios.post(`${API}/rooms/${roomId}/messages`, new URLSearchParams({ body: text, self_unread: '0' }), { headers: { Authorization: `Bearer ${access}` }, timeout: TIMEOUT, validateStatus: () => true });
  return r.status >= 200 && r.status < 300;
}

module.exports = { SCOPES, isConfigured, consentUrl, exchange, save, remove, stored, accessToken, me, directRooms, post };
