// 作品サムネ・つぶやき画像・アバターの配信（routes/haruka.js）の結合テスト。
// supabase はメモリ上の偽 DB（呼ばれた回数を数える）、Drive とサムネの取得元は偽物。
// サーバーに置くキャッシュ（utils/image-disk-cache.js）の置き場所はテスト専用の一時ディレクトリ。
const fs = require('fs');
const os = require('os');
const path = require('path');

const CACHE_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'hfs-imgroute-test-'));
process.env.IMAGE_DISK_CACHE_DIR = CACHE_ROOT;
delete process.env.IMAGE_DISK_CACHE;
process.env.GOOGLE_SERVICE_ACCOUNT_KEY = JSON.stringify({ client_email: 'service-account', private_key: 'x' });
delete process.env.R2_PLAYBACK_ENABLED;
process.env.ENABLE_FASTSTART_AUTOGEN = 'off';

const mockDb = { tables: {}, calls: [] };
let mockSeq = 0;
function mockBuilder(table) {
  const st = { op: 'select', payload: null, filters: [], limit: null };
  const rowsOf = () => (mockDb.tables[table] || (mockDb.tables[table] = []));
  const match = (r) => st.filters.every(f => f(r));
  const run = () => {
    mockDb.calls.push(`${st.op}:${table}`);
    if (st.op === 'insert') {
      const list = (Array.isArray(st.payload) ? st.payload : [st.payload]).map(p => ({ id: `new-${++mockSeq}`, ...p }));
      mockDb.tables[table] = rowsOf().concat(list);
      return { data: list.map(r => ({ ...r })), error: null };
    }
    if (st.op === 'update') {
      const hit = rowsOf().filter(match);
      hit.forEach(r => Object.assign(r, st.payload));
      return { data: hit.map(r => ({ ...r })), error: null };
    }
    if (st.op === 'delete') {
      mockDb.tables[table] = rowsOf().filter(r => !match(r));
      return { data: null, error: null };
    }
    let rows = rowsOf().filter(match).map(r => ({ ...r }));
    if (st.limit != null) rows = rows.slice(0, st.limit);
    return { data: rows, error: null, count: rows.length };
  };
  const b = new Proxy({}, {
    get(_t, prop) {
      if (prop === 'then') return (res, rej) => Promise.resolve(run()).then(res, rej);
      if (prop === 'select') return () => b;
      if (prop === 'insert') return (p) => { st.op = 'insert'; st.payload = p; return b; };
      if (prop === 'update') return (p) => { st.op = 'update'; st.payload = p; return b; };
      if (prop === 'delete') return () => { st.op = 'delete'; return b; };
      if (prop === 'eq') return (k, v) => { st.filters.push(r => r[k] === v); return b; };
      if (prop === 'in') return (k, vs) => { st.filters.push(r => vs.includes(r[k])); return b; };
      if (prop === 'is') return (k, v) => { st.filters.push(r => (r[k] ?? null) === v); return b; };
      if (prop === 'limit') return (n) => { st.limit = n; return b; };
      if (prop === 'single' || prop === 'maybeSingle') return async () => {
        const r = run();
        return { ...r, data: Array.isArray(r.data) ? (r.data[0] || null) : r.data };
      };
      return () => b;
    },
  });
  return b;
}
jest.mock('../supabase', () => ({ from: (t) => mockBuilder(t), rpc: async () => ({ data: null, error: null }), storage: { from: () => ({}) } }));
jest.mock('../auth', () => {
  const pass = (req, _res, next) => { req.user = { id: req.headers['x-test-user'] || 'u1', role: req.headers['x-test-role'] || 'editor' }; next(); };
  return {
    requireAuth: pass, requireRole: () => pass, requireLevel: () => pass, requirePermission: () => pass,
    requireAnyPermission: () => pass, requireSuperAdmin: pass, isSuperAdminUser: () => false,
    userHasPermission: async () => false, getEffectiveRole: (req) => req.user.role,
    getEffectiveRoleCodes: async (req) => [req.user.role],
    invalidatePermissionsCache: () => {}, invalidateUserCache: () => {},
  };
});

// 偽の Drive: files（id → { thumbnailLink, mimeType … }）。メタの取得回数を数える
const mockDrive = {
  files: new Map(),
  metaGets: [],
  deleted: [],
  api: {
    files: {
      list: async () => ({ data: { files: [] } }),
      create: async () => ({ data: { id: `drvnew${++mockSeq}` } }),
      update: async () => ({ data: {} }),
      delete: async ({ fileId }) => { mockDrive.deleted.push(fileId); return { data: {} }; },
      get: async ({ fileId, alt }) => {
        const f = mockDrive.files.get(fileId);
        if (!f) { const e = new Error('File not found'); e.code = 404; throw e; }
        if (alt === 'media') return { data: require('stream').Readable.from([Buffer.from('x')]) };
        mockDrive.metaGets.push(fileId);
        return { data: { id: f.id, parents: [], mimeType: f.mimeType, thumbnailLink: f.thumbnailLink || undefined } };
      },
    },
    permissions: { create: async () => ({ data: {} }), list: async () => ({ data: { permissions: [] } }), delete: async () => ({ data: {} }) },
  },
};
jest.mock('googleapis', () => ({
  google: {
    auth: { GoogleAuth: function GoogleAuth() { return { getClient: async () => ({ getAccessToken: async () => ({ token: 't' }) }) }; } },
    drive: () => mockDrive.api,
    sheets: () => ({}),
    docs: () => ({}),
  },
}));

// ポスター（ffmpeg で作る代表フレーム）は偽物。黒いかどうかの判定だけ本物と同じ式
const mockPoster = { cached: new Map(), generated: null };
jest.mock('../lib/portfolio-poster', () => ({
  BLACK_THUMB_MAX_BYTES: 9000,
  isAvailable: () => true,
  looksBlank: (buf, maxBytes) => !!buf && buf.length > 0 && buf.length < (Number(maxBytes) > 0 ? Number(maxBytes) : 9000),
  getCachedPoster: (key) => mockPoster.cached.get(key) || null,
  forgetPoster: (key) => { mockPoster.cached.delete(key); },
  generatePoster: jest.fn(async () => mockPoster.generated),
  queuePoster: jest.fn(),
}));

const JPEG_HEAD = Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0, 0x10, 0x4A, 0x46, 0x49, 0x46, 0, 1]);
const JPEG_END = Buffer.from([0xFF, 0xD9]);
// 先頭と終わりの印がそろった JPEG（中身は埋め草）
const jpeg = (n, fill = 3) => Buffer.concat([JPEG_HEAD, Buffer.alloc(Math.max(0, n - JPEG_HEAD.length - 2), fill), JPEG_END]);
// 先頭は正しいが途中で切れた JPEG
const truncatedJpeg = (n, fill = 3) => Buffer.concat([JPEG_HEAD, Buffer.alloc(Math.max(0, n - JPEG_HEAD.length), fill)]);
const dataUrl = (mime, buf) => `data:${mime};base64,${buf.toString('base64')}`;

// サムネの取得元（Drive の thumbnailLink の先）。URL は https://thumb.example/<名前>=s<サイズ>
const mockThumbs = { bodies: new Map(), calls: [] };
const realFetch = global.fetch;

const express = require('express');
let server; let base;
beforeAll(async () => {
  global.fetch = jest.fn(async (url, opts) => {
    const u = String(url);
    if (u.startsWith('https://thumb.example/')) {
      mockThumbs.calls.push(u);
      const name = u.slice('https://thumb.example/'.length).replace(/=s\d+$/, '');
      const body = mockThumbs.bodies.get(name);
      if (!body) return new Response('gone', { status: 404 });
      return new Response(body, { status: 200, headers: { 'content-type': 'image/jpeg' } });
    }
    return realFetch(url, opts);
  });
  const app = express(); app.use(express.json());
  app.use('/api', require('../routes/haruka'));
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}/api`;
});
afterAll(() => {
  server && server.close();
  global.fetch = realFetch;
  fs.rmSync(CACHE_ROOT, { recursive: true, force: true });
});

const get = (p, headers = {}) => realFetch(base + p, { headers });
const del = (p, headers = {}) => realFetch(base + p, { method: 'DELETE', headers });
const bodyOf = async (r) => Buffer.from(await r.arrayBuffer());
const dbCalls = (name) => mockDb.calls.filter(c => c === name).length;
// サーバーに置く書き込みは応答を待たせずに行うので、置き終わるのを少し待つ
const PORTFOLIO_CC = 'private, max-age=3600, stale-while-revalidate=82800';
const settle = () => require('../utils/image-disk-cache').whenIdle();

const GOOD = jpeg(4000);       // 480px で「黒くない」と判定される大きさ（しきい値 3240 バイト）
const GOOD_SMALL = jpeg(1500); // 120px で「黒くない」と判定される大きさ（しきい値 1200 バイト）
const BLANK = jpeg(500);       // どのサイズでも「ほぼ単色＝黒」と判定される大きさ

let fileSeq = 0;
// テストごとに別のファイル ID を使う（前のテストの記憶に引きずられないように）
function addCreativeFile({ mime = 'image/png', thumb = GOOD, hasLink = true } = {}) {
  fileSeq += 1;
  const id = `cf-${fileSeq}`;
  const driveId = `drv-${fileSeq}`;
  mockDb.tables.creative_files.push({ id, creative_id: 'cr1', version: fileSeq, drive_file_id: driveId, mime_type: mime, faststart_drive_file_id: null, faststart_status: null });
  mockDrive.files.set(driveId, { id: driveId, mimeType: mime, thumbnailLink: hasLink ? `https://thumb.example/${id}=s220` : null });
  if (thumb) mockThumbs.bodies.set(id, thumb);
  return { id, driveId };
}

beforeEach(() => {
  mockDb.tables = {
    creatives: [{ id: 'cr1' }],
    // u1 は cr1 の担当編集者（アップロードの取り消しは担当の人だけ。requireCreativeFileWrite）
    creative_assignments: [{ id: 'as1', creative_id: 'cr1', user_id: 'u1', role: 'editor' }],
    creative_files: [],
    tweets: [
      { id: 't-new', user_id: 'u1', image_data: null },
      { id: 't-legacy', user_id: 'u1', image_data: dataUrl('image/jpeg', jpeg(300, 9)) },
      { id: 't-mine', user_id: 'u1', image_data: null },
    ],
    tweet_images: [
      { tweet_id: 't-new', position: 0, image_data: dataUrl('image/jpeg', jpeg(200, 1)) },
      { tweet_id: 't-new', position: 1, image_data: dataUrl('image/jpeg', jpeg(210, 2)) },
      { tweet_id: 't-mine', position: 0, image_data: dataUrl('image/jpeg', jpeg(220, 4)) },
    ],
    users: [
      { id: 'u-ok', avatar_url: dataUrl('image/jpeg', jpeg(150, 5)) },
      { id: 'u1', avatar_url: null },
    ],
  };
  mockDb.calls = [];
  mockDrive.files = new Map();
  mockDrive.metaGets = [];
  mockDrive.deleted = [];
  mockThumbs.bodies = new Map();
  mockThumbs.calls = [];
  mockPoster.cached = new Map();
  mockPoster.generated = null;
});

describe('GET /portfolio/thumbnail/:fileId（作品サムネ）', () => {
  test('Drive のサムネを指定サイズで取り、image/jpeg で返す（既定 480px）', async () => {
    const f = addCreativeFile();
    const r = await get(`/portfolio/thumbnail/${f.id}`);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('image/jpeg');
    expect((await bodyOf(r)).equals(GOOD)).toBe(true);
    expect(mockThumbs.calls).toEqual([`https://thumb.example/${f.id}=s480`]);
  });

  test('?s= は 120〜1600 に丸める', async () => {
    const f = addCreativeFile({ thumb: GOOD });
    await get(`/portfolio/thumbnail/${f.id}?s=5`);
    await get(`/portfolio/thumbnail/${f.id}?s=99999`);
    await get(`/portfolio/thumbnail/${f.id}?s=abc`);
    expect(mockThumbs.calls).toEqual([
      `https://thumb.example/${f.id}=s120`,
      `https://thumb.example/${f.id}=s1600`,
      `https://thumb.example/${f.id}=s480`,
    ]);
  });

  test('知らないファイル ID は 404', async () => {
    expect((await get('/portfolio/thumbnail/nope')).status).toBe(404);
  });

  test('Drive にサムネが無い画像は 404', async () => {
    const f = addCreativeFile({ hasLink: false, thumb: null });
    expect((await get(`/portfolio/thumbnail/${f.id}`)).status).toBe(404);
  });

  test('黒いサムネ（ほぼ単色）は短いキャッシュ時間で返す', async () => {
    const f = addCreativeFile({ thumb: BLANK });
    const r = await get(`/portfolio/thumbnail/${f.id}`);
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toBe('private, max-age=60');
    expect((await bodyOf(r)).equals(BLANK)).toBe(true);
  });

  test('生成済みのポスターがあれば、Drive に行かずにそれを返す（行の確認は 30 分に 1 回だけ DB へ）。ETag で 304', async () => {
    const f = addCreativeFile();
    const posterPath = path.join(CACHE_ROOT, 'poster.jpg');
    fs.writeFileSync(posterPath, jpeg(700, 8));
    mockPoster.cached.set(f.id, posterPath);
    const r = await get(`/portfolio/thumbnail/${f.id}`);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('image/jpeg');
    expect(r.headers.get('cache-control')).toBe(PORTFOLIO_CC);
    expect((await bodyOf(r)).equals(jpeg(700, 8))).toBe(true);
    expect(dbCalls('select:creative_files')).toBe(1);
    expect(mockDrive.metaGets).toHaveLength(0);
    expect(mockThumbs.calls).toHaveLength(0);
    const etag = r.headers.get('etag');
    expect(etag).toBeTruthy();
    const again = await get(`/portfolio/thumbnail/${f.id}`, { 'if-none-match': etag });
    expect(again.status).toBe(304);
    expect(dbCalls('select:creative_files')).toBe(1);
  });

  test('ポスターのファイルが消えていたら（削除と重なった）、応答を止めずに Drive のサムネを返す', async () => {
    const f = addCreativeFile();
    mockPoster.cached.set(f.id, path.join(CACHE_ROOT, 'no-such-poster.jpg'));
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 3000);
    try {
      const r = await realFetch(`${base}/portfolio/thumbnail/${f.id}`, { signal: ac.signal });
      expect(r.status).toBe(200);
      expect((await bodyOf(r)).equals(GOOD)).toBe(true);
    } finally {
      clearTimeout(timer);
      mockPoster.cached.delete(f.id);
    }
  });

  test('行が消えた作品のポスターは返さない（DB が「無い」と答えたら捨てる）', async () => {
    const f = addCreativeFile();
    const posterPath = path.join(CACHE_ROOT, 'poster-gone.jpg');
    fs.writeFileSync(posterPath, jpeg(700, 8));
    mockPoster.cached.set(f.id, posterPath);
    mockDb.tables.creative_files = mockDb.tables.creative_files.filter((r) => r.id !== f.id);
    const r = await get(`/portfolio/thumbnail/${f.id}`);
    expect(r.status).toBe(404);
    expect(mockPoster.cached.has(f.id)).toBe(false);
  });

  test('動画でサムネが黒いとき、ポスターが作れたらそれを返す', async () => {
    const f = addCreativeFile({ mime: 'video/mp4', thumb: BLANK });
    const posterPath = path.join(CACHE_ROOT, 'poster2.jpg');
    fs.writeFileSync(posterPath, jpeg(900, 6));
    mockPoster.generated = posterPath;
    const r = await get(`/portfolio/thumbnail/${f.id}`);
    expect(r.status).toBe(200);
    expect((await bodyOf(r)).equals(jpeg(900, 6))).toBe(true);
  });

  test('2 回目からはサーバーに置いた画像を返す（DB・Drive・取得元に行かない）。ブラウザは 1 時間＋裏で確かめ直し', async () => {
    const f = addCreativeFile();
    const first = await get(`/portfolio/thumbnail/${f.id}`);
    expect(first.status).toBe(200);
    expect(first.headers.get('cache-control')).toBe(PORTFOLIO_CC);
    const etag = first.headers.get('etag');
    expect(etag).toMatch(/^"[A-Za-z0-9_-]+"$/);
    expect(dbCalls('select:creative_files')).toBe(1);
    expect(mockDrive.metaGets).toEqual([f.driveId]);
    await settle();

    const second = await get(`/portfolio/thumbnail/${f.id}`, { 'x-test-user': 'u2' });
    expect(second.status).toBe(200);
    expect(second.headers.get('content-type')).toBe('image/jpeg');
    expect(second.headers.get('cache-control')).toBe(PORTFOLIO_CC);
    expect(second.headers.get('etag')).toBe(etag);
    expect((await bodyOf(second)).equals(GOOD)).toBe(true);
    expect(dbCalls('select:creative_files')).toBe(1);
    expect(mockDrive.metaGets).toHaveLength(1);
    expect(mockThumbs.calls).toHaveLength(1);

    const notModified = await get(`/portfolio/thumbnail/${f.id}`, { 'if-none-match': etag });
    expect(notModified.status).toBe(304);
    expect((await bodyOf(notModified)).length).toBe(0);
  });

  test('画面の取り直し（?r=1）では、置いてある画像を使わずに取得元へ行き直して入れ替える', async () => {
    const f = addCreativeFile();
    await get(`/portfolio/thumbnail/${f.id}`);
    await settle();
    expect(mockThumbs.calls).toHaveLength(1);
    const retry = await get(`/portfolio/thumbnail/${f.id}?r=1`);
    expect(retry.status).toBe(200);
    expect(mockThumbs.calls).toHaveLength(2);
    await settle();
    // そのあとの普通の要求は、置き直した画像を返す
    await get(`/portfolio/thumbnail/${f.id}`);
    expect(mockThumbs.calls).toHaveLength(2);
  });

  test('取り直しが、並んで走っていた前からの取得（古い画像）に上書きされない', async () => {
    const f = addCreativeFile({ thumb: jpeg(4000, 1) });
    // 前からの取得 A を、画像を受け取る直前で止める
    let releaseA;
    const gateA = new Promise((r) => { releaseA = r; });
    const prevFetch = global.fetch;
    let first = true;
    global.fetch = async (url, opts) => {
      if (first && String(url).startsWith('https://thumb.example/')) {
        first = false;
        const res = await prevFetch(url, opts);
        const body = Buffer.from(await res.arrayBuffer());
        await gateA;
        return new Response(body, { status: 200 });
      }
      return prevFetch(url, opts);
    };
    try {
      const pendingA = get(`/portfolio/thumbnail/${f.id}`);
      await new Promise((r) => setTimeout(r, 20));
      mockThumbs.bodies.set(f.id, jpeg(4000, 2));     // Drive 側のサムネが新しくなった
      const b = await get(`/portfolio/thumbnail/${f.id}?r=1`);
      expect((await bodyOf(b)).equals(jpeg(4000, 2))).toBe(true);
      await settle();
      releaseA();
      await pendingA;
      await settle();
    } finally {
      global.fetch = prevFetch;
    }
    const after = await get(`/portfolio/thumbnail/${f.id}`);
    expect((await bodyOf(after)).equals(jpeg(4000, 2))).toBe(true);
  });

  test('先頭は正しいが途中で切れた画像は返すが、サーバーには置かない', async () => {
    const f = addCreativeFile({ thumb: truncatedJpeg(20000) });
    const r = await get(`/portfolio/thumbnail/${f.id}`);
    expect(r.status).toBe(200);
    await settle();
    await get(`/portfolio/thumbnail/${f.id}`);
    expect(mockThumbs.calls).toHaveLength(2);
  });

  test('行が 30 分以内に確かめられていれば DB にも行かない。確かめてから 30 分を過ぎたら DB に確かめ直す', async () => {
    const realNow = Date.now;
    try {
      const f = addCreativeFile();
      await get(`/portfolio/thumbnail/${f.id}`);
      await settle();
      expect(dbCalls('select:creative_files')).toBe(1);
      await get(`/portfolio/thumbnail/${f.id}`);
      expect(dbCalls('select:creative_files')).toBe(1);
      const base = realNow();
      Date.now = () => base + 31 * 60 * 1000;
      const r = await get(`/portfolio/thumbnail/${f.id}`);
      expect(r.status).toBe(200);
      expect(dbCalls('select:creative_files')).toBe(2);
      expect(mockThumbs.calls).toHaveLength(1);          // 画像は置いてあるものを使う
    } finally {
      Date.now = realNow;
    }
  });

  test('サイズが違えば別々に置く', async () => {
    const f = addCreativeFile({ thumb: GOOD });
    await get(`/portfolio/thumbnail/${f.id}?s=120`);
    await get(`/portfolio/thumbnail/${f.id}?s=480`);
    await settle();
    await get(`/portfolio/thumbnail/${f.id}?s=120`);
    await get(`/portfolio/thumbnail/${f.id}?s=480`);
    expect(mockThumbs.calls).toEqual([`https://thumb.example/${f.id}=s120`, `https://thumb.example/${f.id}=s480`]);
    // URL は 30 分覚えているので、Drive のメタは 1 回だけ
    expect(mockDrive.metaGets).toHaveLength(1);
  });

  test('黒いサムネはサーバーに置かない（次の要求で取り直して、作り直しの機会を残す）', async () => {
    const f = addCreativeFile({ thumb: BLANK });
    const a = await get(`/portfolio/thumbnail/${f.id}`);
    expect(a.headers.get('etag')).toBeNull();
    await settle();
    await get(`/portfolio/thumbnail/${f.id}`);
    expect(mockThumbs.calls).toHaveLength(2);
    expect(dbCalls('select:creative_files')).toBe(2);
  });

  test('画像として読めないものが返ってきたら、置かない・長く持たせない', async () => {
    const f = addCreativeFile({ thumb: Buffer.alloc(5000, 0x41) });   // 画像ではないバイト列
    const a = await get(`/portfolio/thumbnail/${f.id}`);
    expect(a.status).toBe(200);
    expect(a.headers.get('cache-control')).toBe('private, max-age=3600');
    await settle();
    await get(`/portfolio/thumbnail/${f.id}`);
    expect(mockThumbs.calls).toHaveLength(2);
  });

  test('ポスターができたら、置いてあるサムネよりポスターを優先する', async () => {
    const f = addCreativeFile();
    await get(`/portfolio/thumbnail/${f.id}`);
    await settle();
    const posterPath = path.join(CACHE_ROOT, 'poster3.jpg');
    fs.writeFileSync(posterPath, jpeg(800, 7));
    mockPoster.cached.set(f.id, posterPath);
    const r = await get(`/portfolio/thumbnail/${f.id}`);
    expect((await bodyOf(r)).equals(jpeg(800, 7))).toBe(true);
    expect(r.headers.get('cache-control')).toBe(PORTFOLIO_CC);
  });

  test('アップロードを取り消したファイルのサムネは、サーバーからも捨てる', async () => {
    const f = addCreativeFile();
    expect((await get(`/portfolio/thumbnail/${f.id}`)).status).toBe(200);
    await settle();
    expect((await get(`/portfolio/thumbnail/${f.id}`)).status).toBe(200);
    expect(mockThumbs.calls).toHaveLength(1);                     // 置いてある

    const r = await del(`/creatives/cr1/files/${f.id}`);
    expect(r.status).toBe(200);
    expect(mockDb.tables.creative_files.find(x => x.id === f.id)).toBeUndefined();
    expect((await get(`/portfolio/thumbnail/${f.id}`)).status).toBe(404);
    expect((await get(`/portfolio/thumbnail/${f.id}?s=120`)).status).toBe(404);
    expect(mockThumbs.calls).toHaveLength(1);                     // 取得元にも行かない
  });

  test('取りに行っている間に取り消されたファイルのサムネは置かない', async () => {
    const f = addCreativeFile();
    // 取得元の応答を止めておき、その間に取り消す
    let release;
    const gate = new Promise((r) => { release = r; });
    const orig = global.fetch.getMockImplementation();
    global.fetch.mockImplementation(async (url, opts) => {
      if (String(url).startsWith(`https://thumb.example/${f.id}`)) await gate;
      return orig(url, opts);
    });
    try {
      const pending = get(`/portfolio/thumbnail/${f.id}`);
      await settle();
      expect((await del(`/creatives/cr1/files/${f.id}`)).status).toBe(200);
      release();
      expect((await pending).status).toBe(200);                  // 取りに行っていた要求には、取れた画像を返す
      await settle();
    } finally {
      release();
      global.fetch.mockImplementation(orig);
    }
    // そのあとの要求は、行が無いので 404（置いた画像が残っていれば 200 になってしまう）
    expect((await get(`/portfolio/thumbnail/${f.id}`)).status).toBe(404);
  });

  test('クリエイティブごと消したときも、そのファイルのサムネを捨てる', async () => {
    mockDb.tables.creatives.push({ id: 'cr-del', file_name: 'x', project_id: null });
    const f = addCreativeFile();
    mockDb.tables.creative_files.find(x => x.id === f.id).creative_id = 'cr-del';
    expect((await get(`/portfolio/thumbnail/${f.id}`)).status).toBe(200);
    await settle();
    expect((await get(`/portfolio/thumbnail/${f.id}`)).status).toBe(200);
    expect(mockThumbs.calls).toHaveLength(1);                     // 置いてある
    const r = await realFetch(`${base}/creatives`, { method: 'DELETE', headers: { 'content-type': 'application/json', 'x-test-role': 'admin' }, body: JSON.stringify({ ids: ['cr-del'] }) });
    expect(r.status).toBe(200);
    mockDb.tables.creative_files = mockDb.tables.creative_files.filter(x => x.id !== f.id);   // 本番では FK の CASCADE で消える
    expect((await get(`/portfolio/thumbnail/${f.id}`)).status).toBe(404);
    expect(mockThumbs.calls).toHaveLength(1);
  });
});

describe('GET /tweets/:id/image/:pos（つぶやきの画像）', () => {
  test('位置ごとの画像を返す（長期キャッシュ）', async () => {
    const r0 = await get('/tweets/t-new/image/0');
    expect(r0.status).toBe(200);
    expect(r0.headers.get('content-type')).toBe('image/jpeg');
    expect(r0.headers.get('cache-control')).toBe('private, max-age=31536000, immutable');
    expect(r0.headers.get('x-content-type-options')).toBe('nosniff');
    expect((await bodyOf(r0)).equals(jpeg(200, 1))).toBe(true);
    const r1 = await get('/tweets/t-new/image/1');
    expect((await bodyOf(r1)).equals(jpeg(210, 2))).toBe(true);
  });

  test('旧 URL（/image）は 1 枚目。昔の投稿は tweets 側の画像を返す', async () => {
    expect((await bodyOf(await get('/tweets/t-new/image'))).equals(jpeg(200, 1))).toBe(true);
    const legacy = await get('/tweets/t-legacy/image/0');
    expect(legacy.status).toBe(200);
    expect((await bodyOf(legacy)).equals(jpeg(300, 9))).toBe(true);
  });

  test('無い位置・範囲外は 404', async () => {
    expect((await get('/tweets/t-new/image/2')).status).toBe(404);
    expect((await get('/tweets/t-new/image/9')).status).toBe(404);
    expect((await get('/tweets/t-new/image/x')).status).toBe(404);
    expect((await get('/tweets/nope/image/0')).status).toBe(404);
  });

  test('2 回目からは画像の本体を DB から取り寄せず（つぶやきがあるかの確認だけ）、同じ画像・同じヘッダーで返す', async () => {
    const first = await get('/tweets/t-mine/image/0');
    expect(first.status).toBe(200);
    await settle();
    const imagesBefore = dbCalls('select:tweet_images');
    const tweetsBefore = dbCalls('select:tweets');
    const second = await get('/tweets/t-mine/image/0', { 'x-test-user': 'u2' });
    expect(second.status).toBe(200);
    expect(dbCalls('select:tweet_images')).toBe(imagesBefore);
    expect(dbCalls('select:tweets')).toBe(tweetsBefore + 1);
    expect((await bodyOf(second)).equals(jpeg(220, 4))).toBe(true);
    for (const h of ['content-type', 'cache-control', 'x-content-type-options', 'content-disposition', 'content-security-policy', 'content-length']) {
      expect(second.headers.get(h)).toBe(first.headers.get(h));
    }
    // 旧 URL（/image）も同じ 1 枚目なので、画像の本体は取り寄せない
    expect((await get('/tweets/t-mine/image')).status).toBe(200);
    expect(dbCalls('select:tweet_images')).toBe(imagesBefore);
  });

  test('別のサーバーで消されたつぶやき（このサーバーには画像が残っている）の画像は返さない', async () => {
    expect((await get('/tweets/t-mine/image/0')).status).toBe(200);
    await settle();
    // このサーバーの削除 API を通らずに行だけ消す（＝デプロイ中のもう 1 台で消された）
    mockDb.tables.tweets = mockDb.tables.tweets.filter(x => x.id !== 't-mine');
    mockDb.tables.tweet_images = mockDb.tables.tweet_images.filter(x => x.tweet_id !== 't-mine');
    expect((await get('/tweets/t-mine/image/0')).status).toBe(404);
    expect((await get('/tweets/t-mine/image')).status).toBe(404);
  });

  test('つぶやきを消したら、置いてあった画像も捨てる', async () => {
    expect((await get('/tweets/t-mine/image/0')).status).toBe(200);
    await settle();
    expect((await del('/tweets/t-mine', { 'x-test-user': 'u1' })).status).toBe(200);
    mockDb.tables.tweet_images = mockDb.tables.tweet_images.filter(x => x.tweet_id !== 't-mine');   // 本番では FK の CASCADE で消える
    expect((await get('/tweets/t-mine/image/0')).status).toBe(404);
  });
});

describe('GET /members/:id/avatar（アバター）', () => {
  test('画像と ETag を返し、If-None-Match が同じなら 304', async () => {
    const r = await get('/members/u-ok/avatar');
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('image/jpeg');
    const etag = r.headers.get('etag');
    expect(etag).toMatch(/^"[0-9a-z]+"$/);
    expect((await bodyOf(r)).equals(jpeg(150, 5))).toBe(true);
    const again = await get('/members/u-ok/avatar', { 'if-none-match': etag });
    expect(again.status).toBe(304);
  });

  test('未設定は 404', async () => {
    expect((await get('/members/u1/avatar')).status).toBe(404);
  });

  test('?v が今の版と同じ URL だけ、ブラウザに 1 年持たせる（無い・古い ?v は 1 日のまま）', async () => {
    const plain = await get('/members/u-ok/avatar');
    expect(plain.headers.get('cache-control')).toBe('private, max-age=86400, immutable');
    const ver = plain.headers.get('etag').replace(/"/g, '');
    const versioned = await get(`/members/u-ok/avatar?v=${ver}`);
    expect(versioned.status).toBe(200);
    expect(versioned.headers.get('cache-control')).toBe('private, max-age=31536000, immutable');
    expect(versioned.headers.get('etag')).toBe(`"${ver}"`);
    const old = await get('/members/u-ok/avatar?v=zzzz');
    expect(old.headers.get('cache-control')).toBe('private, max-age=86400, immutable');
    const twice = await get(`/members/u-ok/avatar?v=${ver}&v=${ver}`);
    expect(twice.headers.get('cache-control')).toBe('private, max-age=86400, immutable');
  });
});
