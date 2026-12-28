// 請求書エディタ（ADR 046 追補 2026-12-27）:
//   - D費 / P費 の行・候補一覧・検索に、制作した人の表示名（makers）を添える
//   - 制作物なし（blank: true）で明細 0 行の下書きを作れる
// supabase はメモリ上の小さな偽 DB。
process.env.INVOICE_PDF_DRIVE_SYNC = 'off';

const mockDb = {};
const mockInserted = [];
function mockBuilder(table) {
  const st = { eq: [], in: [], insert: null };
  const rowsOf = () => (mockDb[table] || []);
  const match = (r) => st.eq.every(([k, v]) => r[k] === v) && st.in.every(([k, vs]) => vs.includes(r[k]));
  const run = () => {
    if (st.insert) { mockInserted.push({ table, payload: st.insert }); return { data: { id: 'new1', invoice_number: 'INV-NEW' }, error: null }; }
    if (mockDb.__failing && mockDb.__failing.has(table) && st.in.length) return { data: null, error: { message: 'boom' } };
    return { data: rowsOf().filter(match).map(r => ({ ...r })), error: null, count: 0 };
  };
  const b = new Proxy({}, {
    get(_t, prop) {
      if (prop === 'then') return (res, rej) => Promise.resolve(run()).then(res, rej);
      if (prop === 'insert') return (p) => { st.insert = p; return b; };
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
  mockInserted.length = 0;
  mockDb.users = [
    { id: 'u1', full_name: 'テスト 太郎', nickname: 'たろ', business_type: 'individual', role: 'director' },
    { id: 'u2', full_name: '山田 花子', nickname: 'はな', role: 'director' },
    { id: 'u3', full_name: '佐藤 次郎', nickname: '', role: 'producer' },
    { id: 'e1', full_name: '編集 一郎', nickname: 'いち', role: 'editor' },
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

const call = async (path, body) => {
  const r = await fetch(base + path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : undefined);
  return { status: r.status, body: await r.json() };
};
const byId = (body, id) => body.items.find(i => i.id === id || i.creative_id === id);

describe('制作した人（makers）', () => {
  test('エディタ: D費の行に制作した人・担当なしは空配列・HFS外の行は null', async () => {
    const r = await call('/invoice-editor/inv1');
    expect(r.status).toBe(200);
    expect(byId(r.body, 'it1').makers).toEqual(['いち（編集 一郎）']);
    expect(byId(r.body, 'it3').makers).toEqual([]);
    expect(byId(r.body, 'it4').makers).toBeNull();
  });

  test('エディタ: 制作費の行には付けない', async () => {
    mockDb.invoice_items = [item('it9', 'c1', 'base_fee')];
    const r = await call('/invoice-editor/inv1');
    expect(byId(r.body, 'it9').makers).toBeNull();
  });

  test('候補一覧と検索にも付く', async () => {
    mockDb.invoice_items = [];
    const list = await call('/invoice-editor/candidates?year=2026&month=10');
    expect(list.status).toBe(200);
    expect(byId(list.body, 'c1').makers).toEqual(['いち（編集 一郎）']);
    const found = await call('/invoice-editor/search?q=c1&year=2026&month=10');
    expect(byId(found.body, 'c1').makers).toEqual(['いち（編集 一郎）']);
  });

  test('候補一覧: 自分の制作分のD費だけが残った作品と、HFS外の行で請求済みの作品には unchecked_reason が付く', async () => {
    const inv = { id: 'inv0', status: 'approved', issuer_id: 'u1', year: 2026, month: 10 };
    const billed = { inv, 'inv.issuer_id': 'u1', 'inv.status': 'approved', invoice_id: 'inv0' };
    mockDb.creatives = [
      creative('own-0001', [{ user_id: 'u1', role: 'editor' }]),
      creative('hand-0001', [{ user_id: 'e1', role: 'editor' }]),
      creative('open-0001', [{ user_id: 'e1', role: 'editor' }]),
    ];
    mockDb.invoice_items = [
      item('b1', 'own-0001', 'base_fee', billed),
      item('b2', null, null, { ...billed, creative_label: 'hand-0001 ディレクション費', manual_reason: '一覧に無かった' }),
    ];
    const r = await call('/invoice-editor/candidates?year=2026&month=12');
    expect(r.status).toBe(200);
    expect(byId(r.body, 'own-0001').unchecked_reason).toContain('ご自身が制作');
    expect(byId(r.body, 'hand-0001').unchecked_reason).toContain('10月分');
    expect(byId(r.body, 'open-0001').unchecked_reason).toBe('');
  });

  test('名前が読めないときは null（「担当の登録なし」と誤って出さない）。画面は開ける', async () => {
    mockDb.__failing.add('users');
    const r = await call('/invoice-editor/inv1');
    expect(r.status).toBe(200);
    expect(byId(r.body, 'it1').makers).toBeNull();
  });
});

describe('POST /invoice-editor/drafts の blank（制作物なし）', () => {
  test('blank: true なら明細 0 行の下書きを作る（案件なし・金額 0・明細の書き込みなし）', async () => {
    const r = await call('/invoice-editor/drafts', { year: 2026, month: 12, blank: true });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, id: 'new1', items_count: 0 });
    const inv = mockInserted.filter(x => x.table === 'invoices');
    expect(inv).toHaveLength(1);
    expect(inv[0].payload).toMatchObject({ issuer_id: 'u1', project_id: null, status: 'draft', tax_mode: 'exclusive', subtotal_amount: 0, payout_amount: 0 });
    expect(mockInserted.some(x => x.table === 'invoice_items')).toBe(false);
  });

  test('blank が無い 0 件は、これまでどおり 400', async () => {
    for (const extra of [{}, { blank: 'true' }, { creative_ids: [] }]) {
      const r = await call('/invoice-editor/drafts', { year: 2026, month: 12, ...extra });
      expect(r.status).toBe(400);
    }
    expect(mockInserted).toHaveLength(0);
  });

  test('blank を付けても、選んだものがあればそちらが優先（請求できない CR は 409 のまま）', async () => {
    const r = await call('/invoice-editor/drafts', { year: 2026, month: 12, blank: true, creative_ids: ['zzz'] });
    expect(r.status).toBe(409);
    expect(mockInserted).toHaveLength(0);
  });
});
