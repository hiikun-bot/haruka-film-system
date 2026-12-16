// 素材広場の「🤖 AI解析する」で上限を無視できるのは管理者だけ（2026-12-16）。一括解析は同時 3 件ずつ流す
process.env.ENABLE_VIDEO_ORGANIZATION_TEST = 'true';

const mockDb = { tables: {} };
let mockSeq = 0;
function mockBuilder(table) {
  const st = { op: 'select', payload: null, filters: [] };
  const rowsOf = () => (mockDb.tables[table] || (mockDb.tables[table] = []));
  const match = (r) => st.filters.every(f => f(r));
  const run = () => {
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
    return { data: rowsOf().filter(match).map(r => ({ ...r })), error: null };
  };
  const b = new Proxy({}, {
    get(_t, prop) {
      if (prop === 'then') return (res, rej) => Promise.resolve(run()).then(res, rej);
      if (prop === 'insert') return (p) => { st.op = 'insert'; st.payload = p; return b; };
      if (prop === 'update') return (p) => { st.op = 'update'; st.payload = p; return b; };
      if (prop === 'eq') return (k, v) => { st.filters.push(r => r[k] === v); return b; };
      if (prop === 'single' || prop === 'maybeSingle') return async () => {
        const r = run();
        return { ...r, data: Array.isArray(r.data) ? (r.data[0] || null) : r.data };
      };
      return () => b;
    },
  });
  return b;
}
jest.mock('../supabase', () => ({ from: (t) => mockBuilder(t) }));
// x-test-role で実効ロールを切り替える。requireRole は本物と同じく「許可ロールに無ければ 403」
jest.mock('../auth', () => {
  const who = (req) => ({ id: req.headers['x-test-user'] || 'u1', role: req.headers['x-test-role'] || 'editor' });
  return {
    requireAuth: (req, _res, next) => { req.user = who(req); next(); },
    requireRole: (...roles) => (req, res, next) => (roles.includes(who(req).role) ? next() : res.status(403).json({ error: 'forbidden' })),
    getEffectiveRoleCodes: async (req) => [who(req).role],
  };
});
jest.mock('../lib/video-organization/project-folder', () => ({
  resolveProjectFolder: async () => ({ folderId: 'f-project' }), sanitizeFolderName: (s) => s,
}));

// 偽の Drive（素材広場の Drive ヘルパごと差し替え）
const mockDrive = { files: new Map(), read: [] };
jest.mock('../lib/video-organization/drive', () => ({
  getDriveService: async () => ({
    permissions: { list: async () => ({ data: { permissions: [] } }) },
  }),
  getFileStream: async (fileId) => {
    mockDrive.read.push(fileId);
    if (!mockDrive.files.has(fileId)) { const e = new Error('not found'); e.code = 404; throw e; }
    return { stream: require('stream').Readable.from([Buffer.from('data')]), status: 200, headers: { 'content-type': 'video/mp4' } };
  },
  getVideoFileMeta: async (fileId) => {
    const f = mockDrive.files.get(fileId);
    if (!f) return null;
    return { fileId, fileName: f.name, mimeType: f.mimeType, size: 4, createdTime: f.createdTime, parents: f.parents || [], webViewLink: null };
  },
  getParentFolderName: async () => 'フォルダ',
  getThumbnailLink: async () => null,
  driveClientWithToken: () => ({}),
  getAccessToken: async () => 'sa-token',
}));
jest.mock('../lib/faststart', () => ({
  generateFaststartForVideoOrg: async () => ({}), generatePreviewForVideoOrg: async () => ({}),
}));
const mockTrigger = { calls: [], result: { skipped: false, ok: true, item: {} } };
jest.mock('../lib/video-organization/auto-analyze', () => ({
  triggerAutoAnalyzeIfEligible: async (args) => { mockTrigger.calls.push(args); return mockTrigger.result; },
  isAutoAnalyzeEnabled: () => false,
}));
jest.mock('../lib/video-organization/auto-apply', () => ({ applyForRow: async () => ({ ok: true }) }));
jest.mock('../lib/video-organization/gemini', () => ({}));
jest.mock('../lib/google-oauth', () => ({ getValidAccessToken: async () => null }));

const express = require('express');
let server; let base;
beforeAll(async () => {
  const app = express(); app.use(express.json());
  app.use('/vot', require('../routes/video-organization-test'));
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}/vot`;
});
afterAll(() => server && server.close());

const ADMIN = { 'x-test-user': 'adm', 'x-test-role': 'admin' };
const EDITOR = { 'x-test-user': 'ed', 'x-test-role': 'editor' };
const post = (path, body, headers = EDITOR) => fetch(`${base}${path}`, {
  method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body || {}),
});

beforeEach(() => {
  mockTrigger.calls = [];
  mockTrigger.result = { skipped: false, ok: true, item: {} };
  mockDb.tables = {
    video_file_organization_tests: [{ id: 'v1', drive_file_id: 'file-1', status: 'waiting_approval' }],
  };
});

describe('POST /analyze', () => {
  test('管理者は上限を無視して、手動用のモデルで解析する', async () => {
    const r = await post('/analyze', { fileId: 'file-1' }, ADMIN);
    expect(r.status).toBe(200);
    expect(mockTrigger.calls[0].ignoreQuota).toBe(true);
    expect(mockTrigger.calls[0].modelName).toBeTruthy();
  });

  test('管理者以外は上限の内側でだけ動き、モデルも自動と同じ', async () => {
    const r = await post('/analyze', { fileId: 'file-1' }, EDITOR);
    expect(r.status).toBe(200);
    expect(mockTrigger.calls[0].ignoreQuota).toBe(false);
    expect(mockTrigger.calls[0].modelName).toBeNull();
  });

  test('管理者以外が予算切れで止まったら 429 で理由を返す', async () => {
    mockTrigger.result = { skipped: true, reason: 'budget-exceeded' };
    const r = await post('/analyze', { fileId: 'file-1' }, EDITOR);
    expect(r.status).toBe(429);
    expect((await r.json()).error).toMatch(/予算/);
  });

  test('使用額を確かめられないときは 503', async () => {
    mockTrigger.result = { skipped: true, reason: 'budget-unknown' };
    const r = await post('/analyze', { fileId: 'file-1' }, EDITOR);
    expect(r.status).toBe(503);
  });
});

describe('一括解析の流し方', () => {
  test('同時に 3 件までしか走らせず、全件を順に処理する', async () => {
    const { _runBatchInBackground } = require('../routes/video-organization-test');
    let running = 0; let peak = 0; const done = [];
    const trigger = async ({ rowId }) => {
      running += 1; peak = Math.max(peak, running);
      await new Promise(r => setTimeout(r, 5));
      running -= 1; done.push(rowId);
      if (rowId === 'r3') throw new Error('boom');   // 1 件失敗しても残りは続ける
    };
    await _runBatchInBackground(['r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7'], { trigger });
    expect(peak).toBe(3);
    expect(done.sort()).toEqual(['r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7']);
  });
});
