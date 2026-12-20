// 単価・請求額を、見てよい人にだけ返すこと（ADR 015 B）の結合テスト。
// 画面に出ていなくても、API の返事に入っていれば通信の中身から読めてしまうため、返事そのものを確かめる。
delete process.env.GOOGLE_SERVICE_ACCOUNT_KEY;

const mockDb = { tables: {} };
function mockBuilder(table) {
  const st = { filters: [], patch: null };
  const run = () => {
    const rows = (mockDb.tables[table] || []).filter(r => st.filters.every(f => f(r)));
    if (st.patch) rows.forEach(r => Object.assign(r, st.patch));
    return { data: JSON.parse(JSON.stringify(rows)), error: null, count: rows.length };
  };
  const b = new Proxy({}, {
    get(_t, prop) {
      if (prop === 'then') return (res, rej) => Promise.resolve(run()).then(res, rej);
      if (prop === 'update') return (p) => { st.patch = p; return b; };
      if (prop === 'eq') return (k, v) => { if (!String(k).includes('.')) st.filters.push(r => r[k] === v); return b; };
      if (prop === 'single' || prop === 'maybeSingle') return async () => {
        const r = run(); return { ...r, data: r.data[0] || null };
      };
      return () => b;
    },
  });
  return b;
}
jest.mock('../supabase', () => ({ from: (t) => mockBuilder(t), rpc: async () => ({ data: null, error: null }), storage: { from: () => ({}) } }));

// 既定のシードどおり（migrations/2026-06-27・2026-09-03）
const mockGrants = {
  'project.client_price': ['admin', 'secretary', 'producer'],
  'project.create_edit': ['admin', 'secretary', 'producer'],
  'project.pricing_edit': ['admin', 'secretary', 'producer', 'director'],
  'project.pricing_approve': ['admin'],
};
const mockCan = (codes, key) => (codes || []).some(c => (mockGrants[key] || []).includes(c));
jest.mock('../auth', () => {
  const login = (req) => { req.user = { id: req.headers['x-test-user'], role: req.headers['x-test-role'] }; };
  const gate = (ok) => (req, res, next) => { login(req); return ok(req.user.role) ? next() : res.status(403).json({ error: 'x' }); };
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

// 金額は目印になる値にして、返事の文字列に混ざっていないかで確かめる
const CLIENT = [770001, 770002, 770003, 770004, 770005];
const OTHERS = [880001, 880002, 880003, 880004, 880005, 880006];
const MINE = 990001;

beforeEach(() => {
  const costs = [
    { id: 'c1', line_id: 'l1', role_id: 'r1', user_id: null, unit_price: 880001 },
    { id: 'c2', line_id: 'l1', role_id: 'r1', user_id: 'someone', unit_price: 880002 },
    { id: 'c3', line_id: 'l1', role_id: 'r1', user_id: 'me', unit_price: MINE },
  ];
  const line = {
    id: 'l1', project_id: 'p1', name: 'ショート', client_unit_price: 770001, sort_order: 10,
    pricing_prev_snapshot: { client_unit_price: 770002, costs: [{ unit_price: 880003 }] },
  };
  mockDb.tables = {
    projects: [{ id: 'p1', name: '案件', project_estimate_lines: [{ ...line, project_estimate_line_costs: costs }] }],
    project_estimate_lines: [line],
    project_estimate_line_costs: costs,
    line_payment_installments: [
      { id: 'i1', line_id: 'l1', payee_user_id: 'someone', payment_amount: 880004, client_amount: 770003 },
      { id: 'i2', line_id: 'l1', payee_user_id: 'me', payment_amount: MINE, client_amount: 770003 },
    ],
    project_fixed_items: [
      { id: 'f1', project_id: 'p1', item_type: 'revenue', amount: 770004 },
      { id: 'f2', project_id: 'p1', item_type: 'expense', amount: 880005, paid_to_user_id: 'someone' },
      { id: 'f3', project_id: 'p1', item_type: 'expense', amount: MINE, paid_to_user_id: 'me' },
    ],
    creatives: [{ id: 'cr1', project_id: 'p1', line_id: 'l1', file_name: 'a.mp4', status: '制作中', override_client_amount: 770005, client_fee: 770005 }],
    creative_edit_logs: [
      { id: 'g1', creative_id: 'cr1', field_name: 'rate_override:override_client_amount', new_value: '770005' },
      { id: 'g2', creative_id: 'cr1', field_name: 'rate_override:cost', new_value: '880006' },
      { id: 'g3', creative_id: 'cr1', field_name: 'memo', new_value: 'メモの変更' },
    ],
  };
});

const call = async (role, path, opt = {}) => {
  const r = await fetch(base + path, { ...opt, headers: { 'content-type': 'application/json', 'x-test-user': 'me', 'x-test-role': role } });
  return { status: r.status, text: await r.text() };
};
const has = (text, list) => list.filter(n => text.includes(String(n)));

const READS = [
  '/projects/p1', '/projects/p1/lines', '/projects/p1/lines/l1/costs', '/projects/p1/lines/l1/installments',
  '/projects/p1/fixed-items', '/creatives/cr1', '/creatives/cr1/edit-logs',
];
const all = async (role) => {
  const out = [];
  for (const p of READS) {
    const r = await call(role, p);
    expect([p, r.status]).toEqual([p, 200]);
    out.push(r.text);
  }
  return out.join('\n');
};

describe('読み取り', () => {
  test.each(['editor', 'designer', 'external_director'])('%s には請求額もほかの人の単価も返さない。自分あては返す', async (role) => {
    const t = await all(role);
    expect(has(t, CLIENT)).toEqual([]);
    expect(has(t, OTHERS)).toEqual([]);
    expect(t).toContain(String(MINE));
    expect(t).toContain('メモの変更');
  });
  test('director には支払単価だけ返し、請求額は返さない', async () => {
    const t = await all('director');
    expect(has(t, CLIENT)).toEqual([]);
    expect(has(t, OTHERS)).toEqual(OTHERS);
  });
  test.each(['producer', 'secretary', 'admin'])('%s は今までどおり全部見える', async (role) => {
    const t = await all(role);
    expect(has(t, CLIENT)).toEqual(CLIENT);
    expect(has(t, OTHERS)).toEqual(OTHERS);
  });
});

test('単価の上書きの読み取りは admin だけ', async () => {
  for (const role of ['editor', 'director', 'producer']) {
    expect((await call(role, '/creatives/cr1/rate-overrides')).status).toBe(403);
  }
  expect((await call('admin', '/creatives/cr1/rate-overrides')).status).toBe(200);
});

test('売上の集計は、請求単価を見てよい人だけ', async () => {
  for (const p of ['/dashboard/revenue-summary', '/dashboard/monthly-forecast?year=2026&month=12']) {
    expect((await call('editor', p)).status).toBe(403);
    expect((await call('director', p)).status).toBe(403);
    expect((await call('admin', p)).status).toBe(200);
  }
});

test('director が保存したときの返事にも、請求単価を混ぜない', async () => {
  for (const [method, path, body] of [
    ['PUT', '/projects/p1/lines/l1', { name: '名前だけ変更' }],
    ['PATCH', '/projects/p1/lines/reorder', { ids: ['l1'] }],
  ]) {
    const r = await call('director', path, { method, body: JSON.stringify(body) });
    expect([path, r.status]).toEqual([path, 200]);
    expect(has(r.text, CLIENT)).toEqual([]);
    const p = await call('producer', path, { method, body: JSON.stringify(body) });
    expect(p.text).toContain('770001');
  }
});
