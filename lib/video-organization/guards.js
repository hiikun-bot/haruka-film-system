// lib/video-organization/guards.js — 動画整理ツールの安全装置
//
// このモジュールは以下の従量課金事故を防ぐ:
//   1. STOP_ALL=true なら解析も適用も実行しない（緊急停止）
//   2. DAILY_ANALYSIS_LIMIT 超過なら Gemini 呼び出しを拒否（既定 5 回/日・JST 日付で集計）
//   3. MAX_DURATION_SECONDS 超過動画はスキップ（既定 60 秒）
//   4. ENABLE_VIDEO_ORGANIZATION_TEST=true でないと route 自体マウントされない

const supabase = require('../../supabase');

function truthy(v) {
  return ['true', '1', 'on', 'yes'].includes(String(v ?? '').toLowerCase());
}

function isFeatureEnabled() {
  return truthy(process.env.ENABLE_VIDEO_ORGANIZATION_TEST);
}

function isStopAll() {
  return truthy(process.env.STOP_ALL);
}

function isDryRun() {
  // 未設定/空文字も安全側で true（本番リネーム実行を絶対に既定にしない）
  const raw = process.env.DRY_RUN;
  if (raw === undefined || raw === null || raw === '') return true;
  return truthy(raw);
}

function getDailyLimit() {
  const n = Number(process.env.DAILY_ANALYSIS_LIMIT || 5);
  return Number.isFinite(n) && n > 0 ? n : 5;
}

function getMaxDurationSeconds() {
  const n = Number(process.env.MAX_DURATION_SECONDS || 30);
  return Number.isFinite(n) && n > 0 ? n : 30;
}

// アップロード上限（バイト）。multer の limits.fileSize と
// /upload の前段チェックで使う。Gemini inline 20MB の制約に合わせて 25MB を既定。
function getMaxUploadSizeBytes() {
  const mb = Number(process.env.MAX_UPLOAD_SIZE_MB || 25);
  const safe = Number.isFinite(mb) && mb > 0 ? mb : 25;
  return Math.floor(safe * 1024 * 1024);
}
function getMaxUploadSizeMB() {
  return Math.floor(getMaxUploadSizeBytes() / (1024 * 1024));
}

// /upload（multer 経由）と Resumable Upload（ブラウザ→Drive 直送）の経路分岐サイズ（バイト）。
// 未設定時は multer 上限と同値にして「multer は弾く / Resumable も使えない」中間ゾーンを消滅させる。
// 例: MAX_UPLOAD_SIZE_MB=25 のみ設定 → 25MB を超える瞬間に Resumable に倒れる。
// RESUMABLE_UPLOAD_THRESHOLD_BYTES を別途指定すれば、中間に余裕を持たせることも可能（運用上は同値推奨）。
function getResumableUploadThresholdBytes() {
  const env = process.env.RESUMABLE_UPLOAD_THRESHOLD_BYTES;
  if (env) {
    const n = parseInt(env, 10);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return getMaxUploadSizeBytes();
}

// アップロード時点で許す動画長の上限（秒）。
// フロント側でも同じ値で事前ブロックする。
function getMaxUploadDurationSeconds() {
  const n = Number(process.env.MAX_UPLOAD_DURATION_SECONDS || process.env.MAX_DURATION_SECONDS || 30);
  return Number.isFinite(n) && n > 0 ? n : 30;
}

function getMaxRetryCount() {
  const n = Number(process.env.MAX_RETRY_COUNT || 3);
  return Number.isFinite(n) && n > 0 ? n : 3;
}

// 未設定時の既定。2026-10-11 に本番を gemini-3-flash-preview → gemini-3.8-flash（正式版）へ切替。
const DEFAULT_GEMINI_MODEL = 'gemini-3.8-flash';
function getModelName() {
  return process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL;
}

// 手動「🤖 AI解析する」(POST /analyze) 用のモデル（ADR 039 D3）。
//   既定（自動解析）は Flash 系でコストを抑え、人が明示的に押す再解析だけ Pro 系を使う運用。
//   未設定なら自動解析と同じモデル。
function getManualModelName() {
  return process.env.GEMINI_MODEL_MANUAL || getModelName();
}

// ==================== 月次予算ガード（ADR 039 D2） ====================
// MONTHLY_ANALYSIS_BUDGET_JPY（円）が設定されていれば「件数」ではなく「金額」で自動解析を止める。
//   - 1 解析ごとに usageMetadata × 単価表 × USD/JPY で概算円を analysis_cost_jpy に記録
//   - 月初（JST）〜現在の SUM が予算を超えたら自動解析・一括解析を待機させる
//   - 手動「AI解析する」は従来どおり止めない（管理者の明示操作＝自分で制御できる）
//   未設定(0)なら従来の DAILY_ANALYSIS_LIMIT（件数）で動く。
function getMonthlyBudgetJpy() {
  const n = Number(process.env.MONTHLY_ANALYSIS_BUDGET_JPY || 0);
  return Number.isFinite(n) && n > 0 ? n : 0;
}
function isBudgetMode() {
  return getMonthlyBudgetJpy() > 0;
}
function getUsdJpyRate() {
  const n = Number(process.env.USD_JPY_RATE || 150);
  return Number.isFinite(n) && n > 0 ? n : 150;
}

// Gemini 公開単価（USD / 1M tokens）。prefix の長い順に照合する。
//   audio は音声入力の単価（Flash 系はテキスト/画像/動画より高い）。
//   from は単価の適用開始日（JST, YYYY-MM-DD）。同じ prefix に複数あれば、今日以前で最も新しいものを使う。
//   未知のモデルは最も高い Pro 単価で見積もる（安全側）。
//   出典: https://ai.google.dev/gemini-api/docs/pricing（2026-10-11 確認）
//   3.6 / 3.8 Flash は 2026-12-31 までの価格で、2027-01-01 から倍額。音声単価は公式に未掲載のため、
//   3 Flash と同じく入力の 2 倍で安全側に見積もる。
const MODEL_PRICING_USD_PER_M = [
  { prefix: 'gemini-3.1-pro',        input: 2.00, audio: 2.00, output: 12.00 },
  { prefix: 'gemini-3-pro',          input: 2.00, audio: 2.00, output: 12.00 },
  { prefix: 'gemini-3.8-flash',      input: 0.75, audio: 1.50, output: 3.75 },
  { prefix: 'gemini-3.8-flash',      input: 1.50, audio: 3.00, output: 7.50, from: '2027-01-01' },
  { prefix: 'gemini-3.6-flash',      input: 0.75, audio: 1.50, output: 3.75 },
  { prefix: 'gemini-3.6-flash',      input: 1.50, audio: 3.00, output: 7.50, from: '2027-01-01' },
  { prefix: 'gemini-3.5-flash-lite', input: 0.30, audio: 0.30, output: 2.50 },
  { prefix: 'gemini-3.1-flash-lite', input: 0.25, audio: 0.50, output: 1.50 },
  { prefix: 'gemini-3-flash',        input: 0.50, audio: 1.00, output: 3.00 },
  { prefix: 'gemini-2.5-flash-lite', input: 0.10, audio: 0.30, output: 0.40 },
  { prefix: 'gemini-2.5-flash',      input: 0.30, audio: 1.00, output: 2.50 },
  { prefix: 'gemini-2.5-pro',        input: 1.25, audio: 1.25, output: 10.00 },
];
function getModelPricing(modelName, now = new Date()) {
  const name = String(modelName || '').toLowerCase();
  const today = now.toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' });
  const matches = MODEL_PRICING_USD_PER_M.filter(p => name.startsWith(p.prefix) && (!p.from || p.from <= today));
  if (!matches.length) return { prefix: null, input: 2.00, audio: 2.00, output: 12.00, known: false };
  const longest = Math.max(...matches.map(p => p.prefix.length));
  const hit = matches
    .filter(p => p.prefix.length === longest)
    .sort((a, b) => String(b.from || '').localeCompare(String(a.from || '')))[0];
  return { ...hit, known: true };
}

// usageMetadata（@google/genai の response.usageMetadata）から概算費用（円）を出す。
//   promptTokensDetails[{modality, tokenCount}] の AUDIO 分だけ音声単価、残りは入力単価。
//   出力は candidatesTokenCount + thoughtsTokenCount（思考トークンも出力として課金される）。
function estimateCostJpy(modelName, usage, now = new Date()) {
  const u = usage || {};
  const pricing = getModelPricing(modelName, now);
  const promptTokens = Number(u.promptTokenCount) || 0;
  const audioTokens = (Array.isArray(u.promptTokensDetails) ? u.promptTokensDetails : [])
    .filter(d => String(d?.modality || '').toUpperCase() === 'AUDIO')
    .reduce((a, d) => a + (Number(d.tokenCount) || 0), 0);
  const nonAudioPrompt = Math.max(0, promptTokens - audioTokens);
  const outputTokens = (Number(u.candidatesTokenCount) || 0) + (Number(u.thoughtsTokenCount) || 0);
  const totalTokens = Number(u.totalTokenCount) || (promptTokens + outputTokens);
  const usd = (nonAudioPrompt * pricing.input + audioTokens * pricing.audio + outputTokens * pricing.output) / 1e6;
  const costJpy = Math.round(usd * getUsdJpyRate() * 1000) / 1000;
  return { promptTokens, audioTokens, outputTokens, totalTokens, costUsd: usd, costJpy, pricingKnown: pricing.known };
}

// 解析中の 1 件を、予算の判定でいくらとみなすか（円）。実績は 1 件 1〜3 円ほど（2026-12）。
//   多めに見て止める側に倒す。ANALYSIS_RESERVE_JPY で変えられる
function getAnalysisReserveJpy() {
  const n = Number(process.env.ANALYSIS_RESERVE_JPY);
  return Number.isFinite(n) && n >= 0 ? n : 5;
}

// JST の「今月 1 日 0:00」/「来月 1 日 0:00」を UTC ISO で返す
function jstMonthStartIso(now = new Date()) {
  const [y, m] = now.toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' }).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, 1) - 9 * 60 * 60 * 1000).toISOString();
}
function jstNextMonthStartIso(now = new Date()) {
  const [y, m] = now.toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' }).split('-').map(Number);
  return new Date(Date.UTC(y, m, 1) - 9 * 60 * 60 * 1000).toISOString();
}

async function checkMonthlyBudget() {
  const budget = getMonthlyBudgetJpy();
  const since = jstMonthStartIso();
  const resetsAt = jstNextMonthStartIso();
  const base = { budget_jpy: budget, spent_jpy: 0, count: 0, exceeded: false, since, resets_at: resetsAt };
  if (!budget) return base;
  const { data, error } = await supabase
    .from('video_file_organization_tests')
    .select('analysis_cost_jpy')
    .gte('processed_at', since)
    .not('analysis_cost_jpy', 'is', null);
  if (error) {
    // 使った額を数えられないときは「使い切った」扱いで止める（費用が上限なしで増えるのを防ぐ・2026-12-15）。
    // 以前は止めずに通していた。管理者の個別実行（🤖 AI解析する）は従来どおりできる
    console.warn('[video-org] monthly-budget sum error → 予算を確かめられないので自動解析を止めます:', error.message);
    return { ...base, exceeded: true, unknown: true };
  }
  let spent = (data || []).reduce((a, r) => a + (Number(r.analysis_cost_jpy) || 0), 0);
  let count = (data || []).length;
  // ADR 045: 作品ページの外部作品 AI 提案（portfolio_external_works.ai_cost_jpy）も同じ予算で数える。
  //   テーブル未適用・列無しの環境では黙って 0 扱い（作品ページ側の機能は別フラグで止まる）。
  //   読めないときは、表・列がまだ無い環境（42P01 / 42703）だけ 0 扱い。それ以外は数えられないので止める。
  let extUnknown = false;
  try {
    const { data: ext, error: extErr } = await supabase
      .from('portfolio_external_works')
      .select('ai_cost_jpy')
      .gte('created_at', since)
      .not('ai_cost_jpy', 'is', null);
    if (!extErr) {
      spent += (ext || []).reduce((a, r) => a + (Number(r.ai_cost_jpy) || 0), 0);
      count += (ext || []).length;
    } else if (!['42P01', '42703', 'PGRST205', 'PGRST204'].includes(extErr.code)) {
      extUnknown = true;
    }
  } catch (_) {
    extUnknown = true;
  }
  if (extUnknown) {
    console.warn('[video-org] monthly-budget: 外部作品の AI 費用を数えられないので自動解析を止めます');
    return { ...base, spent_jpy: Math.round(spent * 100) / 100, count, exceeded: true, unknown: true };
  }
  const spentRounded = Math.round(spent * 100) / 100;
  return { ...base, spent_jpy: spentRounded, count, exceeded: spent >= budget };
}

// 自動解析の実行可否を一括で返す（ADR 039 D2）。
//   mode: 'budget'（MONTHLY_ANALYSIS_BUDGET_JPY 設定時）| 'daily'
//   exceeded: その mode で枠を使い切っているか
//   daily / budget: 表示用の内訳（両方返す）
async function checkAnalysisQuota() {
  const [daily, budget] = await Promise.all([checkDailyLimit(), checkMonthlyBudget()]);
  const mode = isBudgetMode() ? 'budget' : 'daily';
  const active = mode === 'budget' ? budget : daily;
  // unknown: 使っている側の上限を数えられなかった（exceeded も true＝止める側に倒している）
  return { mode, exceeded: !!active.exceeded, unknown: !!active.unknown, daily, budget };
}

function getGcpProject() {
  return process.env.GOOGLE_CLOUD_PROJECT || '';
}

function getGcpLocation() {
  return process.env.GOOGLE_CLOUD_LOCATION || 'asia-northeast1';
}

// 当日 (UTC) の processed_at をカウントして、上限到達なら true を返す。
// 上限超過時にユーザーへ何回呼び出したかを伝えるため count も返す。
// 「本日」の境界は JST（日本時間）0:00。
//   Railway は UTC 動作のため、旧実装（setUTCHours(0)）では 09:00 JST で枠が戻り、
//   ユーザー感覚の「今日」とずれていた（ADR 039 原因 1）。サーバーローカル時刻に依存しないよう
//   toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' }) → Date.UTC(...) - 9h で求める。
function jstDayStartIso(now = new Date()) {
  const [y, m, d] = now.toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' }).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d) - 9 * 60 * 60 * 1000).toISOString();
}
function jstNextDayStartIso(now = new Date()) {
  return new Date(new Date(jstDayStartIso(now)).getTime() + 24 * 60 * 60 * 1000).toISOString();
}

async function checkDailyLimit() {
  const startOfDayJst = jstDayStartIso();
  const resetsAt = jstNextDayStartIso();
  const { count, error } = await supabase
    .from('video_file_organization_tests')
    .select('id', { count: 'exact', head: true })
    .gte('processed_at', startOfDayJst);
  if (error) {
    // 件数を数えられないときは「使い切った」扱いで止める（費用が上限なしで増えるのを防ぐ・2026-12-15）
    console.warn('[video-org] daily-limit count error → 件数を確かめられないので自動解析を止めます:', error.message);
    return { count: 0, limit: getDailyLimit(), exceeded: true, unknown: true, resets_at: resetsAt };
  }
  const limit = getDailyLimit();
  return { count: count || 0, limit, exceeded: (count || 0) >= limit, resets_at: resetsAt };
}

module.exports = {
  truthy,
  isFeatureEnabled,
  isStopAll,
  isDryRun,
  getDailyLimit,
  getMaxDurationSeconds,
  getMaxUploadSizeBytes,
  getMaxUploadSizeMB,
  getResumableUploadThresholdBytes,
  getMaxUploadDurationSeconds,
  getMaxRetryCount,
  getModelName,
  getManualModelName,
  getMonthlyBudgetJpy,
  isBudgetMode,
  getAnalysisReserveJpy,
  getUsdJpyRate,
  getModelPricing,
  estimateCostJpy,
  jstMonthStartIso,
  jstNextMonthStartIso,
  checkMonthlyBudget,
  checkAnalysisQuota,
  getGcpProject,
  getGcpLocation,
  checkDailyLimit,
  jstDayStartIso,
  jstNextDayStartIso,
};
