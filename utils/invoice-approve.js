// utils/invoice-approve.js
// 🧾 請求書の承認（submitted → approved）を 1 か所にまとめる（ADR 058）。
// 個別の承認（POST /invoices/:id/approve）と一括承認（POST /admin/invoices/bulk-approve）が同じ更新を使う。
//
// - 提出済みのものだけ承認する（条件付き更新）。別の画面でロック解除・差し戻しされた請求書を、
//   古い一覧の「承認」で承認済みに上書きしない（ADR 046 追補 2026-11-22）
// - expectedTotal を渡すと「金額（total_amount）が一覧に出ていたときと同じ」も更新の条件に入れる（一括承認用）
// - 承認に通知などの副作用は無い（従来どおり。status / approved_at / approved_by / updated_at を書くだけ）
'use strict';

/**
 * @param {object} supabase
 * @param {object} p
 * @param {string} p.id            請求書 ID
 * @param {string|null} p.approverId 承認した人（req.user.id）
 * @param {number} [p.expectedTotal] 一覧に出ていた total_amount（渡したときだけ照合する）
 * @returns {Promise<{ ok: true, invoice: object } | { ok: false, status: number, code: string, error: string }>}
 */
async function approveSubmittedInvoice(supabase, p) {
  const id = p && p.id;
  const hasExpected = p && p.expectedTotal !== undefined && p.expectedTotal !== null;
  const nowIso = new Date().toISOString();
  let q = supabase
    .from('invoices')
    .update({ status: 'approved', approved_at: nowIso, approved_by: (p && p.approverId) || null, updated_at: nowIso })
    .eq('id', id)
    .eq('status', 'submitted');
  if (hasExpected) q = q.eq('total_amount', Number(p.expectedTotal));
  const { data, error } = await q.select().maybeSingle();
  if (error) return { ok: false, status: 500, code: 'DB_ERROR', error: error.message };
  if (data) return { ok: true, invoice: data };

  const { data: cur } = await supabase.from('invoices').select('id, status, total_amount').eq('id', id).maybeSingle();
  if (!cur) return { ok: false, status: 404, code: 'NOT_FOUND', error: '請求書が見つかりません' };
  if (cur.status === 'submitted' && hasExpected) {
    return { ok: false, status: 409, code: 'AMOUNT_CHANGED', error: '一覧を開いたあとに金額が変わりました。画面を更新して確かめてください' };
  }
  return { ok: false, status: 409, code: 'NOT_SUBMITTED', error: '提出済みの請求書だけ承認できます。画面を更新してください' };
}

module.exports = { approveSubmittedInvoice };
