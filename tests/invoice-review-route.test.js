// 請求書の自動点検つき一覧・一括承認（ADR 058）の結合テスト。supabase はメモリ上の小さな偽 DB。
//   - GET  /admin/invoices/review       : 管理者だけ・提出済みのメンバー請求書だけ・点検結果つき・口座の列は返さない・過去月の残り
//   - POST /admin/invoices/bulk-approve : 管理者だけ・submitted＋金額一致＋点検 ok のものだけ承認・結果は件ごと
//   - POST /invoices/:id/approve        : 共用の承認処理に切り出したあとも従来と同じ応答

process.env.INVOICE_PDF_DRIVE_SYNC = 'off';

const mockDb = { tables: {}, updates: [] };
const mockBank = { bank_code: '0310', branch_code: '101', account_type: '普通', account_number: '1234567', account_holder_kana: 'ヤマダ ハナコ' };
function mockItem(id, invoiceId, over = {}) {
  return { id, invoice_id: invoiceId, creative_id: `cr-${id}`, cost_type: 'base_fee', creative_label: `CR_${id}`, label: `CR_${id}`,
    unit_price: 10000, quantity: 1, total_amount: 10000, original_unit_price: 10000, ...over };
}
// 新方式の請求書（税抜 10,000 → 税込 11,000・源泉 1,021・差引 9,979）
function mockInvoice(id, over = {}) {
  return { id, invoice_number: id.toUpperCase(), issuer_id: 'm1', status: 'submitted', year: 2026, month: 10, invoice_type: 'member',
    tax_mode: 'exclusive', withholding_enabled: true, subtotal_amount: 10000, tax_amount: 1000, total_amount: 11000,
    withholding_amount: 1021, payout_amount: 9979, updated_at: '2026-11-20T01:00:00.000Z', submitted_at: '2026-11-20T01:00:00.000Z', ...over };
}
function mockReset() {
  mockDb.updates = [];
  mockDb.tables = {
    users: [
      { id: 'admin1', full_name: '管理 太郎', nickname: 'かんり', role: 'admin', ...mockBank },
      { id: 'm1', full_name: '山田 花子', nickname: 'はな', role: 'editor', business_type: 'sole_proprietor', avatar_url: 'data:image/png;base64,AAAA', ...mockBank },
      { id: 'm2', full_name: '佐藤 次郎', nickname: '', role: 'editor', business_type: 'sole_proprietor', ...mockBank, bank_code: null },
    ],
    invoices: [
      mockInvoice('ok1'),
      mockInvoice('ok2', { issuer_id: 'm1', month: 9 }),                       // 過去月の残り
      mockInvoice('warn1', { withholding_enabled: false, withholding_amount: 0, payout_amount: 11000 }), // 源泉なし
      mockInvoice('ng1', { total_amount: 99999 }),                              // 検算が合わない
      mockInvoice('bank1', { issuer_id: 'm2' }),                                // 口座 NG
      mockInvoice('dup1'),                                                      // 承認済みの別の請求書と同じ CR
      mockInvoice('app1', { status: 'approved', month: 9 }),
      mockInvoice('draft1', { status: 'draft' }),
      mockInvoice('client1', { invoice_type: 'client', issuer_id: 'admin1' }),
    ],
    invoice_items: [
      mockItem('i-ok1', 'ok1'), mockItem('i-ok2', 'ok2'), mockItem('i-warn1', 'warn1'), mockItem('i-ng1', 'ng1'), mockItem('i-bank1', 'bank1'),
      mockItem('i-dup1', 'dup1', { creative_id: 'cr-shared' }), mockItem('i-app1', 'app1', { creative_id: 'cr-shared' }),
      mockItem('i-draft1', 'draft1'), mockItem('i-client1', 'client1'),
    ],
    system_settings: [],
  };
}
mockReset();

function mockEmbed(table, row) {
  const r = { ...row };
  if (table === 'invoices') {
    r.issuer = mockDb.tables.users.find(u => u.id === row.issuer_id) || null;
    r.invoice_items = mockDb.tables.invoice_items.filter(it => it.invoice_id === row.id).map(it => ({ ...it }));
  }
  if (table === 'invoice_items') r.inv = mockDb.tables.invoices.find(v => v.id === row.invoice_id) || null;
  return r;
}
function mockBuilder(table) {
  const filters = [];
  let op = 'select'; let payload = null; let range = null;
  const get = (r, path) => path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), r);
  const run = () => {
    const rows = mockDb.tables[table] || (mockDb.tables[table] = []);
    const hit = rows.filter(raw => { const r = mockEmbed(table, raw); return filters.every(f => f(r)); });
    if (op === 'update') {
      hit.forEach(r => Object.assign(r, payload));
      mockDb.updates.push({ table, payload, ids: hit.map(r => r.id) });
      return { data: hit.map(r => ({ ...r })), error: null };
    }
    let out = hit.map(r => mockEmbed(table, r));
    if (range) out = out.slice(range[0], range[1] + 1);
    return { data: out, error: null };
  };
  const b = new Proxy({}, {
    get(_t, prop) {
      if (prop === 'then') return (res, rej) => Promise.resolve(run()).then(res, rej);
      if (prop === 'update') return (p) => { op = 'update'; payload = p; return b; };
      if (prop === 'eq') return (c, v) => { filters.push(r => get(r, c) === v); return b; };
      if (prop === 'in') return (c, vs) => { filters.push(r => vs.includes(get(r, c))); return b; };
      // onlyMemberInvoices（invoice_type が NULL か 'client' 以外）
      if (prop === 'or') return (expr) => {
        if (expr !== 'invoice_type.is.null,invoice_type.neq.client') throw new Error(`unexpected or: ${expr}`);
        filters.push(r => r.invoice_type == null || r.invoice_type !== 'client'); return b;
      };
      if (prop === 'range') return (a, z) => { range = [a, z]; return b; };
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
  const who = (req) => req.headers['x-test-user'] || 'm1';
  // VIEW AS（X-View-As）は本物と同じく実効ロールに効く想定: 管理者が editor を見ている間は editor として判定する
  const roleOf = (req) => (who(req) === 'admin1' ? (req.headers['x-view-as'] || 'admin') : 'editor');
  const pass = (req, res, next) => { req.user = { id: who(req), role: who(req) === 'admin1' ? 'admin' : 'editor' }; next(); };
  const level = (min) => (req, res, next) => {
    if (min === 'admin' && roleOf(req) !== 'admin') return res.status(403).json({ error: '権限が不足しています' });
    return pass(req, res, next);
  };
  return {
    requireAuth: pass, requireRole: () => pass, requireLevel: level, requirePermission: () => pass,
    requireAnyPermission: () => pass, requireSuperAdmin: pass, isSuperAdminUser: () => false,
    userHasPermission: async () => false, getEffectiveRole: async (req) => roleOf(req),
    getEffectiveRoleCodes: async (req) => [roleOf(req)],
    invalidatePermissionsCache: () => {}, invalidateUserCache: () => {},
  };
});
jest.mock('../utils/member-notify', () => ({ NOTIFY_USER_COLUMNS: 'id', notifyMember: async () => ({ ok: true }) }));
jest.mock('../notifications', () => ({ buildAppUrl: (p) => `https://app.test/${p}`, notifyAdminMyChat: async () => ({ ok: true }) }));
jest.mock('../utils/notification', () => ({ createNotification: async () => ({ id: 'n1' }), extractMentions: () => [], loadMentionDirectory: async () => [] }));

const express = require('express');
let server; let base;
beforeAll(async () => {
  const app = express(); app.use(express.json());
  app.use('/api', require('../routes/haruka'));
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}/api`;
});
afterAll(() => server && server.close());
beforeEach(() => mockReset());

const call = async (method, path, body, user = 'admin1', headers = {}) => {
  const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', 'x-test-user': user, ...headers }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};
const inv = (id) => mockDb.tables.invoices.find(i => i.id === id);

describe('GET /admin/invoices/review', () => {
  test('管理者以外は 403。管理者でも VIEW AS でほかのロールを見ている間は 403', async () => {
    expect((await call('GET', '/admin/invoices/review', null, 'm1')).status).toBe(403);
    expect((await call('GET', '/admin/invoices/review', null, 'admin1', { 'x-view-as': 'editor' })).status).toBe(403);
  });

  test('提出済みのメンバー請求書だけを、点検結果つきで返す（承認済み・下書き・クライアント宛ては出さない）', async () => {
    const r = await call('GET', '/admin/invoices/review');
    expect(r.status).toBe(200);
    const byId = Object.fromEntries(r.body.invoices.map(v => [v.id, v]));
    expect(Object.keys(byId).sort()).toEqual(['bank1', 'dup1', 'ng1', 'ok1', 'ok2', 'warn1']);
    expect(byId.ok1.review).toEqual({ level: 'ok', findings: [] });
    expect(byId.ok1).toMatchObject({ total_amount: 11000, billed_amount: 11000, payout_amount: 9979, item_count: 1, tax_mode: 'exclusive' });
    expect(byId.warn1.review.level).toBe('warn');
    expect(byId.warn1.review.findings.map(f => f.code)).toEqual(['WITHHOLDING_OFF']);
    expect(byId.ng1.review.findings.map(f => f.code)).toEqual(['TOTAL_MISMATCH']);
    expect(byId.bank1.review.findings.map(f => f.code)).toEqual(['BANK_INFO_NG']);
    expect(byId.dup1.review.level).toBe('ng');
    expect(byId.dup1.review.findings[0]).toMatchObject({ code: 'DUPLICATE_BILLED', item_id: 'i-dup1' });
    expect(r.body.default_max_amount).toBe(30000);
  });

  test('口座の列・base64 の列は画面へ返さない', async () => {
    const r = await call('GET', '/admin/invoices/review');
    const text = JSON.stringify(r.body);
    expect(text).not.toContain('1234567');
    expect(text).not.toContain('account_number');
    expect(text).not.toContain('base64');
    expect(r.body.invoices[0].issuer).toEqual({ id: expect.any(String), full_name: expect.any(String), nickname: expect.any(String) });
  });

  test('year / month で絞れる。月ごとの件数と過去月の残りは絞り込みによらず返す', async () => {
    const r = await call('GET', '/admin/invoices/review?year=2026&month=9');
    expect(r.body.invoices.map(v => v.id)).toEqual(['ok2']);
    expect(r.body.months).toEqual([
      { key: '2026-10', year: 2026, month: 10, count: 5 },
      { key: '2026-09', year: 2026, month: 9, count: 1 },
    ]);
    expect(r.body.stale.count).toBeGreaterThanOrEqual(0);
    expect((await call('GET', '/admin/invoices/review?year=2026&month=13')).status).toBe(400);
  });
});

describe('POST /admin/invoices/bulk-approve', () => {
  const pick = (...ids) => ({ invoices: ids.map(id => ({ id, total_amount: inv(id) ? inv(id).total_amount : 0, updated_at: inv(id) ? inv(id).updated_at : null })) });

  test('管理者以外・VIEW AS 中は 403（何も変わらない）', async () => {
    expect((await call('POST', '/admin/invoices/bulk-approve', pick('ok1'), 'm1')).status).toBe(403);
    expect((await call('POST', '/admin/invoices/bulk-approve', pick('ok1'), 'admin1', { 'x-view-as': 'producer' })).status).toBe(403);
    expect(inv('ok1').status).toBe('submitted');
  });

  test('点検が ok のものだけ承認する。個別の承認と同じ列を書く', async () => {
    const r = await call('POST', '/admin/invoices/bulk-approve', pick('ok1', 'ok2'));
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ approved_count: 2, skipped_count: 0 });
    expect(r.body.results.map(x => [x.id, x.ok])).toEqual([['ok1', true], ['ok2', true]]);
    for (const id of ['ok1', 'ok2']) {
      expect(inv(id).status).toBe('approved');
      expect(inv(id).approved_by).toBe('admin1');
      expect(inv(id).approved_at).toBeTruthy();
      expect(inv(id).total_amount).toBe(11000); // 金額には触らない
    }
    expect(Object.keys(mockDb.updates[0].payload).sort()).toEqual(['approved_at', 'approved_by', 'status', 'updated_at']);
  });

  test('ng・warn はサーバーでも承認しない（理由を件ごとに返す）。ok のものは一緒に送っても承認される', async () => {
    const r = await call('POST', '/admin/invoices/bulk-approve', pick('ng1', 'warn1', 'bank1', 'dup1', 'ok1'));
    const byId = Object.fromEntries(r.body.results.map(x => [x.id, x]));
    expect(byId.ng1).toMatchObject({ ok: false, code: 'REVIEW_NG' });
    expect(byId.ng1.error).toContain('検算が合いません');
    expect(byId.warn1).toMatchObject({ ok: false, code: 'REVIEW_WARN' });
    expect(byId.bank1).toMatchObject({ ok: false, code: 'REVIEW_NG' });
    expect(byId.dup1).toMatchObject({ ok: false, code: 'REVIEW_NG' });
    expect(byId.ok1.ok).toBe(true);
    expect(r.body).toMatchObject({ approved_count: 1, skipped_count: 4 });
    for (const id of ['ng1', 'warn1', 'bank1', 'dup1']) expect(inv(id).status).toBe('submitted');
  });

  test('一覧を開いたあとに金額が変わっていたら承認しない', async () => {
    const body = pick('ok1');
    inv('ok1').total_amount = 22000; inv('ok1').subtotal_amount = 20000; // 別の画面で直された
    const r = await call('POST', '/admin/invoices/bulk-approve', body);
    expect(r.body.results[0]).toMatchObject({ id: 'ok1', ok: false, code: 'AMOUNT_CHANGED' });
    expect(inv('ok1').status).toBe('submitted');
  });

  test('金額が同じでも、出し直されて updated_at が変わっていたら承認しない', async () => {
    const body = pick('ok1');
    inv('ok1').updated_at = '2026-11-25T05:00:00.000Z';
    const r = await call('POST', '/admin/invoices/bulk-approve', body);
    expect(r.body.results[0]).toMatchObject({ ok: false, code: 'AMOUNT_CHANGED' });
  });

  test('提出済みでなくなったもの・クライアント宛て・存在しない ID は承認しない', async () => {
    const body = { invoices: [{ id: 'app1', total_amount: 11000 }, { id: 'draft1', total_amount: 11000 }, { id: 'client1', total_amount: 11000 }, { id: 'nope', total_amount: 1 }] };
    const r = await call('POST', '/admin/invoices/bulk-approve', body);
    expect(r.body.results.map(x => x.code)).toEqual(['NOT_SUBMITTED', 'NOT_SUBMITTED', 'NOT_SUBMITTED', 'NOT_SUBMITTED']);
    expect(inv('draft1').status).toBe('draft');
    expect(inv('client1').status).toBe('submitted');
    expect(mockDb.updates).toHaveLength(0);
  });

  test('同じ ID を 2 回送っても 1 回だけ。空・金額なし・201 件以上は 400', async () => {
    const r = await call('POST', '/admin/invoices/bulk-approve', { invoices: [{ id: 'ok1', total_amount: 11000 }, { id: 'ok1', total_amount: 11000 }] });
    expect(r.body.results).toHaveLength(1);
    expect((await call('POST', '/admin/invoices/bulk-approve', { invoices: [] })).status).toBe(400);
    expect((await call('POST', '/admin/invoices/bulk-approve', { invoices: [{ id: 'ok2' }] })).status).toBe(400);
    expect((await call('POST', '/admin/invoices/bulk-approve', { invoices: Array.from({ length: 201 }, (_, i) => ({ id: `x${i}`, total_amount: 1 })) })).status).toBe(400);
    expect(inv('ok2').status).toBe('submitted');
  });
});

describe('POST /invoices/:id/approve（共用の承認処理に切り出したあとも従来と同じ）', () => {
  test('提出済みを承認して請求書の行を返す。⚠ や ✕ のものも個別には承認できる', async () => {
    const r = await call('POST', '/invoices/ng1/approve');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ id: 'ng1', status: 'approved', approved_by: 'admin1' });
    expect(inv('ng1').status).toBe('approved');
  });

  test('提出済みでなければ 409 NOT_SUBMITTED、無ければ 404、管理者以外は 403', async () => {
    const a = await call('POST', '/invoices/app1/approve');
    expect(a.status).toBe(409);
    expect(a.body).toEqual({ error: '提出済みの請求書だけ承認できます。画面を更新してください', code: 'NOT_SUBMITTED' });
    const n = await call('POST', '/invoices/nope/approve');
    expect(n.status).toBe(404);
    expect(n.body).toEqual({ error: '請求書が見つかりません' });
    expect((await call('POST', '/invoices/ok1/approve', null, 'm1')).status).toBe(403);
    expect(inv('ok1').status).toBe('submitted');
  });
});
