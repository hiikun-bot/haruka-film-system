// 📮 納品ポスト（ADR 071）
const express = require('express');
const fakeDb = require('./helpers/fake-office-db');
const { hideQuiet } = require('../utils/office-post');

const mockUsers = fakeDb.sampleUsers();
const mockDb = fakeDb(mockUsers);
jest.mock('../supabase', () => ({ from: (t) => mockDb.from(t), rpc: (...a) => mockDb.rpc(...a) }));
jest.mock('../auth', () => ({ requireAuth: (q, r, n) => n(), isSuperAdminUser: () => false, requireSuperAdmin: (q, r, n) => n() }));
jest.mock('../utils/office-push', () => ({ getKeys: async () => ({ public_key: 'k' }), pushTo: async () => 0 }));

const app = express();
app.use(express.json());
app.use((q, r, n) => { q.user = mockUsers[Number(q.headers['x-n'] || 0)]; n(); });
app.use('/office', require('../routes/office'));
const [a, b] = mockUsers;
let server; let base;
beforeAll((done) => { server = app.listen(0, '127.0.0.1', () => { base = `http://127.0.0.1:${server.address().port}/office/post`; done(); }); });
afterAll(() => new Promise((r) => { server.close(() => r()); server.closeAllConnections(); }));
const call = async (n, body) => {
  const r = await fetch(base, { method: body ? 'POST' : 'GET', headers: { 'x-n': String(n), 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
};

describe('hideQuiet', () => {
  const works = [{ creative_id: '1', creators: [{ id: a.id }, { id: b.id }] }, { creative_id: '2' }];
  test('選んだ人の名前だけを外し、作品は残す', () => {
    expect(hideQuiet(works, [{ user_id: a.id }])).toEqual([{ creative_id: '1', creators: [{ id: b.id }] }, { creative_id: '2', creators: [] }]);
  });
  test('設定を読めなかったときは、だれの名前も出さない', () => {
    expect(hideQuiet(works, null).every((w) => w.creators.length === 0)).toBe(true);
  });
  test('元のデータは変えない', () => { hideQuiet(works, null); expect(works[0].creators).toHaveLength(2); });
});

describe('/office/post', () => {
  test('はじめは名前を出す。切りかえは本人の分だけで、キャラは変わらない', async () => {
    mockDb.T.office_profiles.push({ user_id: a.id, char_id: '03', char_code: '' }, { user_id: b.id, char_id: '27', char_code: '' });
    expect((await call(0)).body).toEqual({ quiet: false });
    expect((await call(0, { quiet: true })).body).toEqual({ quiet: true });
    expect((await call(0)).body).toEqual({ quiet: true });
    expect((await call(1)).body).toEqual({ quiet: false });
    expect(mockDb.T.office_profiles.find((p) => p.user_id === a.id).char_id).toBe('03');
  });
  test('はい・いいえ以外は受け付けない', async () => {
    expect((await call(0, { quiet: 'yes' })).status).toBe(400);
  });
});
