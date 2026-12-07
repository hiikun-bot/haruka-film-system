// ADR 063: HFS を開いた直後に画面中央へ出す「承認のお知らせ」の中身を組み立てる純関数。
// - todo   : 自分が承認する番のもの（参加申請・単価・請求書・契約）
// - results: 自分が出した申請の結果（参加申請の承認/見送り・単価の承認/差し戻し）のうち、まだ見ていない通知
// DB を読むのは routes/haruka.js の GET /approvals/launch-summary。ここは並べ替え・判定だけ（テスト用に分離）。

// 結果として扱う通知（notification_logs）の種類。これ以外の未読はポップアップに出さない
const RESULT_LOOKBACK_DAYS = 30;
const RESULT_LIMIT = 20;

// 通知 1 件が「自分の申請の結果」かどうか。結果なら { kind, ok } を返す。違えば null
function classifyResultNotification(n) {
  if (!n || typeof n !== 'object') return null;
  const meta = (n.meta && typeof n.meta === 'object') ? n.meta : {};
  if (n.notification_type === 'project_join_request') {
    if (meta.kind === 'approved') return { kind: 'join_request', ok: true };
    if (meta.kind === 'rejected') return { kind: 'join_request', ok: false };
    return null; // requested（自分宛ての申請が届いた）は todo 側で数える
  }
  if (n.notification_type === 'pricing_approval') {
    if (meta.decision === 'approved') return { kind: 'pricing', ok: true };
    if (meta.decision === 'rejected') return { kind: 'pricing', ok: false };
    return null; // 「💴 単価の承認待ち」（管理者宛て）は todo 側で数える
  }
  return null;
}

// 通知のリンク先。参加申請は申請の画面、単価は案件の見積タブ
function resultLink(n, cls) {
  const meta = (n.meta && typeof n.meta === 'object') ? n.meta : {};
  if (n.link_url) return n.link_url;
  if (cls.kind === 'join_request' && meta.join_request_id) return `/haruka.html?join_request=${encodeURIComponent(meta.join_request_id)}`;
  if (cls.kind === 'pricing' && meta.project_id) return `/haruka.html?project=${encodeURIComponent(meta.project_id)}&tab=estimate`;
  return null;
}

function shapeResults(notifications) {
  const out = [];
  for (const n of Array.isArray(notifications) ? notifications : []) {
    if (!n || n.is_read) continue;
    const cls = classifyResultNotification(n);
    if (!cls) continue;
    out.push({
      notification_id: n.id,
      kind: cls.kind,
      ok: cls.ok,
      title: n.title || '',
      body: n.body || '',
      link_url: resultLink(n, cls),
      created_at: n.created_at || null,
    });
    if (out.length >= RESULT_LIMIT) break;
  }
  return out;
}

const toCount = (v) => Math.max(0, Number(v) || 0);

// 部品をまとめて 1 つの返り値にする。total = todo の件数合計 + 結果の件数（0 ならポップアップを出さない）
function buildLaunchSummary({ joinRequests = [], pricingCount = null, invoiceCount = null, contractCount = null, resultNotifications = [] } = {}) {
  const todo = {
    join_requests: (Array.isArray(joinRequests) ? joinRequests : []).map(r => ({
      id: r.id,
      requester_name: r.requester_name || '',
      client_name: r.client_name || '',
      project_name: r.project_name || '',
      message: r.message || '',
      created_at: r.created_at || null,
    })),
    // null = その人には権限が無く数えていない（画面に行を出さない）
    pricing: pricingCount == null ? null : toCount(pricingCount),
    invoices: invoiceCount == null ? null : toCount(invoiceCount),
    contracts: contractCount == null ? null : toCount(contractCount),
  };
  const results = shapeResults(resultNotifications);
  const todoTotal = todo.join_requests.length + (todo.pricing || 0) + (todo.invoices || 0) + (todo.contracts || 0);
  return { todo, results, todo_total: todoTotal, total: todoTotal + results.length };
}

module.exports = {
  RESULT_LOOKBACK_DAYS,
  RESULT_LIMIT,
  classifyResultNotification,
  shapeResults,
  buildLaunchSummary,
};
