// utils/invoice-bank-warnings.js
// 請求書の発行者（メンバー）の口座情報が、振込ファイルを作れる状態かを早めに知らせるための小さな部品。
//
//   銀行コード・支店コードなどが未設定だと、月末に振込ファイルを作る段階（utils/zengin-format.js の
//   buildBeneficiary）で初めて分かっていた（2026-11 の月末処理）。同じ判定を、請求書の提出時と
//   管理者の一覧・詳細でも使い、「知らせるだけ」で提出・承認は止めない。
//
// 判定そのものは buildBeneficiary に任せる（振込ファイルと食い違わないように）。DB 列は足さない。
const { buildBeneficiary } = require('./zengin-format');

// 判定に要る列だけ（口座番号そのものは画面へ返さない。返すのは不足の文言だけ）
const BANK_CHECK_COLUMNS = 'id, bank_code, branch_code, account_type, account_number, account_holder_kana';
const CHUNK = 100;

/** users 行 → 不足・不正の文言の配列（問題なければ []。行が無いときは判定できないので []） */
function bankWarningsOf(user) {
  if (!user) return [];
  const r = buildBeneficiary(user);
  return r.ok ? [] : r.errors.slice();
}

/**
 * 複数の発行者の口座をまとめて確かめる（発行者 100 人ごとに 1 クエリ・N+1 なし）。
 * 読めなかったときは空の Map（警告を出さないだけで、呼び出し元の処理は止めない）。
 * @returns {Promise<Map<string, string[]>>} user_id → 文言の配列（問題のある人だけ入る）
 */
async function loadBankWarnings(supabase, userIds) {
  const out = new Map();
  const ids = [...new Set((userIds || []).filter(Boolean))];
  if (!ids.length) return out;
  try {
    const chunks = [];
    for (let i = 0; i < ids.length; i += CHUNK) chunks.push(ids.slice(i, i + CHUNK));
    const results = await Promise.all(chunks.map(chunk =>
      supabase.from('users').select(BANK_CHECK_COLUMNS).in('id', chunk)));
    for (const r of results) {
      if (r.error) { console.warn('[invoice-bank-warnings] 口座情報を読めませんでした:', r.error.message); continue; }
      for (const u of (r.data || [])) {
        const w = bankWarningsOf(u);
        if (w.length) out.set(u.id, w);
      }
    }
  } catch (e) {
    console.warn('[invoice-bank-warnings] 口座情報の確認に失敗:', e.message);
  }
  return out;
}

module.exports = { BANK_CHECK_COLUMNS, bankWarningsOf, loadBankWarnings };
