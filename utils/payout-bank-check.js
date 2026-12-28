// utils/payout-bank-check.js — 🏦 銀行の記録との照合（二重払い・誤送金の防止）の純関数（ADR 060 追補 2026-12-28）
// =============================================================
// GMOあおぞらネット銀行「振込状況照会」の画面をコピーした文字を読み、
//   1) 振込ファイル（CSV）を作る前: 選んだ人に、銀行側ですでに予約・振込が無いか（checkBeforeTransfer）
//   2) 銀行で実行したあと: 選んだ人が「1 回ずつ・同じ金額・同じ振込日」で入っているか（checkAfterTransfer）
// を確かめる。HFS の記録（payout_records）だけでは、銀行の画面で直接払った分・記録もれを見抜けないため。
//
// 決まり: 読めない行が 1 つでもある・全ページそろっていないときは「問題なし」と言わずに止める。
//         全桁の口座番号は結果に入れない（下 4 桁）。コピーした文字は保存しない・ログに出さない。
// テスト: tests/utils/payout-bank-check.test.js
// =============================================================

const { normalizeBeneficiaryName, formatAccountNumber, maskAccountNumber } = require('./zengin-format');

const MAX_TEXT = 500000;
const SAME_AMOUNT_DAYS = 62;   // 手続済みの同額は、この日数以内なら「別の分か」を確かめてもらう
const NEAR_DAYS = 20;          // 実行後の照合で、別の日の同額を「二重かもしれない」と知らせる範囲（月末ごとの定額払いは入らない）
const PREVIOUS_LIMIT = 3;
const REASON_MIN = 4;
const REASON_MAX = 200;

const ENTRY_START = /\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}:\d{2}/g;
const ENTRY_RE = /^(\d{4}\/\d{2}\/\d{2}) (\d{2}:\d{2}:\d{2}) (\d{4}\/\d{2}\/\d{2}) (\S+) (.+?) (普通|当座|貯蓄|その他) (\d{1,7}) (.+?) ([\d,]+) ?円 ([\d,]+) ?円 ([\d,]+) ?円 (\S+) (\d{6})(?!\d)/;
const DEAD_STATUS = /取消|取り消|失敗|エラー|不能|返却|組戻|却下|期限切れ/;

const toYmd = (s) => String(s).replace(/\//g, '-');
const toInt = (s) => Number(String(s).replace(/,/g, ''));
const yen = (n) => `${Number(n).toLocaleString('ja-JP')}円`;
const nameKey = (s) => String(normalizeBeneficiaryName(s).value || '').replace(/ /g, '');
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);

/**
 * 「振込状況照会」の画面をコピーした文字を読む（複数ページを続けて貼ってよい・重なりは 1 件にまとめる）。
 * @returns {{ ok: boolean, entries: Array<object>, total: number|null, problems: string[] }}
 */
function parseBankHistory(text) {
  const raw = String(text || '');
  if (!raw.trim()) return { ok: false, entries: [], total: null, problems: ['銀行の「振込状況照会」の内容が貼り付けられていません'] };
  if (raw.length > MAX_TEXT) return { ok: false, entries: [], total: null, problems: ['貼り付けた文字が長すぎます。「振込状況照会」の画面だけをコピーしてください'] };
  const s = raw.replace(/[\s\u3000]+/g, ' ');
  const problems = [];

  const starts = [...s.matchAll(ENTRY_START)].map(m => m.index);
  const byKey = new Map();
  let unread = 0;
  starts.forEach((from, i) => {
    const m = ENTRY_RE.exec(s.slice(from, starts[i + 1]));
    if (!m) { unread += 1; return; }
    const e = {
      accepted_at: `${toYmd(m[1])} ${m[2]}`,
      transfer_date: toYmd(m[3]),
      kind: m[4],
      bank_label: m[5],
      account_number: formatAccountNumber(m[7]).value,
      name: m[8],
      name_key: nameKey(m[8]),
      amount: toInt(m[9]),
      status: m[12],
      receipt_no: m[13],
      active: !DEAD_STATUS.test(m[12]),
      reserved: /予約/.test(m[12]),
    };
    byKey.set([e.accepted_at, e.receipt_no, e.account_number, e.amount].join('|'), e);
  });
  const entries = [...byKey.values()];

  const totals = [...new Set([...s.matchAll(/全 ?([\d,]+) ?件/g)].map(m => toInt(m[1])))];
  const total = totals.length === 1 ? totals[0] : null;
  if (unread) problems.push(`読み取れない行が ${unread} 件あります。画面を最後まで選んで、コピーし直してください`);
  if (!totals.length) problems.push('件数の表示（「1-50件 / 全50件」など）が見つかりません。「振込状況照会」の画面を全部選んでコピーしてください');
  else if (totals.length > 1) problems.push('ページごとに全体の件数が違います。銀行の画面を開き直して、もう一度コピーしてください');
  else if (entries.length !== total) problems.push(`銀行の一覧は全 ${total} 件ですが、${entries.length} 件しか読めていません。表示件数を増やすか、残りのページも続けて貼り付けてください`);
  return { ok: problems.length === 0, entries, total, problems };
}

/** 銀行の明細が、この相手あてか。口座番号か受取人名のどちらかが同じなら「同じ相手かもしれない」と見る（安全側） */
function matchPayee(row, entry) {
  const b = row && row.beneficiary;
  if (!b) return null;
  const sameAccount = !!entry.account_number && entry.account_number === b.account_number;
  const key = nameKey(b.beneficiary_name);
  const sameName = !!key && key === entry.name_key;
  if (!sameAccount && !sameName) return null;
  return { same_account: sameAccount, same_name: sameName };
}

const publicEntry = (e) => ({
  accepted_at: e.accepted_at, transfer_date: e.transfer_date, amount: e.amount, status: e.status,
  receipt_no: e.receipt_no, name: e.name, account_number_last4: maskAccountNumber(e.account_number),
});

/** 今回の額と、内訳（月ごと・支払予定ごと）の額。1 か月分だけ先に払っていた場合も拾う */
function amountsOf(row) {
  return new Set([row.amount, ...(row.months || []).map(m => m.amount), ...(row.payments || []).map(p => p.amount)].map(Number));
}

/** 選んだ人どうしで口座が重なっていないか（メンバーと外部の支払先の両方に登録されている等） */
function sharedAccounts(rows) {
  const seen = new Map();
  const dup = new Map();
  for (const r of rows) {
    if (!r.beneficiary) continue;
    const key = [r.beneficiary.bank_code, r.beneficiary.branch_code, r.beneficiary.account_number].join('-');
    if (seen.has(key)) { dup.set(r.user_id, seen.get(key).display_name); dup.set(seen.get(key).user_id, r.display_name); } else seen.set(key, r);
  }
  return dup;
}

/**
 * 振込ファイルを作る前の照合。
 *   stop    … 作らせない（同じ相手・同じ金額の予約か、今日の振込がすでにある／選んだ人どうしの口座が同じ）
 *   confirm … 理由を書けば作れる（別の金額の予約がある／最近、同じ金額を払っている／口座と名義の片方だけ一致）
 *   ok      … 問題なし（前回の支払いは参考に見せる）
 */
function checkBeforeTransfer({ rows, entries, todayJst }) {
  const shared = sharedAccounts(rows || []);
  const results = (rows || []).map(row => {
    const stops = [];
    const confirms = [];
    const mine = [];
    if (shared.has(row.user_id)) stops.push(`${shared.get(row.user_id)} と振込先の口座が同じです。同じ人に 2 回払うことになるので、どちらかを外してください`);
    const amounts = amountsOf(row);
    for (const e of entries || []) {
      if (!e.active) continue;
      const hit = matchPayee(row, e);
      if (!hit) continue;
      mine.push(e);
      const same = amounts.has(e.amount);
      const label = `${e.transfer_date} 振込・${yen(e.amount)}・${e.status}（受付 ${e.accepted_at} / ${e.receipt_no}）`;
      const pending = e.reserved || e.transfer_date >= todayJst; // 今日の分は「手続済」でも、さっき払ったものとして止める
      if (pending && same) stops.push(`同じ金額の振込が、銀行にすでに入っています: ${label}`);
      else if (pending) confirms.push(`別の金額の振込が、銀行にすでに入っています: ${label}`);
      else if (same && daysBetween(e.transfer_date, todayJst) <= SAME_AMOUNT_DAYS) confirms.push(`同じ金額を最近払っています。別の分か確かめてください: ${label}`);
      if (hit.same_account && !hit.same_name) confirms.push(`口座番号は同じですが、名義が違います（銀行の記録: ${e.name}）`);
      if (hit.same_name && !hit.same_account) confirms.push(`名義は同じですが、口座番号が前回と違います（前回 ${maskAccountNumber(e.account_number)}）`);
    }
    mine.sort((a, b) => (a.transfer_date < b.transfer_date ? 1 : a.transfer_date > b.transfer_date ? -1 : 0));
    return {
      user_id: row.user_id,
      display_name: row.display_name,
      amount: row.amount,
      level: stops.length ? 'stop' : confirms.length ? 'confirm' : 'ok',
      reasons: [...new Set([...stops, ...confirms])],
      first_time: mine.length === 0,
      previous: mine.slice(0, PREVIOUS_LIMIT).map(publicEntry),
    };
  });
  return { results, stop_count: results.filter(r => r.level === 'stop').length, confirm_count: results.filter(r => r.level === 'confirm').length };
}

/** 「別の分だと確かめた」の理由（人ごと）。短すぎるものは確かめたことにしない */
function parseConfirmations(raw) {
  const out = new Map();
  for (const c of Array.isArray(raw) ? raw : []) {
    const id = String((c && c.user_id) || '');
    const reason = String((c && c.reason) || '').replace(/\s+/g, ' ').trim().slice(0, REASON_MAX);
    if (id && reason.length >= REASON_MIN) out.set(id, reason);
  }
  return out;
}

/** CSV を作ってよいか。だめな理由の一覧を返す（空なら作ってよい） */
function blockersOf(check, confirmations) {
  const out = [];
  for (const r of check.results) {
    if (r.level === 'stop') out.push(`⛔ ${r.display_name}: ${r.reasons.join(' / ')}`);
    else if (r.level === 'confirm' && !confirmations.has(String(r.user_id))) out.push(`⚠ ${r.display_name}: 確かめた理由が入っていません（${r.reasons.join(' / ')}）`);
  }
  return out;
}

/**
 * 銀行で実行したあとの照合。選んだ人が、指定した振込日に「1 回だけ・同じ金額」で入っているか。
 *   problems … 記録させない
 *   cautions … 二重かもしれないので、見て確かめたときだけ記録できる（同じ日の別の金額／別の日の同じ金額）
 * @returns {{ ok: boolean, results: Array<object>, matched_count: number, matched_total: number, caution_count: number }}
 */
function checkAfterTransfer({ rows, entries, paidDate }) {
  const used = new Map();
  const results = (rows || []).map(row => {
    const problems = [];
    const cautions = [];
    const near = (entries || []).filter(e => e.active && e.transfer_date === paidDate && matchPayee(row, e));
    const exact = near.filter(e => { const h = matchPayee(row, e); return h.same_account && h.same_name && e.amount === row.amount; });
    if (exact.length > 1) problems.push(`同じ振込が ${exact.length} 回入っています（受付番号 ${exact.map(e => e.receipt_no).join('・')}）。銀行の画面で、すぐに余分な予約を確かめてください`);
    if (!exact.length) {
      if (!near.length) problems.push(`${paidDate} の振込が、銀行の一覧に見つかりません`);
      for (const e of near) {
        const h = matchPayee(row, e);
        if (e.amount !== row.amount) problems.push(`金額が違います（HFS ${yen(row.amount)}・銀行 ${yen(e.amount)}）`);
        if (!h.same_account) problems.push(`口座番号が違います（銀行 ${maskAccountNumber(e.account_number)}）`);
        if (!h.same_name) problems.push(`名義が違います（銀行の記録: ${e.name}）`);
      }
    } else if (near.length > exact.length) {
      cautions.push(`同じ日に、ほかの振込も入っています（${near.filter(e => !exact.includes(e)).map(e => yen(e.amount)).join('・')}）`);
    }
    const amounts = amountsOf(row);
    for (const e of entries || []) {
      if (!e.active || e.transfer_date === paidDate || !amounts.has(e.amount) || !matchPayee(row, e)) continue;
      if (!e.reserved && Math.abs(daysBetween(e.transfer_date, paidDate)) > NEAR_DAYS) continue;
      cautions.push(`別の日にも、同じ金額の振込があります（${e.transfer_date}・${yen(e.amount)}・${e.status}・受付 ${e.accepted_at} / ${e.receipt_no}）`);
    }
    const hit = exact[0] || null;
    if (hit) {
      if (used.has(hit)) problems.push(`${used.get(hit)} と同じ振込に当たっています`);
      used.set(hit, row.display_name);
    }
    return {
      user_id: row.user_id, display_name: row.display_name, amount: row.amount,
      ok: problems.length === 0, problems: [...new Set(problems)], cautions: [...new Set(cautions)],
      receipt: hit ? `受付 ${hit.accepted_at} / ${hit.receipt_no}` : null,
    };
  });
  const good = results.filter(r => r.ok);
  return { ok: results.length > 0 && good.length === results.length, results, matched_count: good.length, matched_total: good.reduce((s, r) => s + r.amount, 0), caution_count: results.filter(r => r.cautions.length).length };
}

module.exports = {
  SAME_AMOUNT_DAYS,
  REASON_MIN,
  parseBankHistory,
  checkBeforeTransfer,
  parseConfirmations,
  blockersOf,
  checkAfterTransfer,
};
