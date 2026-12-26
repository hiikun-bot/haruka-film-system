// utils/invoice-review-source.js
// 🧾 請求書の自動点検（ADR 058）に使うデータを Supabase から読む。判定は utils/invoice-review.js（純関数）。
//
// クエリの数は請求書の件数によらず一定（N+1 なし）:
//   1. 提出済みのメンバー請求書 ＋ 明細（invoice_items）＋ 発行者（users）を埋め込みで 1 回（1000 行ごとにページング）
//   2. その明細の CR を含む、下書き以外の請求書の行（CR の ID を 150 件ずつ・invoices を inner 埋め込みで状態を絞る）
//   3. 名前（users の id / full_name / nickname）を 1 回
//   4. 月ごとの承認待ち件数（year / month だけ）を 1 回
// base64 の列（users.avatar_url など）は読まない。口座の列はサーバーの判定にだけ使い、画面へは返さない。
'use strict';

const IR = require('./invoice-review');
const RCPT = require('./invoice-receipt');
const { onlyMemberInvoices } = require('./invoice-type');

const INVOICE_COLS = 'id, invoice_number, issuer_id, status, year, month, notes, tax_mode, withholding_enabled, subtotal_amount, tax_amount, total_amount, withholding_amount, payout_amount, updated_at, submitted_at, invoice_type';
const ISSUER_COLS = 'id, full_name, nickname, business_type, bank_code, branch_code, account_type, account_number, account_holder_kana';
const ITEM_COLS = 'id, invoice_id, creative_id, cost_type, label, creative_label, unit, unit_price, quantity, total_amount, original_unit_price, price_change_reason, manual_reason, sort_order';
const RELATED_COLS = 'id, invoice_id, creative_id, cost_type, label, creative_label, manual_reason, unit_price, quantity, total_amount';
const PAGE = 1000;       // PostgREST の 1 回の上限で黙って切れないように
const ID_CHUNK = 100;    // 請求書 ID の .in()（URL 長対策）
const CR_CHUNK = 150;    // CR ID の .in()（uuid 36 文字 × 150 ≒ 5.6KB。請求書エディタと同じ）

function chunk(arr, n) {
  const out = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
}

async function fetchAll(build) {
  const out = [];
  for (let offset = 0; ; offset += PAGE) {
    const { data, error } = await build().order('id').range(offset, offset + PAGE - 1);
    if (error) throw error;
    out.push(...(data || []));
    if (!data || data.length < PAGE) return out;
  }
}

/**
 * 提出済みのメンバー請求書を、明細・発行者つきで読む。
 * @param {object} supabase
 * @param {{ year?: number, month?: number, ids?: string[] }} [opts] ids を渡すとその請求書だけ
 * @returns {Promise<{ invoices: object[], requireReceipt: boolean }>}
 */
async function loadSubmittedInvoices(supabase, opts) {
  const o = opts || {};
  const run = async (withReceipt) => {
    const sel = `${INVOICE_COLS}, issuer:issuer_id(${ISSUER_COLS}), invoice_items(${ITEM_COLS}${withReceipt ? `, ${RCPT.RECEIPT_SELECT}` : ''})`;
    const base = () => {
      let q = onlyMemberInvoices(supabase.from('invoices').select(sel).eq('status', 'submitted'));
      if (o.year != null) q = q.eq('year', o.year);
      if (o.month != null) q = q.eq('month', o.month);
      return q;
    };
    if (Array.isArray(o.ids)) {
      const rows = [];
      for (const part of chunk([...new Set(o.ids)], ID_CHUNK)) rows.push(...await fetchAll(() => base().in('id', part)));
      return rows;
    }
    return fetchAll(base);
  };
  try {
    return { invoices: await run(true), requireReceipt: true };
  } catch (e) {
    // 領収書の列がまだ無い環境（migration 未適用）は、その列を外して読み直す（点検の 5 は行わない）
    if (!RCPT.isMissingReceiptColumnError(e)) throw new Error(e.message || String(e));
    console.warn('[invoice-review] 領収書の列が未反映のため従来の列で読みます:', e.message);
    try {
      return { invoices: await run(false), requireReceipt: false };
    } catch (e2) {
      throw new Error(e2.message || String(e2));
    }
  }
}

/** 点検対象の CR を含む、下書き以外の請求書の行（どの人の分も。人をまたいだ疑いにも使う） */
async function loadRelatedRows(supabase, invoices) {
  const crIds = new Set();
  for (const inv of (invoices || [])) for (const it of (inv.invoice_items || [])) if (it.creative_id) crIds.add(it.creative_id);
  const results = await Promise.all(chunk([...crIds], CR_CHUNK).map(part => fetchAll(() => supabase
    .from('invoice_items')
    .select(`${RELATED_COLS}, inv:invoices!inner(id, status, issuer_id, invoice_number, year, month, invoice_type)`)
    .in('creative_id', part)
    .in('inv.status', IR.RELATED_STATUSES)).catch((e) => { throw new Error(e.message || String(e)); })));
  return results.flat();
}

/**
 * 点検つきの一覧を組み立てる。
 * @param {object} supabase
 * @param {{ year?: number, month?: number, ids?: string[], exclusiveFromYm?: string }} [opts]
 * @returns {Promise<{ invoices: object[], reviews: Map<string, {level, findings}> }>}
 */
async function buildReview(supabase, opts) {
  const o = opts || {};
  const { invoices, requireReceipt } = await loadSubmittedInvoices(supabase, o);
  if (!invoices.length) return { invoices, reviews: new Map() };
  const [relatedRows, usersRes] = await Promise.all([
    loadRelatedRows(supabase, invoices),
    supabase.from('users').select('id, full_name, nickname'),
  ]);
  if (usersRes.error) throw new Error(usersRes.error.message);
  const usersById = new Map((usersRes.data || []).map(u => [u.id, u]));
  const reviews = IR.reviewInvoices({ invoices, relatedRows, usersById, exclusiveFromYm: o.exclusiveFromYm, requireReceipt });
  return { invoices, reviews };
}

/** 承認待ち（提出済みのメンバー請求書）の年月だけ。月の選択肢と「過去月の残り」に使う */
async function loadSubmittedMonths(supabase) {
  try {
    return await fetchAll(() => onlyMemberInvoices(supabase.from('invoices').select('id, year, month').eq('status', 'submitted')));
  } catch (e) {
    throw new Error(e.message || String(e));
  }
}

/** 画面へ返す 1 行（口座の列は含めない） */
function toListRow(inv, review) {
  const items = inv.invoice_items || [];
  const billed = IR.billedAmountOf(inv, items);
  const num = (v) => (v === null || v === undefined ? null : Number(v));
  return {
    id: inv.id,
    invoice_number: inv.invoice_number || null,
    issuer_id: inv.issuer_id || null,
    issuer: inv.issuer ? { id: inv.issuer.id, full_name: inv.issuer.full_name || null, nickname: inv.issuer.nickname || null } : null,
    year: inv.year, month: inv.month,
    tax_mode: inv.tax_mode || 'inclusive',
    withholding_enabled: inv.tax_mode === 'exclusive' ? inv.withholding_enabled !== false : null,
    total_amount: num(inv.total_amount),
    billed_amount: billed,
    expense_amount: billed - (Number(inv.total_amount) || 0),
    payout_amount: inv.tax_mode === 'exclusive' ? num(inv.payout_amount) : null,
    item_count: items.length,
    notes: inv.notes || null,
    submitted_at: inv.submitted_at || null,
    updated_at: inv.updated_at || null,
    review: review || { level: 'ng', findings: [{ code: 'REVIEW_FAILED', level: 'ng', message: '点検できませんでした' }] },
  };
}

module.exports = { loadSubmittedInvoices, loadRelatedRows, buildReview, loadSubmittedMonths, toListRow };
