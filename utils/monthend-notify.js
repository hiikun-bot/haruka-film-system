// utils/monthend-notify.js — 月末の請求が後手に回らないための知らせ（ADR 059）
// =============================================================
// 純関数のみ（DB・外部 API 非依存。jest で直接テストする）。
// 読み出しは utils/monthend-notify-source.js、送信は workers/monthend-notifier.js が担う。
//
//   A. メンバーへの「請求書の提出」の知らせ（締め日 25 日・20 / 24 / 25 日）
//   B. 担当ディレクター／プロデューサーへの「月の途中の点検」（20 日）
//
//   parseConfig(map)                  system_settings の値 → 設定（既定は A も B も OFF）
//   monthSchedule(year, month, cfg)   その月の送る日（土日祝は直前の平日に寄せる）
//   planForDate(todayYmd, cfg)        今日は何を送る日か
//   selectInvoiceTargets(...)         A の対象者（請求書エディタの候補と同じ基準）
//   selectMidmonthTargets(...)        B の対象者と担当案件ごとの件数
//   buildInvoiceReminder(...) / buildAdminUnsubmittedSummary(...) / buildMidmonthCheck(...)  文面
//
// ⚠️ 時刻ルール: 日付はすべて JST の 'YYYY-MM-DD' 文字列で受け渡す。曜日・日数差は UTC 正午で計算し、
//   サーバーのローカル時刻に依存しない（TZ=UTC / TZ=Asia/Tokyo の両方で同じ結果。tests/utils/monthend-notify.test.js）。
// ⚠️ 金額・単価は文面にも戻り値にも入れない（件数・時間数・状態だけ）。
// =============================================================

const { isJapanHoliday } = require('../lib/japanese-holidays');
const { resolveManagerIds } = require('./overdue-notify');
const IE = require('./invoice-editor');
const { isMemberInvoice } = require('./invoice-type');

const SETTING_KEYS = {
  invoiceEnabled: 'monthend_notify_invoice_enabled',     // A のスイッチ（'true' で ON・既定 OFF）
  midmonthEnabled: 'monthend_notify_midmonth_enabled',   // B のスイッチ（'true' で ON・既定 OFF）
  invoiceDays: 'monthend_notify_invoice_days',           // A を送る日（'20,24,25'）
  deadlineDay: 'monthend_notify_invoice_deadline_day',   // 締め日（'25'）
  midmonthDay: 'monthend_notify_midmonth_day',           // B を送る日（'20'）
  invoiceLastRun: 'monthend_notify_invoice_last_run',    // A を送り終えた日（JST 'YYYY-MM-DD'・二重送信の防止）
  midmonthLastRun: 'monthend_notify_midmonth_last_run',  // B を送り終えた日
  adminLastRun: 'monthend_notify_admin_last_run',        // 締め日の未提出一覧を管理者へ送った日
};
const CONFIG_KEYS = [
  SETTING_KEYS.invoiceEnabled, SETTING_KEYS.midmonthEnabled,
  SETTING_KEYS.invoiceDays, SETTING_KEYS.deadlineDay, SETTING_KEYS.midmonthDay,
];

const DEFAULT_INVOICE_DAYS = [20, 24, 25];
const DEFAULT_DEADLINE_DAY = 25;
const DEFAULT_MIDMONTH_DAY = 20;
// 設定できる日の範囲。10 日より前だと「直前の平日」が前の月へはみ出しうる（年始など）。29 日以降は無い月がある
const DAY_MIN = 10;
const DAY_MAX = 28;

const TYPE_INVOICE = 'invoice_submit_reminder'; // 通知ベルの種別（A）
const TYPE_MIDMONTH = 'midmonth_check';         // 通知ベルの種別（B）

const STATUS_DELIVERED = '納品';
const CLIENT_ENDED = 'クライアント取引終了';
const MAX_PROJECTS_IN_MESSAGE = 20;
const WEEKDAYS_JA = ['日', '月', '火', '水', '木', '金', '土'];
// 請求書の「まだ提出していない」状態（これ以外＝提出済み・承認済みなど）
const OPEN_INVOICE_STATUSES = ['draft', 'rejected'];

// ---------- 設定 ----------

function parseBool(v) {
  return ['true', '1', 'on', 'yes'].includes(String(v == null ? '' : v).trim().toLowerCase());
}

function parseDay(v, fallback) {
  const s = String(v == null ? '' : v).trim();
  if (!/^\d{1,2}$/.test(s)) return fallback;
  const n = parseInt(s, 10);
  return (n >= DAY_MIN && n <= DAY_MAX) ? n : fallback;
}

function parseDays(v, fallback) {
  const out = [];
  for (const part of String(v == null ? '' : v).split(/[\s,、・]+/)) {
    const n = parseDay(part, null);
    if (n != null && !out.includes(n)) out.push(n);
  }
  return out.length ? out.sort((a, b) => a - b) : fallback.slice();
}

/**
 * system_settings の { key: value } → 設定。読めない値は既定に戻す。スイッチは明示的に 'true' のときだけ ON。
 * A を送る日は「締め日より後の日」を捨て、締め日そのものは必ず含める。
 */
function parseConfig(map) {
  const m = map || {};
  const deadlineDay = parseDay(m[SETTING_KEYS.deadlineDay], DEFAULT_DEADLINE_DAY);
  const days = parseDays(m[SETTING_KEYS.invoiceDays], DEFAULT_INVOICE_DAYS).filter(d => d <= deadlineDay);
  if (!days.includes(deadlineDay)) days.push(deadlineDay);
  return {
    invoiceEnabled: parseBool(m[SETTING_KEYS.invoiceEnabled]),
    midmonthEnabled: parseBool(m[SETTING_KEYS.midmonthEnabled]),
    invoiceDays: days.sort((a, b) => a - b),
    deadlineDay,
    midmonthDay: parseDay(m[SETTING_KEYS.midmonthDay], DEFAULT_MIDMONTH_DAY),
  };
}

// ---------- 日付（JST の 'YYYY-MM-DD'・TZ 非依存） ----------

function pad2(n) { return String(n).padStart(2, '0'); }

function isYmd(v) { return /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')); }

function ymdToMs(ymd) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(ymd || ''));
  return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12) : null;
}

function addDaysYmd(ymd, n) {
  const d = new Date(ymdToMs(ymd) + n * 86400000);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

function diffDays(fromYmd, toYmd) {
  return Math.round((ymdToMs(toYmd) - ymdToMs(fromYmd)) / 86400000);
}

/** 土日・祝日でなければ true */
function isBusinessYmd(ymd) {
  const wd = new Date(ymdToMs(ymd)).getUTCDay();
  return wd !== 0 && wd !== 6 && !isJapanHoliday(ymd);
}

/** その日が土日祝なら直前の平日、平日ならその日 */
function businessDayOnOrBefore(ymd) {
  let d = ymd;
  for (let i = 0; i < 14 && !isBusinessYmd(d); i++) d = addDaysYmd(d, -1);
  return d;
}

/** '2026-12-25' → '12/25(金)' */
function formatMdW(ymd) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(ymd || ''));
  if (!m) return String(ymd || '');
  return `${Number(m[2])}/${Number(m[3])}(${WEEKDAYS_JA[new Date(ymdToMs(ymd)).getUTCDay()]})`;
}

function formatMd(ymd) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(ymd || ''));
  return m ? `${Number(m[2])}/${Number(m[3])}` : String(ymd || '');
}

/**
 * その月の送る日。設定の日（20 / 24 / 25）が土日祝なら直前の平日に寄せ、同じ日に重なったら 1 回にまとめる。
 * 締め日そのもの（deadlineYmd）は暦どおり（25 日が土曜でも 25 日）。最後のお知らせ・管理者への一覧は
 * 締め日以前の最後の平日（finalSendYmd）に送る。
 * @returns {{ ym, invoiceSendDates: string[], deadlineYmd: string, finalSendYmd: string, midmonthYmd: string }}
 */
function monthSchedule(year, month, config) {
  const ym = `${year}-${pad2(month)}`;
  const eff = (day) => businessDayOnOrBefore(`${ym}-${pad2(day)}`);
  const deadlineYmd = `${ym}-${pad2(config.deadlineDay)}`;
  const finalSendYmd = eff(config.deadlineDay);
  const invoiceSendDates = [...new Set([...config.invoiceDays.map(eff), finalSendYmd])].sort();
  return { ym, invoiceSendDates, deadlineYmd, finalSendYmd, midmonthYmd: eff(config.midmonthDay) };
}

/**
 * 今日（JST）は何を送る日か。スイッチの ON/OFF は見ない（呼び出し側で見る）。
 * invoice.isFinalDay … 締め日以前の最後の平日（＝管理者へ未提出の一覧を送る日）
 * @returns {{ ym, year, month, deadlineYmd, daysLeft, schedule, invoice: { send: boolean, isFinalDay: boolean }, midmonth: { send: boolean } }}
 */
function planForDate(todayYmd, config) {
  const year = Number(String(todayYmd).slice(0, 4));
  const month = Number(String(todayYmd).slice(5, 7));
  const s = monthSchedule(year, month, config);
  return {
    ym: s.ym, year, month,
    deadlineYmd: s.deadlineYmd,
    daysLeft: diffDays(todayYmd, s.deadlineYmd),
    schedule: s,
    invoice: { send: s.invoiceSendDates.includes(todayYmd), isFinalDay: todayYmd === s.finalSendYmd },
    midmonth: { send: todayYmd === s.midmonthYmd },
  };
}

// ---------- 名前 ----------

/** 「ニックネーム（名前）」（全画面共通の表示の標準。敬称は付けない） */
function displayName(u) {
  const nick = String((u && u.nickname) || '').trim();
  const full = String((u && u.full_name) || '').trim();
  if (nick && full && nick !== full) return `${nick}（${full}）`;
  return nick || full || '(名前なし)';
}

// ---------- A: 請求書の提出の知らせ ----------

/** 二重請求の判定キー（発行者つき）。source 側で提出済み・承認済みの明細から作る */
function issuerBilledKey(issuerId, creativeId, costType) { return `${issuerId}::${creativeId}::${costType}`; }

function creativeMemberIds(c) {
  const ids = new Set();
  for (const a of ((c && c.creative_assignments) || [])) {
    const id = a && (a.user_id || (a.users && a.users.id));
    if (id) ids.add(id);
  }
  const d = Array.isArray(c && c.delivered_director_ids) && c.delivered_director_ids.length
    ? c.delivered_director_ids[0] : (c && c.projects && c.projects.director_id);
  const p = Array.isArray(c && c.delivered_producer_ids) && c.delivered_producer_ids.length
    ? c.delivered_producer_ids[0] : (c && c.projects && c.projects.producer_id);
  if (d) ids.add(d);
  if (p) ids.add(p);
  return ids;
}

/**
 * A の対象者を選ぶ。請求できる納品の判定は請求書エディタの候補（GET /invoice-editor/candidates）と同じ:
 *   IE.classifyCandidate が 'billable'（当月に計上）の CR で、IE.issuerCostRoles の役割
 *   （Wチェック担当は役割にならない・受取人指定を反映）が、提出済み・承認済みの請求書にまだ入っていないもの。
 * これに、当月の作業時間の報告（時間報酬・立替経費）と、当月の月額定額・分割支払を足す（エディタの候補と同じ 3 種類）。
 * その月の請求書（メンバー請求書）が 1 通でも提出済み・承認済みなら対象外。
 *
 * @param {object} p
 * @param {object[]} p.creatives            IE.CANDIDATE_CREATIVE_SELECT の行
 * @param {string}   p.targetYm             'YYYY-MM'
 * @param {string}   p.exclusiveFrom        新方式の開始月
 * @param {Set<string>} p.billedKeys        issuerBilledKey の集合
 * @param {(c:object, uid:string)=>object|null} [p.designationsFor]  受取人指定（utils/pricing.js payeeDesignations の結果）
 * @param {object[]} p.invoices             その月の invoices 行 { id, issuer_id, status, invoice_type }
 * @param {Set<string>} [p.hourlyUserIds]   当月に請求できる作業時間の報告がある人
 * @param {Set<string>} [p.installmentUserIds] 当月の月額定額・分割支払がある人
 * @param {Map<string, object>} p.usersById 有効なメンバー（ここに居ない人＝退会・無効は対象外）
 * @param {Set<string>} [p.excludeUserIds]  対象から外す人（管理者）
 * @returns {Array<{ user_id, user, state, draft_count, rejected_count, billable_count, previous_count, has_hourly, has_installment, open_invoice_id }>}
 */
function selectInvoiceTargets(p) {
  const counts = new Map(); // user_id → { billable, previous }
  const bump = (uid, kind) => {
    if (!counts.has(uid)) counts.set(uid, { billable: 0, previous: 0 });
    counts.get(uid)[kind]++;
  };
  for (const c of (p.creatives || [])) {
    const kind = IE.classifyCandidate(c, c.projects, p.targetYm, { notBeforeYm: p.exclusiveFrom });
    if (kind !== 'billable' && kind !== 'previous') continue;
    for (const uid of creativeMemberIds(c)) {
      const roles = IE.issuerCostRoles(c, uid, p.designationsFor ? p.designationsFor(c, uid) : null)
        .filter(r => !(p.billedKeys && p.billedKeys.has(issuerBilledKey(uid, c.id, r.cost_type))));
      if (roles.length) bump(uid, kind);
    }
  }

  const invByUser = new Map(); // user_id → { submitted, drafts: [], rejected: [] }
  for (const inv of (p.invoices || [])) {
    if (!inv || !inv.issuer_id || !isMemberInvoice(inv)) continue;
    if (!invByUser.has(inv.issuer_id)) invByUser.set(inv.issuer_id, { submitted: 0, drafts: [], rejected: [] });
    const e = invByUser.get(inv.issuer_id);
    if (inv.status === 'draft') e.drafts.push(inv.id);
    else if (inv.status === 'rejected') e.rejected.push(inv.id);
    else e.submitted++;
  }

  const hourly = p.hourlyUserIds || new Set();
  const inst = p.installmentUserIds || new Set();
  const candidateIds = new Set([...counts.keys(), ...hourly, ...inst]);
  const out = [];
  for (const uid of candidateIds) {
    const user = p.usersById && p.usersById.get(uid);
    if (!user || user.is_active === false) continue;
    if (p.excludeUserIds && p.excludeUserIds.has(uid)) continue;
    const cnt = counts.get(uid) || { billable: 0, previous: 0 };
    const hasHourly = hourly.has(uid);
    const hasInstallment = inst.has(uid);
    // 当月に請求できるものが無い人（前月以前の未請求だけの人）には送らない
    if (cnt.billable === 0 && !hasHourly && !hasInstallment) continue;
    const inv = invByUser.get(uid) || { submitted: 0, drafts: [], rejected: [] };
    if (inv.submitted > 0) continue; // 提出済み
    const open = [...inv.rejected, ...inv.drafts];
    out.push({
      user_id: uid,
      user,
      state: inv.rejected.length ? 'rejected' : (inv.drafts.length ? 'draft' : 'none'),
      draft_count: inv.drafts.length,
      rejected_count: inv.rejected.length,
      billable_count: cnt.billable,
      previous_count: cnt.previous,
      has_hourly: hasHourly,
      has_installment: hasInstallment,
      open_invoice_id: open.length === 1 ? open[0] : null,
    });
  }
  out.sort((a, b) => displayName(a.user).localeCompare(displayName(b.user), 'ja'));
  return out;
}

/** 状態の短い言い方（管理者向けの一覧・空撃ちの表示）。金額は含めない */
function invoiceStateLabel(t) {
  const parts = [];
  if (t.rejected_count > 0) parts.push(`差し戻し中 ${t.rejected_count}件`);
  if (t.draft_count > 0) parts.push(`下書き ${t.draft_count}件`);
  return parts.length ? parts.join('・') : '未着手';
}

/** 締め日を終日の予定として登録する Google カレンダーのリンク（日時は JST の日付をそのまま渡す） */
function buildDeadlineCalendarUrl({ month, deadlineYmd, editorUrl }) {
  const compact = (ymd) => String(ymd).replace(/-/g, '');
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: `【HARUKA FILM】${month}月分 請求書の提出（締め日）`,
    dates: `${compact(deadlineYmd)}/${compact(addDaysYmd(deadlineYmd, 1))}`, // 終日予定の終了は翌日
    ctz: 'Asia/Tokyo',
    details: `HARUKA FILM SYSTEM の「請求書」ページで${month}月分を作成し、内容を確かめて「提出する」まで行ってください。${editorUrl ? `\n${editorUrl}` : ''}`,
  });
  if (editorUrl) params.set('location', editorUrl);
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

/**
 * A の本人向け文面（1 人 1 通）。
 * @param {{ target: object, ym: string, todayYmd: string, deadlineYmd: string, editorUrl?: string|null, guideUrl?: string|null }} p
 * @returns {{ title, body, chatwork, slack, bell_body }}
 */
function buildInvoiceReminder({ target, ym, todayYmd, deadlineYmd, editorUrl, guideUrl }) {
  const month = Number(String(ym).slice(5, 7));
  const left = diffDays(todayYmd, deadlineYmd);
  const dl = formatMdW(deadlineYmd);
  const title = left === 0
    ? `🧾 本日が締め日です：${month}月分の請求書を提出してください`
    : `🧾 ${month}月分の請求書の提出をお願いします（締め日 ${dl}）`;
  const when = left === 0 ? `本日 ${dl} が締め日です。`
    : left > 0 ? `締め日は ${dl}（あと${left}日）です。`
    : `締め日（${dl}）を過ぎています。`;

  let stateLine;
  if (target.state === 'none') {
    stateLine = `未着手（${month}月分の請求書がまだ作られていません）`;
  } else {
    const parts = [];
    if (target.rejected_count > 0) parts.push(`差し戻し中 ${target.rejected_count}件（直してもう一度「提出する」を押してください）`);
    if (target.draft_count > 0) parts.push(`下書き ${target.draft_count}件（「提出する」がまだです）`);
    stateLine = parts.join(' / ');
  }
  const have = [];
  if (target.billable_count > 0) have.push(`納品済みのクリエイティブ ${target.billable_count}件`);
  if (target.has_hourly) have.push('作業時間の報告');
  if (target.has_installment) have.push('月額定額・分割支払');

  const lines = [];
  lines.push('お疲れさまです。HARUKA FILM SYSTEM からのお知らせです。');
  lines.push(`${month}月分の請求書が、まだ「提出」になっていません。${when}`);
  lines.push(`📅 カレンダー登録：${buildDeadlineCalendarUrl({ month, deadlineYmd, editorUrl })}`);
  lines.push('');
  lines.push(`■ いまの状態: ${stateLine}`);
  lines.push(`■ ${month}月分として請求できるもの: ${have.join(' / ')}`);
  if (target.previous_count > 0) {
    lines.push(`　（このほか、前の月までの未請求が ${target.previous_count}件あります。同じ請求書に入れられます）`);
  }
  if (editorUrl) {
    lines.push('');
    lines.push('▼ 請求書を作る・提出する');
    lines.push(editorUrl);
  }
  if (guideUrl) {
    lines.push('▼ 手順ガイド');
    lines.push(guideUrl);
  }
  lines.push('');
  lines.push('※ 締め日のあとに納品した分は、来月の請求書を作るときに「前月・未請求」として一覧に出ます。');
  lines.push('※ このお知らせは個別にお送りしています。提出が済むと届かなくなります。');

  const body = lines.join('\n');
  return {
    title,
    body,
    bell_body: `いまの状態: ${invoiceStateLabel(target)}。締め日は ${dl} です`,
    chatwork: `[info][title]${title}[/title]${body}[/info]`,
    slack: `*${title}*\n${body}`,
  };
}

/**
 * 締め日の時点で未提出の人の一覧（管理者のマイチャットへ 1 通）。人名と状態だけ。金額は書かない。
 * @param {{ targets: object[], ym: string, todayYmd?: string, deadlineYmd: string, undelivered?: string[], invoicesUrl?: string|null }} p
 *   undelivered: 本人へ直接届けられなかった人の表示名（管理者マイチャットへ転送済み・または送信失敗）
 */
function buildAdminUnsubmittedSummary({ targets, ym, todayYmd, deadlineYmd, undelivered, invoicesUrl }) {
  const month = Number(String(ym).slice(5, 7));
  const list = Array.isArray(targets) ? targets : [];
  const asOf = todayYmd && todayYmd !== deadlineYmd ? `・${formatMdW(todayYmd)} 時点` : ' 時点';
  const title = `🧾 ${month}月分の請求書 未提出の一覧（締め日 ${formatMdW(deadlineYmd)}${asOf}）`;
  const lines = [];
  if (!list.length) {
    lines.push('請求できる納品がある人は、全員提出済みです。');
  } else {
    lines.push(`請求できる納品があるのに、まだ提出していない人: ${list.length}人`);
    for (const t of list) lines.push(`・${displayName(t.user)}: ${invoiceStateLabel(t)}`);
    lines.push('');
    lines.push('本人には今日の朝、個別にお知らせしています。');
    const nd = (undelivered || []).filter(Boolean);
    if (nd.length) lines.push(`本人へ直接届けられなかった人（転送依頼を別に送っています）: ${nd.join('・')}`);
  }
  if (invoicesUrl) lines.push(`請求書の一覧: ${invoicesUrl}`);
  const body = lines.join('\n');
  return { title, body, count: list.length, chatwork: `[info][title]${title}[/title]${body}[/info]` };
}

// ---------- B: 月の途中の点検 ----------

/** 'YYYY-MM' の前の月 */
function prevYm(ym) {
  const y = Number(String(ym).slice(0, 4));
  const m = Number(String(ym).slice(5, 7));
  return m === 1 ? `${y - 1}-12` : `${y}-${pad2(m - 1)}`;
}

/**
 * 作業時間の報告から「当月に請求できる時間報酬・立替経費がある人」（請求書エディタの候補 whBuildInvoiceItems と同じ:
 * 案件×時給ごとに分を合算して金額が 1 円以上になる行、または立替経費の合計が 1 円以上）。
 * 戻り値は人の集合だけ（金額は外へ出さない）。
 * @param {object[]} entries work_hour_entries { user_id, project_id, minutes, hourly_rate_applied, expense_amount }
 */
function hourlyBillableUserIds(entries) {
  const groups = new Map(); // user|project|rate → minutes
  const expense = new Map();
  for (const e of (entries || [])) {
    if (!e || !e.user_id) continue;
    expense.set(e.user_id, (expense.get(e.user_id) || 0) + (Number(e.expense_amount) || 0));
    if (!e.minutes || !e.hourly_rate_applied) continue;
    const k = `${e.user_id}|${e.project_id || 'none'}|${e.hourly_rate_applied}`;
    groups.set(k, (groups.get(k) || 0) + (Number(e.minutes) || 0));
  }
  const out = new Set();
  for (const [k, mins] of groups) {
    const [uid, , rate] = k.split('|');
    if (Math.floor((mins * Number(rate)) / 60) > 0) out.add(uid);
  }
  for (const [uid, total] of expense) if (total > 0) out.add(uid);
  return out;
}

/** 当月の月額定額・分割支払（line_payment_installments）がある人（支払額 1 円以上） */
function installmentUserIds(rows) {
  const out = new Set();
  for (const r of (rows || [])) {
    if (r && r.payee_user_id && (Number(r.payment_amount) || 0) > 0) out.add(r.payee_user_id);
  }
  return out;
}

function jstYmOfIso(iso) {
  const d = IE.jstDateOfIso(iso);
  return d ? d.slice(0, 7) : null;
}

/** 分 → 時間（小数第 3 位以下切り捨て。作業時間ページ・請求書と同じ丸め） */
function hoursOf(minutes) {
  return Math.floor(((Number(minutes) || 0) / 60) * 100) / 100;
}

/**
 * B の対象者と、担当案件ごとの件数。
 *   - 受信者は ADR 049 と同じ解決（resolveManagerIds: 担当の D / P → 案件の D / P → 誰もいなければチーム代表 D）。
 *     D と P を兼ねる人は 1 人として数える（1 通）
 *   - 納品済み＝ステータス「納品」で納品完了日（JST）が当月 / 制作中＝未納品（強制納品を除く）
 *   - 取引終了クライアントの案件は除く
 *   - 作業時間で請求する案件（案件つきの作業時間の報告が当月か先月にある）は、登録した本人にも届ける
 * @param {object} p
 * @param {object[]} p.creatives   当月に納品・初稿提出、または制作中の CR
 * @param {object}   [p.ctx]       チーム代表 D の逆引き（overdue-notifier loadTeamContext の結果）
 * @param {string}   p.targetYm    'YYYY-MM'
 * @param {object[]} [p.workEntries] 先月 1 日〜当月末の作業時間の報告 { user_id, project_id, work_date, minutes, project: { name, clients: { name } } }
 * @param {string}   [p.activeSinceYmd] 制作中として数える下限（既定: 先月 1 日）。最終納品日（無ければ初稿締切、
 *                                      どちらも無ければ登録日）がこれより前の未納品は「動いていない」とみなして数えない
 *                                      （長く止まっているものは ADR 049 の提出遅れの知らせが受け持つ）
 * @returns {Map<string, { projects: object[], hourly: object[] }>} user_id → 担当案件
 */
function selectMidmonthTargets({ creatives, ctx, targetYm, workEntries, activeSinceYmd }) {
  const since = activeSinceYmd || `${prevYm(targetYm)}-01`;
  const byUser = new Map();
  const entryOf = (uid) => {
    if (!byUser.has(uid)) byUser.set(uid, { projects: new Map(), hourly: new Map() });
    return byUser.get(uid);
  };
  for (const c of (creatives || [])) {
    if (!c || !c.project_id) continue;
    if (c.projects && c.projects.clients && c.projects.clients.status === CLIENT_ENDED) continue;
    let kind = null;
    if (c.status === STATUS_DELIVERED) {
      if (jstYmOfIso(c.delivered_at) === targetYm) kind = 'delivered';
    } else if (!c.force_delivered) {
      const ref = IE.dateOnly(c.final_deadline) || IE.dateOnly(c.draft_deadline) || IE.jstDateOfIso(c.created_at);
      if (!ref || ref >= since) kind = 'in_progress';
    }
    if (!kind) continue;
    for (const uid of resolveManagerIds(c, ctx || {}).all) {
      const e = entryOf(uid);
      if (!e.projects.has(c.project_id)) {
        e.projects.set(c.project_id, {
          project_id: c.project_id,
          client_name: (c.projects && c.projects.clients && c.projects.clients.name) || '',
          project_name: (c.projects && c.projects.name) || '',
          delivered: 0,
          in_progress: 0,
        });
      }
      e.projects.get(c.project_id)[kind]++;
    }
  }
  for (const w of (workEntries || [])) {
    if (!w || !w.user_id || !w.project_id) continue;
    const date = IE.dateOnly(w.work_date);
    if (!date) continue;
    const e = entryOf(w.user_id);
    if (!e.hourly.has(w.project_id)) {
      e.hourly.set(w.project_id, {
        project_id: w.project_id,
        client_name: (w.project && w.project.clients && w.project.clients.name) || '',
        project_name: (w.project && w.project.name) || '',
        minutes: 0,
        last_date: null,
        prev_minutes: 0,
      });
    }
    const h = e.hourly.get(w.project_id);
    const mins = Number(w.minutes) || 0;
    if (date.slice(0, 7) === targetYm) {
      h.minutes += mins;
      if (!h.last_date || date > h.last_date) h.last_date = date;
    } else if (date.slice(0, 7) < targetYm) {
      h.prev_minutes += mins;
    }
  }
  const out = new Map();
  const byName = (a, b) => `${a.client_name} ${a.project_name}`.localeCompare(`${b.client_name} ${b.project_name}`, 'ja');
  for (const [uid, e] of byUser) {
    const projects = [...e.projects.values()].sort(byName);
    const hourly = [...e.hourly.values()].sort(byName);
    if (projects.length || hourly.length) out.set(uid, { projects, hourly });
  }
  return out;
}

function projectLabel(x) {
  return [x.client_name, x.project_name].filter(Boolean).join(' / ') || '(案件名なし)';
}

/**
 * B の本人向け文面（1 人 1 通・担当案件を箇条書き）。件数と時間数だけで、金額・単価は書かない。
 * @param {{ entry: { projects: object[], hourly: object[] }, ym: string, todayYmd: string, midmonthDay: number, appUrl?: string|null }} p
 */
function buildMidmonthCheck({ entry, ym, todayYmd, midmonthDay, appUrl }) {
  const month = Number(String(ym).slice(5, 7));
  const projects = (entry && entry.projects) || [];
  const hourly = (entry && entry.hourly) || [];
  const title = `📋 ${month}月の途中の点検（請求の準備）— ${formatMdW(todayYmd)} 時点`;
  const lines = [];
  lines.push('お疲れさまです。HARUKA FILM SYSTEM からのお知らせです。');
  lines.push('月末の請求をあわてずに済ませるための、月の途中の点検です。');
  if (projects.length) {
    lines.push('');
    lines.push(`■ ディレクター／プロデューサーとして担当している案件の、${month}月の状況（HFS の登録）`);
    for (const p of projects.slice(0, MAX_PROJECTS_IN_MESSAGE)) {
      lines.push(`・${projectLabel(p)}: 納品済み ${p.delivered}件・制作中 ${p.in_progress}件`);
    }
    if (projects.length > MAX_PROJECTS_IN_MESSAGE) lines.push(`…ほか ${projects.length - MAX_PROJECTS_IN_MESSAGE}案件`);
  }
  if (hourly.length) {
    lines.push('');
    lines.push(`■ 作業時間で請求する案件の、${month}月の登録`);
    for (const h of hourly.slice(0, MAX_PROJECTS_IN_MESSAGE)) {
      if (h.minutes > 0) {
        lines.push(`・${projectLabel(h)}: 合計 ${hoursOf(h.minutes).toFixed(2)}時間・最終登録日 ${formatMd(h.last_date)}`);
      } else {
        lines.push(`・${projectLabel(h)}: 今月の登録はまだありません（先月は ${hoursOf(h.prev_minutes).toFixed(2)}時間）`);
      }
    }
    if (hourly.length > MAX_PROJECTS_IN_MESSAGE) lines.push(`…ほか ${hourly.length - MAX_PROJECTS_IN_MESSAGE}案件`);
  }
  lines.push('');
  lines.push('次の 3 点を確かめてください。');
  lines.push('① 見積の数量を超える追加依頼・作り直しは出ていませんか。出ていれば、月内に追加の見積を依頼してください。');
  lines.push('② 元請けの制作費管理アプリの登録は、実態（納品数・金額の変更）と合っていますか。');
  lines.push('③ 月初・月末にまたがって請求が発生しそうな案件があれば、今のうちに管理者へ知らせてください。');
  lines.push('');
  lines.push('上の件数が実態と違うときは、HFS のステータスも今の状態に合わせて直してください。');
  if (hourly.length) lines.push('作業時間の登録は、ヘッダーの「⏱ 作業時間」から確かめられます。');
  if (appUrl) lines.push(`HFS: ${appUrl}`);
  lines.push(`※ この連絡は毎月${midmonthDay}日ごろ（土日祝のときは直前の平日）に、担当の方へ個別にお送りしています。`);

  const body = lines.join('\n');
  return {
    title,
    body,
    bell_body: `担当案件 ${projects.length}件${hourly.length ? `・作業時間の案件 ${hourly.length}件` : ''}。追加の見積・登録のずれ・月またぎの請求を確かめてください`,
    chatwork: `[info][title]${title}[/title]${body}[/info]`,
    slack: `*${title}*\n${body}`,
  };
}

// ---------- 届く経路の見込み（空撃ち用。外部 API は呼ばない） ----------

/**
 * notifyMember(..., { privateOnly: true }) がどの経路を使う見込みかを、登録値だけから答える。
 * Chatwork は個別チャットの room_id（数字）だけを使う。共有ルームへの [To:] は使わない。
 */
function expectedRoute(user) {
  const direct = String((user && user.chatwork_direct_room_id) || '').trim();
  const slack = String((user && user.slack_dm_id) || '').trim();
  if (/^\d+$/.test(direct)) return { code: 'chatwork_direct', label: 'Chatwork 個別チャット' };
  if (/^[UW][A-Z0-9]+$/i.test(slack)) return { code: 'slack_dm', label: 'Slack DM' };
  return { code: 'admin_mychat_forward', label: '管理者のマイチャットへ転送（本人の Chatwork 個別チャット・Slack が未登録）' };
}

module.exports = {
  SETTING_KEYS, CONFIG_KEYS, TYPE_INVOICE, TYPE_MIDMONTH,
  DEFAULT_INVOICE_DAYS, DEFAULT_DEADLINE_DAY, DEFAULT_MIDMONTH_DAY, DAY_MIN, DAY_MAX,
  OPEN_INVOICE_STATUSES, MAX_PROJECTS_IN_MESSAGE,
  parseBool, parseConfig,
  isYmd, addDaysYmd, diffDays, isBusinessYmd, businessDayOnOrBefore, formatMdW, formatMd,
  monthSchedule, planForDate,
  displayName, issuerBilledKey, creativeMemberIds,
  selectInvoiceTargets, invoiceStateLabel, buildDeadlineCalendarUrl, buildInvoiceReminder, buildAdminUnsubmittedSummary,
  prevYm, hourlyBillableUserIds, installmentUserIds,
  hoursOf, selectMidmonthTargets, buildMidmonthCheck,
  expectedRoute,
};
