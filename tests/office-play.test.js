/** 置き手紙・なかよし度・会議に呼ぶ（ADR 066） */
const fakeDb = require('./helpers/fake-office-db');
const mockUsers = fakeDb.sampleUsers();
const mockDb = fakeDb(mockUsers);
const mockPush = jest.fn(async () => 1);
jest.mock('../supabase', () => ({ from: (t) => mockDb.from(t), rpc: (...a) => mockDb.rpc(...a) }));
jest.mock('../auth', () => ({ requireAuth: (q, r, next) => next(), isSuperAdminUser: () => false, requireSuperAdmin: (q, r, next) => (q.headers['x-super'] ? next() : r.status(403).json({ error: 'だめ' })) }));
jest.mock('../utils/office-push', () => ({ getKeys: async () => ({ public_key: 'k' }), pushTo: (...a) => mockPush(...a) }));
const express = require('express');
const P = require('../utils/office-play');
const [A, B, C] = mockUsers;
const pos = { char: '03', x: 1, z: 2, face: 0 };
const ROOM = `https://remote-rec-studio.example.workers.dev/r/${'0'.repeat(32)}`;

let server; let base; let clock;
beforeAll(async () => {
  clock = jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-01-10T12:00:00+09:00'));
  const app = express(); app.use(express.json());
  app.use((q, r, next) => { q.user = mockUsers.find((u) => u.id === q.headers['x-me']); next(); });
  app.use('/o', require('../routes/office'));
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); }); base = `http://127.0.0.1:${server.address().port}/o`;
});
afterAll(() => { clock.mockRestore(); return new Promise((r) => { server.close(r); server.closeAllConnections(); }); });
beforeEach(() => { mockPush.mockClear(); for (const k of ['office_letters', 'office_bonds', 'office_bond_log', 'office_messages']) mockDb.T[k] = []; });
const call = async (who, path, body, { method, sup } = {}) => {
  const r = await fetch(base + path, { method: method || (body ? 'POST' : 'GET'), headers: { 'x-me': who.id, 'Content-Type': 'application/json', ...(sup ? { 'x-super': '1' } : {}) }, body: body && JSON.stringify(body) });
  await new Promise((x) => setTimeout(x, 20)); return { status: r.status, ...(await r.json()) };
};
const points = async (x, y) => (await call(x, `/bond/${y.id}`)).points;

test('置き手紙：受け取った人だけが1回だけ開けられ、開けたときになかよし度が上がる', async () => {
  expect((await call(A, '/letters', { to: B.id, item: 'coffee', body: 'ひみつの中身' })).status).toBe(200);
  expect(mockPush.mock.calls[0][0]).toEqual([B.id]); expect(JSON.stringify(mockPush.mock.calls[0][1])).not.toContain('ひみつの中身');
  const list = await call(B, '/letters'); expect(list.letters).toHaveLength(1); expect(JSON.stringify(list)).not.toContain('ひみつの中身');
  expect((await call(B, '/unread'))).toMatchObject({ total: 1, letters: 1, letters_from: ['たろうさん'] });
  const id = list.letters[0].id;
  expect((await call(C, `/letters/${id}/open`, {})).status).toBe(404); expect((await call(A, `/letters/${id}/open`, {})).status).toBe(404);
  expect(await points(A, B)).toBe(0);
  expect((await call(B, `/letters/${id}/open`, {})).letter).toMatchObject({ body: 'ひみつの中身', item: 'coffee' });
  expect(await points(A, B)).toBe(2);
  expect((await call(B, `/letters/${id}/open`, {})).status).toBe(404); expect((await call(B, '/unread')).total).toBe(0);
});
test('置き手紙：同じ人へは1日3通まで。自分あて・空・知らない品は断る', async () => {
  for (let i = 0; i < 3; i++) expect((await call(A, '/letters', { to: B.id, item: 'choco', body: 'x' })).status).toBe(200);
  expect((await call(A, '/letters', { to: B.id, item: 'choco', body: 'x' })).status).toBe(429);
  expect((await call(A, '/letters', { to: C.id, item: 'choco', body: 'x' })).status).toBe(200);
  expect((await call(A, '/letters', { to: A.id, item: 'choco', body: 'x' })).status).toBe(404);
  for (const bad of [{ item: 'choco', body: ' ' }, { item: 'gold', body: 'x' }, { item: 'toString', body: 'x' }, { item: 'choco', body: 'x'.repeat(201) }]) expect((await call(A, '/letters', { to: B.id, ...bad })).status).toBe(400);
});
test('なかよし度：あいさつ・質問・答え・お礼。同じことは1日1回だけ、翌日はまた上がる', async () => {
  const say = (x, y, kind) => call(x, '/messages', { to: y.id, body: 'x', kind });
  await say(A, B); expect(await points(A, B)).toBe(1); await say(A, B); expect(await points(A, B)).toBe(1);
  await say(A, B, 'ask'); expect(await points(B, A)).toBe(5);
  await say(B, A); expect(await points(A, B)).toBe(10);          // 返事＝あいさつ1＋答え4
  await say(B, A); expect(await points(A, B)).toBe(10);
  await say(A, B, 'thanks'); expect(await points(A, B)).toBe(12);
  expect((await call(B, `/bond/${A.id}`)).today.sort()).toEqual(['answer', 'hello']);
  clock.mockReturnValue(Date.parse('2026-01-11T12:00:00+09:00')); await say(A, B); expect(await points(A, B)).toBe(13);
  expect((await call(A, '/state')).bonds).toEqual({ [B.id]: 2 });
  expect((await call(C, '/state')).bonds).toEqual({}); expect(await points(C, A)).toBe(0);
});
test('全体チャットでは上がらず、質問の印も付かない', async () => {
  const { message } = await call(A, '/messages', { to: null, body: 'x', kind: 'ask' });
  expect(message.kind).toBeNull(); expect(mockDb.T.office_bonds).toEqual([]);
});
test('会議に呼ぶ：呼んだ人と呼ばれた人だけに見え、参加すると一度だけ上がる', async () => {
  expect((await call(A, '/rooms', { zone: 'meet', url: ROOM }, { method: 'PUT' })).status).toBe(403);
  expect((await call(A, '/rooms', { zone: 'meet', url: `${ROOM}#host=himitsu` }, { method: 'PUT', sup: 1 })).rooms.meet).toBe(ROOM);
  await call(B, '/enter', pos); mockPush.mockClear();
  const c = (await call(A, '/calls', { to: [B.id, C.id, A.id, 'zzz'], zone: 'meet', note: '5分だけ' })).calls[0];
  expect(c).toMatchObject({ from: A.id, room: '作戦会議室', url: ROOM, who: { [B.id]: 'wait', [C.id]: 'wait' } });
  expect(mockPush.mock.calls[0][0]).toEqual([C.id]);              // 中にいる人にはスマホへ送らない
  expect((await call(B, '/sync', { ...pos, after: 0 })).calls).toHaveLength(1);
  expect((await call(B, '/calls', { to: [C.id], zone: 'meet' })).status).toBe(409);
  await call(B, `/calls/${c.id}`, { answer: 'join' }); await call(B, `/calls/${c.id}`, { answer: 'join' }); expect(await points(A, B)).toBe(4);
  expect((await call(C, `/calls/${c.id}`, { answer: 'later' })).calls[0].who[C.id]).toBe('later'); expect(await points(A, C)).toBe(0);
  expect((await call(B, `/calls/${c.id}`, { answer: 'end' })).status).toBe(400);
  expect((await call(A, `/calls/${c.id}`, { answer: 'end' })).calls).toEqual([]); expect((await call(B, `/calls/${c.id}`, { answer: 'join' })).status).toBe(404);
});
test('会議に呼ぶ：呼ばれていない人には見えず、15分で消える', async () => {
  const c = (await call(A, '/calls', { to: [B.id], zone: 'cafe' })).calls[0]; expect(c.url).toBeNull();
  expect((await call(C, '/sync', { ...pos, after: 0 })).calls).toEqual([]); expect((await call(C, `/calls/${c.id}`, { answer: 'join' })).status).toBe(404);
  expect((await call(A, '/calls', { to: [], zone: 'cafe' })).status).toBe(400); expect((await call(A, '/calls', { to: [B.id], zone: 'constructor' })).status).toBe(400);
  clock.mockReturnValue(Date.now() + P.CALL_MS + 1); expect((await call(A, '/sync', { ...pos, after: 0 })).calls).toEqual([]);
});
test('個室：人数で選ぶと空いている部屋が割り当てられ、定員・だれでも・使用中を守る（ADR 090）', async () => {
  const at = (who, x, z) => call(who, '/sync', { ...pos, x, z, after: 0 }); const end = (id) => call(A, `/calls/${id}`, { answer: 'end' });
  await at(A, 1, 2); await at(B, 1, 2); await at(C, 1, 2);
  expect((await call(A, '/calls', { open: true, zone: 'duo' })).status).toBe(400); expect((await call(A, '/calls', { to: [B.id, C.id], zone: 'duo' })).error).toContain('2人まで'); for (const zone of ['solo', 'solo1']) expect((await call(A, '/calls', { to: [B.id], zone })).status).toBe(400);
  await at(C, 43, -21.5);   // 関係のない人が 2人部屋A にいる
  const c = (await call(A, '/calls', { to: [B.id], zone: 'duo' })).calls[0]; expect(c).toMatchObject({ zone: 'duo2', room: '2人部屋B' });
  expect((await call(A, `/calls/${c.id}`, { answer: 'invite', to: [C.id] })).error).toContain('2人まで'); expect((await at(C, 43, -21.5)).calls).toEqual([]);
  const d = (await call(C, '/calls', { to: [B.id], zone: 'duo' })).calls[0]; expect(d.zone).toBe('duo1'); await call(C, `/calls/${d.id}`, { answer: 'end' }); await end(c.id);
  await at(C, 1, 2); await at(A, 43, 8.5); const e = (await call(A, '/calls', { to: [B.id], zone: 'duo' })).calls[0]; expect(e.zone).toBe('duo3');   // 自分がいる部屋を先に
  await call(A, '/lock', { zone: 'duo3', on: true }); expect((await at(B, 1, 2)).locks).toEqual([{ zone: 'duo3', open: true }]); expect((await at(C, 1, 2)).locks).toEqual([{ zone: 'duo3', open: false }]); await end(e.id); await call(A, '/lock', { zone: 'duo3', on: false });
  await at(A, 1, 2); await at(C, 32, 2); const q = (await call(A, '/calls', { to: [B.id], zone: 'quad' })).calls[0]; expect(q.zone).toBe('quad2'); expect((await call(C, '/calls', { to: [B.id], zone: 'quad2' })).status).toBe(409); await end(q.id); await at(C, 1, 2);
});
test('レベルの境目と、通話URLの形', () => {
  expect([0, 4, 5, 14, 15, 30, 49, 50, 999].map((n) => P.levelOf(n).level)).toEqual([1, 1, 2, 2, 3, 4, 4, 5, 5]);
  expect(P.levelOf(4).left).toBe(1); expect(P.levelOf(50).left).toBe(0);
  for (const bad of ['', 'x', ROOM.replace('https', 'http'), ROOM.replace('.workers.dev', '.workers.dev.evil.example'), `${ROOM}/a`, 'javascript:alert(1)']) expect(P.cleanRoomUrl(bad)).toBeNull();
});
test('通話URLは、新しい住所（talk.harukafilm.com）の長い形・短い形も受け付ける', async () => {
  const T = 'https://talk.harukafilm.com'; const ID = '0123456789abcdef0123456789abcdef'; const real = global.fetch; const asked = [];
  global.fetch = async (u) => { asked.push(u); return u.endsWith('/bcp-pwvy-jyh') ? new Response(`<head><meta name="rrs-room" content="${ID}"></head>`) : new Response('', { status: 404 }); };
  try {
    expect(await P.roomUrlOf(`${T}/r/${ID}#host=himitsu`)).toBe(`${T}/r/${ID}`); expect(await P.roomUrlOf(ROOM)).toBe(ROOM); expect(asked).toEqual([]);   // 長い形は、問い合わせない
    expect(await P.roomUrlOf(`${T}/bcp-pwvy-jyh#host=himitsu`)).toBe(`${T}/r/${ID}`); expect(asked).toEqual([`${T}/bcp-pwvy-jyh`]);   // 鍵は送らない
    expect(await P.roomUrlOf(`${T}/bbb-bbbb-bbb`)).toBeNull();
    asked.length = 0; for (const bad of ['', 'x', `${T}/`, `${T}/new.html`, `${T}/r/${ID}/a`, 'https://talk.harukafilm.com.evil.example/bcp-pwvy-jyh', 'https://evil.example/bcp-pwvy-jyh', `http://talk.harukafilm.com/r/${ID}`]) expect(await P.roomUrlOf(bad)).toBeNull();
    expect(asked).toEqual([]);   // ほかの住所へは、問い合わせない
    global.fetch = async () => { throw new Error('止まっている'); }; expect(await P.roomUrlOf(`${T}/bcp-pwvy-jyh`)).toBeNull();
  } finally { global.fetch = real; }
});
test('マインドマップは、新しい住所の会議からも受け取り、短いリンクで準備したマップも見つける', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '../private/mindmap/talk.js'), 'utf8');
  const from = new Function(`${/const FROM = .*;/.exec(src)[0]} return FROM;`)(); const codeOf = new Function(`${/const codeOf = .*;/.exec(src)[0]} return codeOf;`)();
  for (const o of ['https://talk.harukafilm.com', 'https://remote-rec-studio.hiikun-ascs.workers.dev', 'http://localhost:8788']) expect(from.test(o)).toBe(true);
  for (const o of ['https://talk.harukafilm.com.evil.example', 'http://talk.harukafilm.com', 'https://harukafilm.com', 'https://evil.example', 'null']) expect(from.test(o)).toBe(false);
  expect(codeOf('0123456789abcdef0123456789abcdef')).toBe('bcp-pwvy-jyh');
});
