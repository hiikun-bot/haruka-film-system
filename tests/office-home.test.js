/** スマホのホーム画面に追加（ADR 093） */
const fs = require('fs');
const path = require('path');
const fakeDb = require('./helpers/fake-office-db');
const mockUsers = fakeDb.sampleUsers();
const mockDb = fakeDb(mockUsers);
jest.mock('../supabase', () => ({ from: (t) => mockDb.from(t), rpc: (...a) => mockDb.rpc(...a) }));
jest.mock('../auth', () => ({ requireAuth: (q, r, next) => next(), requireSuperAdmin: (q, r, next) => next(), isSuperAdminUser: () => false }));
jest.mock('../utils/member-notify', () => ({ notifyMember: jest.fn() }));
const express = require('express');
const [A, B] = mockUsers;
const DAY = 864e5;

let server; let base; let clock; let now;
beforeAll(async () => {
  now = Date.parse('2026-01-10T12:00:00+09:00'); clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
  const app = express(); app.use(express.json());
  app.use((q, r, next) => { q.user = mockUsers.find((u) => u.id === q.headers['x-me']); next(); });
  app.use('/o', require('../routes/office'));
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); }); base = `http://127.0.0.1:${server.address().port}/o`;
});
afterAll(() => { clock.mockRestore(); return new Promise((r) => { server.close(r); server.closeAllConnections(); }); });
const call = async (who, p, body) => { const r = await fetch(base + p, { method: body ? 'POST' : 'GET', headers: { 'x-me': who.id, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) }); return { status: r.status, ...(await r.json()) }; };

test('アイコンから開くと、その人のその端末の種類だけが「追加ずみ」になる', async () => {
  expect((await call(A, '/home?os=ios')).added).toBe(false);
  expect((await call(A, '/home', { os: 'ios' })).status).toBe(200);
  expect((await call(A, '/home?os=ios')).added).toBe(true);
  expect((await call(A, '/home?os=android')).added).toBe(false);
  expect((await call(B, '/home?os=ios')).added).toBe(false);
  await call(A, '/home', { os: 'android' }); expect((await call(A, '/home?os=ios')).added).toBe(true);
});
test('60日開いていなければ、また案内する。決まった端末以外は断る', async () => {
  now += 59 * DAY; expect((await call(A, '/home?os=ios')).added).toBe(true);
  now += 2 * DAY; expect((await call(A, '/home?os=ios')).added).toBe(false);
  expect((await call(A, '/home?os=pc')).status).toBe(400); expect((await call(A, '/home', { os: '__proto__' })).status).toBe(400);
});
test('オフィスの画面が、アプリとして開く設定を読む', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  const m = JSON.parse(read('public/office-manifest.json'));
  expect(read('private/office/index.html')).toContain('<link rel="manifest" href="/office-manifest.json">');
  expect([m.start_url, m.display]).toEqual(['/office/', 'standalone']);
  for (const i of m.icons) expect(fs.existsSync(path.join(__dirname, '../public', i.src))).toBe(true);
});
