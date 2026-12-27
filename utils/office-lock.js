// utils/office-lock.js — 部屋のロックを HARUKA TALK の通話にも効かせる（ADR 069）
// 合言葉（OFFICE_LOCK_SECRET・32 文字以上）は両方のサーバーだけが持つ。無いあいだは何もしない（通話はこれまでどおり）
const crypto = require('crypto');

const TTL_SEC = 90;                    // TALK 側のロックの期限。こちらが止まれば、これで自然に外れる
const RENEW_MS = 45 * 1000;            // 延長の間隔。1 回失敗しても、期限までにもう一度送れる
const TICKET_MS = 3 * 60 * 1000;       // 入場券の期限
const TICKET_KEEP_MS = 90 * 1000;      // これより古い入場券は渡さず、作り直す

const secret = () => { const s = process.env.OFFICE_LOCK_SECRET || ''; return s.length >= 32 ? s : null; };
const sign = (key, text) => crypto.createHmac('sha256', key).update(text).digest('base64url');
const meetingOf = (url) => /\/r\/([0-9a-f]{32})$/.exec(String(url))?.[1] || null;

/** 1 回きりの入場券。ロック中の部屋の中の人と、承認された人にだけ作る */
function makeTicket(key, m, now) {
  const payload = Buffer.from(JSON.stringify({ m, exp: now + TICKET_MS, n: crypto.randomBytes(16).toString('hex') })).toString('base64url');
  return `${payload}.${sign(key, `office-ticket.v1\n${payload}`)}`;
}

const lastTs = new Map();   // 会議 → 最後に送った時刻。TALK は、前より大きい時刻だけを受け付ける
/** ロックをかける・延長する・外す。返り値は 'ok' | 'off'（使わない設定）| 'fail' */
async function sendLock(url, locked, knockUrl) {
  const key = secret(); const m = meetingOf(url); if (!key || !m) return 'off';
  const ts = Math.max(Date.now(), (lastTs.get(m) || 0) + 1); lastTs.set(m, ts);
  const body = JSON.stringify({ meetingId: m, locked, ttlSec: TTL_SEC, ...(knockUrl ? { knockUrl } : {}) });
  try {
    const r = await fetch(`${new URL(url).origin}/api/office/lock`, { method: 'POST', body, redirect: 'error', signal: AbortSignal.timeout(5000), headers: { 'content-type': 'application/json', 'x-office-ts': String(ts), 'x-office-sig': sign(key, `office-lock.v1\n${ts}\n${body}`) } });
    if (r.ok) return 'ok';
    console.error('[office] 通話のロック', r.status, (await r.json().catch(() => ({}))).code || '');
  } catch (e) { console.error('[office] 通話のロック', e.name); }
  return 'fail';
}

module.exports = { TTL_SEC, RENEW_MS, TICKET_MS, TICKET_KEEP_MS, secret, sign, meetingOf, makeTicket, sendLock };
