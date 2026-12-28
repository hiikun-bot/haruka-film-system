/** バーチャルオフィスのチャット・在室・お知らせ（ADR 065） */
const fakeDb = require('./helpers/fake-office-db');
const mockUsers = fakeDb.sampleUsers();
const mockDb = fakeDb(mockUsers);
const mockPush = jest.fn(async () => 1);
jest.mock('../supabase', () => ({ from: (t) => mockDb.from(t), rpc: (...a) => mockDb.rpc(...a) }));
jest.mock('../auth', () => ({ requireAuth: (q, r, next) => next(), requireSuperAdmin: (q, r, next) => next(), isSuperAdminUser: (u) => u.email === 'boss@example.com' }));
jest.mock('../utils/office-push', () => ({ getKeys: async () => ({ public_key: 'k' }), pushTo: (...a) => mockPush(...a) }));
const express = require('express');
const U = require('../utils/office');
const [A, B, C] = mockUsers;

let server; let base; let clock;
beforeAll(async () => {
  clock = jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-01-10T12:00:00+09:00'));
  const app = express(); app.use(express.json());
  app.use((q, r, next) => { q.user = mockUsers.find((u) => u.id === q.headers['x-me']); next(); });
  app.use('/o', require('../routes/office'));
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); }); base = `http://127.0.0.1:${server.address().port}/o`;
});
afterAll(() => { clock.mockRestore(); return new Promise((r) => { server.close(r); server.closeAllConnections(); }); });
beforeEach(() => mockPush.mockClear());
const call = async (who, path, body) => {
  const r = await fetch(base + path, { method: body ? 'POST' : 'GET', headers: { 'x-me': who.id, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  await new Promise((x) => setTimeout(x, 15)); return { status: r.status, ...(await r.json()) };
};
const pos = { char: '03', x: 1, z: 2, face: 0 };

test('前に選んだキャラを覚えていて、だれが使っているかも分かる。お願いの届け先に、メールや役割は出さない', async () => {
  Object.assign(A, { role: 'admin', email: 'boss@example.com' }); expect((await call(C, '/state')).members.every((m) => m.char === null)).toBe(true);
  mockDb.T.office_profiles.push({ user_id: B.id, char_id: '12', char_code: '' }); const s = await call(C, '/state');
  expect(s.members.find((m) => m.id === B.id).char).toBe('12'); expect(s.members.find((m) => m.id === C.id).char).toBeNull();
  expect(s.helper).toEqual({ id: A.id, name: 'たろう' }); expect(JSON.stringify(s)).not.toContain('boss@'); expect((await call(A, '/state')).helper).toBeNull();
  mockDb.T.office_profiles.length = 0; delete A.role; delete A.email;
});
test('入室のお知らせは1人1日1回。本人と、もう中にいる人には送らない', async () => {
  await call(A, '/enter', pos); expect(mockPush).toHaveBeenCalledTimes(1);
  expect(mockPush.mock.calls[0][0].sort()).toEqual([B.id, C.id].sort());
  expect(mockPush.mock.calls[0][1].title).toBe('たろうさんがオフィスに来ました');
  await call(A, '/enter', pos); expect(mockPush).toHaveBeenCalledTimes(1);
  await call(B, '/enter', pos); expect(mockPush.mock.calls[1][0]).toEqual([C.id]);
  expect(mockPush.mock.calls[1][1].title).toBe('見本さんがオフィスに来ました');
});
test('「そっと入る」人が来たことは知らせない。同じ日に普通に入り直すと知らせる', async () => {
  clock.mockReturnValue(Date.parse('2026-01-11T12:00:00+09:00')); await call(A, '/enter', { ...pos, st: 'quiet' }); expect(mockPush).not.toHaveBeenCalled();
  await call(A, '/enter', { ...pos, st: 'open' }); expect(mockPush).toHaveBeenCalledTimes(1);
});
test('夜は入室のお知らせを出さない', async () => {
  clock.mockReturnValue(Date.parse('2026-01-11T23:00:00+09:00')); await call(A, '/enter', pos); expect(mockPush).not.toHaveBeenCalled();
  clock.mockReturnValue(Date.parse('2026-01-12T07:59:00+09:00')); await call(A, '/enter', pos); expect(mockPush).not.toHaveBeenCalled();
  clock.mockReturnValue(Date.parse('2026-01-12T12:00:00+09:00'));
});
test('個別チャットは当人どうしだけ。ほかの人には、一覧でも同期でも出ない', async () => {
  const m = await call(A, '/messages', { to: C.id, body: '相談です' }); expect(m.status).toBe(200);
  expect(mockPush.mock.calls[0][0]).toEqual([C.id]); expect(JSON.stringify(mockPush.mock.calls[0][1])).not.toContain('相談です');
  expect((await call(C, `/messages?peer=${A.id}`)).messages.map((x) => x.body)).toEqual(['相談です']);
  expect((await call(B, `/messages?peer=${A.id}`)).messages).toEqual([]); expect((await call(B, `/messages?peer=${C.id}`)).messages).toEqual([]);
  expect((await call(B, '/sync', { ...pos, after: 0 })).messages).toEqual([]);
  expect((await call(C, '/sync', { ...pos, after: 0 })).messages).toHaveLength(1);
});
test('未読は読むと消える。古い番号では戻らない', async () => {
  expect((await call(C, '/unread')).total).toBe(1); const id = mockDb.T.office_messages.at(-1).id;
  await call(C, '/read', { peer: A.id, id }); expect((await call(C, '/unread')).total).toBe(0);
  await call(C, '/read', { peer: A.id, id: 0 }); expect((await call(C, '/unread')).total).toBe(0);
});
test('全体チャットは全員に届き、在室の人は位置つきで見える', async () => {
  await call(B, '/messages', { to: null, body: 'おはよう' });
  const r = await call(A, '/sync', { ...pos, after: 0 }); expect(r.messages.map((x) => x.body)).toContain('おはよう');
  expect(r.online.find((o) => o.id === B.id)).toMatchObject({ char: '03', x: 1, z: 2 }); expect(r.online.some((o) => o.id === A.id)).toBe(false);
  await call(B, '/leave', {}); expect((await call(A, '/sync', { ...pos, after: 0 })).online.some((o) => o.id === B.id)).toBe(false);
});
test('空・長すぎ・自分あて・いない相手・連投は断る', async () => {
  for (const b of [{ body: '  ' }, { body: 'あ'.repeat(2001) }, { to: B.id, body: 'x' }, { to: 'x),id.gt.0', body: 'x' }]) expect((await call(B, '/messages', b)).status).toBe(400);
  expect((await call(A, '/messages?peer=x),id.gt.0')).status).toBe(400);
  expect((await call(A, '/messages', { to: '00000000-0000-4000-8000-000000000000', body: 'x' })).status).toBe(404);
  let last; for (let i = 0; i < 25; i++) last = await call(C, '/messages', { to: null, body: 'x' }); expect(last.status).toBe(429);
});
test('お知らせの送り先は、ブラウザ各社のサーバーだけ', () => {
  const keys = { p256dh: 'A'.repeat(87), auth: 'B'.repeat(22) };
  for (const e of ['https://fcm.googleapis.com/fcm/send/x', 'https://web.push.apple.com/x']) expect(U.cleanSubscription({ endpoint: e, keys })).toBeTruthy();
  for (const e of ['http://fcm.googleapis.com/x', 'https://127.0.0.1/x', 'https://fcm.googleapis.com.example.com/x', 'https://u:p@web.push.apple.com/x']) expect(U.cleanSubscription({ endpoint: e, keys })).toBeNull();
  expect(U.cleanSubscription(null)).toBeNull();
});
