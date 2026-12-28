/** 机に毎日ひとつ届く（ADR 079） */
const fs = require('fs'); const path = require('path');
const fakeDb = require('./helpers/fake-office-db');
const mockUsers = fakeDb.sampleUsers();
const mockDb = fakeDb(mockUsers);
let mockBroken = false;
jest.mock('../supabase', () => ({ from: (t) => { if (mockBroken && t === 'office_daily') { const q = { select: () => q, eq: () => q, maybeSingle: () => q, then: (a) => Promise.resolve({ data: null, error: { code: 'PGRST205', message: 'なし' } }).then(a) }; return q; } return mockDb.from(t); }, rpc: (...a) => mockDb.rpc(...a) }));
jest.mock('../auth', () => ({ requireAuth: (q, r, next) => next(), requireSuperAdmin: (q, r, next) => next(), isSuperAdminUser: () => false }));
jest.mock('../utils/office-push', () => ({ getKeys: async () => ({ public_key: 'k' }), pushTo: jest.fn(async () => 1) }));
jest.mock('../utils/member-notify', () => ({ notifyMember: jest.fn(async () => ({ ok: true })) }));
const crypto = require('crypto');
const express = require('express');
const D = require('../utils/office-daily');
const F = require('../utils/office-features');
const [A, B] = mockUsers;

let server; let base; let clock; let now; let dice;
beforeAll(async () => {
  clock = jest.spyOn(Date, 'now').mockImplementation(() => now); now = Date.parse('2026-01-10T12:00:00+09:00');
  const app = express(); app.use(express.json());
  app.use((q, r, next) => { q.user = mockUsers.find((u) => u.id === q.headers['x-me']); next(); });
  app.use('/o', require('../routes/office'));
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); }); base = `http://127.0.0.1:${server.address().port}/o`;
});
afterAll(() => { clock.mockRestore(); return new Promise((r) => { server.close(r); server.closeAllConnections(); }); });
beforeEach(() => { dice = jest.spyOn(crypto, 'randomInt').mockImplementation((n) => n - 1); mockDb.T.office_daily.length = 0; now = Date.parse('2026-01-10T12:00:00+09:00'); });
const call = async (who, p, body) => { const r = await fetch(base + p, { method: body ? 'POST' : 'GET', headers: { 'x-me': who.id, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) }); return { status: r.status, ...(await r.json()) }; };

test('1日1回だけ開けられ、小物と10HFPがもらえる。ほかの人には関係しない', async () => {
  expect(await call(A, '/daily')).toMatchObject({ waiting: true, items: {}, hfp: 0, all: D.ITEMS.length });
  const got = await call(A, '/daily/open', {});
  expect(got).toMatchObject({ status: 200, got: 10, hfp: 10, waiting: false }); expect(got.items).toEqual({ [got.item]: 1 });
  expect((await call(A, '/daily/open', {})).status).toBe(409);
  expect(await call(A, '/daily')).toMatchObject({ waiting: false, hfp: 10 });
  expect(await call(B, '/daily')).toMatchObject({ waiting: true, hfp: 0 });
});
test('同時に押しても、入るのは1つだけ', async () => {
  const r = await Promise.all([1, 2, 3].map(() => call(A, '/daily/open', {})));
  expect(r.map((x) => x.status).sort()).toEqual([200, 409, 409]); expect(mockDb.T.office_daily).toHaveLength(1);
});
test('日本時間の0時に次が届く。何日休んでも減らない', async () => {
  now = Date.parse('2026-01-10T23:59:00+09:00'); await call(A, '/daily/open', {});
  now = Date.parse('2026-01-11T00:01:00+09:00'); expect(await call(A, '/daily')).toMatchObject({ waiting: true, hfp: 10 });
  now = Date.parse('2026-03-01T08:00:00+09:00'); expect(await call(A, '/daily/open', {})).toMatchObject({ hfp: 20 });
});
test('全部そろうまでは、同じ小物が出ない。そろったら2つめに入る', () => {
  const have = {}; for (let i = 0; i < D.ITEMS.length; i++) { const k = D.pickItem(have, (n) => (i * 7) % n); expect(have[k]).toBeUndefined(); have[k] = 1; }
  expect(D.ITEMS).toContain(D.pickItem(have, () => 0)); expect(new Set(D.ITEMS).size).toBe(D.ITEMS.length);
});
test('レア：100のうち10だけ当たり、50HFP。ふつうの24種類とは別に集まる', async () => {
  const hit = Array.from({ length: 100 }, (_, i) => D.draw({}, (n) => (n === 100 ? i : 0))); expect(hit.filter((x) => D.RARES.includes(x.item) && x.hfp === 50)).toHaveLength(10); expect(hit.filter((x) => D.ITEMS.includes(x.item) && x.hfp === 10)).toHaveLength(90);
  dice.mockImplementation(() => 0); const a = await call(A, '/daily/open', {}); expect(a).toMatchObject({ rare: true, got: 50, hfp: 50, all: 24 });
  now += 24 * 3600 * 1000; const b = await call(A, '/daily/open', {}); expect(b).toMatchObject({ rare: true, hfp: 100 }); expect(b.item).not.toBe(a.item);
  dice.mockImplementation((n) => n - 1); now += 24 * 3600 * 1000; expect(await call(A, '/daily/open', {})).toMatchObject({ rare: false, got: 10, hfp: 110 });
});
test('ホームの1行：開けるまで出て、未読の数には足さない。閉じた機能・表が無いときは出さず、未読も止めない', async () => {
  expect(await call(A, '/unread')).toMatchObject({ status: 200, total: 0, daily: true });
  await call(A, '/daily/open', {}); expect((await call(A, '/unread')).daily).toBe(false);
  await F.set('daily', false); expect((await call(B, '/unread')).daily).toBe(false); expect((await call(B, '/daily/open', {})).status).toBe(410); await F.set('daily', true);
  mockBroken = true; const quiet = jest.spyOn(console, 'error').mockImplementation(() => {});
  expect(await call(B, '/unread')).toMatchObject({ status: 200, daily: false }); expect((await call(B, '/daily')).status).toBe(503); quiet.mockRestore(); mockBroken = false;
});
test('画面にある小物と、サーバーの番号がそろっている', () => {
  const src = fs.readFileSync(path.join(__dirname, '../private/office/js/daily.js'), 'utf8');
  expect([...src.matchAll(/^ {4}(\w+): \['/gm)].map((m) => m[1])).toEqual([...D.ITEMS, ...D.RARES]);
});
