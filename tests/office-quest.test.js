/** クエストボードと、機能のスイッチ（ADR 074） */
const fakeDb = require('./helpers/fake-office-db');
const mockUsers = fakeDb.sampleUsers();
const mockDb = fakeDb(mockUsers);
const mockPush = jest.fn(async () => 1);
const mockNotify = jest.fn(async () => ({ ok: true }));
const mockBoss = (u) => u.id === mockUsers[0].id;
jest.mock('../supabase', () => ({ from: (t) => mockDb.from(t), rpc: (...a) => mockDb.rpc(...a) }));
jest.mock('../auth', () => ({ requireAuth: (q, r, next) => next(), isSuperAdminUser: (u) => mockBoss(u), requireSuperAdmin: (q, r, next) => (mockBoss(q.user) ? next() : r.status(403).json({ error: 'だめ' })) }));
jest.mock('../utils/office-push', () => ({ getKeys: async () => ({ public_key: 'k' }), pushTo: (...a) => mockPush(...a) }));
jest.mock('../utils/member-notify', () => ({ notifyMember: (...a) => mockNotify(...a) }));
const express = require('express');
const K = require('../utils/office-quest');
const F = require('../utils/office-features');
const [A, B, C] = mockUsers;   // A は最高管理者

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
beforeEach(async () => { now += 24 * 3600 * 1000; for (const t of ['office_quests', 'office_quest_helpers', 'office_bonds', 'office_bond_log', 'system_settings']) mockDb.T[t] = []; for (const u of mockUsers) await call(u, '/leave', {}); mockPush.mockClear(); mockNotify.mockClear(); });
const call = async (who, path, body, method) => {
  const r = await fetch(base + path, { method: method || (body ? 'POST' : 'GET'), headers: { 'x-me': who.id, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  await new Promise((x) => setTimeout(x, 15)); return { status: r.status, ...(await r.json()) };
};
const at = (who, more = {}) => call(who, '/sync', { char: '03', x: 0, z: 20, face: 0, after: 0, ...more });
const put = (who, key, open) => call(who, '/features', { key, open }, 'PUT');
const post = async (who, more = {}) => (await call(who, '/quests', { kind: 'help', title: '見本の相談', body: '', ...more })).quests?.[0];

test('貼る内容の検査：種類・長さ・空・改行', () => {
  expect(K.cleanQuest({ kind: 'help', title: ' あ\nい ' })).toEqual({ kind: 'help', title: 'あ い', body: '' });
  for (const b of [null, { kind: 'x', title: 'あ' }, { kind: 'help', title: ' ' }, { kind: 'help', title: 'あ'.repeat(41) }, { kind: 'help', title: 'あ', body: 'い'.repeat(301) }, { kind: 'constructor', title: 'あ' }, { kind: 'help', title: 'あ', body: {} }]) expect(K.cleanQuest(b)).toBeNull();
  expect(K.handText('A', 'B', 'https://x')).not.toMatch(/。[^\n]/);
});
test('貼る → 手をあげる → できた。貼った人には1回だけ知らせ、中身は書かない', async () => {
  const q = await post(B, { title: '内緒でない相談' }); expect(q).toMatchObject({ author: B.id, kind: 'help', helpers: [], done: null });
  mockPush.mockClear(); await call(C, `/quests/${q.id}`, { act: 'hand' }); const r = await call(C, `/quests/${q.id}`, { act: 'hand' }); expect(r.quests[0].helpers).toEqual([C.id]);
  expect(mockPush).toHaveBeenCalledTimes(1); expect(mockNotify).toHaveBeenCalledTimes(1); expect(mockNotify.mock.calls[0][0].id).toBe(B.id); expect(mockNotify.mock.calls[0][1].chatwork).not.toContain('内緒でない相談');
  expect((await call(C, `/quests/${q.id}`, { act: 'done' })).status).toBe(403);
  expect((await call(B, `/quests/${q.id}`, { act: 'done' })).quests[0].done).toBeTruthy(); expect((await call(B, `/quests/${q.id}`, { act: 'done' })).status).toBe(409);
  expect(mockDb.T.office_bonds).toHaveLength(1); expect(mockDb.T.office_bonds[0].points).toBe(4); expect((await call(C, `/quests/${q.id}`, { act: 'unhand' })).status).toBe(409);
});
test('自分のクエストに手はあげられない。はがせるのは本人と最高管理者だけ', async () => {
  const q = await post(B); expect((await call(B, `/quests/${q.id}`, { act: 'hand' })).status).toBe(400);
  expect((await call(C, `/quests/${q.id}`, { act: 'remove' })).status).toBe(403); expect((await call(A, `/quests/${q.id}`, { act: 'remove' })).quests).toEqual([]);
  expect((await call(B, `/quests/${q.id}`, { act: 'done' })).status).toBe(404); expect((await call(B, '/quests/abc', { act: 'done' })).status).toBe(404);
  const p = await post(B); expect((await call(B, `/quests/${p.id}`, { act: 'remove' })).quests).toEqual([]);
});
test('1人5枚まで。30日で片づき、また貼れる。達成は7日で片づく', async () => {
  for (let i = 0; i < 5; i++) await post(B); expect((await call(B, '/quests', { kind: 'join', title: 'x' })).status).toBe(429);
  now += 31 * 864e5; expect((await call(C, '/quests')).quests).toEqual([]); const q = await post(B); expect(q).toBeTruthy();
  await call(B, `/quests/${q.id}`, { act: 'done' }); expect((await call(C, '/quests')).quests).toHaveLength(1); now += 8 * 864e5; expect((await call(C, '/quests')).quests).toEqual([]);
});
test('新しいクエストのお知らせは、いない人の端末へ1時間に1回まで', async () => {
  await at(C); await post(B); await post(B); expect(mockPush).toHaveBeenCalledTimes(1); expect(mockPush.mock.calls[0][0]).toEqual([A.id]); expect(mockNotify).not.toHaveBeenCalled();
});

test('ちょっと聞く：1行を板の形にする。長いときは頭だけを題名に、全文を下に置く', () => {
  expect(K.fromAsk(' これ\n読める？ ')).toEqual({ kind: 'help', title: 'これ 読める？', body: '' });
  const long = 'あ'.repeat(300); const q = K.fromAsk(long); expect(q.title).toBe(`${'あ'.repeat(19)}…`); expect(q.body).toBe(long);
  for (const v of [null, {}, '', ' \n', 'あ'.repeat(301)]) expect(K.fromAsk(v)).toBeNull();
  for (const v of [null, ' ', 'あ'.repeat(501)]) expect(K.cleanAnswer(v)).toBeNull(); expect(K.answerText('A', 'B', 'https://x')).not.toMatch(/。[^\n]/);
});
test('ホームから聞く → 答えが来る → 本人のホームだけに出る。知らせは1回・中身は書かない', async () => {
  expect((await call(B, '/unread')).ask).toEqual([]); const r = await call(B, '/ask', { text: 'このテロップ、読みにくい？' }); expect(r.ask).toEqual([{ id: r.ask[0].id, title: 'このテロップ、読みにくい？', answers: [], hands: [] }]);
  const id = r.ask[0].id; mockPush.mockClear(); await call(A, `/quests/${id}`, { act: 'hand' }); mockNotify.mockClear(); mockPush.mockClear();
  expect((await call(C, `/quests/${id}`, { act: 'answer', text: ' ' })).status).toBe(400); expect((await call(B, `/quests/${id}`, { act: 'answer', text: 'x' })).status).toBe(400);
  expect((await call(C, `/quests/${id}`, { act: 'answer', text: 'ひみつの答え' })).quests[0]).toMatchObject({ helpers: [A.id, C.id], answers: [{ by: C.id, text: 'ひみつの答え' }] });
  await call(C, `/quests/${id}`, { act: 'answer', text: '直した答え' });
  expect(mockPush).toHaveBeenCalledTimes(1); expect(mockPush.mock.calls[0][0]).toEqual([B.id]); expect(mockNotify).toHaveBeenCalledTimes(1); const t = mockNotify.mock.calls[0][1].chatwork; expect(t).toContain('https://hfs.example.test/haruka.html'); expect(JSON.stringify([t, mockPush.mock.calls])).not.toContain('ひみつ');
  expect((await call(B, '/unread')).ask[0]).toMatchObject({ answers: [{ by: 'じろちゃん', text: '直した答え' }], hands: ['たろうさん'] }); expect((await call(C, '/unread')).ask).toEqual([]);
  await call(B, `/quests/${id}`, { act: 'done' }); expect((await call(B, '/unread')).ask).toEqual([]); expect((await call(C, `/quests/${id}`, { act: 'answer', text: 'x' })).status).toBe(409); expect(mockDb.T.office_bonds).toHaveLength(2);
});
test('ちょっと聞く・クエストのどちらかを閉じると、ホームに出ず、APIも止まる', async () => {
  for (const k of ['ask', 'quest']) { await put(A, k, false); expect((await call(B, '/unread')).ask).toBeNull(); expect((await call(B, '/ask', { text: 'x' })).status).toBe(410); await put(A, k, true); }
});
test('スイッチを変えられるのは最高管理者だけ。知らない名前は受けない', async () => {
  expect((await put(B, 'quest', false)).status).toBe(403); expect((await call(B, '/features')).status).toBe(403); expect((await put(A, 'chat', false)).status).toBe(400); expect((await put(A, 'quest', 'no')).status).toBe(400);
  expect((await call(A, '/features')).features).toHaveLength(Object.keys(F.FEATURES).length); expect((await call(A, '/state')).boss).toBe(true); expect((await call(B, '/state')).boss).toBe(false);
});
test('閉じるとすぐ全員に伝わり、APIも止まる。ひらくと中身ごともどる', async () => {
  await post(B); const s = await put(A, 'quest', false); expect(s.features.find((f) => f.key === 'quest').open).toBe(false);
  expect((await at(B)).closed).toEqual(['quest']); expect((await call(B, '/state')).closed).toEqual(['quest']); expect((await call(B, '/quests')).status).toBe(410); expect((await call(B, '/quests', { kind: 'help', title: 'x' })).status).toBe(410);
  await put(A, 'quest', true); expect((await at(B)).closed).toEqual([]); expect((await call(B, '/quests')).quests).toHaveLength(1);
});
test('手紙・なかよし度・この指とまれ・お知らせを閉じる。チャットと、人を選ぶ会議は動く', async () => {
  for (const k of ['letter', 'bond', 'finger', 'ping']) await put(A, k, false); await at(B);
  expect((await call(B, '/letters', { to: C.id, item: 'coffee', body: 'x' })).status).toBe(410); expect((await call(B, '/letters')).status).toBe(200); expect((await call(B, `/bond/${C.id}`)).status).toBe(410);
  expect((await call(B, '/calls', { open: true, zone: 'cafe' })).status).toBe(410); expect((await call(B, '/calls', { to: [C.id], zone: 'cafe' })).status).toBe(200); expect(mockNotify).not.toHaveBeenCalled(); expect(mockPush).toHaveBeenCalled();
  expect((await call(B, '/messages', { to: C.id, body: 'こんにちは' })).status).toBe(200); expect(mockDb.T.office_bonds).toEqual([]);
});
test('ロックを閉じると、いまのロックもはずれる', async () => {
  const [x0, z0, x1, z1] = require('../utils/office-talk').ROOMS.meet.box; await at(B, { x: (x0 + x1) / 2, z: (z0 + z1) / 2 });
  expect((await call(B, '/lock', { zone: 'meet', on: true })).locks).toHaveLength(1); await put(A, 'lock', false);
  expect((await at(C)).locks).toEqual([]); expect((await call(B, '/lock', { zone: 'meet', on: true })).status).toBe(410);
});
test('設定が読めない・壊れているときは、全部ひらいたまま', async () => {
  expect(F.clean('{')).toEqual([]); expect(F.clean('{"a":1}')).toEqual([]); expect(F.clean('["quest","なにか"]')).toEqual(['quest']);
});
