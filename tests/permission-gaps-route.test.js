// 権限の確認が抜けていたルート（2026-12-20 修正）の結合テスト。supabase はメモリ上の偽 DB。
//   1) POST /creatives/:id/special-payable … 管理者だけ。承認者はログイン中の本人で記録する
//   2) GET /item-name-master … 既定単価（default_unit_price）は見てよい人にだけ返す
//   3) ファイルのアップロード・取り消し … そのクリエイティブを触ってよい人だけ
//   4) POST /creative-files/:fid/link-premiere … 同じく、触ってよい人だけ
// ID はすべてダミー。
delete process.env.GOOGLE_SERVICE_ACCOUNT_KEY;

const mockDb = { tables: {} };
function mockBuilder(table) {
  const st = { op: 'select', payload: null, filters: [], limit: null };
  const rowsOf = () => (mockDb.tables[table] || (mockDb.tables[table] = []));
  const match = (r) => st.filters.every(f => f(r));
  const run = () => {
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
      if (prop === 'update') return (p) => { st.op = 'update'; st.payload = p; return b; };
      if (prop === 'delete') return () => { st.op = 'delete'; return b; };
      if (prop === 'eq') return (k, v) => { st.filters.push(r => r[k] === v); return b; };
      if (prop === 'in') return (k, vs) => { st.filters.push(r => vs.includes(r[k])); return b; };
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

// 既定のシードどおり（supabase_schema.sql・migrations/2026-06-27）
const mockGrants = {
  'project.client_price': ['admin', 'secretary', 'producer'],
  'project.create_edit': ['admin', 'secretary', 'producer', 'producer_director'],
  'project.delete': ['admin', 'secretary', 'producer', 'producer_director'],
  'master.page': ['admin', 'secretary'],
};
const mockCan = (codes, key) => (codes || []).some(c => (mockGrants[key] || []).includes(c));
// ヘッダ x-test-user（ユーザー ID）と x-test-role（実効ロール）でログイン中の人を切り替える
jest.mock('../auth', () => {
  const login = (req) => { req.user = { id: req.headers['x-test-user'] || 'u1', role: req.headers['x-test-role'] || 'editor' }; };
  const gate = (ok) => (req, res, next) => { login(req); return ok(req.user.role) ? next() : res.status(403).json({ error: '権限がありません' }); };
  return {
    requireAuth: gate(() => true),
    requireRole: (...roles) => gate(r => roles.includes(r)),
    requireLevel: () => gate(() => true),
    requirePermission: (key) => gate(r => mockCan([r], key)),
    requireAnyPermission: (...keys) => gate(r => keys.some(k => mockCan([r], k))),
    requireSuperAdmin: gate(() => true), isSuperAdminUser: () => false,
    userHasPermission: async () => false, getEffectiveRole: (req) => req.user.role,
    getEffectiveRoleCodes: async (req) => [req.user.role],
    invalidatePermissionsCache: () => {}, invalidateUserCache: () => {},
  };
});
jest.mock('../utils/roles', () => ({
  ...jest.requireActual('../utils/roles'),
  roleCodesHavePermission: async (codes, key) => mockCan(codes, key),
}));

const express = require('express');
let server; let base;
beforeAll(async () => {
  const app = express(); app.use(express.json());
  app.use('/api', require('../routes/haruka'));
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}/api`;
});
afterAll(() => server && server.close());

const as = (user, role) => ({ 'x-test-user': user, 'x-test-role': role });
const ADMIN = as('adm', 'admin');
const DIRECTOR = as('dir', 'director');        // 案件 p1 の担当 D
const OTHER_DIRECTOR = as('dir2', 'director'); // 担当外の D
const EDITOR = as('ed', 'editor');             // cr1 の担当編集者
const OUTSIDER = as('ed2', 'editor');          // 担当外の編集者
const TEAM_LEAD = as('lead', 'editor');        // cr3 のチームのリーダー

const PRICE = 770010; // 目印になる値。返事の文字列に混ざっていないかで確かめる
const project = { director_id: 'dir', producer_id: 'prd', sub_director_ids: [], sub_producer_ids: [] };

beforeEach(() => {
  mockDb.tables = {
    creatives: [
      { id: 'cr1', file_name: 'CR1', status: '制作中', project_id: 'p1', team_id: null, projects: project },
      { id: 'cr3', file_name: 'CR3', status: '制作中', project_id: 'p2', team_id: 't1', projects: { director_id: null, producer_id: null, sub_director_ids: [], sub_producer_ids: [] } },
    ],
    creative_assignments: [{ id: 'a1', creative_id: 'cr1', user_id: 'ed', role: 'editor' }],
    creative_files: [{ id: 'f1', creative_id: 'cr1', version: 1, drive_file_id: null, generated_name: 'CR1_v1.mp4' }],
    creative_version_history: [],
    teams: [{ id: 't1', director_id: 'lead', producer_id: null }],
    item_name_master: [
      { id: 'i1', category: 'video', name: 'ショート動画', default_unit: '本', default_unit_price: PRICE, is_active: true, sort_order: 1 },
      { id: 'i2', category: 'design', name: 'バナー', default_unit: '点', default_unit_price: null, is_active: true, sort_order: 2 },
    ],
  };
});

const call = (method, path, headers, body) => fetch(`${base}${path}`, {
  method, headers: { 'Content-Type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined,
});
const cr1 = () => mockDb.tables.creatives.find(c => c.id === 'cr1');

describe('POST /creatives/:id/special-payable（特例請求可能フラグは管理者だけ）', () => {
  test.each([
    ['秘書', as('sec', 'secretary')],
    ['プロデューサー', as('prd', 'producer')],
    ['案件の担当ディレクター', DIRECTOR],
    ['担当の編集者', EDITOR],
    ['担当外の編集者', OUTSIDER],
  ])('%s は 403 で、フラグは立たない', async (_label, who) => {
    const r = await call('POST', '/creatives/cr1/special-payable', who, { reason: '先に請求したい' });
    expect(r.status).toBe(403);
    expect(cr1().special_payable).toBeUndefined();
    expect(cr1().special_payable_reason).toBeUndefined();
  });

  test('管理者は立てられる。承認者は body の approved_by ではなく、ログイン中の本人で記録する', async () => {
    const r = await call('POST', '/creatives/cr1/special-payable', ADMIN, { reason: '  先方都合で前倒し  ', approved_by: 'someone-else' });
    expect(r.status).toBe(200);
    expect(cr1().special_payable).toBe(true);
    expect(cr1().special_payable_reason).toBe('先方都合で前倒し');
    expect(cr1().special_payable_by).toBe('adm');
    expect(typeof cr1().special_payable_at).toBe('string');
  });

  test.each([
    ['理由なし', {}],
    ['空白だけの理由', { reason: '   ' }],
    ['文字列でない理由', { reason: { a: 1 } }],
  ])('管理者でも %s は 400 で、フラグは立たない', async (_label, body) => {
    const r = await call('POST', '/creatives/cr1/special-payable', ADMIN, body);
    expect(r.status).toBe(400);
    expect(cr1().special_payable).toBeUndefined();
  });
});

describe('GET /item-name-master（既定単価は見てよい人にだけ返す）', () => {
  const fetchItems = async (who, query = '') => {
    const r = await call('GET', `/item-name-master${query}`, who);
    expect(r.status).toBe(200);
    const text = await r.text();
    return { text, items: JSON.parse(text) };
  };

  test.each([
    ['管理者', as('adm', 'admin')],
    ['秘書', as('sec', 'secretary')],
    ['プロデューサー', as('prd', 'producer')],
    ['P 兼 D（品目マスターを書き換えられる人）', as('pd', 'producer_director')],
  ])('%s には既定単価を返す', async (_label, who) => {
    const { items } = await fetchItems(who);
    expect(items.find(i => i.id === 'i1').default_unit_price).toBe(PRICE);
  });

  test.each([
    ['ディレクター', as('dir', 'director')],
    ['編集者', as('ed', 'editor')],
    ['デザイナー', as('des', 'designer')],
    ['外部ディレクター', as('ext', 'external_director')],
  ])('%s には既定単価を返さない（品目名・単位はそのまま）', async (_label, who) => {
    const { text, items } = await fetchItems(who);
    expect(text).not.toContain(String(PRICE));
    expect(items).toHaveLength(2);
    for (const it of items) expect(it).not.toHaveProperty('default_unit_price');
    expect(items.find(i => i.id === 'i1')).toMatchObject({ name: 'ショート動画', default_unit: '本', category: 'video' });
  });

  test('キャッシュを挟んでも混ざらない（管理者 → 編集者 → 管理者 の順で同じ一覧を取る）', async () => {
    const q = '?active_only=false';
    expect((await fetchItems(ADMIN, q)).items.find(i => i.id === 'i1').default_unit_price).toBe(PRICE);
    expect((await fetchItems(EDITOR, q)).text).not.toContain(String(PRICE));
    expect((await fetchItems(ADMIN, q)).items.find(i => i.id === 'i1').default_unit_price).toBe(PRICE);
  });

  test('編集者が先に取っても、あとの管理者には既定単価が返る', async () => {
    const q = '?category=video';
    expect((await fetchItems(EDITOR, q)).text).not.toContain(String(PRICE));
    expect((await fetchItems(ADMIN, q)).items.find(i => i.id === 'i1').default_unit_price).toBe(PRICE);
  });
});

describe('ファイルのアップロード・取り消し（そのクリエイティブを触ってよい人だけ）', () => {
  const INIT = { filename: 'CR1_v2.mp4', fileSize: 1024, mimeType: 'video/mp4' };
  const routes = [
    ['POST', '/creatives/cr1/upload', undefined],
    ['POST', '/creatives/cr1/upload-session/init', INIT],
    ['POST', '/creatives/cr1/upload-session/complete', { driveFileId: 'x', version: 2, generated_name: 'CR1_v2.mp4' }],
    ['DELETE', '/creatives/cr1/files/f1', undefined],
  ];

  describe.each([
    ['担当外の編集者', OUTSIDER],
    ['担当外のディレクター', OTHER_DIRECTOR],
  ])('%s', (_label, who) => {
    test.each(routes)('%s %s は 403', async (method, path, body) => {
      const r = await call(method, path, who, body);
      expect(r.status).toBe(403);
      expect((await r.json()).error).toContain('担当に入っていない');
      // 取り消しも通っていない（ファイルの行は残っている）
      expect(mockDb.tables.creative_files.map(f => f.id)).toEqual(['f1']);
    });
  });

  // 通る人は、担当の確認を抜けて各ルートの入力チェックまで進む（403 にならない）
  describe.each([
    ['担当の編集者', EDITOR],
    ['案件の担当ディレクター', DIRECTOR],
    ['管理者', ADMIN],
  ])('%s', (_label, who) => {
    test('アップロード（ファイルなし）は担当の確認を抜けて 400', async () => {
      const r = await call('POST', '/creatives/cr1/upload', who);
      expect(r.status).toBe(400);
      expect((await r.json()).error).toBe('ファイルが選択されていません');
    });
    test('直送の開始（ファイル名なし）は担当の確認を抜けて 400', async () => {
      const r = await call('POST', '/creatives/cr1/upload-session/init', who, { fileSize: 1024 });
      expect(r.status).toBe(400);
      expect((await r.json()).error).toBe('filename が必要です');
    });
    test('直送の完了（driveFileId なし）は担当の確認を抜けて 400', async () => {
      const r = await call('POST', '/creatives/cr1/upload-session/complete', who, { version: 2 });
      expect(r.status).toBe(400);
      expect((await r.json()).error).toBe('driveFileId が必要です');
    });
    test('取り消し（無いファイル）は担当の確認を抜けて 404', async () => {
      const r = await call('DELETE', '/creatives/cr1/files/nope', who);
      expect(r.status).toBe(404);
      expect((await r.json()).error).toBe('対象ファイルが見つかりません');
    });
  });

  test('チームのリーダーは、自分のチームのクリエイティブに通る', async () => {
    const r = await call('POST', '/creatives/cr3/upload-session/init', TEAM_LEAD, { fileSize: 1024 });
    expect(r.status).toBe(400);
    expect((await r.json()).error).toBe('filename が必要です');
  });
  test('チームのリーダーでも、ほかのチーム・案件のクリエイティブには通らない', async () => {
    const r = await call('POST', '/creatives/cr1/upload-session/init', TEAM_LEAD, INIT);
    expect(r.status).toBe(403);
  });
  test('担当の編集者でも、担当していないクリエイティブには通らない', async () => {
    const r = await call('POST', '/creatives/cr3/upload-session/init', EDITOR, INIT);
    expect(r.status).toBe(403);
  });

  test.each(routes)('無いクリエイティブへの %s %s は 404', async (method, path, body) => {
    const r = await call(method, path.replace('cr1', 'nope'), ADMIN, body);
    expect(r.status).toBe(404);
    expect((await r.json()).error).toBe('クリエイティブが見つかりません');
  });
});

describe('POST /creative-files/:fid/link-premiere（Premiere の紐づけも、触ってよい人だけ）', () => {
  const f1 = () => mockDb.tables.creative_files.find(f => f.id === 'f1');
  const LINK = { premiere_project_id: 'ppro-doc-1' };

  test.each([
    ['担当外の編集者', OUTSIDER],
    ['担当外のディレクター', OTHER_DIRECTOR],
  ])('%s は 403 で、書き換わらない', async (_label, who) => {
    const r = await call('POST', '/creative-files/f1/link-premiere', who, LINK);
    expect(r.status).toBe(403);
    expect((await r.json()).error).toContain('担当に入っていない');
    expect(f1().premiere_project_id).toBeUndefined();
  });

  test.each([
    ['担当の編集者', EDITOR],
    ['案件の担当ディレクター', DIRECTOR],
    ['管理者', ADMIN],
  ])('%s は紐づけられる', async (_label, who) => {
    const r = await call('POST', '/creative-files/f1/link-premiere', who, LINK);
    expect(r.status).toBe(200);
    expect(f1().premiere_project_id).toBe('ppro-doc-1');
  });

  test('無いファイルは 404', async () => {
    const r = await call('POST', '/creative-files/nope/link-premiere', ADMIN, LINK);
    expect(r.status).toBe(404);
  });
  test('premiere_project_id が無ければ 400', async () => {
    const r = await call('POST', '/creative-files/f1/link-premiere', EDITOR, {});
    expect(r.status).toBe(400);
    expect(f1().premiere_project_id).toBeUndefined();
  });
});
