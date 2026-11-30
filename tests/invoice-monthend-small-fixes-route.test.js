// 2026-11 の月末処理で困った点への小さな改善の結合テスト。supabase はメモリ上の小さな偽 DB。
//   改善2: 発行者の口座に不足（銀行コード・支店コードの未設定など）があれば、提出・一覧・詳細・エディタのレスポンスに
//          bank_warnings（文言の配列）が載る。提出は止めない
//   改善3: POST /invoice-editor/drafts は、同じ発行者・同じ年月の下書きがあれば新しく作らずそれを返す。
//          GET /invoice-editor/candidates は existing_draft で知らせる
process.env.INVOICE_PDF_DRIVE_SYNC = 'off'; // Drive へは行かない

const mockDb = { tables: {}, seq: 0, rpc: null };
function mockBuilder(table) {
  const filters = [];
  let op = 'select'; let payload = null;
  const rows = () => (mockDb.tables[table] || (mockDb.tables[table] = []));
  const match = () => rows().filter(r => filters.every(f => f(r)));
  const run = () => {
    if (op === 'insert') {
      const list = (Array.isArray(payload) ? payload : [payload]).map(r => ({ id: `${table}-new-${++mockDb.seq}`, ...r }));
      rows().push(...list);
      return { data: list.map(r => ({ ...r })), error: null };
    }
    if (op === 'update') { const m = match(); m.forEach(r => Object.assign(r, payload)); return { data: m.map(r => ({ ...r })), error: null }; }
    if (op === 'delete') {
      const m = match();
      mockDb.tables[table] = rows().filter(r => !m.includes(r));
      return { data: m, error: null };
    }
    return { data: match().map(r => ({ ...r })), error: null, count: 0 };
  };
  const b = new Proxy({}, {
    get(_t, prop) {
      if (prop === 'then') return (res, rej) => Promise.resolve(run()).then(res, rej);
      if (prop === 'insert') return (p) => { op = 'insert'; payload = p; return b; };
      if (prop === 'update') return (p) => { op = 'update'; payload = p; return b; };
      if (prop === 'delete') return () => { op = 'delete'; return b; };
      if (prop === 'eq') return (c, v) => { filters.push(r => r[c] === v); return b; };
      if (prop === 'neq') return (c, v) => { filters.push(r => r[c] !== v); return b; };
      if (prop === 'in') return (c, vs) => { filters.push(r => vs.includes(r[c])); return b; };
      if (prop === 'like') return (c, pat) => { const head = String(pat).replace(/%$/, ''); filters.push(r => String(r[c] || '').startsWith(head)); return b; };
      if (prop === 'single' || prop === 'maybeSingle') return async () => {
        const r = run();
        return { ...r, data: Array.isArray(r.data) ? (r.data[0] || null) : r.data };
      };
      return () => b;
    },
  });
  return b;
}
jest.mock('../supabase', () => ({
  from: (t) => mockBuilder(t),
  rpc: async (fn, args) => (mockDb.rpc ? mockDb.rpc(fn, args) : { data: null, error: null }),
  storage: { from: () => ({}) },
}));
jest.mock('../auth', () => {
  const who = (req) => req.headers['x-test-user'] || 'u1';
  const pass = (req, res, next) => { req.user = { id: who(req), role: 'director' }; next(); };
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
  // 一覧（GET /invoices）は requireAuth を通さず req.user を直接見るので、テスト用に先に入れておく
  app.use((req, _res, next) => { req.user = { id: req.headers['x-test-user'] || 'u1', role: 'director' }; next(); });
  app.use('/api', require('../routes/haruka'));
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}/api`;
});
afterAll(() => server && server.close());

const bankOk = { bank_name: 'テスト銀行', bank_code: '0036', branch_name: 'ピアノ支店', branch_code: '201', account_type: '普通', account_number: '1234567', account_holder_kana: 'テスト タロウ' };
// 銀行名・支店名・口座番号はあるが、銀行コード・支店コードが未設定（月末に発覚した実例の形）
const bankNg = { ...bankOk, branch_name: 'ピアノ', bank_code: null, branch_code: null };
const NG_WARNINGS = ['銀行コードが未設定です', '支店コードが未設定です'];

const creative = (id) => ({
  id, file_name: `${id}.mp4`, status: '納品', creative_type: 'video_short', final_deadline: null, draft_deadline: null,
  delivered_at: '2026-10-10T03:00:00Z', first_draft_submitted_at: '2026-10-05T03:00:00Z',
  delivered_director_ids: ['u1'], delivered_producer_ids: [], project_id: 'p1', line_id: null, category_id: null,
  projects: { id: 'p1', name: '案件A', director_id: 'u1', producer_id: null, billing_timing: null, clients: { name: 'クライアントA', client_code: 'CA' } },
  creative_assignments: [{ user_id: 'e1', role: 'editor' }, { user_id: 'u1', role: 'director' }],
});
const invoiceRow = (id, over = {}) => ({
  id, invoice_number: `INV-${id}`, issuer_id: 'u1', status: 'draft', year: 2026, month: 10, notes: null,
  tax_mode: 'exclusive', withholding_enabled: true, subtotal_amount: 0, tax_amount: 0, total_amount: 0,
  withholding_amount: 0, payout_amount: 0, updated_at: '2026-10-20T00:00:00.000Z', submitted_at: null, rejection_reason: null, invoice_type: null,
  ...over,
});

beforeEach(() => {
  mockDb.seq = 0;
  mockDb.rpc = null;
  mockDb.tables = {
    users: [
      { id: 'u1', full_name: 'テスト 太郎', nickname: 'たろ', business_type: 'individual', role: 'director', ...bankNg },
      { id: 'u2', full_name: '山田 花子', nickname: 'はな', business_type: 'individual', role: 'director', ...bankOk },
    ],
    invoices: [],
    invoice_items: [],
    creatives: [creative('c1')],
  };
});

const req = async (method, path, body, user = 'u1') => {
  const r = await fetch(base + path, {
    method, headers: { 'content-type': 'application/json', 'x-test-user': user },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};
const invoices = () => mockDb.tables.invoices;
const createBody = { year: 2026, month: 10, creative_ids: ['c1'] };

describe('改善3: POST /invoice-editor/drafts は同じ月の下書きを増やさない', () => {
  test('下書きが無ければ今までどおり新しく作る（existing は付かない）', async () => {
    const r = await req('POST', '/invoice-editor/drafts', createBody);
    expect(r.status).toBe(200);
    expect(r.body.ok).toBe(true);
    expect(r.body.existing).toBeUndefined();
    expect(invoices()).toHaveLength(1);
    expect(invoices()[0]).toMatchObject({ issuer_id: 'u1', status: 'draft', year: 2026, month: 10, tax_mode: 'exclusive' });
    expect(mockDb.tables.invoice_items.length).toBeGreaterThan(0);
  });

  test('同じ発行者・同じ年月の下書きがあれば、作らずにその下書きを返す', async () => {
    invoices().push(invoiceRow('d1'));
    const r = await req('POST', '/invoice-editor/drafts', createBody);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ ok: true, id: 'd1', invoice_number: 'INV-d1', existing: true });
    expect(invoices()).toHaveLength(1);
    expect(mockDb.tables.invoice_items).toHaveLength(0);
  });

  test('「請求書を作成する」を何度押しても下書きは 1 件のまま（2 回目以降は最初の下書きが返る）', async () => {
    const first = await req('POST', '/invoice-editor/drafts', createBody);
    expect(first.status).toBe(200);
    const itemsAfterFirst = mockDb.tables.invoice_items.length;
    for (let i = 0; i < 3; i++) {
      const again = await req('POST', '/invoice-editor/drafts', createBody);
      expect(again.status).toBe(200);
      expect(again.body.existing).toBe(true);
      expect(again.body.id).toBe(first.body.id);
    }
    expect(invoices()).toHaveLength(1);
    expect(mockDb.tables.invoice_items).toHaveLength(itemsAfterFirst);
  });

  test('下書きが複数残っているとき（過去の残骸）は、いちばん最近さわったものを返す', async () => {
    invoices().push(
      invoiceRow('old', { updated_at: '2026-10-01T00:00:00.000Z' }),
      invoiceRow('new', { updated_at: '2026-10-25T00:00:00.000Z' }),
      invoiceRow('mid', { updated_at: '2026-10-10T00:00:00.000Z' }),
    );
    const r = await req('POST', '/invoice-editor/drafts', createBody);
    expect(r.body).toMatchObject({ existing: true, id: 'new' });
    expect(invoices()).toHaveLength(3);
  });

  test.each([
    ['別の月の下書き', { month: 9 }],
    ['別の年の下書き', { year: 2025 }],
    ['ほかの人の下書き', { issuer_id: 'u2' }],
    ['差し戻し中・ロック解除中（rejected）', { status: 'rejected' }],
    ['提出済み（同じ月の追加請求）', { status: 'submitted' }],
    ['承認済み', { status: 'approved' }],
    ['旧方式（内税）の下書き', { tax_mode: 'inclusive' }],
    ['こちらが発行する側の請求書', { invoice_type: 'client' }],
  ])('%s は「同じ月の下書き」に数えない（新しく作れる）', async (_label, over) => {
    invoices().push(invoiceRow('other', over));
    const r = await req('POST', '/invoice-editor/drafts', createBody);
    expect(r.status).toBe(200);
    expect(r.body.existing).toBeUndefined();
    expect(r.body.id).not.toBe('other');
    expect(invoices()).toHaveLength(2);
  });

  test('入力の検証は従来どおり先に効く（何も選んでいなければ 400）', async () => {
    invoices().push(invoiceRow('d1'));
    const r = await req('POST', '/invoice-editor/drafts', { year: 2026, month: 10, creative_ids: [] });
    expect(r.status).toBe(400);
  });
});

describe('改善3: GET /invoice-editor/candidates の existing_draft', () => {
  test('同じ月の下書きがあれば id と番号を返す（モーダルの上に「下書きを開く」を出すため）', async () => {
    invoices().push(invoiceRow('d1'));
    const r = await req('GET', '/invoice-editor/candidates?year=2026&month=10');
    expect(r.status).toBe(200);
    expect(r.body.existing_draft).toEqual({ id: 'd1', invoice_number: 'INV-d1' });
    expect(Array.isArray(r.body.items)).toBe(true);
  });

  test('無ければ null（差し戻し中だけのときも null）', async () => {
    const none = await req('GET', '/invoice-editor/candidates?year=2026&month=10');
    expect(none.body.existing_draft).toBeNull();
    invoices().push(invoiceRow('rej', { status: 'rejected' }));
    const rej = await req('GET', '/invoice-editor/candidates?year=2026&month=10');
    expect(rej.body.existing_draft).toBeNull();
  });
});

describe('改善2: 口座の不足を早めに知らせる（bank_warnings）', () => {
  const manualItem = (invoiceId) => ({
    id: 'it1', invoice_id: invoiceId, creative_id: null, cost_type: null, label: '撮影同行', creative_label: null, unit: '式',
    unit_price: 1000, quantity: 1, total_amount: 1000, original_unit_price: null, price_change_reason: null, manual_reason: '直接依頼', sort_order: 0,
  });

  test('GET /invoice-editor/:id（エディタ）: 口座が不足している発行者には文言が載る', async () => {
    invoices().push(invoiceRow('d1'));
    mockDb.tables.invoice_items.push(manualItem('d1'));
    const r = await req('GET', '/invoice-editor/d1');
    expect(r.status).toBe(200);
    expect(r.body.bank_warnings).toEqual(NG_WARNINGS);
    expect(r.body.editable).toBe(true);
  });

  test('GET /invoice-editor/:id: 口座がそろっていれば空の配列', async () => {
    invoices().push(invoiceRow('d2', { issuer_id: 'u2' }));
    mockDb.tables.invoice_items.push(manualItem('d2'));
    const r = await req('GET', '/invoice-editor/d2', undefined, 'u2');
    expect(r.status).toBe(200);
    expect(r.body.bank_warnings).toEqual([]);
  });

  test('POST /invoice-editor/:id/submit（新方式の提出）: 提出は成立し、レスポンスに bank_warnings が載る', async () => {
    invoices().push(invoiceRow('d1'));
    mockDb.tables.invoice_items.push(manualItem('d1'));
    const rpcCalls = [];
    mockDb.rpc = async (fn, args) => {
      rpcCalls.push(fn);
      const inv = invoices().find(i => i.id === args.p_invoice_id);
      Object.assign(inv, { status: 'submitted' });
      return { data: { ok: true, invoice: { ...inv } }, error: null };
    };
    const state = (await req('GET', '/invoice-editor/d1')).body;
    const r = await req('POST', '/invoice-editor/d1/submit', {
      expected_total: state.totals.grand_total, expected_payout: state.totals.payout, updated_at: state.invoice.updated_at,
      items: state.items.map(it => ({ id: it.id, unit_price: it.unit_price, quantity: it.quantity })),
    });
    expect(r.status).toBe(200);
    expect(rpcCalls).toHaveLength(1);
    expect(r.body.status).toBe('submitted');
    expect(r.body.bank_warnings).toEqual(NG_WARNINGS);
  });

  test('POST /invoices/:id/submit（旧方式の提出）: 提出は成立し、口座が不足していれば文言が載る', async () => {
    invoices().push(invoiceRow('old1', { tax_mode: 'inclusive', month: 9 }));
    const r = await req('POST', '/invoices/old1/submit');
    expect(r.status).toBe(200);
    expect(r.body.status).toBe('submitted');
    expect(invoices()[0].status).toBe('submitted');
    expect(r.body.bank_warnings).toEqual(NG_WARNINGS);
  });

  test('POST /invoices/:id/submit: 口座がそろっていれば空の配列', async () => {
    invoices().push(invoiceRow('old2', { tax_mode: 'inclusive', month: 9, issuer_id: 'u2' }));
    const r = await req('POST', '/invoices/old2/submit', undefined, 'u2');
    expect(r.status).toBe(200);
    expect(r.body.bank_warnings).toEqual([]);
  });

  test('GET /invoices（一覧）: 行ごとに bank_warnings が付く（口座番号そのものは増やさない）', async () => {
    invoices().push(invoiceRow('a'), invoiceRow('b', { status: 'submitted' }));
    const r = await req('GET', '/invoices?issuer_id=u1');
    expect(r.status).toBe(200);
    expect(r.body).toHaveLength(2);
    for (const inv of r.body) {
      expect(inv.bank_warnings).toEqual(NG_WARNINGS);
      expect(inv.account_number).toBeUndefined();
    }
  });

  test('GET /invoices: 口座がそろっている人の行は空の配列', async () => {
    invoices().push(invoiceRow('c', { issuer_id: 'u2' }));
    const r = await req('GET', '/invoices', undefined, 'u2');
    expect(r.status).toBe(200);
    expect(r.body.map(i => i.bank_warnings)).toEqual([[]]);
  });

  test('GET /invoices/:id（詳細）: issuer の口座から同じ判定を返す', async () => {
    invoices().push(
      invoiceRow('ng', { issuer: { id: 'u1', full_name: 'テスト 太郎', ...bankNg }, invoice_items: [] }),
      invoiceRow('ok', { issuer_id: 'u2', issuer: { id: 'u2', full_name: '山田 花子', ...bankOk }, invoice_items: [] }),
    );
    const ng = await req('GET', '/invoices/ng');
    expect(ng.status).toBe(200);
    expect(ng.body.bank_warnings).toEqual(NG_WARNINGS);
    const ok = await req('GET', '/invoices/ok', undefined, 'u2');
    expect(ok.body.bank_warnings).toEqual([]);
  });
});
