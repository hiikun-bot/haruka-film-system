// utils/payout-prep.js — 🏦 月末の支払い準備（ADR 060）の純関数
// =============================================================
// DB・HTTP 非依存。routes/payout-prep.js が取ってきた行を渡して、
//   1) 承認済みの請求書 × 振込記録（payout_records の paid）→「まだ払っていない分」を人ごとにまとめる
//   2) GMOあおぞらネット銀行「一括振込（WEBアップロード）」の CSV を作る（Shift_JIS・CRLF・ヘッダーなし）
//   3) 口座の不備を先に知らせる
//   4) 着金日（土日祝は不可）を検証し、振込記録に付ける値を組み立てる
// を行う。口座の変換・金額の決め方・台帳スナップショットは ADR 054 の純関数をそのまま使う
// （utils/zengin-format.js / utils/bank-transfer-plan.js）。二重の仕組みは作らない。
// テスト: tests/utils/payout-prep.test.js
// =============================================================

const { buildBeneficiary, maskAccountNumber, accountTypeLabel, normalizeBeneficiaryName } = require('./zengin-format');
const plan = require('./bank-transfer-plan');
const { isMemberInvoice } = require('./invoice-type');
const { buildPayoutMessage, buildPayoutDetailMessage } = require('./payout');

const PAYABLE_INVOICE_STATUS = 'approved';
const PENDING_INVOICE_STATUS = 'submitted';
const DEFAULT_LOOKBACK_MONTHS = 6;
const MAX_LOOKBACK_MONTHS = 24;
const PAID_DATE_MAX_FUTURE_DAYS = 45;
const PAID_DATE_MAX_PAST_DAYS = 92;
const MEMO_MAX = 200;

const monthIndex = (y, m) => Number(y) * 12 + (Number(m) - 1);
const ymKey = (y, m) => `${Number(y)}-${String(Number(m)).padStart(2, '0')}`;
const recordKey = (userId, y, m) => `${userId}|${ymKey(y, m)}`;

/** lookback か月前（当月を含めて lookback+1 か月）より古い月は一覧に出さない */
function minMonthIndex(todayJst, lookbackMonths) {
  const y = Number(String(todayJst).slice(0, 4));
  const m = Number(String(todayJst).slice(5, 7));
  return monthIndex(y, m) - clampLookback(lookbackMonths);
}

function clampLookback(v) {
  const n = parseInt(v, 10);
  if (!Number.isFinite(n) || n < 1) return DEFAULT_LOOKBACK_MONTHS;
  return Math.min(n, MAX_LOOKBACK_MONTHS);
}

/**
 * 振込用の口座（全銀形式）。振込用カナ名義（users.transfer_holder_kana・ADR 060 Stage 2）があればそれを受取人名に使う。
 * 無ければ従来どおり口座名義（account_holder_kana）から作る。
 * @returns {{ ok, item, errors, warnings, name_source: 'transfer'|'account', name_needs_check: boolean }}
 */
function beneficiaryOf(user) {
  const u = user || {};
  const transferKana = String(u.transfer_holder_kana || '').trim();
  const src = transferKana ? { ...u, account_holder_kana: transferKana } : u;
  const b = buildBeneficiary(src);
  const nameSource = transferKana ? 'transfer' : 'account';
  // 口座名義に漢字など振込に使えない文字が入っていて除いた＝屋号つき口座などで、そのままでは銀行が受け付けない名義の可能性が高い
  const stripped = b.warnings.some(w => w.includes('使えない文字'));
  return { ...b, name_source: nameSource, name_needs_check: !transferKana && stripped };
}

/**
 * 承認済みのメンバー請求書と振込記録から「まだ払っていない分」を人ごとにまとめる。
 * 同じ人の複数の請求書（過去月の出し忘れ分など）は 1 行に合算する（内訳は months[]）。
 *
 * @param {object} p
 * @param {Array<object>} p.invoices        メンバー請求書（status が approved / submitted。expense_amount 付きでもよい）
 * @param {Array<object>} p.payoutRecords   payout_records（id, user_id, year, month, status, invoice_amount）
 * @param {Array<object>} p.users           users（口座列・is_active・bank_info_updated_at・あれば transfer_holder_kana）
 * @param {Set<string>|Array<string>} [p.blockedKeys] 総合振込（ADR 054）を依頼中・完了の `user|YYYY-MM`
 * @param {string} p.todayJst               'YYYY-MM-DD'（JST）
 * @param {number} [p.lookbackMonths]
 * @param {number} [p.now]
 * @returns {{ rows: Array<object>, summary: object }}
 */
function buildUnpaidRows({ invoices, payoutRecords, users, blockedKeys, todayJst, lookbackMonths = DEFAULT_LOOKBACK_MONTHS, now = Date.now() }) {
  const userById = new Map((users || []).map(u => [u.id, u]));
  const blocked = blockedKeys instanceof Set ? blockedKeys : new Set(blockedKeys || []);
  const minIdx = minMonthIndex(todayJst, lookbackMonths);

  const recByKey = new Map();
  for (const r of payoutRecords || []) {
    if (!r || !r.user_id) continue;
    recByKey.set(recordKey(r.user_id, r.year, r.month), r);
  }

  // user → ym → { approved: [], pending: [] }
  const byUser = new Map();
  for (const inv of invoices || []) {
    if (!inv || !inv.issuer_id || !isMemberInvoice(inv)) continue;
    const status = String(inv.status);
    if (status !== PAYABLE_INVOICE_STATUS && status !== PENDING_INVOICE_STATUS) continue;
    if (monthIndex(inv.year, inv.month) < minIdx) continue;
    if (!byUser.has(inv.issuer_id)) byUser.set(inv.issuer_id, new Map());
    const months = byUser.get(inv.issuer_id);
    const key = ymKey(inv.year, inv.month);
    if (!months.has(key)) months.set(key, { year: Number(inv.year), month: Number(inv.month), approved: [], pending: [] });
    months.get(key)[status === PAYABLE_INVOICE_STATUS ? 'approved' : 'pending'].push(inv);
  }

  const rows = [];
  let pendingInvoiceCount = 0;
  const paidShort = []; // 支払い済みの月なのに、承認済みの請求書の合計が払った額より多い（払ったあとに承認された分がある）
  for (const [userId, months] of byUser) {
    const user = userById.get(userId) || null;
    const outMonths = [];
    let pendingOnly = 0;
    for (const g of [...months.values()].sort((a, b) => monthIndex(a.year, a.month) - monthIndex(b.year, b.month))) {
      const rec = recByKey.get(recordKey(userId, g.year, g.month)) || null;
      if (rec && String(rec.status) === 'paid') {                    // この月は支払い済み
        const approved = Math.round(g.approved.reduce((s, inv) => s + plan.invoicePayout(inv).amount, 0));
        const diff = rec.invoice_amount == null ? 0 : approved - Number(rec.invoice_amount);
        if (diff > 0) paidShort.push({ user_id: userId, display_name: plan.displayNameOf(user), key: ymKey(g.year, g.month), year: g.year, month: g.month, diff });
        continue;
      }
      if (!g.approved.length) { pendingOnly += g.pending.length; continue; } // 承認待ちだけの月は対象外（件数だけ知らせる）
      const key = ymKey(g.year, g.month);
      const warnings = [];
      let amount = 0;
      for (const inv of g.approved) amount += plan.invoicePayout(inv).amount;
      amount = Math.round(amount);
      if (g.approved.length > 1) warnings.push(`${g.month}月分の請求書が ${g.approved.length} 件あるため合算しました`);
      if (g.pending.length) warnings.push(`${g.month}月分に承認待ちの請求書が ${g.pending.length} 件あります。払うとこの月は支払い済みになるので、先に承認するか、この月を外してください`);
      if (rec && rec.invoice_amount != null && Number(rec.invoice_amount) !== amount) {
        warnings.push(`${g.month}月分: 振込管理の請求額（${Number(rec.invoice_amount).toLocaleString('ja-JP')}円）と請求書の額が違います`);
      }
      const isBlocked = blocked.has(`${userId}|${key}`);
      outMonths.push({
        key, year: g.year, month: g.month, amount,
        invoice_ids: g.approved.map(i => i.id),
        invoice_numbers: g.approved.map(i => i.invoice_number || String(i.id)),
        pending_count: g.pending.length,
        payout_record_id: rec ? rec.id : null,
        record_invoice_amount: rec && rec.invoice_amount != null ? Number(rec.invoice_amount) : null,
        blocked: isBlocked,
        block_reason: isBlocked ? 'あおぞら API の総合振込を依頼中・完了のため対象外です（二重振込防止）' : null,
        warnings,
        _invoices: g.approved,
      });
    }
    pendingInvoiceCount += pendingOnly;
    if (!outMonths.length) continue;
    rows.push(buildRow({ userId, user, months: outMonths, now }));
  }

  rows.sort((a, b) => {
    const na = String(a.full_name || ''), nb = String(b.full_name || '');
    if (na !== nb) return na < nb ? -1 : 1;
    return String(a.user_id) < String(b.user_id) ? -1 : 1;
  });

  return { rows, summary: summarize(rows, { pendingInvoiceCount, paidShort, lookbackMonths: clampLookback(lookbackMonths) }) };
}

function buildRow({ userId, user, months, now }) {
  const payMonths = months.filter(m => !m.blocked);
  const amount = payMonths.reduce((s, m) => s + m.amount, 0);
  const bene = beneficiaryOf(user);
  const warnings = [];
  const errors = [];
  if (!user) errors.push('メンバーが見つかりません');
  if (user && user.is_active === false) warnings.push('退職済み（無効）のメンバーです');
  if (!bene.ok) errors.push(...bene.errors.map(e => `口座の不備: ${e}`));
  warnings.push(...bene.warnings);
  if (bene.ok && bene.name_needs_check) {
    warnings.push('口座名義に漢字などが入っています。屋号つきの口座は「屋号カナ＋氏名カナ」でないと銀行が受け付けません。受取人名を確かめてください');
  }
  if (bene.ok && bene.item.beneficiary_name.includes(',')) errors.push('受取人名にカンマが入っているため CSV に入れられません');

  // 口座変更から 7 日以内（ADR 054 §1-4 と同じ基準）。手でアップロードする経路では止めずに強く知らせ、既定では選ばない
  let bankRecentDays = null;
  const t = user && user.bank_info_updated_at ? new Date(user.bank_info_updated_at).getTime() : NaN;
  if (Number.isFinite(t)) {
    const since = (now - t) / 86400000;
    if (since < plan.BANK_INFO_GUARD_DAYS) {
      bankRecentDays = Math.max(1, Math.ceil(plan.BANK_INFO_GUARD_DAYS - since));
      warnings.push(`口座情報が変更されてから 7 日以内です（あと ${bankRecentDays} 日）。本人に確かめてから払ってください`);
    }
  }
  if (!payMonths.length) errors.push('払える月がありません（総合振込を依頼中・完了）');
  else if (amount <= 0) errors.push(`振込額が 0 円以下です（${amount.toLocaleString('ja-JP')}円）`);

  for (const m of months) warnings.push(...m.warnings);

  return {
    user_id: userId,
    full_name: user ? (user.full_name || '') : '',
    nickname: user ? (user.nickname || null) : null,
    display_name: plan.displayNameOf(user),
    is_active: user ? user.is_active !== false : false,
    months,
    amount,
    invoice_count: payMonths.reduce((s, m) => s + m.invoice_ids.length, 0),
    payable: errors.length === 0,
    default_selected: errors.length === 0 && bankRecentDays == null,
    errors,
    warnings: [...new Set(warnings)],
    bank_recent_days_remaining: bankRecentDays,
    name_source: bene.name_source,
    name_needs_check: !!bene.name_needs_check,
    transfer_holder_kana: user && user.transfer_holder_kana ? String(user.transfer_holder_kana) : null,
    beneficiary: bene.ok ? bene.item : null,
  };
}

function summarize(rows, extra = {}) {
  const payable = rows.filter(r => r.payable);
  return {
    people: rows.length,
    payable_people: payable.length,
    payable_amount: payable.reduce((s, r) => s + r.amount, 0),
    blocked_people: rows.length - payable.length,
    invoice_count: rows.reduce((s, r) => s + r.invoice_count, 0),
    pending_invoice_count: extra.pendingInvoiceCount || 0,
    paid_short: extra.paidShort || [],
    lookback_months: extra.lookbackMonths || DEFAULT_LOOKBACK_MONTHS,
  };
}

/**
 * 画面の選択（人と月）で絞る。月を外したら金額を計算し直す。
 * @param {Array<object>} rows buildUnpaidRows の rows
 * @param {Array<{user_id:string, months?:string[]}>} selections months 省略＝その人の払える月すべて
 * @returns {{ rows: Array<object>, problems: string[] }}
 */
function applySelection(rows, selections) {
  const byUser = new Map((rows || []).map(r => [String(r.user_id), r]));
  const out = [];
  const problems = [];
  const seen = new Set();
  for (const sel of selections || []) {
    const uid = String(sel && sel.user_id || '');
    if (!uid || seen.has(uid)) continue;
    seen.add(uid);
    const row = byUser.get(uid);
    if (!row) { problems.push('選んだ人の未払い分が見つかりません（すでに支払い済みか、請求書が戻された可能性があります）'); continue; }
    if (!row.payable) { problems.push(`${row.display_name}: ${row.errors.join(' / ')}`); continue; }
    const want = Array.isArray(sel.months) && sel.months.length ? new Set(sel.months.map(String)) : null;
    const months = row.months.filter(m => !m.blocked && (!want || want.has(m.key)));
    if (want) {
      const have = new Set(months.map(m => m.key));
      const missing = [...want].filter(k => !have.has(k));
      if (missing.length) { problems.push(`${row.display_name}: ${missing.join('・')} 分は払える状態ではありません`); continue; }
    }
    if (!months.length) { problems.push(`${row.display_name}: 払う月が選ばれていません`); continue; }
    const amount = months.reduce((s, m) => s + m.amount, 0);
    if (amount <= 0) { problems.push(`${row.display_name}: 振込額が 0 円以下です`); continue; }
    out.push({ ...row, months, amount, invoice_count: months.reduce((s, m) => s + m.invoice_ids.length, 0) });
  }
  return { rows: out, problems };
}

// ---------- GMOあおぞらネット銀行 一括振込（WEBアップロード）CSV ----------
// 形式: 銀行4桁,支店3桁,種別1,口座7桁,受取人カナ(半角),金額,,振込依頼人名,  ／ Shift_JIS ／ CRLF ／ ヘッダーなし
// 振込依頼人名（8 列目・任意・半角 48 文字まで）は相手の通帳に出る名前。何月分の入金かが分かるように月を頭に付ける

const PAYER_KANA = 'ｶ)ﾊﾙｶﾌｲﾙﾑ'; // 会社の口座名義（カ）ハルカフイルム）

/**
 * 相手の通帳に出る振込依頼人名。例: 11ｶﾞﾂﾌﾞﾝ ｶ)ﾊﾙｶﾌｲﾙﾑ ／ 2 か月まとめ: 10.11ｶﾞﾂﾌﾞﾝ ｶ)ﾊﾙｶﾌｲﾙﾑ
 * 途中で切れる銀行でも月が残るよう、月を先に置く。月の無い行（外部の支払先）は空＝口座名義のまま。
 * 4 か月以上のまとめ払いも、長くなって切れるので空にする。
 */
function payerNameFor(row) {
  const months = [...((row && row.months) || [])].sort((a, b) => monthIndex(a.year, a.month) - monthIndex(b.year, b.month));
  if (!months.length || months.length > 3) return '';
  return `${months.map(m => Number(m.month)).join('.')}ｶﾞﾂﾌﾞﾝ ${PAYER_KANA}`;
}

/** 1 行ぶんの文字列（改行なし） */
function gmoCsvLine(row) {
  const b = row && row.beneficiary;
  if (!b) throw new Error(`${row && row.display_name ? row.display_name : '(不明)'}: 口座情報に不備があるため CSV に入れられません`);
  const amount = Number(row.amount);
  if (!Number.isInteger(amount) || amount <= 0) throw new Error(`${row.display_name}: 振込額が正しくありません`);
  if (/[,"\r\n]/.test(b.beneficiary_name)) throw new Error(`${row.display_name}: 受取人名に CSV で使えない文字があります`);
  return [b.bank_code, b.branch_code, b.account_type_code, b.account_number, b.beneficiary_name, String(amount), '', payerNameFor(row), ''].join(',');
}

/**
 * Shift_JIS へ（CSV に出るのは ASCII と半角カナだけ＝すべて 1 バイト。依存パッケージを増やさない）。
 * 半角カナ U+FF61〜U+FF9F → 0xA1〜0xDF。それ以外の非 ASCII は例外。
 */
function encodeShiftJis(str) {
  const bytes = [];
  for (const ch of String(str)) {
    const cp = ch.codePointAt(0);
    if (cp <= 0x7E && (cp >= 0x20 || cp === 0x0D || cp === 0x0A)) bytes.push(cp);
    else if (cp >= 0xFF61 && cp <= 0xFF9F) bytes.push(cp - 0xFF61 + 0xA1);
    else throw new Error(`Shift_JIS（半角）に変換できない文字があります: ${ch}`);
  }
  return Buffer.from(bytes);
}

/** @returns {{ buffer: Buffer, text: string, count: number, total: number }} */
function buildGmoCsv(rows) {
  const list = rows || [];
  if (!list.length) throw new Error('CSV に入れる人がいません');
  const text = list.map(gmoCsvLine).map(l => l + '\r\n').join('');
  return { buffer: encodeShiftJis(text), text, count: list.length, total: list.reduce((s, r) => s + Number(r.amount), 0) };
}

/** ファイル名に使えない文字を除く（ZIP の中の 1 人 1 ファイル用） */
function safeFileName(s) {
  return String(s || '').replace(/[\\/:*?"<>|\s\u0000-\u001f]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'member';
}

/**
 * 1 人 1 ファイルの CSV（GMO の画面に 1 人ずつ取り込むとき用）。中身の形式は buildGmoCsv と同じ（1 行だけ）。
 * @returns {Array<{ name: string, buffer: Buffer, amount: number }>}
 */
function buildGmoCsvFiles(rows, { stamp = '' } = {}) {
  const list = rows || [];
  if (!list.length) throw new Error('CSV に入れる人がいません');
  const used = new Set();
  return list.map((row, i) => {
    const one = buildGmoCsv([row]);
    let name = `${String(i + 1).padStart(2, '0')}_${safeFileName(row.full_name || row.display_name)}${stamp ? `_${stamp}` : ''}.csv`;
    while (used.has(name)) name = name.replace(/\.csv$/, '_2.csv');
    used.add(name);
    return { name, buffer: one.buffer, amount: one.total };
  });
}

// ---------- 着金日（振込日）----------

function loadHolidays() {
  try { return require('../lib/japanese-holidays'); } catch (_) { return null; }
}

/** 'YYYY-MM-DD' が銀行の営業日か（土日・祝日・年末年始 12/31〜1/3 は不可） */
function bankBusinessDay(ymd) {
  const [y, m, d] = String(ymd).split('-').map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  if (dow === 0 || dow === 6) return { ok: false, reason: '土日は振込日にできません', holiday_checked: true };
  if ((m === 12 && d === 31) || (m === 1 && d <= 3)) return { ok: false, reason: '年末年始（12/31〜1/3）は振込日にできません', holiday_checked: true };
  const h = loadHolidays();
  const covered = !!(h && h.HOLIDAYS && Object.keys(h.HOLIDAYS).some(k => k.startsWith(String(y))));
  if (covered && h.isJapanHoliday(ymd)) {
    const name = typeof h.getHolidayName === 'function' ? h.getHolidayName(ymd) : null;
    return { ok: false, reason: `祝日${name ? `（${name}）` : ''}は振込日にできません`, holiday_checked: true };
  }
  return { ok: true, reason: null, holiday_checked: covered };
}

/**
 * 着金日の検証。土日祝は不可（銀行側でエラーになる）。
 * @returns {{ ok: true, value: string, is_future: boolean, holiday_checked: boolean } | { ok: false, error: string }}
 */
function validatePaidDate(value, todayJst) {
  const s = String(value || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return { ok: false, error: '着金日は YYYY-MM-DD で指定してください' };
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return { ok: false, error: '着金日が実在しない日付です' };
  const bd = bankBusinessDay(s);
  if (!bd.ok) return { ok: false, error: `${bd.reason}（${s}）` };
  if (todayJst) {
    const diff = (dt - new Date(`${todayJst}T00:00:00Z`)) / 86400000;
    if (diff > PAID_DATE_MAX_FUTURE_DAYS) return { ok: false, error: `着金日が ${PAID_DATE_MAX_FUTURE_DAYS} 日より先です。日付を確かめてください` };
    if (diff < -PAID_DATE_MAX_PAST_DAYS) return { ok: false, error: `着金日が ${PAID_DATE_MAX_PAST_DAYS} 日より前です。日付を確かめてください` };
    return { ok: true, value: s, is_future: diff > 0, holiday_checked: bd.holiday_checked };
  }
  return { ok: true, value: s, is_future: false, holiday_checked: bd.holiday_checked };
}

/** 着金日（JST の暦日）→ その日の 0:00 JST の ISO（ADR 054 の API 振込完了時と同じ置き方） */
function paidAtIso(ymd) {
  return new Date(`${ymd}T00:00:00+09:00`).toISOString();
}

/** ISO → JST の 'YYYY-MM-DD' */
function isoToJstYmd(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' });
}

function cleanMemo(v) {
  return String(v == null ? '' : v).replace(/[\r\n]+/g, ' ').trim().slice(0, MEMO_MAX);
}

/** メモ＋受付番号。長すぎるときはメモの方を短くして、受付番号は必ず残す */
function memoWithReceipt(memo, receipt) {
  const tail = cleanMemo(receipt);
  if (!tail) return cleanMemo(memo);
  return [cleanMemo(memo).slice(0, Math.max(0, MEMO_MAX - tail.length - 1)).trim(), tail].filter(Boolean).join(' ');
}

/** 既存のメモを消さずに受付番号などを足す */
function mergeMemo(existing, memo) {
  const cur = String(existing || '').trim();
  const add = cleanMemo(memo);
  if (!add) return cur || null;
  if (!cur) return add;
  if (cur.includes(add)) return cur;
  return `${cur}\n${add}`;
}

/**
 * 1 つの月（user × year × month）の振込記録に付ける値。台帳スナップショットは ADR 054 の buildLedgerSnapshot。
 * @returns {{ patch: object, insert: object }}
 */
function buildPaidPatch({ userId, month, paidDate, memo, existingMemo, now = new Date() }) {
  const nowIso = now.toISOString();
  const snapshot = plan.buildLedgerSnapshot({ amount: month.amount, invoices: month._invoices || [], now });
  const patch = {
    status: 'paid',
    paid_at: paidAtIso(paidDate),
    invoice_amount: month.amount, // 実際に払った額にそろえる（一覧の合計は この列を読む）
    paid_via: 'manual', // ADR 054 の列。手でアップロードした振込（API 振込 aozora_api と区別）
    memo: mergeMemo(existingMemo, memo),
    ledger_snapshot: snapshot,
    updated_at: nowIso,
  };
  return {
    patch,
    insert: { user_id: userId, year: month.year, month: month.month, amount_source: 'auto', ...patch },
  };
}

// ---------- 「振り込みました」の連絡（記録とは別の操作）----------
const STALE_NOTIFY_DAYS = 14;

/**
 * 1 か月分の明細（支払い時に凍結した ledger_snapshot から）。
 * 税込 − 源泉 ＋ 立替経費 が実際の振込額と 1 円でも違うとき・控えが無いときは null（まちがった明細を送らない）。
 */
function payoutDetailOf(record) {
  const s = record && record.ledger_snapshot;
  if (!s || s.total_amount == null || !(Number(s.invoice_count) > 0)) return null;
  const amount = Number(record.invoice_amount);
  const total = Number(s.total_amount);
  const withholding = Number(s.withholding_amount) || 0;
  const expense = Number(s.expense_amount) || 0;
  if (!(amount > 0) || total - withholding + expense !== amount) return null;
  return { month: Number(record.month), invoice_number: s.invoice_number || null, total, withholding, expense, amount };
}

/** 「次の支払い」の月。月末締め・翌月末払いなので、最新が 11 月分なら 12 月分を 1 月末。もう過ぎた支払月なら null */
function nextPayoutOf(last) {
  if (!last || !last.paid_date) return null;
  const pay = monthIndex(last.year, last.month) + 2;
  const [py, pm] = last.paid_date.split('-').map(Number);
  if (pay <= monthIndex(py, pm)) return null;
  return { month: (Number(last.month) % 12) + 1, pay_month: ((Number(last.month) + 1) % 12) + 1 };
}

/** 複数の月をまとめて払ったときも 1 人 1 通（明細がそろわないときは従来の定型文だけ） */
function buildNotifyText(months) {
  const list = [...(months || [])].sort((a, b) => monthIndex(a.year, a.month) - monthIndex(b.year, b.month));
  if (!list.length) return '';
  const last = list[list.length - 1];
  const details = list.map(m => m.detail || null);
  if (details.every(Boolean)) return buildPayoutDetailMessage({ details, next: nextPayoutOf(last) });
  const extra = list.length > 1 ? `（${list.map(m => `${m.month}月分`).join('・')}をあわせて振り込んでいます）` : '';
  return buildPayoutMessage({ month: last.month, memo: extra });
}

/**
 * 連絡待ち（支払い済みにしたが「振り込みました」を送っていない記録）を人ごとにまとめる。
 * 着金日がまだ来ていない記録は送れない（not_landed）。
 * 1 通に入れるのは同じ日に着金した分だけ（別の日の振込を「あわせて振り込みました」と書かない）。
 * 着金から STALE_NOTIFY_DAYS を過ぎた分は stale＝画面で最初からは選ばない（先月分を今さら送らないため）。
 * @param {Array<object>} records payout_records（status='paid'・message_sent_at が空）
 */
function buildNotifyQueue({ records, users, todayJst }) {
  const userById = new Map((users || []).map(u => [u.id, u]));
  const byUser = new Map();
  for (const r of records || []) {
    if (!r || String(r.status) !== 'paid' || r.message_sent_at || !r.paid_at) continue;
    const ymd = isoToJstYmd(r.paid_at);
    if (!ymd) continue;
    if (!byUser.has(r.user_id)) byUser.set(r.user_id, []);
    byUser.get(r.user_id).push({ id: r.id, year: Number(r.year), month: Number(r.month), paid_date: ymd, landed: ymd <= todayJst, detail: payoutDetailOf(r) });
  }
  const out = [];
  for (const [userId, recs] of byUser) {
    const user = userById.get(userId) || null;
    const waiting = recs.filter(r => !r.landed);
    const latest = recs.map(r => r.paid_date).sort().pop();
    const landed = recs.filter(r => r.landed && r.paid_date === latest);
    const target = waiting.length ? recs : landed;
    const ageDays = Math.round((Date.parse(`${todayJst}T00:00:00Z`) - Date.parse(`${latest}T00:00:00Z`)) / 86400000);
    out.push({
      user_id: userId,
      display_name: plan.displayNameOf(user),
      full_name: user ? (user.full_name || '') : '',
      records: target.sort((a, b) => monthIndex(a.year, a.month) - monthIndex(b.year, b.month)),
      stale: !waiting.length && ageDays > STALE_NOTIFY_DAYS,
      has_detail: !waiting.length && landed.every(r => r.detail),
      sendable: landed.length > 0 && waiting.length === 0,
      not_landed: waiting.length > 0,
      next_landing_date: waiting.length ? waiting.map(r => r.paid_date).sort()[0] : null,
      text: landed.length && !waiting.length ? buildNotifyText(landed) : '',
    });
  }
  out.sort((a, b) => (a.full_name < b.full_name ? -1 : a.full_name > b.full_name ? 1 : 0));
  return out;
}

/** 画面・API に返す形（口座番号は下 4 桁だけ・内部用の請求書行は落とす） */
function publicRow(row) {
  const b = row.beneficiary;
  return {
    kind: 'member',
    user_id: row.user_id,
    full_name: row.full_name,
    nickname: row.nickname,
    display_name: row.display_name,
    is_active: row.is_active,
    amount: row.amount,
    invoice_count: row.invoice_count,
    payable: row.payable,
    default_selected: row.default_selected,
    errors: row.errors,
    warnings: row.warnings,
    bank_recent_days_remaining: row.bank_recent_days_remaining,
    name_source: row.name_source,
    name_needs_check: row.name_needs_check,
    transfer_holder_kana: row.transfer_holder_kana || null,
    bank: b ? {
      bank_code: b.bank_code,
      branch_code: b.branch_code,
      account_type_label: accountTypeLabel(b.account_type_code),
      account_number_last4: maskAccountNumber(b.account_number),
      beneficiary_name: b.beneficiary_name,
    } : null,
    months: row.months.map(m => ({
      key: m.key, year: m.year, month: m.month, amount: m.amount,
      invoice_ids: m.invoice_ids, invoice_numbers: m.invoice_numbers,
      pending_count: m.pending_count, blocked: m.blocked, block_reason: m.block_reason,
      has_record: !!m.payout_record_id,
    })),
  };
}

// ---------- 振込用カナ名義（ADR 060 Stage 3・users.transfer_holder_kana）----------

/**
 * 管理者が入れた振込用カナ名義を検証する。空なら「消す」（null）。
 * 保存するのは入力そのもの（全角カナでもよい）で、CSV に出すときに normalizeBeneficiaryName で半角にする。
 * 使えない文字が混ざる・30 文字を超えるときは保存させない（受取人名が黙って変わるのを防ぐ）。
 * @returns {{ ok: true, value: string|null, preview: string|null } | { ok: false, error: string }}
 */
function validateTransferKana(input) {
  const raw = String(input == null ? '' : input).replace(/[\r\n\t]+/g, ' ').trim();
  if (!raw) return { ok: true, value: null, preview: null };
  if (raw.length > 60) return { ok: false, error: '振込用カナ名義が長すぎます' };
  const n = normalizeBeneficiaryName(raw);
  if (n.error) return { ok: false, error: n.error };
  if (n.warnings.length) return { ok: false, error: `${n.warnings.join(' / ')}。カナ・英大文字・数字・( ) . - / のみで入れてください` };
  if (n.value.includes(',')) return { ok: false, error: 'カンマは CSV で使えないため入れられません' };
  return { ok: true, value: raw, preview: n.value };
}

// ---------- 外部の支払先（ADR 060 Stage 3・external_payees / external_payments）----------

const EXTERNAL_INVOICE_STATUSES = ['none', 'received', 'not_needed'];
const EXTERNAL_INVOICE_LABEL = { none: '請求書なし', received: '請求書あり', not_needed: '不要' };
const EXTERNAL_KEY_PREFIX = 'ext:';

/**
 * 外部の支払先の未払いの支払予定を、相手ごとに 1 行にまとめる（メンバーの行と同じ形・kind='external'）。
 * 口座が無い相手は CSV に入れられない（手で振り込むか口座を登録する）。
 */
function buildExternalRows({ payees, payments, todayJst, now = Date.now() }) {
  const payeeById = new Map((payees || []).map(p => [p.id, p]));
  const byPayee = new Map();
  for (const pm of payments || []) {
    if (!pm || String(pm.status) !== 'unpaid') continue;
    if (!byPayee.has(pm.payee_id)) byPayee.set(pm.payee_id, []);
    byPayee.get(pm.payee_id).push(pm);
  }
  const rows = [];
  for (const [payeeId, list] of byPayee) {
    const payee = payeeById.get(payeeId) || null;
    list.sort((a, b) => String(a.due_date || '9999').localeCompare(String(b.due_date || '9999')) || monthIndex(a.year, a.month) - monthIndex(b.year, b.month));
    const errors = [];
    const warnings = [];
    if (!payee) errors.push('支払先が見つかりません');
    if (payee && payee.is_active === false) warnings.push('使わない設定の支払先です');
    const hasBank = !!(payee && (payee.bank_code || payee.branch_code || payee.account_number));
    let bene = { ok: false, item: null, errors: [], warnings: [] };
    if (!hasBank) errors.push('口座が登録されていません（CSV に入れられません。銀行の画面で手で振り込むか、口座を登録してください）');
    else {
      bene = buildBeneficiary(payee);
      if (!bene.ok) errors.push(...bene.errors.map(e => `口座の不備: ${e}`));
      warnings.push(...bene.warnings);
    }
    let bankRecentDays = null;
    const t = payee && payee.bank_info_updated_at ? new Date(payee.bank_info_updated_at).getTime() : NaN;
    if (hasBank && Number.isFinite(t) && (now - t) / 86400000 < plan.BANK_INFO_GUARD_DAYS) {
      bankRecentDays = Math.max(1, Math.ceil(plan.BANK_INFO_GUARD_DAYS - (now - t) / 86400000));
      warnings.push(`口座情報が登録・変更されてから 7 日以内です（あと ${bankRecentDays} 日）。相手に確かめてから払ってください`);
    }
    for (const pm of list) {
      if (pm.due_date && todayJst && String(pm.due_date) < todayJst) warnings.push(`「${pm.title}」の支払期限（${pm.due_date}）を過ぎています`);
      if (pm.invoice_status === 'none') warnings.push(`「${pm.title}」は請求書をまだ受け取っていません`);
    }
    const amount = list.reduce((s, pm) => s + (Number(pm.amount) || 0), 0);
    if (amount <= 0) errors.push('振込額が 0 円以下です');
    const name = payee ? String(payee.name || '') : '';
    rows.push({
      kind: 'external',
      user_id: `${EXTERNAL_KEY_PREFIX}${payeeId}`,
      payee_id: payeeId,
      full_name: name,
      nickname: null,
      display_name: name || '(不明な支払先)',
      is_active: payee ? payee.is_active !== false : false,
      payments: list.map(pm => ({
        id: pm.id, year: Number(pm.year), month: Number(pm.month), title: pm.title, amount: Number(pm.amount) || 0,
        due_date: pm.due_date || null, invoice_status: pm.invoice_status || 'none', memo: pm.memo || null,
      })),
      months: [],
      amount,
      invoice_count: 0,
      payable: errors.length === 0,
      default_selected: false, // 外部の支払先は毎回選んで払う（既定では選ばない）
      errors,
      warnings: [...new Set(warnings)],
      bank_recent_days_remaining: bankRecentDays,
      name_source: 'account',
      name_needs_check: false,
      beneficiary: bene.ok ? bene.item : null,
    });
  }
  rows.sort((a, b) => (a.display_name < b.display_name ? -1 : a.display_name > b.display_name ? 1 : 0));
  return rows;
}

/**
 * 外部の支払予定の選択（支払予定の id の配列）で絞る。
 * @returns {{ rows: Array<object>, problems: string[] }}
 */
function applyExternalSelection(rows, paymentIds) {
  const want = new Set((paymentIds || []).map(String));
  const out = [];
  const problems = [];
  const found = new Set();
  for (const row of rows || []) {
    const pms = row.payments.filter(pm => want.has(String(pm.id)));
    if (!pms.length) continue;
    pms.forEach(pm => found.add(String(pm.id)));
    if (!row.payable) { problems.push(`${row.display_name}: ${row.errors.join(' / ')}`); continue; }
    const amount = pms.reduce((s, pm) => s + pm.amount, 0);
    out.push({ ...row, payments: pms, amount });
  }
  const missing = [...want].filter(id => !found.has(id));
  if (missing.length) problems.push(`外部の支払予定 ${missing.length} 件が未払いの一覧にありません（すでに支払い済みか、取り消された可能性があります）`);
  return { rows: out, problems };
}

/** 外部の支払先の行を API に返す形（口座番号は下 4 桁） */
function publicExternalRow(row) {
  const b = row.beneficiary;
  return {
    kind: 'external',
    user_id: row.user_id,
    payee_id: row.payee_id,
    display_name: row.display_name,
    amount: row.amount,
    payable: row.payable,
    errors: row.errors,
    warnings: row.warnings,
    bank_recent_days_remaining: row.bank_recent_days_remaining,
    bank: b ? {
      bank_code: b.bank_code, branch_code: b.branch_code,
      account_type_label: accountTypeLabel(b.account_type_code),
      account_number_last4: maskAccountNumber(b.account_number),
      beneficiary_name: b.beneficiary_name,
    } : null,
    payments: row.payments.map(pm => ({ ...pm, invoice_status_label: EXTERNAL_INVOICE_LABEL[pm.invoice_status] || pm.invoice_status })),
  };
}

/** 支払先の登録・更新の入力を検証（口座は任意。入れるなら全項目そろって振込に使える形であること） */
function validateExternalPayee(body, { partial = false } = {}) {
  const b = body || {};
  const out = {};
  const str = (v, max) => (v == null ? null : String(v).replace(/[\r\n\t]+/g, ' ').trim().slice(0, max) || null);
  if (!partial || 'name' in b) {
    const name = str(b.name, 100);
    if (!name) return { ok: false, error: '支払先の名前を入れてください' };
    out.name = name;
  }
  if (!partial || 'payee_kind' in b) {
    const kind = String(b.payee_kind || 'business');
    if (!['individual', 'business'].includes(kind)) return { ok: false, error: '個人か事業者かを選んでください' };
    out.payee_kind = kind;
  }
  for (const k of ['contact', 'note']) if (!partial || k in b) out[k] = str(b[k], k === 'note' ? 500 : 200);
  if ('is_active' in b) out.is_active = b.is_active !== false;
  const bankKeys = ['bank_name', 'bank_code', 'branch_name', 'branch_code', 'account_type', 'account_number', 'account_holder_kana'];
  if (bankKeys.some(k => k in b)) {
    const bank = Object.fromEntries(bankKeys.map(k => [k, str(b[k], 100)]));
    const any = bankKeys.some(k => k !== 'bank_name' && k !== 'branch_name' && bank[k]);
    if (any) {
      const v = buildBeneficiary(bank);
      if (!v.ok) return { ok: false, error: `口座: ${v.errors.join(' / ')}` };
      if (v.warnings.length) return { ok: false, error: `口座: ${v.warnings.join(' / ')}` };
      if (bank.account_number && !/^\d{1,8}$/.test(bank.account_number)) return { ok: false, error: '口座番号は半角数字（8桁以内）で入れてください' };
    }
    Object.assign(out, any ? bank : Object.fromEntries(bankKeys.map(k => [k, null])));
  }
  return { ok: true, value: out };
}

/** 支払予定の登録・更新の入力を検証 */
function validateExternalPayment(body, { partial = false } = {}) {
  const b = body || {};
  const out = {};
  if (!partial || 'payee_id' in b) {
    const id = typeof b.payee_id === 'string' ? b.payee_id.trim() : '';
    if (!/^[0-9a-f-]{36}$/i.test(id)) return { ok: false, error: '支払先を選んでください' };
    out.payee_id = id;
  }
  if (!partial || 'year' in b || 'month' in b) {
    const y = parseInt(b.year, 10), m = parseInt(b.month, 10);
    if (!(y >= 2020 && y <= 2100) || !(m >= 1 && m <= 12)) return { ok: false, error: '何月の支払いかを選んでください' };
    out.year = y; out.month = m;
  }
  if (!partial || 'title' in b) {
    const t = String(b.title || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 200);
    if (!t) return { ok: false, error: '内容を入れてください' };
    out.title = t;
  }
  if (!partial || 'amount' in b) {
    const a = Number(b.amount);
    if (!Number.isInteger(a) || a <= 0 || a > 100000000) return { ok: false, error: '金額は 1 円以上の整数で入れてください' };
    out.amount = a;
  }
  if (!partial || 'due_date' in b) {
    const d = b.due_date == null || b.due_date === '' ? null : String(b.due_date);
    if (d && !/^\d{4}-\d{2}-\d{2}$/.test(d)) return { ok: false, error: '支払期限は YYYY-MM-DD で入れてください' };
    out.due_date = d;
  }
  if (!partial || 'invoice_status' in b) {
    const s = String(b.invoice_status || 'none');
    if (!EXTERNAL_INVOICE_STATUSES.includes(s)) return { ok: false, error: '請求書の有無を選んでください' };
    out.invoice_status = s;
  }
  if ('memo' in b) out.memo = cleanMemo(b.memo) || null;
  return { ok: true, value: out };
}

module.exports = {
  PAYABLE_INVOICE_STATUS,
  PENDING_INVOICE_STATUS,
  DEFAULT_LOOKBACK_MONTHS,
  MAX_LOOKBACK_MONTHS,
  PAID_DATE_MAX_FUTURE_DAYS,
  PAID_DATE_MAX_PAST_DAYS,
  monthIndex,
  ymKey,
  recordKey,
  clampLookback,
  minMonthIndex,
  beneficiaryOf,
  buildUnpaidRows,
  applySelection,
  payerNameFor,
  gmoCsvLine,
  encodeShiftJis,
  buildGmoCsv,
  safeFileName,
  buildGmoCsvFiles,
  bankBusinessDay,
  validatePaidDate,
  paidAtIso,
  isoToJstYmd,
  cleanMemo,
  memoWithReceipt,
  mergeMemo,
  buildPaidPatch,
  payoutDetailOf,
  nextPayoutOf,
  buildNotifyText,
  buildNotifyQueue,
  publicRow,
  validateTransferKana,
  EXTERNAL_INVOICE_STATUSES,
  EXTERNAL_INVOICE_LABEL,
  buildExternalRows,
  applyExternalSelection,
  publicExternalRow,
  validateExternalPayee,
  validateExternalPayment,
};
