/** 会議の予約（ADR 086） */
const fakeDb = require('./helpers/fake-office-db');
const mockUsers = fakeDb.sampleUsers();
const mockDb = fakeDb(mockUsers);
const mockPush = jest.fn(async () => 1);
const mockNotify = jest.fn(async () => ({ ok: true }));
jest.mock('../supabase', () => ({ from: (t) => mockDb.from(t), rpc: (...a) => mockDb.rpc(...a) }));
jest.mock('../auth', () => ({ requireAuth: (q, r, next) => next(), isSuperAdminUser: (u) => u.id === mockUsers[0].id, requireSuperAdmin: (q, r, next) => next() }));
jest.mock('../utils/office-push', () => ({ getKeys: async () => ({ public_key: 'k' }), pushTo: (...a) => mockPush(...a) }));
jest.mock('../utils/member-notify', () => ({ notifyMember: (...a) => mockNotify(...a) }));
const express = require('express');
const K = require('../utils/office-book');
const F = require('../utils/office-features');
const N = require('../utils/office-notify');
const [A, B, C] = mockUsers;

let server; let base; let clock; let now; let tick; const url = process.env.APP_URL;
beforeAll(async () => {
  process.env.APP_URL = 'https://hfs.example.test/'; const make = require('../routes/office-book');
  now = Date.parse('2026-01-10T12:00:00+09:00'); clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
  jest.doMock('../routes/office-book', () => (...a) => { const r = make(...a); tick = r.tick; return r; });
  const app = express(); app.use(express.json()); app.use((q, r, next) => { q.user = mockUsers.find((u) => u.id === q.headers['x-me']); next(); });
  app.use('/o', require('../routes/office')); await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); }); base = `http://127.0.0.1:${server.address().port}/o`;
});
afterAll(() => { clock.mockRestore(); if (url === undefined) delete process.env.APP_URL; else process.env.APP_URL = url; return new Promise((r) => { server.close(r); server.closeAllConnections(); }); });
let base0 = Date.parse('2026-01-10T12:00:00+09:00');
beforeEach(() => { base0 += 7 * 864e5; now = base0; mockDb.T.office_bookings = []; mockDb.T.office_profiles = []; mockPush.mockClear(); mockNotify.mockClear(); });   // 毎回 1 週間先の昼 12 時から
const call = async (who, path, body, method) => { const r = await fetch(base + path, { method: method || (body ? 'POST' : 'GET'), headers: { 'x-me': who.id, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) }); await new Promise((x) => setTimeout(x, 15)); return { status: r.status, ...(await r.json()) }; };
const jst = (t) => new Date(t + 9 * 3600000).toISOString().slice(0, 16);
const H = 3600000; const book = (who, more = {}) => call(who, '/book', { at: jst(now + 2 * H), min: 30, zone: 'meet', to: [B.id], note: 'ひみつの相談', ...more });
const later = async (ms) => { now += ms; await tick(); };
const to = () => mockNotify.mock.calls.map(([u]) => u.id);

test('日時は日本時間で読む。実在しない日・過去・遠すぎる日は断る', () => {
  expect(K.parseAt('2027-01-07T00:30')).toBe(Date.parse('2027-01-06T15:30:00Z')); for (const v of ['2027-02-30T10:00', '2027-01-07', '2027-01-07T25:00', null, 5]) expect(K.parseAt(v)).toBeNull();
  const t = Date.parse('2027-01-07T12:00:00Z'); expect(K.when(t, t + 30 * 60000)).toBe('1/7（木）21:00〜21:30'); expect(K.when(t, t + 4 * H)).toBe('1/7（木）21:00〜1/8（金）1:00');
  expect(K.checkTime('2027-01-07T21:00', 30, t)).toHaveProperty('error'); expect(K.checkTime('2027-01-07T21:00', 31, t - 1)).toHaveProperty('error'); expect(K.checkTime('2027-06-07T21:00', 30, t)).toHaveProperty('error'); expect(K.checkTime('2027-01-07T21:00', 30, t - 1)).toEqual({ start: t, end: t + 30 * 60000 });
});
test('文面：1行に1文・カレンダーのリンク・全体チャットにはひとことを書かない', () => {
  const b = { note: 'ひみつの相談', starts_at: '2027-01-07T12:00:00Z', ends_at: '2027-01-07T12:30:00Z' }; const u = 'https://hfs.example.test/office/';
  const self = K.bookText('Aさん', null, b, '作戦会議室', u, false); const all = K.bookText('[To:1]Aさん', 'Bさん', b, '作戦会議室', u, true);
  for (const t of [self, all, K.remindText('A', b, '作戦会議室', u)]) expect(t).toContain('ここから「作戦会議室」に入ってください');
  expect(self).toContain('内容：ひみつの相談'); expect(new URL(self.match(/https:\/\/calendar\S+/)[0]).searchParams.get('dates')).toBe('20270107T210000/20270107T213000');
  expect(decodeURIComponent(all)).not.toContain('ひみつ'); expect(all).toContain('Bさんが'); for (const t of [self, all, K.cancelText('A', 'B', b, 'x', false), K.cancelText('A', null, b, 'x', false), K.remindText('A', b, 'x', u)]) expect(t).not.toMatch(/。[^\n]/);
});
test('個室の予約：同じ時間なら別の部屋になり、全部うまると断る。だれでも・定員オーバーも断る（ADR 087）', async () => {
  expect((await book(A, { zone: 'six' })).bookings[0]).toMatchObject({ zone: 'six1', room: '6人部屋A' }); expect((await book(C, { zone: 'six' })).bookings[0].zone).toBe('six2');
  expect((await book(B, { zone: 'six', to: [A.id] })).error).toContain('全部予約'); expect((await book(A, { zone: 'six', open: true })).status).toBe(400); expect((await book(A, { zone: 'duo', to: [B.id, C.id] })).status).toBe(400);
  now += 1.9 * H; expect((await call(B, '/calls', { to: [A.id], zone: 'six' })).calls.find((c) => c.from === B.id).zone).toBe('six1'); now += H; const c = (await call(B, '/sync', { char: '03', x: 0, z: 20, face: 0, after: 0 })).calls; for (const x of c) await call(B, `/calls/${x.id}`, { answer: 'end' });
});
test('予約すると、呼んだ人にだけ見えて知らせが届く。10分前に全員へ1回、時間に会議がひらく', async () => {
  const r = await book(A); expect(r.status).toBe(200); expect(r.bookings[0]).toMatchObject({ host: A.id, to: [B.id], no: [], room: '作戦会議室' }); expect(to()).toEqual([B.id]); expect(mockNotify.mock.calls[0][1].chatwork).toContain('カレンダー登録');
  expect((await call(B, '/book')).bookings).toHaveLength(1); expect((await call(C, '/book')).bookings).toEqual([]);
  mockNotify.mockClear(); await later(H); expect(mockNotify).not.toHaveBeenCalled(); await later(51 * 60000); await later(60000); expect(to().sort()).toEqual([A.id, B.id].sort());
  await later(9 * 60000); const c = (await call(B, '/sync', { char: '03', x: 0, z: 20, face: 0, after: 0 })).calls; expect(c).toHaveLength(1); expect(c[0]).toMatchObject({ from: A.id, zone: 'meet', who: { [B.id]: 'wait' } });
  await call(A, `/calls/${c[0].id}`, { answer: 'end' });
});
test('夜に予約したら、朝8時に知らせる。知らせる前にとりやめたら、だれにも届かない', async () => {
  now += 11 * H; const at = jst(now + 14 * H); await book(A, { at }); await book(A, { at, zone: 'cafe', to: [C.id] }); expect(mockNotify).not.toHaveBeenCalled(); expect(mockPush).not.toHaveBeenCalled();
  const x = (await call(A, '/book')).bookings.find((b) => b.zone === 'cafe'); await call(A, `/book/${x.id}`, { act: 'cancel' }); await later(9 * H + 60000); expect(to()).toEqual([B.id]);
});
test('とりやめ・行けません', async () => {
  const id = (await book(A, { to: [B.id, C.id] })).bookings[0].id; mockNotify.mockClear(); mockPush.mockClear();
  expect((await call(B, `/book/${id}`, { act: 'cancel' })).status).toBe(400); expect((await call(A, `/book/${id}`, { act: 'no' })).status).toBe(400);
  expect((await call(B, `/book/${id}`, { act: 'no' })).bookings[0].no).toEqual([B.id]); expect(mockPush.mock.calls[0][0]).toEqual([A.id]);
  expect((await call(B, `/book/${id}`, { act: 'yes' })).bookings[0].no).toEqual([]); await call(B, `/book/${id}`, { act: 'no' });
  expect((await call(A, `/book/${id}`, { act: 'cancel' })).bookings).toEqual([]); expect(to()).toEqual([C.id]); expect((await call(B, `/book/${id}`, { act: 'yes' })).status).toBe(404);
});
test('同じ部屋の重なりは断る（同時に来ても1件だけ）。となり合う時間・別の部屋は取れる', async () => {
  const r = await Promise.all([book(A), book(B, { to: [C.id] }), book(C, { to: [A.id] })]); expect(r.map((x) => x.status).sort()).toEqual([200, 409, 409]); expect(JSON.stringify(r.filter((x) => x.status === 409))).not.toContain('ひみつ');
  expect((await book(A, { at: jst(now + 2.5 * H) })).status).toBe(200); expect((await book(A, { zone: 'cafe' })).status).toBe(200);
});
test('予約の15分前から、関係のない人はその部屋で会議をひらけない。呼ばれた人は先に入れる', async () => {
  const id = (await book(A)).bookings[0].id; expect((await call(B, `/book/${id}`, { act: 'go' })).status).toBe(409); now += 1.8 * H;
  expect((await call(C, '/calls', { to: [A.id], zone: 'meet' })).status).toBe(409); expect((await call(C, `/book/${id}`, { act: 'go' })).status).toBe(404);
  const g = await call(B, `/book/${id}`, { act: 'go' }); expect(g.calls.find((c) => c.id === g.call)).toMatchObject({ from: A.id, who: { [B.id]: 'wait' } }); expect((await call(A, `/book/${id}`, { act: 'go' })).call).toBe(g.call);
  await call(A, `/calls/${g.call}`, { answer: 'end' });
});
test('前の会議が続いていたら、終わってからひらく', async () => {
  const sync = (who) => call(who, '/sync', { char: '03', x: 0, z: 20, face: 0, after: 0 });
  await book(A); now += 1.6 * H; const c = (await call(C, '/calls', { to: [B.id], zone: 'meet' })).calls[0]; await call(B, `/calls/${c.id}`, { answer: 'join' });
  await later(0.4 * H); expect(mockDb.T.office_bookings[0].started_at ?? null).toBeNull(); expect((await call(A, `/book/${mockDb.T.office_bookings[0].id}`, { act: 'go' })).error).toContain('前の会議');
  await call(C, `/calls/${c.id}`, { answer: 'end' }); await later(60000); expect(mockDb.T.office_bookings[0].started_at).toBeTruthy(); const mine = (await sync(A)).calls; expect(mine).toHaveLength(1); await call(A, `/calls/${mine[0].id}`, { answer: 'end' });
});
test('知らせを切った人には送らない。機能を閉じると、APIも知らせも止まる', async () => {
  await N.set(B.id, 'book', false); await book(A, { to: [B.id, C.id] }); expect(to()).toEqual([C.id]); mockNotify.mockClear();
  await F.set('book', false); expect((await call(A, '/book')).status).toBe(410); expect((await book(A)).status).toBe(410); await later(1.9 * H); expect(mockNotify).not.toHaveBeenCalled(); await F.set('book', true);
});
test('メンバーの一覧に、あだ名のある人だけ本名を付ける', async () => {
  const m = (await call(A, '/state')).members; expect(m.find((x) => x.id === A.id)).toMatchObject({ name: 'たろう', real: '見本 太郎' }); expect(m.find((x) => x.id === B.id)).toMatchObject({ name: '見本', real: '' });
});
test('案内のリンクは、部屋ごとに違う。Chatwork・カレンダー・10分前・端末のお知らせとも', async () => {
  for (const zone of ['meet', 'cafe', 'edit']) {
    mockNotify.mockClear(); mockPush.mockClear(); const at = now; const link = `https://hfs.example.test/office/?go=${zone}`; const r = await book(A, { zone });
    const text = mockNotify.mock.calls[0][1].chatwork; expect(text.split('\n')).toContain(link); expect(new URL(text.match(/https:\/\/calendar\S+/)[0]).searchParams.get('location')).toBe(link); expect(new URL(r.bookings[0].cal).searchParams.get('location')).toBe(link);
    mockNotify.mockClear(); mockPush.mockClear(); await later(1.9 * H); expect(mockNotify).toHaveBeenCalledTimes(2); for (const [, t] of mockNotify.mock.calls) expect(t.chatwork.split('\n')).toContain(link);
    await later(0.1 * H); expect(mockPush.mock.calls.map(([, p]) => p.url)).toEqual([`/office/?go=${zone}`, `/office/?go=${zone}`]);
    const c = (await call(B, '/sync', { char: '03', x: 0, z: 20, face: 0, after: 0 })).calls[0]; expect(c.zone).toBe(zone); await call(A, `/calls/${c.id}`, { answer: 'end' }); now = at; mockDb.T.office_bookings = [];
  }
});
test('☝️ だれでも：全員の一覧に出て、時間になると「この指とまれ」がひらく。呼ぶ人なしでもよい', async () => {
  const sync = (who) => call(who, '/sync', { char: '03', x: 0, z: 20, face: 0, after: 0 });
  expect((await book(A, { to: [] })).status).toBe(400); const r = await book(A, { to: [], open: true }); expect(r.status).toBe(200); expect(r.bookings[0]).toMatchObject({ open: true, to: [], no: [] }); expect(mockNotify).not.toHaveBeenCalled(); const { id } = r.bookings[0];
  expect((await call(C, '/book')).bookings).toHaveLength(1); for (const act of ['cancel', 'no']) expect((await call(C, `/book/${id}`, { act })).status).toBe(400);
  await later(2 * H); let c = (await sync(C)).calls; expect(c).toHaveLength(1); expect(c[0]).toMatchObject({ open: true, from: A.id, who: {} });
  await call(C, `/calls/${c[0].id}`, { answer: 'join' }); await call(C, `/calls/${c[0].id}`, { answer: 'later' }); expect((await sync(B)).calls).toHaveLength(1);   // 1人が出ても、次の人を待つ
  await call(A, `/calls/${c[0].id}`, { answer: 'join' }); await later(20 * 60000); await sync(A); expect((await sync(B)).calls).toHaveLength(1);
  await call(A, `/calls/${c[0].id}`, { answer: 'end' }); expect((await sync(B)).calls).toEqual([]);
});
test('☝️ だれでも：だれも来なければ15分で指をしまう。呼んだ人・来られない人は、関係のない人に見せない', async () => {
  const { id } = (await book(A, { open: true })).bookings[0]; expect(to()).toEqual([B.id]); expect(mockNotify.mock.calls[0][1].chatwork).toContain('だれでもOK'); await call(B, `/book/${id}`, { act: 'no' });
  expect((await call(C, '/book')).bookings[0]).toMatchObject({ to: [], no: [] }); expect((await call(A, '/book')).bookings[0]).toMatchObject({ to: [B.id], no: [B.id] });
  now += 1.9 * H; const g = await call(C, `/book/${id}`, { act: 'go' }); expect(g.status).toBe(200); expect(g.calls[0].open).toBe(true); await later(0.1 * H + 14 * 60000);
  const sync = () => call(C, '/sync', { char: '03', x: 0, z: 20, face: 0, after: 0 }); expect((await sync()).calls).toHaveLength(1); now += 2 * 60000; expect((await sync()).calls).toEqual([]);
  await F.set('finger', false); expect((await book(A, { open: true, zone: 'cafe' })).status).toBe(410); await F.set('finger', true);
});
