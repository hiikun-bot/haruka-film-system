// 単価・請求額を「見てよい人にだけ返す」ための判定と絞り込み（純関数・ADR 015 B）。
//
// 見え方は 2 段（どちらも実効ロールの権限で判定する。role の直書きはしない）
//   canViewClientPrice … クライアントへの請求単価・請求額。権限 project.client_price
//   canViewAllCosts    … メンバーへの支払単価（全員分）。単価を編集できる人
//                        ＝ project.pricing_edit / project.create_edit / project.pricing_approve のどれか
// canViewAllCosts が無い人には「自分あての行」だけを返す。
//
// 画面で隠すだけでは、通信の中身から読めてしまう。金額を返す API は必ずここを通すこと。

const COST_VIEW_KEYS = ['project.pricing_edit', 'project.create_edit', 'project.pricing_approve'];

// クライアントへの請求にかかわる項目名。入れ子の中にあっても落とす
const CLIENT_PRICE_FIELDS = new Set([
  'client_unit_price', 'line_client_unit_price', 'override_client_amount', 'client_fee', 'client_amount',
]);

/** codes（実効ロール）から見える範囲を決める。hasPermission は roleCodesHavePermission を渡す */
async function resolvePriceVisibility(codes, hasPermission) {
  const [client, ...costs] = await Promise.all(
    ['project.client_price', ...COST_VIEW_KEYS].map(key => hasPermission(codes, key)));
  return { canViewClientPrice: client === true, canViewAllCosts: costs.some(v => v === true) };
}

/** 請求側の項目を、入れ子もふくめて取り除いた写しを返す（元の値は変えない） */
function stripClientPrices(value) {
  if (Array.isArray(value)) return value.map(stripClientPrices);
  if (!value || typeof value !== 'object' || value instanceof Date) return value;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (!CLIENT_PRICE_FIELDS.has(k)) out[k] = stripClientPrices(v);
  }
  return out;
}

/** 支払側の行を絞る。全員分を見られない人には、自分が支払先の行だけ */
function visibleCostRows(rows, vis, userId, payeeKey = 'user_id') {
  const list = Array.isArray(rows) ? rows : [];
  if (vis.canViewAllCosts) return list;
  return list.filter(r => !!userId && !!r && String(r[payeeKey] || '') === String(userId));
}

/** 成果物グループ（line）1 行。承認前の控え（pricing_prev_snapshot）にも単価が入っている */
function visibleLine(line, vis, userId) {
  if (!line) return line;
  const out = { ...line };
  if (!vis.canViewAllCosts) {
    if ('pricing_prev_snapshot' in out) out.pricing_prev_snapshot = null;
    for (const key of ['project_estimate_line_costs', 'line_costs']) {
      if (key in out) out[key] = visibleCostRows(out[key], vis, userId);
    }
  }
  if (vis.canViewClientPrice) return out;
  const snap = out.pricing_prev_snapshot;
  if (snap && typeof snap === 'object') {
    // 各月の控え（installments）は請求額と支払額が混ざるので、まるごと外す（従来どおり）
    const { installments: _i, ...rest } = snap;
    out.pricing_prev_snapshot = rest;
  }
  return stripClientPrices(out);
}

/** 固定費・追加収入。追加収入＝請求側、経費＝支払側 */
function visibleFixedItems(rows, vis, userId) {
  return (Array.isArray(rows) ? rows : []).filter(r => (r && r.item_type === 'revenue'
    ? vis.canViewClientPrice
    : visibleCostRows([r], vis, userId, 'paid_to_user_id').length > 0));
}

/** 編集履歴。単価の上書きの記録は旧値・新値に金額が入っている */
function visibleEditLogs(rows, vis) {
  return (Array.isArray(rows) ? rows : []).filter(r => {
    const field = String((r && r.field_name) || '');
    if (!field.startsWith('rate_override:')) return true;
    return field === 'rate_override:override_client_amount' ? vis.canViewClientPrice : vis.canViewAllCosts;
  });
}

module.exports = {
  resolvePriceVisibility, stripClientPrices, visibleCostRows, visibleLine, visibleFixedItems, visibleEditLogs,
};
