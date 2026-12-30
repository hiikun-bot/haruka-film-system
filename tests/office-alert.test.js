/** 別のタブを見ている人へ、呼ばれたことを伝える（ADR 089） */
const fakeDb = require('./helpers/fake-office-db');
const mockUsers = fakeDb.sampleUsers();
const mockDb = fakeDb(mockUsers);
const mockSend = jest.fn(async () => ({}));
jest.mock('../supabase', () => ({ from: (t) => mockDb.from(t), rpc: (...a) => mockDb.rpc(...a) }));
jest.mock('../auth', () => ({ requireAuth: (q, r, next) => next(), requireSuperAdmin: (q, r, next) => next(), isSuperAdminUser: () => false }));
jest.mock('web-push', () => ({ generateVAPIDKeys: () => ({ publicKey: 'p', privateKey: 's' }), sendNotification: (...a) => mockSend(...a) }));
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
beforeEach(async () => { now += 24 * 3600 * 1000; for (const u of mockUsers) await call(u, '/leave', {}); mockSend.mockClear(); });
const call = async (who, path, body) => { const r = await fetch(base + path, { method: 'POST', headers: { 'x-me': who.id, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, ...(await r.json()) }; };
const at = (who, more = {}) => call(who, '/sync', { char: '03', x: 0, z: 20, face: 0, after: 0, ...more });
const device = (who, n) => call(who, '/push', { endpoint: `https://fcm.googleapis.com/fcm/send/${n}`, keys: { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) } });
const until = async (f) => { for (let i = 0; i < 100 && !f(); i++) await new Promise((r) => { setTimeout(r, 10); }); };
const invite = (who, to) => call(who, '/calls', { zone: 'meet', to: [to.id], note: 'ひみつの相談' });

test('誘われたことが、別のタブにいる本人だけに伝わる。ひとこととURLは渡さない', async () => {
  await at(A); await at(B); await at(C); await call(B, '/hide', {}); await call(C, '/hide', {});
  const c = await invite(A, B); expect(c.status).toBe(200);
  const d = await at(B, { bg: true }); expect(d.alerts).toEqual([{ kind: 'call', from: A.id, at: now }]); expect(d.calls).toEqual([]);
  expect(JSON.stringify(d)).not.toContain('ひみつ'); expect((await at(C, { bg: true })).alerts).toEqual([]);
  await call(A, `/calls/${c.calls[0].id}`, { answer: 'end' }); expect((await at(B, { bg: true })).alerts).toEqual([]);   // 終わったら消える
});
test('画面が裏にまわったら、すぐ端末へ送る。呼び出しは急ぎの扱いにする', async () => {
  await device(B, 'b1'); await at(A); await at(B); await call(B, '/hide', {});
  const c = await invite(A, B); await until(() => mockSend.mock.calls.length);
  expect(mockSend).toHaveBeenCalledTimes(1); expect(JSON.parse(mockSend.mock.calls[0][1])).toMatchObject({ tag: 'office-call', ring: true }); expect(mockSend.mock.calls[0][2]).toMatchObject({ urgency: 'high', TTL: 900 });
  await call(A, `/calls/${c.calls[0].id}`, { answer: 'end' }); mockSend.mockClear();
  await call(A, '/messages', { to: B.id, body: 'やあ' }); await until(() => mockSend.mock.calls.length);
  expect(JSON.parse(mockSend.mock.calls[0][1]).ring).toBe(false); expect(mockSend.mock.calls[0][2]).toMatchObject({ urgency: 'normal' });
});
test('裏にいても、別の画面で見ていれば、見ている人として扱う', async () => {
  await at(A); await at(B); await call(B, '/hide', {}); await at(B); mockSend.mockClear();
  const c = await invite(A, B); await new Promise((r) => { setTimeout(r, 50); }); expect(mockSend).not.toHaveBeenCalled();
  await call(A, `/calls/${c.calls[0].id}`, { answer: 'end' });
});
test('個別チャットは、だれからかだけ。画面にもどると消え、作業中・受け取らない設定の人には出さない', async () => {
  await at(A); await at(B); await call(B, '/hide', {}); await call(A, '/messages', { to: B.id, body: 'ないしょ' });
  const d = await at(B, { bg: true }); expect(d.alerts).toMatchObject([{ kind: 'dm', from: A.id }]); expect(JSON.stringify(d)).not.toContain('ないしょ');
  now += 6000; await at(B, { bg: true, st: 'work' }); expect((await at(B, { bg: true, st: 'work' })).alerts).toEqual([]);
  await call(B, '/notify', { kind: 'dm', on: false }); await at(B, { bg: true }); expect((await at(B, { bg: true })).alerts).toEqual([]); await call(B, '/notify', { kind: 'dm', on: true });
  await at(B); now += 6000; expect((await at(B, { bg: true })).alerts).toEqual([]);
});
test('ためしに鳴らすのは、押した端末だけ。続けては押せない', async () => {
  await device(A, 'a1'); await device(A, 'a2');
  expect((await call(A, '/push/test', { endpoint: 'https://fcm.googleapis.com/fcm/send/a2' })).status).toBe(200);
  expect(mockSend).toHaveBeenCalledTimes(1); expect(mockSend.mock.calls[0][0].endpoint).toMatch(/a2$/);
  expect((await call(A, '/push/test', { endpoint: 'https://fcm.googleapis.com/fcm/send/a2' })).status).toBe(429);
  now += 6000; expect((await call(A, '/push/test', { endpoint: 'https://fcm.googleapis.com/fcm/send/b1' })).status).toBe(502);   // ほかの人の端末は鳴らせない
  now += 6000; expect((await call(A, '/push/test', {})).status).toBe(400);
});
