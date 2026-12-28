// routes/video-organization-test.js — 素材広場 / 動画整理ツール（test / experimental）
//
// 設計の核:
//   - 全 endpoint ログイン必須（全ロール開放 / requireAuth のみ。旧: admin 限定）
//   - フロー: upload（D&D アップロード）/ register（既存 Drive ID）→
//             analyze（承認＋AI解析）→ apply（承認＋Drive変更）の 3 段階承認
//   - upload / register 段階では Gemini を 1 度も叩かない（waiting_approval）
//   - analyze は STOP_ALL / DAILY_LIMIT / duration / mime / status / attempt_count を
//     すべて pass してから初めて Vertex AI を呼ぶ
//   - apply は DRY_RUN=true の間は提案差分だけ返す（Drive 上は何も触らない）
//
// Phase 2 追加:
//   - POST /upload  : multer で受けた動画/画像を Drive にアップロード（HEIC→jpeg 変換）
//   - GET  /preview/:fileId : Drive のファイルを Range 対応で stream（プレビュー再生用）
//   - 画像対応（jpg/jpeg/png/webp/heic）
//   - Gemini プロンプト拡張で tags / scenes / mood を保存

const express = require('express');
const multer = require('multer');
const router = express.Router();

const supabase = require('../supabase');
const { requireAuth, requireRole, getEffectiveRoleCodes } = require('../auth');
const rolesUtil = require('../utils/roles');
const guards = require('../lib/video-organization/guards');
const driveLib = require('../lib/video-organization/drive');
const geminiLib = require('../lib/video-organization/gemini');
const heicLib = require('../lib/video-organization/heic');
const SAFE_IMAGE = require('../utils/safe-image');
const { generateFaststartForVideoOrg, generatePreviewForVideoOrg } = require('../lib/faststart');
const googleOAuth = require('../lib/google-oauth');
const { triggerAutoAnalyzeIfEligible, isAutoAnalyzeEnabled } = require('../lib/video-organization/auto-analyze');
const autoApplyLib = require('../lib/video-organization/auto-apply');
const { resolveProjectFolder, sanitizeFolderName } = require('../lib/video-organization/project-folder');

// 大容量 D&D 用 Resumable Upload 機能の有効/無効フラグ。
// 本番初期は false で出して、別ターンで true に切り替える運用とする。
function isResumableUploadEnabled() {
  return ['true', '1', 'on', 'yes'].includes(
    String(process.env.ENABLE_RESUMABLE_UPLOAD || '').toLowerCase()
  );
}

// 共通: feature flag ガード（ENABLE_VIDEO_ORGANIZATION_TEST=false なら 404）
router.use((req, res, next) => {
  if (!guards.isFeatureEnabled()) {
    return res.status(404).json({ error: '素材広場 / 動画整理ツールは無効化されています' });
  }
  next();
});

// 共通: 認証（ログイン必須。ロール制限なし＝全ロール開放）
router.use(requireAuth);

// アップロードを受ける upload エリア
// limits.fileSize は guards.getMaxUploadSizeBytes() で env 連動（既定 25MB）。
// multer の limits は per-file。複数アップロード時の合計はクライアント側で 1 件ずつ送る運用。
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: guards.getMaxUploadSizeBytes() },
});

// フロントが起動時に取得する上限値。クライアント側の事前バリデーション用。
router.get('/limits', (req, res) => {
  res.json({
    max_upload_size_mb: guards.getMaxUploadSizeMB(),
    max_upload_duration_seconds: guards.getMaxUploadDurationSeconds(),
    max_analysis_duration_seconds: guards.getMaxDurationSeconds(),
    daily_analysis_limit: guards.getDailyLimit(),
    // 大容量 D&D を Resumable Upload で Drive 直送するか
    resumable_upload_enabled: isResumableUploadEnabled(),
    // 経路分岐サイズ（バイト）。multer 上限と同値（既定）にして「中間ゾーン」を消滅させる。
    // RESUMABLE_UPLOAD_THRESHOLD_BYTES で個別調整可（guards.getResumableUploadThresholdBytes 参照）。
    resumable_upload_threshold_bytes: guards.getResumableUploadThresholdBytes(),
  });
});

// .mov（video/quicktime）は iPhone / 一眼 / Premiere 書き出しで非常に多い。
// Drive 直送経路でも完了時に同じ検証を通るため、ここに無いと数十GBの素材が弾かれる。
const VIDEO_MIMES = new Set(['video/mp4', 'video/quicktime']);
const IMAGE_MIMES = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp']);
const HEIC_MIMES  = new Set(['image/heic', 'image/heif']);
// MIME を取りこぼすブラウザ向けの拡張子フォールバック（.mov を application/octet-stream や
// 空文字で送ってくるケースがある）。フロントの動画判定 /\.(mp4|mov|m4v)$/i と揃える。
const VIDEO_EXT_RE = /\.(mp4|mov|m4v)$/i;

function mimeToKind(mimeType, filename) {
  const mt = String(mimeType || '').toLowerCase();
  if (VIDEO_MIMES.has(mt)) return 'video';
  if (IMAGE_MIMES.has(mt) || HEIC_MIMES.has(mt)) return 'image';
  if (heicLib.isHeic(mt, filename)) return 'image';
  if (VIDEO_EXT_RE.test(String(filename || ''))) return 'video';
  return null;
}

function logCtx(prefix, payload) {
  console.log(`[video-org] ${prefix}`, JSON.stringify(payload));
}

function getUploadFolderId() {
  return process.env.VIDEO_ORG_UPLOAD_FOLDER_ID
      || process.env.GOOGLE_DRIVE_ROOT_FOLDER_ID
      || '';
}

// 「案件あり」アップロード時のアップロード先フォルダ解決は
// lib/video-organization/project-folder.js の resolveProjectFolder() に共通化した
// （アップロードと AI 解析適用の両方で同じ「クライアント > 案件」階層を ensure するため）。

// ==================== 一覧 ====================
// 「AI解析待ち」(waiting_approval) の行が、なぜ待っているかを一覧 API で返す（ADR 039 D2）。
//   背景: 自動解析は日次上限・プレビュー未完成・自動解析OFF などで静かにスキップされ、
//   理由がサーバーログにしか残らないため、ユーザーには「壊れている」ように見えていた
//   （2026-09-13 IMG_7245〜7248 が日次 5 件到達で待機）。
//   ここでは DB に列を足さず、一覧取得時点の状況から毎回導出する（枠が戻れば表示も自然に消える）。
function buildWaitReason(item, { daily, budget, quotaMode, autoEnabled, stopAll, maxRetry }) {
  if (!item || item.status !== 'waiting_approval') return null;
  if (stopAll) {
    return { code: 'stop_all', short: '⏸ 緊急停止中', message: 'STOP_ALL=true のため AI 解析を停止しています' };
  }
  const isVideo = !item.media_kind || item.media_kind === 'video';
  if (isVideo && (item.preview_status === 'pending' || item.preview_status === 'processing')) {
    return { code: 'preview_processing', short: '🎞 プレビュー生成後に自動解析', message: 'プレビュー生成中です。完了すると自動で AI 解析が始まります' };
  }
  if ((item.attempt_count || 0) >= maxRetry) {
    return { code: 'max_retry', short: `⚠ 再試行上限（${maxRetry}回）`, message: `再試行上限（${maxRetry}回）に達しています。原因を確認のうえ管理者に連絡してください` };
  }
  if (quotaMode === 'budget' && budget?.exceeded && budget.unknown) {
    return {
      code: 'budget_unknown',
      short: '⏸ 予算を確かめられないため停止中',
      message: '今月の AI 解析の使用額を確かめられなかったため、費用が増えすぎないよう自動解析を止めています。集計が復旧したら「未解析をまとめて解析」で再開できます。急ぐ場合は行を選んで「🤖 AI解析する」を押すと個別に実行できます（管理者）',
    };
  }
  if (quotaMode === 'budget' && budget?.exceeded) {
    return {
      code: 'budget_exceeded',
      short: `⏸ 今月のAI解析予算（¥${Math.round(budget.budget_jpy).toLocaleString()}）を使い切り`,
      message: `今月の AI 解析予算（¥${Math.round(budget.spent_jpy).toLocaleString()} / ¥${Math.round(budget.budget_jpy).toLocaleString()}）を使い切ったため待機中です。来月 1 日（日本時間）に枠が戻ります。急ぐ場合は行を選んで「🤖 AI解析する」を押すと個別に実行できます（管理者）。予算は環境変数 MONTHLY_ANALYSIS_BUDGET_JPY で変更できます`,
    };
  }
  if (quotaMode !== 'budget' && daily?.exceeded && daily.unknown) {
    return {
      code: 'daily_unknown',
      short: '⏸ 解析件数を確かめられないため停止中',
      message: '本日の AI 解析の件数を確かめられなかったため、費用が増えすぎないよう自動解析を止めています。集計が復旧したら「未解析をまとめて解析」で再開できます。急ぐ場合は行を選んで「🤖 AI解析する」を押すと個別に実行できます（管理者）',
    };
  }
  if (quotaMode !== 'budget' && daily?.exceeded) {
    return {
      code: 'daily_limit',
      short: `⏸ 本日の解析枠（${daily.limit}件）を使い切り`,
      message: `本日の AI 解析枠（${daily.count}/${daily.limit}件）を使い切ったため待機中です。翌日 0:00（日本時間）に枠が戻り、「未解析をまとめて解析」で再開できます。急ぐ場合は行を選んで「🤖 AI解析する」を押すと個別に実行できます（管理者）`,
    };
  }
  if (!autoEnabled) {
    return { code: 'auto_disabled', short: '⏸ 自動解析OFF', message: '自動解析が無効のため待機中です。「未解析をまとめて解析」または「🤖 AI解析する」で実行してください' };
  }
  return { code: 'pending', short: '⏳ 自動解析の開始待ち', message: '自動解析の開始待ちです。しばらく経っても始まらない場合は「未解析をまとめて解析」で実行できます' };
}

router.get('/list', async (req, res) => {
  try {
    const { q, status, mediaKind, tag, clientId, projectId, folderId } = req.query || {};
    let query = supabase
      .from('video_file_organization_tests')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(200);

    if (status) query = query.eq('status', String(status));
    if (mediaKind) query = query.eq('media_kind', String(mediaKind));
    if (tag) query = query.contains('tags', [String(tag)]);

    // フォルダ絞り込み（ADR 023）。
    //   - folderId 指定 … その任意フォルダに属する素材だけ
    //   - folderId === '__none__' … 未振り分け（folder_id IS NULL）のみ
    if (folderId === '__none__') {
      query = query.is('folder_id', null);
    } else if (folderId) {
      query = query.eq('folder_id', String(folderId));
    }

    // クライアント / 案件での絞り込み（検索バーの2段構えフィルタ）。
    //   - projectId 指定 … その案件の素材だけ
    //   - clientId 指定（案件全体）… そのクライアントの全案件の素材
    //   - どちらも無し … 全体素材（従来どおり全件）
    // project_id は #815 以降のアップロードで記録される。過去分は
    // scripts/backfill_msquare_project_id.js でフォルダ照合して埋める。
    if (projectId) {
      query = query.eq('project_id', String(projectId));
    } else if (clientId) {
      const { data: projRows, error: projErr } = await supabase
        .from('projects')
        .select('id')
        .eq('client_id', String(clientId));
      if (projErr) throw projErr;
      const ids = (projRows || []).map(p => p.id);
      if (ids.length === 0) {
        // 案件を持たないクライアント → 該当素材なし
        { const quota = await guards.checkAnalysisQuota(); return res.json({ items: [], daily: quota.daily, quota }); }
      }
      query = query.in('project_id', ids);
    }
    if (q) {
      // ファイル名・summary・tags での自由検索
      const safe = String(q).replace(/%/g, '\\%').replace(/_/g, '\\_');
      query = query.or(
        `original_filename.ilike.%${safe}%,current_filename.ilike.%${safe}%,summary.ilike.%${safe}%`
      );
    }

    const { data, error } = await query;
    if (error) throw error;
    const quota = await guards.checkAnalysisQuota();
    const ctx = {
      daily: quota.daily,
      budget: quota.budget,
      quotaMode: quota.mode,
      autoEnabled: isAutoAnalyzeEnabled(),
      stopAll: guards.isStopAll(),
      maxRetry: guards.getMaxRetryCount(),
    };
    const items = (data || []).map(it => ({ ...it, wait_reason: buildWaitReason(it, ctx) }));
    res.json({ items, daily: quota.daily, quota });
  } catch (e) {
    console.error('[video-org] list error:', e);
    res.status(500).json({ error: e.message });
  }
});

// 素材広場に登録済みの素材（drive_file_id が一致する行）を返す。無ければ null。
// /preview・/download が「ファイル ID だけで Drive のどのファイルでも読める」入口にならないよう、配信前に必ず通す。
// DB の読み取りに失敗したら throw（呼び出し側の catch で 5xx。Drive からは読まない）。
async function findRegisteredItem(fileId, columns) {
  if (!/^[A-Za-z0-9_-]{10,200}$/.test(String(fileId || ''))) return null;
  const { data, error } = await supabase
    .from('video_file_organization_tests')
    .select(columns)
    .eq('drive_file_id', fileId)
    .maybeSingle();
  if (error) throw error;
  return data || null;
}

// 直送セッションの完了で受け取った Drive ファイルが、そのセッションで上げたものかを判定する。
//   - セッションのアップロード先フォルダ（parent_folder_id）が親に入っている（親が読めないときも登録しない）
//     アップロード先は init で素材広場のルートか案件フォルダに限っている（任意のフォルダは管理者だけ）
//   - ファイルの作成時刻がセッション開始の 10 分前より後（時計のずれの余裕）。前からあるファイルは登録させない
const UPLOAD_SESSION_CLOCK_SKEW_MS = 10 * 60 * 1000;
function isFileFromUploadSession(meta, sess) {
  if (!meta || !sess || !sess.parent_folder_id) return false;
  const parents = Array.isArray(meta.parents) ? meta.parents : [];
  if (!parents.includes(sess.parent_folder_id)) return false;
  const created = Date.parse(meta.createdTime || '');
  const started = Date.parse(sess.created_at || '');
  if (!Number.isFinite(created) || !Number.isFinite(started)) return false;
  return created >= started - UPLOAD_SESSION_CLOCK_SKEW_MS;
}

// ==================== プレビューストリーム（Drive 動画/画像を proxy）====================
// /preview/:fileId  — Range 対応で動画を返す。3 秒ループ再生用。
// 認証必須・admin のみ（router.use 済み）。レスポンスを公開化せず HARUKA セッション経由で配信する。
//
// 重要: <video> は metadata 取得時に Range: bytes=0- を投げてくる。これに 206
// を返さないと <video> が「seekable」と認識せず再生できなくなる。Drive から
// 返ってきたステータスをそのまま転送する設計に変更（旧版は手動 200/206 判定
// で不整合が出いた）。
//
// プレビュー切替の優先順位:
//   1) preview_drive_file_id (新方式: H.264 faststart or WebP 60枚)
//   2) faststart_drive_file_id (旧方式: 常に H.264。互換のため残す)
//   3) 原本 fileId
// ?original=1 を付ければ強制的に原本を返す（検証用）。
// preview が WebP の場合は preview_mime_type を Content-Type にセットして返すので、
// フロントは <img> でも <video> でも受け取れる（image/webp のときは <img>）。
router.get('/preview/:fileId', async (req, res) => {
  const fileId = String(req.params.fileId);
  if (!fileId) return res.status(400).end();
  try {
    // DB に preview 版 / faststart 版があればそれを配信
    // 権限確認（2026-11-24）: 素材広場に登録された素材だけ。登録の無い ID は Drive から読まない（/download と同じ）
    const row = await findRegisteredItem(fileId, 'preview_drive_file_id, preview_mime_type, preview_strategy, faststart_drive_file_id');
    if (!row) return res.status(404).json({ error: '素材広場に登録されていないファイルです' });

    const wantsOriginal = req.query.original === '1';
    let effectiveFileId = fileId;
    let overrideContentType = null;
    if (!wantsOriginal) {
      if (row?.preview_drive_file_id) {
        effectiveFileId = row.preview_drive_file_id;
        overrideContentType = row.preview_mime_type || null;
      } else if (row?.faststart_drive_file_id) {
        effectiveFileId = row.faststart_drive_file_id;
      }
    }

    const range = req.headers.range || null;
    const { stream, status, headers } = await driveLib.getFileStream(effectiveFileId, range);
    // Drive レスポンスから必要なヘッダのみ転送
    const passthrough = ['content-type', 'content-length', 'content-range', 'last-modified', 'etag'];
    for (const k of passthrough) {
      if (headers[k]) res.setHeader(k, headers[k]);
    }
    // preview_mime_type が DB に明示されていればそちらを優先（WebP storyboard の保険）
    if (overrideContentType) {
      res.setHeader('Content-Type', overrideContentType);
    }
    // メンバーが上げたファイルを HFS のオリジンで返すので、動画・音声・画像・PDF 以外は
    // application/octet-stream（ダウンロード扱い）にし、nosniff / CSP sandbox を付ける
    // 304 など本文の無い応答は種類を付けない（キャッシュ済みの種類を書き換えない）
    if (status !== 304) {
      res.setHeader('Content-Type', SAFE_IMAGE.applyProxySafetyHeaders(res, res.getHeader('Content-Type')));
    }
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'private, max-age=60');
    // Drive 側のステータスをそのまま転送（206 / 200 / 304 など）
    res.status(status || 200);
    stream.on('error', (e) => {
      console.error('[video-org] preview stream error:', {
        fileId, effectiveFileId, message: e.message, code: e.code,
      });
      try { res.end(); } catch (_) {}
    });
    req.on('close', () => {
      try { stream.destroy(); } catch (_) {}
    });
    stream.pipe(res);
  } catch (e) {
    // Drive API のエラーをコード別にハンドリング（次のエラー報告で原因を絞り込みやすくする）
    // googleapis 例外は e.code に HTTP ステータス、e.errors[0].reason に reason 文字列が入る
    const upstreamStatus = Number(e?.code) || null;
    const reason = e?.errors?.[0]?.reason || null;
    console.error('[video-org] preview error:', {
      fileId,
      message: e?.message,
      upstreamStatus,
      reason,
    });
    if (!res.headersSent) {
      // 404=ファイルなし、403=権限/quota、429=rate limit、5xx=Drive側障害
      let outStatus = 502;
      if (upstreamStatus === 404) outStatus = 404;
      else if (upstreamStatus === 403) outStatus = 403;
      else if (upstreamStatus === 401) outStatus = 401;
      else if (upstreamStatus === 429) outStatus = 429;
      else if (upstreamStatus && upstreamStatus >= 500) outStatus = 502;
      res.status(outStatus).json({
        error: 'preview_failed',
        upstreamStatus,
        reason,
      });
    }
  }
});

// ==================== 原本ダウンロード ====================
// GET /download/:fileId — アップロード済みの「原本」を Content-Disposition: attachment で配信。
//   - プレビュー（faststart / WebP storyboard）ではなく drive_file_id の原本をそのまま落とす。
//   - SA 認証で Drive から stream するため、ファイルが何 GB でも・ユーザーに直接共有されていなくても DL 可能。
//   - Range 対応（ブラウザのダウンロードマネージャ / レジューム用）。
router.get('/download/:fileId', async (req, res) => {
  const fileId = String(req.params.fileId);
  if (!fileId) return res.status(400).end();
  try {
    // 権限確認（2026-11-24）: 素材広場に登録された素材（video_file_organization_tests の原本）だけを配信する。
    // 以前はファイル ID さえあれば Drive 上のどのファイル（請求書・契約書など）でも SA 経由で読めた。
    // 素材広場の一覧はログインした全員が見られるので、登録済みの素材なら閲覧権限ありとみなす。
    const row = await findRegisteredItem(fileId, 'current_filename, original_filename');
    if (!row) return res.status(404).json({ error: '素材広場に登録されていないファイルです' });
    // --- 公開済み(anyone reader)素材は Google から直接 DL させる（Railway プロキシ回避）---
    // 5.57GB 級の巨大ファイルを Railway 経由でストリーム配信すると、エッジの制約で
    // 「DL は始まるが進まず、部分ファイルも残らず消える」症状が出る（project_railway_upload_502 と同根）。
    // 振り分け済み素材はフォルダごと anyone-with-link reader 公開されているため、
    // ブラウザ↔Google 直結の confirm 付き URL に 302 でリダイレクトする（range 対応で再開可能・高速）。
    try {
      const drive = await driveLib.getDriveService();
      const permRes = await drive.permissions.list({
        fileId, fields: 'permissions(type,role)', supportsAllDrives: true,
      });
      const isPublic = (permRes.data.permissions || []).some(p => p.type === 'anyone');
      if (isPublic) {
        return res.redirect(
          302,
          `https://drive.usercontent.google.com/download?id=${encodeURIComponent(fileId)}&export=download&confirm=t`
        );
      }
    } catch (permErr) {
      console.warn('[video-org] download: 公開判定に失敗、プロキシ配信にフォールバック:', permErr?.message || permErr);
    }

    // ファイル名は DB の current_filename → original_filename の順で採用（無ければ fileId）
    const filename = row?.current_filename || row?.original_filename || `${fileId}`;

    const range = req.headers.range || null;
    const { stream, status, headers } = await driveLib.getFileStream(fileId, range);

    const passthrough = ['content-type', 'content-length', 'content-range', 'last-modified', 'etag'];
    for (const k of passthrough) {
      if (headers[k]) res.setHeader(k, headers[k]);
    }
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'private, max-age=60');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // ダウンロード強制 + 日本語ファイル名は RFC5987（filename*）で安全にエンコード
    const asciiName = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(filename)}`
    );
    res.status(status || 200);
    stream.on('error', (e) => {
      console.error('[video-org] download stream error:', { fileId, message: e.message, code: e.code });
      try { res.end(); } catch (_) {}
    });
    req.on('close', () => { try { stream.destroy(); } catch (_) {} });
    stream.pipe(res);
  } catch (e) {
    const upstreamStatus = Number(e?.code) || null;
    const reason = e?.errors?.[0]?.reason || null;
    console.error('[video-org] download error:', { fileId, message: e?.message, upstreamStatus, reason });
    if (!res.headersSent) {
      let outStatus = 502;
      if (upstreamStatus === 404) outStatus = 404;
      else if (upstreamStatus === 403) outStatus = 403;
      else if (upstreamStatus === 401) outStatus = 401;
      else if (upstreamStatus === 429) outStatus = 429;
      else if (upstreamStatus && upstreamStatus >= 500) outStatus = 502;
      res.status(outStatus).json({ error: 'download_failed', upstreamStatus, reason });
    }
  }
});

// ==================== アップロード（複数ファイル D&D）====================
// multer が LIMIT_FILE_SIZE で reject した時に 413 で返すラッパー
function uploadWithSizeGuard(req, res, next) {
  upload.array('files', 20)(req, res, (err) => {
    if (!err) return next();
    if (err.code === 'LIMIT_FILE_SIZE') {
      const mb = guards.getMaxUploadSizeMB();
      return res.status(413).json({
        error: `ファイルサイズが上限 ${mb}MB を超えています。短く編集するか圧縮してから再アップロードしてください`,
      });
    }
    console.error('[video-org] upload middleware error:', err);
    return res.status(400).json({ error: err.message || 'アップロード処理でエラーが発生しました' });
  });
}

router.post('/upload', uploadWithSizeGuard, async (req, res) => {
  const rootFolderId = getUploadFolderId();
  if (!rootFolderId) {
    return res.status(500).json({ error: 'VIDEO_ORG_UPLOAD_FOLDER_ID / GOOGLE_DRIVE_ROOT_FOLDER_ID が未設定です' });
  }
  // 案件あり（project_id 指定）ならその案件フォルダ、無ければ素材広場ルート直下（従来の自由アップロード）
  let folderId = rootFolderId;
  const projectId = String(req.body?.project_id || '').trim();
  if (projectId) {
    try {
      ({ folderId } = await resolveProjectFolder(projectId, rootFolderId));
    } catch (e) {
      return res.status(400).json({ error: e.message || '案件フォルダの解決に失敗しました' });
    }
  }
  const files = req.files || [];
  if (files.length === 0) return res.status(400).json({ error: 'ファイルが添付されていません' });

  const results = [];
  for (const f of files) {
    try {
      const kind = mimeToKind(f.mimetype, f.originalname);
      if (!kind) {
        results.push({ filename: f.originalname, ok: false, error: `未対応の MIME: ${f.mimetype}` });
        continue;
      }

      // HEIC → JPEG 変換（mime と filename を差し替え）
      let buffer = f.buffer;
      let mimeType = f.mimetype;
      let filename = f.originalname;
      if (heicLib.isHeic(f.mimetype, f.originalname)) {
        try {
          buffer = await heicLib.convertHeicToJpeg(f.buffer);
          mimeType = 'image/jpeg';
          filename = heicLib.jpegFilenameFor(f.originalname);
        } catch (e) {
          results.push({ filename: f.originalname, ok: false, error: `HEIC 変換失敗: ${e.message}` });
          continue;
        }
      }

      // Drive アップロード
      const uploaded = await driveLib.uploadFile({
        buffer, filename, mimeType, parentFolderId: folderId,
      });

      // 動画長の上限チェック（アップロード直後に Drive メタの durationMillis を見る）
      // 上限超過なら課金事故防止のため Drive から削除して 422 相当を返す。
      // durationSeconds が取得できないケース（Drive がまだ処理中など）はそのまま通し、
      // analyze 段階で再度 MAX_DURATION_SECONDS で弾く（多層防御）。
      const maxDur = guards.getMaxUploadDurationSeconds();
      if (kind === 'video' && uploaded.durationSeconds && uploaded.durationSeconds > maxDur) {
        // 戻り値は { ok, status, reason, message }。失敗してもログだけ残してフロー継続。
        // 共有ドライブの SA は canDelete=false のため完全削除は失敗する。ゴミ箱送りで確実に外す。
        await driveLib.trashFile(uploaded.fileId);
        logCtx('upload-rejected-too-long', {
          at: new Date().toISOString(), by: req.user?.email,
          filename: f.originalname,
          duration: uploaded.durationSeconds,
          limit: maxDur,
        });
        results.push({
          filename: f.originalname, ok: false,
          error: `動画長 ${uploaded.durationSeconds}秒 が上限 ${maxDur}秒 を超えています。短く編集してから再アップロードしてください`,
        });
        continue;
      }

      // DB 登録
      const parentName = await driveLib.getParentFolderName(uploaded.parents[0] || folderId);
      const row = {
        drive_file_id: uploaded.fileId,
        original_filename: uploaded.fileName,
        current_filename: uploaded.fileName,
        mime_type: uploaded.mimeType,
        file_size: uploaded.size,
        drive_url: uploaded.webViewLink,
        current_parent_folder_id: uploaded.parents[0] || folderId,
        current_parent_folder_name: parentName,
        video_duration_seconds: uploaded.durationSeconds,
        media_kind: kind,
        thumbnail_url: uploaded.thumbnailLink,
        status: 'waiting_approval',
        dry_run: guards.isDryRun(),
        created_by: req.user?.id || null,
        // 案件指定があれば保持。解析適用(auto-apply)で案件フォルダ直下へ配置するために使う。
        project_id: projectId || null,
      };
      const { data: inserted, error: insertError } = await supabase
        .from('video_file_organization_tests')
        .insert(row)
        .select()
        .single();
      if (insertError) throw insertError;

      logCtx('upload', {
        at: new Date().toISOString(),
        by: req.user?.email,
        fileId: uploaded.fileId,
        fileName: uploaded.fileName,
        size: uploaded.size,
        kind,
      });

      // プレビュー自動生成: 動画なら無条件で fire-and-forget で起動。
      // generatePreviewForVideoOrg() 内部で短尺=H.264 / 長尺=WebPストーリーボードを動画長で自動分岐する。
      // フロントは preview_status を 5s ポーリングして完了したら自動再描画する設計。
      // Phase 1 (ENABLE_AUTO_ANALYZE=true): プレビュー完了後に AI 解析を fire-and-forget で連鎖キック。
      try {
        if (kind === 'video') {
          generatePreviewForVideoOrg({ rowId: inserted.id })
            .then(() => triggerAutoAnalyzeIfEligible({ rowId: inserted.id }))
            .catch(err => console.error('[video-org] preview/auto-analyze chain failed:', err?.message || err));
        } else if (kind === 'image') {
          // 画像はプレビュー生成不要なので直接 auto-analyze をキック
          triggerAutoAnalyzeIfEligible({ rowId: inserted.id })
            .catch(err => console.error('[video-org] auto-analyze (image) failed:', err?.message || err));
        }
      } catch (e) {
        console.warn('[video-org] preview/auto-analyze kick failed:', e.message);
      }

      results.push({ filename: f.originalname, ok: true, item: inserted });
    } catch (e) {
      console.error('[video-org] upload file error:', f.originalname, e);
      results.push({ filename: f.originalname, ok: false, error: e.message });
    }
  }
  res.json({ results });
});

// ==================== fileId による既存 Drive 登録（旧互換）====================
// 既存の Drive ファイル ID を素材広場に取り込む口。画面からは使っていない（アップロードは /upload・直送）。
// 誰でも任意の ID を登録できると、登録 → /download で Drive 上のどのファイルでも読めてしまうので管理者に限る（2026-11-24）。
router.post('/register', requireRole('admin'), async (req, res) => {
  const fileId = String(req.body?.fileId || '').trim();
  if (!fileId) return res.status(400).json({ error: 'fileId が必要です' });
  const projectId = String(req.body?.project_id || '').trim();

  try {
    const { data: existing } = await supabase
      .from('video_file_organization_tests')
      .select('id, status')
      .eq('drive_file_id', fileId)
      .maybeSingle();
    if (existing) {
      return res.status(409).json({ error: '既に登録済みです', existing_status: existing.status });
    }

    const meta = await driveLib.getVideoFileMeta(fileId);
    if (!meta || !meta.fileId) {
      return res.status(404).json({ error: 'Google Drive 上に該当ファイルが見つかりません' });
    }
    const kind = mimeToKind(meta.mimeType, meta.fileName);
    if (!kind) {
      return res.status(422).json({ error: `対象外の MIME: ${meta.mimeType}` });
    }

    const parentId = (meta.parents && meta.parents[0]) || null;
    const parentName = await driveLib.getParentFolderName(parentId);
    const thumb = await driveLib.getThumbnailLink(fileId);

    const row = {
      drive_file_id: fileId,
      original_filename: meta.fileName,
      current_filename: meta.fileName,
      mime_type: meta.mimeType,
      file_size: meta.size,
      drive_url: meta.webViewLink,
      current_parent_folder_id: parentId,
      current_parent_folder_name: parentName,
      video_duration_seconds: meta.durationSeconds,
      media_kind: kind,
      thumbnail_url: thumb,
      status: 'waiting_approval',
      dry_run: guards.isDryRun(),
      created_by: req.user?.id || null,
      // 案件指定があれば保持。解析適用(auto-apply)で案件フォルダ直下へ配置するために使う。
      project_id: projectId || null,
    };

    const { data: inserted, error: insertError } = await supabase
      .from('video_file_organization_tests')
      .insert(row).select().single();
    if (insertError) throw insertError;

    logCtx('register', {
      at: new Date().toISOString(), by: req.user?.email,
      fileId, fileName: meta.fileName, size: meta.size, kind,
    });

    // プレビュー自動生成: 動画なら無条件で fire-and-forget で起動。
    // generatePreviewForVideoOrg() 内部で短尺=H.264 / 長尺=WebPストーリーボードを動画長で自動分岐する。
    // Phase 1 (ENABLE_AUTO_ANALYZE=true): プレビュー完了後に AI 解析を fire-and-forget で連鎖キック。
    try {
      if (kind === 'video') {
        generatePreviewForVideoOrg({ rowId: inserted.id })
          .then(() => triggerAutoAnalyzeIfEligible({ rowId: inserted.id }))
          .catch(err => console.error('[video-org] preview/auto-analyze chain failed:', err?.message || err));
      } else if (kind === 'image') {
        triggerAutoAnalyzeIfEligible({ rowId: inserted.id })
          .catch(err => console.error('[video-org] auto-analyze (image) failed:', err?.message || err));
      }
    } catch (e) {
      console.warn('[video-org] preview/auto-analyze kick failed:', e.message);
    }

    res.json({ item: inserted });
  } catch (e) {
    console.error('[video-org] register error:', e);
    res.status(500).json({ error: e.message });
  }
});

// ==================== AI 解析（要承認）====================
// ADR 039: 手動「🤖 AI解析する」。実解析は自動解析と同じ triggerAutoAnalyzeIfEligible に集約し、
//   - 管理者（実効ロール）だけ件数／予算ガードを通さない（ignoreQuota: 管理者の明示操作）。
//     ルーター全体は requireAuth のみ（全ロール開放）なので、管理者以外は上限の内側でだけ動かし、
//     モデルも自動と同じ（Pro 系は使わない）。以前は誰でも上限を無視できた（2026-12-16）。
//     VIEW AS 中の管理者は表示中のロールとして扱う（ADR 015）
//   - モデルは GEMINI_MODEL_MANUAL（D3: 手動再解析だけ Pro 系・管理者のみ）
//   - approved_by に操作者、振り分けは manual-analyze として操作者の OAuth で実行
//   の 3 点だけ自動と異なる。旧実装は 200 行の重複コードだった。
router.post('/analyze', async (req, res) => {
  const fileId = String(req.body?.fileId || '').trim();
  if (!fileId) return res.status(400).json({ error: 'fileId が必要です' });

  try {
    if (guards.isStopAll()) {
      return res.status(423).json({ error: 'STOP_ALL=true のため解析を停止しています' });
    }
    const { data: item, error: fetchError } = await supabase
      .from('video_file_organization_tests')
      .select('id, status')
      .eq('drive_file_id', fileId)
      .maybeSingle();
    if (fetchError) throw fetchError;
    if (!item) return res.status(404).json({ error: '先に register / upload が必要です' });
    if (!['waiting_approval', 'failed', 'skipped'].includes(item.status)) {
      return res.status(409).json({ error: `現在の status (${item.status}) からは解析できません` });
    }

    const isAdmin = rolesUtil.roleCodesMatchAny(await getEffectiveRoleCodes(req), ['admin']);
    const result = await triggerAutoAnalyzeIfEligible({
      rowId: item.id,
      ignoreFeatureFlag: true,
      ignoreQuota: isAdmin,
      modelName: isAdmin ? guards.getManualModelName() : null,
      approvedBy: req.user?.id || null,
      applySource: 'manual-analyze',
      applyUserId: req.user?.id || null,
    });

    if (result.skipped) {
      const r = String(result.reason || '');
      if (r === 'duration-exceeded' || r === 'inline-size-exceeded') {
        return res.status(422).json({ error: '動画が長すぎる／大きすぎるため解析できません。プレビュー生成後に再試行してください', reason: r });
      }
      if (r === 'max-retry-exceeded') {
        return res.status(429).json({ error: `MAX_RETRY_COUNT (${guards.getMaxRetryCount()}) に到達しています`, reason: r });
      }
      if (r.startsWith('bad-status')) return res.status(409).json({ error: r, reason: r });
      if (r === 'budget-exceeded' || r === 'daily-limit-exceeded') {
        return res.status(429).json({ error: r === 'budget-exceeded'
          ? '今月のAI解析の予算に達しているため解析できません（来月1日に回復します）。急ぎの場合は管理者に依頼してください'
          : '本日のAI解析の上限に達しているため解析できません（翌0:00 に回復します）。急ぎの場合は管理者に依頼してください', reason: r });
      }
      if (r === 'budget-unknown' || r === 'daily-unknown') {
        return res.status(503).json({ error: 'AI解析の使用額を確かめられないため、いまは解析できません。少し時間をおいてお試しください', reason: r });
      }
      return res.status(422).json({ error: `解析を開始できませんでした (${r})`, reason: r });
    }
    if (!result.ok) {
      const r = String(result.reason || '');
      const msg = r === 'gemini-failed' ? 'Gemini 呼び出しに失敗しました'
        : r === 'json-parse-failed' ? 'Gemini レスポンスが JSON ではありません'
        : r === 'download-failed' ? 'Drive からのダウンロードに失敗しました'
        : `解析に失敗しました (${r})`;
      return res.status(502).json({ error: msg, reason: r });
    }
    res.json({ item: result.item, cost: result.cost || null });
  } catch (e) {
    console.error('[video-org] analyze error:', e);
    res.status(500).json({ error: e.message });
  }
});

// ==================== 承認待ちを一括 AI 解析 ====================
//
// 「AI解析の承認待ち」を廃止したので、既にその状態で溜まっているレコードを
// まとめて解析キックするための口。1 クリックで未解析分を一気に処理する。
//
// 安全装置:
//   - STOP_ALL を尊重
//   - DAILY_ANALYSIS_LIMIT（既定 5 回/日）を尊重。残り枠ぶんだけ古い順に起動し、
//     超過分は waiting_approval のまま残す（暴走課金を防ぐ＝ユーザー方針「上限維持」）。
//   - 実解析は triggerAutoAnalyzeIfEligible に委譲（全ガードを再度通す）。fire-and-forget。
//
// 権限: 管理者（admin）のみ。一括解析は本日の解析上限の残り枠を一気に消費し従量課金を
//   発生させるため、全ロール開放は危険。フロント側も isTopAdmin() でボタンを隠すが、
//   API を直叩きされても弾けるよう requireRole('admin') を本エンドポイント単体に付ける
//   （ルーター全体は requireAuth のみ＝全ロール開放のままにする）。
const BATCH_CONCURRENCY = 3;
function runBatchInBackground(rowIds, { concurrency = BATCH_CONCURRENCY, trigger = triggerAutoAnalyzeIfEligible } = {}) {
  const queue = rowIds.slice();
  const worker = async () => {
    while (queue.length) {
      const rowId = queue.shift();
      try {
        await trigger({ rowId, ignoreFeatureFlag: true });
      } catch (err) {
        console.error('[video-org] batch analyze error', rowId, err?.message || err);
      }
    }
  };
  return Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, worker));
}

router.post('/analyze-pending-batch', requireRole('admin'), async (req, res) => {
  try {
    if (guards.isStopAll()) {
      return res.status(423).json({ error: 'STOP_ALL=true のため解析を停止しています' });
    }

    // 残り枠を算出（手動 /analyze と違い、ここは暴走防止のため上限を尊重する）。
    //   予算モード（MONTHLY_ANALYSIS_BUDGET_JPY）では「件数」の残りは無いので、予算内なら全件キックし、
    //   1 件ごとの予算チェックは triggerAutoAnalyzeIfEligible 側で行う（超えた時点で以降が待機）。
    const quota = await guards.checkAnalysisQuota();
    const daily = quota.daily;
    // 上限超過・集計不能（unknown）のときはモードに関係なく 1 件も起動しない（費用を膨らませない）
    const remaining = quota.exceeded
      ? 0
      : quota.mode === 'budget'
      ? Number.MAX_SAFE_INTEGER
      : Math.max(0, (daily.limit || 0) - (daily.count || 0));

    // 未解析（承認待ち）レコードを古い順に取得
    const { data: pending, error: fetchError } = await supabase
      .from('video_file_organization_tests')
      .select('id, drive_file_id, original_filename')
      .eq('status', 'waiting_approval')
      .order('created_at', { ascending: true });
    if (fetchError) throw fetchError;

    const totalWaiting = (pending || []).length;
    const toRun = (pending || []).slice(0, remaining);

    // 裏で同時 BATCH_CONCURRENCY 件ずつ順に流す。各レコードで全ガードを再度通す（重複起動は status ガードで弾かれる）。
    //   以前は全件を同時に起動していたため、予算の直前でも全件が上限確認を通っていた（2026-12-16）。
    //   上限に達した以降の分は auto-analyze 側で待機（waiting_approval のまま）になる。
    // ignoreFeatureFlag=true: 明示操作なので ENABLE_AUTO_ANALYZE の値に関係なく実行する。
    runBatchInBackground(toRun.map(r => r.id));

    const remainingOut = remaining === Number.MAX_SAFE_INTEGER ? null : remaining;
    logCtx('analyze-batch', {
      at: new Date().toISOString(), by: req.user?.email,
      totalWaiting, started: toRun.length,
      daily_count: daily.count, daily_limit: daily.limit,
      quota_mode: quota.mode, spent_jpy: quota.budget.spent_jpy, budget_jpy: quota.budget.budget_jpy,
      remaining: remainingOut,
    });

    res.json({
      started: toRun.length,
      totalWaiting,
      remaining: remainingOut,
      dailyLimit: daily.limit,
      dailyCount: daily.count,
      quotaMode: quota.mode,
      quotaUnknown: !!quota.unknown,
      budget: quota.budget,
    });
  } catch (e) {
    console.error('[video-org] analyze-pending-batch error:', e);
    res.status(500).json({ error: e.message });
  }
});

// ==================== 適用（手動再実行: awaiting_review / apply_failed からの復帰用）====================
//
// 旧仕様: analysis_completed の DRY_RUN プレビューを返す MVP。
// 新仕様 (PR #TBD): AI 解析完了で auto-apply が自動的に走るため、analysis_completed では呼ばない。
//   - awaiting_review: 確認後に手動で適用するための再実行口
//   - apply_failed   : Drive 操作失敗からの再試行口
//   - analysis_completed: 409（auto-apply が走るはずなので手動 /apply は不要）
//   - applied        : 409（既に適用済み）
router.post('/apply', async (req, res) => {
  const fileId = String(req.body?.fileId || '').trim();
  if (!fileId) return res.status(400).json({ error: 'fileId が必要です' });

  try {
    if (guards.isStopAll()) {
      return res.status(423).json({ error: 'STOP_ALL=true のため適用を停止しています' });
    }

    const { data: item } = await supabase
      .from('video_file_organization_tests')
      .select('*').eq('drive_file_id', fileId).maybeSingle();
    if (!item) return res.status(404).json({ error: '登録されていません' });

    if (!['awaiting_review', 'apply_failed'].includes(item.status)) {
      return res.status(409).json({
        error: `status=${item.status} は手動適用対象外（awaiting_review / apply_failed のみ。analysis_completed は自動で適用されます）`,
      });
    }
    if (!item.recommended_filename || !item.recommended_folder) {
      return res.status(422).json({ error: '提案ファイル名 / フォルダが空です' });
    }

    logCtx('apply-manual', {
      at: new Date().toISOString(), by: req.user?.email,
      fileId, prev_status: item.status,
    });

    const result = await autoApplyLib.applyForRow({
      rowId: item.id,
      userId: req.user?.id,
      actorUserId: req.user?.id,
      source: 'manual-retry',
    });
    if (!result.ok) {
      return res.status(502).json({ error: result.error || '適用に失敗しました', result });
    }
    res.json({ applied: result.status === 'applied', status: result.status, diff: result.diff });
  } catch (e) {
    console.error('[video-org] apply error:', e);
    res.status(500).json({ error: e.message });
  }
});

// ==================== ファイル名の手動リネーム ====================
//
// 画面の「振り分け提案」欄からファイル名を直接編集して保存する口。
// Drive 上の実ファイルを SA でリネームし、DB の current_filename / recommended_filename を揃える。
//   - Drive 操作はアップロード・適用・削除フォールバックと同じ SA 人格（ADR 019 改訂 / PR #804・#812）
//   - 拡張子はユーザー入力に拡張子が無ければ元ファイルの拡張子を補完して保護する
router.post('/rename', async (req, res) => {
  const fileId = String(req.body?.fileId || '').trim();
  let newName = String(req.body?.newFilename || '').trim();
  if (!fileId) return res.status(400).json({ error: 'fileId が必要です' });
  if (!newName) return res.status(400).json({ error: '新しいファイル名が空です' });
  // パス区切りは Drive のファイル名に使えないので弾く
  if (/[\/\\]/.test(newName)) {
    return res.status(422).json({ error: 'ファイル名に / や \\ は使えません' });
  }

  try {
    const { data: item } = await supabase
      .from('video_file_organization_tests')
      .select('*').eq('drive_file_id', fileId).maybeSingle();
    if (!item) return res.status(404).json({ error: '登録されていません' });

    // 拡張子の保護: 新ファイル名に拡張子が無ければ元ファイル名の拡張子を補完する
    const currentName = item.current_filename || item.recommended_filename || item.original_filename || '';
    const extMatch = currentName.match(/(\.[^.\/\\]+)$/);
    const currentExt = extMatch ? extMatch[1] : '';
    if (currentExt && !new RegExp(`\\${currentExt}$`, 'i').test(newName)) {
      // 別の拡張子で終わっていなければ補完（誤って拡張子を消した場合の救済）
      if (!/\.[^.\/\\]{1,8}$/.test(newName)) {
        newName = `${newName}${currentExt}`;
      }
    }

    // Drive 上の実ファイルを SA でリネーム
    const saDrive = await driveLib.getDriveService();
    await saDrive.files.update({
      fileId: item.drive_file_id,
      requestBody: { name: newName },
      fields: 'id,name',
      supportsAllDrives: true,
    });

    // プレビュー webp / faststart も原本と同じベース名に揃える（素材広場でセット判別するため）。
    //   例: 原本 ..._Log.mp4 → プレビュー ..._Log.webp。失敗しても原本リネームは成功扱いにする。
    let previewRename = [];
    try {
      previewRename = await driveLib.renameDerivedPreviewsToMatch({
        client: saDrive,
        newMasterName: newName,
        previewFileIds: [item.preview_drive_file_id, item.faststart_drive_file_id],
      });
    } catch (previewErr) {
      console.warn('[video-org] rename: preview rename skipped:', previewErr?.message || previewErr);
    }

    // DB を揃える（現在名・提案名の両方を新名に）
    const { error: upErr } = await supabase
      .from('video_file_organization_tests')
      .update({
        current_filename: newName,
        recommended_filename: newName,
      })
      .eq('id', item.id);
    if (upErr) throw upErr;

    logCtx('rename', {
      at: new Date().toISOString(), by: req.user?.email,
      fileId, from: currentName, to: newName,
      previews: previewRename,
    });

    res.json({ ok: true, filename: newName, previews: previewRename });
  } catch (e) {
    const msg = e?.errors?.[0]?.message || e?.message || String(e);
    console.error('[video-org] rename error:', msg);
    res.status(500).json({ error: msg });
  }
});

// ==================== 任意フォルダ（ADR 023）====================
//
// 素材広場の「任意フォルダ」: 1 案件の中で素材を撮影回・用途ごとに箱分けする機能。
// Drive 上にも同じ階層でフォルダを ensure し（SA / getOrCreateFolder）、
// DB（material_square_folders）を正として一覧・件数バッジ・絞り込みを出す。
//
// 階層は 2 パターンのみ（ADR 023 / CHECK 制約 msf_client_required_when_project）:
//   - project_id あり（client_id 必須）… ルート/クライアント/案件/[任意フォルダ]
//   - client/project とも NULL         … 素材広場ルート直下/[任意フォルダ]
// 「クライアントのみ（案件 NULL）」は不許可。

// 共通: material_square_folders 行 → API レスポンス形へ整形（materialCount を付与）。
function shapeFolderRow(row, materialCount = 0) {
  return {
    id: row.id,
    name: row.name,
    drive_folder_id: row.drive_folder_id,
    drive_url: row.drive_url || null,
    client_id: row.client_id || null,
    project_id: row.project_id || null,
    materialCount,
    created_at: row.created_at,
  };
}

// 複数フォルダの素材件数を 1 クエリでまとめて集計（N+1 回避）。
//   folderIds を folder_id IN (...) で引いて JS 側で件数を数える。
async function countMaterialsByFolder(folderIds) {
  const counts = {};
  for (const id of folderIds) counts[id] = 0;
  if (folderIds.length === 0) return counts;
  const { data, error } = await supabase
    .from('video_file_organization_tests')
    .select('folder_id')
    .in('folder_id', folderIds);
  if (error) throw error;
  for (const r of (data || [])) {
    if (r.folder_id && counts[r.folder_id] !== undefined) counts[r.folder_id] += 1;
  }
  return counts;
}

// ---- フォルダ階層ブラウザ: クライアント / 案件レベル ----
// GET /folders/clients … 素材があるクライアントのみ（素材数付き・name昇順）。階層ナビの最上位。
router.get('/folders/clients', async (req, res) => {
  try {
    const { data: mats, error } = await supabase
      .from('video_file_organization_tests')
      .select('project_id')
      .not('project_id', 'is', null);
    if (error) throw error;
    const byProject = {};
    for (const m of (mats || [])) byProject[m.project_id] = (byProject[m.project_id] || 0) + 1;
    const projIds = Object.keys(byProject);
    if (projIds.length === 0) return res.json({ clients: [] });
    const { data: projs, error: pErr } = await supabase
      .from('projects')
      .select('id, client_id, clients(id, name)')
      .in('id', projIds);
    if (pErr) throw pErr;
    const byClient = {};
    for (const p of (projs || [])) {
      const cid = p.client_id;
      if (!cid) continue;
      if (!byClient[cid]) byClient[cid] = { id: cid, name: p.clients?.name || '(クライアント不明)', materialCount: 0 };
      byClient[cid].materialCount += byProject[p.id] || 0;
    }
    const clients = Object.values(byClient).sort((a, b) => String(a.name).localeCompare(String(b.name), 'ja'));
    res.json({ clients });
  } catch (e) {
    console.error('[video-org] folders/clients error:', e);
    res.status(500).json({ error: e.message });
  }
});

// GET /folders/projects?clientId= … そのクライアントの全案件（素材数付き・name昇順）。
//   Drive ミラーとして素材 0 の案件も見せる（任意フォルダを作る余地を残す）。
router.get('/folders/projects', async (req, res) => {
  try {
    const clientId = req.query?.clientId ? String(req.query.clientId) : null;
    if (!clientId) return res.status(400).json({ error: 'clientId が必要です' });
    const { data: projs, error } = await supabase
      .from('projects')
      .select('id, name')
      .eq('client_id', clientId);
    if (error) throw error;
    const pids = (projs || []).map(p => p.id);
    if (pids.length === 0) return res.json({ projects: [] });
    const { data: mats, error: mErr } = await supabase
      .from('video_file_organization_tests')
      .select('project_id')
      .in('project_id', pids);
    if (mErr) throw mErr;
    const byProject = {};
    for (const m of (mats || [])) byProject[m.project_id] = (byProject[m.project_id] || 0) + 1;
    const projects = (projs || [])
      .map(p => ({ id: p.id, name: p.name, materialCount: byProject[p.id] || 0 }))
      .sort((a, b) => String(a.name).localeCompare(String(b.name), 'ja'));
    res.json({ projects });
  } catch (e) {
    console.error('[video-org] folders/projects error:', e);
    res.status(500).json({ error: e.message });
  }
});

// ---- 一覧 ----
// GET /folders?projectId=
//   - projectId あり … その案件直下のフォルダ
//   - projectId なし … ルート直下（client_id IS NULL AND project_id IS NULL）
router.get('/folders', async (req, res) => {
  try {
    const projectId = req.query?.projectId ? String(req.query.projectId) : null;

    let query = supabase
      .from('material_square_folders')
      .select('id, name, drive_folder_id, drive_url, client_id, project_id, created_at')
      .order('created_at', { ascending: true });

    if (projectId) {
      query = query.eq('project_id', projectId);
    } else {
      query = query.is('client_id', null).is('project_id', null);
    }

    const { data: rows, error } = await query;
    if (error) throw error;

    const folderIds = (rows || []).map(r => r.id);
    const counts = await countMaterialsByFolder(folderIds);
    const folders = (rows || []).map(r => shapeFolderRow(r, counts[r.id] || 0));
    res.json({ folders });
  } catch (e) {
    console.error('[video-org] folders list error:', e);
    res.status(500).json({ error: e.message });
  }
});

// ---- 作成 ----
// POST /folders  body: { name, projectId? }
//   - projectId あり … 案件を取得 → resolveProjectFolder で案件フォルダを ensure
//       → その直下に getOrCreateFolder。client_id は案件の client_id を非正規化保存。
//   - projectId なし … 素材広場ルート直下に getOrCreateFolder。client/project とも NULL。
//   冪等: 同一階層・同一 name の行が既にあればそれを返す（Drive 側も getOrCreateFolder が冪等）。
router.post('/folders', async (req, res) => {
  try {
    const rawName = String(req.body?.name || '').trim();
    if (!rawName) return res.status(400).json({ error: 'フォルダ名が必要です' });
    const projectId = req.body?.projectId ? String(req.body.projectId) : null;

    const rootFolderId = getUploadFolderId();
    if (!rootFolderId) {
      return res.status(500).json({ error: '素材広場ルートフォルダ（VIDEO_ORG_UPLOAD_FOLDER_ID）が未設定です' });
    }

    const folderName = sanitizeFolderName(rawName);
    if (!folderName) return res.status(400).json({ error: 'フォルダ名が空です' });

    let clientId = null;
    let parentDriveFolderId;

    if (projectId) {
      // 案件存在チェック（client_id を取得）
      const { data: project, error: projErr } = await supabase
        .from('projects')
        .select('id, client_id')
        .eq('id', projectId)
        .maybeSingle();
      if (projErr) throw projErr;
      if (!project) return res.status(404).json({ error: '指定された案件が見つかりません' });
      clientId = project.client_id || null;

      // クライアント → 案件フォルダを ensure し、その直下に任意フォルダを ensure
      const proj = await resolveProjectFolder(projectId, rootFolderId);
      parentDriveFolderId = await driveLib.getOrCreateFolder(proj.folderId, folderName);
    } else {
      // ルート直下
      parentDriveFolderId = await driveLib.getOrCreateFolder(rootFolderId, folderName);
    }

    // 冪等: 同一階層・同一 name の DB 行があれば再利用（重複行を作らない）。
    let existingQuery = supabase
      .from('material_square_folders')
      .select('id, name, drive_folder_id, drive_url, client_id, project_id, created_at')
      .eq('name', folderName);
    if (projectId) {
      existingQuery = existingQuery.eq('project_id', projectId);
    } else {
      existingQuery = existingQuery.is('client_id', null).is('project_id', null);
    }
    const { data: existing, error: exErr } = await existingQuery.maybeSingle();
    if (exErr) throw exErr;
    if (existing) {
      return res.json({ folder: shapeFolderRow(existing, 0) });
    }

    // Drive の webViewLink を取得（drive_url 保存用）
    let driveUrl = null;
    try {
      const saDrive = await driveLib.getDriveService();
      const { data: meta } = await saDrive.files.get({
        fileId: parentDriveFolderId,
        fields: 'id,webViewLink',
        supportsAllDrives: true,
      });
      driveUrl = meta?.webViewLink || null;
    } catch (linkErr) {
      console.warn('[video-org] folder webViewLink fetch failed:', linkErr?.message || linkErr);
    }

    const { data: inserted, error: insErr } = await supabase
      .from('material_square_folders')
      .insert({
        name: folderName,
        drive_folder_id: parentDriveFolderId,
        drive_url: driveUrl,
        client_id: clientId,
        project_id: projectId,
        created_by: req.user?.id || null,
      })
      .select('id, name, drive_folder_id, drive_url, client_id, project_id, created_at')
      .single();
    if (insErr) throw insErr;

    logCtx('folder-create', {
      at: new Date().toISOString(), by: req.user?.email,
      folderId: inserted.id, name: folderName, projectId, clientId,
      driveFolderId: parentDriveFolderId,
    });

    res.json({ folder: shapeFolderRow(inserted, 0) });
  } catch (e) {
    console.error('[video-org] folder create error:', e);
    res.status(500).json({ error: e.message });
  }
});

// ---- 素材の移動（振り分け）----
// POST /folders/move  body: { fileIds: [vfot.id...], folderId: uuid|null }
//   - folderId 非null … 対象フォルダへ移動（Drive 上は addParents/removeParents）。
//       移動先フォルダが project_id を持つ場合、素材の project_id と一致しない素材はスキップ。
//   - folderId=null  … フォルダ解除。案件フォルダ直下（素材に project_id があれば）／無ければルートへ戻す。
router.post('/folders/move', async (req, res) => {
  try {
    const fileIds = Array.isArray(req.body?.fileIds) ? req.body.fileIds.filter(Boolean) : [];
    const folderId = req.body?.folderId ? String(req.body.folderId) : null;
    if (fileIds.length === 0) {
      return res.status(400).json({ error: '移動する素材（fileIds）が指定されていません' });
    }

    const rootFolderId = getUploadFolderId();
    if (!rootFolderId) {
      return res.status(500).json({ error: '素材広場ルートフォルダ（VIDEO_ORG_UPLOAD_FOLDER_ID）が未設定です' });
    }

    // 移動先フォルダ（folderId 非null のとき）を取得
    let destFolder = null; // material_square_folders 行
    if (folderId) {
      const { data: f, error: fErr } = await supabase
        .from('material_square_folders')
        .select('id, drive_folder_id, project_id')
        .eq('id', folderId)
        .maybeSingle();
      if (fErr) throw fErr;
      if (!f) return res.status(404).json({ error: '移動先フォルダが見つかりません' });
      destFolder = f;
    }

    const saDrive = await driveLib.getDriveService();
    // 案件フォルダ id の解決はキャッシュ（同一案件の素材を複数移動するときの重複 ensure を避ける）
    const projectFolderCache = {};
    async function resolveProjectFolderCached(pid) {
      if (!pid) return null;
      if (projectFolderCache[pid] !== undefined) return projectFolderCache[pid];
      try {
        const proj = await resolveProjectFolder(pid, rootFolderId);
        projectFolderCache[pid] = proj.folderId;
      } catch (_) {
        projectFolderCache[pid] = null;
      }
      return projectFolderCache[pid];
    }

    let moved = 0;
    const skipped = [];

    for (const fileId of fileIds) {
      try {
        const { data: item, error: itemErr } = await supabase
          .from('video_file_organization_tests')
          .select('id, drive_file_id, project_id, current_parent_folder_id')
          .eq('id', String(fileId))
          .maybeSingle();
        if (itemErr) throw itemErr;
        if (!item) {
          skipped.push({ fileId, reason: '素材が見つかりません' });
          continue;
        }
        if (!item.drive_file_id) {
          skipped.push({ fileId, reason: 'Drive ファイル ID が未設定です' });
          continue;
        }

        // 整合性ガード: 移動先フォルダが案件を持つなら、素材の project_id と一致必須。
        if (destFolder && destFolder.project_id) {
          if (String(item.project_id || '') !== String(destFolder.project_id)) {
            skipped.push({ fileId, reason: '別案件のフォルダへは移動できません' });
            continue;
          }
        }

        // 移動先 Drive フォルダを決定
        let destDriveFolderId;
        if (destFolder) {
          destDriveFolderId = destFolder.drive_folder_id;
        } else {
          // フォルダ解除: 案件フォルダ直下（project_id があれば）／無ければルート
          destDriveFolderId = (await resolveProjectFolderCached(item.project_id)) || rootFolderId;
        }

        // 現在の親を取得して removeParents に渡す
        const { data: meta } = await saDrive.files.get({
          fileId: item.drive_file_id,
          fields: 'id,parents',
          supportsAllDrives: true,
        });
        const currentParent = meta?.parents?.[0] || item.current_parent_folder_id || null;

        // Drive 上で移動（移動先が現在の親と同じなら addParents は冪等に無害）
        const opts = {
          fileId: item.drive_file_id,
          fields: 'id,parents',
          supportsAllDrives: true,
        };
        if (destDriveFolderId && destDriveFolderId !== currentParent) {
          opts.addParents = destDriveFolderId;
          if (currentParent) opts.removeParents = currentParent;
          await saDrive.files.update({ ...opts, requestBody: {} });
        }

        // DB 更新（folder_id / current_parent_folder_id）
        const { error: upErr } = await supabase
          .from('video_file_organization_tests')
          .update({
            folder_id: destFolder ? destFolder.id : null,
            current_parent_folder_id: destDriveFolderId || null,
          })
          .eq('id', item.id);
        if (upErr) throw upErr;

        moved += 1;
      } catch (perItemErr) {
        console.warn('[video-org] folder move per-item error:', fileId, perItemErr?.message || perItemErr);
        skipped.push({ fileId, reason: perItemErr?.message || String(perItemErr) });
      }
    }

    logCtx('folder-move', {
      at: new Date().toISOString(), by: req.user?.email,
      folderId, requested: fileIds.length, moved, skipped: skipped.length,
    });

    res.json({ ok: true, moved, skipped });
  } catch (e) {
    console.error('[video-org] folder move error:', e);
    res.status(500).json({ error: e.message });
  }
});

// ---- 削除 ----
// DELETE /folders/:id
//   - 中に素材（folder_id 参照）が 1 件でもあれば 409（先に移動を促す）。
//   - 空なら Drive を trashFile（ゴミ箱送り）し DB 行を削除。
router.delete('/folders/:id', async (req, res) => {
  try {
    const id = String(req.params.id);
    const { data: folder, error: fErr } = await supabase
      .from('material_square_folders')
      .select('id, drive_folder_id')
      .eq('id', id)
      .maybeSingle();
    if (fErr) throw fErr;
    if (!folder) return res.status(404).json({ error: 'フォルダが見つかりません' });

    // 中身（このフォルダに属する素材）の有無を確認
    const { count, error: cntErr } = await supabase
      .from('video_file_organization_tests')
      .select('id', { count: 'exact', head: true })
      .eq('folder_id', id);
    if (cntErr) throw cntErr;
    if ((count || 0) > 0) {
      return res.status(409).json({
        error: 'フォルダ内に素材があります。先に移動してください',
        count: count || 0,
      });
    }

    // Drive 上をゴミ箱送り（SA は完全削除不可のため trashFile）
    if (folder.drive_folder_id) {
      const trashResult = await driveLib.trashFile(folder.drive_folder_id);
      if (!trashResult.ok) {
        console.warn('[video-org] folder drive trash failed:', folder.drive_folder_id, trashResult);
      }
    }

    const { error: delErr } = await supabase
      .from('material_square_folders')
      .delete()
      .eq('id', id);
    if (delErr) throw delErr;

    logCtx('folder-delete', {
      at: new Date().toISOString(), by: req.user?.email,
      folderId: id, driveFolderId: folder.drive_folder_id,
    });

    res.json({ ok: true });
  } catch (e) {
    console.error('[video-org] folder delete error:', e);
    res.status(500).json({ error: e.message });
  }
});

// ---- フォルダのリネーム ----
// PATCH /folders/:id  body: { name }
//   - DB の name と Drive 上のフォルダ名（drive_folder_id）を両方更新する。
//   - 同一階層（同 project_id / 同 client_id / ルート）に同名の別フォルダがあれば 409。
//   - sanitizeFolderName で禁則文字を _ に変換（作成時と同じルール）。
router.patch('/folders/:id', async (req, res) => {
  try {
    const id = String(req.params.id);
    const rawName = String(req.body?.name || '').trim();
    if (!rawName) return res.status(400).json({ error: 'フォルダ名が必要です' });
    const folderName = sanitizeFolderName(rawName);
    if (!folderName) return res.status(400).json({ error: 'フォルダ名が空です' });

    const { data: folder, error: fErr } = await supabase
      .from('material_square_folders')
      .select('id, name, drive_folder_id, drive_url, client_id, project_id, created_at')
      .eq('id', id)
      .maybeSingle();
    if (fErr) throw fErr;
    if (!folder) return res.status(404).json({ error: 'フォルダが見つかりません' });

    // 変更なしなら Drive を触らず即返す（冪等）
    if (folder.name === folderName) {
      return res.json({ folder: shapeFolderRow(folder, 0) });
    }

    // 同一階層に同名の別フォルダがいないか（重複名を作らない）
    let dupQuery = supabase
      .from('material_square_folders')
      .select('id')
      .eq('name', folderName)
      .neq('id', id);
    if (folder.project_id) {
      dupQuery = dupQuery.eq('project_id', folder.project_id);
    } else {
      dupQuery = dupQuery.is('client_id', null).is('project_id', null);
    }
    const { data: dup, error: dupErr } = await dupQuery.maybeSingle();
    if (dupErr) throw dupErr;
    if (dup) {
      return res.status(409).json({ error: '同じ名前のフォルダが既にあります' });
    }

    // Drive 上のフォルダ名を更新（SA が所有しているので files.update でリネーム可）
    if (folder.drive_folder_id) {
      const saDrive = await driveLib.getDriveService();
      await saDrive.files.update({
        fileId: folder.drive_folder_id,
        requestBody: { name: folderName },
        fields: 'id,name',
        supportsAllDrives: true,
      });
    }

    const { data: updated, error: updErr } = await supabase
      .from('material_square_folders')
      .update({ name: folderName })
      .eq('id', id)
      .select('id, name, drive_folder_id, drive_url, client_id, project_id, created_at')
      .single();
    if (updErr) throw updErr;

    logCtx('folder-rename', {
      at: new Date().toISOString(), by: req.user?.email,
      folderId: id, from: folder.name, to: folderName,
      driveFolderId: folder.drive_folder_id,
    });

    res.json({ folder: shapeFolderRow(updated, 0) });
  } catch (e) {
    console.error('[video-org] folder rename error:', e);
    res.status(500).json({ error: e.message });
  }
});

// ==================== 単一取得 ====================
// 注意: 上の /preview/:fileId / /list / /upload / /register / /analyze / /apply の後に置く
// （ルートマッチング順序事故防止）
router.get('/item/:fileId', async (req, res) => {
  try {
    const fileId = String(req.params.fileId);
    const { data, error } = await supabase
      .from('video_file_organization_tests')
      .select('*').eq('drive_file_id', fileId).maybeSingle();
    if (error) throw error;
    if (!data) return res.status(404).json({ error: '登録されていません' });
    res.json({ item: data });
  } catch (e) {
    console.error('[video-org] get error:', e);
    res.status(500).json({ error: e.message });
  }
});

// ==================== プレビュー バックフィル（新方式） ====================
// 既存行に対してプレビュー版を改めて生成する。動画長で分岐:
//   - 短尺 (< 180s): H.264 faststart
//   - 長尺 (>= 180s): WebP 60フレーム ダイジェスト
router.post('/preview/:fileId', async (req, res) => {
  const fileId = String(req.params.fileId);
  if (!fileId) return res.status(400).json({ error: 'fileId が必要です' });
  try {
    const { data: row, error: fetchError } = await supabase
      .from('video_file_organization_tests')
      .select('id, media_kind, preview_status')
      .eq('drive_file_id', fileId)
      .maybeSingle();
    if (fetchError) throw fetchError;
    if (!row) return res.status(404).json({ error: '対象の素材が見つかりません' });
    if (row.media_kind !== 'video') {
      return res.status(422).json({ error: '動画以外はプレビュー化できません' });
    }
    // 同期的に await（バックフィルは結果を返したい）。タイムアウトはクライアント側で許容する想定。
    const result = await generatePreviewForVideoOrg({ rowId: row.id });
    res.json({ ok: true, result });
  } catch (e) {
    console.error('[video-org] preview backfill error:', e);
    res.status(500).json({ error: e?.message || String(e) });
  }
});

// ==================== faststart バックフィル（旧方式 / 互換）====================
// 既存フロントの ⚡ ボタンが叩いている旧エンドポイント。内部実装を新方式 (preview)
// に切替えて、UI 側を変えなくても同じ操作で WebP/H.264 両対応する。
router.post('/faststart/:fileId', async (req, res) => {
  const fileId = String(req.params.fileId);
  if (!fileId) return res.status(400).json({ error: 'fileId が必要です' });
  try {
    const { data: row, error: fetchError } = await supabase
      .from('video_file_organization_tests')
      .select('id, media_kind, faststart_status')
      .eq('drive_file_id', fileId)
      .maybeSingle();
    if (fetchError) throw fetchError;
    if (!row) return res.status(404).json({ error: '対象の素材が見つかりません' });
    if (row.media_kind !== 'video') {
      return res.status(422).json({ error: '動画以外はプレビュー化できません' });
    }
    // 互換: 新方式 generatePreviewForVideoOrg を呼ぶ（旧 generateFaststartForVideoOrg は
    // 関数自体は残してあるが、ルートは新方式に切替）。
    const result = await generatePreviewForVideoOrg({ rowId: row.id });
    res.json({ ok: true, result });
  } catch (e) {
    console.error('[video-org] faststart backfill error:', e);
    res.status(500).json({ error: e?.message || String(e) });
  }
});

// ==================== 削除 ====================
//
// クエリ ?deleteFromDrive=true|false で Drive 上の実体ファイルを連動削除するか分岐する。
// - true（既定）: drive_file_id / preview_drive_file_id / faststart_drive_file_id を順次 Drive から削除
//   404 等の「既に消えている」系は握りつぶしてログのみ。本当に消せなかった id は
//   レスポンスの drive_deleted を false で返してフロントで通知できるようにする。
// - false: DB レコードのみ削除（旧挙動。Drive にファイルは残る）。
//
// 既定で deleteFromDrive=true にしているのは、片方だけ消えると HARUKA と Drive が
// 乖離して「素材広場で削除してもサーバーに残り続ける」という UX バグになるため。
//
// 【削除パスは user OAuth ファースト】
// 素材広場フォルダは Shared Drive（folder ID `0A...`）であり、SA はメンバーではないため
// SA からは大半のファイルが notFound (404) に見えてしまう。SA を主軸にした旧実装では
// 「いきなり 404 → already_gone（成功扱い）」で early return してしまい、実体が残るのに
// 「既に削除済」と表示する致命的なバグになっていた（PR #698 でも取りこぼし）。
// アップロード主体である user OAuth で消すのが正規ルートなので、これを必須化する。
router.delete('/item/:fileId', async (req, res) => {
  try {
    const fileId = String(req.params.fileId);
    const deleteFromDrive = !['false', '0', 'no', 'off']
      .includes(String(req.query.deleteFromDrive ?? 'true').toLowerCase());

    // 削除対象の drive id 群を先に取得（DB delete 後だと取得できないため）
    const { data: row, error: fetchError } = await supabase
      .from('video_file_organization_tests')
      .select('drive_file_id, preview_drive_file_id, faststart_drive_file_id')
      .eq('drive_file_id', fileId)
      .maybeSingle();
    if (fetchError) throw fetchError;

    // driveDeleted は key ごとに以下のいずれかを格納:
    //   { ok: true, already_gone?: true, via: 'user_oauth' } — 削除成功（user OAuth でも 404 なら本当に既消）
    //   { ok: false, status, reason?, message }              — 失敗
    //   undefined                                            — そもそも対象 id が無かった
    const driveDeleted = {};

    if (deleteFromDrive && row) {
      const targets = [
        ['source', row.drive_file_id],
        ['preview', row.preview_drive_file_id],
        ['faststart', row.faststart_drive_file_id],
      ].filter(([, id]) => !!id);

      // user OAuth クライアントを先に取得。失敗したら 503 で止める（SA フォールバックは行わない）。
      // 理由: Shared Drive 上のファイルを SA から削除しようとすると 404（見えない）になり、
      // それを「既に消えている」と誤判定してしまうため。user OAuth を必須にする。
      if (targets.length > 0) {
        let userDriveClient = null;
        let userOAuthError = null;
        try {
          const token = await googleOAuth.getValidAccessToken({
            userId: req.user.id,
            scopeKey: 'drive.file',
          });
          if (!token) {
            userOAuthError = 'ユーザー Drive 連携なし（/oauth/google/start 未実施 or refresh_token 失効）';
          } else {
            userDriveClient = driveLib.driveClientWithToken(token.accessToken);
          }
        } catch (e) {
          userOAuthError = e?.message || String(e);
        }

        if (!userDriveClient) {
          logCtx('delete-drive-oauth-missing', {
            at: new Date().toISOString(), by: req.user?.email,
            fileId,
            user_oauth_error: userOAuthError,
          });
          return res.status(503).json({
            error: `Drive 連携が必要です: /oauth/google/start を実行してください（詳細: ${userOAuthError || 'unknown'}）`,
            reason: 'user_oauth_required',
          });
        }

        // user OAuth で並列ゴミ箱送りを試行（順序保証は不要）
        // 完全削除(files.delete)ではなくゴミ箱送り(trashed=true)。共有ドライブの SA は
        // canDelete=false / canTrash=true のため、完全削除は権限不足で必ず失敗する。
        const userResults = await Promise.allSettled(
          targets.map(([, id]) => driveLib.trashFile(id, { client: userDriveClient }))
        );

        const userAttempts = {};
        const saFallbackAttempts = {};
        // 第二段: user OAuth で 404 だった対象は、SA で実在確認してから SA で削除を試みる。
        // 理由: プレビュー webp など SA がアップロードしたファイルは、user OAuth (drive.file スコープ)
        //       からは「自分が作っていないファイル」として 404 になる。SA から見える＝ Drive に残っているケース。
        const saDrive = await driveLib.getDriveService();
        for (let idx = 0; idx < targets.length; idx++) {
          const [key, id] = targets[idx];
          const r = userResults[idx];
          const result = r.status === 'fulfilled'
            ? r.value
            : { ok: false, status: null, message: r.reason?.message || String(r.reason), verified: false };
          userAttempts[key] = {
            id,
            ok: result.ok,
            status: result.status,
            reason: result.reason || null,
            verified: result.verified === true,
            message: result.message,
          };

          if (result.ok) {
            driveDeleted[key] = { ok: true, via: 'user_oauth', verified: result.verified === true };
            continue;
          }
          // user OAuth で 404 が返ったときは SA で実在確認 → 存在すれば SA でゴミ箱送り（Hybrid フォールバック）
          if (result.status === 404 || result.reason === 'notFound') {
            const existence = await driveLib.getFile(id, { client: saDrive });
            saFallbackAttempts[key] = {
              id,
              probe: { ok: existence.ok, status: existence.status, reason: existence.reason || null, trashed: existence.trashed === true },
            };
            if (!existence.ok) {
              // SA からも見えない（=本当に Drive に存在しない）
              driveDeleted[key] = { ok: true, already_gone: true, via: 'user_oauth', verified: true };
              continue;
            }
            if (existence.trashed === true) {
              // SA から見えるが既にゴミ箱の中 = 削除のゴール達成済み
              driveDeleted[key] = { ok: true, already_gone: true, via: 'sa_fallback', verified: true };
              continue;
            }
            // SA からは見える = SA 所有のファイル（プレビュー webp 等）。SA でゴミ箱送りを試みる。
            // SA はコンテンツ管理者で canTrash=true のため、ここが本フローの主軸成功パス。
            const saDel = await driveLib.trashFile(id, { client: saDrive });
            saFallbackAttempts[key].trash = {
              ok: saDel.ok,
              status: saDel.status,
              reason: saDel.reason || null,
              verified: saDel.verified === true,
              message: saDel.message,
            };
            if (saDel.ok) {
              driveDeleted[key] = { ok: true, via: 'sa_fallback', verified: saDel.verified === true };
              continue;
            }
            // SA のゴミ箱送りも 404 / notFound = 操作しようとしたら既に存在しない。
            // 削除のゴール（Drive 上から消える）は達成済みなので成功（already_gone）扱いにする。
            if (saDel.status === 404 || saDel.reason === 'notFound') {
              driveDeleted[key] = { ok: true, already_gone: true, via: 'sa_fallback', verified: true };
              continue;
            }
            driveDeleted[key] = {
              ok: false,
              status: saDel.status,
              reason: saDel.reason || 'sa_trash_failed',
              message: saDel.message || 'SA fallback trash failed',
              verified: false,
              via: 'sa_fallback',
            };
            continue;
          }
          // それ以外（403/401/5xx/not_actually_deleted/verify_failed 等）は失敗詳細をそのまま返す
          driveDeleted[key] = {
            ok: false,
            status: result.status,
            reason: result.reason || null,
            message: result.message,
            verified: false,
          };
        }
        // ログ
        logCtx('delete-drive-attempts', {
          at: new Date().toISOString(), by: req.user?.email,
          fileId,
          targets: targets.map(([k, id]) => ({ key: k, id })),
          user_oauth: userAttempts,
          sa_fallback: saFallbackAttempts,
          result: driveDeleted,
        });
      }
    }

    // 孤児化防止: Drive 側のゴミ箱送りに 1 件でも失敗（ok===false）が残っている場合は
    // DB レコードを消さない。DB を消すと「Drive に実体が残っているのに HARUKA からは消えた」
    // 孤児ファイルになり、共有ドライブにゴミが溜まる（今日 11GB 分が孤児化していた問題の原因）。
    // 「本当に存在しない（getで404＝既に手動削除済み等）」は already_gone で ok:true 扱いなので
    // ここでは失敗に数えない。失敗が残る場合は DB を残し、レスポンスで失敗を明示する
    // （フロントは failList で赤トーストを出すため整合する）。
    const driveFailed = Object.values(driveDeleted).some(v => v && v.ok === false);

    if (deleteFromDrive && driveFailed) {
      logCtx('delete-skipped-db-kept', {
        at: new Date().toISOString(), by: req.user?.email,
        fileId, deleteFromDrive, drive_deleted: driveDeleted,
        note: 'Drive 側に失敗が残るため DB レコードは保持（孤児化防止）',
      });
      return res.json({
        ok: false,
        db_deleted: false,
        drive_deleted: driveDeleted,
        delete_from_drive: deleteFromDrive,
      });
    }

    // Drive 側が全成功（または deleteFromDrive=false）なら DB レコードを削除
    const { error } = await supabase
      .from('video_file_organization_tests')
      .delete().eq('drive_file_id', fileId);
    if (error) throw error;

    logCtx('delete', {
      at: new Date().toISOString(), by: req.user?.email,
      fileId, deleteFromDrive, drive_deleted: driveDeleted,
    });

    res.json({ ok: true, db_deleted: true, drive_deleted: driveDeleted, delete_from_drive: deleteFromDrive });
  } catch (e) {
    console.error('[video-org] delete error:', e);
    res.status(500).json({ error: e.message });
  }
});

// ==================== Resumable Upload セッション（閾値以上の大容量向け）====================
//
// フロー:
//   1) POST /upload-session/init
//      → サーバーがサービスアカウントで Drive Resumable Upload セッションを発行
//      → 返ってきた Location（drive_session_url）を DB に保存し、ブラウザに返す
//   2) ブラウザは drive_session_url に対してチャンク PUT（Content-Range 指定）
//      → 最終チャンクのレスポンス JSON から drive_file_id を得る
//   3) POST /upload-session/:sessionId/complete
//      → status=completed に更新し、内部で /register 相当（DB INSERT＋短尺ならプレビュー生成 fire-and-forget）を実行
//   4) （オプション）POST /upload-session/:sessionId/cancel
//      → status=cancelled に更新。Drive セッションをキャンセル（DELETE）
//
// 既存 /upload (multipart, Railway 経由) はそのまま残し、フロント側でファイルサイズに応じて分岐する。

const RESUMABLE_UPLOAD_BASE = 'https://www.googleapis.com/upload/drive/v3/files';

// 共通ガード: 環境フラグ + Resumable セッション発行用トークンの取得
//
// セッション発行はサービスアカウント（GOOGLE_SERVICE_ACCOUNT_KEY）で行う。
// 案件フォルダの作成（resolveProjectFolder）・小容量アップロード・complete 時のメタ取得が
// すべてサービスアカウントなので、発行も同一人格に揃える。
// 以前はユーザーOAuth（drive.file スコープ）でセッションを発行していたが、
// 案件フォルダはサービスアカウント所有のため drive.file からは「存在しない」扱いとなり、
// Drive API が 404 を返して「セッション発行に失敗しました」となっていた（大容量のみ失敗の原因）。
// ブラウザ→セッションURL への直接 PUT は session URL に認可が埋め込まれており、
// 発行をサービスアカウントで行っても直送は成立する（Origin ヘッダ転送で CORS も維持）。
async function ensureResumableContext(req, res) {
  if (!isResumableUploadEnabled()) {
    res.status(503).json({
      error: 'Resumable Upload は無効化されています（ENABLE_RESUMABLE_UPLOAD=true を設定してください）',
      reason: 'feature_disabled',
    });
    return null;
  }
  try {
    const accessToken = await driveLib.getAccessToken();
    return { accessToken };
  } catch (e) {
    console.error('[video-org] service account token failed:', e?.message || e);
    res.status(503).json({
      error: 'Drive 認証に失敗しました（管理者向け: GOOGLE_SERVICE_ACCOUNT_KEY を確認してください）',
      reason: 'service_account_unavailable',
    });
    return null;
  }
}

// ----- 1) セッション発行 -----
// Body: { filename, fileSize, mimeType, parentFolderId? }
router.post('/upload-session/init', async (req, res) => {
  try {
    const token = await ensureResumableContext(req, res);
    if (!token) return; // ensureResumableContext が既にレスポンス送信済み

    const filename = String(req.body?.filename || '').trim();
    const fileSize = Number(req.body?.fileSize);
    const mimeType = String(req.body?.mimeType || 'application/octet-stream');
    const rootFolderId = getUploadFolderId();
    // 案件あり（project_id 指定）ならその案件フォルダを ensure。
    // 後方互換: project_id が無く parentFolderId が直接来たらそれを使う。最後に素材広場ルート。
    let parentFolderId = String(req.body?.parentFolderId || rootFolderId || '').trim();
    const projectId = String(req.body?.project_id || '').trim();
    if (projectId) {
      if (!rootFolderId) {
        return res.status(500).json({ error: 'VIDEO_ORG_UPLOAD_FOLDER_ID / GOOGLE_DRIVE_ROOT_FOLDER_ID が未設定です' });
      }
      try {
        ({ folderId: parentFolderId } = await resolveProjectFolder(projectId, rootFolderId));
      } catch (e) {
        return res.status(400).json({ error: e.message || '案件フォルダの解決に失敗しました' });
      }
    }

    // 権限確認（2026-11-24）: アップロード先フォルダを直接指定（後方互換の parentFolderId）できるのは管理者だけ。
    // 画面からは使っていない。誰でも任意のフォルダを指定できると、そのフォルダに入った別人のファイルを
    // complete で登録 → /download で読めてしまう（complete はセッションのフォルダを正として確かめるため）。
    if (!projectId && parentFolderId && parentFolderId !== rootFolderId) {
      const codes = await getEffectiveRoleCodes(req);
      if (!rolesUtil.roleCodesMatchAny(codes, ['admin'])) {
        return res.status(403).json({ error: 'アップロード先フォルダの指定は管理者だけができます' });
      }
    }

    if (!filename) return res.status(400).json({ error: 'filename が必要です' });
    if (!Number.isFinite(fileSize) || fileSize <= 0) {
      return res.status(400).json({ error: 'fileSize が不正です' });
    }
    if (!parentFolderId) {
      return res.status(400).json({
        error: 'parentFolderId が指定されておらず、VIDEO_ORG_UPLOAD_FOLDER_ID / GOOGLE_DRIVE_ROOT_FOLDER_ID も未設定です',
      });
    }
    // mime からアップロード対象種別を判定（未対応なら拒否）
    const kind = mimeToKind(mimeType, filename);
    if (!kind) {
      return res.status(422).json({ error: `未対応の MIME: ${mimeType}` });
    }

    // Drive Resumable Upload セッションを発行
    // ref: https://developers.google.com/drive/api/guides/manage-uploads#resumable
    const metadata = {
      name: filename,
      parents: [parentFolderId],
      mimeType,
    };
    // Drive Resumable Upload は「セッション発行時の Origin ヘッダ」を記録し、
    // 後続のブラウザ→セッションURL の PUT で同じ Origin から来ているか CORS 検証する。
    // Node からの fetch では Origin が自動付与されないため、ブラウザの Origin を明示転送する。
    // これを忘れると ブラウザの PUT が "No 'Access-Control-Allow-Origin'" で全部弾かれる。
    const browserOrigin = req.headers.origin
      || (req.headers.referer ? new URL(req.headers.referer).origin : null)
      || `${req.protocol}://${req.get('host')}`;

    const initResp = await fetch(
      `${RESUMABLE_UPLOAD_BASE}?uploadType=resumable&supportsAllDrives=true`,
      {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token.accessToken}`,
          'Content-Type': 'application/json; charset=UTF-8',
          'X-Upload-Content-Type': mimeType,
          'X-Upload-Content-Length': String(fileSize),
          'Origin': browserOrigin,
        },
        body: JSON.stringify(metadata),
      }
    );
    if (!initResp.ok) {
      const text = await initResp.text().catch(() => '');
      console.error('[video-org] resumable init failed:', initResp.status, text);
      return res.status(502).json({
        error: 'Drive Resumable Upload セッション発行に失敗しました',
        upstream_status: initResp.status,
        upstream_body: text.slice(0, 500),
      });
    }
    const driveSessionUrl = initResp.headers.get('location');
    if (!driveSessionUrl) {
      return res.status(502).json({
        error: 'Drive から セッションURL（Location ヘッダ）が返りませんでした',
      });
    }

    const { data: inserted, error: insertError } = await supabase
      .from('video_org_upload_sessions')
      .insert({
        user_id: req.user.id,
        filename,
        file_size: fileSize,
        mime_type: mimeType,
        parent_folder_id: parentFolderId,
        drive_session_url: driveSessionUrl,
        status: 'pending',
        // 案件指定があれば保持。complete 時に test 行へ引き継ぐ。
        project_id: projectId || null,
      })
      .select()
      .single();
    if (insertError) throw insertError;

    logCtx('upload-session-init', {
      at: new Date().toISOString(),
      by: req.user?.email,
      sessionId: inserted.id,
      filename,
      fileSize,
      mimeType,
      parentFolderId,
    });

    res.json({
      sessionId: inserted.id,
      driveSessionUrl,
      parentFolderId,
      // ブラウザ側のチャンク分割推奨サイズ（Drive の要件は「256KB の倍数」）。
      // 旧 256MB → 32MB: XHR のチャンク内進捗を滑らかにし、失敗時のリトライ粒度も小さくする。
      recommended_chunk_size_bytes: 32 * 1024 * 1024,
      session_expires_at: inserted.session_expires_at,
    });
  } catch (e) {
    console.error('[video-org] upload-session/init error:', e);
    res.status(500).json({ error: e?.message || String(e) });
  }
});

// ----- セッション取得（進捗確認・再開）-----
router.get('/upload-session/:sessionId', async (req, res) => {
  try {
    const sessionId = String(req.params.sessionId);
    const { data, error } = await supabase
      .from('video_org_upload_sessions')
      .select('*')
      .eq('id', sessionId)
      .maybeSingle();
    if (error) throw error;
    if (!data) return res.status(404).json({ error: 'セッションが見つかりません' });
    // 別ユーザーのセッションを覗かれないようガード（admin 同士でも他人のは見せない）
    if (data.user_id !== req.user.id) {
      return res.status(403).json({ error: '他ユーザーのセッションは参照できません' });
    }
    res.json({ session: data });
  } catch (e) {
    console.error('[video-org] upload-session/get error:', e);
    res.status(500).json({ error: e?.message || String(e) });
  }
});

// ----- 進捗（uploaded_bytes 更新）-----
// ブラウザがチャンク単位で叩いて DB に進捗を保存する任意エンドポイント。
// （無くても動くが、再開やダッシュボード表示の精度が上がる）
router.post('/upload-session/:sessionId/progress', async (req, res) => {
  try {
    const sessionId = String(req.params.sessionId);
    const uploadedBytes = Number(req.body?.uploadedBytes);
    if (!Number.isFinite(uploadedBytes) || uploadedBytes < 0) {
      return res.status(400).json({ error: 'uploadedBytes が不正です' });
    }
    const { data: existing } = await supabase
      .from('video_org_upload_sessions')
      .select('id, user_id, file_size, status')
      .eq('id', sessionId)
      .maybeSingle();
    if (!existing) return res.status(404).json({ error: 'セッションが見つかりません' });
    if (existing.user_id !== req.user.id) {
      return res.status(403).json({ error: '他ユーザーのセッションは更新できません' });
    }
    if (['completed', 'cancelled', 'failed', 'expired'].includes(existing.status)) {
      return res.status(409).json({ error: `status=${existing.status} の進捗は更新できません` });
    }
    await supabase
      .from('video_org_upload_sessions')
      .update({
        status: 'uploading',
        uploaded_bytes: Math.min(uploadedBytes, existing.file_size),
      })
      .eq('id', sessionId);
    res.json({ ok: true });
  } catch (e) {
    console.error('[video-org] upload-session/progress error:', e);
    res.status(500).json({ error: e?.message || String(e) });
  }
});

// ----- 3) 完了 → DB登録 -----
// Body: { driveFileId }
// 既存 /register と同じく video_file_organization_tests に INSERT し、短尺なら preview を fire-and-forget で開始。
router.post('/upload-session/:sessionId/complete', async (req, res) => {
  try {
    const sessionId = String(req.params.sessionId);
    const driveFileId = String(req.body?.driveFileId || '').trim();
    if (!driveFileId) return res.status(400).json({ error: 'driveFileId が必要です' });

    const { data: sess, error: sessError } = await supabase
      .from('video_org_upload_sessions')
      .select('*')
      .eq('id', sessionId)
      .maybeSingle();
    if (sessError) throw sessError;
    if (!sess) return res.status(404).json({ error: 'セッションが見つかりません' });
    if (sess.user_id !== req.user.id) {
      return res.status(403).json({ error: '他ユーザーのセッションは完了できません' });
    }
    if (sess.status === 'completed' && sess.drive_file_id) {
      // 冪等: 既に完了している場合は現在の row をそのまま返す
      const { data: existing } = await supabase
        .from('video_file_organization_tests')
        .select('*')
        .eq('drive_file_id', sess.drive_file_id)
        .maybeSingle();
      if (existing) return res.json({ item: existing, idempotent: true });
    }

    // 既に同 drive_file_id が登録されていないか
    const { data: existed } = await supabase
      .from('video_file_organization_tests')
      .select('id, status')
      .eq('drive_file_id', driveFileId)
      .maybeSingle();
    if (existed) {
      // セッション側だけ completed に更新して、既存行を返す
      await supabase
        .from('video_org_upload_sessions')
        .update({
          status: 'completed',
          drive_file_id: driveFileId,
          uploaded_bytes: sess.file_size,
          completed_at: new Date().toISOString(),
        })
        .eq('id', sessionId);
      const { data: existingFull } = await supabase
        .from('video_file_organization_tests')
        .select('*')
        .eq('drive_file_id', driveFileId)
        .maybeSingle();
      return res.json({ item: existingFull, already_registered: true });
    }

    // Drive メタを取得（SA で）
    let meta;
    try {
      meta = await driveLib.getVideoFileMeta(driveFileId);
    } catch (e) {
      console.error('[video-org] upload-session/complete getVideoFileMeta failed:', e);
      return res.status(502).json({
        error: 'Drive 上のメタ取得に失敗しました。ユーザーOAuthでアップロードされたファイルにサービスアカウントが drive.file スコープでアクセスできるか確認してください',
        upstream: e?.message,
      });
    }
    if (!meta || !meta.fileId) {
      return res.status(404).json({ error: 'Drive 上に該当ファイルが見つかりません' });
    }
    const kind = mimeToKind(meta.mimeType, meta.fileName);
    if (!kind) return res.status(422).json({ error: `対象外の MIME: ${meta.mimeType}` });

    // 権限確認（2026-11-24）: このセッションで直送したファイルだけを登録する。
    // 任意の Drive ファイル ID を渡して登録 → /download で読む、という抜け道を塞ぐため、
    // 「セッションのアップロード先フォルダに入っている」かつ「セッション開始より後に作られた」ことを確かめる。
    if (!isFileFromUploadSession(meta, sess)) {
      console.warn('[video-org] upload-session/complete: セッションで直送したファイルではないため拒否', { sessionId, driveFileId });
      return res.status(403).json({ error: 'このファイルは登録できません' });
    }

    const parentId = (meta.parents && meta.parents[0]) || sess.parent_folder_id || null;
    const parentName = await driveLib.getParentFolderName(parentId);
    const thumb = await driveLib.getThumbnailLink(driveFileId);

    const row = {
      drive_file_id: driveFileId,
      original_filename: meta.fileName,
      current_filename: meta.fileName,
      mime_type: meta.mimeType,
      file_size: meta.size,
      drive_url: meta.webViewLink,
      current_parent_folder_id: parentId,
      current_parent_folder_name: parentName,
      video_duration_seconds: meta.durationSeconds,
      media_kind: kind,
      thumbnail_url: thumb,
      status: 'waiting_approval',
      dry_run: guards.isDryRun(),
      created_by: req.user?.id || null,
      // init 時に保持した案件をそのまま引き継ぐ。解析適用で案件フォルダ直下へ配置する。
      project_id: sess.project_id || null,
    };
    const { data: inserted, error: insertError } = await supabase
      .from('video_file_organization_tests')
      .insert(row)
      .select()
      .single();
    if (insertError) throw insertError;

    // セッションを completed に更新
    await supabase
      .from('video_org_upload_sessions')
      .update({
        status: 'completed',
        drive_file_id: driveFileId,
        uploaded_bytes: sess.file_size,
        completed_at: new Date().toISOString(),
      })
      .eq('id', sessionId);

    logCtx('upload-session-complete', {
      at: new Date().toISOString(),
      by: req.user?.email,
      sessionId,
      driveFileId,
      size: meta.size,
      kind,
    });

    // プレビュー自動生成: 動画なら無条件で fire-and-forget で起動。
    // 既存 /upload, /register と同じ挙動を Resumable Upload 経路でも揃える。
    // 短尺=H.264 / 長尺=WebP は generatePreviewForVideoOrg() 内部で動画長から自動分岐。
    // Phase 1 (ENABLE_AUTO_ANALYZE=true): プレビュー完了後に AI 解析を fire-and-forget で連鎖キック。
    try {
      if (kind === 'video') {
        generatePreviewForVideoOrg({ rowId: inserted.id })
          .then(() => triggerAutoAnalyzeIfEligible({ rowId: inserted.id }))
          .catch(err => console.error('[video-org] preview/auto-analyze chain (resumable) failed:', err?.message || err));
      } else if (kind === 'image') {
        triggerAutoAnalyzeIfEligible({ rowId: inserted.id })
          .catch(err => console.error('[video-org] auto-analyze (image, resumable) failed:', err?.message || err));
      }
    } catch (e) {
      console.warn('[video-org] preview/auto-analyze (resumable) kick failed:', e.message);
    }

    res.json({ item: inserted });
  } catch (e) {
    console.error('[video-org] upload-session/complete error:', e);
    res.status(500).json({ error: e?.message || String(e) });
  }
});

// ----- 4) キャンセル -----
router.post('/upload-session/:sessionId/cancel', async (req, res) => {
  try {
    const sessionId = String(req.params.sessionId);
    const { data: sess } = await supabase
      .from('video_org_upload_sessions')
      .select('*')
      .eq('id', sessionId)
      .maybeSingle();
    if (!sess) return res.status(404).json({ error: 'セッションが見つかりません' });
    if (sess.user_id !== req.user.id) {
      return res.status(403).json({ error: '他ユーザーのセッションはキャンセルできません' });
    }
    if (['completed', 'cancelled', 'failed', 'expired'].includes(sess.status)) {
      // 冪等
      return res.json({ ok: true, status: sess.status });
    }

    // Drive 側のセッションを DELETE（ベストエフォート）
    try {
      await fetch(sess.drive_session_url, { method: 'DELETE' });
    } catch (e) {
      console.warn('[video-org] upload-session DELETE failed:', e?.message);
    }

    await supabase
      .from('video_org_upload_sessions')
      .update({ status: 'cancelled' })
      .eq('id', sessionId);

    logCtx('upload-session-cancel', {
      at: new Date().toISOString(),
      by: req.user?.email,
      sessionId,
    });

    res.json({ ok: true });
  } catch (e) {
    console.error('[video-org] upload-session/cancel error:', e);
    res.status(500).json({ error: e?.message || String(e) });
  }
});

module.exports = router;
module.exports._runBatchInBackground = runBatchInBackground;
