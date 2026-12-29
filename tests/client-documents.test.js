// 🧾 クライアントへの請求書（ADR 068）: 計算・検査・採番と API。supabase はメモリ上の偽 DB。名前はすべて架空
const http = require('http');
const express = require('express');
const C = require('../utils/client-documents');
const S = require('../utils/client-document-stats');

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
    if (st.op === 'upsert') { mockDb.tables[table] = rows().filter(r => r.name !== st.payload.name).concat({ ...st.payload }); return { data: null, error: null }; }
    const hit = rows().filter(r => st.f.every(f => f(r)));
    if (st.op === 'delete') { mockDb.tables[table] = rows().filter(r => !hit.includes(r)); return { data: null, error: null }; }
    if (st.op === 'update') hit.forEach(r => Object.assign(r, st.payload));
    let out = hit.map(r => JSON.parse(JSON.stringify(r)));
    if (st.range) out = out.slice(st.range[0], st.range[1] + 1);
    return { data: out, error: null };
  };
  const b = {
    select: () => b, order: () => b, limit: () => b,
    insert: (p) => { st.op = 'insert'; st.payload = p; return b; }, update: (p) => { st.op = 'update'; st.payload = p; return b; },
    upsert: (p) => { st.op = 'upsert'; st.payload = p; return b; }, delete: () => { st.op = 'delete'; return b; },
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
    for (const p of ['/?year=2026', '/' + a.id, `/${a.id}/pdf`, '/issuers', '/stats?year=2026', '/stats/pdf?year=2026']) expect((await call(p, 'GET', null, 'admin', 'no')).status).toBe(403);
    expect((await call('/', 'POST', doc(), 'admin', 'no')).status).toBe(403);
    expect((await call(`/${a.id}/action`, 'POST', { action: 'archive' }, 'admin', 'no')).status).toBe(403);
    expect((await call('/stats/names', 'PUT', { name: 'A', group_name: 'B' }, 'admin', 'no')).status).toBe(403);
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
  test('PDF: 振込先は、明細が何行でも2ページに割れない', async () => {
    const PDFDocument = require('pdfkit'); const { renderClientDocumentPdf } = require('../utils/client-document-pdf');
    const bank = ['見本銀行 見本支店', '普通 0000000', 'カ）ミホン']; const text = PDFDocument.prototype.text; let at = {}; let page = 0;
    const add = PDFDocument.prototype.addPage;
    PDFDocument.prototype.addPage = function (...a) { page++; return add.apply(this, a); };
    PDFDocument.prototype.text = function (t, ...a) { if (['振込先', ...bank].includes(t)) at[t] = page; return text.call(this, t, ...a); };
    try {
      for (let n = 1; n <= 40; n++) {
        at = {}; page = 0;
        const items = Array.from({ length: n }, (_, i) => ({ name: `品目${i}`, quantity: 1, unit: '式', unit_price: 1000, tax_rate: 10 })); const t = C.computeTotals(items);
        await renderClientDocumentPdf({ kind: 'invoice', number: '20260131-1', client_name: '見本商事', issue_date: '2026-01-31', due_date: '2026-02-28', items, ...t, issuer: { name: '見本', bank_text: bank.join('\n') } });
        expect(Object.keys(at)).toHaveLength(4); expect(new Set(Object.values(at)).size).toBe(1);
      }
    } finally { PDFDocument.prototype.text = text; PDFDocument.prototype.addPage = add; }
  });
});

describe('統計', () => {
  const inv = (o = {}) => ({ issue_date: '2026-03-31', client_name: 'A社', subject: '', issuer: { name: '山田 太郎（個人）' }, source: 'invoy', status: 'issued',
    items: [{ name: '動画編集', quantity: 1, unit_price: 1000 }], subtotal: 1000, tax: 100, withholding: 0, total: 1100, ...o });
  test('品目名を仕事の種類に分ける（取引先名やかっこの中に引っぱられない）', () => {
    const cases = {
      '【A社／動画企画】静止画バナー（新規）': '静止画・デザイン', '【A社】動画クリエイティブ（静止画動画化）': '動画', '【A社】ディレクション費': 'ディレクション', 'LP用バナー': '静止画・デザイン',
      'LP制作（FV・撮影）': 'LP・ホームページ', 'オンラインサポート費用（システム復旧）': 'LINE・サポート', '【成果報酬】Meta広告運用': '広告運用', '【アプリ保守】検定アプリ': 'アプリ・システム', '撮影一式': '撮影',
      '絵コンテ作成・ディレクション等': '動画', '値引き（動画）': '動画', '【YouTube】アプリのお知らせ': '動画', '概要欄ライティング': 'SNS投稿', '前月繰越預り金充当': 'その他', 'お値引き': 'その他',
    };
    for (const [n, k] of Object.entries(cases)) expect([n, S.classify(n, '')]).toEqual([n, k]);
    expect(S.classify('第1話', 'YouTube制作')).toBe('動画');
    expect(S.KINDS).toHaveLength(new Set(S.KINDS).size);
  });
  test('税抜と税込：内税は税を引き、源泉は引く前に戻す', () => {
    expect(S.toRow(inv())).toMatchObject({ month: 3, net: 1000, gross: 1100, party: 'person' });
    expect(S.toRow(inv({ subtotal: 1100, tax: 100, total: 1100 }))).toMatchObject({ net: 1000, gross: 1100 });
    expect(S.toRow(inv({ withholding: 102, total: 998 }))).toMatchObject({ net: 1000, gross: 1100 });
    expect(S.toRow(inv({ issuer: { name: 'サンプル株式会社' } })).party).toBe('corp');
  });
  test('種類の合計は、端数や値引きがあっても書類の額と必ず合う', () => {
    const r = S.toRow(inv({ tax: 90, total: 1000, items: [{ name: '動画', quantity: 1, unit_price: 333 }, { name: 'バナー', quantity: 1, unit_price: 777 }, { name: '撮影', quantity: 1, unit_price: -110 }] }));
    expect(r.parts.reduce((s, p) => s + p.net, 0)).toBe(910); expect(r.parts.reduce((s, p) => s + p.gross, 0)).toBe(1000);
    expect(S.toRow(inv({ items: [] })).parts).toEqual([{ kind: 'その他', net: 1000, gross: 1100 }]);
  });
  test('集計：下書きは別に数え、入金はHFSの分だけ。名前をまとめられる', () => {
    const rows = [inv(), inv({ client_name: 'Ａ社 ', source: 'hfs', status: 'paid' }), inv({ client_name: '旧A社', source: 'hfs', issuer: { name: 'サンプル株式会社' } }), inv({ status: 'draft', issue_date: '2026-12-31' })].map(S.toRow);
    const s = S.aggregate(rows, { names: { 旧A社: 'A社' }, months: 4 });
    expect(s).toMatchObject({ total: 3000, count: 3, average: 750, history: 1, paid: { amount: 1000, count: 1 }, waiting: { amount: 1000, count: 1 }, drafts: { amount: 1000, count: 1 } });
    expect(s.clients.map(c => [c.name, c.amount, c.share])).toEqual([['A社', 3000, 1]]);
    expect(S.aggregate(rows, { drafts: true, tax: 'gross' }).months[11]).toBe(1100);
    expect(S.aggregate(rows, { party: 'corp' }).total).toBe(1000);
    expect(S.aggregate([], {})).toMatchObject({ total: 0, average: 0, clients: [] });
  });
  test('平均の月数とCSV（式として動かさない）', () => {
    expect([S.monthsOf(2025, '2026-04-01'), S.monthsOf(2026, '2026-04-01'), S.monthsOf(2027, '2026-04-01')]).toEqual([12, 4, 0]);
    const csv = S.toCsv(S.aggregate([S.toRow(inv({ client_name: '=1+1,"x"' }))], {}));
    expect(csv.startsWith('\uFEFF区分,名前,1月')).toBe(true); expect(csv).toContain('"\'=1+1,""x"""'); expect(csv).toContain('1000,100.0%');
  });
  test('API：その年と前の年を返し、取り消し分は入れない。PDFも出る', async () => {
    const a = (await call('/', 'POST', doc())).body; const b = (await call('/', 'POST', doc())).body;
    await call('/', 'POST', doc({ issue_date: '2025-05-01' }));
    await call(`/${b.id}/action`, 'POST', { action: 'archive' }); await call(`/${a.id}/action`, 'POST', { action: 'issue' });
    const r = (await call('/stats?year=2026')).body;
    expect(r.rows).toHaveLength(1); expect(r.prev).toHaveLength(1);
    expect(r.rows[0]).toMatchObject({ client: 'サンプル商事', status: 'issued', net: 2010, gross: 2211, party: 'corp' });
    expect((await call('/stats')).status).toBe(400);
    const pdf = await call('/stats/pdf?year=2026&tax=gross&drafts=1');
    expect(pdf.status).toBe(200); expect(pdf.body.slice(0, 5).toString()).toBe('%PDF-');
  });
  test('名前のまとめ：連なっても1社になり、輪にならず、戻せる', async () => {
    const put = (name, group_name) => call('/stats/names', 'PUT', { name, group_name });
    expect((await put('A', 'B')).body).toEqual({ A: 'B' });
    expect((await put('B', 'C')).body).toEqual({ A: 'C', B: 'C' });
    expect((await put('C', 'A')).status).toBe(400); expect((await put('', 'A')).status).toBe(400);
    expect((await put('A', '')).body).toEqual({ B: 'C' });
  });
});
