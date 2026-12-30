// notifications.js — Slack + Chatwork 通知ユーティリティ
//
// 使い方:
//   const notif = require('./notifications');
//   await notif.notifyCreativeStatusChange({ creative, oldStatus, newStatus, comment, actorUserId });
//
// 環境変数:
//   - CHATWORK_API_TOKEN: Chatwork API トークン (アカウント単位で発行)
//   - CHATWORK_USER_TOKENS_JSON: Chatwork account_id ごとのAPIトークンJSON
//       例: {"123456":"token_for_user_a","789012":"token_for_user_b"}
//     または CHATWORK_API_TOKEN_<account_id> でも個別指定可。
//
// Slack はワークスペースごとに bot_token が必要。slack_workspaces テーブル参照。
// 失敗してもアプリは止めない（catch して console.warn）。

const axios = require('axios');
const supabase = require('./supabase');
const { createBulkNotifications } = require('./utils/notification');
// ADR 055: 納品完了メッセージの「当月の案件内 納品カウント（積み上げ台帳）」
const {
  loadProjectDeliveryLedger, buildDeliveryLedgerBlock, renderLedgerSlack, renderLedgerChatwork,
  jstYearMonthOf: ledgerJstYearMonthOf, recordLedgerPost, formatLedgerTag,
} = require('./utils/delivery-ledger');

// =============== Slack URL parser ===============
// 受け付ける形式（バグ報告 #5cf4ce3e）:
//   (A) デスクトップ/Web アプリ形式  https://app.slack.com/client/TXXXX/CXXXX[/...]
//       → team_id と channel_id が両方 URL に含まれる。
//   (B) ブラウザのアドレスバー形式    https://<workspace>.slack.com/archives/CXXXX[/pXXXXXXXX]
//       → team_id が含まれない。ワークスペースのサブドメイン（domain）だけが手がかり。
//
// 旧実装は (A) しか解釈できず、(B) を貼った案件では sendSlackChannel が
// invalid_url で無言終了 → その案件のクリエイティブ通知が Slack に一切
// 飛ばない状態になっていた（本番で 17案件中 9案件が該当）。
// (B) の team_id は resolveSlackWorkspace() が auth.test でサブドメインから解決する。
function parseSlackChannelUrl(url) {
  if (!url) return null;
  const s = String(url).trim();
  // (A) https://app.slack.com/client/TXXXX/CXXXX or /client/TXXXX/CXXXX/...
  const mClient = s.match(/\/client\/(T[A-Z0-9]+)\/([CDG][A-Z0-9]+)/i);
  if (mClient) {
    return { team_id: mClient[1].toUpperCase(), channel_id: mClient[2].toUpperCase(), domain: null };
  }
  // (B) https://<workspace>.slack.com/archives/CXXXX（末尾に /pXXXX 等が付いていても可）
  const mArchives = s.match(/^https?:\/\/([A-Za-z0-9][A-Za-z0-9-]*)\.slack\.com\/archives\/([CDG][A-Z0-9]+)/i);
  if (mArchives) {
    return { team_id: null, channel_id: mArchives[2].toUpperCase(), domain: mArchives[1].toLowerCase() };
  }
  return null;
}

// =============== Slack Bot Token Resolution ===============
async function getSlackBotToken(teamId) {
  if (!teamId) return null;
  const { data, error } = await supabase.from('slack_workspaces')
    .select('bot_token').eq('team_id', teamId).maybeSingle();
  if (error) console.warn('[notif] slack_workspaces select failed:', error.message);
  return data?.bot_token || null;
}

// team_id → そのワークスペースのサブドメイン（例: 'harukafilm'）のキャッシュ。
// auth.test は無料・レート緩めだが、通知1件ごとに叩くのは無駄なのでプロセス内で保持する。
// 値: 文字列（解決済み） / null（API が失敗した＝不明）。
const _slackDomainByTeamId = new Map();

// bot_token からワークスペースのサブドメインを取得する（auth.test の url を使う）。
// 例: { ok: true, url: 'https://harukafilm.slack.com/', team_id: 'T094ST9L5MH' }
async function fetchSlackWorkspaceDomain(teamId, botToken) {
  if (_slackDomainByTeamId.has(teamId)) return _slackDomainByTeamId.get(teamId);
  let domain = null;
  try {
    const res = await axios.post('https://slack.com/api/auth.test', null, {
      headers: { Authorization: `Bearer ${botToken}` }, timeout: 10000,
    });
    if (res.data?.ok && res.data.url) {
      const m = String(res.data.url).match(/^https?:\/\/([A-Za-z0-9][A-Za-z0-9-]*)\.slack\.com/i);
      if (m) domain = m[1].toLowerCase();
    } else {
      console.warn('[notif/slack] auth.test failed:', res.data?.error || 'unknown');
    }
  } catch (e) {
    console.warn('[notif/slack] auth.test error:', e.message);
  }
  _slackDomainByTeamId.set(teamId, domain);
  return domain;
}

// parseSlackChannelUrl の結果からワークスペース（bot_token）を解決する。
// - team_id が URL にある（形式 A）: 従来通り slack_workspaces を直引き
// - team_id が無い（形式 B）: サブドメイン一致でワークスペースを特定
//     1) 登録済みワークスペースの domain を auth.test で解決して照合
//     2) どれとも一致しない場合、登録が1件だけ かつ その domain が不明（API失敗）なら
//        そのワークスペースを使う（従来の単一ワークスペース運用への互換フォールバック）
//     3) それ以外は workspace_not_registered として失敗させる
//        （他社ワークスペースの URL に自社 bot で投げて channel_not_found になるのを防ぐ）
// 戻り値: { token, reason }
async function resolveSlackWorkspace(parsed) {
  if (!parsed) return { token: null, reason: 'invalid_url' };
  if (parsed.team_id) {
    const token = await getSlackBotToken(parsed.team_id);
    return token ? { token, reason: null } : { token: null, reason: 'no_workspace_token' };
  }
  const { data: workspaces, error } = await supabase
    .from('slack_workspaces').select('team_id, bot_token');
  if (error) {
    console.warn('[notif] slack_workspaces select failed:', error.message);
    return { token: null, reason: 'workspace_lookup_failed' };
  }
  const rows = (workspaces || []).filter(w => w.team_id && w.bot_token);
  if (rows.length === 0) return { token: null, reason: 'no_workspace_token' };

  let unknownDomainRow = null;
  for (const w of rows) {
    const domain = await fetchSlackWorkspaceDomain(w.team_id, w.bot_token);
    if (domain && parsed.domain && domain === parsed.domain) return { token: w.bot_token, reason: null };
    if (!domain && !unknownDomainRow) unknownDomainRow = w;
  }
  if (rows.length === 1 && unknownDomainRow) {
    console.warn('[notif/slack] domain 未解決のため単一ワークスペースにフォールバック:', parsed.domain);
    return { token: unknownDomainRow.bot_token, reason: null };
  }
  return { token: null, reason: 'workspace_not_registered' };
}

// =============== Slack API ===============
async function slackPost(token, channelOrUserId, text) {
  if (!token) return { ok: false, reason: 'no_token' };
  try {
    const res = await axios.post('https://slack.com/api/chat.postMessage',
      { channel: channelOrUserId, text },
      { headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, timeout: 10000 }
    );
    if (!res.data.ok) {
      console.warn('[notif/slack]', res.data.error, channelOrUserId);
      return { ok: false, reason: res.data.error };
    }
    // ts / channel は ADR 055 追補の投稿記録（delivery_ledger_posts）に使う
    return { ok: true, ts: res.data.ts || null, channel: res.data.channel || channelOrUserId };
  } catch (e) {
    console.warn('[notif/slack] axios fail:', e.message);
    return { ok: false, reason: e.message };
  }
}

// Slack ユーザーID（U...）宛の DM 送信。bot に im:write スコープが必要。
// ワークスペースは slack_workspaces の先頭行（現状 HARUKA FILM の1件のみ登録）を使う。
async function sendSlackDm(slackUserId, text) {
  if (!slackUserId) return { ok: false, reason: 'no_user_id' };
  const { data, error } = await supabase.from('slack_workspaces')
    .select('bot_token').limit(1).maybeSingle();
  if (error) console.warn('[notif/slack-dm] slack_workspaces select failed:', error.message);
  const token = data?.bot_token || null;
  if (!token) return { ok: false, reason: 'no_workspace_token' };
  return slackPost(token, slackUserId, text);
}

// 指定トークン名義での Slack DM 送信。xoxp（User OAuth Token）を渡すとそのユーザー本人名義で届く。
// 振込管理: system_settings 'payout_slack_user_token' に髙橋聖の User Token を保存して使う（未設定なら bot 名義）。
async function sendSlackDmAsUser(userToken, slackUserId, text) {
  if (!userToken) return { ok: false, reason: 'no_user_token' };
  if (!slackUserId) return { ok: false, reason: 'no_user_id' };
  return slackPost(userToken, slackUserId, text);
}

async function sendSlackChannel(channelUrl, text) {
  const parsed = parseSlackChannelUrl(channelUrl);
  if (!parsed) return { ok: false, reason: 'invalid_url' };
  const { token, reason } = await resolveSlackWorkspace(parsed);
  if (!token) return { ok: false, reason: reason || 'no_workspace_token' };
  return slackPost(token, parsed.channel_id, text);
}

// Slack files V2 API でファイル付き投稿。bot に files:write + chat:write が必要。
// legacy files.upload は 2025-03 廃止のため使わない。
// 流れ: getUploadURLExternal → upload_url へ PUT → completeUploadExternal
async function sendSlackChannelWithFile(channelUrl, text, fileBuffer, filename) {
  const parsed = parseSlackChannelUrl(channelUrl);
  if (!parsed) return { ok: false, reason: 'invalid_url' };
  const { token, reason } = await resolveSlackWorkspace(parsed);
  if (!token) return { ok: false, reason: reason || 'no_workspace_token' };
  if (!fileBuffer || !fileBuffer.length) return { ok: false, reason: 'empty_file' };
  // Slack initial_comment は 4000 字制限。安全側で 3500 字に丸める。
  const initial = String(text || '').slice(0, 3500);
  try {
    // 1) upload URL を取得
    const step1 = await axios.post(
      'https://slack.com/api/files.getUploadURLExternal',
      new URLSearchParams({ filename: filename || 'file.bin', length: String(fileBuffer.length) }),
      { headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/x-www-form-urlencoded' }, timeout: 10000 }
    );
    if (!step1.data.ok) {
      console.warn('[notif/slack] getUploadURLExternal:', step1.data.error);
      return { ok: false, reason: step1.data.error };
    }
    const { upload_url, file_id } = step1.data;
    // 2) 本体を upload_url に POST（raw body 推奨）
    await axios.post(upload_url, fileBuffer, {
      headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': fileBuffer.length },
      maxBodyLength: Infinity, maxContentLength: Infinity, timeout: 30000,
    });
    // 3) チャンネルへ投稿完了
    const step3 = await axios.post(
      'https://slack.com/api/files.completeUploadExternal',
      { files: [{ id: file_id, title: filename || 'file' }], channel_id: parsed.channel_id, initial_comment: initial },
      { headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, timeout: 10000 }
    );
    if (!step3.data.ok) {
      console.warn('[notif/slack] completeUploadExternal:', step3.data.error);
      return { ok: false, reason: step3.data.error };
    }
    return { ok: true };
  } catch (e) {
    console.warn('[notif/slack] file upload fail:', e.message);
    return { ok: false, reason: e.message };
  }
}

// DB 非依存の Slack Incoming Webhook 送信。
// supabase からの bot_token 取得が不要なので、DB 障害中でも通知を送れる。
// 用途: maintenance-notifier（Supabase 接続不安定通知）など。
async function sendSlackWebhook(webhookUrl, text) {
  if (!webhookUrl) return { ok: false, reason: 'no_url' };
  try {
    const res = await axios.post(webhookUrl, { text }, { timeout: 10000 });
    if (res.status >= 200 && res.status < 300) return { ok: true };
    return { ok: false, reason: `http_${res.status}` };
  } catch (e) {
    console.warn('[notif/slack-webhook]', e.message);
    return { ok: false, reason: e.message };
  }
}

// =============== Chatwork API ===============
let _chatworkUserTokensCache = null;
let _chatworkUserTokensRaw = null;
let _chatworkUserTokensWarned = false;
const _chatworkRoomMemberCache = new Map();

function getChatworkUserTokens() {
  const raw = process.env.CHATWORK_USER_TOKENS_JSON || '';
  if (_chatworkUserTokensCache && raw === _chatworkUserTokensRaw) return _chatworkUserTokensCache;
  _chatworkUserTokensRaw = raw;
  _chatworkUserTokensCache = {};
  if (!raw.trim()) return _chatworkUserTokensCache;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      _chatworkUserTokensCache = parsed;
    }
  } catch (e) {
    if (!_chatworkUserTokensWarned) {
      console.warn('[notif/chatwork] CHATWORK_USER_TOKENS_JSON parse failed:', e.message);
      _chatworkUserTokensWarned = true;
    }
  }
  return _chatworkUserTokensCache;
}

function getChatworkTokenForAccount(accountId) {
  if (!accountId) return null;
  const key = String(accountId).trim();
  if (!key) return null;
  const envKey = `CHATWORK_API_TOKEN_${key.replace(/[^A-Za-z0-9_]/g, '_')}`;
  return process.env[envKey] || getChatworkUserTokens()[key] || null;
}

async function isChatworkAccountInRoom(roomId, accountId, token) {
  if (!roomId || !accountId || !token) return false;
  const cacheKey = `${roomId}:${accountId}`;
  if (_chatworkRoomMemberCache.has(cacheKey)) return _chatworkRoomMemberCache.get(cacheKey);
  try {
    const res = await axios.get(`https://api.chatwork.com/v2/rooms/${roomId}/members`, {
      headers: { 'X-ChatWorkToken': token },
      timeout: 10000,
      validateStatus: () => true,
    });
    if (res.status !== 200 || !Array.isArray(res.data)) {
      _chatworkRoomMemberCache.set(cacheKey, false);
      return false;
    }
    const found = res.data.some(m => String(m.account_id) === String(accountId));
    _chatworkRoomMemberCache.set(cacheKey, found);
    return found;
  } catch (e) {
    console.warn('[notif/chatwork] member check failed:', e.message);
    _chatworkRoomMemberCache.set(cacheKey, false);
    return false;
  }
}

async function resolveChatworkPostToken(roomId, actor) {
  const defaultToken = process.env.CHATWORK_API_TOKEN;
  const actorAccountId = actor?.chatwork_dm_id;
  const actorToken = getChatworkTokenForAccount(actorAccountId);
  if (actorAccountId && actorToken) {
    const isMember = await isChatworkAccountInRoom(roomId, actorAccountId, actorToken);
    if (isMember) return { token: actorToken, sender: 'actor' };
  }
  return { token: defaultToken, sender: 'default' };
}

// ---- チェック依頼・修正依頼などを、操作した本人の名前で送る（ADR 087） ----
// 本人が「💬 Chatworkにつなぐ」で許可していればその鍵。つないでいない・切れている・読めないときは null
async function chatworkAccessOf(user) {
  if (!user?.id) return null;
  try {
    const CW = require('./lib/chatwork-oauth');
    return await CW.accessToken(user.id, CW.NOTIFY);
  } catch (e) { console.warn('[notif/chatwork] 本人の許可を使えませんでした:', e.message); return null; }
}
async function sendChatworkAsUser(access, roomId, text) {
  if (!access || !roomId) return false;
  try { return await require('./lib/chatwork-oauth').post(access, roomId, text); }
  catch (e) { console.warn(`[notif/chatwork] room=${roomId} 本人の名前で送れませんでした:`, e.message); return false; }
}

// システムのトークンの持ち主の account_id（わかったら覚えておく。わからなければ ''）
let _chatworkOwner = null; // { token, id }
async function systemChatworkAccountId() {
  const token = process.env.CHATWORK_API_TOKEN;
  if (!token) return '';
  if (_chatworkOwner?.token === token) return _chatworkOwner.id;
  try {
    const res = await axios.get('https://api.chatwork.com/v2/me', { headers: { 'X-ChatWorkToken': token }, timeout: 10000, validateStatus: () => true });
    if (res?.status === 200 && res.data?.account_id) { _chatworkOwner = { token, id: String(res.data.account_id) }; return _chatworkOwner.id; }
  } catch (e) { console.warn('[notif/chatwork] /me', e.message); }
  return '';
}

// システムの名前で送るとき、だれからの連絡で、だれに返せばよいかを一番上に書く（純関数）。
// クライアントもいる部屋がありうるので、ニックネームではなく名字で呼ぶ。
// [To:] だと操作した本人にも通知が飛ぶので、顔だけ出る [picon:] を使う。
function buildSenderLead(user) {
  const full = String(user?.full_name || '').trim();
  if (!full) return '';
  const name = `${full.split(/[\s\u3000]+/)[0]}さん`;
  const id = String(user.chatwork_dm_id || '').trim();
  return `${/^\d+$/.test(id) ? `[picon:${id}] ` : ''}${name}からの連絡です。\n返信は、${name}宛にお願いします。\n`;
}

async function sendChatworkRoom(roomId, text, opts={}) {
  const token = opts.token || process.env.CHATWORK_API_TOKEN;
  if (!token) return { ok: false, reason: 'no_token' };
  if (!roomId) return { ok: false, reason: 'no_room' };
  try {
    // validateStatus: 非2xxでも throw させず、Chatwork API のエラー本文
    // （{"errors":["You don't have permission to ..."]}等）を診断情報として取り出す。
    // バグ報告 #f03ba5cd: ルーム不正/Bot未参加で投稿が黙って失敗し原因追跡不能だった。
    const res = await axios.post(`https://api.chatwork.com/v2/rooms/${roomId}/messages`,
      new URLSearchParams({ body: text, self_unread: '0' }),
      { headers: { 'X-ChatWorkToken': token }, timeout: 10000, validateStatus: () => true }
    );
    if (res.status >= 200 && res.status < 300) {
      // message_id は ADR 055 追補の投稿記録（delivery_ledger_posts）に使う
      return { ok: true, status: res.status, message_id: res.data?.message_id != null ? String(res.data.message_id) : null };
    }
    const apiErrors = Array.isArray(res.data?.errors) ? res.data.errors.join(' / ') : '';
    const reason = `HTTP ${res.status}${apiErrors ? `: ${apiErrors}` : ''}`;
    console.warn(`[notif/chatwork] room=${roomId} ${reason}`);
    return { ok: false, status: res.status, reason };
  } catch (e) {
    console.warn(`[notif/chatwork] room=${roomId}`, e.message);
    return { ok: false, reason: e.message };
  }
}

// =============== バグ報告の新規登録 → 管理者の Chatwork マイチャットへ一報 ===============
// 背景: バグ報告が上がってから管理者がシステムを開いて気付くまでにタイムラグがあった。
// 送信先の決め方:
//   1. env BUG_REPORT_NOTIFY_CHATWORK_ROOM_ID があればそのルーム
//   2. 無ければ CHATWORK_API_TOKEN 名義人の「マイチャット」（GET /v2/rooms の type='my'）を自動検出
// 失敗しても報告の保存には影響させない（呼び出し側は fire-and-forget）。
let _chatworkMyRoomCache = null; // { token, roomId }

async function resolveChatworkMyRoomId(token) {
  if (!token) return null;
  if (_chatworkMyRoomCache && _chatworkMyRoomCache.token === token) return _chatworkMyRoomCache.roomId;
  try {
    const res = await axios.get('https://api.chatwork.com/v2/rooms', {
      headers: { 'X-ChatWorkToken': token },
      timeout: 10000,
      validateStatus: () => true,
    });
    if (res.status !== 200 || !Array.isArray(res.data)) {
      console.warn(`[notif/chatwork] my-room lookup failed: HTTP ${res.status}`);
      return null;
    }
    const my = res.data.find(r => r && r.type === 'my');
    const roomId = my ? String(my.room_id) : null;
    if (roomId) _chatworkMyRoomCache = { token, roomId };
    return roomId;
  } catch (e) {
    console.warn('[notif/chatwork] my-room lookup failed:', e.message);
    return null;
  }
}

// CHATWORK_API_TOKEN 名義人（= 管理者本人）の account_id（GET /v2/me）。トークンごとにキャッシュ。
// 「本人宛の個別通知はマイチャットへ」（ADR 049 追補）の判定に使う。
let _chatworkMyAccountCache = null; // { token, accountId }

async function resolveChatworkMyAccountId(token) {
  if (!token) return null;
  if (_chatworkMyAccountCache && _chatworkMyAccountCache.token === token) return _chatworkMyAccountCache.accountId;
  try {
    const res = await axios.get('https://api.chatwork.com/v2/me', {
      headers: { 'X-ChatWorkToken': token },
      timeout: 10000,
      validateStatus: () => true,
    });
    if (res.status !== 200 || !res.data || res.data.account_id == null) {
      console.warn(`[notif/chatwork] me lookup failed: HTTP ${res.status}`);
      return null;
    }
    const accountId = String(res.data.account_id);
    _chatworkMyAccountCache = { token, accountId };
    return accountId;
  } catch (e) {
    console.warn('[notif/chatwork] me lookup failed:', e.message);
    return null;
  }
}

// 管理者のマイチャット room_id。env ADMIN_MYCHAT_CHATWORK_ROOM_ID → BUG_REPORT_NOTIFY_CHATWORK_ROOM_ID → 自動検出（type='my'）。
async function resolveAdminMyChatRoomId(token = process.env.CHATWORK_API_TOKEN) {
  const explicit = String(process.env.ADMIN_MYCHAT_CHATWORK_ROOM_ID || process.env.BUG_REPORT_NOTIFY_CHATWORK_ROOM_ID || '').trim();
  if (explicit) return explicit;
  return resolveChatworkMyRoomId(token);
}

const BUG_REPORT_SEVERITY_LABEL = { low: '🟢 低', normal: '🟡 通常', high: '🔴 高', critical: '🚨 致命的' };

// Chatwork 本文（純関数・テスト対象）
//   report:   bug_reports の insert 結果行
//   reporter: 報告者 user（匿名なら null）
function _formatBugReportCreatedText({ report, reporter }) {
  const r = report || {};
  const isDup = !!r.duplicate_of_id || r.status === 'duplicate';
  const sev = BUG_REPORT_SEVERITY_LABEL[r.severity] || r.severity || '-';
  const urgent = r.is_urgent ? ' ／ 🚨 至急' : '';
  const reporterLabel = r.is_anonymous
    ? '匿名'
    : (reporter?.nickname
        ? `${reporter.nickname}（${reporter.full_name || ''}）`
        : (reporter?.full_name || '不明'));
  const desc = String(r.description || '').replace(/\r\n/g, '\n').trim();
  const descShort = desc.length > 200 ? `${desc.slice(0, 200)}…` : desc;
  const url = buildAppUrl(`haruka.html?bug-report=${encodeURIComponent(r.id || '')}`);

  const lines = [];
  lines.push(`タイトル: ${r.title || '(無題)'}`);
  lines.push(`重要度: ${sev}${urgent}`);
  lines.push(`報告者: ${reporterLabel}`);
  if (r.screen_label) lines.push(`画面: ${r.screen_label}`);
  if (descShort) lines.push(`詳細: ${descShort}`);
  if (isDup) lines.push('※「これと同じです」として既存の報告に紐付けて登録されました');
  if (url) lines.push(`確認: ${url}`);
  const heading = isDup ? '🐛 バグ報告（同件）が届きました' : '🐛 新しいバグ報告が届きました';
  return `[info][title]${heading}[/title]${lines.join('\n')}[/info]`;
}

async function notifyBugReportCreated({ report, reporter }) {
  const token = process.env.CHATWORK_API_TOKEN;
  if (!token) return { ok: false, reason: 'no_token' };
  const explicitRoom = String(process.env.BUG_REPORT_NOTIFY_CHATWORK_ROOM_ID || '').trim();
  const roomId = explicitRoom || await resolveChatworkMyRoomId(token);
  if (!roomId) return { ok: false, reason: 'no_room' };
  const text = _formatBugReportCreatedText({ report, reporter });
  const result = await sendChatworkRoom(roomId, text, { token });
  if (!result.ok) console.warn(`[notif/bug-report] Chatwork 一報の送信に失敗 room=${roomId} reason=${result.reason}`);
  return result;
}

// =============== 単価の承認待ち → 管理者の Chatwork マイチャットへ必ず一報（ADR 037 追補） ===============
// 承認待ちのまま放置すると請求書の発行が止まり相手を待たせるため、ベル・Slack DM に加えて
// 管理者のマイチャット（resolveAdminMyChatRoomId）へ毎回送る。送れなかったら Slack のエラーチャンネルへ回す。
function _formatPricingPendingText({ actorLabel, clientName, projectName, projectId, lineCount }) {
  const url = projectId
    ? buildAppUrl(`haruka.html?project=${encodeURIComponent(projectId)}&tab=estimate`)
    : buildAppUrl('haruka.html');
  const lines = [];
  lines.push(`設定した人: ${actorLabel || '不明'}さん`);
  lines.push(`案件: ${[clientName, projectName].filter(Boolean).join(' / ') || '(不明)'}`);
  lines.push(`対象: ${lineCount || 0}グループ`);
  lines.push('承認されるまで、この案件の請求書は発行できません。');
  if (url) lines.push(`承認する: ${url}`);
  return `[info][title]💴 単価の承認待ちが届きました[/title]${lines.join('\n')}[/info]`;
}

async function notifyPricingPendingMyChat(params) {
  const token = process.env.CHATWORK_API_TOKEN;
  const roomId = token ? await resolveAdminMyChatRoomId(token) : null;
  const result = !token ? { ok: false, reason: 'no_token' }
    : !roomId ? { ok: false, reason: 'no_room' }
    : await sendChatworkRoom(roomId, _formatPricingPendingText(params), { token });
  if (!result.ok) {
    console.warn(`[notif/pricing-pending] Chatwork マイチャットへの送信に失敗 room=${roomId || '-'} reason=${result.reason}`);
    notifyAutoError({
      source: 'server',
      kind: 'chatwork.pricing_pending_failed',
      apiPath: `chatwork:room:${roomId || '-'}`,
      message: `単価の承認待ちを Chatwork マイチャットへ送れませんでした（${result.reason}）。CHATWORK_API_TOKEN / ADMIN_MYCHAT_CHATWORK_ROOM_ID を確認してください。\n` +
        `案件: ${[params?.clientName, params?.projectName].filter(Boolean).join(' / ') || '-'} ／ 設定した人: ${params?.actorLabel || '-'}`,
    }).catch(() => {});
  }
  return result;
}

// =============== 管理者の Chatwork マイチャットへ一報（汎用） ===============
// 「管理者に気付いてほしい」申請系（請求書の「提出後に直したい」など・ADR 046 追補 2026-11-22）で使う。
// 共有ルームには出さない。送れなかったら Slack のエラーチャンネルへ回す（内容は載せず種別と要約だけ）。
//   text: Chatwork 記法の本文 / opts.kind: エラー通知の種別 / opts.summary: エラー通知に載せる短い要約（個人情報を入れない）
async function notifyAdminMyChat(text, opts = {}) {
  const token = process.env.CHATWORK_API_TOKEN;
  const roomId = token ? await resolveAdminMyChatRoomId(token) : null;
  const result = !token ? { ok: false, reason: 'no_token' }
    : !roomId ? { ok: false, reason: 'no_room' }
    : !text ? { ok: false, reason: 'empty_text' }
    : await sendChatworkRoom(roomId, text, { token });
  if (!result.ok) {
    const kind = opts.kind || 'admin_mychat';
    console.warn(`[notif/admin-mychat] Chatwork マイチャットへの送信に失敗 kind=${kind} room=${roomId || '-'} reason=${result.reason}`);
    notifyAutoError({
      source: 'server',
      kind: `chatwork.${kind}_failed`,
      apiPath: `chatwork:room:${roomId || '-'}`,
      message: `管理者の Chatwork マイチャットへ送れませんでした（${result.reason}）。CHATWORK_API_TOKEN / ADMIN_MYCHAT_CHATWORK_ROOM_ID を確認してください。` +
        (opts.summary ? `\n${opts.summary}` : ''),
    }).catch(() => {});
  }
  return result;
}

// Chatwork 投稿失敗時の管理者向けメッセージを組み立てる（バグ報告 #f03ba5cd）。
// 案件ルームへの投稿失敗・代替送信の結果を1行で要約し、notifyAutoError 経由で
// Slack エラーチャンネルに流す。純関数としてテスト可能にするため分離。
function _formatChatworkFailureMessage({ roomId, primary, fallbackRoomId, fallback, creativeId, fileName }) {
  const parts = [
    `Chatwork通知の投稿に失敗しました（ルーム ${roomId} / ${primary?.reason || 'unknown'}）。`,
  ];
  if (fallback?.ok) {
    parts.push(`クライアント側ルーム ${fallbackRoomId} へ代替送信しました。案件のChatworkルームID設定（ルームが正しいか・通知用アカウントがルームに参加しているか）を確認してください。`);
  } else if (fallback) {
    parts.push(`クライアント側ルーム ${fallbackRoomId} への代替送信も失敗（${fallback.reason || 'unknown'}）。ルームID設定と CHATWORK_API_TOKEN を確認してください。`);
  } else {
    parts.push('代替送信先（クライアント側ルーム）はありません。ルームID設定と CHATWORK_API_TOKEN を確認してください。');
  }
  parts.push(`creative=${creativeId || '-'} file=${fileName || '-'}`);
  return parts.join('\n');
}

// Slack 投稿失敗時の可視化メッセージ（バグ報告 #5cf4ce3e）。
// 旧実装は sendSlackChannel の戻り値を誰も見ておらず、チャンネルURLの形式ミスや
// bot 未参加で通知が丸ごと消えても console.warn すら人の目に触れなかった。
// reason ごとに「何を直せばいいか」を書いて Slack のエラーチャンネルへ送る。
function _formatSlackFailureMessage({ channelUrl, primary, fallbackChannelUrl, fallback, creativeId, fileName }) {
  const HINTS = {
    invalid_url: 'チャンネルURLの形式が不正です。Slack でチャンネルを開いて「チャンネル名 → リンクをコピー」した URL（https://<ワークスペース>.slack.com/archives/C... または https://app.slack.com/client/T.../C...）を貼り直してください。',
    no_workspace_token: 'このワークスペースの bot_token が slack_workspaces に登録されていません。設定画面から登録してください。',
    workspace_not_registered: 'URL のワークスペースが slack_workspaces に登録されていません（他社ワークスペースの URL の可能性）。',
    workspace_lookup_failed: 'slack_workspaces の参照に失敗しました（DB接続を確認してください）。',
    not_in_channel: 'bot がチャンネルに参加していません。該当チャンネルで「/invite @haruka_film_notifier」を実行してください。',
    // 非公開チャンネルに bot が入っていないとき、Slack は not_in_channel ではなく channel_not_found を返す
    // （bot からはチャンネルの存在自体が見えないため）。2026-12 に続いた通知失敗 4 件はこれで、案内文から原因が読み取れなかった。
    channel_not_found: 'チャンネルが見つかりません。非公開チャンネルに bot が入っていないときもこの表示になります → そのチャンネルで「/invite @haruka_film_notifier」を実行してください。bot が入っているのに出る場合は、URL が別ワークスペースのもの／チャンネル削除済みの可能性があります。',
  };
  const parts = [
    `Slack通知の投稿に失敗しました（${channelUrl || 'URL未設定'} / ${primary?.reason || 'unknown'}）。`,
  ];
  const hint = HINTS[primary?.reason];
  if (hint) parts.push(hint);
  if (fallback?.ok) {
    parts.push(`クライアント側チャンネル（${fallbackChannelUrl}）へ代替送信しました。案件のSlackチャンネルURL設定を確認してください。`);
  } else if (fallback) {
    parts.push(`クライアント側チャンネル（${fallbackChannelUrl}）への代替送信も失敗（${fallback.reason || 'unknown'}）。`);
  }
  parts.push(`creative=${creativeId || '-'} file=${fileName || '-'}`);
  return parts.join('\n');
}

// =============== Helpers ===============
async function loadUser(userId) {
  if (!userId) return null;
  const { data, error } = await supabase.from('users')
    .select('id, full_name, slack_dm_id, chatwork_dm_id').eq('id', userId).maybeSingle();
  if (error) console.warn('[notif] users select failed:', error.message);
  return data || null;
}

// クリエイティブ詳細モーダルを開くディープリンク URL を生成
// 優先順: APP_URL → RAILWAY_PUBLIC_DOMAIN（Railway が自動付与）。
// バグ報告 #e05aa52b: 本番で APP_URL が未設定だと通知に URL 行が出ず、
// チャットワーク/Slack の通知から該当クリエイティブに飛べないという声が複数。
// Railway は `RAILWAY_PUBLIC_DOMAIN` を自動で env に入れてくれるので、
// APP_URL を明示設定し忘れていてもフォールバックで URL を確実に含める。
function buildAppUrl(pathWithQuery) {
  const path = String(pathWithQuery || '').replace(/^\//, '');
  const explicit = (process.env.APP_URL || '').replace(/\/$/, '');
  if (explicit) return `${explicit}/${path}`;
  const railwayDomain = (process.env.RAILWAY_PUBLIC_DOMAIN || '').replace(/^https?:\/\//, '').replace(/\/$/, '');
  if (railwayDomain) return `https://${railwayDomain}/${path}`;
  return null;
}

function buildCreativeUrl(creativeId) {
  if (!creativeId) return null;
  return buildAppUrl(`haruka.html?creative=${creativeId}`);
}

// Slack 用: ファイル名をクリッカブルなリンクに変換
// Slack の mrkdwn 仕様 `<URL|表示テキスト>` で青いリンクとして表示される
function slackFileLink(fileName, url) {
  if (url) return `<${url}|${fileName}>`;
  return `*${fileName}*`;
}

// 起動時に APP_URL / RAILWAY_PUBLIC_DOMAIN いずれも未設定なら一度だけ警告。
// （URL が含まれない通知は受信者がクリエイティブを特定する手がかりが減るため）
if (!process.env.APP_URL && !process.env.RAILWAY_PUBLIC_DOMAIN) {
  console.warn('[notif] APP_URL / RAILWAY_PUBLIC_DOMAIN いずれも未設定: 通知 URL が含まれません');
}

// 通知本文テンプレート: D/P チェック 系（クライアント確認・納品は別テンプレ）
// kind: 通知の見出し（例: "Dチェック依頼" / "Pチェック修正依頼"）
// emoji: 見出し前のアイコン（既存パターン: 📥 / 🔁）
// project / client: detail.projects / detail.projects.clients
// fileName: クリエイティブのファイル名（プレーン）
// slackName: Slack 用ファイル名（リンク化済み）
// actor: 操作した人（ログインユーザー）。未解決なら null。
// recipient: 受信者（director / producer / 担当者）。未解決なら null。
//            複数受信者を1メッセージにまとめる場合は配列を渡す（カンマ区切りで表示）。
// comment: ステータス遷移時に付与されたコメント。空なら「（コメントなし）」表示。
// creativeUrl: ディープリンク URL。未設定なら URL 行を出さない。
// roleLines: 「担当者: A → B」の代わりに役割ごとの行を出す（納品完了・ADR 055 追補 2026-10-31）。
//            例: ['担当者: 伊東', 'ディレクター: 片山 紗季', 'プロデューサー: 川崎 かおり']
function buildCreativeNotifBody({ kind, emoji, project, client, fileName, slackName, actor, recipient, comment, creativeUrl, roleLines }) {
  const projectLabel = (() => {
    const cn = client?.name ? `【${client.name}】` : '';
    const pn = project?.name || '';
    if (cn || pn) return `${cn}${pn}` || '-';
    return '-';
  })();
  const actorName = actor?.full_name || '不明';
  // recipient は単一ユーザーオブジェクト or 配列を許容
  const recipientName = (() => {
    if (Array.isArray(recipient)) {
      const names = recipient.map(r => r?.full_name).filter(Boolean);
      return names.length ? names.join(', ') : '担当者';
    }
    return recipient?.full_name || '担当者';
  })();
  const fromTo = `${actorName} → ${recipientName}`;
  const commentBlock = (comment && String(comment).trim())
    ? String(comment).trim()
    : '（コメントなし）';

  // Slack 本文（mrkdwn）。ファイル名は <url|name> 形式で青リンク化済み。
  // 見出しを区切り線で挟み、本文項目は装飾なしで1行ずつ並べる（バグ報告 #82b1c20d）。
  // メンション行は呼び出し側が body の前に `${mentions}\n\n` で連結する。
  // URL 行はファイル名リンクとは別に立てる。Slack 上で全角文字混じりのリンクが
  // 切れて見えるケース（モバイル等）でも、平文 URL を1行載せておけばコピペで飛べる。
  // バグ報告 #8d97a0e7「動画への URL もあるとそのまま飛べる」要望対応。
  const SEP = '━━━━━━━━━━━━━━━';
  const slackLines = [
    SEP,
    `${emoji} *${kind}*`,
    SEP,
    '',
    `案件: ${projectLabel}`,
    `ファイル: ${slackName}`,
    ...(Array.isArray(roleLines) && roleLines.length ? roleLines : [`担当者: ${fromTo}`]),
    `コメント: ${commentBlock}`,
  ];
  if (creativeUrl) slackLines.push(`URL: ${creativeUrl}`);
  const slackBody = slackLines.join('\n');

  // Chatwork 本文（[info][title]...[/title]...[/info]）。
  // URL 行は info ブロック内に置く（クリック可能）。
  const cwLines = [
    `[info][title]${emoji} ${kind}[/title]`,
    `案件: ${projectLabel}`,
    `ファイル: ${fileName}`,
    ...(Array.isArray(roleLines) && roleLines.length ? roleLines : [`担当者: ${fromTo}`]),
    `コメント:`,
    commentBlock,
  ];
  if (creativeUrl) cwLines.push(`URL: ${creativeUrl}`);
  cwLines.push('[/info]');
  const cwBody = cwLines.join('\n');

  return { slackBody, cwBody };
}

// 納品完了メッセージの役割別の行（純関数・テスト対象）。
//   担当者: 編集者・デザイナー（director_as_editor 含む）
//   ディレクター: 案件のディレクター ＋ creative_assignments の director
//   プロデューサー: 案件のプロデューサー ＋ creative_assignments の producer
//   ダブルチェック: wcheck 担当（いるときだけ行を出す）
// 同じ人が重複したら 1 回だけ。空なら「（未設定）」。
function buildDeliveryRoleLines({ editors, directors, producers, wchecks }) {
  const names = (users) => {
    const seen = new Set();
    const out = [];
    for (const u of (users || [])) {
      const n = u && (u.full_name || '').trim();
      if (!n || seen.has(u.id || n)) continue;
      seen.add(u.id || n);
      out.push(n);
    }
    return out;
  };
  const line = (label, users) => {
    const ns = names(users);
    return `${label}: ${ns.length ? ns.join(', ') : '（未設定）'}`;
  };
  const lines = [
    line('担当者', editors),
    line('ディレクター', directors),
    line('プロデューサー', producers),
  ];
  const wc = names(wchecks);
  if (wc.length) lines.push(`ダブルチェック: ${wc.join(', ')}`);
  return lines;
}

// クライアント指摘コメントを「①…\n②…」の番号付きリストに整形する。
// 行頭に既に番号や箇条書き記号（①〜⑳ / 1. / 1) / ・ / - / * / ●）が付いている場合は
// 書き手の整形を尊重してそのまま返す（空行だけ除去）。
function formatClientFixList(text) {
  const lines = String(text || '')
    .split(/\r?\n/)
    .map(s => s.trim())
    .filter(Boolean);
  if (lines.length === 0) return null;
  const hasOwnNumbering = lines.some(l => /^([①-⑳]|[0-9０-９]+[.)．）]|[・\-*●])/.test(l));
  if (hasOwnNumbering) return lines.join('\n');
  const CIRCLED = ['①','②','③','④','⑤','⑥','⑦','⑧','⑨','⑩','⑪','⑫','⑬','⑭','⑮','⑯','⑰','⑱','⑲','⑳'];
  return lines.map((l, i) => `${CIRCLED[i] || `(${i + 1})`}${l}`).join('\n');
}

// =============== Status transition logic ===============

// 関係者を解決して通知を送る
async function notifyCreativeStatusChange({ creative, oldStatus, newStatus, comment, actorUserId }) {
  if (!creative || !newStatus || oldStatus === newStatus) return;

  // 関連データ取得（薄く）
  // projects.slack_channel_url / projects.chatwork_room_id が設定されていれば
  // クライアント設定より優先する（案件ごとに通知先を分けたいケース）
  const { data: detail, error: detailErr } = await supabase.from('creatives')
    .select(`
      id, file_name, memo, team_id, client_review_url,
      client_comment, editor_comment,
      project_id, delivered_at,
      teams(id, director_id, producer_id),
      projects(id, name, producer_id, director_id, slack_channel_url, chatwork_room_id, clients(id, name, slack_channel_url, chatwork_room_id)),
      creative_assignments(role, users(id, full_name, slack_dm_id, chatwork_dm_id))
    `).eq('id', creative.id).maybeSingle();
  // SELECT が失敗した場合（スキーマ不一致・RLS違反・接続失敗等）は必ずログを出す。
  // 2026-04-30: projects.slack_channel_url 列欠落で通知が無音失敗していた件への対策。
  if (detailErr) console.warn('[notif] creatives select failed:', detailErr.message);
  if (!detail) return;
  const project = detail.projects;
  const client  = project?.clients;
  // 案件レベル優先 → なければクライアント設定にフォールバック
  const channelUrl = project?.slack_channel_url || client?.slack_channel_url;
  const roomId    = project?.chatwork_room_id || client?.chatwork_room_id;
  // 案件ルームへの投稿が失敗した場合の代替先（バグ報告 #f03ba5cd）。
  // 案件ルームが不正・通知用アカウント未参加だと投稿が黙って失敗し、
  // 関係者に一切届かない事故が起きたため、クライアント側ルームに退避する。
  const fallbackRoomId = (project?.chatwork_room_id && client?.chatwork_room_id
    && String(project.chatwork_room_id) !== String(client.chatwork_room_id))
    ? client.chatwork_room_id : null;
  // 同じ理由で Slack にも代替先を用意する（バグ報告 #5cf4ce3e）。
  // 案件の SlackチャンネルURL が不正／bot 未参加でも、クライアント側チャンネルへ退避する。
  const fallbackChannelUrl = (project?.slack_channel_url && client?.slack_channel_url
    && String(project.slack_channel_url) !== String(client.slack_channel_url))
    ? client.slack_channel_url : null;
  const fileName  = detail.file_name;

  // 担当者の解決
  // role 別に分離:
  //   - editorAssignees:   編集者・デザイナー（製作者側）。修正依頼・納品通知の宛先
  //   - directorAssignees: ディレクター（チェッカー側）。Dチェック依頼の宛先
  //   - producerAssignees: プロデューサー（チェッカー側）。Pチェック依頼の宛先
  // 旧 `assignees` は editorAssignees にエイリアス（製作者側に通知する意図に統一）
  const editorAssignees = (detail.creative_assignments || [])
    .filter(a => ['editor', 'designer', 'director_as_editor'].includes(a.role))
    .map(a => a.users)
    .filter(Boolean);
  const directorAssignees = (detail.creative_assignments || [])
    .filter(a => a.role === 'director')
    .map(a => a.users)
    .filter(Boolean);
  const producerAssignees = (detail.creative_assignments || [])
    .filter(a => a.role === 'producer')
    .map(a => a.users)
    .filter(Boolean);
  // Wチェック担当者（静止画ダブルチェック・ADR 024）。単数想定だが配列で扱う。
  const wcheckAssignees = (detail.creative_assignments || [])
    .filter(a => a.role === 'wcheck')
    .map(a => a.users)
    .filter(Boolean);
  // 互換: 既存コードで `assignees` を参照している箇所は editorAssignees の意図
  const assignees = editorAssignees;
  // 案件レベル優先 → 無ければクリエイティブの team レベルにフォールバック
  // （ユーザーが teams.director_id だけ設定して projects.director_id を設定し忘れる UX 問題への対策）
  const directorId = project?.director_id || detail.teams?.director_id || null;
  const producerId = project?.producer_id || detail.teams?.producer_id || null;
  const director = await loadUser(directorId);
  const producer = await loadUser(producerId);
  const actor    = await loadUser(actorUserId);
  const chatworkPost = roomId
    ? await resolveChatworkPostToken(roomId, actor)
    : { token: null, sender: 'none' };

  // 通知メッセージにクリエイティブ詳細モーダルへのディープリンクを埋め込む
  // （URL クリックで該当クリエイティブを直接開ける）
  const creativeUrl = buildCreativeUrl(detail.id);
  const slackName = slackFileLink(fileName, creativeUrl);
  const cwUrlLine = creativeUrl ? `\nURL: ${creativeUrl}` : '';

  // 共通テンプレ生成ヘルパ（D/P 系で共有）
  const tpl = (kind, emoji, recipient) => buildCreativeNotifBody({
    kind, emoji, project, client, fileName, slackName,
    actor, recipient, comment, creativeUrl,
  });

  // Chatwork 投稿の耐障害ラッパー（バグ報告 #f03ba5cd）。
  //   1) まず通常のルーム（案件 > クライアント）へ投稿
  //   2) 失敗かつ案件・クライアントでルームが異なる場合はクライアント側ルームへ代替送信
  //   3) それでも届かなければ notifyAutoError で Slack エラーチャンネルへ可視化
  //      （旧実装は console.warn のみで、設定ミスに誰も気づけなかった）
  // person を渡した通知（チェック依頼・修正依頼・クライアントチェックに進みました）は、操作した本人の名前で送る。
  //   本人がつないでいない・その部屋に入っていないときはシステムの名前で送り、一番上に「◯◯さんからの連絡です」を足す（ADR 087）。
  //   person: { mention, body, from }。from は表示上の差出人（操作した人と違うことがある）
  const postAs = async (rid, token, text, person) => {
    if (!person?.from) return sendChatworkRoom(rid, text, { token });
    const own = !!actor && person.from.id === actor.id;
    if (own && await sendChatworkAsUser(await actorAccess(), rid, text)) return { ok: true, status: 200, message_id: null };
    // トークンの持ち主が本人なら、もう本人の名前で届くので足さない
    const mine = own && (token !== process.env.CHATWORK_API_TOKEN
      || (actor.chatwork_dm_id && String(actor.chatwork_dm_id).trim() === await systemChatworkAccountId()));
    return sendChatworkRoom(rid, mine ? text : `${person.mention}\n${buildSenderLead(person.from)}${person.body}`, { token });
  };
  let _actorAccess;
  const actorAccess = () => (_actorAccess = _actorAccess || chatworkAccessOf(actor));

  const postChatworkResilient = async (text, person = null) => {
    if (!roomId) return { ok: false, reason: 'no_room' };
    const primary = await postAs(roomId, chatworkPost.token, text, person);
    if (primary.ok) return primary;
    let fallback = null;
    if (fallbackRoomId) {
      const fbToken = await resolveChatworkPostToken(fallbackRoomId, actor);
      fallback = await postAs(fallbackRoomId, fbToken.token, text, person);
    }
    notifyAutoError({
      source: 'server',
      kind: 'chatwork.send_failed',
      apiPath: `chatwork:room:${roomId}`,
      message: _formatChatworkFailureMessage({
        roomId, primary, fallbackRoomId, fallback,
        creativeId: detail.id, fileName,
      }),
    }).catch(() => {});
    return fallback?.ok ? { ...fallback, roomId: fallbackRoomId } : { ...primary, roomId };
  };

  // Slack 投稿の耐障害ラッパー（バグ報告 #5cf4ce3e）。Chatwork 版と同じ3段構え:
  //   1) まず通常のチャンネル（案件 > クライアント）へ投稿
  //   2) 失敗かつ案件・クライアントでチャンネルが異なる場合はクライアント側へ代替送信
  //   3) それでも届かなければ notifyAutoError で Slack エラーチャンネルへ可視化
  //      （旧実装は戻り値を捨てていたため、URL形式ミスで通知ゼロでも誰も気づけなかった）
  const postSlackResilient = async (text) => {
    if (!channelUrl) return { ok: false, reason: 'no_channel' };
    const primary = await sendSlackChannel(channelUrl, text);
    if (primary.ok) return primary;
    let fallback = null;
    if (fallbackChannelUrl) {
      fallback = await sendSlackChannel(fallbackChannelUrl, text);
    }
    notifyAutoError({
      source: 'server',
      kind: 'slack.send_failed',
      apiPath: `slack:channel:${channelUrl}`,
      message: _formatSlackFailureMessage({
        channelUrl, primary, fallbackChannelUrl, fallback,
        creativeId: detail.id, fileName,
      }),
    }).catch(() => {});
    return fallback?.ok ? { ...fallback, channelUrl: fallbackChannelUrl } : { ...primary, channelUrl };
  };

  // 遷移ごとの処理
  // Slack / Chatwork ともに「個人宛通知」として扱うため、
  // 対象ユーザーに DM ID が設定されていない場合はその通知をスキップする。
  // （ID 未設定の人にメンションなし投稿をしても本人は気づかず、
  //   関係ないチームメンバーに通知が飛ぶだけで意味がないため）
  const sendNotif = async (user, slackBody, cwBody) => {
    if (!user) return;
    if (channelUrl && user.slack_dm_id) {
      await postSlackResilient(`<@${user.slack_dm_id}>\n\n${slackBody}`);
    }
    if (roomId && user.chatwork_dm_id) {
      await postChatworkResilient(`[To:${user.chatwork_dm_id}]\n${cwBody}`);
    }
  };

  // 集約版: 複数 user 宛に同じ本文を「1回だけ」投稿する。
  // 重複は id ベースで除外。Slack は <@id> をスペース区切りで連結、
  // Chatwork は [To:id][To:id] を連結（仕様上複数 To 可）。
  // DM ID 未設定者はそのプラットフォームでスキップ（届かない人にメンションしても無音のため）。
  // 戻り値: { reachableSlackCount, reachableCwCount, anyReachable }
  // from（差出人）を渡すと、Chatwork は本人の名前で送る（ADR 087）。渡さなければ今までどおりシステムの名前。
  const sendNotifMulti = async (users, slackBody, cwBody, from = null) => {
    const result = { reachableSlackCount: 0, reachableCwCount: 0, anyReachable: false, slackPost: null, cwPost: null };
    if (!Array.isArray(users) || users.length === 0) return result;
    const seen = new Set();
    const uniq = users.filter(u => {
      if (!u || !u.id || seen.has(u.id)) return false;
      seen.add(u.id);
      return true;
    });
    if (uniq.length === 0) return result;
    if (channelUrl) {
      const slackUsers = uniq.filter(u => u.slack_dm_id);
      result.reachableSlackCount = slackUsers.length;
      if (slackUsers.length) {
        const mentions = slackUsers.map(u => `<@${u.slack_dm_id}>`).join(' ');
        result.slackPost = await postSlackResilient(`${mentions}\n\n${slackBody}`);
      }
    }
    if (roomId) {
      const cwUsers = uniq.filter(u => u.chatwork_dm_id);
      result.reachableCwCount = cwUsers.length;
      if (cwUsers.length) {
        const mentions = cwUsers.map(u => `[To:${u.chatwork_dm_id}]`).join('');
        // 宛先が差出人本人だけなら、本人の名前で送ると自分に通知が来ない。今までどおりシステムの名前で送る
        const person = from && cwUsers.some(u => u.id !== from.id) ? { mention: mentions, body: cwBody, from } : null;
        result.cwPost = await postChatworkResilient(`${mentions}\n${cwBody}`, person);
      }
    }
    result.anyReachable = result.reachableSlackCount > 0 || result.reachableCwCount > 0;
    return result;
  };

  // ディレクター不在時のフォールバック投稿（CR提出時のチャンネルメンション機能）
  // - Slack: <!here> でチャンネル内のオンライン全員に通知
  // - Chatwork: [toall] でルーム全員に通知
  // ディレクターが任命されていない / DM ID 未設定の案件で、誰かが必ず気づける状態にする。
  const sendChannelMention = async (slackBody, cwBody, from = null) => {
    if (channelUrl) {
      await postSlackResilient(`<!here>\n\n${slackBody}`);
    }
    if (roomId) {
      await postChatworkResilient(`[toall]\n${cwBody}`, from ? { mention: '[toall]', body: cwBody, from } : null);
    }
  };

  // 修正依頼系の in-app 通知ヘルパ（Dチェック後修正 / Pチェック後修正 / クライアントチェック後修正 で共通利用）。
  //
  // 背景（バグ報告 #8d97a0e7 対応）:
  //   旧実装は notify_ball_returned (DBトリガー) 任せで、ball_holder_id が単一 UUID なので
  //   複数 editor / 複数 director の場合に 2人目以降が bell 通知を取りこぼしていた。
  //   Dチェック依頼 (1-e) / Pチェック依頼 (2-e) と同じ枠組み (notification_type='creative_status')
  //   で全宛先に明示 INSERT する。
  //
  // recipients: 通知ログを入れるユーザー配列。actor 自身と id 重複は除外。
  const insertModifyRequestInApp = async (kindLabel, recipients, newStatusLabel, senderOverride = null) => {
    try {
      const projectName = project?.name || '';
      const inAppBody = projectName ? `${fileName}（${projectName}）` : fileName;
      const inAppLink = `/creatives/${detail.id}`;
      const filtered = (recipients || []).filter(u => u && u.id && (!actor || u.id !== actor.id));
      const seenIds = new Set();
      const rows = [];
      for (const u of filtered) {
        if (seenIds.has(u.id)) continue;
        seenIds.add(u.id);
        rows.push({
          user_id: u.id,
          notification_type: 'creative_status',
          title: kindLabel,
          body: inAppBody,
          link_url: inAppLink,
          meta: {
            creative_id: detail.id,
            project_id: detail.project_id || null,
            file_name: fileName,
            new_status: newStatusLabel,
          },
          // 表示上の送信者は senderOverride 優先（Wチェック修正依頼ではボール保持者＝Wチェック担当者）。
          // 自分自身への通知抑止は実操作者 actor で別途行う（上の filtered）。
          sender_id: (senderOverride || actor)?.id || null,
        });
      }
      if (rows.length > 0) {
        await createBulkNotifications(rows);
      }
    } catch (e) {
      console.warn(`[notif] in-app ${kindLabel} notify failed:`, e?.message || e);
    }
  };

  // 1) → Dチェック
  //    PR #218 で複数ディレクター（creative_assignments.role='director'）対応。
  //    creative_assignments の role='director' に登録されている全員へ個別 DM 送信。
  //    旧仕様（projects.director_id / teams.director_id の単一ディレクター）は
  //    creative_assignments が空のときのフォールバックとして残す。
  //    全員 DM ID 未設定だった場合のみ、チャンネル/ルームに @here / [toall] で
  //    フォールバック投稿する（CR提出が誰にも届かない事態を防ぐ）。
  //
  //    オプション: NOTIFY_DCHECK_SECRETARY_CC=true のとき、チームの secretary
  //    （users.role='secretary' かつ team_id 一致 かつ is_active=true）にも個別 DM。
  //    重複（ディレクター兼任など）は seen Set で除外。
  // 0) → Wチェック（静止画ダブルチェック・ADR 024）
  //    Wチェック担当者（creative_assignments.role='wcheck'）へ「Wチェックを依頼されました」。
  //    全員 DM 未到達ならチャンネル/ルームにフォールバック。in-app 通知も明示 INSERT。
  if (newStatus === 'Wチェック') {
    const targets = wcheckAssignees.slice();
    const { slackBody, cwBody } = tpl('Wチェック依頼', '📥', targets);
    const sendResult = await sendNotifMulti(targets, slackBody, cwBody, actor);
    if (!sendResult.anyReachable) {
      const { slackBody: fbSlack, cwBody: fbCw } = tpl('Wチェック依頼', '📥', null);
      const note = '\n（Wチェック担当者未設定または DM ID 未登録のため関係者にメンションしています）';
      await sendChannelMention(fbSlack + note, fbCw.replace('[/info]', note + '[/info]'), actor);
    }
    await insertModifyRequestInApp('Wチェック依頼', targets, 'Wチェック');
  }
  else if (newStatus === 'Dチェック') {
    // 1-a) Dチェック宛先: assignments の director を最優先
    //   旧仕様（projects.director_id / teams.director_id）はフォールバック。
    const dCheckTargets = directorAssignees.length > 0
      ? directorAssignees.slice()
      : [director].filter(Boolean);

    // 1-a-2) リバイスからの再提出 (Dチェック後修正 → Dチェック) では、
    //   案件ディレクター (projects.director_id) も必ず宛先に含める。
    //   背景: 「連絡・確認事項」(editor → director) の宛先は案件ディレクター
    //   であるべき (#TBD)。Dチェック assignment が案件D 以外（サブD・秘書 等）
    //   になっているケースで、案件D に編集者からの返信が届かない不具合があった。
    //   重複は sendNotifMulti / notification_logs INSERT 側で id ベース除外される。
    if (oldStatus === 'Dチェック後修正' && director) {
      dCheckTargets.push(director);
    }

    // 1-b) 秘書 CC（ENV フラグで有効化、デフォルト OFF）
    //   ディレクター宛と「同じ1メッセージ」にまとめてTOメンションするため、
    //   先に秘書を取得してから sendNotifMulti で一括送信する。
    if (String(process.env.NOTIFY_DCHECK_SECRETARY_CC || '').toLowerCase() === 'true' && detail.team_id) {
      const { data: secretaries, error: secErr } = await supabase.from('users')
        .select('id, full_name, slack_dm_id, chatwork_dm_id, role, team_id, is_active')
        .eq('team_id', detail.team_id)
        .eq('role', 'secretary')
        .eq('is_active', true);
      if (secErr) console.warn('[notif] secretary select failed:', secErr.message);
      for (const s of (secretaries || [])) {
        if (s) dCheckTargets.push(s);
      }
    }

    // 1-c) 集約版で1メッセージ送信（複数メンションを連結）
    const { slackBody, cwBody } = tpl('Dチェック依頼', '📥', dCheckTargets);
    const sendResult = await sendNotifMulti(dCheckTargets, slackBody, cwBody, actor);

    // 1-d) 全員 DM ID 未設定 → チャンネルフォールバック
    if (!sendResult.anyReachable) {
      const { slackBody: fbSlack, cwBody: fbCw } = tpl('Dチェック依頼', '📥', null);
      const note = '\n（ディレクター未設定または DM ID 未登録のため関係者にメンションしています）';
      const slackFallback = fbSlack + note;
      const cwFallback = fbCw.replace('[/info]', note + '[/info]');
      await sendChannelMention(slackFallback, cwFallback, actor);
    }

    // 1-e) in-app 通知（通知ベル / notification_logs）
    //   背景:
    //     アプリ内通知ベルは notify_ball_returned (DB トリガー) が
    //     creatives.ball_holder_id 列の変化で1件だけ INSERT する仕組み。
    //     ball_holder_id は単一 UUID なので「最初のディレクターだけ」しか
    //     bell 通知を受け取れず、複数ディレクター指定時に2人目以降が
    //     アプリ内通知を取りこぼす不具合があった (#TBD)。
    //   修正:
    //     dCheckTargets 全員に対して明示的に notification_logs を INSERT。
    //     notification_type='creative_status' を使い（クライアントチェック中遷移と同じ枠組み）、
    //     trigger 由来の 'ball_returned' 行とは型が違うので bell 上で重複を意識せずに済む。
    //     actor 自身は除外（操作者は本人なので通知不要）。
    //   冪等性:
    //     Slack/CW DM はメッセージなので冪等は気にしない（同じ操作で2回 PUT すれば
    //     2回投稿されるが、それは正しい挙動）。bell も同様にステータス変更ごとに1件追加で良い。
    try {
      const projectName = project?.name || '';
      const inAppBody = projectName ? `${fileName}（${projectName}）` : fileName;
      const inAppLink = `/creatives/${detail.id}`;
      const recipients = dCheckTargets.filter(u => u && u.id && (!actor || u.id !== actor.id));
      // 同一ユーザー重複を除去（director 兼任 + 秘書 CC 等）
      const seenIds = new Set();
      const rows = [];
      for (const u of recipients) {
        if (seenIds.has(u.id)) continue;
        seenIds.add(u.id);
        rows.push({
          user_id: u.id,
          notification_type: 'creative_status',
          title: 'Dチェック依頼',
          body: inAppBody,
          link_url: inAppLink,
          meta: {
            creative_id: detail.id,
            project_id: detail.project_id || null,
            file_name: fileName,
            new_status: 'Dチェック',
          },
          sender_id: actor?.id || null,
        });
      }
      if (rows.length > 0) {
        await createBulkNotifications(rows);
      }
    } catch (e) {
      // 主処理（Slack/CW DM 送信）を止めないように握りつぶす
      console.warn('[notif] in-app Dチェック notify failed:', e?.message || e);
    }
  }
  // 2) → Pチェック
  //    PR (this PR) で複数プロデューサー（creative_assignments.role='producer'）対応。
  //    Dチェックと同じパターン:
  //      creative_assignments role='producer' に登録されている全員へ個別 DM 送信。
  //      旧仕様（projects.producer_id の単一プロデューサー）は assignments が空のときのフォールバック。
  //      全員 DM ID 未設定だった場合のみ、チャンネル/ルームに @here / [toall] でフォールバック投稿。
  //
  //    オプション: NOTIFY_PCHECK_SECRETARY_CC=true のとき、チームの secretary
  //    （users.role='secretary' かつ team_id 一致 かつ is_active=true）にも個別 DM CC。
  else if (newStatus === 'Pチェック') {
    // 2-a) Pチェック宛先: assignments の producer を最優先、無ければ projects.producer_id にフォールバック
    const pCheckTargets = producerAssignees.length > 0
      ? producerAssignees.slice()
      : [producer].filter(Boolean);

    // 2-b) 秘書 CC（ENV フラグで有効化、デフォルト OFF）— Dチェックと同じパターン
    if (String(process.env.NOTIFY_PCHECK_SECRETARY_CC || '').toLowerCase() === 'true' && detail.team_id) {
      const { data: secretaries, error: secErr } = await supabase.from('users')
        .select('id, full_name, slack_dm_id, chatwork_dm_id, role, team_id, is_active')
        .eq('team_id', detail.team_id)
        .eq('role', 'secretary')
        .eq('is_active', true);
      if (secErr) console.warn('[notif] secretary select failed:', secErr.message);
      for (const s of (secretaries || [])) {
        if (s) pCheckTargets.push(s);
      }
    }

    // 2-c) 集約版で1メッセージ送信
    const { slackBody, cwBody } = tpl('Pチェック依頼', '📥', pCheckTargets);
    const sendResult = await sendNotifMulti(pCheckTargets, slackBody, cwBody, actor);

    // 2-d) 全員 DM ID 未設定 → チャンネルフォールバック
    if (!sendResult.anyReachable) {
      const { slackBody: fbSlack, cwBody: fbCw } = tpl('Pチェック依頼', '📥', null);
      const note = '\n（プロデューサー未設定または DM ID 未登録のため関係者にメンションしています）';
      const slackFallback = fbSlack + note;
      const cwFallback = fbCw.replace('[/info]', note + '[/info]');
      await sendChannelMention(slackFallback, cwFallback, actor);
    }

    // 2-e) in-app 通知（通知ベル / notification_logs）
    //   Dチェック (1-e) と同じ理由: ball_holder_id ベースのトリガーは1人にしか
    //   届かないため、Pチェックでも複数プロデューサー指定時に2人目以降が
    //   アプリ内通知を取りこぼす。明示的に全員へ INSERT する。
    try {
      const projectName = project?.name || '';
      const inAppBody = projectName ? `${fileName}（${projectName}）` : fileName;
      const inAppLink = `/creatives/${detail.id}`;
      const recipients = pCheckTargets.filter(u => u && u.id && (!actor || u.id !== actor.id));
      const seenIds = new Set();
      const rows = [];
      for (const u of recipients) {
        if (seenIds.has(u.id)) continue;
        seenIds.add(u.id);
        rows.push({
          user_id: u.id,
          notification_type: 'creative_status',
          title: 'Pチェック依頼',
          body: inAppBody,
          link_url: inAppLink,
          meta: {
            creative_id: detail.id,
            project_id: detail.project_id || null,
            file_name: fileName,
            new_status: 'Pチェック',
          },
          sender_id: actor?.id || null,
        });
      }
      if (rows.length > 0) {
        await createBulkNotifications(rows);
      }
    } catch (e) {
      console.warn('[notif] in-app Pチェック notify failed:', e?.message || e);
    }
  }
  // 2.5) → Wチェック後修正（Wチェック担当者から制作担当へ差し戻し・ADR 024）
  //    宛先は editorAssignees（制作担当）。Dチェック後修正と同型。
  else if (newStatus === 'Wチェック後修正') {
    const targets = editorAssignees.slice();
    // from（依頼主）は Wチェック担当者＝ボール保持者。admin 等が代行操作しても
    // 「誰のWチェックから差し戻されたか」を示すため、操作者 actor ではなく wcheck 担当者を表示する。
    // 操作者本人が Wチェック担当者ならその人、そうでなければ代表（先頭）を使う。
    const wcheckActor = (actor && wcheckAssignees.some(u => u && u.id === actor.id))
      ? actor
      : (wcheckAssignees[0] || actor);
    const tplW = (recipient) => buildCreativeNotifBody({
      kind: 'Wチェック修正依頼', emoji: '🔁', project, client, fileName, slackName,
      actor: wcheckActor, recipient, comment, creativeUrl,
    });
    const { slackBody, cwBody } = tplW(targets);
    const sendResult = await sendNotifMulti(targets, slackBody, cwBody, wcheckActor);
    if (!sendResult.anyReachable) {
      const { slackBody: fbSlack, cwBody: fbCw } = tplW(null);
      const note = '\n（編集者未設定または DM ID 未登録のため関係者にメンションしています）';
      await sendChannelMention(fbSlack + note, fbCw.replace('[/info]', note + '[/info]'), wcheckActor);
    }
    await insertModifyRequestInApp('Wチェック修正依頼', targets, 'Wチェック後修正', wcheckActor);
  }
  // 3) → Dチェック後修正（ボールが製作者側に戻る）
  //    宛先は editorAssignees（編集者・デザイナー）。ディレクターは除外
  //    （旧 assignees だと director も含まれていて、editor 側に「修正してください」が
  //     届かないバグがあった。PR #?）
  //    バグ報告 #8d97a0e7: editorAssignees 全員 DM 未到達でも、チャンネルに
  //    必ずフォールバック投稿し、in-app 通知も全員に明示 INSERT する。
  else if (newStatus === 'Dチェック後修正') {
    const targets = editorAssignees.slice();
    const { slackBody, cwBody } = tpl('Dチェック修正依頼', '🔁', targets);
    const sendResult = await sendNotifMulti(targets, slackBody, cwBody, actor);

    // 全員 DM ID 未設定 / 担当 editor 不在 → チャンネルフォールバック
    if (!sendResult.anyReachable) {
      const { slackBody: fbSlack, cwBody: fbCw } = tpl('Dチェック修正依頼', '🔁', null);
      const note = '\n（編集者未設定または DM ID 未登録のため関係者にメンションしています）';
      const slackFallback = fbSlack + note;
      const cwFallback = fbCw.replace('[/info]', note + '[/info]');
      await sendChannelMention(slackFallback, cwFallback, actor);
    }

    await insertModifyRequestInApp('Dチェック修正依頼', targets, 'Dチェック後修正');
  }
  // 4) → Pチェック後修正（プロデューサーから戻る → editor + director の両方が修正対象）
  //    多重ディレクター対応: directorAssignees があればそれを使う（無ければ projects.director_id を1人だけ）。
  //    sendNotifMulti は id 重複を内部で除外するので二重メンションにはならない。
  else if (newStatus === 'Pチェック後修正') {
    const directorTargets = directorAssignees.length > 0
      ? directorAssignees
      : [director].filter(Boolean);
    const targets = [...editorAssignees, ...directorTargets];
    const { slackBody, cwBody } = tpl('Pチェック修正依頼', '🔁', targets);
    const sendResult = await sendNotifMulti(targets, slackBody, cwBody, actor);

    // 全員 DM ID 未設定 / 関係者不在 → チャンネルフォールバック
    if (!sendResult.anyReachable) {
      const { slackBody: fbSlack, cwBody: fbCw } = tpl('Pチェック修正依頼', '🔁', null);
      const note = '\n（編集者・ディレクター未設定または DM ID 未登録のため関係者にメンションしています）';
      const slackFallback = fbSlack + note;
      const cwFallback = fbCw.replace('[/info]', note + '[/info]');
      await sendChannelMention(slackFallback, cwFallback, actor);
    }

    await insertModifyRequestInApp('Pチェック修正依頼', targets, 'Pチェック後修正');
  }
  // 4-b) → クライアントチェック後修正（クライアントから戻る → editor + director の両方が修正対象）
  //    Pチェック後修正と同じパターン。クライアントからの戻りも編集者だけでなくディレクター層にも共有が必要。
  //    （旧実装はこの分岐自体が欠落しており Slack/CW DM が一切飛ばないバグだった）
  else if (newStatus === 'クライアントチェック後修正') {
    const directorTargets = directorAssignees.length > 0
      ? directorAssignees
      : [director].filter(Boolean);
    const targets = [...editorAssignees, ...directorTargets];
    const { slackBody, cwBody } = tpl('クライアントチェック後修正依頼', '🔁', targets);
    const sendResult = await sendNotifMulti(targets, slackBody, cwBody, actor);

    // 全員 DM ID 未設定 / 関係者不在 → チャンネルフォールバック
    if (!sendResult.anyReachable) {
      const { slackBody: fbSlack, cwBody: fbCw } = tpl('クライアントチェック後修正依頼', '🔁', null);
      const note = '\n（編集者・ディレクター未設定または DM ID 未登録のため関係者にメンションしています）';
      const slackFallback = fbSlack + note;
      const cwFallback = fbCw.replace('[/info]', note + '[/info]');
      await sendChannelMention(slackFallback, cwFallback, actor);
    }

    await insertModifyRequestInApp('クライアントチェック後修正依頼', targets, 'クライアントチェック後修正');
  }
  // 5) → クライアントチェック中（操作した本人にテンプレ案内）
  //    メンション方式によりチームにも見える形になるが、ミス防止のため第三者レビュー可能な
  //    状態は許容する仕様。
  else if (newStatus === 'クライアントチェック中') {
    if (actor) {
      // 最新バージョンのファイル名を取得（バグ #97cac31d）。
      // creatives.file_name はベース名（version 抜き）で更新されないため、
      // クライアントへ送るメッセージ案では最新の creative_files.generated_name を使う。
      let clientFileName = fileName;
      try {
        const { data: latestFile } = await supabase
          .from('creative_files')
          .select('generated_name')
          .eq('creative_id', detail.id)
          .order('version', { ascending: false })
          .order('uploaded_at', { ascending: false })
          .limit(1)
          .maybeSingle();
        const latestName = latestFile?.generated_name;
        if (latestName) {
          clientFileName = String(latestName).replace(/\.[^.]+$/, '');
        }
      } catch (_) { /* fallback to creatives.file_name */ }
      const clientSlackName = slackFileLink(clientFileName, creativeUrl);

      // クライアント確認版URL: lib/drive-share.js が最新版で自動更新済み（バグ #97cac31d）。
      // 未設定時はプレースホルダ行を出して送信前に手動補完してもらう。
      const reviewUrl = (detail.client_review_url && String(detail.client_review_url).trim()) || null;

      // 新規提出か「クライアント指摘 → 修正後の再提出」かでメッセージ案を出し分ける。
      //   修正版判定: creatives.client_comment に指摘が残っている
      //               （クライアント指摘はこの列にしか書かれないため）
      //               または直前ステータスが「クライアントチェック後修正」。
      //   指摘本文は creatives.client_comment を優先し、空なら直近の
      //   creative_version_history (round_stage='cl_check') snapshot にフォールバック。
      let fixSource = (detail.client_comment && String(detail.client_comment).trim()) || null;
      const isRevision = !!fixSource || oldStatus === 'クライアントチェック後修正';
      if (isRevision && !fixSource) {
        try {
          const { data: clSnap } = await supabase
            .from('creative_version_history')
            .select('client_comment')
            .eq('creative_id', detail.id)
            .eq('round_stage', 'cl_check')
            .order('version_num', { ascending: false })
            .limit(1)
            .maybeSingle();
          fixSource = (clSnap?.client_comment && String(clSnap.client_comment).trim()) || null;
        } catch (_) { /* snapshot 未取得でも修正内容ブロック抜きで続行 */ }
      }
      const fixList = isRevision ? formatClientFixList(fixSource) : null;
      const creatorComment = (detail.editor_comment && String(detail.editor_comment).trim()) || null;

      // メッセージ案本体（Slack は引用「> 」付き、Chatwork は素のまま同文を使う）
      const msgLines = [
        'いつもお世話になっております。',
        '',
        `🔴${clientFileName}`,
        '',
      ];
      if (isRevision) {
        msgLines.push('🔵修正内容');
        msgLines.push(...(fixList ? fixList.split('\n') : ['（指摘コメントが未登録です。修正点をここに記入してください）']));
        msgLines.push('');
      }
      msgLines.push('🔵ダウンロードパス');
      msgLines.push(reviewUrl || '（URL未設定。確認版のシェアリンクをここに追記してください）');
      msgLines.push('');
      msgLines.push('🟠製作者のコメント');
      msgLines.push(...(creatorComment ? creatorComment.split('\n') : ['（未入力。必要に応じて追記、不要なら削除してください）']));
      msgLines.push('');
      msgLines.push('ご確認のほどよろしくお願いいたします。');

      const headerLabel = isRevision
        ? '✅ クライアント確認に進めました（修正版）'
        : '✅ クライアント確認に進めました';
      const slackTpl =
`${headerLabel}
ファイル: ${clientSlackName}

📝 クライアントへ送るメッセージ案（コピペして調整してください）:

${msgLines.map(l => (l ? `> ${l}` : '>')).join('\n')}

⚠️ 送信前に必ず内容を確認してください。`;
      const cwTpl =
`[info][title]${headerLabel}[/title]ファイル: ${clientFileName}${cwUrlLine}

クライアントへ送るメッセージ案:
${msgLines.join('\n')}

※送信前に必ず内容を確認してください。[/info]`;
      await sendNotif(actor, slackTpl, cwTpl);
    }
    // 編集者・デザイナーへの「クライアントチェックに進みました！」お知らせ
    // actor は既にテンプレ案内を受け取っているので重複送信を避ける
    // 統一フォーマット（buildCreativeNotifBody 経由）に揃える（バグ報告 #82b1c20d）。
    const assigneeTargets = editorAssignees.filter(ed => ed && (!actor || ed.id !== actor.id));
    if (assigneeTargets.length > 0) {
      const { slackBody, cwBody } = tpl('クライアントチェックに進みました', '🎉', assigneeTargets);
      await sendNotifMulti(assigneeTargets, slackBody, cwBody, actor);
    }

    // 5-b) in-app 通知（通知ベル / notification_logs）
    // PR #257 で Slack/CW DM は editor/designer/director_as_editor に届くようにしたが、
    // アプリ内通知ベルは tweets 系と DBトリガー notify_ball_returned からしか発火していなかった。
    // クライアントチェック中遷移時は ball_holder_id が NULL（クライアント=非ユーザー）になり
    // notify_ball_returned トリガーは走らないので重複の心配なし。
    //
    // 受信者: editorAssignees（編集者・デザイナー・director_as_editor）。actor 自身は除外。
    // link_url は /creatives/<id> 形式（notification-card.js の activateCard が
    // この形式を openCreativeDetail() に流してモーダル展開する）。
    try {
      const projectName = project?.name || '';
      const inAppBody = projectName ? `${fileName}（${projectName}）` : fileName;
      const inAppLink = `/creatives/${detail.id}`;
      const recipients = editorAssignees.filter(ed => ed && (!actor || ed.id !== actor.id));
      const rows = recipients.map(ed => ({
        user_id: ed.id,
        notification_type: 'creative_status',
        title: 'クライアントチェックに進みました',
        body: inAppBody,
        link_url: inAppLink,
        meta: {
          creative_id: detail.id,
          project_id: detail.project_id || null,
          file_name: fileName,
          new_status: 'クライアントチェック中',
        },
        sender_id: actor?.id || null,
      }));
      if (rows.length > 0) {
        await createBulkNotifications(rows);
      }
    } catch (e) {
      // 主処理（status 更新・Slack/CW 送信）を止めないように握りつぶす
      console.warn('[notif] in-app creative_status notify failed:', e?.message || e);
    }
  }
  // 6) → 納品（クリエイター向けにお祝いメッセージ）
  //    PR #67 で削除されていたが、クリエイターは「クライアントOKが出たかどうか」を
  //    把握する手段がほぼ唯一この通知のため復活。assignees（担当者全員）に送る。
  //    バグ報告 #82b1c20d で統一フォーマットへ揃える。クライアント承認コメントは
  //    buildCreativeNotifBody の comment フィールドにそのまま流し込む。
  else if (newStatus === '納品') {
    // ADR 055: 宛先に担当ディレクター（案件 D ＋ creative_assignments の director）も加える。
    // 納品完了＝その案件の当月カウントが 1 つ進むので、ディレクターにも同じ台帳が届くようにする。
    const deliveryRecipients = [...editorAssignees, ...directorAssignees, director].filter(Boolean);
    // 「担当者: A → B」ではなく役割ごとに明示する（2026-10-31 指示）
    const roleLines = buildDeliveryRoleLines({
      editors: editorAssignees,
      directors: [director, ...directorAssignees],
      producers: [producer, ...producerAssignees],
      wchecks: wcheckAssignees,
    });
    const { slackBody, cwBody } = buildCreativeNotifBody({
      kind: 'クライアントOK！納品完了', emoji: '🎉', project, client, fileName, slackName,
      actor, recipient: deliveryRecipients, comment, creativeUrl, roleLines,
    });

    // ADR 055: 「この案件で今月は何件目か」を積み上げ台帳として本文に追記する。
    // 当月は delivered_at（今回の納品完了日時）の JST 月。手動補正で過去月に入れた場合はその月の台帳になる。
    const ym = ledgerJstYearMonthOf(detail.delivered_at) || ledgerJstYearMonthOf(new Date().toISOString());
    const ledger = await _buildDeliveryLedgerTexts({ projectId: detail.project_id, creativeIds: [detail.id], ym });
    const slackFull = ledger ? `${slackBody}\n\n${ledger.slack}` : slackBody;
    const cwFull = ledger ? _appendInsideChatworkInfo(cwBody, ledger.cw) : cwBody;

    // 担当者・ディレクター全員に1メッセージで通知
    const sent = await sendNotifMulti(deliveryRecipients, slackFull, cwFull);
    // 誰にも DM ID が無いプラットフォームでも、台帳は案件チャンネル／ルームに必ず残す
    // （あとから AI が Slack / Chatwork のログだけで当月件数を追えるようにするのが目的のため）。
    let slackPost = sent.slackPost;
    let cwPost = sent.cwPost;
    if (ledger) {
      if (channelUrl && sent.reachableSlackCount === 0) slackPost = await postSlackResilient(slackFull);
      if (roomId && sent.reachableCwCount === 0) cwPost = await postChatworkResilient(cwFull);
      // ADR 055 追補: どこに・どの message_id で・どの数字を投稿したかを記録（月初の自動突合の手がかり）
      await _recordLedgerPosts({
        projectId: detail.project_id, ledger, kind: 'single', creativeIds: [detail.id],
        slackPost, cwPost, postedBy: actor?.id || null,
      });
    }
  }
}

// ADR 055 追補: 台帳投稿の記録（Slack / Chatwork それぞれ 1 行）。失敗しても通知は止めない。
// slackPost: postSlackResilient / sendSlackChannel の戻り値（ok, ts, channel, channelUrl）
// cwPost:    postChatworkResilient / sendChatworkRoom の戻り値（ok, message_id, roomId）
async function _recordLedgerPosts({ projectId, ledger, kind, creativeIds, slackPost, cwPost, postedBy }) {
  const base = {
    projectId, ym: ledger.ledger.ym, kind, creativeIds,
    seq: kind === 'single' ? (ledger.block.seq ?? null) : null,
    added: kind === 'bulk' ? creativeIds.length : null,
    monthTotal: ledger.ledger.monthTotal, projectTotal: ledger.ledger.projectTotal,
    tag: ledger.block.tag, postedBy,
  };
  if (slackPost?.ok) {
    const parsed = slackPost.channelUrl ? parseSlackChannelUrl(slackPost.channelUrl) : null;
    await recordLedgerPost(supabase, {
      ...base, platform: 'slack',
      channelRef: slackPost.channel || parsed?.channel_id || slackPost.channelUrl || '-',
      messageId: slackPost.ts || null,
    });
  }
  if (cwPost?.ok) {
    await recordLedgerPost(supabase, {
      ...base, platform: 'chatwork',
      channelRef: String(cwPost.roomId || '-'),
      messageId: cwPost.message_id || null,
    });
  }
}

// =============== ADR 055: 納品カウント（積み上げ台帳）ヘルパ ===============

// 当月の案件内 納品台帳を取り、Slack / Chatwork 向け本文を組む。失敗時は null（通知本体は止めない）。
// @param {object} p
// @param {string|null} p.projectId
// @param {string[]} p.creativeIds 今回納品した creative の id（単件なら「⬅ 今回」印）
// @param {string} p.ym 'YYYY-MM'（JST）
// @param {boolean} [p.bulk] 一括納品（月次消込）なら true
async function _buildDeliveryLedgerTexts({ projectId, creativeIds, ym, bulk }) {
  if (!projectId || !ym) return null;
  try {
    const ledger = await loadProjectDeliveryLedger(supabase, { projectId, ym });
    const block = buildDeliveryLedgerBlock({ ledger, projectId, currentIds: creativeIds, bulk: !!bulk });
    return { slack: renderLedgerSlack(block), cw: renderLedgerChatwork(block), block, ledger };
  } catch (e) {
    console.warn('[notif/ledger] failed:', e?.message || e);
    return null;
  }
}

// Chatwork の [info]...[/info] の末尾（[/info] の直前）に本文を差し込む。
// [/info] で終わっていなければ末尾に追記。
function _appendInsideChatworkInfo(cwBody, extra) {
  const body = String(cwBody || '');
  if (body.endsWith('[/info]')) {
    return `${body.slice(0, -'[/info]'.length)}\n\n${extra}\n[/info]`;
  }
  return `${body}\n\n${extra}`;
}

// 一括納品完了（月次消込）で案件ごとに1通だけ、案件チャンネル／ルームへ台帳を投稿する。
// routes/haruka.js の POST /creatives/bulk-deliver から案件ごとに呼ばれる。
// 投稿先は notifyCreativeStatusChange と同じ（案件 > クライアントの slack_channel_url / chatwork_room_id）。
// 担当ディレクターに DM ID があればメンションを付ける。失敗しても throw しない。
// 戻り値: { ledger } （ダイジェスト通知で「当月累計」を出すために返す）／失敗時 { ledger: null }
async function notifyProjectDeliveryLedger({ projectId, creativeIds, actorUserId, ym }) {
  try {
    if (!projectId || !Array.isArray(creativeIds) || creativeIds.length === 0) return { ledger: null };
    const { data: project, error: pErr } = await supabase
      .from('projects')
      .select('id, name, director_id, slack_channel_url, chatwork_room_id, clients(id, name, slack_channel_url, chatwork_room_id)')
      .eq('id', projectId)
      .maybeSingle();
    if (pErr) console.warn('[notif/ledger] projects select failed:', pErr.message);
    if (!project) return { ledger: null };
    const client = project.clients;
    const channelUrl = project.slack_channel_url || client?.slack_channel_url || null;
    const roomId = project.chatwork_room_id || client?.chatwork_room_id || null;

    const built = await _buildDeliveryLedgerTexts({ projectId, creativeIds, ym, bulk: true });
    if (!built) return { ledger: null };
    if (!channelUrl && !roomId) return { ledger: built.ledger };

    const actor = await loadUser(actorUserId);
    const director = await loadUser(project.director_id);
    const projectLabel = `${client?.name ? `【${client.name}】` : ''}${project.name || ''}` || '-';
    const actorName = actor?.full_name || '不明';
    const SEP = '━━━━━━━━━━━━━━━';
    let slackPost = null;
    let cwPost = null;

    if (channelUrl) {
      const mention = director?.slack_dm_id ? `<@${director.slack_dm_id}>\n\n` : '';
      const text = `${mention}${SEP}\n📦 *一括納品完了（月次消込）*\n${SEP}\n\n案件: ${projectLabel}\n実行者: ${actorName}\n\n${built.slack}`;
      slackPost = await sendSlackChannel(channelUrl, text);
      if (!slackPost.ok) console.warn('[notif/ledger] slack push failed:', slackPost.reason);
      else slackPost.channelUrl = channelUrl;
    }
    if (roomId) {
      const mention = director?.chatwork_dm_id ? `[To:${director.chatwork_dm_id}]\n` : '';
      const cwTok = await resolveChatworkPostToken(roomId, actor);
      const text = `${mention}[info][title]📦 一括納品完了（月次消込）[/title]案件: ${projectLabel}\n実行者: ${actorName}\n\n${built.cw}\n[/info]`;
      cwPost = await sendChatworkRoom(roomId, text, { token: cwTok.token });
      if (!cwPost.ok) console.warn('[notif/ledger] chatwork push failed:', cwPost.reason);
      else cwPost.roomId = roomId;
    }
    // ADR 055 追補: 投稿記録
    await _recordLedgerPosts({ projectId, ledger: built, kind: 'bulk', creativeIds, slackPost, cwPost, postedBy: actorUserId || null });
    return { ledger: built.ledger };
  } catch (e) {
    console.warn('[notif/ledger] bulk failed:', e?.message || e);
    return { ledger: null };
  }
}

// =============== 納品完了の取り消し（POST /creatives/:id/delivery-revert） ===============
// 「間違って納品完了にした」を担当 D/P・管理者・PD が戻したときに 1 回だけ呼ばれる。
//   1) 案件チャンネル／ルーム（納品完了通知と同じ投稿先）へ「↩️ 納品取り消し」と、取り消し後の
//      当月台帳（ADR 055）を投稿する。タグは removed=<creative> を持ち、月初の自動突合が
//      「投稿にあるが DB に無い」と誤判定しないようにする。投稿記録（delivery_ledger_posts）も残す。
//      ※ kind 列の CHECK は 'single'|'bulk' のみなので、取り消しは 'single'（seq なし・creative_ids 空）で記録する。
//   2) 通知ベル（1 人 1 通）: 制作担当・下書き請求書から明細が外れた人・管理者（実行者本人は除く）。
// 失敗しても throw しない（取り消し本体は成功扱いのまま）。
//
// @param {object} p
// @param {string} p.projectId
// @param {string} p.creativeId
// @param {string|null} p.fileName
// @param {string|null} p.ym 取り消した納品の JST 月（元の delivered_at の月）。null なら台帳投稿しない
// @param {string|null} p.actorUserId
// @param {string} p.fromStatus
// @param {string} p.toStatus
// @param {string} p.reason
// @param {string[]} [p.assigneeIds] 制作担当（editor / designer 等）の user_id
// @param {Array<{issuer_id, invoice_number}>} [p.draftInvoices] 明細を外した下書き請求書
// 利用者が書いた文字（理由・ファイル名）をチャンネル投稿に載せる前に無害化する。
// Chatwork の [To:] [/info]・Slack の <!channel> などの記法と、突合が読む [HFS-LEDGER] タグの偽装を防ぐ。
function _neutralizeChatText(s) {
  return String(s ?? '')
    .replace(/HFS-LEDGER/gi, 'HFS_LEDGER')
    .replace(/\[/g, '［').replace(/\]/g, '］')
    .replace(/</g, '＜').replace(/>/g, '＞');
}

async function notifyDeliveryReverted({ projectId, creativeId, fileName, ym, actorUserId, actorName: actorNameIn = null, fromStatus, toStatus, reason, assigneeIds = [], draftInvoices = [] }) {
  const result = { ledger: null, notified: 0 };
  try {
    const actor = await loadUser(actorUserId);
    const actorName = actorNameIn || actor?.full_name || '不明';
    let project = null;
    if (projectId) {
      const { data, error } = await supabase
        .from('projects')
        .select('id, name, director_id, slack_channel_url, chatwork_room_id, clients(id, name, slack_channel_url, chatwork_room_id)')
        .eq('id', projectId)
        .maybeSingle();
      if (error) console.warn('[notif/delivery-revert] projects select failed:', error.message);
      project = data || null;
    }
    const client = project?.clients || null;
    const projectLabel = project ? (`${client?.name ? `【${client.name}】` : ''}${project.name || ''}` || '-') : '-';

    // 1) 案件チャンネル／ルームへ取り消しと台帳
    if (project && ym) {
      try {
        const ledger = await loadProjectDeliveryLedger(supabase, { projectId, ym });
        const block = buildDeliveryLedgerBlock({ ledger, projectId, currentIds: [] });
        block.tag = formatLedgerTag({
          projectId, ym, monthTotal: ledger.monthTotal, projectTotal: ledger.projectTotal, removedId: creativeId,
        });
        result.ledger = ledger;
        const channelUrl = project.slack_channel_url || client?.slack_channel_url || null;
        const roomId = project.chatwork_room_id || client?.chatwork_room_id || null;
        const SEP = '━━━━━━━━━━━━━━━';
        const head = `案件: ${projectLabel}\nファイル: ${_neutralizeChatText(fileName || '(ファイル名なし)')}\nステータス: ${fromStatus} → ${toStatus}\n戻した人: ${actorName}\n理由: ${_neutralizeChatText(reason)}`;
        let slackPost = null;
        let cwPost = null;
        if (channelUrl) {
          const text = `${SEP}\n↩️ *納品完了を取り消しました*\n${SEP}\n\n${head}\n\n${renderLedgerSlack(block)}`;
          slackPost = await sendSlackChannel(channelUrl, text);
          if (!slackPost.ok) console.warn('[notif/delivery-revert] slack push failed:', slackPost.reason);
          else slackPost.channelUrl = channelUrl;
        }
        if (roomId) {
          const cwTok = await resolveChatworkPostToken(roomId, actor);
          const text = `[info][title]↩️ 納品完了を取り消しました[/title]${head}\n\n${renderLedgerChatwork(block)}\n[/info]`;
          cwPost = await sendChatworkRoom(roomId, text, { token: cwTok.token });
          if (!cwPost.ok) console.warn('[notif/delivery-revert] chatwork push failed:', cwPost.reason);
          else cwPost.roomId = roomId;
        }
        await _recordLedgerPosts({
          projectId, ledger: { ledger, block: { ...block, seq: null } }, kind: 'single', creativeIds: [],
          slackPost, cwPost, postedBy: actorUserId || null,
        });
      } catch (e) {
        console.warn('[notif/delivery-revert] ledger post failed:', e?.message || e);
      }
    }

    // 2) 通知ベル（1 人 1 通）
    try {
      // 管理者は旧 users.role と user_roles（ADR 003）の両方から拾い、在籍中の人だけに絞る
      const [legacyAdmins, roleAdmins] = await Promise.all([
        supabase.from('users').select('id').eq('role', 'admin').eq('is_active', true),
        supabase.from('user_roles').select('user_id, roles!inner(code)').eq('roles.code', 'admin'),
      ]);
      const adminIds = new Set((legacyAdmins.data || []).map(u => u.id));
      const roleAdminIds = [...new Set((roleAdmins.data || []).map(r => r.user_id).filter(id => id && !adminIds.has(id)))];
      if (roleAdminIds.length) {
        const { data: active } = await supabase.from('users').select('id').in('id', roleAdminIds).eq('is_active', true);
        (active || []).forEach(u => adminIds.add(u.id));
      }
      const staff = [...adminIds].map(id => ({ id }));
      const draftByUser = new Map();
      for (const d of (draftInvoices || [])) {
        if (!d || !d.issuer_id) continue;
        if (!draftByUser.has(d.issuer_id)) draftByUser.set(d.issuer_id, []);
        draftByUser.get(d.issuer_id).push(d.invoice_number || '');
      }
      const ids = new Set([
        ...(assigneeIds || []),
        ...draftByUser.keys(),
        ...((staff || []).map(u => u.id)),
      ].filter(Boolean));
      ids.delete(actorUserId || null);
      const rows = [...ids].map(uid => {
        const nums = draftByUser.get(uid);
        const draftNote = nums && nums.length
          ? `\nあなたの下書き請求書（${nums.filter(Boolean).join('、') || '番号なし'}）からこの制作の明細を外しました。再納品後にもう一度追加してください。`
          : '';
        return {
          user_id: uid,
          notification_type: 'delivery_reverted',
          title: `${actorName}さんが納品完了を取り消しました`,
          body: `${fileName || '(ファイル名なし)'}（${fromStatus} → ${toStatus}）\n理由: ${reason}${draftNote}`,
          link_url: creativeId ? `/creatives/${creativeId}` : null, // 他のクリエイティブ通知と同じ（ベルからその場で詳細を開く）
          meta: { creative_id: creativeId, project_id: projectId || null, from_status: fromStatus, to_status: toStatus },
          sender_id: actorUserId || null,
        };
      });
      if (rows.length) {
        await createBulkNotifications(rows);
        result.notified = rows.length;
      }
    } catch (e) {
      console.warn('[notif/delivery-revert] in-app notify failed:', e?.message || e);
    }
  } catch (e) {
    console.warn('[notif/delivery-revert] failed:', e?.message || e);
  }
  return result;
}

// =============== 一括納品完了（月次消込）のダイジェスト通知 ===============
// routes/haruka.js の POST /creatives/bulk-deliver から全件処理後に1回だけ呼ばれる。
// 件数分 notifyCreativeStatusChange を発火すると Slack/通知ベルがスパム化するため、
// 案件ごとの内訳をまとめた1通のダイジェストにする。
//
// 送信先:
//   - Slack: system_settings.broadcast_slack_channel_url（全体連絡・リマインドと同じ経路）。
//     未設定なら warn のみでスキップ。
//   - in-app（通知ベル / notification_logs）: role が admin / secretary の active ユーザー
//     （実行者本人は除外）。notification_type='bulk_delivered'（CHECK 制約なし・
//     フロント notification-card.js は未知タイプを 🔔 でフォールバック表示する）。
//
// 失敗しても throw しない（呼び出し元の一括納品処理は成功扱いのまま）。
//
// @param {object} p
// @param {{id: string|null, name?: string}|null} p.actor 実行者（id から full_name を解決）
// @param {string} p.batchId 一括処理のバッチID（UUID）
// @param {Array<{projectName: string, clientName: string|null, count: number}>} p.projects 案件別内訳
// @param {number} p.total 納品完了にした合計件数
// @param {string|null} p.deliveredAtLabel 納品完了日（JST の YYYY-MM-DD 表示用ラベル）
async function notifyBulkDelivered({ actor, batchId, projects, total, deliveredAtLabel }) {
  try {
    const actorUser = actor?.id ? await loadUser(actor.id) : null;
    const actorName = actor?.name || actorUser?.full_name || '(不明)';

    const lines = [
      `📦 一括納品完了（月次消込）: 合計 ${total} 件`,
      `実行者: ${actorName}`,
    ];
    if (deliveredAtLabel) lines.push(`納品完了日: ${deliveredAtLabel}（JST）`);
    for (const p of (projects || [])) {
      const clientPart = p?.clientName ? `（${p.clientName}）` : '';
      // ADR 055: 当月（JST）の案件累計も併記（bulk-deliver 側が notifyProjectDeliveryLedger の結果を monthTotal に入れる）
      const monthPart = (p && Number.isFinite(p.monthTotal)) ? `（当月累計 ${p.monthTotal}件）` : '';
      lines.push(`・${p?.projectName || '(案件不明)'}${clientPart}: ${p?.count || 0}件${monthPart}`);
    }
    if (batchId) lines.push(`batch: ${batchId}`);
    const text = lines.join('\n');

    // 1) Slack: 全体連絡チャンネル（broadcast_slack_channel_url）
    try {
      const { data: setting } = await supabase
        .from('system_settings')
        .select('value')
        .eq('key', 'broadcast_slack_channel_url')
        .maybeSingle();
      const slackUrl = setting?.value || null;
      if (slackUrl) {
        const r = await sendSlackChannel(slackUrl, text);
        if (!r.ok) console.warn('[notif/bulk-delivered] slack push failed:', r.reason);
      } else {
        console.warn('[notif/bulk-delivered] broadcast_slack_channel_url 未設定のため Slack 通知スキップ');
      }
    } catch (e) {
      console.warn('[notif/bulk-delivered] slack block failed:', e?.message || e);
    }

    // 2) in-app（通知ベル）: admin / secretary の active ユーザー（実行者本人は除外）
    try {
      const { data: staff } = await supabase
        .from('users')
        .select('id, role, is_active')
        .in('role', ['admin', 'secretary'])
        .eq('is_active', true);
      const recipients = (staff || []).filter(u => u && u.id && u.id !== (actor?.id || null));
      const rows = recipients.map(u => ({
        user_id: u.id,
        notification_type: 'bulk_delivered',
        title: `一括納品完了（${total}件）`,
        body: (projects || []).map(p => `${p?.projectName || '(案件不明)'}: ${p?.count || 0}件`).join(' / '),
        link_url: null,
        meta: {
          batch_id: batchId || null,
          total,
          delivered_at_label: deliveredAtLabel || null,
          projects: projects || [],
        },
        sender_id: actor?.id || null,
      }));
      if (rows.length > 0) await createBulkNotifications(rows);
    } catch (e) {
      console.warn('[notif/bulk-delivered] in-app notify failed:', e?.message || e);
    }
  } catch (e) {
    console.warn('[notif/bulk-delivered] failed:', e?.message || e);
  }
}

// =============== 自動エラー通知 ===============
// PR #188 の手動エラー報告（🐛 FAB）と並行する「自動」通知ヘルパ。
// サーバ側 5xx / uncaughtException / unhandledRejection、
// フロント側 window.onerror / unhandledrejection / fetch 5xx を Slack に流す。
//
// 設計メモ:
// - 送信先は同じ ERROR_REPORT_SLACK_CHANNEL_URL を使う（環境変数を増やさない）
// - 未設定なら no-op（CI / 開発環境で誤発火しない）
// - サーバ内で同一 signature（kind+message先頭+url）は 5 分に 1 回だけ送る
// - Slack 投稿失敗もログのみ（throw しない）
//
// signature ハッシュは crypto を使わず素の文字列で十分（in-memory dedupe 用）。

const _autoErrorLastSentAt = new Map(); // signature -> ms（古いキーは _gcAutoErrorMap で掃除）
const AUTO_ERROR_DEDUP_WINDOW_MS = 5 * 60 * 1000; // 5 分
const AUTO_ERROR_MAP_MAX = 500;

function _gcAutoErrorMap() {
  if (_autoErrorLastSentAt.size <= AUTO_ERROR_MAP_MAX) return;
  // 単純に古い 1/3 を消す（厳密な LRU は不要）
  const cutoff = Date.now() - AUTO_ERROR_DEDUP_WINDOW_MS;
  for (const [k, v] of _autoErrorLastSentAt) {
    if (v < cutoff) _autoErrorLastSentAt.delete(k);
    if (_autoErrorLastSentAt.size <= AUTO_ERROR_MAP_MAX * 0.7) break;
  }
}

// Slack 通知の dedupe signature。message / apiPath に含まれる UUID や
// 数値 ID を `:id` に正規化してから比較することで、同じ原因のエラーが
// 「リソース ID 違いで N 通来る」現象を防ぐ。
// 例: PR #338 デプロイ前に `column users_1.name does not exist` が
// 5 本の line_id 分 Slack に流れた事故 (#TBD) の再発防止。
function _normalizeIdsInPath(s) {
  if (!s) return s;
  return String(s)
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, ':id')
    .replace(/\/\d{3,}(?=\/|$|\?)/g, '/:id');
}
function _autoErrorSignature({ kind, message, url, apiPath }) {
  const k = String(kind || '').slice(0, 64);
  const m = _normalizeIdsInPath(String(message || '')).slice(0, 200);
  const u = String(url || '').slice(0, 200);
  const a = _normalizeIdsInPath(String(apiPath || '')).slice(0, 200);
  return `${k}::${m}::${a}::${u}`;
}

// 古いクライアント（リロードせず数日タブを開きっぱなし等）からの自動エラーは
// 「既にデプロイ済みの修正で直っているコード由来」の可能性が高く、Slack を誤報で埋める。
// （例: PR #710 で動画を Drive 直リンク化 → PR #724 で直リンク失敗の通知抑制を追加。
//   その狭間でロードした端末は #724 を持たず、直リンク失敗を毎回通知してしまう）
// クライアントが保存した build (`__clientBuild`) とサーバー build が食い違っていれば「古い」と判定する。
//
// 比較は前方一致で行う。BUILD_ID は server.js で 12 桁に slice されるが、
// /auto-error ルートの serverBuild は env のフル SHA(40桁)を渡すため長さが異なる。
// どちらかがもう一方の prefix なら同一コミットとみなす（長さ違いでの誤抑制を防ぐ）。
function _isStaleClientBuild(clientBuild, serverBuild) {
  const c = String(clientBuild || '').trim().toLowerCase();
  const s = String(serverBuild || '').trim().toLowerCase();
  // どちらか欠落していれば判定不能 → 抑制しない（通知する側に倒す）
  if (!c || !s) return false;
  const n = Math.min(c.length, s.length);
  if (n < 7) return false; // 短すぎて信頼できない値は判定しない
  return c.slice(0, n) !== s.slice(0, n);
}

// 古いクライアント由来として「コード起因のクライアントエラー」だけを抑制対象にする。
// fetch-5xx は現行サーバーの挙動を映すため build が古くても通知価値がある＝抑制しない。
const _STALE_SUPPRESSIBLE_KINDS = new Set(['resource.error', 'window.onerror', 'unhandledrejection']);

// 「Script error.」だけが届き、そのページに別オリジンの <script> が 1 つも載っていない通知は Slack に流さない。
// 当方が <script> で読むものはすべて同一オリジン（#1166 / #1169 で外部 CDN はゼロ）なので、この形で届くのは
// ブラウザの拡張機能・翻訳・パスワード管理などが外から差し込んだスクリプトの例外で、ファイル名も行番号も来ず直しようがない
// （#1169 以降の 2026-10-26 / 11-13 / 11-28 の 3 件はどれも Safari・別オリジン script なし・build 一致）。
// 別オリジンの <script> が 1 つでも載っていれば、当方の読み込み方が原因の可能性があるので従来どおり通知する。
// 判定材料（trace）が無いときも通知する側に倒す。
function _isUnactionableScriptError(payload) {
  const p = payload || {};
  if (p.source === 'server' || String(p.kind || '') !== 'window.onerror') return false;
  if (p.filename || p.stack) return false;
  if (!/^script error\.?$/i.test(String(p.message || '').trim())) return false;
  const trace = p.trace;
  if (!trace || typeof trace !== 'object' || trace.opaqueCrossOriginError !== true) return false;
  return !(Array.isArray(trace.crossOriginScripts) && trace.crossOriginScripts.length);
}

function _truncate(s, max) {
  if (s == null) return '';
  s = String(s);
  return s.length > max ? s.slice(0, max) + '…(truncated)' : s;
}

function _formatAutoErrorText(payload) {
  const {
    source, kind, message, stack, url, userAgent,
    statusCode, apiPath, userEmail, ts,
    filename, lineno, colno, trace, serverBuild, clientBuild, breadcrumbs,
  } = payload || {};
  const lines = [];
  const head = source === 'server' ? '🚨 サーバーエラー（自動）' : '⚠️ フロントエラー（自動）';
  lines.push(`${head}`);
  lines.push(`*種別*: \`${kind || 'unknown'}\``);
  if (statusCode) lines.push(`*Status*: ${statusCode}`);
  if (apiPath) lines.push(`*API*: \`${_truncate(apiPath, 200)}\``);
  if (url) lines.push(`*URL*: ${_truncate(url, 300)}`);
  if (filename) {
    // lineno/colno は 0 が有効値の可能性があるため、null/'' のみ除外（false 系を一律弾かない）
    const loc = [filename, lineno != null ? lineno : null, colno != null ? colno : null]
      .filter(v => v !== null && v !== '').join(':');
    lines.push(`*発生箇所*: \`${_truncate(loc, 500)}\``);
  }
  if (userEmail) lines.push(`*ユーザー*: ${_truncate(userEmail, 100)}`);
  if (userAgent) lines.push(`*UA*: ${_truncate(userAgent, 200)}`);
  // ビルド情報（クライアント / サーバー両方を併記。差異があればバージョンずれを即座に判別できる）
  if (serverBuild) lines.push(`*Server Build*: \`${_truncate(serverBuild, 80)}\``);
  if (clientBuild) lines.push(`*Client Build*: \`${_truncate(clientBuild, 80)}\``);
  const tsDate = ts ? new Date(ts) : new Date();
  const jstStr = tsDate.toLocaleString('ja-JP', {
    timeZone: 'Asia/Tokyo',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hour12: false,
  });
  lines.push(`*発生時刻*: ${jstStr} JST`);
  // 原因特定トレース: フロントが収集した実行環境情報（navigation timing / viewport / lastScript 等）
  if (trace && typeof trace === 'object') {
    const nav = trace.navigation || {};
    const lastScript = trace.lastScript || {};
    const vp = trace.viewport || {};
    const ps = trace.pageshow || {};
    const em = trace.errorMeta || {};
    const rt = trace.resourceTarget || {};
    const traceLines = [
      `readyState=${trace.readyState || '-'}`,
      `visibility=${trace.visibilityState || '-'}`,
      `online=${trace.online}`,
      `viewport=${vp.w || '-'}x${vp.h || '-'}@${vp.dpr || '-'}`,
      `scriptCount=${trace.scriptCount || '-'}`,
      `lastScript=${lastScript.src || '-'}`,
      `navType=${nav.type || '-'}`,
      `pageshow.persisted=${ps.persisted ?? '-'}`,
      `msSincePageshow=${ps.msSincePageshow ?? '-'}`,
      `transfer=${nav.transferSize || 0}`,
      `encoded=${nav.encodedBodySize || 0}`,
      `decoded=${nav.decodedBodySize || 0}`,
      `responseStatus=${nav.responseStatus || '-'}`,
      `responseEnd=${nav.responseEnd || '-'}`,
      `domInteractive=${nav.domInteractive || '-'}`,
      `domComplete=${nav.domComplete || '-'}`,
    ];
    // 自前プロパティ判定にしないと、素の `em.toString` は Object.prototype.toString
    // (native function) が常に truthy で、resource.error 等 errorMeta 無しケースでも
    // "function toString() { [native code] }" を吐く（PR #332 デプロイ後に観測）。
    const emHas = (k) => em && Object.prototype.hasOwnProperty.call(em, k);
    if (emHas('name') || emHas('toString') || emHas('messageProp')) {
      traceLines.push(
        `error.name=${em.name || '-'}`,
        `error.toString=${(emHas('toString') ? em.toString : null) || '-'}`,
        `error.messageProp=${em.messageProp || '-'}`,
      );
    }
    if (rt && (rt.tagName || rt.src || rt.href)) {
      traceLines.push(
        `resource.tag=<${rt.tagName || '?'}>`,
        `resource.src=${rt.src || rt.href || rt.currentSrc || '-'}`,
        `resource.id=${rt.id || '-'}`,
        `resource.crossOrigin=${rt.crossOrigin || '-'}`,
      );
      // 素材広場 / クリエイティブ詳細などの <video> プレビュー専用情報
      // msHandlePreviewError が previewProbe (Range fetch の status/contentType/body) と
      // mediaErrorCode (MEDIA_ERR_* 1=ABORT/2=NETWORK/3=DECODE/4=SRC_NOT_SUPPORTED) を渡す。
      // これがないと「200 OK で 2MB 落ちてきたのに <video> が error」のように
      // ネットワーク失敗かブラウザ側のデコード失敗（faststart 未処理 / HEVC 等）か切り分け不能になる。
      if (rt.fileId) traceLines.push(`resource.fileId=${rt.fileId}`);
      if (rt.mediaErrorCode != null) {
        const MEDIA_ERR = { 1: 'ABORTED', 2: 'NETWORK', 3: 'DECODE', 4: 'SRC_NOT_SUPPORTED' };
        traceLines.push(`media.errorCode=${rt.mediaErrorCode} (${MEDIA_ERR[rt.mediaErrorCode] || '?'})`);
      }
      if (rt.previewProbe && typeof rt.previewProbe === 'object') {
        const pp = rt.previewProbe;
        traceLines.push(
          `probe.status=${pp.status ?? '-'}`,
          `probe.contentType=${pp.contentType || '-'}`,
        );
        if (pp.fetchError) traceLines.push(`probe.fetchError=${pp.fetchError}`);
        if (pp.body) traceLines.push(`probe.body=${String(pp.body).slice(0, 200)}`);
      }
    }
    lines.push('*原因特定トレース*:');
    lines.push('```' + _truncate(traceLines.join('\n'), 1800) + '```');

    // 「Script error.」= 別オリジンのスクリプト内例外をブラウザが伏せたケース。
    // filename も stack も来ないので、代わりに読み込まれていた別オリジン <script> を並べる。
    // crossOrigin=- が付いているものが「伏せられる読み込み方」の犯人候補。
    if (trace.opaqueCrossOriginError || (Array.isArray(trace.crossOriginScripts) && trace.crossOriginScripts.length)) {
      const xoLines = [];
      if (trace.opaqueCrossOriginError) {
        xoLines.push('※ 別オリジンscript内の例外のため、ブラウザが詳細を伏せています（crossorigin属性なし or 第三者注入）');
      }
      for (const x of (trace.crossOriginScripts || [])) {
        xoLines.push(`crossOrigin=${x.crossOrigin || '-'} type=${x.type || '-'} ${x.src || '-'}`);
      }
      lines.push('*別オリジンscript*:');
      lines.push('```' + _truncate(xoLines.join('\n'), 1500) + '```');
    }

    // ソーススナップショット: window.onerror が報告した lineno/colno の実際の中身。
    // 「2433:84 が </div> に見える」系の謎エラーを実体で特定するための切り札。
    if (trace.sourceSnippet && typeof trace.sourceSnippet === 'object') {
      const ss = trace.sourceSnippet;
      const ssLines = [
        `totalLines=${ss.totalLines || '-'}`,
        `lineLen=${ss.lineLen || '-'}`,
        `col=${ss.col || '-'}`,
        `prevLine: ${ss.prevLine || ''}`,
        `THIS:     ${ss.excerpt || ''}`,
        `nextLine: ${ss.nextLine || ''}`,
      ];
      lines.push('*該当行スナップショット*:');
      lines.push('```' + _truncate(ssLines.join('\n'), 1500) + '```');
    }
  }
  // breadcrumbs: ユーザーの直前行動（最大 8 件、新→古の順で表示）
  if (Array.isArray(breadcrumbs) && breadcrumbs.length) {
    const crumbLines = breadcrumbs.slice().reverse().map(b => {
      try {
        const dt = b && b.ts ? new Date(b.ts).toLocaleTimeString('ja-JP', { timeZone: 'Asia/Tokyo', hour12: false }) : '-';
        const type = String(b && b.type || '-').slice(0, 30);
        let data = '';
        if (b && b.data != null) {
          data = typeof b.data === 'string' ? b.data : JSON.stringify(b.data);
        }
        return `${dt} ${type}: ${data}`.slice(0, 240);
      } catch (_) { return '-'; }
    });
    lines.push('*直前の行動（新→古）*:');
    lines.push('```' + _truncate(crumbLines.join('\n'), 1800) + '```');
  }
  lines.push('');
  lines.push('*メッセージ*:');
  lines.push('```' + _truncate(message, 1500) + '```');
  if (stack) {
    lines.push('*スタック*:');
    lines.push('```' + _truncate(stack, 2000) + '```');
  }
  return lines.join('\n');
}

// 自動エラー通知の本体。例外が起きても上位に投げない（uncaughtException 内から呼ばれるため）。
// 戻り値:
//   { ok: true }                          送信成功
//   { ok: true, skipped: 'no-channel' }   ENV 未設定（no-op）
//   { ok: true, skipped: 'rate-limited' } 同一シグネチャ抑制
//   { ok: true, skipped: 'stale-client' } 古いクライアント由来のコードエラー抑制
//   { ok: true, skipped: 'opaque-script-error' } 外から差し込まれたスクリプトの「Script error.」抑制
//   { ok: false, reason: '...' }          Slack 失敗
async function notifyAutoError(payload) {
  try {
    const channelUrl = process.env.ERROR_REPORT_SLACK_CHANNEL_URL;
    if (!channelUrl) return { ok: true, skipped: 'no-channel' };

    // 古いクライアント由来のコードエラーは Slack 通知を抑制（誤報削減）。
    // サーバー発エラー(source==='server')と fetch-5xx は build に依らず通知価値があるため対象外。
    const p = payload || {};
    if (p.source !== 'server'
        && _STALE_SUPPRESSIBLE_KINDS.has(String(p.kind || ''))
        && _isStaleClientBuild(p.clientBuild, p.serverBuild)) {
      try {
        console.warn(`[notif/auto-error] suppressed stale-client error: kind=${p.kind} client=${p.clientBuild} server=${String(p.serverBuild || '').slice(0, 12)}`);
      } catch (_) {}
      return { ok: true, skipped: 'stale-client' };
    }

    // 拡張機能などが差し込んだスクリプトの「Script error.」は直しようがないので流さない（ログには残す）
    if (_isUnactionableScriptError(p)) {
      try {
        console.warn(`[notif/auto-error] suppressed opaque script error (no cross-origin <script> on page): url=${p.url || '-'} ua=${String(p.userAgent || '-').slice(0, 120)}`);
      } catch (_) {}
      return { ok: true, skipped: 'opaque-script-error' };
    }

    const sig = _autoErrorSignature(payload || {});
    const now = Date.now();
    const last = _autoErrorLastSentAt.get(sig) || 0;
    if (now - last < AUTO_ERROR_DEDUP_WINDOW_MS) {
      return { ok: true, skipped: 'rate-limited' };
    }
    // 送信前に予約（並行 throw でも 1 回しか送らないように）
    _autoErrorLastSentAt.set(sig, now);
    _gcAutoErrorMap();

    const text = _formatAutoErrorText({ ...payload, ts: payload?.ts || new Date().toISOString() });
    const result = await sendSlackChannel(channelUrl, text);
    if (!result?.ok) {
      console.warn('[notif/auto-error] slack send failed:', result?.reason);
      return { ok: false, reason: result?.reason || 'unknown' };
    }
    return { ok: true };
  } catch (e) {
    // notify 自体の失敗で uncaughtException ループに入らないよう、必ず握りつぶす
    try { console.warn('[notif/auto-error] internal error:', e?.message || e); } catch (_) {}
    return { ok: false, reason: 'internal' };
  }
}

module.exports = {
  notifyCreativeStatusChange,
  buildSenderLead,               // ADR 087
  notifyBulkDelivered,
  // ADR 055: 納品カウント（積み上げ台帳）
  notifyProjectDeliveryLedger,
  notifyDeliveryReverted,
  _appendInsideChatworkInfo,     // テスト用
  resolveSlackWorkspace,         // ADR 055 追補: 月初の自動突合が Slack 履歴を読むのに使う
  parseSlackChannelUrl,
  sendSlackChannel,
  sendSlackChannelWithFile,
  sendSlackWebhook,
  sendSlackDm,
  sendSlackDmAsUser,
  sendChatworkRoom,
  // テスト・他モジュールから再利用可能にするためエクスポート
  buildCreativeNotifBody,
  buildDeliveryRoleLines,        // 納品完了の役割別の行（テスト用）
  buildCreativeUrl,
  buildAppUrl,
  // バグ報告の新規登録 → 管理者 Chatwork マイチャットへ一報
  notifyBugReportCreated,
  notifyAdminMyChat,
  resolveChatworkMyRoomId,
  resolveChatworkMyAccountId,
  resolveAdminMyChatRoomId,
  _formatBugReportCreatedText,   // テスト用
  // 単価の承認待ち → 管理者 Chatwork マイチャットへ一報（ADR 037 追補）
  notifyPricingPendingMyChat,
  _formatPricingPendingText,     // テスト用
  // 自動エラー通知（PR ?: routes と server.js の両方から呼ぶ）
  notifyAutoError,
  _formatAutoErrorText,         // テスト用
  _autoErrorSignature,          // テスト用
  _isStaleClientBuild,          // テスト用
  _isUnactionableScriptError,   // テスト用
  _formatChatworkFailureMessage, // テスト用
  _formatSlackFailureMessage,    // テスト用
};
