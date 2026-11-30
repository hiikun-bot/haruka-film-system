// utils/bank-branch-label.js
// 請求書の振込先に出す「支店名」の表記をそろえる純関数。
//
//   支店名は人によって「かわせみ支店」とも「ピアノ」とも登録されている。
//   以前は無条件に「支店」を足していたので「かわせみ支店支店」と二重に出ていた（2026-11 の月末処理で発覚）。
//   すでに「支店」「出張所」「営業部」「本店」で終わっていれば足さず、付いていなければ「支店」を補う。
//
// DB 非依存。UMD 形式:
//   - Node (jest / utils/invoice-pdf.js): require('./bank-branch-label')
//   - ブラウザ: server.js が /js/bank-branch-label.js で配信 → window.BankBranchLabel
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.BankBranchLabel = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // これで終わっていれば「支店」を足さない
  const SUFFIX_RE = /(支店|出張所|営業部|本店)$/;

  /** 支店名 → 表示用（空なら ''）。前後の空白（全角含む）は落とす */
  function branchLabel(name) {
    const s = String(name == null ? '' : name).replace(/^[\s　]+|[\s　]+$/g, '');
    if (!s) return '';
    return SUFFIX_RE.test(s) ? s : `${s}支店`;
  }

  /** 振込先の支店の行（「ピアノ支店 (201)」）。支店名が無ければ '' */
  function branchLine(name, code) {
    const label = branchLabel(name);
    if (!label) return '';
    const c = String(code == null ? '' : code).trim();
    return c ? `${label} (${c})` : label;
  }

  return { branchLabel, branchLine };
});
