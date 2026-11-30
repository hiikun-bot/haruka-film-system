// routes/payout-prep.js（ADR 058 月末の支払い準備）のルートテスト。auth・DB・データ読み出しはモック。
// CSV（全員 1 ファイル / 1 人 1 ファイルの ZIP）・支払い記録（着金日の検証・確認値の照合・連絡を送らない）・
// 連絡（着金前は送らない）を確かめる。

const mockDb = { calls: [], updateResult: { data: [{ id: 'r10' }], error: null }, insertResult: { data: [{ id: 'new1' }], error: null } };

jest.mock('../supabase', () => {
  const chain = (table, op, payload) => {
    const q = {
      table, op, payload, filters: [],
      eq(c, v) { q.filters.push(['eq', c, v]); return q; },
      neq(c, v) { q.filters.push(['neq', c, v]); return q; },
      in(c, v) { q.filters.push(['in', c, v]); return q; },
      is(c, v) { q.filters.push(['is', c, v]); return q; },
      select() { return q; },
      maybeSingle() { return Promise.resolve({ data: null, error: null }); },
      then(res, rej) {
        mockDb.calls.push({ table: q.table, op: q.op, payload: q.payload, filters: q.filters });
        if (mockDb.nextError) { const e = mockDb.nextError; mockDb.nextError = null; return Promise.resolve({ data: null, error: e }).then(res, rej); }
        const r = q.op === 'insert' ? mockDb.insertResult : mockDb.updateResult;
        return Promise.resolve(r).then(res, rej);
      },
    };
    return q;
  };
  return { from: (t) => ({ update: (p) => chain(t, 'update', p), insert: (p) => chain(t, 'insert', p) }) };
});
jest.mock('../auth', () => ({
  requireAuth: (req, res, next) => {
    const uid = req.get('x-test-user');
    if (!uid) return res.status(401).json({ error: 'not authenticated' });
    req.user = { id: uid };
    next();
  },
  requirePermission: () => (_req, _res, next) => next(),
  requireSuperAdmin: (req, res, next) => (req.get('x-test-super') === '1' ? next() : res.status(403).json({ error: 'forbidden' })),
}));

const mockNotify = jest.fn(async () => ({ ok: true, channel: 'chatwork' }));
jest.mock('../utils/member-notify', () => ({ notifyMember: (...a) => mockNotify(...a) }));

const prep = jest.requireActual('../utils/payout-prep');
const users = [
  { id: 'u1', full_name: '山田 太郎', is_active: true, bank_code: '310', branch_code: '1', account_type: '普通', account_number: '12345', account_holder_kana: 'ヤマダ タロウ' },
  { id: 'u2', full_name: '佐藤 花子', is_active: true, bank_code: null, branch_code: null, account_type: '普通', account_number: '7654321', account_holder_kana: 'サトウ ハナコ' },
];
const invoices = [
  { id: 1, invoice_number: 'A', issuer_id: 'u1', status: 'approved', year: 2026, month: 10, tax_mode: 'exclusive', total_amount: 110000, withholding_amount: 10210, payout_amount: 99790 },
  { id: 2, invoice_number: 'B', issuer_id: 'u1', status: 'approved', year: 2026, month: 9, tax_mode: 'inclusive', total_amount: 5000, payout_amount: null },
  { id: 3, invoice_number: 'C', issuer_id: 'u2', status: 'approved', year: 2026, month: 10, tax_mode: 'inclusive', total_amount: 8000, payout_amount: null },
];
const payoutRecords = [{ id: 'r10', user_id: 'u1', year: 2026, month: 10, status: 'unpaid', memo: null }];

let mockQueue = [];
const mockFixture = { invoices, payoutRecords, users };
jest.mock('../utils/payout-prep-source', () => ({
  todayJst: () => '2026-11-30',
  loadUnpaid: async () => {
    const p = jest.requireActual('../utils/payout-prep');
    const built = p.buildUnpaidRows({
      invoices: JSON.parse(JSON.stringify(mockFixture.invoices)),
      payoutRecords: mockFixture.payoutRecords, users: mockFixture.users,
      todayJst: '2026-11-30', now: new Date('2026-11-30T03:00:00Z').getTime(),
    });
    const ext = mockFixture.external;
    const extRows = ext ? p.buildExternalRows({ payees: ext.payees, payments: ext.payments, todayJst: '2026-11-30', now: new Date('2026-11-30T03:00:00Z').getTime() }) : [];
    return { ...built, today: '2026-11-30', payoutRecords: mockFixture.payoutRecords, transferKanaAvailable: true, external: ext ? { available: true, ...ext, recent: [], rows: extRows } : { available: false } };
  },
  isMissingColumnError: (e) => e && e.code === '42703',
  PAYEE_COLUMNS: '*', PAYMENT_COLUMNS: '*',
  loadNotifyQueue: async () => ({ queue: mockQueue, users: mockFixture.users, today: '2026-11-30' }),
}));

const express = require('express');
let server; let base;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api/haruka/admin/payout-prep', require('../routes/payout-prep'));
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}/api/haruka/admin/payout-prep`;
});
afterAll(() => new Promise((r) => server.close(r)));
beforeEach(() => { mockDb.calls = []; mockNotify.mockClear(); });

const post = (path, body, { superAdmin = true } = {}) => fetch(base + path, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'x-test-user': 'admin1', ...(superAdmin ? { 'x-test-super': '1' } : {}) },
  body: JSON.stringify(body),
});
const get = (path) => fetch(base + path, { headers: { 'x-test-user': 'admin1', 'x-test-super': '1' } });

test('最高管理者以外は 403・未ログインは 401', async () => {
  expect((await post('/csv', { selections: [{ user_id: 'u1' }] }, { superAdmin: false })).status).toBe(403);
  expect((await fetch(base + '/unpaid')).status).toBe(401);
});

test('GET /unpaid: 口座番号の全桁を返さない・口座不備の人は payable=false', async () => {
  const res = await get('/unpaid');
  expect(res.status).toBe(200);
  const text = await res.text();
  expect(text).not.toContain('0012345');
  const data = JSON.parse(text);
  const u1 = data.rows.find(r => r.user_id === 'u1');
  const u2 = data.rows.find(r => r.user_id === 'u2');
  expect(u1.amount).toBe(99790 + 5000);
  expect(u2.payable).toBe(false);
  expect(u2.errors.join()).toMatch(/銀行コード/);
});

test('POST /csv: Shift_JIS・CRLF・ヘッダーなし・件数と合計のヘッダー', async () => {
  const res = await post('/csv', { selections: [{ user_id: 'u1' }] });
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toMatch(/Shift_JIS/i);
  expect(res.headers.get('x-payout-count')).toBe('1');
  expect(res.headers.get('x-payout-total')).toBe('104790');
  const buf = Buffer.from(await res.arrayBuffer());
  const text = require('iconv-lite').decode(buf, 'Shift_JIS');
  expect(text).toBe('0310,001,1,0012345,ﾔﾏﾀﾞ ﾀﾛｳ,104790,,,\r\n');
});

test('POST /csv: 口座不備の人を選ぶと 409（CSV を作らない）', async () => {
  const res = await post('/csv', { selections: [{ user_id: 'u1' }, { user_id: 'u2' }] });
  expect(res.status).toBe(409);
  const data = await res.json();
  expect(data.problems.join()).toMatch(/銀行コード/);
});

test('POST /csv-zip: 1 人 1 ファイルの ZIP', async () => {
  const res = await post('/csv-zip', { selections: [{ user_id: 'u1', months: ['2026-10'] }] });
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toBe('application/zip');
  expect(res.headers.get('x-payout-total')).toBe('99790');
  const buf = Buffer.from(await res.arrayBuffer());
  expect(buf.slice(0, 4)).toEqual(Buffer.from([0x50, 0x4B, 0x03, 0x04])); // PK\x03\x04
});

test('POST /mark-paid: 土日祝の着金日は 400', async () => {
  const res = await post('/mark-paid', { selections: [{ user_id: 'u1' }], paid_date: '2026-12-26', expected_count: 1, expected_total: 104790 });
  expect(res.status).toBe(400);
  expect((await res.json()).error).toMatch(/土日/);
  expect(mockDb.calls).toHaveLength(0);
});

test('POST /mark-paid: 確認した件数・合計と違えば 409（書き込まない）', async () => {
  const res = await post('/mark-paid', { selections: [{ user_id: 'u1' }], paid_date: '2026-12-30', expected_count: 1, expected_total: 1 });
  expect(res.status).toBe(409);
  expect(mockDb.calls).toHaveLength(0);
});

test('POST /mark-paid: 既存行は update・無い月は insert。paid_at=着金日・連絡は送らない', async () => {
  const res = await post('/mark-paid', { selections: [{ user_id: 'u1' }], paid_date: '2026-12-30', memo: '受付 9999', expected_count: 1, expected_total: 104790 });
  expect(res.status).toBe(200);
  const data = await res.json();
  expect(data.ok).toBe(true);
  expect(data.marked[0].months.sort()).toEqual(['2026-09', '2026-10']);
  const upd = mockDb.calls.find(c => c.op === 'update');
  const ins = mockDb.calls.find(c => c.op === 'insert');
  expect(upd.filters).toEqual(expect.arrayContaining([['eq', 'id', 'r10'], ['neq', 'status', 'paid']]));
  expect(upd.payload).toMatchObject({ status: 'paid', paid_at: prep.paidAtIso('2026-12-30'), memo: '受付 9999', paid_via: 'manual' });
  expect(upd.payload.ledger_snapshot).toMatchObject({ amount: 99790, invoice_id: 1, invoice_count: 1 });
  expect(upd.payload).not.toHaveProperty('message_sent_at');
  expect(ins.payload).toMatchObject({ user_id: 'u1', year: 2026, month: 9, invoice_amount: 5000, status: 'paid' });
  expect(mockNotify).not.toHaveBeenCalled();
});

test('POST /notify: 着金日がまだの人には送らない', async () => {
  mockQueue = [{ user_id: 'u1', display_name: '山田 太郎', records: [{ id: 'r10' }], sendable: false, not_landed: true, next_landing_date: '2026-12-30', text: '' }];
  const res = await post('/notify', { user_ids: ['u1'] });
  const data = await res.json();
  expect(data.sent).toHaveLength(0);
  expect(data.failed[0].reason).toMatch(/着金日/);
  expect(mockNotify).not.toHaveBeenCalled();
  expect(mockDb.calls).toHaveLength(0);
});

test('POST /notify: 着金済みの人には 1 人 1 通（先に送信済みを確保）', async () => {
  mockQueue = [{ user_id: 'u1', display_name: '山田 太郎', records: [{ id: 'r10' }], sendable: true, text: '10月分を振り込みました' }];
  const res = await post('/notify', { user_ids: ['u1'] });
  const data = await res.json();
  expect(data.sent).toHaveLength(1);
  expect(mockNotify).toHaveBeenCalledTimes(1);
  expect(mockDb.calls[0].payload).toHaveProperty('message_sent_at');
});


// ---------- ADR 058 Stage 3 ----------
const PAYEE = '11111111-1111-1111-1111-111111111111';
const PM1 = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const USER_UUID = '33333333-3333-3333-3333-333333333333';

describe('外部の支払先・振込用カナ名義', () => {
  beforeAll(() => {
    mockFixture.external = {
      payees: [{ id: PAYEE, name: '株式会社エー', is_active: true, bank_code: '5', branch_code: '12', account_type: '普通', account_number: '1234567', account_holder_kana: 'エー', bank_info_updated_at: '2026-01-01T00:00:00Z' }],
      payments: [{ id: PM1, payee_id: PAYEE, year: 2026, month: 11, title: '撮影補助', amount: 30000, invoice_status: 'received', status: 'unpaid', memo: null }],
    };
  });
  afterAll(() => { delete mockFixture.external; });

  test('GET /unpaid: 外部の行と支払先（口座は下 4 桁）', async () => {
    const res = await get('/unpaid');
    const text = await res.text();
    expect(text).not.toContain('1234567');
    const data = JSON.parse(text);
    expect(data.external.available).toBe(true);
    expect(data.external.rows[0]).toMatchObject({ kind: 'external', amount: 30000, payable: true });
    expect(data.external.payees[0]).toMatchObject({ account_number_last4: '****4567', has_bank: true });
  });

  test('POST /csv: メンバーと外部の支払予定をまとめて 1 ファイル', async () => {
    const res = await post('/csv', { selections: [{ user_id: 'u1', months: ['2026-10'] }], external_payment_ids: [PM1] });
    expect(res.status).toBe(200);
    const text = require('iconv-lite').decode(Buffer.from(await res.arrayBuffer()), 'Shift_JIS');
    expect(text.split('\r\n').filter(Boolean).sort()).toEqual(['0005,012,1,1234567,ｴ-,30000,,,', '0310,001,1,0012345,ﾔﾏﾀﾞ ﾀﾛｳ,99790,,,']);
  });

  test('POST /csv: 外部だけでもよい・形式違いの id は 400', async () => {
    expect((await post('/csv', { external_payment_ids: [PM1] })).status).toBe(200);
    expect((await post('/csv', { external_payment_ids: ['x'] })).status).toBe(400);
  });

  test('POST /mark-paid: 外部の支払予定は external_payments を未払いのときだけ paid に', async () => {
    const res = await post('/mark-paid', { external_payment_ids: [PM1], paid_date: '2026-12-30', memo: '受付 1', expected_count: 1, expected_total: 30000 });
    expect(res.status).toBe(200);
    const c = mockDb.calls.find(x => x.table === 'external_payments');
    expect(c.payload).toMatchObject({ status: 'paid', paid_at: prep.paidAtIso('2026-12-30'), memo: '受付 1' });
    expect(c.filters).toEqual(expect.arrayContaining([['eq', 'id', PM1], ['eq', 'status', 'unpaid']]));
    expect(mockDb.calls.some(x => x.table === 'payout_records')).toBe(false);
  });

  test('PUT /users/:id/transfer-kana: 検証・保存・列が無ければ 503', async () => {
    const put = (body) => fetch(`${base}/users/${USER_UUID}/transfer-kana`, { method: 'PUT', headers: { 'Content-Type': 'application/json', 'x-test-user': 'admin1', 'x-test-super': '1' }, body: JSON.stringify(body) });
    expect((await put({ transfer_holder_kana: '山田商店' })).status).toBe(400);
    const ok = await put({ transfer_holder_kana: 'ヤマダシヨウテン ヤマダ タロウ' });
    expect(ok.status).toBe(200);
    expect((await ok.json()).preview).toBe('ﾔﾏﾀﾞｼﾖｳﾃﾝ ﾔﾏﾀﾞ ﾀﾛｳ');
    expect(mockDb.calls.find(x => x.table === 'users').payload).toEqual({ transfer_holder_kana: 'ヤマダシヨウテン ヤマダ タロウ' });
    mockDb.nextError = { code: '42703', message: 'column users.transfer_holder_kana does not exist' };
    expect((await put({ transfer_holder_kana: 'ヤマダ' })).status).toBe(503);
  });

  test('PATCH /external/payments/:id: 1 件だけ支払済み（土日祝は 400）・取消は未払いのときだけ', async () => {
    const patch = (body) => fetch(`${base}/external/payments/${PM1}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', 'x-test-user': 'admin1', 'x-test-super': '1' }, body: JSON.stringify(body) });
    expect((await patch({ status: 'paid', paid_date: '2026-12-31' })).status).toBe(400);
    expect((await patch({ status: 'cancelled' })).status).toBe(200);
    const c = mockDb.calls.find(x => x.table === 'external_payments');
    expect(c.filters).toEqual(expect.arrayContaining([['eq', 'status', 'unpaid']]));
    mockDb.nextError = { code: '42P01', message: 'relation "external_payments" does not exist' };
    expect((await patch({ status: 'cancelled' })).status).toBe(503);
  });
});
