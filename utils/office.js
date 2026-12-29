// utils/office.js — バーチャルオフィスの純関数（ADR 065）。DB・通信に触らない（jest で確かめる）
const MAX_BODY = 2000;
const ONLINE_MS = 20 * 1000;         // 画面は 3 秒ごとに知らせる。これだけ途絶えたら「退室」とみなす
const HIDE_MS = 150 * 1000;          // 別のタブを見ているあいだ。ブラウザが間隔を 1 分ほどに延ばすので、長めに待つ
const FLAGS = new Set(['open', 'chat', 'quiet', 'work', 'rest']);   // 会議もOK／チャットだけOK／そっといる／作業中／離席中
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const EMOTES = new Set(['wave', 'bow', 'cheer', 'think']);
// お知らせの送り先として認める相手（ブラウザ各社のサーバーだけ。ほかの URL へは送らない）
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /\.push\.services\.mozilla\.com$/, /\.push\.apple\.com$/, /\.notify\.windows\.com$/];

const isUuid = (v) => typeof v === 'string' && UUID.test(v);

/** 呼び名。ニックネーム → 名字 → 氏名（CLAUDE.md の呼び方のルール） */
function callName(u) {
  const nick = String((u && u.nickname) || '').trim();
  const full = String((u && u.full_name) || '').trim();
  return nick || full.split(/[\s　]+/)[0] || 'メンバー';
}
/** あだ名があるときの本名（名前でさがす・「あだ名（本名）」と出すため）。あだ名が無い・同じときは空 */
function realName(u) { const full = String((u && u.full_name) || '').trim(); return String((u && u.nickname) || '').trim() && full !== callName(u) ? full : ''; }
const withSan = (n) => (/(さん|ちゃん|くん)$/.test(n) ? n : n + 'さん');

/** 本文。前後の空白を落とし、空・長すぎは null */
function cleanBody(v) {
  if (typeof v !== 'string') return null;
  const s = v.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '').trim();
  return s && s.length <= MAX_BODY ? s : null;
}

/** 画面から届いたキャラと位置。数でないもの・範囲外は丸める */
function cleanState(b) {
  const num = (v, lo, hi) => { const n = Number(v); return Number.isFinite(n) ? Math.round(Math.min(hi, Math.max(lo, n)) * 100) / 100 : 0; };
  const o = b && typeof b === 'object' ? b : {};
  return {
    char: /^[\w-]{1,40}$/.test(o.char) ? String(o.char) : '26',
    code: typeof o.code === 'string' && /^HFC1\.[\w.~%=+/-]{1,1200}$/.test(o.code) ? o.code : '',
    x: num(o.x, -60, 60), z: num(o.z, -60, 60), face: num(o.face, -1000, 1000),
    emote: EMOTES.has(o.emote) ? o.emote : null,
    st: FLAGS.has(o.st) ? o.st : 'open',
  };
}

function jst(now) {
  const d = new Date(now + 9 * 3600 * 1000);
  return { date: d.toISOString().slice(0, 10), hour: d.getUTCHours() };
}
/** 入室のお知らせを出してよい時間（日本時間 8〜22 時） */
const canAnnounce = (now) => { const h = jst(now).hour; return h >= 8 && h < 22; };

/** 未読の数。rows は新しい順の {id, sender_id, recipient_id}、reads は {peer: last_id} */
function countUnread(rows, reads, me) {
  const out = {};
  for (const m of rows) {
    if (m.sender_id === me) continue;
    const peer = m.recipient_id ? m.sender_id : 'all';
    if (Number(m.id) > (reads[peer] || 0)) out[peer] = (out[peer] || 0) + 1;
  }
  return out;
}

/** ブラウザが作った「お知らせの宛先」。認めた会社のサーバー以外は null */
function cleanSubscription(s) {
  try {
    const u = new URL(s.endpoint);
    const { p256dh, auth } = s.keys;
    if (u.protocol !== 'https:' || u.port || u.username || s.endpoint.length > 1000 || !PUSH_HOSTS.some((r) => r.test(u.hostname))) return null;
    if (!/^[\w-]{80,100}=*$/.test(p256dh) || !/^[\w-]{16,40}=*$/.test(auth)) return null;
    return { endpoint: u.href, p256dh, auth };
  } catch { return null; }
}

/** HFS の住所。本番は APP_URL が未設定なので、Railway が自動で付ける RAILWAY_PUBLIC_DOMAIN を使う（notifications.js と同じ順番） */
function appBase(env = process.env) {
  const own = String(env.APP_URL || '').trim().replace(/\/$/, ''); if (own) return own;
  const host = String(env.RAILWAY_PUBLIC_DOMAIN || '').trim().replace(/^https?:\/\//, '').replace(/\/$/, '');
  return host ? `https://${host}` : '';
}

module.exports = { realName, appBase, MAX_BODY, ONLINE_MS, HIDE_MS, isUuid, callName, withSan, cleanBody, cleanState, jst, canAnnounce, countUnread, cleanSubscription };
