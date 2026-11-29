// utils/invoice-unlock.js
// メンバー請求書の「提出後に直すためのロック解除」（ADR 046 追補 2026-11-22）の純関数。
//
//   ・管理者が提出済みの請求書を本人が直せる状態（status='rejected'）へ戻すとき、
//     「修正のためロックを外す（unlock）」と「不備で差し戻す（reject）」を区別する。
//     DB 列は足さず、invoices.rejection_reason の先頭の固定文言（UNLOCK_PREFIX）で見分ける。
//   ・本人・管理者へ送る通知文面、理由の検証、本人が「提出後に直したい」で自分でロックを外せるかの判定。
//
// 金額・明細・PDF・源泉の計算には関わらない。
//
// DB 非依存。UMD 形式:
//   - Node (jest / routes): require('../utils/invoice-unlock')
//   - ブラウザ: server.js が /js/invoice-unlock.js で配信 → window.InvoiceUnlockUtils
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.InvoiceUnlockUtils = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const KIND_UNLOCK = 'unlock';
  const KIND_REJECT = 'reject';

  // rejection_reason の先頭に付ける固定文言。一度使い始めたら変えない（DB に文字列で残るため）。
  const UNLOCK_PREFIX = '修正のためロック解除: ';
  // 末尾の空白の有無・コロンの全角/半角が違っても unlock と読めるようにする
  const UNLOCK_PREFIX_RE = /^修正のためロック解除\s*[:：]\s*/;

  const REASON_MAX = 500;
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  // 請求書 id（UUID）として使ってよい値か。リンクの ?invoice= / &invoice_unlock= を API に渡す前に確かめる
  function isInvoiceId(v) {
    return typeof v === 'string' && UUID_RE.test(v);
  }

  // Chatwork 記法（[info] [To:123] [toall] など）として解釈されないよう、角かっこを全角にする。
  // 理由・名前など、人が入力した文字を通知文へ入れる前に必ず通す。
  function escapeChatwork(v) {
    return String(v == null ? '' : v).replace(/\[/g, '［').replace(/\]/g, '］');
  }
  // Slack の mrkdwn で特別な意味を持つ & < > を逃がす（<!channel> や <url|文字> を作らせない）
  function escapeSlack(v) {
    return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function normalizeKind(kind) {
    return String(kind || '').trim() === KIND_UNLOCK ? KIND_UNLOCK : KIND_REJECT;
  }

  // 理由（必須）。改行コードをそろえ、前後の空白を落とす。
  function validateReason(raw, opts) {
    const max = (opts && opts.max) || REASON_MAX;
    const label = (opts && opts.label) || '理由';
    if (raw != null && typeof raw !== 'string') return { error: `${label}は文字で入力してください` };
    const value = String(raw == null ? '' : raw).replace(/\r\n?/g, '\n').trim();
    if (!value) return { error: `${label}を入力してください` };
    // 固定文言「修正のためロック解除:」だけ（本文なし）は理由として認めない
    if (!value.replace(UNLOCK_PREFIX_RE, '').trim()) return { error: `${label}を入力してください` };
    if (value.length > max) return { error: `${label}は${max}文字以内で入力してください` };
    return { value };
  }

  // DB（invoices.rejection_reason）へ入れる文字列。unlock は先頭に固定文言を付ける。
  function buildRejectionReason(kind, reason) {
    const body = String(reason == null ? '' : reason).replace(UNLOCK_PREFIX_RE, '').trim();
    return normalizeKind(kind) === KIND_UNLOCK ? `${UNLOCK_PREFIX}${body}` : body;
  }

  // rejection_reason から種別と本文を取り出す。
  function parseRejectionReason(stored) {
    const s = String(stored == null ? '' : stored);
    if (UNLOCK_PREFIX_RE.test(s)) return { kind: KIND_UNLOCK, reason: s.replace(UNLOCK_PREFIX_RE, '').trim() };
    return { kind: KIND_REJECT, reason: s.trim() };
  }

  function isUnlockReason(stored) {
    return parseRejectionReason(stored).kind === KIND_UNLOCK;
  }

  // メンバー請求書（invoice_type が 'member' または未設定）だけが対象。クライアント宛ての請求書は対象外。
  function isMemberInvoice(inv) {
    if (!inv) return false;
    const t = inv.invoice_type;
    return t == null || t === '' || t === 'member';
  }

  // 「2026年10月分」。年月が無い請求書は空文字。
  function invoiceMonthLabel(inv) {
    const y = Number(inv && inv.year);
    const m = Number(inv && inv.month);
    if (!Number.isFinite(y) || !Number.isFinite(m) || y <= 0 || m < 1 || m > 12) return '';
    return `${y}年${m}月分`;
  }

  // 画面に出す状態の見え方。unlock で戻した請求書は「差し戻し」の赤ではなく落ち着いた色にする。
  function returnedDisplay(inv) {
    if (!inv || inv.status !== 'rejected') return null;
    const p = parseRejectionReason(inv.rejection_reason);
    if (p.kind === KIND_UNLOCK) {
      return {
        kind: KIND_UNLOCK,
        statusLabel: '修正できます',
        heading: '修正できる状態です',
        note: '直したら、もう一度提出してください。',
        reason: p.reason,
        color: '#0F766E', bg: '#F0FDFA', border: '#99F6E4',
      };
    }
    return {
      kind: KIND_REJECT,
      statusLabel: '差し戻し',
      heading: '差し戻し理由',
      note: '',
      reason: p.reason,
      color: '#A32D2D', bg: '#FFEBEE', border: '#F09595',
    };
  }

  // 本人が「提出後に直したい」で自分でロックを外せるか（ADR 046 追補 2026-11-30。それまでは管理者への申請だった）。
  // 提出済み（submitted）の自分のメンバー請求書だけ。承認済み（approved）は不可＝管理者の「承認」が歯止め。
  function unlockRequestError(inv, userId) {
    if (!inv) return { status: 404, error: '請求書が見つかりません' };
    if (!userId || String(inv.issuer_id || '') !== String(userId)) {
      return { status: 403, error: '自分の請求書だけ直せます' };
    }
    if (!isMemberInvoice(inv)) return { status: 400, error: 'この請求書は対象外です' };
    if (inv.status === 'approved') {
      return { status: 400, error: '承認済みの請求書は自分では戻せません。管理者に直接相談してください' };
    }
    if (inv.status === 'draft' || inv.status === 'rejected') {
      return { status: 400, error: 'この請求書はすでに修正できる状態です。請求書を開いて直してください' };
    }
    if (inv.status !== 'submitted') return { status: 400, error: '提出済みの請求書だけ戻せます' };
    return null;
  }

  // 管理者が戻せる（差し戻し／ロック解除できる）状態か。提出済みだけ。
  function canReturnToMember(inv) {
    return !!inv && inv.status === 'submitted';
  }

  // ---- 文面 ----

  // 本人へ: 管理者が請求書を修正できる状態に戻した
  function buildReturnedMessage(params) {
    const p = params || {};
    const kind = normalizeKind(p.kind);
    const month = invoiceMonthLabel(p.invoice);
    const what = `${month ? month + 'の' : ''}請求書`;
    const numberRaw = p.invoice && p.invoice.invoice_number ? `（${p.invoice.invoice_number}）` : '';
    const reason = String(p.reason || '').trim();
    const title = kind === KIND_UNLOCK
      ? `🔓 ${what}を修正できるようにしました`
      : `↩︎ ${what}が差し戻されました`;
    // 人が入力した文字（理由）と請求書番号は、送り先ごとの記法として解釈されないように逃がす
    const build = (escFn) => {
      const number = escFn(numberRaw);
      const lead = kind === KIND_UNLOCK
        ? `${what}${number}のロックを外しました。いまは修正できる状態です。`
        : `${what}${number}に確認してほしい点があり、差し戻しました。`;
      const reasonLine = `${kind === KIND_UNLOCK ? 'メモ' : '理由'}: ${escFn(reason) || '（記載なし）'}`;
      return { lead, reasonLine };
    };
    const howTo = '請求書（マイページ）から開いて直し、もう一度提出してください。';
    const caution = '※ もう一度提出するまで、この請求書は提出済みの扱いになりません。';
    const plain = build(v => v);
    const cw = build(escapeChatwork);
    const sl = build(escapeSlack);
    const urlLine = p.url ? `開く: ${p.url}` : '';
    return {
      title,
      // ベル（画面側でエスケープして表示する）
      body: [plain.reasonLine, howTo].join('\n'),
      chatwork: `[info][title]${title}[/title]${[cw.lead, cw.reasonLine, howTo, caution].concat(urlLine ? [urlLine] : []).join('\n')}[/info]`,
      slack: [`*${title}*`, sl.lead, sl.reasonLine, howTo, caution].concat(p.url ? [`<${p.url}|請求書を開く>`] : []).join('\n'),
    };
  }

  // 管理者へ: 本人が提出済みの請求書のロックを自分で外した（お知らせ。ADR 046 追補 2026-11-30）
  function buildSelfUnlockedMessage(params) {
    const p = params || {};
    const month = invoiceMonthLabel(p.invoice);
    const number = p.invoice && p.invoice.invoice_number ? `（${escapeChatwork(p.invoice.invoice_number)}）` : '';
    const title = '🔓 提出済みの請求書を、本人が直せる状態に戻しました';
    const lines = [
      `戻した人: ${escapeChatwork(String(p.requesterName || '').trim()) || '不明'}さん`,
      `請求書: ${month || '（年月不明）'}${number}`,
      `理由: ${escapeChatwork(String(p.reason || '').trim()) || '（記載なし）'}`,
      'もう一度提出されるまで、この請求書は提出済みの扱いになりません（請求書フォルダの PDF もいったん外れています）。',
      'お知らせのみで、対応は不要です。これ以上直されたくない請求書は「承認」すると、本人は戻せなくなります。',
    ];
    if (p.url) lines.push(`開く: ${p.url}`);
    return { title, chatwork: `[info][title]${title}[/title]${lines.join('\n')}[/info]` };
  }

  return {
    KIND_UNLOCK, KIND_REJECT, UNLOCK_PREFIX, REASON_MAX,
    isInvoiceId, escapeChatwork, escapeSlack,
    normalizeKind, validateReason, buildRejectionReason, parseRejectionReason, isUnlockReason,
    isMemberInvoice, invoiceMonthLabel, returnedDisplay,
    unlockRequestError, canReturnToMember,
    buildReturnedMessage, buildSelfUnlockedMessage,
  };
});
