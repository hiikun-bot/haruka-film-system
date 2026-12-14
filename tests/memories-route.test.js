// 🎞 思い出アルバム API（routes/memories.js・ADR 052）の結合テスト。
// Drive はメモリ上の偽物、auth / supabase はヘッダで本人・admin を切り替える最小のモック。
// サムネをサーバーに置くキャッシュ（utils/image-disk-cache.js）の置き場所はテスト専用の一時ディレクトリ。
const mockFs = require('fs');
const CACHE_ROOT = mockFs.mkdtempSync(require('path').join(require('os').tmpdir(), 'hfs-memories-test-'));
process.env.IMAGE_DISK_CACHE_DIR = CACHE_ROOT;
delete process.env.IMAGE_DISK_CACHE;

const FOLDER = 'application/vnd.google-apps.folder';
const store = new Map();
let seq = 0;
function addFile(f) {
  const id = f.id || `id${++seq}`;
  store.set(id, { trashed: false, createdTime: new Date(Date.UTC(2026, 9, 24, seq)).toISOString(), appProperties: {}, ...f, id });
  return store.get(id);
}
function matches(file, q) {
  if (/trashed=false/.test(q) && file.trashed) return false;
  const parents = [...q.matchAll(/'([^']+)' in parents/g)].map((m) => m[1]);
  if (parents.length && !parents.some((p) => (file.parents || []).includes(p))) return false;
  const name = /name='((?:\\'|[^'])*)'/.exec(q);
  if (name && file.name !== name[1].replace(/\\'/g, "'")) return false;
  if (q.includes(`mimeType='${FOLDER}'`) && file.mimeType !== FOLDER) return false;
  if (q.includes(`mimeType!='${FOLDER}'`) && file.mimeType === FOLDER) return false;
  const ap = /appProperties has \{ key='([^']+)' and value='([^']+)' \}/.exec(q);
  if (ap && file.appProperties?.[ap[1]] !== ap[2]) return false;
  return true;
}
const mockDrive = {
  files: {
    list: jest.fn(async ({ q }) => ({ data: { files: [...store.values()].filter((f) => matches(f, q)) } })),
    create: jest.fn(async ({ requestBody }) => ({ data: addFile({ ...requestBody }) })),
    get: jest.fn(async ({ fileId }) => {
      const f = store.get(fileId);
      if (!f) throw new Error('not found');
      return { data: f };
    }),
    // Drive と同じく、appProperties はキー単位で足し込み、値 null のキーは消す
    update: jest.fn(async ({ fileId, requestBody }) => {
      const f = store.get(fileId);
      const { appProperties, ...rest } = requestBody;
      Object.assign(f, rest);
      if (appProperties) {
        f.appProperties = { ...(f.appProperties || {}) };
        for (const [k, v] of Object.entries(appProperties)) { if (v == null) delete f.appProperties[k]; else f.appProperties[k] = v; }
      }
      return { data: {} };
    }),
  },
  permissions: { create: jest.fn(async () => ({ data: {} })) },
};

jest.mock('googleapis', () => ({
  google: {
    auth: { GoogleAuth: jest.fn().mockImplementation(() => ({ getClient: async () => ({ getAccessToken: async () => ({ token: 'tok' }) }) })) },
    drive: () => mockDrive,
  },
}));
const mockUsers = {
  u1: { id: 'u1', nickname: 'さとる', full_name: 'x' },
  u2: { id: 'u2', nickname: 'みっつー', full_name: 'x' },
};
jest.mock('../supabase', () => ({
  from: (table) => ({
    select: () => ({
      eq: (_col, val) => ({
        maybeSingle: async () => (table === 'system_settings'
          ? { data: { value: 'ROOT' } }
          : { data: mockUsers[val] || null }),
        order: async () => ({ data: Object.values(mockUsers), error: null }),
      }),
      in: async (_col, ids) => ({ data: ids.map((id) => mockUsers[id]).filter(Boolean) }),
    }),
  }),
}));
jest.mock('../auth', () => ({
  requireAuth: (req, res, next) => {
    const uid = req.headers['x-test-user'];
    if (!uid) return res.status(401).json({ error: 'login' });
    req.user = { id: uid };
    next();
  },
  requireRole: () => (req, res, next) => (req.headers['x-test-admin'] ? next() : res.status(403).json({ error: 'forbidden' })),
  getEffectiveRoleCodes: async (req) => (req.headers['x-test-admin'] ? ['admin'] : ['editor']),
}));

const express = require('express');
const realFetch = global.fetch;
let server; let base;

beforeAll(async () => {
  process.env.GOOGLE_SERVICE_ACCOUNT_KEY = '{}';
  global.fetch = jest.fn(async (url, opts) => {
    const u = String(url);
    if (u.startsWith('https://www.googleapis.com/upload/')) {
      global.__lastInit = JSON.parse(opts.body);
      return new Response('', { status: 200, headers: { location: 'https://upload.example/session/1' } });
    }
    if (u.startsWith('https://www.youtube.com/oembed')) return new Response(JSON.stringify({ title: 'Memory of 合宿' }), { status: 200, headers: { 'content-type': 'application/json' } });
    if (u.startsWith('https://thumb.example/expired')) return new Response('gone', { status: 404 });
    if (u.startsWith('https://thumb.example/')) return new Response(Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0, 0x10, 0x4A, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 0, 0xFF, 0xD9]), { status: 200, headers: { 'content-type': 'image/jpeg' } });
    return realFetch(url, opts);
  });
  const app = express();
  app.use(express.json());
  app.use('/m', require('../routes/memories'));
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}/m`;
});
afterAll(() => {
  server && server.close();
  global.fetch = realFetch;
  mockFs.rmSync(CACHE_ROOT, { recursive: true, force: true });
});

const call = (path, { user = 'u1', admin = false, method = 'GET', body, headers = {} } = {}) => realFetch(base + path, {
  method,
  headers: { 'x-test-user': user, ...(admin ? { 'x-test-admin': '1' } : {}), ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
  body: body ? JSON.stringify(body) : undefined,
}).then(async (r) => ({ status: r.status, headers: r.headers, body: r.headers.get('content-type')?.includes('json') ? await r.json() : await r.text() }));
const thumbFetches = () => global.fetch.mock.calls.map((c) => String(c[0])).filter((u) => u.startsWith('https://thumb.example/'));
// サーバーに置く書き込みは応答を待たせずに行うので、置き終わるのを少し待つ
const settle = async () => { await new Promise((r) => setImmediate(r)); await require('../utils/image-disk-cache').whenIdle(); };
const metaGets = (fileId) => mockDrive.files.get.mock.calls.filter((c) => c[0].fileId === fileId).length;

describe('思い出アルバム API', () => {
  let albumId;

  test('初回はルートフォルダと既定アルバムを作る（公開リンク付き）', async () => {
    const r = await call('/albums');
    expect(r.status).toBe(200);
    expect(r.body.albums).toHaveLength(1);
    expect(r.body.albums[0].name).toBe('淡路島合宿 2026');
    expect(r.body.can_create).toBe(false);
    albumId = r.body.albums[0].id;
    const root = [...store.values()].find((f) => f.name === '🎞 思い出アルバム');
    expect(root.parents).toEqual(['ROOT']);
    expect(mockDrive.permissions.create).toHaveBeenCalledWith(expect.objectContaining({ fileId: albumId }));
    // 2回目は増えない
    expect((await call('/albums')).body.albums).toHaveLength(1);
  });

  test('アップロード: 投稿者フォルダを作り、元のファイル名のまま Drive 直送セッションを返す', async () => {
    const r = await call(`/albums/${albumId}/upload-session`, { method: 'POST', body: { filename: 'IMG_0001.HEIC', fileSize: 1234, mimeType: '', lastModified: Date.UTC(2026, 9, 24, 3) } });
    expect(r.status).toBe(200);
    expect(r.body.sessionUrl).toBe('https://upload.example/session/1');
    const folder = [...store.values()].find((f) => f.appProperties?.hfs_uploader_id === 'u1' && f.mimeType === FOLDER);
    expect(folder.name).toBe('さとる');
    expect(global.__lastInit).toEqual({
      name: 'IMG_0001.HEIC',
      parents: [folder.id],
      appProperties: { hfs_uploader_id: 'u1', hfs_taken_at: '2026-10-24T03:00:00.000Z' },
    });
    // 同じ人の2枚目は同じフォルダ
    await call(`/albums/${albumId}/upload-session`, { method: 'POST', body: { filename: 'b.jpg', fileSize: 1, mimeType: 'image/jpeg' } });
    expect([...store.values()].filter((f) => f.appProperties?.hfs_uploader_id === 'u1' && f.mimeType === FOLDER)).toHaveLength(1);
  });

  test('写真・動画以外と、アルバム外のフォルダは拒否', async () => {
    expect((await call(`/albums/${albumId}/upload-session`, { method: 'POST', body: { filename: 'a.pdf', fileSize: 1, mimeType: 'application/pdf' } })).status).toBe(400);
    const other = addFile({ name: 'よそ', mimeType: FOLDER, parents: ['ROOT'] });
    expect((await call(`/albums/${other.id}/upload-session`, { method: 'POST', body: { filename: 'a.jpg', fileSize: 1, mimeType: 'image/jpeg' } })).status).toBe(404);
  });

  test('完了登録は本人のファイルだけ・一覧に投稿者つきで出る', async () => {
    const folder = [...store.values()].find((f) => f.appProperties?.hfs_uploader_id === 'u1' && f.mimeType === FOLDER);
    const file = addFile({ name: 'IMG_0001.JPG', mimeType: 'image/jpeg', size: '1234', parents: [folder.id], thumbnailLink: 'https://thumb.example/x=s220', appProperties: { hfs_uploader_id: 'u1' }, imageMediaMetadata: { time: '2026:10:24 18:00:00' } });
    expect((await call(`/albums/${albumId}/upload-complete`, { user: 'u2', method: 'POST', body: { driveFileId: file.id } })).status).toBe(403);
    expect((await call(`/albums/${albumId}/upload-complete`, { method: 'POST', body: { driveFileId: file.id } })).status).toBe(200);

    const list = await call(`/albums/${albumId}/items`, { user: 'u2' });
    expect(list.status).toBe(200);
    expect(list.body.items).toHaveLength(1);
    expect(list.body.items[0]).toMatchObject({ id: file.id, kind: 'image', uploader_name: 'さとる', uploader_id: 'u1', date_key: '2026-10-24', has_thumb: true });
    expect(list.body.uploaders).toEqual([expect.objectContaining({ uploader_name: 'さとる', count: 1 })]);

    const thumb = await call(`/items/${file.id}/thumb?s=400`, { user: 'u2' });
    expect(thumb.status).toBe(200);
    expect(global.fetch).toHaveBeenCalledWith('https://thumb.example/x=s400');
  });

  test('サムネ: 一覧に載っていたファイルは Drive に聞き直さず、2 回目からは取得元にも行かない', async () => {
    const folder = [...store.values()].find((f) => f.appProperties?.hfs_uploader_id === 'u1' && f.mimeType === FOLDER);
    const file = addFile({ name: 'IMG_0002.JPG', mimeType: 'image/jpeg', size: '10', parents: [folder.id], thumbnailLink: 'https://thumb.example/two=s220', appProperties: { hfs_uploader_id: 'u1' } });
    await call(`/albums/${albumId}/upload-complete`, { method: 'POST', body: { driveFileId: file.id } });
    await call(`/albums/${albumId}/items`);
    const getsBefore = metaGets(file.id);
    const fetchesBefore = thumbFetches().length;

    const first = await call(`/items/${file.id}/thumb?s=400`, { user: 'u2' });
    expect(first.status).toBe(200);
    expect(first.headers.get('content-type')).toBe('image/jpeg');
    expect(first.headers.get('cache-control')).toBe('private, max-age=86400');
    expect(first.headers.get('x-content-type-options')).toBe('nosniff');
    const etag = first.headers.get('etag');
    expect(etag).toMatch(/^"[A-Za-z0-9_-]+"$/);
    // 一覧の thumbnailLink を使うので、Drive のメタ（親・thumbnailLink）は聞き直さない
    expect(metaGets(file.id)).toBe(getsBefore);
    expect(thumbFetches().slice(fetchesBefore)).toEqual(['https://thumb.example/two=s400']);
    await settle();

    // 2 回目（別の人・同じサイズ）はサーバーに置いた画像を返す。取得元にも Drive にも行かない
    const second = await call(`/items/${file.id}/thumb?s=400`);
    expect(second.status).toBe(200);
    expect(second.body).toBe(first.body);
    expect(second.headers.get('etag')).toBe(etag);
    expect(second.headers.get('content-type')).toBe('image/jpeg');
    expect(thumbFetches().length).toBe(fetchesBefore + 1);
    expect(metaGets(file.id)).toBe(getsBefore);

    // ブラウザが持っている画像と同じなら 304（本文なし）
    const notModified = await call(`/items/${file.id}/thumb?s=400`, { headers: { 'if-none-match': etag } });
    expect(notModified.status).toBe(304);
    expect(notModified.body).toBe('');

    // サイズが違えば別に取る
    expect((await call(`/items/${file.id}/thumb?s=800`)).status).toBe(200);
    expect(thumbFetches().slice(fetchesBefore)).toEqual(['https://thumb.example/two=s400', 'https://thumb.example/two=s800']);
  });

  test('サムネ: 一覧を取ってから 30 分を過ぎたら、置いた画像を返す前に Drive でアルバムの中か確かめ直す', async () => {
    const folder = [...store.values()].find((f) => f.appProperties?.hfs_uploader_id === 'u1' && f.mimeType === FOLDER);
    const file = addFile({ name: 'IMG_0007.JPG', mimeType: 'image/jpeg', size: '10', parents: [folder.id], thumbnailLink: 'https://thumb.example/seven=s220', appProperties: { hfs_uploader_id: 'u1' } });
    await call(`/albums/${albumId}/upload-complete`, { method: 'POST', body: { driveFileId: file.id } });
    await call(`/albums/${albumId}/items`);
    const realNow = Date.now;
    try {
      const base = realNow();
      Date.now = () => base + 20 * 60 * 1000;         // 一覧から 20 分後に初めて画像を取る
      expect((await call(`/items/${file.id}/thumb?s=400`)).status).toBe(200);
      await settle();
      const getsBefore = metaGets(file.id);
      const fetchesBefore = thumbFetches().length;
      Date.now = () => base + 31 * 60 * 1000;         // 一覧から 31 分（画像を取ってからは 11 分）
      const r = await call(`/items/${file.id}/thumb?s=400`);
      expect(r.status).toBe(200);
      expect(metaGets(file.id)).toBeGreaterThan(getsBefore);   // 一覧の時刻から数えて切れている → 確かめ直す
      expect(thumbFetches().length).toBe(fetchesBefore);       // 画像は置いてあるものを使う
      // アルバムの外へ移されていたら返さない
      store.get(file.id).parents = ['somewhere-else'];
      Date.now = () => base + 70 * 60 * 1000;
      expect((await call(`/items/${file.id}/thumb?s=400`)).status).toBe(404);
    } finally {
      Date.now = realNow;
      store.delete(file.id);
      await call(`/albums/${albumId}/items?fresh=1`);
    }
  });

  test('サムネ: 覚えていた URL が失効していたら、Drive に聞き直して 1 回だけやり直す', async () => {
    const folder = [...store.values()].find((f) => f.appProperties?.hfs_uploader_id === 'u1' && f.mimeType === FOLDER);
    const file = addFile({ name: 'IMG_0003.JPG', mimeType: 'image/jpeg', size: '10', parents: [folder.id], thumbnailLink: 'https://thumb.example/expired-3=s220', appProperties: { hfs_uploader_id: 'u1' } });
    await call(`/albums/${albumId}/upload-complete`, { method: 'POST', body: { driveFileId: file.id } });
    await call(`/albums/${albumId}/items`);
    file.thumbnailLink = 'https://thumb.example/renewed-3=s220';   // Drive 側では新しい URL になっている
    const fetchesBefore = thumbFetches().length;
    const r = await call(`/items/${file.id}/thumb?s=400`);
    expect(r.status).toBe(200);
    expect(thumbFetches().slice(fetchesBefore)).toEqual(['https://thumb.example/expired-3=s400', 'https://thumb.example/renewed-3=s400']);

    // 聞き直しても失効していたら 404（何度もやり直さない）
    const dead = addFile({ name: 'IMG_0004.JPG', mimeType: 'image/jpeg', size: '10', parents: [folder.id], thumbnailLink: 'https://thumb.example/expired-4=s220', appProperties: { hfs_uploader_id: 'u1' } });
    await call(`/albums/${albumId}/upload-complete`, { method: 'POST', body: { driveFileId: dead.id } });
    await call(`/albums/${albumId}/items`);
    const before2 = thumbFetches().length;
    expect((await call(`/items/${dead.id}/thumb?s=400`)).status).toBe(404);
    expect(thumbFetches().length).toBe(before2 + 2);
    store.delete(file.id);
    store.delete(dead.id);
    await call(`/albums/${albumId}/items?fresh=1`);
  });

  test('サムネ: ゴミ箱へ送ったファイルは、サーバーに置いた画像も URL も捨てて返さない', async () => {
    const file = [...store.values()].find((f) => f.name === 'IMG_0002.JPG');
    await settle();
    const before = thumbFetches().length;
    expect((await call(`/items/${file.id}/thumb?s=400`)).status).toBe(200);
    expect(thumbFetches().length).toBe(before);                                 // サーバーに置いてある画像を返した
    expect((await call(`/items/${file.id}/trash`, { method: 'POST', body: {} })).status).toBe(200);
    const fetchesBefore = thumbFetches().length;
    expect((await call(`/items/${file.id}/thumb?s=400`)).status).toBe(404);
    expect((await call(`/items/${file.id}/thumb?s=800`)).status).toBe(404);
    expect(thumbFetches().length).toBe(fetchesBefore);                          // 取得元にも行かない
    store.delete(file.id);
  });

  test('サムネ: ゴミ箱送りと並んで走っていた一覧の取得が、消したあとで古い一覧を覚え直しても返さない', async () => {
    const folder = [...store.values()].find((f) => f.appProperties?.hfs_uploader_id === 'u1' && f.mimeType === FOLDER);
    const file = addFile({ name: 'IMG_0005.JPG', mimeType: 'image/jpeg', size: '10', parents: [folder.id], thumbnailLink: 'https://thumb.example/five=s220', appProperties: { hfs_uploader_id: 'u1' } });
    await call(`/albums/${albumId}/upload-complete`, { method: 'POST', body: { driveFileId: file.id } });
    // 一覧の取得を「Drive から中身を受け取ったあと」で止めておく（＝消す前の状態を持ったまま）
    const origList = mockDrive.files.list.getMockImplementation();
    let release;
    const gate = new Promise((r) => { release = r; });
    mockDrive.files.list.mockImplementation(async (args) => {
      const result = await origList(args);
      if (String(args.q).includes(`mimeType!='${FOLDER}'`)) await gate;
      return result;
    });
    let listed;
    try {
      const pendingList = call(`/albums/${albumId}/items?fresh=1`);
      await settle();
      expect((await call(`/items/${file.id}/trash`, { method: 'POST', body: {} })).status).toBe(200);
      release();
      listed = await pendingList;
    } finally {
      release();
      mockDrive.files.list.mockImplementation(origList);
    }
    expect(listed.body.items.map((it) => it.id)).toContain(file.id);            // 古い一覧には載っている
    const fetchesBefore = thumbFetches().length;
    expect((await call(`/items/${file.id}/thumb?s=400`)).status).toBe(404);     // それでもサムネは返さない
    expect(thumbFetches().length).toBe(fetchesBefore);
    store.delete(file.id);
    await call(`/albums/${albumId}/items?fresh=1`);
  });

  test('アルバム外のファイルのサムネは返さない', async () => {
    const outside = addFile({ name: 'secret.jpg', mimeType: 'image/jpeg', parents: ['ROOT'], thumbnailLink: 'https://thumb.example/s' });
    expect((await call(`/items/${outside.id}/thumb`)).status).toBe(404);
  });

  test('一覧に出たあと Drive でアルバム外へ移したファイルは、キャッシュが残っていても削除できない', async () => {
    const folder = [...store.values()].find((f) => f.appProperties?.hfs_uploader_id === 'u1' && f.mimeType === FOLDER);
    const file = addFile({ name: 'moved.jpg', mimeType: 'image/jpeg', parents: [folder.id], appProperties: { hfs_uploader_id: 'u1' } });
    await call(`/albums/${albumId}/upload-complete`, { method: 'POST', body: { driveFileId: file.id } });
    const list = await call(`/albums/${albumId}/items`);
    expect(list.body.items.map((it) => it.id)).toContain(file.id);
    file.parents = ['ROOT']; // Drive 上でアルバムの外へ移動（一覧キャッシュはまだ有効）
    expect((await call(`/items/${file.id}/trash`, { method: 'POST', body: {} })).status).toBe(404);
    expect((await call(`/items/${file.id}/trash`, { admin: true, method: 'POST', body: {} })).status).toBe(404);
    expect(store.get(file.id).trashed).toBe(false);
    store.delete(file.id);
  });

  test('削除は本人か admin だけ（ゴミ箱送り）', async () => {
    const file = [...store.values()].find((f) => f.name === 'IMG_0001.JPG');
    expect((await call(`/items/${file.id}/trash`, { user: 'u2', method: 'POST', body: {} })).status).toBe(403);
    expect((await call(`/items/${file.id}/trash`, { user: 'u2', admin: true, method: 'POST', body: {} })).status).toBe(200);
    expect(store.get(file.id).trashed).toBe(true);
    expect((await call(`/albums/${albumId}/items`)).body.items).toHaveLength(0);
  });

  test('アルバム作成は admin のみ', async () => {
    expect((await call('/albums', { method: 'POST', body: { name: '忘年会' } })).status).toBe(403);
    const r = await call('/albums', { admin: true, method: 'POST', body: { name: ' 2027 忘年会 ' } });
    expect(r.status).toBe(200);
    expect(r.body.album.name).toBe('2027 忘年会');
  });

  test('まとめ動画: admin だけが置ける・YouTube の URL だけ・題名が空なら YouTube の題名', async () => {
    const url = 'https://youtu.be/AbCdEfGhIjK?si=abc';
    expect((await call(`/albums/${albumId}/movie`, { method: 'PUT', body: { url } })).status).toBe(403);
    expect((await call(`/albums/${albumId}/movie`, { admin: true, method: 'PUT', body: { url: 'https://example.com/v' } })).status).toBe(400);
    expect((await call(`/albums/${albumId}/movie`, { admin: true, method: 'PUT', body: { url, by_user_id: 'nobody' } })).status).toBe(400);
    const other = addFile({ name: 'よそ2', mimeType: FOLDER, parents: ['ROOT'] });
    expect((await call(`/albums/${other.id}/movie`, { admin: true, method: 'PUT', body: { url } })).status).toBe(404);

    const r = await call(`/albums/${albumId}/movie`, { admin: true, method: 'PUT', body: { url, title: '', by_user_id: 'u2' } });
    expect(r.status).toBe(200);
    expect(r.body.movie).toEqual({ youtube_id: 'AbCdEfGhIjK', title: 'Memory of 合宿', by: { id: 'u2', nickname: 'みっつー', full_name: 'x' } });
    // アルバムの目印（hfs_kind）は残したまま、フォルダに書く
    expect(store.get(albumId).appProperties).toEqual({ hfs_kind: 'memories_album', hfs_movie_yt: 'AbCdEfGhIjK', hfs_movie_title: 'Memory of 合宿', hfs_movie_by: 'u2' });

    // 誰でも一覧で受け取れる（置いていないアルバムは null）
    const list = await call('/albums', { user: 'u2' });
    const byId = Object.fromEntries(list.body.albums.map((a) => [a.id, a.movie]));
    expect(byId[albumId]).toEqual(r.body.movie);
    expect(Object.values(byId).filter((m) => m === null)).toHaveLength(1);

    // 題名を入れたらそれを使い、作った人を外すと by は null
    const r2 = await call(`/albums/${albumId}/movie`, { admin: true, method: 'PUT', body: { url: 'https://www.youtube.com/watch?v=AbCdEfGhIjK', title: ' 合宿の  まとめ ' } });
    expect(r2.body.movie).toEqual({ youtube_id: 'AbCdEfGhIjK', title: '合宿の まとめ', by: null });
    expect(store.get(albumId).appProperties.hfs_movie_by).toBeUndefined();
  });

  test('まとめ動画: 外すのも admin だけ', async () => {
    expect((await call(`/albums/${albumId}/movie`, { method: 'DELETE' })).status).toBe(403);
    expect((await call(`/albums/${albumId}/movie`, { admin: true, method: 'DELETE' })).status).toBe(200);
    expect(store.get(albumId).appProperties).toEqual({ hfs_kind: 'memories_album' });
    expect((await call('/albums')).body.albums.every((a) => a.movie === null)).toBe(true);
  });

  test('まとめ動画の「作った人」の候補は admin だけ', async () => {
    expect((await call('/movie-credit-candidates')).status).toBe(403);
    const r = await call('/movie-credit-candidates', { admin: true });
    expect(r.status).toBe(200);
    expect(r.body.members.map((m) => m.nickname)).toEqual(['さとる', 'みっつー']);
  });
});
