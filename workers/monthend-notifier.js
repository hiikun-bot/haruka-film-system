// workers/monthend-notifier.js
// =============================================================
// 月末の請求が後手に回らないための知らせ（ADR 059）。
//   A. メンバーへの「請求書の提出」の知らせ（既定 20・24・25 日。締め日 25 日）
//   B. 担当ディレクター／プロデューサーへの「月の途中の点検」（既定 20 日）
//
// 起動・二重起動防止・再送ガードは ADR 049（workers/overdue-notifier.js）と同じ型:
//   ・30 分ごとに tick。平日（土日・祝日以外）の JST 10〜18 時に、その日 1 回だけ実行（OVERDUE と同じく 10 時台に走る）
//   ・送る日（20 / 24 / 25）が土日祝なら直前の平日（utils/monthend-notify.js planForDate）
//   ・本人へは notifyMember(..., { privateOnly: true })（共有ルームへは出さない・届かなければ管理者マイチャットへ転送）
//   ・同じ人に同じ日 2 通目を送らない: notification_logs.meta.digest_date（種別ごと）。lastRunDay は成功時だけ立てる
//   ・締め日の未提出一覧（管理者マイチャット）: system_settings 'monthend_notify_admin_last_run'（JST 日付）
//
// ⚠️ 既定では送らない。system_settings の 'monthend_notify_invoice_enabled' / 'monthend_notify_midmonth_enabled'
//   を 'true' にしたものだけ送る（A と B は別々）。MONTHEND_NOTIFY_ENABLED=false でワーカごと止まる。
// 空撃ち: GET /api/haruka/admin/monthend-notify/preview?date=YYYY-MM-DD&kind=invoice|midmonth|both（送らない）
//
// ログに個人の連絡先（Chatwork/Slack ID）・金額は出さない。
// =============================================================

const supabase = require('../supabase');
const M = require('../utils/monthend-notify');
const S = require('../utils/monthend-notify-source');
const { jstToday, isJstBusinessDay } = require('../utils/overdue-notify');

const TICK_MS = 30 * 60_000; // 30分
const RUN_HOUR_FROM = 10;
const RUN_HOUR_TO = 18;
const IN_CHUNK = 150;

let intervalHandle = null;
let isRunning = false;
let lastRunDay = null; // JST 'YYYY-MM-DD'
let deps = null;       // { loadInvoiceEstimateLines }（routes/haruka.js が読み込み時に登録する）

/** 請求書エディタと同じ単価行の読み出しを登録する（routes/haruka.js から） */
function setDeps(d) { deps = d || null; }

function isWorkerEnabled() {
  const v = String(process.env.MONTHEND_NOTIFY_ENABLED ?? 'true').toLowerCase();
  return !['false', '0', 'off', 'no'].includes(v);
}

function jstHour(now = new Date()) {
  return Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Tokyo', hour: '2-digit', hourCycle: 'h23' }).format(now));
}

/** その日まだ実行しておらず、平日の実行時間帯なら true（純関数・テスト対象） */
function shouldRunNow({ now = new Date(), lastRunDay: last }) {
  const hour = jstHour(now);
  if (hour < RUN_HOUR_FROM || hour > RUN_HOUR_TO) return false;
  if (!isJstBusinessDay(now)) return false;
  return jstToday(now) !== last;
}

function appUrl(path) {
  const { buildAppUrl } = require('../notifications');
  return buildAppUrl(path);
}

/** その日すでに送った受信者（種別ごと・meta.digest_date）。再デプロイで lastRunDay が消えても二重に送らない */
async function loadAlreadySent(type, userIds, today) {
  const sent = new Set();
  const ids = [...new Set(userIds)];
  for (let i = 0; i < ids.length; i += IN_CHUNK) {
    const { data, error } = await supabase
      .from('notification_logs')
      .select('user_id')
      .eq('notification_type', type)
      .contains('meta', { digest_date: today })
      .in('user_id', ids.slice(i, i + IN_CHUNK));
    if (error) {
      // 確かめられないときは送らない側に倒す（同じ日に 2 通届くより、次の tick で再試行するほうがよい）
      throw new Error(`送信済みの確認に失敗: ${error.message}`);
    }
    for (const r of data || []) sent.add(r.user_id);
  }
  return sent;
}

function invoiceEditorPath(target) {
  return target.open_invoice_id
    ? `haruka.html?page=invoices&invoice=${encodeURIComponent(target.open_invoice_id)}`
    : 'haruka.html?page=invoices';
}

/**
 * A: 請求書の提出の知らせ。dryRun なら送らずに「誰に何が届くか」だけ返す。
 * @returns {Promise<object>}
 */
async function runInvoice({ today, plan, dryRun }) {
  const data = await S.loadInvoiceTargets(supabase, { year: plan.year, month: plan.month, deps });
  if (data.mode !== 'exclusive') {
    return { skipped: 'not_exclusive_month', note: `${plan.ym} は旧方式（内税）の月のため対象外`, recipients: [] };
  }
  const alreadySent = await loadAlreadySent(M.TYPE_INVOICE, data.targets.map(t => t.user_id), today);
  const guideUrl = appUrl('guide-invoice-editor.html');
  const recipients = [];
  const undelivered = [];
  let sent = 0, forwarded = 0, failed = 0;

  for (const t of data.targets) {
    const msg = M.buildInvoiceReminder({
      target: t, ym: plan.ym, todayYmd: today, deadlineYmd: plan.deadlineYmd,
      editorUrl: appUrl(invoiceEditorPath(t)), guideUrl,
    });
    const route = M.expectedRoute(t.user);
    const row = {
      user_id: t.user_id, name: M.displayName(t.user), state: M.invoiceStateLabel(t),
      route: route.label, already_sent: alreadySent.has(t.user_id), title: msg.title, body: msg.body,
    };
    recipients.push(row);
    if (dryRun) {
      if (route.code === 'admin_mychat_forward') undelivered.push(row.name);
      continue;
    }
    if (row.already_sent) continue;
    const { notifyMember } = require('../utils/member-notify');
    const { createNotification } = require('../utils/notification');
    const r = await notifyMember(t.user, { chatwork: msg.chatwork, slack: msg.slack }, { privateOnly: true });
    if (r.ok && !r.forwarded) sent++;
    else if (r.ok) { forwarded++; undelivered.push(row.name); }
    else { failed++; undelivered.push(row.name); console.log(`[monthend-notifier] A: DM 未送信 user=${t.user_id}: ${r.reason}`); }
    await createNotification({
      userId: t.user_id,
      type: M.TYPE_INVOICE,
      title: msg.title,
      body: msg.bell_body,
      linkUrl: `/${invoiceEditorPath(t)}`,
      meta: { digest_date: today, ym: plan.ym, state: t.state, dm_channel: r.channel, dm_ok: !!r.ok },
    });
  }

  // 締め日（以前の最後の平日）は、未提出の人の一覧を管理者マイチャットへ 1 通
  let admin = null;
  if (plan.invoice.isFinalDay) {
    const summary = M.buildAdminUnsubmittedSummary({
      targets: data.targets, ym: plan.ym, todayYmd: today, deadlineYmd: plan.deadlineYmd,
      undelivered, invoicesUrl: appUrl('haruka.html?page=invoices'),
    });
    admin = { title: summary.title, body: summary.body, count: summary.count };
    if (!dryRun) {
      const last = await S.readSetting(supabase, M.SETTING_KEYS.adminLastRun).catch(() => null);
      if (last === today) {
        admin.already_sent = true;
      } else {
        const { notifyAdminMyChat } = require('../notifications');
        const r = await notifyAdminMyChat(summary.chatwork, { kind: 'monthend_unsubmitted', summary: `${plan.ym} 未提出 ${summary.count}人` });
        admin.sent = !!r.ok;
        if (r.ok) {
          const { error } = await supabase.from('system_settings').upsert(
            { key: M.SETTING_KEYS.adminLastRun, value: today, updated_at: new Date().toISOString() }, { onConflict: 'key' });
          if (error) console.warn('[monthend-notifier] 管理者一覧の送信記録に失敗:', error.message);
        }
      }
    }
  }
  if (!dryRun) {
    console.log(`[monthend-notifier] A ${today}: 対象 ${data.targets.length}人 / DM ${sent} / 転送 ${forwarded} / 未送信 ${failed} / 送信済みのため省略 ${alreadySent.size}${admin ? ` / 管理者一覧 ${admin.sent ? '送信' : (admin.already_sent ? '送信済み' : '失敗')}` : ''}`);
  }
  return { recipients, admin, sent, forwarded, failed };
}

/** B: 月の途中の点検。dryRun なら送らない */
async function runMidmonth({ today, plan, cfg, dryRun }) {
  const { entries, users } = await S.loadMidmonthTargets(supabase, { year: plan.year, month: plan.month });
  const ids = [...entries.keys()];
  const alreadySent = await loadAlreadySent(M.TYPE_MIDMONTH, ids, today);
  const url = appUrl('haruka.html');
  const recipients = [];
  let sent = 0, forwarded = 0, failed = 0;
  const ordered = ids.map(id => ({ id, user: users.get(id) }))
    .sort((a, b) => M.displayName(a.user).localeCompare(M.displayName(b.user), 'ja'));

  for (const { id, user } of ordered) {
    const entry = entries.get(id);
    const msg = M.buildMidmonthCheck({ entry, ym: plan.ym, todayYmd: today, midmonthDay: cfg.midmonthDay, appUrl: url });
    const row = {
      user_id: id, name: M.displayName(user), projects: entry.projects.length, hourly_projects: entry.hourly.length,
      route: M.expectedRoute(user).label, already_sent: alreadySent.has(id), title: msg.title, body: msg.body,
    };
    recipients.push(row);
    if (dryRun || row.already_sent) continue;
    const { notifyMember } = require('../utils/member-notify');
    const { createNotification } = require('../utils/notification');
    const r = await notifyMember(user, { chatwork: msg.chatwork, slack: msg.slack }, { privateOnly: true });
    if (r.ok && !r.forwarded) sent++;
    else if (r.ok) forwarded++;
    else { failed++; console.log(`[monthend-notifier] B: DM 未送信 user=${id}: ${r.reason}`); }
    await createNotification({
      userId: id,
      type: M.TYPE_MIDMONTH,
      title: msg.title,
      body: msg.bell_body,
      linkUrl: '/haruka.html',
      meta: { digest_date: today, ym: plan.ym, project_ids: entry.projects.map(p => p.project_id).slice(0, 100), dm_channel: r.channel, dm_ok: !!r.ok },
    });
  }
  if (!dryRun) {
    console.log(`[monthend-notifier] B ${today}: 対象 ${ids.length}人 / DM ${sent} / 転送 ${forwarded} / 未送信 ${failed} / 送信済みのため省略 ${alreadySent.size}`);
  }
  return { recipients, sent, forwarded, failed };
}

/**
 * 1 日分の実行（ワーカ）。スイッチが ON で、今日が送る日のものだけ送る。
 * @returns {Promise<{ today, ran: string[], invoice?, midmonth? }>}
 */
async function runOnce(now = new Date()) {
  const today = jstToday(now);
  const cfg = await S.loadConfig(supabase);
  const plan = M.planForDate(today, cfg);
  const out = { today, ran: [] };
  if (cfg.invoiceEnabled && plan.invoice.send) {
    out.invoice = await runInvoice({ today, plan, dryRun: false });
    out.ran.push('invoice');
  }
  if (cfg.midmonthEnabled && plan.midmonth.send) {
    out.midmonth = await runMidmonth({ today, plan, cfg, dryRun: false });
    out.ran.push('midmonth');
  }
  return out;
}

/**
 * 空撃ち（管理者の確認用）。スイッチ・送る日に関係なく、指定した日に送るとしたら誰に何が届くかを返す。送信も記録もしない。
 * @param {{ date: string, kinds: Array<'invoice'|'midmonth'> }} p
 */
async function preview({ date, kinds }) {
  const cfg = await S.loadConfig(supabase);
  const plan = M.planForDate(date, cfg);
  const out = {
    date,
    config: cfg,
    schedule: {
      ym: plan.ym,
      invoice_send_dates: plan.schedule.invoiceSendDates,
      deadline: plan.deadlineYmd,
      admin_summary_date: plan.schedule.finalSendYmd,
      midmonth_send_date: plan.schedule.midmonthYmd,
    },
    would_send_on_this_date: {
      invoice: cfg.invoiceEnabled && plan.invoice.send && M.isBusinessYmd(date),
      midmonth: cfg.midmonthEnabled && plan.midmonth.send && M.isBusinessYmd(date),
    },
  };
  if (kinds.includes('invoice')) out.invoice = await runInvoice({ today: date, plan, dryRun: true });
  if (kinds.includes('midmonth')) out.midmonth = await runMidmonth({ today: date, plan, cfg, dryRun: true });
  return out;
}

async function tick(now = new Date()) {
  if (isRunning) return;
  isRunning = true;
  try {
    if (!shouldRunNow({ now, lastRunDay })) return;
    const today = jstToday(now);
    const cfg = await S.loadConfig(supabase);
    const plan = M.planForDate(today, cfg);
    const due = (cfg.invoiceEnabled && plan.invoice.send) || (cfg.midmonthEnabled && plan.midmonth.send);
    if (!due) {
      // 送る日でなければ今日はもう見ない。送る日でスイッチが OFF のときは印を付けない（当日中に ON にされたら次の tick で送る）
      if (!plan.invoice.send && !plan.midmonth.send) lastRunDay = today;
      return;
    }
    await runOnce(now);
    // 成功したときだけ「今日は実行済み」。途中で失敗したら次の tick で再試行（送った人は digest_date で守られる）
    lastRunDay = today;
  } catch (e) {
    console.error('[monthend-notifier] 実行失敗（次の tick で再試行）:', e.message);
  } finally {
    isRunning = false;
  }
}

function startMonthendNotifier() {
  if (intervalHandle) return;
  if (!isWorkerEnabled()) {
    console.log('[monthend-notifier] MONTHEND_NOTIFY_ENABLED=false のため停止中');
    return;
  }
  console.log(`[monthend-notifier] 起動（${TICK_MS}ms 周期・平日 JST ${RUN_HOUR_FROM}時台。送るかどうかは system_settings のスイッチ次第・既定 OFF）`);
  intervalHandle = setInterval(() => { tick().catch(() => {}); }, TICK_MS);
  setTimeout(() => { tick().catch(() => {}); }, 50_000);
}

function stopMonthendNotifier() {
  if (intervalHandle) { clearInterval(intervalHandle); intervalHandle = null; }
}

module.exports = {
  startMonthendNotifier, stopMonthendNotifier, setDeps,
  runOnce, preview, tick, shouldRunNow,
  __test: {
    runInvoice, runMidmonth, loadAlreadySent, invoiceEditorPath,
    getLastRunDay: () => lastRunDay,
    setLastRunDay: (v) => { lastRunDay = v; },
  },
};
