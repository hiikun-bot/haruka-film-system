/** 部屋のロックを HARUKA TALK の通話にも効かせる（ADR 069） */
const fakeDb = require('./helpers/fake-office-db');
const mockUsers = fakeDb.sampleUsers();
const mockDb = fakeDb(mockUsers);
jest.mock('../supabase', () => ({ from: (t) => mockDb.from(t), rpc: (...a) => mockDb.rpc(...a) }));
jest.mock('../auth', () => ({ requireAuth: (q, r, next) => next(), requireSuperAdmin: (q, r, next) => next(), isSuperAdminUser: () => false }));
jest.mock('../utils/office-push', () => ({ getKeys: async () => ({ public_key: 'k' }), pushTo: async () => 1 }));
const crypto = require('crypto');
const express = require('express');
const L = require('../utils/office-lock');
const [A, B, C] = mockUsers;
const M = '0'.repeat(32); const TALK = 'https://remote-rec-studio.example.workers.dev'; const ROOM = `${TALK}/r/${M}`; const KEY = 'test-only-'.repeat(4);
const real = global.fetch; let server; let base; let clock; let now; let sent; let answer;

beforeAll(async () => {
  now = Date.parse('2026-01-10T12:00:00+09:00'); clock = jest.spyOn(Date, 'now').mockImplementation(() => now); jest.spyOn(console, 'error').mockImplementation(() => {});
  global.fetch = async (url, o) => { if (!String(url).startsWith(TALK)) return real(url, o); sent.push({ url, ...o, json: JSON.parse(o.body) }); if (answer === 'down') throw new TypeError('x'); return new Response('{}', { status: answer }); };
  const app = express(); app.use(express.json());
  app.use((q, r, next) => { q.user = mockUsers.find((u) => u.id === q.headers['x-me']); next(); });
  app.use('/o', require('../routes/office'));
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); }); base = `http://127.0.0.1:${server.address().port}/o`;
  await call(A, '/rooms', { zone: 'meet', url: ROOM }, 'PUT');
});
afterAll(() => { global.fetch = real; jest.restoreAllMocks(); delete process.env.OFFICE_LOCK_SECRET; return new Promise((r) => { server.close(r); server.closeAllConnections(); }); });
beforeEach(async () => { process.env.OFFICE_LOCK_SECRET = KEY; process.env.APP_URL = 'https://app.example.com'; answer = 200; sent = []; now += 5 * 3600000; for (const u of mockUsers) await call(u, '/leave', {}); await wait(); sent = []; });
const wait = () => new Promise((x) => setTimeout(x, 20));
const call = async (who, path, body, method) => {
  const r = await real(base + path, { method: method || (body ? 'POST' : 'GET'), headers: { 'x-me': who.id, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  await wait(); return { status: r.status, ...(await r.json()) };
};
const at = (who, x = 0, z = 20) => call(who, '/sync', { char: '03', x, z, face: 0, after: 0 });
const lock = (on) => call(A, '/lock', { zone: 'meet', on });
const hmac = (s) => crypto.createHmac('sha256', KEY).update(s).digest('base64url');
const read = (url) => { const [u, t] = url.split('#office='); const [p, s] = t.split('.'); expect(u).toBe(ROOM); expect(s).toBe(hmac(`office-ticket.v1\n${p}`)); return JSON.parse(Buffer.from(p, 'base64url')); };

test('ロックをかける・外すを、署名つきで伝える。時刻は必ず進む', async () => {
  await at(A, 0, -9); expect((await lock(true)).talk).toBe('ok'); await lock(false);
  expect(sent.map((s) => s.json)).toEqual([{ meetingId: M, locked: true, ttlSec: 90, knockUrl: 'https://app.example.com/office/' }, { meetingId: M, locked: false, ttlSec: 90 }]);
  for (const s of sent) { expect(s.url).toBe(`${TALK}/api/office/lock`); expect(s.headers['x-office-sig']).toBe(hmac(`office-lock.v1\n${s.headers['x-office-ts']}\n${s.body}`)); }
  expect(Number(sent[1].headers['x-office-ts'])).toBeGreaterThan(Number(sent[0].headers['x-office-ts']));
  await at(A, 0, -9); await lock(true); await call(A, '/leave', {}); expect(sent.at(-1).json.locked).toBe(false);   // 全員が出たときも外す
});
test('入場券は、ロック中に、中の人と承認された人だけへ。外の人とロック前には渡さない', async () => {
  await at(A, 0, -9); const id = (await call(A, '/calls', { open: true, zone: 'meet' })).calls[0].id;
  expect((await at(A, 0, -9)).calls[0].url).toBe(ROOM); expect((await at(C)).calls[0].url).toBe(ROOM);
  await lock(true); const t = read((await at(A, 0, -9)).calls[0].url); expect(t).toMatchObject({ m: M, exp: now + L.TICKET_MS }); expect(t.n).toMatch(/^[0-9a-f]{32}$/);
  expect(JSON.stringify(await at(C))).not.toContain('office=');
  await call(C, '/knock', { zone: 'meet', on: true }); expect(JSON.stringify(await at(C))).not.toContain('office=');
  await call(A, '/knock/answer', { zone: 'meet', user: C.id, ok: true }); expect(read((await at(C)).calls[0].url).n).not.toBe(t.n);
  await lock(false); expect((await at(B)).calls[0].url).toBe(ROOM); await call(A, `/calls/${id}`, { answer: 'end' });
});
test('入場券は、ひらくたびと 90 秒ごとに新しくなる', async () => {
  await at(A, 0, -9); const { id } = (await call(A, '/calls', { open: true, zone: 'meet' })).calls[0]; await lock(true);
  const n = async () => read((await at(A, 0, -9)).calls[0].url).n; const a = await n(); expect(await n()).toBe(a);
  const b = read((await call(A, `/calls/${id}`, { answer: 'here' })).calls[0].url).n; expect(b).not.toBe(a); expect(await n()).toBe(b);
  now += L.TICKET_KEEP_MS + 1; expect(await n()).not.toBe(b); await call(A, `/calls/${id}`, { answer: 'end' });
});
test('届かなければ知らせる。合言葉が無い・短いあいだは、何も送らず URL もそのまま', async () => {
  await at(A, 0, -9); answer = 'down'; expect((await lock(true)).talk).toBe('fail'); expect((await at(A, 0, -9)).locks).toHaveLength(1);
  answer = 404; await lock(false); expect((await lock(true)).talk).toBe('fail'); await lock(false); sent = [];
  for (const s of ['', 'short']) {
    process.env.OFFICE_LOCK_SECRET = s; await at(A, 0, -9); expect((await lock(true)).talk).toBe('off');
    const c = (await call(A, '/calls', { open: true, zone: 'meet' })).calls[0]; expect(c.url).toBe(ROOM); await call(A, `/calls/${c.id}`, { answer: 'end' }); await lock(false);
  } expect(sent).toEqual([]);
});
test('ロック中は期限が切れる前に延長し、続くあいだだけ送る', async () => {
  const url = ROOM; await at(A, 0, -9); await lock(true); await call(A, '/lock', { zone: 'meet', on: true }); expect(sent).toHaveLength(1);
  now += L.RENEW_MS + 1; await at(A, 0, -9); await call(A, '/lock', { zone: 'meet', on: true }); expect(sent.map((s) => s.json.locked)).toEqual([true, true]);
  expect(L.RENEW_MS * 2).toBeLessThanOrEqual(L.TTL_SEC * 1000); expect(L.meetingOf(url)).toBe(M);
  await lock(false); await call(B, '/leave', {}); expect(sent).toHaveLength(3);
});
