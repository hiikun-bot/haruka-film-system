// routes/memories.js
// =============================================================
// 🎞 思い出アルバム API（ADR 052）
//
// mount: server.js で app.use('/api/haruka/memories', require('./routes/memories'))
//        を app.use('/api/haruka', harukaRouter) より前に置く。
//
// 保存先は Google Drive（共有ドライブ）。DB テーブルは持たない。
//   <Drive ルート>/🎞 思い出アルバム/<アルバム名>/<投稿者名>/<元のファイル名>
//   - アルバム   = 「🎞 思い出アルバム」直下のフォルダ（appProperties.hfs_kind='memories_album'）
//   - 投稿者     = アルバム直下のフォルダ（appProperties.hfs_uploader_id=users.id）。名前が同じ人がいても ID で区別
//   - ファイル名 = 元の名前のまま（appProperties.hfs_uploader_id / hfs_taken_at を付ける）
//
// アップロードはクリエイティブと同じく「ブラウザ → Drive へ Resumable 直送」。
// バイトは Railway を通さない（約5分のエッジ timeout で 502 になるため）。
//   1) POST /albums/:albumId/upload-session  … セッションURL発行
//   2) ブラウザがセッションURLへチャンク PUT（haruka.html の driveUploadToSession）
//   3) POST /albums/:albumId/upload-complete … 公開リンク権限を付けて一覧キャッシュを捨てる
//
// 🎬 まとめ動画（ADR 052 追補 2026-12-08）: アルバムごとに YouTube の動画を 1 本、一番上に置ける。
//   アルバムのフォルダの appProperties（hfs_movie_yt / hfs_movie_title / hfs_movie_by）に持つ。DB は足さない。
//   PUT / DELETE /albums/:albumId/movie（admin）・GET /movie-credit-candidates（admin・「作った人」の候補）
//
// 権限: 閲覧・アップロードはログイン中の全員。アルバム作成・まとめ動画の設定は admin（実効ロール）。
//       ゴミ箱送りは投稿した本人（req.user.id・VIEW AS の影響なし）か admin（実効ロール）。
// =============================================================

const express = require('express');
const { google } = require('googleapis');

const supabase = require('../supabase');
const { requireAuth, requireRole, getEffectiveRoleCodes } = require('../auth');
const { roleCodesMatchAny } = require('../utils/roles');
const M = require('../utils/memories');
const { extractYouTubeIdFromUrl } = require('../utils/portfolio-external');
const SAFE_IMAGE = require('../utils/safe-image');
const { createImageDiskCache, etagOf, etagMatches } = require('../utils/image-disk-cache');

const router = express.Router();
router.use(requireAuth);

const MEMORIES_ROOT_NAME = '🎞 思い出アルバム';
const DEFAULT_ALBUM_NAME = '淡路島合宿 2026';
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const RESUMABLE_UPLOAD_BASE = 'https://www.googleapis.com/upload/drive/v3/files';
const ITEMS_CACHE_MS = 30 * 1000;
const THUMB_LINK_CACHE_MS = 30 * 60 * 1000;

// ----- Drive 接続 -----
function getCredentials() {
  const keyJson = process.env.GOOGLE_SERVICE_ACCOUNT_KEY;
  if (!keyJson) return null;
  return JSON.parse(keyJson);
}
let _auth = null;
function getAuth() {
  if (_auth) return _auth;
  const credentials = getCredentials();
  if (!credentials) throw Object.assign(new Error('Google Drive 連携が設定されていません'), { status: 503 });
  _auth = new google.auth.GoogleAuth({ credentials, scopes: ['https://www.googleapis.com/auth/drive'] });
  return _auth;
}
function getDrive() {
  return google.drive({ version: 'v3', auth: getAuth() });
}
async function getAccessToken() {
  const client = await getAuth().getClient();
  const { token } = await client.getAccessToken();
  if (!token) throw new Error('サービスアカウントのアクセストークン取得に失敗しました');
  return token;
}
async function getDriveRootFolderId() {
  const { data } = await supabase.from('system_settings').select('value').eq('key', 'drive_root_folder_id').maybeSingle();
  return data?.value || process.env.DRIVE_ROOT_FOLDER_ID || null;
}

const DRIVE_LIST_OPTS = { supportsAllDrives: true, includeItemsFromAllDrives: true };
const qEsc = (s) => String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'");

// リンクを知っている人は閲覧可（クリエイティブ・素材広場と同じ運用）。失敗しても本処理は止めない
async function grantAnyoneReader(drive, fileId) {
  try {
    await drive.permissions.create({ fileId, supportsAllDrives: true, requestBody: { role: 'reader', type: 'anyone' } });
  } catch (e) {
    console.warn('[memories] 公開リンク権限の付与に失敗（閲覧に影響する可能性あり）:', e.message);
  }
}

// 同じフォルダを同時に2つ作らないよう、作成処理はキーごとに直列化する（同時アップロード対策）
const _folderLocks = new Map();
function withFolderLock(key, fn) {
  const prev = _folderLocks.get(key) || Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  _folderLocks.set(key, next);
  next.finally(() => { if (_folderLocks.get(key) === next) _folderLocks.delete(key); }).catch(() => {});
  return next;
}

// ----- 「🎞 思い出アルバム」ルートフォルダ -----
let _memoriesRootId = null;
async function getMemoriesRootId(drive) {
  if (_memoriesRootId) return _memoriesRootId;
  return withFolderLock('memories-root', async () => {
    if (_memoriesRootId) return _memoriesRootId;
    const rootId = await getDriveRootFolderId();
    if (!rootId) throw Object.assign(new Error('Drive のルートフォルダが設定されていません'), { status: 503 });
    const found = await drive.files.list({
      q: `'${rootId}' in parents and name='${qEsc(MEMORIES_ROOT_NAME)}' and mimeType='${FOLDER_MIME}' and trashed=false`,
      fields: 'files(id)',
      ...DRIVE_LIST_OPTS,
    });
    if (found.data.files?.length) {
      _memoriesRootId = found.data.files[0].id;
    } else {
      const created = await drive.files.create({
        requestBody: { name: MEMORIES_ROOT_NAME, mimeType: FOLDER_MIME, parents: [rootId], appProperties: { hfs_kind: 'memories_root' } },
        fields: 'id',
        supportsAllDrives: true,
      });
      _memoriesRootId = created.data.id;
    }
    return _memoriesRootId;
  });
}

// ----- アルバム -----
async function createAlbumFolder(drive, rootId, name) {
  const created = await drive.files.create({
    requestBody: { name, mimeType: FOLDER_MIME, parents: [rootId], appProperties: { hfs_kind: 'memories_album' } },
    fields: 'id, name, createdTime',
    supportsAllDrives: true,
  });
  // フォルダごと Drive で開いて一括ダウンロードできるように
  await grantAnyoneReader(drive, created.data.id);
  return created.data;
}

async function listAlbums(drive) {
  const rootId = await getMemoriesRootId(drive);
  const res = await drive.files.list({
    q: `'${rootId}' in parents and mimeType='${FOLDER_MIME}' and trashed=false`,
    fields: 'files(id, name, createdTime, appProperties)',
    orderBy: 'createdTime desc',
    pageSize: 100,
    ...DRIVE_LIST_OPTS,
  });
  let albums = res.data.files || [];
  // 初回は合宿用のアルバムを1つ用意しておく（みんながすぐ入れられるように）
  if (!albums.length) {
    albums = await withFolderLock('memories-default-album', async () => {
      const again = await drive.files.list({
        q: `'${rootId}' in parents and mimeType='${FOLDER_MIME}' and trashed=false`,
        fields: 'files(id, name, createdTime, appProperties)',
        ...DRIVE_LIST_OPTS,
      });
      if (again.data.files?.length) return again.data.files;
      return [await createAlbumFolder(drive, rootId, DEFAULT_ALBUM_NAME)];
    });
  }
  return albums;
}

// albumId が本当に「🎞 思い出アルバム」直下のフォルダかを確かめる（任意フォルダへの書き込み防止）
const _albumCheckCache = new Map(); // albumId -> { name, at }
async function assertAlbum(drive, albumId) {
  const hit = _albumCheckCache.get(albumId);
  if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit;
  const rootId = await getMemoriesRootId(drive);
  let meta;
  try {
    meta = (await drive.files.get({ fileId: albumId, fields: 'id, name, parents, mimeType, trashed', supportsAllDrives: true })).data;
  } catch (_) {
    throw Object.assign(new Error('アルバムが見つかりません'), { status: 404 });
  }
  if (meta.mimeType !== FOLDER_MIME || meta.trashed || !(meta.parents || []).includes(rootId)) {
    throw Object.assign(new Error('アルバムが見つかりません'), { status: 404 });
  }
  const info = { name: meta.name, at: Date.now() };
  _albumCheckCache.set(albumId, info);
  return info;
}

// ----- 🎬 まとめ動画 -----
// 「作った人」の表示名をまとめて引く（アルバムの数だけ問い合わせない）
async function loadPeople(userIds) {
  const ids = [...new Set((userIds || []).filter(Boolean))];
  const map = new Map();
  if (!ids.length) return map;
  const { data } = await supabase.from('users').select('id, nickname, full_name').in('id', ids);
  for (const u of data || []) map.set(String(u.id), u);
  return map;
}
function moviePayload(movie, people) {
  if (!movie) return null;
  const by = movie.by_user_id ? people.get(String(movie.by_user_id)) : null;
  return {
    youtube_id: movie.youtube_id,
    title: movie.title,
    by: by ? { id: by.id, nickname: by.nickname || null, full_name: by.full_name || null } : null,
  };
}
// 題名が空のときは YouTube の題名を使う。行き先は YouTube 固定・ID は検証済み。取れなくても止めない
async function fetchYouTubeTitle(youtubeId) {
  try {
    const watch = `https://www.youtube.com/watch?v=${youtubeId}`;
    const res = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(watch)}`, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) return null;
    const json = await res.json();
    return typeof json?.title === 'string' ? json.title : null;
  } catch (_) {
    return null;
  }
}

// ----- 投稿者フォルダ -----
async function loadUploaderFolders(drive, albumId) {
  const map = new Map();
  let pageToken;
  do {
    const res = await drive.files.list({
      q: `'${albumId}' in parents and mimeType='${FOLDER_MIME}' and trashed=false`,
      fields: 'nextPageToken, files(id, name, appProperties)',
      pageSize: 200,
      pageToken,
      ...DRIVE_LIST_OPTS,
    });
    for (const f of res.data.files || []) {
      map.set(f.id, { uploader_id: f.appProperties?.hfs_uploader_id || null, uploader_name: f.name });
    }
    pageToken = res.data.nextPageToken;
  } while (pageToken);
  return map;
}

async function displayNameOf(userId) {
  const { data } = await supabase.from('users').select('nickname, full_name').eq('id', userId).maybeSingle();
  const name = (data?.nickname || data?.full_name || '').trim();
  return M.sanitizeMemoryFileName(name || 'メンバー');
}

const _uploaderFolderCache = new Map(); // `${albumId}|${userId}` -> folderId
async function ensureUploaderFolder(drive, albumId, userId) {
  const key = `${albumId}|${userId}`;
  if (_uploaderFolderCache.has(key)) return _uploaderFolderCache.get(key);
  return withFolderLock(key, async () => {
    if (_uploaderFolderCache.has(key)) return _uploaderFolderCache.get(key);
    const found = await drive.files.list({
      q: `'${albumId}' in parents and mimeType='${FOLDER_MIME}' and trashed=false and appProperties has { key='hfs_uploader_id' and value='${qEsc(userId)}' }`,
      fields: 'files(id)',
      ...DRIVE_LIST_OPTS,
    });
    let folderId = found.data.files?.[0]?.id;
    if (!folderId) {
      const created = await drive.files.create({
        requestBody: { name: await displayNameOf(userId), mimeType: FOLDER_MIME, parents: [albumId], appProperties: { hfs_uploader_id: String(userId) } },
        fields: 'id',
        supportsAllDrives: true,
      });
      folderId = created.data.id;
    }
    _uploaderFolderCache.set(key, folderId);
    return folderId;
  });
}

// ----- 一覧（30秒キャッシュ。アップロード・削除で破棄） -----
const _itemsCache = new Map(); // albumId -> { at, payload, fileFolder: Map<fileId, folderId>, thumbs: Map<fileId, link> }
// アルバムごとの通し番号。invalidateAlbum（アップロード・削除）のたびに進める。
// Drive から一覧を読んでいる間に進んでいたら、その一覧はもう古いので覚えない
// （消したファイルが、並んで走っていた読み込みの結果で一覧やサムネの記憶に戻るのを防ぐ）
const _albumGen = new Map(); // albumId -> number
const ITEM_FIELDS = 'nextPageToken, files(id, name, mimeType, size, createdTime, parents, thumbnailLink, appProperties, imageMediaMetadata(time), videoMediaMetadata(durationMillis))';

async function loadAlbumItems(drive, albumId) {
  const hit = _itemsCache.get(albumId);
  if (hit && Date.now() - hit.at < ITEMS_CACHE_MS) return hit;
  const gen = _albumGen.get(albumId) || 0;
  const folders = await loadUploaderFolders(drive, albumId);
  const parentIds = [albumId, ...folders.keys()];
  const raw = [];
  // OR 条件が長くなりすぎないよう 20 フォルダずつ
  for (let i = 0; i < parentIds.length; i += 20) {
    const chunk = parentIds.slice(i, i + 20);
    const parentsQ = chunk.map((id) => `'${id}' in parents`).join(' or ');
    let pageToken;
    do {
      const res = await drive.files.list({
        q: `(${parentsQ}) and mimeType!='${FOLDER_MIME}' and trashed=false`,
        fields: ITEM_FIELDS,
        pageSize: 1000,
        pageToken,
        ...DRIVE_LIST_OPTS,
      });
      raw.push(...(res.data.files || []));
      pageToken = res.data.nextPageToken;
    } while (pageToken);
  }
  const items = M.sortMemoryItems(raw.map((f) => M.toMemoryItem(f, folders)).filter(Boolean));
  const thumbs = new Map();
  for (const f of raw) if (f.thumbnailLink) thumbs.set(f.id, f.thumbnailLink);
  const entry = {
    at: Date.now(),
    items,
    uploaders: M.summarizeUploaders(items),
    fileIds: new Set(items.map((it) => it.id)),
    thumbs,
  };
  // 読んでいる間にアップロード・削除があった一覧は、この要求に返すだけにして覚えない
  if ((_albumGen.get(albumId) || 0) === gen) _itemsCache.set(albumId, entry);
  return entry;
}
function invalidateAlbum(albumId) {
  _albumGen.set(albumId, (_albumGen.get(albumId) || 0) + 1);
  _itemsCache.delete(albumId);
}

// どのアルバムのファイルかを引く（サムネ・削除で「思い出アルバムの中のファイルか」を確かめる）
// fresh: true は一覧キャッシュを使わず Drive の今の親を辿る（削除用。Drive 側でアルバム外へ移されたファイルを消させない）
async function findAlbumOfFile(drive, fileId, { fresh = false } = {}) {
  if (!fresh) {
    for (const [albumId, entry] of _itemsCache) {
      if (Date.now() - entry.at < ITEMS_CACHE_MS && entry.fileIds.has(fileId)) return albumId;
    }
  }
  const rootId = await getMemoriesRootId(drive);
  // 引けない（権限外・共有ドライブの最上位など）ものは「アルバムの外」とみなす
  const parentsOf = async (id) => {
    try {
      return (await drive.files.get({ fileId: id, fields: 'id, parents', supportsAllDrives: true })).data.parents || [];
    } catch (_) {
      return null;
    }
  };
  const fileParents = await parentsOf(fileId);
  for (const parentId of fileParents || []) {
    const pp = await parentsOf(parentId);
    if (!pp) continue;
    if (pp.includes(rootId)) return parentId;                               // アルバム直下
    for (const gp of pp) {                                                  // 投稿者フォルダの中
      const gpp = await parentsOf(gp);
      if (gpp && gpp.includes(rootId)) return gp;
    }
  }
  return null;
}

async function isAdmin(req) {
  try {
    const codes = await getEffectiveRoleCodes(req);
    return roleCodesMatchAny(codes, ['admin']);
  } catch (_) {
    return false;
  }
}

function sendError(res, e, where) {
  const status = e.status || 500;
  if (status >= 500) console.error(`[memories][${where}]`, e.message);
  res.status(status).json({ error: e.message || 'エラーが発生しました' });
}

// =============================================================
// GET /albums — アルバム一覧（初回は既定アルバムを作る）
// =============================================================
router.get('/albums', async (req, res) => {
  try {
    const drive = getDrive();
    const albums = await listAlbums(drive);
    const movies = new Map(albums.map((a) => [a.id, M.albumMovieOf(a.appProperties)]));
    const people = await loadPeople([...movies.values()].map((m) => m && m.by_user_id));
    res.json({
      albums: albums.map((a) => ({
        id: a.id,
        name: a.name,
        created_at: a.createdTime,
        folder_url: `https://drive.google.com/drive/folders/${a.id}`,
        movie: moviePayload(movies.get(a.id), people),
      })),
      can_create: await isAdmin(req),
      max_file_bytes: M.MEMORIES_MAX_FILE_BYTES,
    });
  } catch (e) { sendError(res, e, 'GET albums'); }
});

// POST /albums { name } — アルバムを作る（admin）
router.post('/albums', requireRole('admin'), async (req, res) => {
  try {
    const name = M.normalizeAlbumName(req.body?.name);
    if (!name) return res.status(400).json({ error: 'アルバム名を入力してください' });
    const drive = getDrive();
    const rootId = await getMemoriesRootId(drive);
    const album = await createAlbumFolder(drive, rootId, name);
    res.json({ album: { id: album.id, name: album.name, created_at: album.createdTime, folder_url: `https://drive.google.com/drive/folders/${album.id}` } });
  } catch (e) { sendError(res, e, 'POST albums'); }
});

// PUT /albums/:albumId/movie { url, title, by_user_id } — 🎬 まとめ動画を置く・差し替える（admin）
router.put('/albums/:albumId/movie', requireRole('admin'), async (req, res) => {
  try {
    const youtubeId = extractYouTubeIdFromUrl(req.body?.url);
    if (!youtubeId) return res.status(400).json({ error: 'YouTube の動画の URL を入れてください' });
    const drive = getDrive();
    await assertAlbum(drive, req.params.albumId);
    const byUserId = String(req.body?.by_user_id || '').trim() || null;
    const people = await loadPeople([byUserId]);
    if (byUserId && !people.has(byUserId)) return res.status(400).json({ error: '作った人が見つかりません' });
    const title = M.normalizeMovieTitle(req.body?.title)
      || M.normalizeMovieTitle(await fetchYouTubeTitle(youtubeId))
      || M.MOVIE_DEFAULT_TITLE;
    const appProperties = M.movieAppProperties({ youtube_id: youtubeId, title, by_user_id: byUserId });
    await drive.files.update({ fileId: req.params.albumId, supportsAllDrives: true, requestBody: { appProperties } });
    res.json({ movie: moviePayload(M.albumMovieOf(appProperties), people) });
  } catch (e) { sendError(res, e, 'PUT movie'); }
});

// DELETE /albums/:albumId/movie — 🎬 まとめ動画を外す（admin。YouTube 側の動画は消えない）
router.delete('/albums/:albumId/movie', requireRole('admin'), async (req, res) => {
  try {
    const drive = getDrive();
    await assertAlbum(drive, req.params.albumId);
    await drive.files.update({ fileId: req.params.albumId, supportsAllDrives: true, requestBody: { appProperties: M.movieAppProperties(null) } });
    res.json({ ok: true });
  } catch (e) { sendError(res, e, 'DELETE movie'); }
});

// GET /movie-credit-candidates — まとめ動画の「作った人」の候補（admin。在籍中のメンバー）
router.get('/movie-credit-candidates', requireRole('admin'), async (req, res) => {
  try {
    const { data, error } = await supabase.from('users').select('id, nickname, full_name').eq('is_active', true).order('full_name');
    if (error) throw new Error(error.message);
    res.json({ members: (data || []).map((u) => ({ id: u.id, nickname: u.nickname || null, full_name: u.full_name || null })) });
  } catch (e) { sendError(res, e, 'GET movie-credit-candidates'); }
});

// GET /albums/:albumId/items — 写真・動画の一覧（撮影日時の新しい順）
router.get('/albums/:albumId/items', async (req, res) => {
  try {
    const drive = getDrive();
    const album = await assertAlbum(drive, req.params.albumId);
    if (req.query.fresh === '1') invalidateAlbum(req.params.albumId);
    const entry = await loadAlbumItems(drive, req.params.albumId);
    res.json({
      album: { id: req.params.albumId, name: album.name, folder_url: `https://drive.google.com/drive/folders/${req.params.albumId}` },
      items: entry.items,
      uploaders: entry.uploaders,
      me: req.user.id,
      can_delete_any: await isAdmin(req),
    });
  } catch (e) { sendError(res, e, 'GET items'); }
});

// POST /albums/:albumId/upload-session { filename, fileSize, mimeType, lastModified }
router.post('/albums/:albumId/upload-session', async (req, res) => {
  try {
    const filename = M.sanitizeMemoryFileName(req.body?.filename);
    const fileSize = Number(req.body?.fileSize);
    let mimeType = String(req.body?.mimeType || '').trim();
    const kind = M.classifyMemoryFile(filename, mimeType);
    if (!kind) return res.status(400).json({ error: '写真か動画のファイルを選んでください' });
    if (!Number.isFinite(fileSize) || fileSize <= 0) return res.status(400).json({ error: 'ファイルサイズが不正です' });
    if (fileSize > M.MEMORIES_MAX_FILE_BYTES) return res.status(400).json({ error: '1ファイル 10GB までです' });
    if (!mimeType) mimeType = 'application/octet-stream';

    const drive = getDrive();
    await assertAlbum(drive, req.params.albumId);
    const folderId = await ensureUploaderFolder(drive, req.params.albumId, req.user.id);

    const appProperties = { hfs_uploader_id: String(req.user.id) };
    const takenAt = M.lastModifiedToIso(req.body?.lastModified);
    if (takenAt) appProperties.hfs_taken_at = takenAt;

    // Drive はセッション発行時の Origin で後続 PUT の CORS を検証するので、ブラウザの Origin を転送する
    const browserOrigin = req.headers.origin
      || (req.headers.referer ? new URL(req.headers.referer).origin : null)
      || `${req.protocol}://${req.get('host')}`;
    const initResp = await fetch(`${RESUMABLE_UPLOAD_BASE}?uploadType=resumable&supportsAllDrives=true`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${await getAccessToken()}`,
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Type': mimeType,
        'X-Upload-Content-Length': String(fileSize),
        Origin: browserOrigin,
      },
      body: JSON.stringify({ name: filename, parents: [folderId], appProperties }),
    });
    if (!initResp.ok) {
      const text = await initResp.text().catch(() => '');
      console.error('[memories] resumable init 失敗:', initResp.status, text.slice(0, 200));
      return res.status(502).json({ error: 'Drive へのアップロード準備に失敗しました' });
    }
    const sessionUrl = initResp.headers.get('location');
    if (!sessionUrl) return res.status(502).json({ error: 'Drive からアップロード先が返りませんでした' });
    res.json({ ok: true, sessionUrl });
  } catch (e) { sendError(res, e, 'POST upload-session'); }
});

// POST /albums/:albumId/upload-complete { driveFileId }
router.post('/albums/:albumId/upload-complete', async (req, res) => {
  try {
    const fileId = String(req.body?.driveFileId || '').trim();
    if (!fileId) return res.status(400).json({ error: 'driveFileId が必要です' });
    const drive = getDrive();
    await assertAlbum(drive, req.params.albumId);
    const meta = (await drive.files.get({ fileId, fields: 'id, appProperties', supportsAllDrives: true })).data;
    if (meta.appProperties?.hfs_uploader_id !== String(req.user.id)) {
      return res.status(403).json({ error: 'このファイルの登録はできません' });
    }
    await grantAnyoneReader(drive, fileId);
    invalidateAlbum(req.params.albumId);
    res.json({ ok: true });
  } catch (e) { sendError(res, e, 'POST upload-complete'); }
});

// GET /items/:fileId/thumb?s=480 — サムネを代理配信（Drive の thumbnailLink は短命なので隠す）
//
// 速くするための記憶は 2 段:
//   1) 「アルバムの中にあって、ゴミ箱でもないファイル」と確かめた記録（_thumbLinks。サムネの URL つき・30 分）。
//      一覧（GET /albums/:id/items）を取ったときの thumbnailLink も使う（一覧に載っていた＝アルバムの中のファイル。
//      親をたどり直す Drive への問い合わせ 3〜4 往復を省ける）。30 分は「確かめた時刻」から数える
//      （一覧由来なら一覧を取った時刻。画像を取った時刻からは数え直さない）。
//   2) サムネの画像そのもの（_thumbBytes。utils/image-disk-cache.js。キーは Drive のファイル ID × サイズ・6 時間）。
//      返すのは 1) の記録が生きているファイルの分だけ。記録が切れていたら Drive に確かめ直してから返す
//      （Drive の側でアルバムの外へ移した・ゴミ箱へ入れたファイルのサムネを、確かめないまま配り続けない）。
// ゴミ箱へ送ったファイルは、どちらの記憶もその場で捨てる（forgetThumb）。さらに 1 時間は控えておき（_trashedAt）、
// その間は記憶を使わず毎回 Drive に確かめる。ゴミ箱送りと並んで走っていたサムネの取得が、
// 消したあとで記憶を書き戻しても、消したファイルのサムネを配らないため。
const _thumbLinks = new Map(); // fileId -> { url, at }
const TRASHED_KEEP_MS = 60 * 60 * 1000;
const _trashedAt = new Map(); // fileId -> ゴミ箱へ送った時刻
function markTrashed(fileId) {
  const now = Date.now();
  for (const [id, at] of _trashedAt) {
    if (now - at > TRASHED_KEEP_MS) _trashedAt.delete(id);
  }
  _trashedAt.set(fileId, now);
}
function wasTrashedRecently(fileId) {
  const at = _trashedAt.get(fileId);
  if (at == null) return false;
  if (Date.now() - at > TRASHED_KEEP_MS) {
    _trashedAt.delete(fileId);
    return false;
  }
  return true;
}
const _thumbBytes = createImageDiskCache({
  name: 'memories-thumb',
  maxBytes: 48 * 1024 * 1024,
  maxEntryBytes: 600 * 1024,
  ttlMs: 6 * 60 * 60 * 1000,
});

function forgetThumb(fileId) {
  _thumbLinks.delete(fileId);
  _thumbBytes.deleteId(fileId);
}

// 「アルバムの中のファイル」と 30 分以内に確かめた記録（サムネの URL つき）。無ければ null。
// 個別に確かめた記録が無ければ、30 分以内に取った一覧に載っていたものを使う
function rememberedThumbLink(fileId) {
  if (wasTrashedRecently(fileId)) return null;
  const now = Date.now();
  const link = _thumbLinks.get(fileId);
  if (link && now - link.at <= THUMB_LINK_CACHE_MS) return link;
  for (const entry of _itemsCache.values()) {
    if (now - entry.at > THUMB_LINK_CACHE_MS || !entry.fileIds.has(fileId)) continue;
    const url = entry.thumbs.get(fileId);
    if (!url) continue;
    const fromList = { url: String(url).replace(/=s\d+$/, ''), at: entry.at };
    _thumbLinks.set(fileId, fromList);
    return fromList;
  }
  return null;
}

// Drive に聞いてサムネの URL を取る（アルバムの中のファイルか確かめてから）。返せないときは null
async function lookupThumbLink(drive, fileId) {
  const albumId = await findAlbumOfFile(drive, fileId);
  if (!albumId) return null;
  const meta = (await drive.files.get({ fileId, fields: 'thumbnailLink, trashed', supportsAllDrives: true })).data;
  // ゴミ箱へ送られたファイルのサムネは配らない
  if (meta.trashed || !meta.thumbnailLink) return null;
  const link = { url: meta.thumbnailLink.replace(/=s\d+$/, ''), at: Date.now() };
  // Drive に聞いている間にゴミ箱へ送られたファイルの URL は覚えない
  if (!wasTrashedRecently(fileId)) _thumbLinks.set(fileId, link);
  return link;
}

async function fetchThumbBytes(link, size) {
  const upstream = await fetch(`${link.url}=s${size}`);
  if (!upstream.ok) return null;
  return Buffer.from(await upstream.arrayBuffer());
}

function sendThumb(req, res, buf, mime, etag) {
  SAFE_IMAGE.setSafeImageHeaders(res, mime);
  res.setHeader('Cache-Control', 'private, max-age=86400');
  res.setHeader('ETag', etag);
  if (etagMatches(req, etag)) return res.status(304).end();
  return res.end(buf);
}

router.get('/items/:fileId/thumb', async (req, res) => {
  try {
    const fileId = req.params.fileId;
    const size = Math.min(Math.max(parseInt(req.query.s, 10) || 480, 120), 2000);
    // これから取りに行く画像を置いてよいかの控え。この間にゴミ箱へ送られたら（forgetThumb）置かない
    const storeTicket = _thumbBytes.begin(fileId);

    // 1) アルバムの中のファイルだと確かめる（30 分以内の記録があれば、Drive には聞かない）
    const drive = getDrive();
    let link = rememberedThumbLink(fileId);
    const fromMemory = !!link;
    if (!link) link = await lookupThumbLink(drive, fileId);
    if (!link) {
      forgetThumb(fileId); // アルバムの外・ゴミ箱の中 と分かったファイルの画像は、置いてあっても捨てる
      return res.status(404).end();
    }

    // 2) 置いてある画像があれば、取得元へ行かずに返す（ゴミ箱へ送った直後のファイルには使わない）
    const stored = wasTrashedRecently(fileId) ? null : await _thumbBytes.get(fileId, size);
    if (stored) return sendThumb(req, res, stored.buf, stored.mime, stored.etag);

    let buf = await fetchThumbBytes(link, size);
    if (!buf && fromMemory) {
      // 覚えていた URL が失効していた。Drive に聞き直して 1 回だけやり直す（以前は 404 で画像が欠けていた）
      _thumbLinks.delete(fileId);
      link = await lookupThumbLink(drive, fileId);
      if (!link) {
        forgetThumb(fileId);
        return res.status(404).end();
      }
      buf = await fetchThumbBytes(link, size);
    }
    if (!buf) {
      _thumbLinks.delete(fileId);
      return res.status(404).end();
    }
    // 中継元の Content-Type は使わず、中身から判定した PNG/JPEG/WebP/GIF だけを返す
    const mime = SAFE_IMAGE.sniffImageMime(buf);
    if (!mime) {
      _thumbLinks.delete(fileId);
      return res.status(404).end();
    }
    // 次からは取得元へ行かずに返せるよう、サーバーに置いておく（置けなくても配信は続ける）。
    // 最後まで揃っていない画像・ゴミ箱へ送った直後のファイルの画像は置かない
    if (!SAFE_IMAGE.looksCompleteImage(buf, mime)) {
      SAFE_IMAGE.noteIncompleteImage('memories/thumb', buf);
    } else if (!wasTrashedRecently(fileId)) {
      _thumbBytes.put(fileId, size, buf, { mime, begin: storeTicket }).catch(() => {});
    }
    sendThumb(req, res, buf, mime, etagOf(buf));
  } catch (e) {
    console.warn('[memories][thumb]', e.message);
    res.status(500).end();
  }
});

// POST /items/:fileId/trash — ゴミ箱へ（投稿した本人 or admin。共有ドライブは完全削除できないのでゴミ箱送り）
router.post('/items/:fileId/trash', async (req, res) => {
  try {
    const fileId = req.params.fileId;
    const drive = getDrive();
    const albumId = await findAlbumOfFile(drive, fileId, { fresh: true });
    if (!albumId) return res.status(404).json({ error: 'ファイルが見つかりません' });
    const meta = (await drive.files.get({ fileId, fields: 'id, appProperties', supportsAllDrives: true })).data;
    const isOwner = meta.appProperties?.hfs_uploader_id === String(req.user.id);
    if (!isOwner && !(await isAdmin(req))) {
      return res.status(403).json({ error: '削除できるのは投稿した本人か管理者だけです' });
    }
    // 先に控えてから送る（送っている間に並んで走るサムネの取得が、URL や画像を覚え直さないように）。
    // 送るのに失敗しても控えは戻さない（そのファイルのサムネが 1 時間、毎回 Drive に確かめてから返るだけ）
    markTrashed(fileId);
    await drive.files.update({ fileId, supportsAllDrives: true, requestBody: { trashed: true } });
    invalidateAlbum(albumId);
    forgetThumb(fileId); // 消したファイルのサムネ（URL・画像）をサーバーに残さない
    res.json({ ok: true });
  } catch (e) { sendError(res, e, 'POST trash'); }
});

module.exports = router;
