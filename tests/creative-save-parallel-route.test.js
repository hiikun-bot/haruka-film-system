// PUT /creatives/:id の保存を速くした（2026-12-16）: 遷移ログ・ラウンド snapshot・担当者の同期を同時に進める。
// 記録される中身が前と同じこと、実際に同時に進むこと、通知は記録が終わってから飛ぶことを確かめる。
delete process.env.GOOGLE_SERVICE_ACCOUNT_KEY;

const mockDb = { tables: {} };
let mockSeq = 0;
const mockClock = { t: 0, log: [] };
function mockBuilder(table) {
  const st = { op: 'select', payload: null, filters: [], limit: null };
  const rowsOf = () => (mockDb.tables[table] || (mockDb.tables[table] = []));
  const match = (r) => st.filters.every(f => f(r));
  const timed = async () => {
    const rec = { table, op: st.op, start: ++mockClock.t };
    mockClock.log.push(rec);
    await new Promise(r => setTimeout(r, 10));
    rec.end = ++mockClock.t;
    if (mockDb.reject && mockDb.reject(table, st.op)) throw new Error('network');
    return run();
  };
  const run = () => {
    // 失敗の注入: mockDb.fail(table, op) が真なら DB エラーを返す（何も書かない）
    if (mockDb.fail && mockDb.fail(table, st.op)) return { data: null, error: { message: mockDb.failMessage || 'boom', code: mockDb.failCode || 'XX000' } };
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
      const gone = rowsOf().filter(match).map(r => r.id);
      mockDb.tables[table] = rowsOf().filter(r => !match(r));
      // creatives(id) ON DELETE CASCADE の再現（担当・ファイル）
      if (table === 'creatives') {
        for (const t of ['creative_assignments', 'creative_files']) {
          mockDb.tables[t] = (mockDb.tables[t] || []).filter(r => !gone.includes(r.creative_id));
        }
      }
      return { data: null, error: null };
    }
    let rows = rowsOf().filter(match).map(r => ({ ...r }));
    if (st.limit != null) rows = rows.slice(0, st.limit);
    return { data: rows, error: null, count: rows.length };
  };
  const b = new Proxy({}, {
    get(_t, prop) {
      if (prop === 'then') return (res, rej) => timed().then(res, rej);
      if (prop === 'select') return () => b;
      if (prop === 'insert') return (p) => { st.op = 'insert'; st.payload = p; return b; };
      if (prop === 'update') return (p) => { st.op = 'update'; st.payload = p; return b; };
      if (prop === 'delete') return () => { st.op = 'delete'; return b; };
      if (prop === 'eq') return (k, v) => { st.filters.push(r => r[k] === v); return b; };
      if (prop === 'in') return (k, vs) => { st.filters.push(r => vs.includes(r[k])); return b; };
      if (prop === 'is') return (k, v) => { st.filters.push(r => (r[k] ?? null) === v); return b; };
      if (prop === 'limit') return (n) => { st.limit = n; return b; };
      if (prop === 'single' || prop === 'maybeSingle') return async () => {
        const r = await timed();
        return { ...r, data: Array.isArray(r.data) ? (r.data[0] || null) : r.data };
      };
      return () => b;
    },
  });
  return b;
}
jest.mock('../notifications', () => ({ notifyCreativeStatusChange: async () => { mockClock.log.push({ table: 'notify', op: 'send', start: ++mockClock.t }); } }));
jest.mock('../supabase', () => ({ from: (t) => mockBuilder(t), rpc: async () => ({ data: null, error: null }), storage: { from: () => ({}) } }));
// ヘッダ x-test-user（ユーザー ID）と x-test-role（実効ロール）でログイン中の人を切り替える
jest.mock('../auth', () => {
  const pass = (req, _res, next) => {
    req.user = { id: req.headers['x-test-user'] || 'u1', role: req.headers['x-test-role'] || 'editor' };
    next();
  };
  return {
    requireAuth: pass, requireRole: () => pass, requireLevel: () => pass, requirePermission: () => pass,
    requireAnyPermission: () => pass, requireSuperAdmin: pass, isSuperAdminUser: () => false,
    userHasPermission: async () => false, getEffectiveRole: (req) => req.user.role,
    getEffectiveRoleCodes: async (req) => [req.user.role],
    invalidatePermissionsCache: () => {}, invalidateUserCache: () => {},
  };
});
// 既定のシード（supabase_schema.sql）どおり: project.delete / project.create_edit は admin・秘書・P 層だけ
jest.mock('../utils/roles', () => {
  const actual = jest.requireActual('../utils/roles');
  const GRANTS = {
    'project.delete': ['admin', 'secretary', 'producer', 'producer_director'],
    'project.create_edit': ['admin', 'secretary', 'producer', 'producer_director'],
  };
  return {
    ...actual,
    roleCodesHavePermission: async (codes, key) => (codes || []).some(c => (GRANTS[key] || []).includes(c)),
  };
});

const express = require('express');
let server; let base;
beforeAll(async () => {
  const app = express(); app.use(express.json());
  app.use('/api', require('../routes/haruka'));
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}/api`;
});
afterAll(() => server && server.close());

const ADMIN = { 'x-test-user': 'adm', 'x-test-role': 'admin' };
const put = (body) => fetch(`${base}/creatives/cr1`, {
  method: 'PUT', headers: { 'Content-Type': 'application/json', ...ADMIN }, body: JSON.stringify(body),
});
const T = (name) => mockDb.tables[name] || [];
const calls = (table, op) => mockClock.log.filter(c => c.table === table && c.op === op);

beforeEach(() => {
  mockClock.t = 0; mockClock.log = []; mockDb.fail = null; mockDb.reject = null;
  mockDb.tables = {
    creatives: [{
      id: 'cr1', file_name: 'CR1', status: 'Dチェック後修正', project_id: 'p1', team_id: null,
      director_comment: '色を直して', director_comment_updated_at: '2026-12-01T00:00:00Z', projects: { director_id: 'dir', producer_id: null },
    }],
    creative_files: [{ id: 'f2', creative_id: 'cr1', version: 2 }],
    creative_assignments: [{ id: 'a1', creative_id: 'cr1', user_id: 'ed', role: 'editor', rank_applied: 'C' }],
    creative_comment_images: [{ id: 'i1', creative_id: 'cr1', source: 'live', source_id: 'live-cr1' }],
    users: [{ id: 'ed', rank: 'B' }, { id: 'dir', rank: 'A' }],
  };
});

const resubmit = { status: 'Dチェック', editor_comment: '直しました', director_user_ids: ['dir'] };

test('再提出: 遷移ログ・添付画像の付け替え・ラウンド snapshot・担当が前と同じ内容で残る', async () => {
  const r = await put(resubmit);
  expect(r.status).toBe(200);
  expect(T('creative_status_transitions')).toHaveLength(1);
  const tr = T('creative_status_transitions')[0];
  expect(tr).toMatchObject({
    from_status: 'Dチェック後修正', to_status: 'Dチェック', changed_by: 'adm', version_at_change: 2,
    director_comment_at_change: '色を直して', editor_comment_at_change: '直しました',
  });
  expect(T('creative_comment_images')[0]).toMatchObject({ source: 'transition', source_id: tr.id });
  expect(T('creative_version_history')).toHaveLength(1);
  expect(T('creative_version_history')[0]).toMatchObject({
    version_num: 2, creative_file_id: 'f2', round_stage: 'd_check', director_comment: '色を直して',
    editor_comment: '直しました', director_commented_at: '2026-12-01T00:00:00Z',
  });
  expect(T('creative_assignments').map(a => [a.user_id, a.role, a.rank_applied])).toEqual([['ed', 'editor', 'C'], ['dir', 'director', 'A']]);
});

test('3 つの記録は同時に進み、通知はすべて終わってから飛ぶ。最新ファイルは 1 回しか読まない', async () => {
  await put(resubmit);
  const log = calls('creative_status_transitions', 'insert')[0];
  const snap = calls('creative_version_history', 'select')[0];
  const asnAfterUpdate = calls('creative_assignments', 'select').find(c => c.start > calls('creatives', 'update')[0].end);
  expect(snap.start).toBeLessThan(log.end);
  expect(asnAfterUpdate.start).toBeLessThan(log.end);
  const notify = mockClock.log.find(c => c.table === 'notify');
  const recorded = [...calls('creative_version_history', 'insert'), ...calls('creative_comment_images', 'update'), ...calls('creative_assignments', 'insert')];
  expect(recorded).toHaveLength(3);
  recorded.forEach(c => expect(c.end).toBeLessThan(notify.start));
  expect(calls('creative_files', 'select').filter(c => c.start < notify.start)).toHaveLength(1);
});

test('遷移ログの記録に失敗しても、保存と snapshot は成功する', async () => {
  mockDb.fail = (table, op) => table === 'creative_status_transitions' && op === 'insert';
  expect((await put(resubmit)).status).toBe(200);
  expect(T('creatives')[0].status).toBe('Dチェック');
  expect(T('creative_version_history')).toHaveLength(1);
});

test('本体の更新に失敗したら 500 で、何も記録しない', async () => {
  mockDb.fail = (table, op) => table === 'creatives' && op === 'update';
  expect((await put(resubmit)).status).toBe(500);
  expect(T('creative_status_transitions')).toHaveLength(0);
  expect(T('creative_version_history')).toHaveLength(0);
});

test('ステータスを変えない保存では、ファイルも履歴も触らない', async () => {
  expect((await put({ editor_comment: 'メモ' })).status).toBe(200);
  expect(calls('creative_files', 'select')).toHaveLength(0);
  expect(T('creative_status_transitions')).toHaveLength(0);
});

test('最新ファイルの読み込みが通信エラーなら、間違った番号の snapshot は残さない（遷移ログは残す）', async () => {
  mockDb.reject = (table) => table === 'creative_files';
  expect((await put(resubmit)).status).toBe(200);
  expect(T('creative_version_history')).toHaveLength(0);
  expect(T('creative_status_transitions')).toHaveLength(1);
  expect(T('creative_status_transitions')[0].version_at_change).toBeNull();
});
