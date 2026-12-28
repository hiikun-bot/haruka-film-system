/** 肩をたたく（ADR 077） */
const fakeDb = require('./helpers/fake-office-db');
const mockUsers = fakeDb.sampleUsers();
const mockDb = fakeDb(mockUsers);
const mockPush = jest.fn(async () => 1);
jest.mock('../supabase', () => ({ from: (t) => mockDb.from(t), rpc: (...a) => mockDb.rpc(...a) }));
jest.mock('../auth', () => ({ requireAuth: (q, r, next) => next(), requireSuperAdmin: (q, r, next) => next(), isSuperAdminUser: () => false }));
jest.mock('../utils/office-push', () => ({ getKeys: async () => ({ public_key: 'k' }), pushTo: (...a) => mockPush(...a) }));
jest.mock('../utils/member-notify', () => ({ notifyMember: jest.fn(async () => ({ ok: true })) }));
const express = require('express');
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
beforeEach(async () => { now += 24 * 3600 * 1000; for (const u of mockUsers) await call(u, '/leave', {}); mockPush.mockClear(); mockPush.mockResolvedValue(1); });
const call = async (who, path, body) => { const r = await fetch(base + path, { method: 'POST', headers: { 'x-me': who.id, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, ...(await r.json()) }; };
const at = (who, more = {}) => call(who, '/sync', { char: '03', x: 0, z: 20, face: 0, after: 0, ...more });
const tap = (who, to) => call(who, '/tap', { to: to.id });

test('画面を見ている人には画面だけに届き、端末へは送らない。ほかの人には見えない', async () => {
  await at(A); await at(B, { x: 1.5 }); await at(C, { x: 2 });
  expect(await tap(A, B)).toMatchObject({ status: 200, sent: 'here' }); expect(mockPush).not.toHaveBeenCalled();
  expect((await at(C)).taps).toEqual([]); expect((await at(B)).taps).toMatchObject([{ from: A.id, late: false }]);
  expect((await at(A)).noticed).toEqual([]); now += 10000; expect((await at(B)).taps).toEqual([]);
});
test('席をはずしている人には端末へ送り、もどってきたら「気づきました」が返る', async () => {
  await at(A); await at(B, { x: 1.5 }); now += 6000; await at(A); await at(B, { x: 1.5, bg: true }); now += 6000; await at(A); await at(B, { x: 1.5, bg: true });
  expect(await tap(A, B)).toMatchObject({ sent: 'push' }); expect(mockPush).toHaveBeenCalledTimes(1);
  expect(mockPush.mock.calls[0][0]).toEqual([B.id]); expect(mockPush.mock.calls[0][1].title).toContain('肩をたたいています');
  now += 20000; expect((await at(B, { x: 1.5, bg: true })).taps).toHaveLength(1); expect((await at(A)).noticed).toEqual([]);   // 見出しで知らせただけでは、気づいたことにしない
  now += 50000; await at(A); expect((await at(B, { x: 1.5 })).taps).toMatchObject([{ from: A.id, late: true }]);
  expect((await at(A)).noticed).toMatchObject([{ to: B.id }]); expect((await at(C)).noticed).toEqual([]);
});
test('離席中の人は、画面が開いていても端末へ送る。目をさますまで「気づきました」は返らない', async () => {
  await at(A); await at(B, { x: 1.5, st: 'rest' }); expect(await tap(A, B)).toMatchObject({ sent: 'push' });
  now += 4000; expect((await at(B, { x: 1.5, st: 'rest' })).taps).toMatchObject([{ from: A.id }]); expect((await at(A)).noticed).toEqual([]);
  expect((await at(B, { x: 1.5 })).taps).toHaveLength(1); expect((await at(A)).noticed).toMatchObject([{ to: B.id }]);
});
test('お知らせを受け取る端末がなければ、そう返す', async () => {
  mockPush.mockResolvedValue(0); await at(A); await at(B, { bg: true }); expect(await tap(A, B)).toMatchObject({ sent: 'tab' });
});
test('夜10時〜朝8時は、席をはずしている人の端末へ送らない', async () => {
  now += 11 * 3600 * 1000; await at(A); await at(B, { bg: true }); expect(await tap(A, B)).toMatchObject({ sent: 'night' }); expect(mockPush).not.toHaveBeenCalled(); now -= 11 * 3600 * 1000;
});
test('続けてはたたけない。3分たてば、もう一度たたける', async () => {
  await at(A); await at(B); expect((await tap(A, B)).status).toBe(200); expect((await tap(A, B)).status).toBe(429);
  now += 3 * 60000 + 1; await at(A); await at(B); expect((await tap(A, B)).status).toBe(200);
});
test('作業中・そっといる人、離れている人、いない人、自分はたたけない', async () => {
  await at(A); expect((await tap(A, B)).status).toBe(409); expect((await tap(A, A)).status).toBe(400); expect((await call(A, '/tap', { to: 'x' })).status).toBe(400);
  for (const st of ['work', 'quiet']) { await at(B, { st }); expect((await tap(A, B)).error).toContain('そっと'); await at(B, { st, bg: true }); expect((await tap(A, B)).status).toBe(409); }
  await at(B, { x: 9 }); expect((await tap(A, B)).error).toContain('近づく'); expect(mockPush).not.toHaveBeenCalled();
});
