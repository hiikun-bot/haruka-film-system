// lib/video-organization/auto-analyze.js — D&D 後の AI 解析を自動キック
//
// Phase 1: 「自動 analyze」だけ提供する。apply (Drive のファイル名変更) は
// 依然として手動 (UI からのクリック) で、ここでは絶対に走らせない。
//
// 設計の要点:
//   - 既定で ON（承認待ちを廃止し、アップロード後そのまま AI 解析へ自動連鎖）。
//     緊急停止したいときだけ ENABLE_AUTO_ANALYZE=false（または DISABLE_AUTO_ANALYZE=true）。
//     ※ 暴走課金は DAILY_ANALYSIS_LIMIT（既定 5 回/日）で必ず頭打ちになる。
//   - 既存の POST /analyze ハンドラと同じ安全装置をすべて通す:
//       1) STOP_ALL マスタースイッチ
//       2) DAILY_ANALYSIS_LIMIT
//       3) MAX_ANALYSIS_DURATION_SECONDS（動画長）
//       4) MAX_RETRY_COUNT
//       5) inline upload 20MB 上限
//       6) status が waiting_approval / failed のみ
//   - 失敗してもユーザー操作（アップロード）は止めない。fire-and-forget。
//     エラーは console.error と logCtx で残す。
//
// 使い方:
//   await generatePreviewForVideoOrg({ rowId }).then(() => {
//     triggerAutoAnalyzeIfEligible({ rowId }).catch(err => console.error(...));
//   });

const supabase = require('../../supabase');
const guards = require('./guards');
const driveLib = require('./drive');
const geminiLib = require('./gemini');
const autoApplyLib = require('./auto-apply');

// analysis_status / analysis_progress_percent の進捗更新ヘルパー。
// PR #695 で追加された列を fire-and-forget で更新する（失敗しても本処理は続行）。
async function updateAnalysisProgress(rowId, patch) {
  if (!rowId) return;
  try {
    await supabase.from('video_file_organization_tests')
      .update(patch)
      .eq('id', rowId);
  } catch (e) {
    console.warn('[video-org] updateAnalysisProgress failed:', e?.message || e);
  }
}

function isAutoAnalyzeEnabled() {
  // 既定 ON。承認待ちゲートを廃止したので、明示停止フラグが無ければ自動解析する。
  // 緊急停止: DISABLE_AUTO_ANALYZE=true もしくは ENABLE_AUTO_ANALYZE=false（明示）。
  if (guards.truthy(process.env.DISABLE_AUTO_ANALYZE)) return false;
  const raw = process.env.ENABLE_AUTO_ANALYZE;
  if (raw === undefined || raw === '') return true; // 未設定なら ON
  return guards.truthy(raw);
}

function logCtx(prefix, payload) {
  console.log(`[video-org] ${prefix}`, JSON.stringify(payload));
}

// inline upload 上限（Gemini の制約）。POST /analyze と同値。
const MAX_INLINE_BYTES = 20 * 1024 * 1024;

// 自動 analyze を実行する。
// 戻り値: { skipped: bool, reason?: string, ok?: bool, item?: row }
// 例外は呼び出し側が握りつぶす想定（fire-and-forget）。
// 追加引数（ADR 039）:
//   ignoreQuota  … 日次件数／月次予算ガードを通さない（手動「AI解析する」＝管理者の明示操作）
//   modelName    … モデル上書き（手動は GEMINI_MODEL_MANUAL、D3）
//   approvedBy   … approved_by に入れるユーザー ID（手動のみ）
//   applySource / applyUserId … 解析後の自動振り分け applyForRow に渡す
// 解析中（Gemini に送ってから費用を DB に書くまで）の件数。上限の判定でこの分も「使った」とみなす。
//   DB の集計は解析が終わるまで増えないので、同時に何件も始まると全件が上限確認を通ってしまう
//   （一括解析・大量アップロード直後）。判定と予約は await を挟まず同じ同期区間で行う（2026-12-16）。
//   1 プロセス内の数え方（Railway は 1 台構成）。
//   finished: 解放した累計。DB を数えている間に終わった解析は、集計に入っていないかもしれないので
//   その分も解析中として数える（多めに数える＝止める側）
const inflight = { count: 0, finished: 0 };

function getInflightCount() { return inflight.count; }

// 解析中の分を足して上限を超えるか
function quotaExceededWithInflight(quota, inflightCount) {
  if (quota.exceeded) return true;
  if (quota.mode === 'budget') {
    const b = quota.budget || {};
    const budget = Number(b.budget_jpy) || 0;
    if (!budget) return false;
    return (Number(b.spent_jpy) || 0) + inflightCount * guards.getAnalysisReserveJpy() >= budget;
  }
  const d = quota.daily || {};
  return (Number(d.count) || 0) + inflightCount >= (Number(d.limit) || 0);
}

// 前回の試行の費用（今月 JST に記録されたものだけ）。やり直したときに上書きで消さず足すため
function carriedCostJpy(item) {
  const prev = Number(item?.analysis_cost_jpy);
  if (!Number.isFinite(prev) || prev <= 0 || !item?.processed_at) return 0;
  return item.processed_at >= guards.jstMonthStartIso() ? prev : 0;
}

async function triggerAutoAnalyzeIfEligible(args) {
  const ctx = { reserved: false };
  try {
    return await runAutoAnalyze(args, ctx);
  } finally {
    if (ctx.reserved) {
      inflight.count = Math.max(0, inflight.count - 1);
      inflight.finished += 1;
    }
  }
}

async function runAutoAnalyze({
  rowId, ignoreFeatureFlag = false, ignoreQuota = false, modelName = null, approvedBy = null,
  applySource = 'auto-after-analyze', applyUserId = null,
}, ctx) {
  if (!rowId) {
    return { skipped: true, reason: 'no-row-id' };
  }

  // 1) フィーチャーフラグ
  //    ignoreFeatureFlag=true は「承認待ちを一括解析」など明示的なユーザー操作経由。
  //    DAILY_ANALYSIS_LIMIT 等の他ガードは引き続き全て通す（下記）。
  if (!ignoreFeatureFlag && !isAutoAnalyzeEnabled()) {
    logCtx('auto-analyze-skip', { rowId, reason: 'ENABLE_AUTO_ANALYZE=off' });
    return { skipped: true, reason: 'auto-analyze-disabled' };
  }

  // 2) STOP_ALL
  if (guards.isStopAll()) {
    logCtx('auto-analyze-skip', { rowId, reason: 'STOP_ALL=true' });
    return { skipped: true, reason: 'stop-all' };
  }

  // 3) row 取得
  const { data: item, error: fetchError } = await supabase
    .from('video_file_organization_tests')
    .select('*')
    .eq('id', rowId)
    .maybeSingle();
  if (fetchError) {
    logCtx('auto-analyze-skip', { rowId, reason: 'fetch-error', error: fetchError.message });
    return { skipped: true, reason: 'fetch-error' };
  }
  if (!item) {
    logCtx('auto-analyze-skip', { rowId, reason: 'row-not-found' });
    return { skipped: true, reason: 'row-not-found' };
  }

  // ---- 解析ソース選定 ----
  // ADR 018: preview_status='done' のレコードは、原本ではなくプレビュー WebP（60枚
  // ストーリーボード）を Gemini に渡す。これにより:
  //   - 30秒超／20MB超の動画でも解析できる（実質サイズ・長さ無制限）
  //   - WebP ~3MB なので inline 上限に余裕で収まる
  //   - 課金が下がる
  // 失われるのは音声情報のみ（タグ・概要・シーン抽出には WebP で十分）。
  // ADR 039 D1: 解析用プロキシ（60コマ 1fps 動画 + 音声）があれば最優先。
  //   アニメーション WebP は Gemini が先頭 1 コマしか読まないため、プロキシ未生成の旧行だけ WebP 経由。
  const useProxy = !!item.analysis_proxy_video_drive_file_id;
  const useWebpPreview = !useProxy && !!(item.preview_status === 'done' && item.preview_drive_file_id);
  const fileId = useProxy
    ? item.analysis_proxy_video_drive_file_id
    : (useWebpPreview ? item.preview_drive_file_id : item.drive_file_id);
  const sourceMimeType = useProxy
    ? 'video/mp4'
    : (useWebpPreview ? (item.preview_mime_type || 'image/webp') : item.mime_type);
  // WebP プレビューは「動画の60枚静止画」だが、Gemini には image として渡す。
  // プロンプト側で「複数フレームから動画の内容を解釈する」モードに切り替える。
  const sourceMediaKind = useProxy ? 'video' : (useWebpPreview ? 'image' : (item.media_kind || 'video'));
  const proxyAudioFileId = useProxy ? (item.analysis_proxy_audio_drive_file_id || null) : null;
  const sourceLabel = useProxy
    ? (proxyAudioFileId ? 'proxy-video+audio' : 'proxy-video')
    : (useWebpPreview ? 'preview-webp' : 'original');

  if (!fileId) {
    logCtx('auto-analyze-skip', { rowId, reason: 'no-drive-file-id' });
    return { skipped: true, reason: 'no-drive-file-id' };
  }

  // 4) status ガード（手動の POST /analyze と同じく waiting_approval / failed / skipped のみ）
  //    ADR 018: 過去に「動画長/サイズ超過」で skipped になったレコードを WebP 経由で救済可能。
  if (!['waiting_approval', 'failed', 'skipped'].includes(item.status)) {
    logCtx('auto-analyze-skip', { rowId, fileId, reason: `bad-status:${item.status}` });
    return { skipped: true, reason: `bad-status:${item.status}` };
  }

  // 5) 動画長ガード（画像は対象外、WebP プレビュー使用時もスキップ）
  //    WebP は事前生成された 60枚ストーリーボード（=画像）なので動画長制限を受けない。
  const maxDuration = guards.getMaxDurationSeconds();
  if (
    !useWebpPreview && !useProxy &&
    item.media_kind === 'video' &&
    item.video_duration_seconds &&
    item.video_duration_seconds > maxDuration
  ) {
    await supabase.from('video_file_organization_tests')
      .update({
        status: 'skipped',
        error_message: `動画長 ${item.video_duration_seconds}s > MAX_DURATION_SECONDS=${maxDuration}s（プレビュー未完成のため原本でも解析できず）`,
        analysis_status: 'skipped',
        analysis_progress_percent: null,
      })
      .eq('id', item.id);
    logCtx('auto-analyze-skip', {
      rowId, fileId, reason: 'duration-exceeded',
      duration: item.video_duration_seconds, maxDuration,
    });
    return { skipped: true, reason: 'duration-exceeded' };
  }

  // 6) retry count ガード
  if ((item.attempt_count || 0) >= guards.getMaxRetryCount()) {
    logCtx('auto-analyze-skip', {
      rowId, fileId, reason: 'max-retry-exceeded',
      attempt: item.attempt_count, max: guards.getMaxRetryCount(),
    });
    return { skipped: true, reason: 'max-retry-exceeded' };
  }

  // 7) DAILY_LIMIT
  // 7) 件数／予算ガード（ADR 039 D2）。手動（ignoreQuota）は管理者の明示操作なので止めない。
  const finishedBefore = inflight.finished;
  const quota = await guards.checkAnalysisQuota();
  const daily = quota.daily;
  // ここから予約まで await を挟まない（同時に始まった解析どうしで解析中の件数を見落とさないため）
  //   集計を読んでいる間に終わった分（DB にまだ載っていないかもしれない）も足す
  const inflightNow = inflight.count + (inflight.finished - finishedBefore);
  if (!ignoreQuota && quotaExceededWithInflight(quota, inflightNow)) {
    const reason = quota.unknown
      ? (quota.mode === 'budget' ? 'budget-unknown' : 'daily-unknown')
      : (quota.mode === 'budget' ? 'budget-exceeded' : 'daily-limit-exceeded');
    logCtx('auto-analyze-skip', {
      rowId, fileId, reason,
      count: daily.count, limit: daily.limit,
      spent_jpy: quota.budget.spent_jpy, budget_jpy: quota.budget.budget_jpy,
      inflight: inflightNow,
    });
    return { skipped: true, reason };
  }
  inflight.count += 1;
  ctx.reserved = true;
  const useModel = modelName || guards.getModelName();

  // ---- ここから実解析（課金開始） ----
  // 処理中への切り替えは「まだ解析待ち・失敗・スキップのまま」のときだけ（同じ素材を 2 重に解析しない）。
  //   前回の費用は切り替えた時点の値を使う（読み込み後に別の処理が書いた費用を上書きで消さないため・2026-12-16）
  const { data: claimed, error: claimError } = await supabase.from('video_file_organization_tests')
    .update({
      status: 'processing',
      attempt_count: (item.attempt_count || 0) + 1,
      // approved_by は自動なら NULL。手動 analyze では approvedBy（req.user.id）が入る。
      ...(approvedBy ? { approved_by: approvedBy } : {}),
      approved_at: new Date().toISOString(),
      // PR #695: AI 解析進捗の見える化（フェーズ2）
      analysis_status: 'processing',
      analysis_progress_percent: 0,
    })
    .eq('id', item.id)
    .in('status', ['waiting_approval', 'failed', 'skipped'])
    .select('id, analysis_cost_jpy, processed_at');
  if (claimError || !Array.isArray(claimed) || claimed.length === 0) {
    logCtx('auto-analyze-skip', { rowId, fileId, reason: 'already-processing', error: claimError?.message });
    return { skipped: true, reason: claimError ? 'claim-error' : 'bad-status:processing' };
  }
  const prevCost = claimed[0];

  logCtx('auto-analyze-start', {
    at: new Date().toISOString(),
    rowId, fileId,
    fileName: item.original_filename,
    size: item.file_size,
    duration: item.video_duration_seconds,
    kind: item.media_kind,
    source: sourceLabel,
    sourceMimeType,
    sourceMediaKind,
    model: useModel,
    manual: !!ignoreQuota,
    dry_run: guards.isDryRun(),
    daily_count: daily.count,
    daily_limit: daily.limit,
    quota_mode: quota.mode,
    spent_jpy: quota.budget.spent_jpy,
    budget_jpy: quota.budget.budget_jpy,
  });

  // 8) Drive からバッファ取得（プロキシ時は音声も。音声の取得失敗は映像のみで続行）
  let buffer;
  let audioBuffer = null;
  try {
    buffer = await driveLib.downloadFileBuffer(fileId);
    if (proxyAudioFileId) {
      try {
        audioBuffer = await driveLib.downloadFileBuffer(proxyAudioFileId);
      } catch (e) {
        console.warn('[video-org] proxy audio download failed (video-only で続行):', e?.message || e);
      }
    }
  } catch (e) {
    await supabase.from('video_file_organization_tests')
      .update({
        status: 'failed',
        error_message: `Drive download 失敗: ${e.message}`,
        processed_at: new Date().toISOString(),
        analysis_status: 'failed',
        analysis_progress_percent: null,
      })
      .eq('id', item.id);
    logCtx('auto-analyze-failed', { rowId, fileId, phase: 'download', error: e.message });
    return { skipped: false, ok: false, reason: 'download-failed' };
  }

  // 9) inline 20MB ガード（WebP プレビューは通常 ~3MB、プロキシ動画 ~2MB + 音声 ≤ ~11MB）
  //    音声を足すと超える場合は音声を落として映像だけで解析する（skip にしない）
  if (audioBuffer && buffer.length + audioBuffer.length > MAX_INLINE_BYTES) {
    console.warn('[video-org] proxy video+audio exceeds inline limit → 音声を除外:', { video: buffer.length, audio: audioBuffer.length });
    audioBuffer = null;
  }
  const effectiveSource = (sourceLabel === 'proxy-video+audio' && !audioBuffer) ? 'proxy-video' : sourceLabel;
  if (buffer.length > MAX_INLINE_BYTES) {
    const note = useWebpPreview
      ? `inline upload 上限 ${MAX_INLINE_BYTES} bytes 超過 (preview webp が ${buffer.length} bytes)`
      : `inline upload 上限 ${MAX_INLINE_BYTES} bytes 超過 (${buffer.length} bytes) — プレビュー未完成のためスキップ`;
    await supabase.from('video_file_organization_tests')
      .update({
        status: 'skipped',
        error_message: note,
        analysis_status: 'skipped',
        analysis_progress_percent: null,
      })
      .eq('id', item.id);
    logCtx('auto-analyze-skip', {
      rowId, fileId, reason: 'inline-size-exceeded',
      size: buffer.length, max: MAX_INLINE_BYTES,
      source: useWebpPreview ? 'preview-webp' : 'original',
    });
    return { skipped: true, reason: 'inline-size-exceeded' };
  }

  // Gemini 呼び出し直前: 20%（アップロード/前処理が終わったタイミング）
  await updateAnalysisProgress(item.id, { analysis_progress_percent: 20 });

  // 10) Gemini 呼び出し
  let analysis;
  try {
    const srcDur = Number(item.preview_duration_seconds) || Number(item.video_duration_seconds) || 0;
    analysis = await geminiLib.analyzeMedia({
      mediaBuffer: buffer,
      mimeType: sourceMimeType,
      mediaKind: sourceMediaKind,
      originalFilename: item.original_filename,
      // ADR 039 D1: プロキシ（動画 + 音声）／ADR 018: WebP ストーリーボード
      sourceVariant: useProxy ? 'proxy-video' : (useWebpPreview ? 'video-storyboard-webp' : null),
      originalMediaKind: item.media_kind || 'video',
      mediaParts: useProxy
        ? [{ buffer, mimeType: 'video/mp4' }, ...(audioBuffer ? [{ buffer: audioBuffer, mimeType: 'audio/aac' }] : [])]
        : null,
      modelName: useModel,
      proxy: useProxy ? {
        frameCount: 60,
        durationSeconds: srcDur,
        // faststart.js の抽出区間（2%〜98%）と同じ式。preview 生成時の値は行に持たないので再計算する
        startSeconds: Math.max(0.5, srcDur * 0.02),
        endSeconds: Math.max(Math.max(0.5, srcDur * 0.02) + 0.5, srcDur * 0.98),
        hasAudio: !!audioBuffer,
        audioSeconds: audioBuffer ? (Number(item.analysis_proxy_audio_seconds) || 0) : 0,
      } : null,
    });
  } catch (e) {
    await supabase.from('video_file_organization_tests')
      .update({
        status: 'failed',
        error_message: e.message,
        processed_at: new Date().toISOString(),
        analysis_status: 'failed',
        analysis_progress_percent: null,
      })
      .eq('id', item.id);
    logCtx('auto-analyze-failed', { rowId, fileId, phase: 'gemini', error: e.message });
    return { skipped: false, ok: false, reason: 'gemini-failed' };
  }

  // Gemini 結果取得直後: 70%（保存/整形は残っているがほぼ終わり）
  await updateAnalysisProgress(item.id, { analysis_progress_percent: 70 });

  logCtx('auto-analyze-response', {
    rowId, fileId, model: analysis.model, jsonParsed: !!analysis.parsed,
  });

  // 費用は返事が読めたかどうかに関係なく発生しているので、どちらの場合も記録する（2026-12-16）。
  //   同じ素材のやり直しは、今月の前回分に足す（上書きすると予算の集計から消えるため）
  const cost = guards.estimateCostJpy(analysis.model, analysis.usage);
  const carried = carriedCostJpy(prevCost);
  const totalCostJpy = Number.isFinite(cost.costJpy)
    ? Math.round((carried + cost.costJpy) * 1000) / 1000
    : (carried || null);

  if (!analysis.parsed) {
    await supabase.from('video_file_organization_tests')
      .update({
        status: 'failed',
        model: analysis.model,
        prompt_version: analysis.promptVersion,
        raw_response: { raw: analysis.raw },
        error_message: 'Gemini レスポンスが JSON としてパースできませんでした',
        processed_at: new Date().toISOString(),
        analysis_status: 'failed',
        analysis_progress_percent: null,
        analysis_source: effectiveSource,
        analysis_prompt_tokens: cost.promptTokens || null,
        analysis_output_tokens: cost.outputTokens || null,
        analysis_total_tokens: cost.totalTokens || null,
        analysis_cost_jpy: totalCostJpy,
      })
      .eq('id', item.id);
    logCtx('auto-analyze-usage', {
      rowId, fileId, model: analysis.model, source: effectiveSource, parsed: false,
      total_tokens: cost.totalTokens, cost_jpy: cost.costJpy, carried_jpy: carried,
    });
    return { skipped: false, ok: false, reason: 'json-parse-failed' };
  }

  // 11) パース結果の整形（POST /analyze と同じロジック）
  const p = analysis.parsed;
  logCtx('auto-analyze-usage', {
    rowId, fileId, model: analysis.model, source: effectiveSource,
    prompt_tokens: cost.promptTokens, audio_tokens: cost.audioTokens, output_tokens: cost.outputTokens,
    total_tokens: cost.totalTokens, cost_jpy: cost.costJpy, pricing_known: cost.pricingKnown,
  });
  const tagsRaw = Array.isArray(p.tags) ? p.tags : [];
  const tags = tagsRaw
    .map(t => String(t || '').trim())
    .filter(Boolean)
    .map(t => t.startsWith('#') ? t : '#' + t)
    .slice(0, 12);
  const scenesRaw = Array.isArray(p.scenes) ? p.scenes : [];
  const scenes = scenesRaw.slice(0, 8).map(s => ({
    time: String(s?.time || '').slice(0, 12),
    description: String(s?.description || '').slice(0, 200),
  })).filter(s => s.description);

  const { data: updated, error: updateError } = await supabase
    .from('video_file_organization_tests')
    .update({
      status: 'analysis_completed',
      model: analysis.model,
      prompt_version: analysis.promptVersion,
      summary: String(p.summary || ''),
      main_action: String(p.main_action || ''),
      video_type: String(p.video_type || ''),
      recommended_folder: String(p.recommended_folder || ''),
      recommended_filename: String(p.recommended_filename || ''),
      mood: String(p.mood || ''),
      tags,
      scenes,
      confidence: Number.isFinite(Number(p.confidence)) ? Math.min(95, Math.round(Number(p.confidence))) : null,
      needs_human_review: !!p.needs_human_review,
      reason: String(p.reason || ''),
      raw_response: analysis.parsed,
      processed_at: new Date().toISOString(),
      // PR #695: フェーズ2 完了を最終 UPDATE と同時に書く（アトミック）
      analysis_status: 'done',
      analysis_progress_percent: null,
      // ADR 039 D2: 入力種別・トークン・概算費用（円）
      analysis_source: effectiveSource,
      analysis_prompt_tokens: cost.promptTokens || null,
      analysis_output_tokens: cost.outputTokens || null,
      analysis_total_tokens: cost.totalTokens || null,
      analysis_cost_jpy: totalCostJpy,
    })
    .eq('id', item.id)
    .select()
    .single();
  if (updateError) {
    // 保存失敗。analysis_status を failed に倒す（fire-and-forget）
    await updateAnalysisProgress(item.id, {
      analysis_status: 'failed',
      analysis_progress_percent: null,
    });
    logCtx('auto-analyze-failed', { rowId, fileId, phase: 'update', error: updateError.message });
    return { skipped: false, ok: false, reason: 'db-update-failed' };
  }

  logCtx('auto-analyze-done', {
    rowId, fileId,
    recommended_filename: updated.recommended_filename,
    recommended_folder: updated.recommended_folder,
    tags_count: tags.length,
    scenes_count: scenes.length,
    confidence: updated.confidence,
  });

  // Phase 2 (PR #TBD): 解析完了直後に自動振り分けをキック（fire-and-forget）。
  //   needs_human_review=true でも止めずに適用する（ADR 019 改訂 2026-06-16）。
  //   失敗しても本処理は成功扱い（status='analysis_completed' が呼び出し側に返る）。
  autoApplyLib.applyForRow({
    rowId: updated.id,
    source: applySource,
    ...(applyUserId ? { userId: applyUserId, actorUserId: applyUserId } : {}),
  }).catch(err => console.error(`[video-org] auto-apply after analyze (${applySource}) failed:`, err?.message || err));

  return { skipped: false, ok: true, item: updated, cost };
}

module.exports = {
  isAutoAnalyzeEnabled,
  triggerAutoAnalyzeIfEligible,
  // テスト用
  getInflightCount,
  quotaExceededWithInflight,
  carriedCostJpy,
};
