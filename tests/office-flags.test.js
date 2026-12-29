/** 声のかけられ方（会議もOK／チャットだけOK／作業中）・会議に人を足す・Chatwork での呼び出し（ADR 073） */
const fakeDb = require('./helpers/fake-office-db');
const mockUsers = fakeDb.sampleUsers();
const mockDb = fakeDb(mockUsers);
const mockPush = jest.fn(async () => 1);
const mockNotify = jest.fn(async () => ({ ok: true }));
jest.mock('../supabase', () => ({ from: (t) => mockDb.from(t), rpc: (...a) => mockDb.rpc(...a) }));
jest.mock('../auth', () => ({ requireAuth: (q, r, next) => next(), requireSuperAdmin: (q, r, next) => next(), isSuperAdminUser: () => false }));
jest.mock('../utils/office-push', () => ({ getKeys: async () => ({ public_key: 'k' }), pushTo: (...a) => mockPush(...a) }));
jest.mock('../utils/member-notify', () => ({ notifyMember: (...a) => mockNotify(...a) }));
const express = require('express');
const U = require('../utils/office');
const P = require('../utils/office-play');
const [A, B, C] = mockUsers;

let server; let base; let clock; let now; const url = process.env.APP_URL;
beforeAll(async () => {
  process.env.APP_URL = 'https://hfs.example.test/';
  now = Date.parse('2026-01-10T12:00:00+09:00'); clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
  const app = express(); app.use(express.json());
  app.use((q, r, next) => { q.user = mockUsers.find((u) => u.id === q.headers['x-me']); next(); });
  app.use('/o', require('../routes/office'));
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); }); base = `http://127.0.0.1:${server.address().port}/o`;
});
afterAll(() => { clock.mockRestore(); if (url === undefined) delete process.env.APP_URL; else process.env.APP_URL = url; return new Promise((r) => { server.close(r); server.closeAllConnections(); }); });
beforeEach(async () => { now += 24 * 3600 * 1000; for (const u of mockUsers) await call(u, '/leave', {}); mockPush.mockClear(); mockNotify.mockClear(); });
const call = async (who, path, body) => {
  const r = await fetch(base + path, { method: body ? 'POST' : 'GET', headers: { 'x-me': who.id, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  await new Promise((x) => setTimeout(x, 15)); return { status: r.status, ...(await r.json()) };
};
const at = (who, more = {}) => call(who, '/sync', { char: '03', x: 0, z: 20, face: 0, after: 0, ...more });
const seen = async (who, id) => (await at(who)).online.find((x) => x.id === id);

test('知らない印は「会議もOK」に直す', () => {
  expect(U.cleanState({ st: 'work' }).st).toBe('work'); expect(U.cleanState({ st: '<b>' }).st).toBe('open'); expect(U.cleanState({}).st).toBe('open');
});
test('チャットだけOK・作業中の人は、会議に呼べない。会議もOKの人は呼べる', async () => {
  await at(A);
  for (const st of ['chat', 'quiet', 'work', 'rest']) {
    await at(B, { st }); expect((await seen(A, B.id)).st).toBe(st);
    const r = await call(A, '/calls', { to: [B.id], zone: 'meet' }); expect(r.status).toBe(409); expect(r.error).toContain('まずはチャット');
  }
  expect(mockPush).not.toHaveBeenCalled(); expect(mockNotify).not.toHaveBeenCalled();
  await at(B, { st: 'open' }); expect((await call(A, '/calls', { to: [B.id], zone: 'meet' })).status).toBe(200);
});
test('別のタブを見ている人は席に残り、お知らせは端末に届く。長く途絶えたら消える', async () => {
  await at(B); now += 6000; expect(await at(B, { bg: true })).toMatchObject({ online: [], messages: [], calls: [] });
  now += U.ONLINE_MS + 1000; expect((await seen(A, B.id)).st).toBe('away'); expect(await seen(A, B.id)).not.toHaveProperty('bg');
  await call(A, '/messages', { to: B.id, body: 'あとで見てください' }); expect(mockPush.mock.calls.at(-1)[0]).toEqual([B.id]);
  now += U.HIDE_MS; expect(await seen(A, B.id)).toBeUndefined();
});
test('離席中の人は、画面を開いたままでも、個別チャットのお知らせが端末に届く。別のタブに移っても「離席中」のまま', async () => {
  await at(B, { st: 'rest' }); await at(A); await call(A, '/messages', { to: B.id, body: 'あとで見てください' }); expect(mockPush.mock.calls.at(-1)[0]).toEqual([B.id]);
  now += 6000; await at(B, { st: 'rest', bg: true }); expect((await seen(A, B.id)).st).toBe('rest');
});
test('もう1つの画面で見ているときは、裏の画面からの知らせで「席をはずし中」にしない', async () => {
  await at(B); now += 1000; await at(B, { bg: true }); expect((await seen(A, B.id)).st).toBe('open');
});
test('会議に参加中の人は「通話中」。途中で人を足せる。足せるのは中の人だけ', async () => {
  await at(A); await at(B); await at(C); const c = (await call(A, '/calls', { to: [B.id], zone: 'meet' })).calls[0];
  expect((await seen(C, A.id)).st).toBe('open'); expect((await call(B, `/calls/${c.id}`, { answer: 'invite', to: [C.id] })).status).toBe(403);
  await call(B, `/calls/${c.id}`, { answer: 'join' }); expect((await seen(C, A.id)).st).toBe('call'); expect((await seen(C, B.id)).st).toBe('call');
  now += P.CALL_MS - 1000; await at(A); await at(B); await at(C);
  const r = await call(B, `/calls/${c.id}`, { answer: 'invite', to: [C.id, B.id, 'x'] }); expect(r.calls[0].who).toEqual({ [B.id]: 'join', [C.id]: 'wait' });
  expect((await at(C)).calls).toHaveLength(1); expect((await call(B, `/calls/${c.id}`, { answer: 'invite', to: [C.id] })).status).toBe(400);
});
test('参加ずみの人を、もう一度呼べる。続けては呼べず、返事待ちの人は呼び直さない', async () => {
  await at(A); await at(B); const c = (await call(A, '/calls', { to: [B.id], zone: 'meet' })).calls[0]; const again = () => call(A, `/calls/${c.id}`, { answer: 'invite', to: [B.id] });
  expect((await again()).status).toBe(400); await call(B, `/calls/${c.id}`, { answer: 'join' });
  const r = await again(); expect(r.calls[0].who).toEqual({ [B.id]: 'wait' }); expect(r.calls[0]).not.toHaveProperty('again');
  await call(B, `/calls/${c.id}`, { answer: 'join' }); expect((await again()).status).toBe(429); now += 61000; await at(A); await at(B); expect((await again()).status).toBe(200);
});
test('オフィスの窓：いる人数だけを出し、名前は出さない。「そっといる」人と自分は数えない。閉じると出ない', async () => {
  const F = require('../utils/office-features'); now += U.HIDE_MS + 1000; await at(A); await at(B); await at(C, { st: 'quiet' });
  const d = await call(A, '/unread'); expect(d.here).toBe(1); expect(JSON.stringify(d)).not.toContain(B.id); expect((await call(C, '/unread')).here).toBe(2);
  await F.set('window', false); expect(await call(A, '/unread')).toMatchObject({ here: 0, fresh: false }); await F.set('window', true);
});
test('この指とまれにも人を足せて、呼ばれた人は参加できる', async () => {
  await at(A); await at(B); const c = (await call(A, '/calls', { open: true, zone: 'cafe' })).calls[0];
  await call(A, `/calls/${c.id}`, { answer: 'invite', to: [B.id] }); expect((await at(B)).calls[0].who[B.id]).toBe('wait');
  expect((await call(B, `/calls/${c.id}`, { answer: 'join' })).calls[0].who[B.id]).toBe('join');
  await call(A, `/calls/${c.id}`, { answer: 'invite', to: [C.id] }); await call(A, `/calls/${c.id}`, { answer: 'later' });
  expect((await call(B, `/calls/${c.id}`, { answer: 'later' })).calls).toEqual([]); expect((await at(C)).calls).toEqual([]);
});
test('オフィスにいない人へは Chatwork の個別で知らせる。話の中身と通話URLは書かない。10分に1回まで', async () => {
  await at(A); await at(B); const go = () => call(A, '/calls', { to: [B.id, C.id], zone: 'meet', note: '内緒の相談' });
  const c = (await go()).calls[0]; expect(mockNotify).toHaveBeenCalledTimes(1);
  const [u, text, opts] = mockNotify.mock.calls[0]; expect(u.id).toBe(C.id); expect(opts).toEqual({ privateOnly: true, noForward: true });
  expect(text.chatwork.split('\n')).toContain('https://hfs.example.test/office/?go=meet'); expect(text.chatwork).not.toMatch(/内緒の相談|workers\.dev/); expect(text.chatwork).not.toMatch(/。[^\n]/);
  await call(A, `/calls/${c.id}`, { answer: 'end' }); await go(); expect(mockNotify).toHaveBeenCalledTimes(1);
});
test('いない人への手紙は Chatwork でも知らせる。中身は書かず、1日1回まで。いる人へは送らない', async () => {
  await at(B); await call(A, '/letters', { to: B.id, item: 'coffee', body: 'いつもありがとう' }); expect(mockNotify).not.toHaveBeenCalled();
  for (let i = 0; i < 2; i++) { now += 60000; await call(A, '/letters', { to: C.id, item: 'coffee', body: 'いつもありがとう' }); }
  expect(mockNotify).toHaveBeenCalledTimes(1); const [u, text, opts] = mockNotify.mock.calls[0]; expect(u.id).toBe(C.id); expect(opts.privateOnly).toBe(true);
  expect(text.chatwork).toContain('コーヒー'); expect(text.chatwork).not.toContain('いつもありがとう'); expect(text.chatwork).not.toMatch(/。[^\n]/);
});
test('夜10時から朝8時は、Chatwork へ送らない', async () => {
  const day = now; now = Date.parse(`${U.jst(now).date}T23:00:00+09:00`); await at(A);
  await call(A, '/calls', { to: [C.id], zone: 'meet' }); expect(mockNotify).not.toHaveBeenCalled(); expect(mockPush).toHaveBeenCalledTimes(1); now = day + 24 * 3600 * 1000;
});
