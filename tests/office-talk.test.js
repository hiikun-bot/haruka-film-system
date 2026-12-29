/** 近くで話す（吹き出し）と部屋のロック（ADR 067） */
const fakeDb = require('./helpers/fake-office-db');
const mockUsers = fakeDb.sampleUsers();
const mockDb = fakeDb(mockUsers);
const mockPush = jest.fn(async () => 1);
jest.mock('../supabase', () => ({ from: (t) => mockDb.from(t), rpc: (...a) => mockDb.rpc(...a) }));
jest.mock('../auth', () => ({ requireAuth: (q, r, next) => next(), requireSuperAdmin: (q, r, next) => next(), isSuperAdminUser: () => false }));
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
describe('ノック：ロック中の部屋には、中の人のOKで入る', () => {
  const OUT = [1, -5]; const answer = (who, user, ok) => call(who, '/knock/answer', { zone: 'meet', user: user.id, ok });
  beforeEach(async () => { await at(A, ...MEET); await at(B, 20, 20); await at(C, ...OUT); await call(A, '/lock', { zone: 'meet', on: true }); mockPush.mockClear(); });
  test('どうぞ：入れて、言葉も届く。出たら、もう一度ノックがいる', async () => {
    expect(await call(C, '/knock', { zone: 'meet', on: true })).toMatchObject({ knock: { zone: 'meet', state: 'wait' }, knocks: [], locks: [{ open: false }] });
    expect((await at(A, ...MEET)).knocks).toEqual([{ user: C.id, zone: 'meet' }]);
    expect((await at(B, 20, 20)).knocks).toEqual([]);                                  // 外の人には、だれがノックしたかを見せない
    expect((await answer(A, C, true)).knocks).toEqual([]);
    expect(await at(C, ...OUT)).toMatchObject({ knock: { state: 'ok' }, locks: [{ open: true }] });
    expect(await at(C, 1, -9)).toMatchObject({ knock: null, locks: [{ open: true }] });
    await at(B, 2, -9); await talk(A, C); expect((await at(C, 1, -9)).talks[0].body).toBe('ひみつの相談');
    expect((await at(C, ...OUT)).locks[0].open).toBe(false); expect((await at(C, 1, -9)).locks[0].open).toBe(false);
  });
  test('返事できるのは中の人だけ。ノックした本人やほかの人は、自分で通せない', async () => {
    await call(C, '/knock', { zone: 'meet', on: true });
    expect((await answer(C, C, true)).status).toBe(403); expect((await answer(B, C, true)).status).toBe(403);
    await at(C, 1, -9); expect((await answer(C, C, true)).status).toBe(403);             // むりに入っても、中の人にはならない
    expect((await at(C, 1, -9)).locks[0].open).toBe(false);
    await answer(A, B, true); expect((await at(B, 20, 20)).locks[0].open).toBe(false);   // ノックしていない人は通さない
  });
  test('あとで・やめる・続けてのノック・時間切れ', async () => {
    await call(C, '/knock', { zone: 'meet', on: true }); await answer(A, C, false); await answer(A, C, true);   // 先の返事で決まる
    expect(await at(C, ...OUT)).toMatchObject({ knock: { state: 'no' }, locks: [{ open: false }] });
    expect((await call(C, '/knock', { zone: 'meet', on: true })).status).toBe(429);
    now += T.AGAIN_MS + 1; await at(A, ...MEET); await at(C, ...OUT);
    expect((await call(C, '/knock', { zone: 'meet', on: true })).knock.state).toBe('wait');
    expect((await call(C, '/knock', { zone: 'meet', on: false })).knock).toBe(null); expect((await at(A, ...MEET)).knocks).toEqual([]);
    now += T.AGAIN_MS + 1; await at(A, ...MEET); await at(C, ...OUT); await call(C, '/knock', { zone: 'meet', on: true }); await answer(A, C, true);
    now += T.KNOCK_MS / 2 + 1; await at(A, ...MEET); now += T.KNOCK_MS / 2; await at(A, ...MEET); expect((await at(C, 1, -9)).locks[0].open).toBe(false);
  });
  test('ロックがはずれたら、ノックも消える。画面を見ていない中の人には、端末に知らせる', async () => {
    await call(C, '/knock', { zone: 'meet', on: true }); expect(mockPush).not.toHaveBeenCalled();
    await call(A, '/lock', { zone: 'meet', on: false }); expect(await at(C, ...OUT)).toMatchObject({ knock: null, locks: [] });
    await call(A, '/lock', { zone: 'meet', on: true }); now += T.AGAIN_MS + 1; await at(C, ...OUT); await call(C, '/knock', { zone: 'meet', on: true });
    expect(mockPush.mock.calls.map((c) => c[0])).toEqual([[A.id]]);
    for (const bad of [{ zone: 'constructor', on: true }, { zone: 'meet' }]) expect((await call(C, '/knock', bad)).status).toBe(400);
    expect((await call(A, '/knock/answer', { zone: 'meet', user: 'x', ok: true })).status).toBe(400);
  });
});
test('形のおかしい入力は断り、長い言葉はまわりに見せない', async () => {
  await at(A, ...MEET); await at(B, 1, -9);
  for (const bad of [{ zone: 'constructor', on: true }, { zone: 'desk', on: true }, { zone: 'meet' }, {}]) expect((await call(A, '/lock', bad)).status).toBe(400);
  expect((await talk(A, B, 'x'.repeat(T.MAX_TALK + 1))).near).toBe(false);
  expect((await call(A, '/messages', { to: null, body: 'x', near: true })).near).toBe(false);
});

test('鍵つきの部屋：画面の配置とサーバーの範囲・定員が同じで、部屋どうしが重ならない', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '../private/office/js/office.js'), 'utf8');
  const suites = new Function(`${src.slice(0, src.indexOf('/* 作戦会議室の円卓'))};return SUITES;`)();
  const mine = Object.entries(T.ROOMS).filter(([, r]) => r.cap);
  expect(suites.map((s) => s.id).sort()).toEqual(mine.map(([k]) => k).sort());
  for (const s of suites) {
    const r = T.ROOMS[s.id]; expect([r.name, r.cap, s.seats.length]).toEqual([s.name, s.cap, s.cap]);
    s.box.forEach((v, i) => expect(v).toBeCloseTo(r.box[i], 5));
    for (const [x, z] of s.seats) expect(T.roomOf({ x, z })).toBe(s.id);
    expect(T.roomOf({ x: s.door[0], z: s.door[1] })).toBe(null);
  }
  const all = Object.values(T.ROOMS).map((r) => r.box);
  all.forEach((a, i) => all.slice(i + 1).forEach((b) => expect(a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3]).toBe(false)));
});

test('鍵つきの部屋：1人部屋に鍵をかけると、ほかの人はノックできない。2人部屋は、空きがあればノックできる', async () => {
  const SOLO = [31.8, -22.2]; const DUO = [41.6, -21.5];
  await at(A, ...SOLO); await at(B, 37.5, -4);
  expect((await call(A, '/lock', { zone: 'solo1', on: true })).status).toBe(200);
  expect((await call(B, '/knock', { zone: 'solo1', on: true })).status).toBe(409);
  expect((await at(B, 37.5, -4)).locks).toEqual([{ zone: 'solo1', open: false }]);
  await at(A, 37.5, -4); expect((await at(B, 37.5, -4)).locks).toEqual([]);          // 出ると、自動で開く
  await at(A, ...DUO); await call(A, '/lock', { zone: 'duo1', on: true });
  expect((await call(B, '/knock', { zone: 'duo1', on: true })).knock).toMatchObject({ zone: 'duo1', state: 'wait' });
});
test('作戦会議室の向かいの席（9より遠い）でも、同じ部屋の中なら吹き出しで話せる。部屋の外の遠い人とは話せない', async () => {
  await at(A, 0, -21.5); await at(B, 0, -8.9); expect((await talk(A, B)).near).toBe(true); expect((await at(B, 0, -8.9)).talks).toHaveLength(1);
  await at(C, 0, 5); expect((await talk(A, C)).near).toBe(false); await at(C, ...YARD); await at(B, 8, 21); expect((await talk(C, B)).near).toBe(false);
});
