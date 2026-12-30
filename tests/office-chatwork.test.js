/** 会議の呼び出しを、本人の名前で Chatwork へ送る（ADR 075） */
const fakeDb = require('./helpers/fake-office-db');
const mockUsers = fakeDb.sampleUsers();
const mockDb = fakeDb(mockUsers);
const mockNotify = jest.fn(async () => ({ ok: true }));
const mockSystem = jest.fn(async () => ({ ok: true }));
const mockHttp = { get: jest.fn(), post: jest.fn() };
jest.mock('axios', () => mockHttp);
jest.mock('../supabase', () => ({ from: (t) => mockDb.from(t), rpc: (...a) => mockDb.rpc(...a) }));
jest.mock('../auth', () => ({ requireAuth: (q, r, next) => next(), requireSuperAdmin: (q, r, next) => (q.user === mockUsers[0] ? next() : r.status(403).json({})), isSuperAdminUser: (u) => u === mockUsers[0] }));
jest.mock('../utils/office-push', () => ({ getKeys: async () => ({ public_key: 'k' }), pushTo: async () => 1 }));
jest.mock('../utils/member-notify', () => ({ notifyMember: (...a) => mockNotify(...a) }));
jest.mock('../notifications', () => ({ sendChatworkRoom: (...a) => mockSystem(...a) }));
const express = require('express');
const U = require('../utils/office');
const C = require('../utils/office-chatwork');
const CW = require('../lib/chatwork-oauth');
const [A, B, D] = mockUsers; A.chatwork_dm_id = '101'; B.chatwork_dm_id = '102'; D.chatwork_dm_id = '103';

const ENV = { APP_URL: 'https://hfs.example.test/', CHATWORK_OAUTH_CLIENT_ID: 'cid', CHATWORK_OAUTH_CLIENT_SECRET: 'sec', GCAL_TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64') };
const old = Object.fromEntries(Object.keys(ENV).map((k) => [k, process.env[k]]));
let server; let base; let session = {}; let contacts; let refuse; let refresh;
beforeAll(async () => {
  Object.assign(process.env, ENV); jest.spyOn(U, 'canAnnounce').mockReturnValue(true); jest.spyOn(console, 'warn').mockImplementation(() => {}); jest.spyOn(console, 'error').mockImplementation(() => {});
  const app = express(); app.use(express.json());
  app.use((q, r, next) => { q.user = mockUsers.find((u) => u.id === q.headers['x-me']); q.session = session; next(); });
  app.use('/o', require('../routes/office')); app.use('/oauth', require('../routes/oauth')); app.use('/n', require('../routes/chatwork-name'));
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); }); base = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => { jest.restoreAllMocks(); for (const [k, v] of Object.entries(old)) if (v === undefined) delete process.env[k]; else process.env[k] = v; return new Promise((r) => { server.close(r); server.closeAllConnections(); }); });
beforeEach(() => {
  mockDb.T.user_oauth_tokens.length = 0; mockDb.T.system_settings.length = 0; jest.clearAllMocks(); for (const k of Object.keys(session)) delete session[k];
  contacts = [{ account_id: 102, room_id: 9102 }]; refuse = []; refresh = { status: 200, data: { access_token: 'new-access', refresh_token: 'new-refresh', expires_in: 1800 } };
  mockHttp.get.mockImplementation(async (u) => (u.endsWith('/me') ? { status: 200, data: { account_id: 101 } } : { status: 200, data: contacts }));
  mockHttp.post.mockImplementation(async (u) => (u.includes('/token') ? refresh : { status: refuse.some((r) => u.includes(`/rooms/${r}/`)) ? 403 : 200, data: {} }));
});
const call = async (who, path, body, method = body ? 'POST' : 'GET') => { const r = await fetch(base + path, { method, redirect: 'manual', headers: { 'x-me': who.id, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) }); return { status: r.status, to: r.headers.get('location'), ...(await r.json().catch(() => ({}))) }; };
const link = (t = {}) => CW.save(A.id, { access_token: 'acc-1', refresh_token: 'ref-1', expires_in: 1800, ...t });
const posts = () => mockHttp.post.mock.calls.filter(([u]) => u.includes('/rooms/')).map(([u, b, o]) => ({ room: u.match(/rooms\/(\d+)/)[1], text: b.get('body'), auth: o.headers.Authorization }));
const send = (rows) => C.sendCall(A, rows, '作戦会議室', 'https://hfs.example.test/office/');

test('つないだ本人の名前で、コンタクトの人の個別チャットへ送る', async () => {
  await link(); await C.setRoom('555'); await send([B]);
  expect(posts()).toHaveLength(1); expect(posts()[0]).toMatchObject({ room: '9102', auth: 'Bearer acc-1' }); expect(posts()[0].text).not.toMatch(/。[^\n]/);
  expect(mockSystem).not.toHaveBeenCalled(); expect(mockNotify).not.toHaveBeenCalled();
});
test('個別に送れない人だけ、全体チャットへ宛先つきで1通。本人の名前で出せなければ、システムの名前', async () => {
  const E = { ...D, id: 'e', chatwork_dm_id: '104' };
  await link(); await C.setRoom('555'); await send([B, D, E]);
  expect(posts().map((p) => p.room)).toEqual(['9102', '555']); expect(posts()[1].text).toMatch(/^\[To:103\].+\n\[To:104\]/); expect(posts()[1].text).not.toContain('[To:102]');
  refuse = ['555']; await send([D]); expect(mockSystem).toHaveBeenCalledTimes(1); expect(mockSystem.mock.calls[0][0]).toBe('555'); expect(mockNotify).not.toHaveBeenCalled();
});
test('つないでいない人の呼び出しも、全体チャットへ。部屋が決まっていなければ、今までどおり', async () => {
  await C.setRoom('555'); await send([B, D]); expect(posts()).toEqual([]); expect(mockSystem).toHaveBeenCalledTimes(1);
  expect(mockSystem.mock.calls[0][1]).toContain(U.callName(A)); await C.setRoom(''); await send([B]); expect(mockSystem).toHaveBeenCalledTimes(1);
  expect(mockNotify).toHaveBeenCalledTimes(1); expect(mockNotify.mock.calls[0][2]).toEqual({ privateOnly: true, noForward: true });
});
test('Chatwork の番号が無い人と、全体チャットにも出せなかった人は、今までどおりの個別へ', async () => {
  await C.setRoom('555'); await send([B, { ...D, chatwork_dm_id: '' }]); expect(mockNotify).toHaveBeenCalledTimes(1); expect(mockNotify.mock.calls[0][0].id).toBe(D.id);
  mockSystem.mockResolvedValueOnce({ ok: false }); await send([B]); expect(mockNotify).toHaveBeenCalledTimes(2);
});
test('会議に呼ぶとここを通り、ひとことは書かない。手紙は全体チャットへ出さない', async () => {
  await C.setRoom('555'); await call(A, '/o/calls', { to: [B.id], zone: 'meet', note: '内緒の相談' }); await new Promise((r) => { setTimeout(r, 30); });
  expect(mockSystem).toHaveBeenCalledTimes(1); expect(mockSystem.mock.calls[0][1]).not.toContain('内緒の相談');
  await call(A, '/o/letters', { to: D.id, item: 'coffee', body: 'いつもありがとう' }); await new Promise((r) => { setTimeout(r, 30); });
  expect(mockSystem).toHaveBeenCalledTimes(1); expect(mockNotify).toHaveBeenCalledTimes(1);
});
test('許可は暗号にして置く。古くなったら1回だけ更新し、許可が切れていたら消す', async () => {
  await link({ expires_in: 1 }); expect(JSON.stringify(mockDb.T.user_oauth_tokens)).not.toMatch(/acc-1|ref-1/);
  expect(await Promise.all([CW.accessToken(A.id), CW.accessToken(A.id)])).toEqual(['new-access', 'new-access']); expect(mockHttp.post).toHaveBeenCalledTimes(1);
  expect(await CW.accessToken(A.id)).toBe('new-access'); expect(await CW.accessToken(B.id)).toBe(null);
  await link({ expires_in: 1 }); refresh = { status: 400, data: { error: 'invalid_grant' } }; await expect(CW.accessToken(A.id)).rejects.toThrow('invalid_grant'); expect(await CW.stored(A.id)).toBe(null);
  await link({ expires_in: 1 }); refresh = { status: 500, data: {} }; await send([B]); expect(await CW.stored(A.id)).not.toBe(null); expect(mockNotify).toHaveBeenCalledTimes(1);
});
test('つなぐ：合言葉が合い、登録と同じアカウントのときだけ保存する', async () => {
  const go = async (who) => new URL((await call(who, '/oauth/chatwork/start')).to).searchParams;
  const q = await go(A); expect(q.get('redirect_uri')).toBe('https://hfs.example.test/oauth/chatwork/callback'); expect(q.get('scope')).not.toMatch(/messages:read|read_write/);
  expect((await call(A, '/oauth/chatwork/callback?code=x&state=bad')).to).toBe('/office/?chatwork=retry'); expect((await call(A, `/oauth/chatwork/callback?code=x&state=${q.get('state')}`)).to).toBe('/office/?chatwork=retry');
  expect((await call(A, `/oauth/chatwork/callback?error=access_denied&state=${(await go(A)).get('state')}`)).to).toBe('/office/?chatwork=denied');
  expect((await call(B, `/oauth/chatwork/callback?code=x&state=${(await go(B)).get('state')}`)).to).toBe('/office/?chatwork=other'); expect(mockDb.T.user_oauth_tokens).toHaveLength(0);
  expect((await call(A, `/oauth/chatwork/callback?code=x&state=${(await go(A)).get('state')}`)).to).toBe('/office/?chatwork=connected');
  expect(await call(A, '/o/chatwork')).toMatchObject({ ready: true, connected: true, room: '' }); await call(A, '/o/chatwork/off', {}); expect((await call(A, '/o/chatwork')).connected).toBe(false);
});
test('全体チャットの部屋は、最高管理者だけが見て変えられる', async () => {
  expect((await call(B, '/o/chatwork/room', { url: '1' }, 'PUT')).status).toBe(403); expect(await call(B, '/o/chatwork')).not.toHaveProperty('room');
  expect((await call(A, '/o/chatwork/room', { url: 'https://www.chatwork.com/#!rid555-123' }, 'PUT')).room).toBe('555'); expect((await call(A, '/o/chatwork/room', { url: 'https://example.com/#!rid5' }, 'PUT')).status).toBe(400);
  expect((await call(A, '/o/chatwork')).room).toBe('555'); expect((await call(A, '/o/chatwork/room', { url: '' }, 'PUT')).room).toBe('');
});
test('本番のように APP_URL が無くても、Railway の住所で動く', async () => {
  const had = process.env.RAILWAY_PUBLIC_DOMAIN; delete process.env.APP_URL; process.env.RAILWAY_PUBLIC_DOMAIN = 'hfs.example.test';
  try {
    expect((await call(A, '/o/chatwork')).ready).toBe(true); expect(new URL((await call(A, '/oauth/chatwork/start')).to).searchParams.get('redirect_uri')).toBe('https://hfs.example.test/oauth/chatwork/callback');
    jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 864e5);
    await call(D, '/o/letters', { to: B.id, item: 'coffee', body: 'おつかれさま' }); await new Promise((r) => { setTimeout(r, 30); });
    expect(mockNotify).toHaveBeenCalledTimes(1); expect(mockNotify.mock.calls[0][1].chatwork).toContain('https://hfs.example.test/office/');
  } finally { Date.now.mockRestore?.(); process.env.APP_URL = ENV.APP_URL; if (had === undefined) delete process.env.RAILWAY_PUBLIC_DOMAIN; else process.env.RAILWAY_PUBLIC_DOMAIN = had; }
});
test('戻り先は、いま開いている住所。知らない住所なら既定へ', async () => {
  const had = process.env.GOOGLE_LOGIN_ALLOWED_HOSTS; process.env.GOOGLE_LOGIN_ALLOWED_HOSTS = 'a.example.test,b.example.test'; const uri = (h) => new URL(CW.consentUrl('s', h)).searchParams.get('redirect_uri');
  try {
    expect(uri('b.example.test')).toBe('https://b.example.test/oauth/chatwork/callback'); expect(uri('evil.example')).toBe('https://hfs.example.test/oauth/chatwork/callback');
    await CW.exchange('x', 'b.example.test'); expect(mockHttp.post.mock.calls[0][1].get('redirect_uri')).toBe('https://b.example.test/oauth/chatwork/callback');
  } finally { if (had === undefined) delete process.env.GOOGLE_LOGIN_ALLOWED_HOSTS; else process.env.GOOGLE_LOGIN_ALLOWED_HOSTS = had; }
});
test('準備ができていなければ休眠する', async () => {
  delete process.env.CHATWORK_OAUTH_CLIENT_ID; expect(await call(A, '/o/chatwork')).toMatchObject({ ready: false, connected: false }); expect((await call(A, '/oauth/chatwork/start')).to).toBe('/office/?chatwork=off'); process.env.CHATWORK_OAUTH_CLIENT_ID = 'cid';
});
test('通知用の許可は、会議の呼び出し用とは別に置く。片方をやめても、もう片方は残る（ADR 087）', async () => {
  const start = await call(A, '/oauth/chatwork/start?purpose=notify'); const u = new URL(start.to);
  expect(u.searchParams.get('scope')).toBe('users.profile.me:read rooms.messages:write offline_access');
  refresh = { status: 200, data: { access_token: 'n-1', refresh_token: 'nr-1', expires_in: 1800 } };
  const back = await call(A, `/oauth/chatwork/callback?code=c&state=${u.searchParams.get('state')}`);
  expect(back.to).toBe('/haruka.html?page=chatwork&chatwork=connected');
  expect(await CW.accessToken(A.id, CW.NOTIFY)).toBe('n-1'); expect(await CW.accessToken(A.id)).toBe(null);
  await link(); expect((await call(A, '/n')).connected).toBe(true); expect((await call(B, '/n')).connected).toBe(false);
  await call(A, '/n/off', {}); expect((await call(A, '/n')).connected).toBe(false); expect(await CW.accessToken(A.id)).toBe('acc-1');
});
test('通知用: 登録してある Chatwork と別のアカウントなら、つながない', async () => {
  mockHttp.get.mockImplementation(async () => ({ status: 200, data: { account_id: 999 } }));
  const u = new URL((await call(A, '/oauth/chatwork/start?purpose=notify')).to);
  expect((await call(A, `/oauth/chatwork/callback?code=c&state=${u.searchParams.get('state')}`)).to).toBe('/haruka.html?page=chatwork&chatwork=other');
  expect(await CW.stored(A.id, CW.NOTIFY)).toBe(null);
});
