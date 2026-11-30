// 請求書エディタ: GET /invoice-editor/:id が、ディレクション費 / プロデュース費の行に
// 「同じ CR に同じ役割で登録されているほかの人」の表示名（co_assignees）を添える（ADR 046 追補 2026-11-30（2））。
// 知らせるだけなので、行の issues・金額・合計は変わらないことも確かめる。supabase はメモリ上の小さな偽 DB。
process.env.INVOICE_PDF_DRIVE_SYNC = 'off';

const mockDb = {};
function mockBuilder(table) {
  const st = { eq: [], in: [] };
  const rowsOf = () => (mockDb[table] || []);
  const match = (r) => st.eq.every(([k, v]) => r[k] === v) && st.in.every(([k, vs]) => vs.includes(r[k]));
  const run = () => {
    if (mockDb.__failing && mockDb.__failing.has(table) && st.in.length) return { data: null, error: { message: 'boom' } };
    return { data: rowsOf().filter(match).map(r => ({ ...r })), error: null, count: 0 };
  };
  const b = new Proxy({}, {
    get(_t, prop) {
      if (prop === 'then') return (res, rej) => Promise.resolve(run()).then(res, rej);
      if (prop === 'eq') return (k, v) => { st.eq.push([k, v]); return b; };
      if (prop === 'in') return (k, vs) => { st.in.push([k, vs]); return b; };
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
  const pass = (req, res, next) => { req.user = { id: 'u1', role: 'director' }; next(); };
  return {
    requireAuth: pass, requireRole: () => pass, requireLevel: () => pass, requirePermission: () => pass,
    requireAnyPermission: () => pass, requireSuperAdmin: pass, isSuperAdminUser: () => false,
    userHasPermission: async () => false, getEffectiveRole: async () => 'director', getEffectiveRoleCodes: async () => ['director'],
    invalidatePermissionsCache: () => {}, invalidateUserCache: () => {},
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

const creative = (id, assignments, extra = {}) => ({
  id, file_name: `${id}.mp4`, status: '納品', creative_type: 'video_short', final_deadline: null, draft_deadline: null,
  delivered_at: '2026-10-10T03:00:00Z', first_draft_submitted_at: '2026-10-05T03:00:00Z',
  delivered_director_ids: ['u1'], delivered_producer_ids: [], project_id: 'p1', line_id: null, category_id: null,
  projects: { id: 'p1', name: '案件A', director_id: 'u1', producer_id: null, billing_timing: null, clients: { name: 'クライアントA', client_code: 'CA' } },
  creative_assignments: assignments, ...extra,
});
const item = (id, creativeId, costType, extra = {}) => ({
  id, invoice_id: 'inv1', creative_id: creativeId, cost_type: costType, label: 'x', creative_label: `${creativeId}.mp4`, unit: '本',
  unit_price: 1000, quantity: 1, total_amount: 1000, original_unit_price: 1000, price_change_reason: null, manual_reason: null, sort_order: 0, ...extra,
});

beforeEach(() => {
  mockDb.__failing = new Set();
  mockDb.users = [
    { id: 'u1', full_name: 'テスト 太郎', nickname: 'たろ', business_type: 'individual', role: 'director' },
    { id: 'u2', full_name: '山田 花子', nickname: 'はな', role: 'director' },
    { id: 'u3', full_name: '佐藤 次郎', nickname: '', role: 'producer' },
  ];
  mockDb.invoices = [{
    id: 'inv1', invoice_number: 'INV-1', issuer_id: 'u1', status: 'draft', year: 2026, month: 10, notes: null,
    tax_mode: 'exclusive', withholding_enabled: true, subtotal_amount: 0, tax_amount: 0, total_amount: 0,
    withholding_amount: 0, payout_amount: 0, updated_at: 't0', submitted_at: null, rejection_reason: null, invoice_type: null,
  }];
  mockDb.creatives = [
    // c1: ディレクターが 2 人（自分 u1 と u2）
    creative('c1', [{ user_id: 'e1', role: 'editor' }, { user_id: 'u1', role: 'director' }, { user_id: 'u2', role: 'director' }]),
    // c2: ディレクターは自分だけ
    creative('c2', [{ user_id: 'e1', role: 'editor' }, { user_id: 'u1', role: 'director' }]),
    // c3: プロデューサーが 2 人（自分 u1 と u3）
    creative('c3', [{ user_id: 'u1', role: 'producer' }, { user_id: 'u3', role: 'producer' }], { delivered_director_ids: [], projects: { id: 'p1', name: '案件A', director_id: null, producer_id: null, billing_timing: null, clients: { name: 'クライアントA' } } }),
  ];
  mockDb.invoice_items = [
    item('it1', 'c1', 'director_fee', { sort_order: 0 }),
    item('it2', 'c2', 'director_fee', { sort_order: 1 }),
    item('it3', 'c3', 'producer_fee', { sort_order: 2 }),
    item('it4', null, null, { label: '撮影同行', creative_label: null, unit: '式', original_unit_price: null, manual_reason: '直接依頼', sort_order: 3 }),
  ];
});

const get = async () => {
  const r = await fetch(base + '/invoice-editor/inv1');
  return { status: r.status, body: await r.json() };
};
const byId = (body, id) => body.items.find(i => i.id === id);

describe('GET /invoice-editor/:id の co_assignees（同じ役割のほかの人）', () => {
  test('ディレクターが 2 人の CR のディレクション費の行に、相手の表示名が付く', async () => {
    const r = await get();
    expect(r.status).toBe(200);
    expect(byId(r.body, 'it1').co_assignees).toEqual(['はな（山田 花子）']);
  });

  test('自分だけの CR・HFS外の行には付かない（空の配列）', async () => {
    const r = await get();
    expect(byId(r.body, 'it2').co_assignees).toEqual([]);
    expect(byId(r.body, 'it4').co_assignees).toEqual([]);
  });

  test('プロデュース費はプロデューサー同士で見る（ニックネームが無ければ名前だけ）', async () => {
    const r = await get();
    expect(byId(r.body, 'it3').co_assignees).toEqual(['佐藤 次郎']);
  });

  test('知らせるだけ: 行の注意（issues）・金額・合計は、相手がいてもいなくても同じ', async () => {
    const r = await get();
    expect(byId(r.body, 'it1').issues).toEqual(byId(r.body, 'it2').issues);
    expect(byId(r.body, 'it1').amount).toBe(1000);
    expect(r.body.totals.subtotal).toBe(4000);
    expect(r.body.editable).toBe(true);
  });

  test('相手の名前が読めなくても、エディタは開ける（注意書きを出さないだけ）', async () => {
    mockDb.__failing.add('users');
    const r = await get();
    expect(r.status).toBe(200);
    expect(byId(r.body, 'it1').co_assignees).toEqual([]);
    expect(r.body.items).toHaveLength(4);
  });
});
