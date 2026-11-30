// utils/payout-prep-source.js — 🏦 月末の支払い準備（ADR 060）のデータ読み出し（Supabase）
// =============================================================
// 計算は utils/payout-prep.js（純関数）。ここは「まとめて読む」だけ:
//   invoices（メンバー請求書・approved / submitted・立替経費の明細を埋め込み）… 1 問い合わせ（1000 行ごとにページング）
//   payout_records（対象期間）… 1 問い合わせ
//   users（口座列）… 1 問い合わせ
//   payout_transfer_batches / items（ADR 054・進行中や完了の総合振込）… 0〜2 問い合わせ（テーブルが無ければ無視）
// 人数ぶんの往復はしない（N+1 なし）。ID を大量に .in() へ渡さない（年で絞ってメモリ上で突き合わせる）。
// =============================================================

const supabase = require('../supabase');
const prep = require('./payout-prep');
const plan = require('./bank-transfer-plan');
const { EXPENSE_ITEMS_EMBED, withExpenseItems, applyExpenseAmounts } = require('./invoice-expense-source');
const { onlyMemberInvoices } = require('./invoice-type');
const { isMissingTableError } = require('./invoice-payout-lock');

const INVOICE_COLUMNS = 'id, invoice_number, issuer_id, status, year, month, invoice_type, tax_mode, subtotal_amount, tax_amount, total_amount, withholding_amount, payout_amount';
const USER_COLUMNS = 'id, full_name, nickname, is_active, bank_code, branch_code, account_type, account_number, account_holder_kana, bank_info_updated_at';
const NOTIFY_USER_COLUMNS = 'id, full_name, nickname, is_active, chatwork_dm_id, chatwork_direct_room_id, slack_dm_id';
const RECORD_COLUMNS = 'id, user_id, year, month, status, invoice_amount, amount_source, paid_at, memo, message_sent_at';
const PAGE = 1000;
const NOTIFY_LOOKBACK_DAYS = 40;

function todayJst(now = new Date()) {
  return now.toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' });
}

async function fetchAll(build, label) {
  const out = [];
  for (let offset = 0; ; offset += PAGE) {
    const { data, error } = await build().range(offset, offset + PAGE - 1);
    if (error) throw new Error(`${label} 取得失敗: ${error.message}`);
    out.push(...(data || []));
    if (!data || data.length < PAGE) return out;
  }
}

/** 総合振込（ADR 054）を依頼中・完了の `user|YYYY-MM`。テーブルが無い環境は空 */
async function loadBlockedKeys(minYear) {
  const { data: batches, error } = await supabase
    .from('payout_transfer_batches').select('id, status, year, month')
    .gte('year', minYear).in('status', plan.BLOCKING_BATCH_STATUSES);
  if (error) {
    if (isMissingTableError(error)) return new Set();
    throw new Error(`payout_transfer_batches 取得失敗: ${error.message}`);
  }
  const list = batches || [];
  if (!list.length) return new Set();
  const { data: items, error: iErr } = await supabase
    .from('payout_transfer_items').select('batch_id, user_id, status').in('batch_id', list.map(b => b.id));
  if (iErr) {
    if (isMissingTableError(iErr)) return new Set();
    throw new Error(`payout_transfer_items 取得失敗: ${iErr.message}`);
  }
  const byBatch = new Map(list.map(b => [b.id, b]));
  const out = new Set();
  for (const it of items || []) {
    const b = byBatch.get(it.batch_id);
    if (!b || !it.user_id) continue;
    if (plan.REUSABLE_ITEM_STATUSES.includes(String(it.status))) continue;
    out.add(`${it.user_id}|${prep.ymKey(b.year, b.month)}`);
  }
  return out;
}

async function loadUsers() {
  const { data, error } = await supabase.from('users').select(USER_COLUMNS);
  if (error) throw new Error(`users 取得失敗: ${error.message}`);
  return data || [];
}

/**
 * 未払い一覧（内部用の行。口座番号を含むので、API へは prep.publicRow を通して返す）
 * @returns {Promise<{ rows: Array<object>, summary: object, today: string }>}
 */
async function loadUnpaid({ lookbackMonths, now = new Date() } = {}) {
  const today = todayJst(now);
  const lookback = prep.clampLookback(lookbackMonths);
  const minYear = Math.floor(prep.minMonthIndex(today, lookback) / 12);

  const [invoices, payoutRecords, users, blockedKeys] = await Promise.all([
    fetchAll(() => withExpenseItems(onlyMemberInvoices(supabase
      .from('invoices').select(`${INVOICE_COLUMNS}, ${EXPENSE_ITEMS_EMBED}`)
      .gte('year', minYear))
      .in('status', [prep.PAYABLE_INVOICE_STATUS, prep.PENDING_INVOICE_STATUS]))
      .order('id'), 'invoices'),
    fetchAll(() => supabase.from('payout_records').select(RECORD_COLUMNS).gte('year', minYear).order('id'), 'payout_records'),
    loadUsers(),
    loadBlockedKeys(minYear),
  ]);

  const built = prep.buildUnpaidRows({
    invoices: applyExpenseAmounts(invoices),
    payoutRecords, users, blockedKeys,
    todayJst: today, lookbackMonths: lookback, now: now.getTime(),
  });
  return { ...built, today, payoutRecords };
}

/** 連絡待ち（支払い済み・「振り込みました」未送信・直近 40 日）を人ごとに */
async function loadNotifyQueue({ now = new Date() } = {}) {
  const today = todayJst(now);
  const sinceIso = new Date(now.getTime() - NOTIFY_LOOKBACK_DAYS * 86400000).toISOString();
  const [{ data: records, error }, { data: users, error: uErr }] = await Promise.all([
    supabase.from('payout_records').select(RECORD_COLUMNS)
      .eq('status', 'paid').is('message_sent_at', null).gte('paid_at', sinceIso).limit(PAGE),
    supabase.from('users').select(NOTIFY_USER_COLUMNS),
  ]);
  if (error) throw new Error(`payout_records 取得失敗: ${error.message}`);
  if (uErr) throw new Error(`users 取得失敗: ${uErr.message}`);
  return { queue: prep.buildNotifyQueue({ records: records || [], users: users || [], todayJst: today }), users: users || [], today };
}

module.exports = { todayJst, loadUnpaid, loadNotifyQueue, loadBlockedKeys, USER_COLUMNS, RECORD_COLUMNS, NOTIFY_LOOKBACK_DAYS };
