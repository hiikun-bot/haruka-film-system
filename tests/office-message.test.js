/** チャットのリアクションと画像（ADR 082） */
const fakeDb = require('./helpers/fake-office-db');
const mockUsers = fakeDb.sampleUsers();
const mockDb = fakeDb(mockUsers);
jest.mock('../supabase', () => ({ from: (t) => mockDb.from(t), rpc: (...a) => mockDb.rpc(...a) }));
jest.mock('../auth', () => ({ requireAuth: (q, r, next) => next(), requireSuperAdmin: (q, r, next) => next(), isSuperAdminUser: () => false }));
const mockPush = jest.fn(async () => 1);
jest.mock('../utils/office-push', () => ({ getKeys: async () => ({ public_key: 'k' }), pushTo: (...a) => mockPush(...a) }));
jest.mock('../utils/member-notify', () => ({ notifyMember: jest.fn(async () => ({ ok: true })) }));
const express = require('express');
const [A, B, C] = mockUsers;
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

let server; let base; let clock; let now;
beforeAll(async () => {
  now = Date.parse('2026-01-10T12:00:00+09:00'); clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
  const app = express(); app.use(express.json({ limit: '15mb' }));
  app.use((q, r, next) => { q.user = mockUsers.find((u) => u.id === q.headers['x-me']); next(); });
  app.use('/o', require('../routes/office'));
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); }); base = `http://127.0.0.1:${server.address().port}/o`;
});
afterAll(() => { clock.mockRestore(); return new Promise((r) => { server.close(r); server.closeAllConnections(); }); });
beforeEach(() => { now += 60 * 60000; mockPush.mockClear(); });
const raw = (who, p, body) => fetch(base + p, { method: body ? 'POST' : 'GET', headers: { 'x-me': who.id, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
const call = async (...a) => { const r = await raw(...a); return { status: r.status, ...(await r.json()) }; };
const send = async (who, to, more = {}) => (await call(who, '/messages', { to: to && to.id, body: 'こんにちは', ...more })).message;
const at = (who) => call(who, '/sync', { char: '03', x: 0, z: 20, face: 0, after: 0 });

test('リアクションは、押すたびに付く・はずれる。端末へのお知らせや未読は増えない', async () => {
  const m = await send(A, null); mockPush.mockClear();
  expect((await call(B, `/messages/${m.id}/react`, { type: 'good' })).list).toEqual([{ type: 'good', users: [B.id] }]);
  expect((await call(C, `/messages/${m.id}/react`, { type: 'good' })).list[0].users).toEqual([B.id, C.id]);
  expect((await call(A, '/messages?peer=all')).messages.find((x) => x.id === m.id).reacts[0].users.length).toBe(2);
  expect((await call(B, `/messages/${m.id}/react`, { type: 'good' })).list).toEqual([{ type: 'good', users: [C.id] }]);
  expect(mockPush).not.toHaveBeenCalled(); expect((await call(A, '/unread')).total).toBe(0);
});
test('いま見ている人には、次の同期で届く。10秒たったら配らない', async () => {
  const m = await send(A, B); await call(B, `/messages/${m.id}/react`, { type: 'heart' });
  expect((await at(A)).reacts).toMatchObject([{ id: m.id, author: A.id, by: B.id, type: 'heart', on: true }]); expect((await at(C)).reacts).toEqual([]);
  now += 11000; expect((await at(A)).reacts).toEqual([]);
});
test('ふたりのチャットには、ほかの人はリアクションできず、画像も見られない', async () => {
  const m = await send(A, B, { image: { data: PNG, w: 1, h: 1 } });
  expect((await call(C, `/messages/${m.id}/react`, { type: 'good' })).status).toBe(404); expect((await call(C, `/messages/${m.id}/image`)).status).toBe(404);
  for (const u of [A, B]) { const r = await raw(u, `/messages/${m.id}/image`); expect(r.status).toBe(200); expect(r.headers.get('content-type')).toBe('image/png'); expect(r.headers.get('x-content-type-options')).toBe('nosniff'); expect(r.headers.get('cache-control')).toContain('private'); }
});
test('画像だけでも、ひとこと付きでも送れる。一覧に画像の中身は入れない', async () => {
  expect(await send(A, null, { body: '', image: { data: PNG, w: 1, h: 1 } })).toMatchObject({ img: '1x1', body: '🖼 画像を送りました' });
  expect(await send(A, null, { body: 'これです', image: { data: PNG, w: 1, h: 1 } })).toMatchObject({ img: '1x1', body: 'これです' });
  expect(JSON.stringify(await call(B, '/messages?peer=all'))).not.toContain('base64');
});
test('画像でないもの・大きすぎるもの・おかしな大きさは断り、何も残さない', async () => {
  const n = mockDb.T.office_messages.length; const svg = `data:image/png;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>').toString('base64')}`;
  const big = `data:image/png;base64,${Buffer.concat([Buffer.from(PNG.split(',')[1], 'base64'), Buffer.alloc(3.2 * 1024 * 1024)]).toString('base64')}`;
  for (const image of [{ data: svg, w: 1, h: 1 }, { data: big, w: 1, h: 1 }, { data: PNG, w: 0, h: 1 }, { data: PNG, w: 1, h: '1x"' }, { data: 5, w: 1, h: 1 }, 'x']) expect((await raw(A, '/messages', { to: null, body: '', image })).status).toBe(400);
  expect((await raw(A, '/messages', { to: null, body: '' })).status).toBe(400); expect(mockDb.T.office_messages.length).toBe(n);
});
test('画像を置けなかったら、メッセージも残さない', async () => {
  const n = mockDb.T.office_messages.length; const real = mockDb.from; mockDb.from = (t) => { if (t === 'office_message_images') return { insert: async () => ({ error: { message: 'だめ' } }) }; return real(t); };
  const log = jest.spyOn(console, 'error').mockImplementation(() => {}); expect((await raw(A, '/messages', { to: null, body: 'x', image: { data: PNG, w: 1, h: 1 } })).status).toBe(500); mockDb.from = real; log.mockRestore();
  expect(mockDb.T.office_messages.length).toBe(n);
});
test('知らない種類・無いメッセージは受け付けない', async () => {
  const m = await send(A, null); expect((await call(B, `/messages/${m.id}/react`, { type: 'x' })).status).toBe(400);
  for (const id of ['999999', 'abc', '-1']) expect((await call(B, `/messages/${id}/react`, { type: 'good' })).status).toBe(404);
});
