/** この指とまれ（だれでも入れる会議・ADR 068） */
const fakeDb = require('./helpers/fake-office-db');
const mockUsers = fakeDb.sampleUsers();
const mockDb = fakeDb(mockUsers);
const mockPush = jest.fn(async () => 1);
jest.mock('../supabase', () => ({ from: (t) => mockDb.from(t), rpc: (...a) => mockDb.rpc(...a) }));
jest.mock('../auth', () => ({ requireAuth: (q, r, next) => next(), requireSuperAdmin: (q, r, next) => next(), isSuperAdminUser: () => false }));
jest.mock('../utils/office-push', () => ({ getKeys: async () => ({ public_key: 'k' }), pushTo: (...a) => mockPush(...a) }));
const express = require('express');
const P = require('../utils/office-play');
const [A, B, C] = mockUsers;
const ROOM = `https://remote-rec-studio.example.workers.dev/r/${'0'.repeat(32)}`;

let server; let base; let clock; let now;
beforeAll(async () => {
  now = Date.parse('2026-01-10T12:00:00+09:00'); clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
  const app = express(); app.use(express.json());
  app.use((q, r, next) => { q.user = mockUsers.find((u) => u.id === q.headers['x-me']); next(); });
  app.use('/o', require('../routes/office'));
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); }); base = `http://127.0.0.1:${server.address().port}/o`;
  await call(A, '/rooms', { zone: 'meet', url: ROOM }, 'PUT');
});
afterAll(() => { clock.mockRestore(); return new Promise((r) => { server.close(r); server.closeAllConnections(); }); });
beforeEach(async () => { now += P.MAX_MS + 1; for (const u of mockUsers) await call(u, '/leave', {}); mockPush.mockClear(); mockDb.T.office_bonds = []; mockDb.T.office_bond_log = []; });
const call = async (who, path, body, method) => {
  const r = await fetch(base + path, { method: method || (body ? 'POST' : 'GET'), headers: { 'x-me': who.id, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  await new Promise((x) => setTimeout(x, 10)); return { status: r.status, ...(await r.json()) };
};
const at = (who, x = 0, z = 20) => call(who, '/sync', { char: '03', x, z, face: 0, after: 0 });
const start = async () => (await call(A, '/calls', { open: true, zone: 'meet', note: '軽く相談' })).calls[0];

test('だれにでも見えて入れる。参加すると人数となかよし度に入る。スマホへは送らない', async () => {
  const c = await start(); expect(c).toMatchObject({ open: true, from: A.id, who: { [A.id]: 'join' }, url: ROOM }); expect(c.seen).toBeUndefined();
  expect((await at(C)).calls).toMatchObject([{ id: c.id, note: '軽く相談', url: ROOM, room: '作戦会議室' }]);
  expect((await call(B, `/calls/${c.id}`, { answer: 'join' })).calls[0].who).toEqual({ [A.id]: 'join', [B.id]: 'join' });
  await call(B, `/calls/${c.id}`, { answer: 'join' }); expect((await call(A, `/bond/${B.id}`)).points).toBe(P.POINTS.meet);
  expect(mockPush).not.toHaveBeenCalled();
});
test('始めた人が抜けても続き、最後の人が抜けたら消える。終わりにできるのは始めた人だけ', async () => {
  const c = await start(); await call(B, `/calls/${c.id}`, { answer: 'join' });
  expect((await call(B, `/calls/${c.id}`, { answer: 'end' })).status).toBe(400);
  expect((await call(A, `/calls/${c.id}`, { answer: 'later' })).calls[0].who).toEqual({ [B.id]: 'join' });
  expect((await call(B, `/calls/${c.id}`, { answer: 'later' })).calls).toEqual([]);
  const d = await start(); expect((await call(A, `/calls/${d.id}`, { answer: 'end' })).calls).toEqual([]);
});
test('通話中は「参加中」の知らせで続き、途絶えたら消える。4時間が上限', async () => {
  const c = await start(); for (let i = 0; i < 4; i++) { now += P.LIVE_MS - 1000; expect((await call(A, `/calls/${c.id}`, { answer: 'here' })).calls).toHaveLength(1); }
  now += P.LIVE_MS + 1; expect((await at(C)).calls).toEqual([]);
  await start(); await call(A, '/leave', {}); now += 4 * 60000; expect((await at(C)).calls).toHaveLength(1); now += 2 * 60000; expect((await at(C)).calls).toEqual([]);
  await start(); for (let t = 0; t <= P.MAX_MS; t += P.LIVE_MS / 2) { now += P.LIVE_MS / 2; await at(A); } expect((await at(C)).calls).toEqual([]);
});
test('ロック中は、外の人に話の中身も通話URLも渡さず、入れない。もう参加している人はそのまま', async () => {
  const c = await start(); await call(B, `/calls/${c.id}`, { answer: 'join' }); await at(A, 0, -9); await call(A, '/lock', { zone: 'meet', on: true });
  const s = await at(C); expect(s.calls).toMatchObject([{ shut: true, url: null, note: '' }]); expect(JSON.stringify(s)).not.toContain('軽く相談');
  expect((await call(C, `/calls/${c.id}`, { answer: 'join' })).status).toBe(409); expect((await at(B)).calls[0].url).toBe(ROOM);
  for (let i = 0; i < 3; i++) { now += 2 * 60000; await call(A, `/calls/${c.id}`, { answer: 'here' }); } expect((await at(C)).locks).toHaveLength(1);
  await call(A, '/lock', { zone: 'meet', on: false }); expect((await at(C)).calls[0].url).toBe(ROOM);
});
test('入れるのは同時に1つ。使っている部屋・知らない部屋では始められない', async () => {
  const c = await start(); expect((await call(B, '/calls', { open: true, zone: 'meet' })).status).toBe(409); expect((await call(B, '/calls', { open: true, zone: 'desk' })).status).toBe(400);
  const d = (await call(B, '/calls', { open: true, zone: 'cafe' })).calls.find((x) => x.zone === 'cafe'); await call(C, `/calls/${c.id}`, { answer: 'join' }); await call(C, `/calls/${d.id}`, { answer: 'join' });
  const all = (await at(C)).calls; expect(all.find((x) => x.id === c.id).who[C.id]).toBeUndefined(); expect(all.find((x) => x.id === d.id).who[C.id]).toBe('join');
});
