/** 近くで話す（吹き出し）と部屋のロック（ADR 067） */
const fakeDb = require('./helpers/fake-office-db');
const mockUsers = fakeDb.sampleUsers();
const mockDb = fakeDb(mockUsers);
const mockPush = jest.fn(async () => 1);
jest.mock('../supabase', () => ({ from: (t) => mockDb.from(t), rpc: (...a) => mockDb.rpc(...a) }));
jest.mock('../auth', () => ({ requireAuth: (q, r, next) => next(), requireSuperAdmin: (q, r, next) => next() }));
jest.mock('../utils/office-push', () => ({ getKeys: async () => ({ public_key: 'k' }), pushTo: (...a) => mockPush(...a) }));
const express = require('express');
const T = require('../utils/office-talk');
const [A, B, C] = mockUsers;

let server; let base; let clock; let now;
beforeAll(async () => {
  now = Date.parse('2026-01-10T12:00:00+09:00'); clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
  const app = express(); app.use(express.json());
  app.use((q, r, next) => { q.user = mockUsers.find((u) => u.id === q.headers['x-me']); next(); });
  app.use('/o', require('../routes/office'));
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); }); base = `http://127.0.0.1:${server.address().port}/o`;
});
afterAll(() => { clock.mockRestore(); return new Promise((r) => { server.close(r); server.closeAllConnections(); }); });
beforeEach(async () => { now += 60000; for (const u of mockUsers) await call(u, '/leave', {}); });
const call = async (who, path, body) => {
  const r = await fetch(base + path, { method: body ? 'POST' : 'GET', headers: { 'x-me': who.id, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  await new Promise((x) => setTimeout(x, 10)); return { status: r.status, ...(await r.json()) };
};
const at = (who, x, z) => call(who, '/sync', { char: '03', x, z, face: 0, after: 0 });
const YARD = [-2, 20]; const MEET = [0, -9];
const talk = (x, y, body = 'ひみつの相談') => call(x, '/messages', { to: y.id, body, near: true });

test('近くにいた人には言葉まで、離れた人には何も渡さない', async () => {
  await at(A, ...YARD); await at(B, 0, 20); await at(C, 3, 20);
  expect((await talk(A, B)).near).toBe(true);
  expect((await at(C, 3, 20)).talks).toMatchObject([{ from: A.id, to: B.id, body: 'ひみつの相談' }]);
  expect((await at(B, 0, 20)).talks).toHaveLength(1);
  now += T.SHOW_MS + 1; expect((await at(C, 3, 20)).talks).toEqual([]);
  await at(A, ...YARD); await at(B, 0, 20); await at(C, 20, 20); await talk(A, B);
  expect((await at(C, 0, 20)).talks).toEqual([]);                 // あとから近づいても、前の言葉は届かない
  expect(JSON.stringify(await call(C, `/messages?peer=${A.id}`))).not.toContain('ひみつ');
});
test('ふつうの個別チャットと、離れた相手への言葉は、近くの人にも見えない', async () => {
  await at(A, ...YARD); await at(B, 0, 20); await at(C, 1, 20);
  expect((await call(A, '/messages', { to: B.id, body: 'ひみつ' })).near).toBe(false);
  await at(B, 20, 20); expect((await talk(A, B)).near).toBe(false);
  await call(B, '/leave', {}); expect((await talk(A, B)).near).toBe(false);
  expect(await at(C, 1, 20)).toMatchObject({ talks: [], messages: [] });
});
test('ロック中：中の人だけに言葉が届き、外の近くの人には「話している」ことだけ', async () => {
  await at(A, ...MEET); await at(B, 1, -9); await at(C, 1, -5);
  expect((await call(C, '/lock', { zone: 'meet', on: true })).status).toBe(409);     // 外からはかけられない
  expect((await call(A, '/lock', { zone: 'meet', on: true })).locks).toEqual([{ zone: 'meet', open: true }]);
  await talk(A, B); const c = await at(C, 1, -5);
  expect(c.talks).toMatchObject([{ from: A.id, body: null }]); expect(JSON.stringify(c)).not.toContain('ひみつ');
  expect(c.locks).toEqual([{ zone: 'meet', open: false }]);
  expect(JSON.stringify(await at(C, 1, -9))).not.toContain('ひみつ');                 // むりに入っても見えない
  await talk(A, B); expect(JSON.stringify(await at(C, 1, -9))).not.toContain('ひみつ');
  expect((await call(C, '/lock', { zone: 'meet', on: false })).status).toBe(409);
  expect((await call(B, '/lock', { zone: 'meet', on: false })).locks).toEqual([]);
});
test('ロック：その部屋の会議に呼ばれた人は入れて、言葉も届く', async () => {
  await at(A, ...MEET); await at(B, 1, -9); await at(C, 1, -5); await call(A, '/lock', { zone: 'meet', on: true });
  const id = (await call(A, '/calls', { to: [C.id], zone: 'meet' })).calls[0].id;
  expect((await at(C, 1, -9)).locks).toEqual([{ zone: 'meet', open: true }]);
  await talk(A, B); expect((await at(C, 1, -9)).talks[0].body).toBe('ひみつの相談');
  await call(A, `/calls/${id}`, { answer: 'end' });
});
test('ロック：全員が出たら外れる。画面が隠れただけなら3分は続く', async () => {
  await at(A, ...MEET); await call(A, '/lock', { zone: 'meet', on: true });
  now += T.LOCK_MS - 1000; expect((await at(C, 20, 20)).locks).toHaveLength(1);
  now += 2000; expect((await at(C, 20, 20)).locks).toEqual([]);
  await at(A, ...MEET); await call(A, '/lock', { zone: 'meet', on: true }); expect((await at(A, 0, 20)).locks).toEqual([]);
  await at(A, ...MEET); await call(A, '/lock', { zone: 'meet', on: true }); await call(A, '/leave', {}); expect((await at(C, 20, 20)).locks).toEqual([]);
});
test('形のおかしい入力は断り、長い言葉はまわりに見せない', async () => {
  await at(A, ...MEET); await at(B, 1, -9);
  for (const bad of [{ zone: 'constructor', on: true }, { zone: 'desk', on: true }, { zone: 'meet' }, {}]) expect((await call(A, '/lock', bad)).status).toBe(400);
  expect((await talk(A, B, 'x'.repeat(T.MAX_TALK + 1))).near).toBe(false);
  expect((await call(A, '/messages', { to: null, body: 'x', near: true })).near).toBe(false);
});
