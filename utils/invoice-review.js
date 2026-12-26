// utils/invoice-review.js
// 🧾 提出済みのメンバー請求書の「自動点検」（ADR 058）の純関数。DB には触らない。
//
// 管理者が承認の前に手元のスクリプトで見ていた点を、画面とサーバー（一括承認）で同じ判定にするためのもの。
//   1. 検算            … 明細の合計と、請求書の小計・消費税・税込・源泉・差引お振込額が合うか
//   2. 源泉徴収        … 新方式なのに「なし」になっていないか（法人のメンバーは「なし」が既定なので出さない）
//   3. 二重請求        … 同じ CR × 同じ役割が、同じ人のほかの請求書（下書き以外）にも載っていないか
//                        ＋ 人をまたいだ疑い（utils/invoice-cross-duplicate.js を流用）
//   4. 単価            … 参考単価より高い・低い行、HFS外（手入力）の行、過払いの調整の行、0円の行
//   5. 立替経費        … 領収書が無い行
//   6. 口座            … 発行者の口座情報が総合振込の形式（utils/zengin-format.js の buildBeneficiary）で NG
//
// 結果: { level: 'ok' | 'warn' | 'ng', findings: [{ code, level, message, item_id? }] }
//   ok   … 何も見つからなかった（一括承認の対象にできる）
//   warn … 人の目で確かめてほしい（一括承認には入れない。個別に開いて承認はできる）
//   ng   … 直してもらう必要がある（一括承認はサーバーでも弾く。個別の承認は従来どおりできる）
//
// ⚠️ 時刻ルール: 「いまが何月か」は JST 固定（toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' })）。
//   年月の加減算は utils/invoice-editor.js の addMonthsYm（Date.UTC ベース）。TZ=UTC / Asia/Tokyo で同じ結果になる。
// テスト: tests/utils/invoice-review.test.js
'use strict';

const IE = require('./invoice-editor');
const XD = require('./invoice-cross-duplicate');
const { buildBeneficiary } = require('./zengin-format');
const { isMemberInvoice } = require('./invoice-type');

const LEVEL_RANK = { ok: 0, warn: 1, ng: 2 };
// 一括選択の既定の上限（税込・立替経費込みのご請求金額）。画面で変えられる
const DEFAULT_BULK_MAX_AMOUNT = 30000;
// 二重請求として数える「ほかの請求書」の状態
const RETURNED_STATUS = 'rejected';                  // 差し戻し・ロック解除中（本人が直している途中）
const RELATED_STATUSES = IE.BILLED_STATUSES.concat([RETURNED_STATUS]); // 下書き以外

const yen = (n) => `${Math.trunc(Number(n) || 0).toLocaleString('ja-JP')}円`;
const numOrNull = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Math.round(Number(v)));

function maxLevel(a, b) { return LEVEL_RANK[b] > LEVEL_RANK[a] ? b : a; }

/** 画面・通知で使う名前（「ニックネーム（名前）」。片方しか無ければある方） */
function userLabel(u) {
  if (!u) return '';
  const nick = String(u.nickname || '').trim();
  const full = String(u.full_name || '').trim();
  if (nick && full) return `${nick}（${full}）`;
  return nick || full;
}

/** 行の呼び名（理由の文に入れる） */
function itemName(it) {
  const s = String((it && (it.creative_label || it.label)) || '').trim();
  return s || '（名前のない行）';
}

/** 行の金額。新方式はエディタと同じ計算、旧方式は保存されている total_amount（無ければ 単価×数量） */
function amountOf(invoice, it) {
  if (invoice && invoice.tax_mode === 'exclusive') return IE.lineAmount(it);
  const t = numOrNull(it && it.total_amount);
  if (t !== null) return t;
  const up = numOrNull(it && it.unit_price) || 0;
  const q = Number(it && it.quantity);
  return up * (Number.isFinite(q) && q > 0 ? q : 1);
}

/** 請求書の対象月 'YYYY-MM'（読めなければ null） */
function ymOfInvoice(inv) { return inv ? IE.ymOf(inv.year, inv.month) : null; }

/**
 * 1 件の請求書を点検する。
 * @param {object} p
 * @param {object}   p.invoice   invoices 行（tax_mode / withholding_enabled / *_amount / year / month）
 * @param {object[]} p.items     invoice_items
 * @param {object}   [p.issuer]  users 行（business_type と口座の列）
 * @param {object[]} [p.sameIssuerRows]  同じ人のほかの請求書（下書き以外）の行
 *        { creative_id, cost_type, invoice_id, invoice_number, status, year, month }
 * @param {object[]} [p.crossFindings]   人をまたいだ二重請求の疑い { item_id, message }
 * @param {string}   [p.exclusiveFromYm] 新方式の開始月（'2026-10'）
 * @param {boolean}  [p.requireReceipt]  false なら領収書の列を見ない（列がまだ無い環境）
 * @returns {{ level: 'ok'|'warn'|'ng', findings: Array<{code, level, message, item_id?}> }}
 */
function reviewInvoice(p) {
  const invoice = (p && p.invoice) || {};
  const items = (p && p.items) || [];
  const findings = [];
  const add = (level, code, message, it) => {
    const f = { code, level, message };
    if (it && it.id) f.item_id = it.id;
    findings.push(f);
  };
  const exclusive = invoice.tax_mode === 'exclusive';

  // ---- 1. 検算 ----
  if (!items.length) add('ng', 'EMPTY', '明細がありません');
  if (exclusive) {
    for (const it of items) {
      const stored = numOrNull(it.total_amount);
      const calc = IE.lineAmount(it);
      if (stored !== null && stored !== calc) {
        add('ng', 'ITEM_AMOUNT_MISMATCH', `「${itemName(it)}」の金額（${yen(stored)}）が、単価×数量（${yen(calc)}）と合いません`, it);
      }
    }
    const t = IE.computeTotals(items, { withholding_enabled: invoice.withholding_enabled !== false });
    const pairs = [
      ['小計（税抜）', invoice.subtotal_amount, t.subtotal],
      ['消費税', invoice.tax_amount, t.tax],
      ['税込', invoice.total_amount, t.total],
      ['源泉徴収', invoice.withholding_amount, t.withholding],
      ['差引お振込額', invoice.payout_amount, t.payout],
    ];
    const bad = pairs.filter(([, stored, calc]) => (numOrNull(stored) || 0) !== calc);
    if (items.length && bad.length) {
      add('ng', 'TOTAL_MISMATCH', `検算が合いません（${bad.map(([name, stored, calc]) => `${name}: 請求書 ${yen(stored)} / 明細から計算 ${yen(calc)}`).join('、')}）`);
    }
    if (t.subtotal < 0) add('ng', 'NEGATIVE_SUBTOTAL', `過払いの調整を引くと報酬（税抜）がマイナスです（${yen(t.subtotal)}）`);
  } else if (items.length) {
    // 旧方式（内税）: 明細の合計＝請求額。古い請求書は手で直したものもあるので「要確認」に留める
    const sum = items.reduce((s, it) => s + amountOf(invoice, it), 0);
    const total = numOrNull(invoice.total_amount) || 0;
    if (sum !== total) {
      add('warn', 'LEGACY_TOTAL_MISMATCH', `明細の合計（${yen(sum)}）と請求額（${yen(total)}）が合いません（旧方式の請求書）`);
    }
  }

  // ---- 2. 源泉徴収 ----
  const issuer = p && p.issuer;
  if (exclusive && invoice.withholding_enabled === false && !(issuer && issuer.business_type === 'corporation')) {
    add('warn', 'WITHHOLDING_OFF', '源泉徴収が「なし」になっています（法人以外は原則「あり」）');
  }
  const ym = ymOfInvoice(invoice);
  if (!exclusive && ym && p && p.exclusiveFromYm && IE.isExclusiveYm(ym, p.exclusiveFromYm)) {
    add('warn', 'LEGACY_TAX_MODE', '新方式（税抜＋源泉）の月ですが、旧方式（内税・源泉なし）で作られています');
  }

  // ---- 3. 二重請求 ----
  const seen = new Set();
  const others = (p && p.sameIssuerRows) || [];
  for (const it of items) {
    if (!it.creative_id || !it.cost_type) continue;
    const key = IE.billedKey(it.creative_id, it.cost_type);
    if (seen.has(key)) add('ng', 'DUPLICATE_IN_INVOICE', `「${itemName(it)}」が、この請求書の中で重複しています`, it);
    seen.add(key);
    const reported = new Set();
    for (const o of others) {
      if (o.creative_id !== it.creative_id || o.cost_type !== it.cost_type) continue;
      if (!o.invoice_id || o.invoice_id === invoice.id || reported.has(o.invoice_id)) continue;
      reported.add(o.invoice_id);
      const where = `${o.invoice_number || '別の請求書'}${o.year && o.month ? `・${o.year}年${o.month}月分` : ''}`;
      if (o.status === RETURNED_STATUS) {
        add('warn', 'DUPLICATE_RETURNED', `「${itemName(it)}」が、差し戻し・ロック解除中の別の請求書（${where}）にも載っています`, it);
      } else {
        add('ng', 'DUPLICATE_BILLED', `「${itemName(it)}」が、すでに別の請求書（${where}）で提出されています（二重請求）`, it);
      }
    }
  }
  for (const c of ((p && p.crossFindings) || [])) {
    const f = { code: 'CROSS_MEMBER_DUPLICATE', level: 'warn', message: c.message };
    if (c.item_id) f.item_id = c.item_id;
    findings.push(f);
  }

  // ---- 4. 単価 ----
  for (const it of items) {
    const amount = amountOf(invoice, it);
    if (IE.isAdjustmentLine(it)) {
      add('warn', 'ADJUSTMENT_LINE', `過払いの調整の行があります（「${itemName(it)}」${yen(amount)}${it.manual_reason ? `・理由: ${it.manual_reason}` : ''}）`, it);
      continue;
    }
    if (IE.isManualLine(it)) {
      add('warn', 'MANUAL_LINE', `HFS外（手入力）の行があります（「${itemName(it)}」${yen(amount)}${it.manual_reason ? `・理由: ${it.manual_reason}` : ''}）`, it);
    }
    if (amount === 0) add('warn', 'ZERO_AMOUNT', `0円の行があります（「${itemName(it)}」）`, it);
    if (IE.isCrLine(it)) {
      const ref = numOrNull(it.original_unit_price);
      const up = numOrNull(it.unit_price);
      if (ref !== null && ref > 0 && up !== null && up !== ref) {
        const why = String(it.price_change_reason || '').trim();
        add('warn', up > ref ? 'PRICE_OVER_REFERENCE' : 'PRICE_UNDER_REFERENCE',
          `「${itemName(it)}」の単価 ${yen(up)} が参考単価 ${yen(ref)} より${up > ref ? '高い' : '低い'}です${why ? `（理由: ${why}）` : ''}`, it);
      }
    }
  }

  // ---- 5. 立替経費の領収書 ----
  if (!(p && p.requireReceipt === false)) {
    for (const it of items) {
      if (!IE.isManualExpenseLine(it)) continue;
      const st = IE.normalizeReceiptStatus(it.receipt_status);
      if (st === IE.RECEIPT_ATTACHED && String(it.receipt_file_id || '').trim()) continue;
      const why = st === IE.RECEIPT_MISSING ? String(it.receipt_missing_reason || '').trim() : '';
      add('warn', 'RECEIPT_MISSING', `立替経費「${itemName(it)}」（${yen(amountOf(invoice, it))}）に領収書がありません${why ? `（本人の理由: ${why}）` : ''}`, it);
    }
  }

  // ---- 6. 口座 ----
  if (!issuer) {
    add('ng', 'ISSUER_MISSING', '請求者（メンバー）が見つかりません');
  } else {
    const bene = buildBeneficiary(issuer);
    if (!bene.ok) {
      // 入力値（口座番号など）は文面に出さない
      const reasons = bene.errors.map(e => String(e).replace(/（[^）]*）/g, '')).join('・');
      add('ng', 'BANK_INFO_NG', `振込先の口座情報に不備があります（${reasons}）。本人にメンバー情報を直してもらってください`);
    }
  }

  let level = 'ok';
  for (const f of findings) level = maxLevel(level, f.level);
  return { level, findings };
}

/**
 * 複数の請求書をまとめて点検する（一覧・一括承認の両方がこれを呼ぶ）。
 * @param {object} p
 * @param {object[]} p.invoices     提出済みの請求書（invoice_items と issuer を埋め込んだ行）
 * @param {object[]} [p.relatedRows] 点検対象の CR を含む、下書き以外の請求書の行（どの人の分も）
 *        { id, invoice_id, creative_id, cost_type, label, creative_label, manual_reason, unit_price, quantity, total_amount,
 *          inv: { id, status, issuer_id, invoice_number, year, month, invoice_type } }
 * @param {Map<string, {full_name?, nickname?}>} [p.usersById]
 * @param {string}  [p.exclusiveFromYm]
 * @param {boolean} [p.requireReceipt]
 * @returns {Map<string, {level, findings}>}
 */
function reviewInvoices(p) {
  const invoices = (p && p.invoices) || [];
  const usersById = (p && p.usersById) || new Map();
  const reviewIds = new Set(invoices.map(v => v.id));
  const related = ((p && p.relatedRows) || []).filter(r => r && r.inv && isMemberInvoice(r.inv) && RELATED_STATUSES.includes(r.inv.status));

  // 同じ人のほかの請求書の行（発行者ごと）
  const byIssuer = new Map();
  for (const r of related) {
    if (!r.creative_id || !r.cost_type || !r.inv.issuer_id) continue;
    if (!byIssuer.has(r.inv.issuer_id)) byIssuer.set(r.inv.issuer_id, []);
    byIssuer.get(r.inv.issuer_id).push({
      creative_id: r.creative_id, cost_type: r.cost_type, invoice_id: r.inv.id,
      invoice_number: r.inv.invoice_number, status: r.inv.status, year: r.inv.year, month: r.inv.month,
    });
  }

  // 人をまたいだ疑い（utils/invoice-cross-duplicate.js）。対象は提出済み・承認済みの行だけ
  const xdItems = new Map();
  const putXd = (it, inv) => {
    if (!it || !it.id || xdItems.has(it.id) || !inv || !inv.issuer_id) return;
    xdItems.set(it.id, {
      id: it.id, invoice_id: inv.id, invoice_number: inv.invoice_number, issuer_id: inv.issuer_id,
      year: inv.year, month: inv.month, creative_id: it.creative_id || null,
      creative_name: it.creative_id ? (it.creative_label || '') : '',
      cost_type: it.cost_type, label: it.label, creative_label: it.creative_label, manual_reason: it.manual_reason,
      unit_price: it.unit_price, quantity: it.quantity, total_amount: it.total_amount,
    });
  };
  for (const inv of invoices) for (const it of (inv.invoice_items || [])) putXd(it, inv);
  for (const r of related) if (IE.BILLED_STATUSES.includes(r.inv.status)) putXd(r, r.inv);
  const crossByInvoice = new Map();
  const seenPair = new Set();
  const months = new Map();
  for (const inv of invoices) {
    const ym = ymOfInvoice(inv);
    if (ym) months.set(ym, { year: Number(inv.year), month: Number(inv.month) });
  }
  const xdList = Array.from(xdItems.values());
  for (const m of months.values()) {
    for (const f of XD.findCrossMemberDuplicates({ items: xdList, year: m.year, month: m.month, usersById })) {
      const pair = [f.a.id, f.b ? f.b.id : `user:${f.b_issuer_id}`].sort().join('|');
      if (seenPair.has(pair)) continue;
      seenPair.add(pair);
      const sides = [[f.a, f.b, f.b ? f.b.issuer_id : f.b_issuer_id]];
      if (f.b) sides.push([f.b, f.a, f.a.issuer_id]);
      for (const [mine, other, otherIssuer] of sides) {
        if (!reviewIds.has(mine.invoice_id)) continue;
        const who = userLabel(usersById.get(otherIssuer)) || '別のメンバー';
        const where = other ? `の請求書（${other.invoice_number || '番号なし'}・${other.year}年${other.month}月分）` : '';
        if (!crossByInvoice.has(mine.invoice_id)) crossByInvoice.set(mine.invoice_id, []);
        crossByInvoice.get(mine.invoice_id).push({
          item_id: mine.id,
          message: `「${itemName(mine)}」: ${who}さん${where}と重なっている疑いがあります（${f.reason}）`,
        });
      }
    }
  }

  const out = new Map();
  for (const inv of invoices) {
    out.set(inv.id, reviewInvoice({
      invoice: inv,
      items: inv.invoice_items || [],
      issuer: inv.issuer || null,
      sameIssuerRows: (byIssuer.get(inv.issuer_id) || []).filter(r => r.invoice_id !== inv.id),
      crossFindings: crossByInvoice.get(inv.id) || [],
      exclusiveFromYm: p && p.exclusiveFromYm,
      requireReceipt: p && p.requireReceipt,
    }));
  }
  return out;
}

/** いまの JST の年月 'YYYY-MM' */
function jstYmOf(now) {
  const d = now instanceof Date ? now : new Date(now || Date.now());
  return d.toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' }).slice(0, 7);
}

/**
 * 過去月に残っている「提出済み」（承認待ち）を数える。
 * 月末締め・翌月末払いなので、いま処理している対象月＝先月（JST）。それより前の月の承認待ちを「残っている」と数える。
 *   例: 2026-11-30（JST）→ いまの対象は 2026年10月分。2026年9月分以前の提出済みが「残り」
 * @param {Array<{year, month}>} rows 提出済みのメンバー請求書
 * @param {Date|string|number} [now]
 * @returns {{ count: number, before_ym: string, latest: {year, month}|null, months: Array<{year, month, count}> }}
 *   before_ym … この月より前が対象（＝いまの対象月）。latest … 残りのうち一番新しい月（「◯月分以前に」の ◯）
 */
function summarizeStale(rows, now) {
  const currentTarget = IE.addMonthsYm(jstYmOf(now), -1);
  const byYm = new Map();
  let count = 0;
  for (const r of (rows || [])) {
    const ym = IE.ymOf(r && r.year, r && r.month);
    if (ym && ym >= currentTarget) continue;
    count++;
    const key = ym || '0000-00'; // 年月の無い古い行も「残り」に数える
    if (!byYm.has(key)) byYm.set(key, { year: ym ? Number(r.year) : null, month: ym ? Number(r.month) : null, count: 0 });
    byYm.get(key).count++;
  }
  const keys = Array.from(byYm.keys()).sort().reverse();
  const months = keys.map(k => byYm.get(k));
  const latest = months.find(m => m.year != null) || null;
  return { count, before_ym: currentTarget, latest: latest ? { year: latest.year, month: latest.month } : null, months };
}

/** ご請求金額（税込）＝ 報酬の税込 ＋ 立替経費（実費）。一括選択の上限はこの額で比べる */
function billedAmountOf(invoice, items) {
  const total = numOrNull(invoice && invoice.total_amount) || 0;
  if (!invoice || invoice.tax_mode !== 'exclusive') return total;
  return total + (Array.isArray(items) ? IE.computeTotals(items).expense : IE.expenseOfInvoice(invoice));
}

module.exports = {
  DEFAULT_BULK_MAX_AMOUNT, RELATED_STATUSES, LEVEL_RANK,
  reviewInvoice, reviewInvoices, summarizeStale, billedAmountOf, userLabel, jstYmOf,
};
