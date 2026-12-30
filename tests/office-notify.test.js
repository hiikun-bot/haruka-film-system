/** お知らせの種類ごとの設定（ADR 081） */
const fs = require('fs');
const path = require('path');
const fakeDb = require('./helpers/fake-office-db');
const mockUsers = fakeDb.sampleUsers();
const mockDb = fakeDb(mockUsers);
const mockSend = jest.fn(async () => ({}));
const mockNotify = jest.fn(async () => ({ ok: true }));
jest.mock('../supabase', () => ({ from: (t) => mockDb.from(t), rpc: (...a) => mockDb.rpc(...a) }));
jest.mock('../auth', () => ({ requireAuth: (q, r, next) => next(), requireSuperAdmin: (q, r, next) => next(), isSuperAdminUser: () => false }));
jest.mock('web-push', () => ({ sendNotification: (...a) => mockSend(...a), generateVAPIDKeys: () => ({ publicKey: 'p', privateKey: 'q' }) }));
jest.mock('../utils/member-notify', () => ({ notifyMember: (...a) => mockNotify(...a) }));
const express = require('express');
const N = require('../utils/office-notify');
const [A, B, C] = mockUsers;

let server; let base; let clock; let now;
beforeAll(async () => {
  process.env.APP_BASE_URL = 'https://app.example.com';
  now = Date.parse('2026-01-10T12:00:00+09:00'); clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
  const app = express(); app.use(express.json());
  app.use((q, r, next) => { q.user = mockUsers.find((u) => u.id === q.headers['x-me']); next(); });
  app.use('/o', require('../routes/office'));
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); }); base = `http://127.0.0.1:${server.address().port}/o`;
  for (const u of [B, C]) await call(u, '/push', { endpoint: `https://fcm.googleapis.com/fcm/send/${u === B ? 'b' : 'c'}`, keys: { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) } });
});
afterAll(() => { clock.mockRestore(); return new Promise((r) => { server.close(r); server.closeAllConnections(); }); });
beforeEach(() => { now += 24 * 3600 * 1000; mockSend.mockClear(); mockNotify.mockClear(); });
const call = async (who, p, body) => { const r = await fetch(base + p, { method: body ? 'POST' : 'GET', headers: { 'x-me': who.id, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) }); return { status: r.status, ...(await r.json()) }; };
const wait = () => new Promise((r) => { setTimeout(r, 60); });
const ends = () => mockSend.mock.calls.map(([s]) => s.endpoint.slice(-1)).sort().join('');

test('はじめは全部受け取る', async () => {
  const r = await call(B, '/notify'); expect(r.kinds.length).toBe(Object.keys(N.KINDS).length); expect(r.kinds.every((k) => k.on)).toBe(true);
  await call(A, '/messages', { to: B.id, body: 'こんにちは' }); await wait(); expect(ends()).toBe('b');
});
test('止めた種類だけ届かない。ほかの種類と、ほかの人には届く。もどせる', async () => {
  const r = await call(B, '/notify', { kind: 'all', on: false }); expect(r.kinds.filter((k) => !k.on).map((k) => k.key)).toEqual(['all']);
  await call(A, '/messages', { body: 'みなさんへ' }); await wait(); expect(ends()).toBe('c');
  mockSend.mockClear(); await call(A, '/messages', { to: B.id, body: 'こんにちは' }); await wait(); expect(ends()).toBe('b');
  expect((await call(C, '/notify')).kinds.every((k) => k.on)).toBe(true);
  await call(B, '/notify', { kind: 'all', on: true }); mockSend.mockClear(); now += 11 * 60000; await call(A, '/messages', { body: 'もう一度' }); await wait(); expect(ends()).toBe('bc');
});
test('設定しても、キャラや「そっと納品」は変わらない', async () => {
  await call(B, '/enter', { char: '12', x: 0, z: 0, face: 0 }); await call(B, '/leave', {}); await call(B, '/post', { quiet: true });
  await call(B, '/notify', { kind: 'enter', on: false }); expect(mockDb.T.office_profiles.find((p) => p.user_id === B.id)).toMatchObject({ char_id: '12', quiet_post: true, notify_off: ['enter'] });
  await call(B, '/notify', { kind: 'enter', on: true });
});
test('会議の呼び出しを止めた人には、Chatwork・Slackでも送らない', async () => {
  await call(B, '/notify', { kind: 'call', on: false });
  const sent = await N.wanting([B.id, C.id], 'call'); expect(sent).toEqual([C.id]);
  const r = await call(A, '/calls', { zone: 'meet', to: [B.id] }); expect(r.status).toBe(200); await wait(); expect(mockSend).not.toHaveBeenCalled(); expect(mockNotify).not.toHaveBeenCalled();
  await call(B, '/notify', { kind: 'call', on: true });
});
test('知らない種類・形のちがうものは受け付けない', async () => {
  for (const b of [{ kind: 'x', on: false }, { kind: 'toString', on: false }, { kind: 'dm' }, { on: true }]) expect((await call(B, '/notify', b)).status).toBe(400);
});
test('設定を読めないときは送らない（止めた人へ送ってしまわない）', async () => {
  const real = mockDb.from; mockDb.from = (t) => { if (t === 'office_profiles') throw new Error('読めない'); return real.call(mockDb, t); };
  const log = jest.spyOn(console, 'error').mockImplementation(() => {});
  expect(await require('../utils/office-push').pushTo([B.id], { tag: 'office-dm-x', title: 'x' })).toBe(0); expect(mockSend).not.toHaveBeenCalled(); mockDb.from = real; log.mockRestore();
});
test('送るお知らせの tag は、どれも設定できる種類になっている', () => {
  const dir = path.join(__dirname, '../routes'); const tags = fs.readdirSync(dir).filter((f) => f.startsWith('office')).flatMap((f) => [...fs.readFileSync(path.join(dir, f), 'utf8').matchAll(/tag: ['`]([^'`]+)['`]/g)].map((m) => m[1]));
  expect(tags.length).toBeGreaterThanOrEqual(8); for (const t of tags.filter((x) => x !== 'office-test')) expect([t, N.has(N.kindOf(t))]).toEqual([t, true]);
  expect(new Set(tags.filter((x) => x !== 'office-test').map(N.kindOf)).size).toBe(Object.keys(N.KINDS).length);
});
