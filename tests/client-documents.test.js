// 🧾 クライアントへの請求書（ADR 068）: 計算・検査・採番と API。supabase はメモリ上の偽 DB。名前はすべて架空
const http = require('http');
const express = require('express');
const C = require('../utils/client-documents');

const mockDb = { tables: {}, seq: 0, onInsert: null };
function mockBuilder(table) {
  const st = { op: 'select', payload: null, f: [], range: null };
  const rows = () => (mockDb.tables[table] || (mockDb.tables[table] = []));
  const val = (r, k) => k.split('.').reduce((o, x) => o?.[x], r);
  const run = () => {
    if (st.op === 'insert') {
      if (mockDb.onInsert) { const f = mockDb.onInsert; mockDb.onInsert = null; f(st.payload); }
      const p = st.payload;
      if (table === 'client_documents' && rows().some(r => r.kind === p.kind && r.number === p.number)) return { data: null, error: { code: '23505' } };
      const row = { id: '00000000-0000-4000-8000-' + String(++mockDb.seq).padStart(12, '0'), ...(table === 'client_documents' ? { status: 'draft', source: 'hfs', archived_at: null } : {}), ...p };
      rows().push(row); return { data: [{ ...row }], error: null };
    }
    const hit = rows().filter(r => st.f.every(f => f(r)));
    if (st.op === 'update') hit.forEach(r => Object.assign(r, st.payload));
    let out = hit.map(r => JSON.parse(JSON.stringify(r)));
    if (st.range) out = out.slice(st.range[0], st.range[1] + 1);
    return { data: out, error: null };
  };
  const b = {
    select: () => b, order: () => b, limit: () => b,
    insert: (p) => { st.op = 'insert'; st.payload = p; return b; }, update: (p) => { st.op = 'update'; st.payload = p; return b; },
    eq: (k, v) => { st.f.push(r => val(r, k) === v); return b; }, is: (k, v) => { st.f.push(r => (val(r, k) ?? null) === v); return b; },
    in: (k, v) => { st.f.push(r => v.includes(val(r, k))); return b; }, like: (k, v) => { st.f.push(r => String(val(r, k)).startsWith(v.slice(0, -1))); return b; },
    gte: (k, v) => { st.f.push(r => val(r, k) >= v); return b; }, lte: (k, v) => { st.f.push(r => val(r, k) <= v); return b; },
    range: (a, z) => { st.range = [a, z]; return b; },
    single: async () => { const r = run(); return { ...r, data: r.data && r.data[0] }; }, maybeSingle: async () => { const r = run(); return { ...r, data: (r.data && r.data[0]) || null }; },
    then: (a, z) => Promise.resolve(run()).then(a, z),
  };
  return b;
}
jest.mock('../supabase', () => ({ from: (t) => mockBuilder(t) }));
jest.mock('../auth', () => ({
  requireAuth: (req, res, next) => { if (!req.headers['x-role']) return res.status(401).json({ error: 'login' }); req.user = { id: 'u1' }; next(); },
  requireSuperAdmin: (req, res, next) => (req.headers['x-super'] === 'no' ? res.status(403).json({ error: 'super only' }) : next()),
  requirePermission: (key) => (req, res, next) => (key === 'client_document.manage' && req.headers['x-role'] === 'admin' ? next() : res.status(403).json({ error: 'forbidden' })),
}));

const CR = (n) => '11111111-1111-4111-8111-' + String(n).padStart(12, '0');
let server; let base;
beforeAll((done) => {
  const app = express(); app.use(express.json()); app.use('/d', require('../routes/client-documents'));
  server = http.createServer(app).listen(0, '127.0.0.1', () => { base = `http://127.0.0.1:${server.address().port}/d`; done(); });
});
afterAll((done) => { server.close(done); });
const call = async (path, method = 'GET', body, role = 'admin', sup = 'yes') => {
  const r = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', 'x-super': sup, ...(role ? { 'x-role': role } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: r.headers.get('content-type')?.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()) };
};
let issuer;
const doc = (o = {}) => ({ client_name: 'サンプル商事', honorific: '御中', issuer_id: issuer, subject: '動画', issue_date: '2026-12-27', due_date: '2027-01-31', items: [{ name: '動画', quantity: 2, unit: '本', unit_price: 1005, tax_rate: 10 }], ...o });
beforeEach(async () => {
  mockDb.tables = {}; mockDb.onInsert = null;
  issuer = (await call('/issuers/new', 'PUT', { name: 'サンプル株式会社', bank_text: 'テスト銀行' })).body.id;
});

describe('計算と検査', () => {
  test('税は税率ごとに合計してから1回だけ切り捨てる', () => {
    const items = [1, 2, 3].map(() => ({ quantity: 1, unit_price: 105, tax_rate: 10 }));
    expect(C.computeTotals(items)).toMatchObject({ subtotal: 315, tax: 31, total: 346 });
    expect(C.computeTotals([{ quantity: 1, unit_price: 1000, tax_rate: 8 }, { quantity: 1, unit_price: 500, tax_rate: 0 }, { quantity: 1, unit_price: -100, tax_rate: 10 }])).toMatchObject({ subtotal: 1400, tax: 70, total: 1470 });
    expect(C.amountOf({ quantity: 1.1, unit_price: 3000 })).toBe(3300);
  });
  test('翌月末・年またぎ・うるう年', () => {
    expect(C.nextMonthEnd('2026-12-27')).toBe('2027-01-31');
    expect(C.nextMonthEnd('2028-01-31')).toBe('2028-02-29');
    expect(C.jstToday(new Date('2026-12-26T15:30:00Z'))).toBe('2026-12-27');
  });
  test('番号は最大+1（10以上も数字で比べる）', () => {
    expect(C.nextNumber(['20261227-2', '20261227-10', '20261226-99', '20261227-x'], '2026-12-27')).toBe('20261227-11');
  });
  test('入力の誤りを止め、空の行は捨てる', () => {
    const e = (o) => C.normalizeDocument(doc(o)).error;
    expect(e({ client_name: ' ' })).toMatch('取引先'); expect(e({ issue_date: '2026-02-30' })).toMatch('発行日');
    expect(e({ due_date: '2026-12-01' })).toMatch('支払期限'); expect(e({ items: [{ name: '', unit_price: 5, quantity: 1, tax_rate: 10 }] })).toMatch('品目');
    expect(e({ items: [{ name: 'a', quantity: 2, unit_price: 1, tax_rate: 10, creative_ids: [CR(1)] }] })).toMatch('数量');
    expect(C.normalizeDocument(doc({ items: [{ name: '', quantity: 1, unit_price: 0, tax_rate: 10 }] })).value.items).toEqual([]);
  });
  test('納品は案件×単価でまとめ、請求済みと単価なしは入れない', () => {
    const g = C.groupDeliveries([
      { id: CR(1), project_name: 'A', client_fee: 100 }, { id: CR(2), project_name: 'A', client_fee: 100 }, { id: CR(3), project_name: 'A', client_fee: 200 },
      { id: CR(4), project_name: 'A', client_fee: 100, billed_invoice_number: 'x' }, { id: CR(5), project_name: 'A', client_fee: 0 }], 12);
    expect(g.items.map(i => [i.quantity, i.unit_price])).toEqual([[2, 100], [1, 200]]);
    expect(g).toMatchObject({ billed: 1, noPrice: 1 });
  });
  test('期日超過は期限の翌日から。INVOYの履歴には言わない', () => {
    const d = { kind: 'invoice', source: 'hfs', status: 'issued', due_date: '2026-12-27' };
    expect(C.displayStatus(d, '2026-12-27')).toBe('issued'); expect(C.displayStatus(d, '2026-12-28')).toBe('overdue');
    expect(C.displayStatus({ ...d, source: 'invoy' }, '2026-12-28')).toBe('issued');
  });
});

describe('API', () => {
  test('権限のない人・ログインしていない人は使えない', async () => {
    expect((await call('/?year=2026', 'GET', null, 'editor')).status).toBe(403);
    expect((await call('/', 'POST', doc(), 'director')).status).toBe(403);
    expect((await call('/?year=2026', 'GET', null, null)).status).toBe(401);
  });
  test('ほかの管理者にも、一覧・中身・PDF・請求元のどれも見せない', async () => {
    const a = (await call('/', 'POST', doc())).body;
    for (const p of ['/?year=2026', '/' + a.id, `/${a.id}/pdf`, '/issuers']) expect((await call(p, 'GET', null, 'admin', 'no')).status).toBe(403);
    expect((await call('/', 'POST', doc(), 'admin', 'no')).status).toBe(403);
    expect((await call(`/${a.id}/action`, 'POST', { action: 'archive' }, 'admin', 'no')).status).toBe(403);
  });
  test('作成→発行→入金済み→取り消し。金額はサーバーが計算する', async () => {
    const a = await call('/', 'POST', { ...doc(), total: 1, number: 'x', status: 'paid', source: 'invoy' });
    expect(a.status).toBe(201);
    expect(a.body).toMatchObject({ number: '20261227-1', status: 'draft', source: 'hfs', subtotal: 2010, tax: 201, total: 2211 });
    const id = a.body.id; const act = (action) => call(`/${id}/action`, 'POST', { action });
    expect((await act('paid')).status).toBe(409);
    expect((await act('issue')).body.status).toBe('issued');
    expect((await call('/' + id, 'PUT', doc())).status).toBe(409);
    expect((await act('issue')).status).toBe(409);
    expect((await act('paid')).body.paid_at).toBeTruthy();
    expect((await act('unpaid')).body.paid_at).toBeNull();
    expect((await call('/?year=2026')).body).toHaveLength(1);
    expect((await act('archive')).status).toBe(200);
    expect((await call('/?year=2026')).body).toHaveLength(0);
    expect((await act('paid')).status).toBe(409);
  });
  test('期限・明細・振込先がないと発行できない', async () => {
    for (const o of [{ due_date: '' }, { items: [] }]) {
      const d = (await call('/', 'POST', doc(o))).body;
      expect((await call(`/${d.id}/action`, 'POST', { action: 'issue' })).status).toBe(400);
    }
    issuer = (await call('/issuers/new', 'PUT', { name: '振込先なし' })).body.id;
    const d = (await call('/', 'POST', doc())).body;
    expect((await call(`/${d.id}/action`, 'POST', { action: 'issue' })).status).toBe(400);
  });
  test('番号が同時にぶつかったら取り直す', async () => {
    mockDb.onInsert = (p) => mockDb.tables.client_documents.push({ id: 'other', kind: p.kind, number: p.number });
    expect((await call('/', 'POST', doc())).body.number).toBe('20261227-2');
  });
  test('同じ制作は二重に請求できない（新旧どちらの請求書も見る）。取り消せばまた請求できる', async () => {
    const it = (n) => ({ items: [{ name: 'a', quantity: 1, unit: '本', unit_price: 100, tax_rate: 10, creative_ids: [CR(n)] }] });
    const a = (await call('/', 'POST', doc(it(1)))).body;
    expect((await call('/', 'POST', doc(it(1)))).status).toBe(409);
    expect((await call('/' + a.id, 'PUT', doc(it(1)))).status).toBe(200);
    mockDb.tables.invoice_items = [{ creative_id: CR(2), invoices: { invoice_number: 'OLD-1', invoice_type: 'client' } }, { creative_id: CR(3), invoices: { invoice_number: 'M-1', invoice_type: 'member' } }];
    expect((await call('/', 'POST', doc(it(2)))).body.error).toMatch('OLD-1');
    expect((await call('/', 'POST', doc(it(3)))).status).toBe(201);
    expect((await call('/check-billed', 'POST', { creative_ids: [CR(1), CR(2), CR(9)] })).body).toEqual({ [CR(1)]: a.number, [CR(2)]: 'OLD-1' });
    const copy = (await call(`/${a.id}/action`, 'POST', { action: 'duplicate' })).body;
    expect(copy.items[0].creative_ids).toEqual([]);
    await call(`/${a.id}/action`, 'POST', { action: 'archive' });
    expect((await call('/', 'POST', doc(it(1)))).status).toBe(201);
  });
  test('INVOYの履歴は変えられない（複製はできる）', async () => {
    const a = (await call('/', 'POST', doc())).body;
    Object.assign(mockDb.tables.client_documents[0], { source: 'invoy', status: 'issued' });
    for (const action of ['paid', 'archive', 'issue']) expect((await call(`/${a.id}/action`, 'POST', { action })).status).toBe(409);
    expect((await call('/' + a.id, 'PUT', doc())).status).toBe(409);
    expect((await call(`/${a.id}/action`, 'POST', { action: 'duplicate' })).body).toMatchObject({ source: 'hfs', status: 'draft' });
  });
  test('PDF が返る', async () => {
    const a = (await call('/', 'POST', doc())).body; const r = await call(`/${a.id}/pdf`);
    expect(r.status).toBe(200); expect(r.body.slice(0, 5).toString()).toBe('%PDF-');
    expect((await call('/bad/pdf')).status).toBe(404);
  });
});
