// アクセス回数制限（utils/rate-limit.js）のテスト。
// 本物の express に server.js と同じ trust proxy 1 で載せ、上限だけ小さくして確かめる。

const express = require('express');
const rl = require('../utils/rate-limit');

let server;
let base;
const sessions = new Map(); // X-Test-Session → 疑似セッション
const calls = [];           // onLimit から既存経路へ渡された引数

beforeAll(async () => {
  const app = express();
  app.set('trust proxy', 1); // server.js と同じ
  app.use(express.json());
  // テスト用: X-Test-User があればログイン済み、X-Test-Session でセッションを共有
  app.use((req, _res, next) => {
    if (req.get('x-test-user')) req.user = { id: req.get('x-test-user') };
    const sid = req.get('x-test-session');
    if (sid) { if (!sessions.has(sid)) sessions.set(sid, {}); req.session = sessions.get(sid); }
    next();
  });

  const login = rl.createLoginRateLimit({ limit: 3 });
  const reauthPw = rl.createReauthPasswordRateLimit({ limit: 2 });
  const googleOnLimit = rl.buildGoogleLoginOnLimit({
    loginFail: (res, code, next) => { calls.push({ kind: 'loginFail', code, next }); res.redirect(`/login.html?error=${code}`); },
    reauthRedirect: (res, next, params) => { calls.push({ kind: 'reauth', next, params }); res.redirect('/haruka.html?reauth_error=' + params.reauth_error); },
  });
  const google = rl.createGoogleLoginRateLimit({ limit: 2, onLimit: googleOnLimit });
  const googleReauth = rl.createGoogleReauthRateLimit({ limit: 2, onLimit: googleOnLimit });
  const needUser = (req, res, next) => (req.user ? next() : res.status(401).end());
  app.post('/auth/login', login, (req, res) => (req.body?.ok ? res.json({ ok: true }) : res.status(401).json({ error: 'ng' })));
  app.post('/auth/reauth-password', (req, res, next) => (req.user ? next() : res.status(401).end()), reauthPw, (_req, res) => res.status(401).json({ error: 'ng' }));
  app.get('/auth/google', google, (_req, res) => res.json({ ok: true }));
  app.get('/auth/google/reauth', needUser, googleReauth, (_req, res) => res.json({ ok: true }));
  // 本番と同じく callback には掛けない
  app.get('/auth/google/callback', (_req, res) => res.json({ ok: true }));
  // IP が判定できないとき用（req.ip を消してから通す）
  const loginNoIp = rl.createLoginRateLimit({ limit: 1 });
  app.post('/no-ip', (req, _res, next) => { Object.defineProperty(req, 'ip', { value: '' }); Object.defineProperty(req, 'socket', { value: {} }); next(); }, loginNoIp, (_req, res) => res.status(401).json({ error: 'ng' }));
  app.get('/api/haruka/creatives', (_req, res) => res.json({ ok: true }));

  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});

afterAll(() => new Promise((r) => server.close(r)));
beforeEach(() => { calls.length = 0; });

const call = (path, { method = 'GET', xff, user, session, body } = {}) => fetch(base + path, {
  method,
  redirect: 'manual',
  headers: {
    'content-type': 'application/json',
    ...(xff ? { 'x-forwarded-for': xff } : {}),
    ...(user ? { 'x-test-user': user } : {}),
    ...(session ? { 'x-test-session': session } : {}),
  },
  body: method === 'POST' ? JSON.stringify(body || {}) : undefined,
});

describe('ログインの回数制限（IP ごと）', () => {
  test('失敗が上限までは通り、超えると 429 と日本語メッセージ', async () => {
    const ip = '203.0.113.10';
    for (let i = 0; i < 3; i++) expect((await call('/auth/login', { method: 'POST', xff: ip })).status).toBe(401);
    const res = await call('/auth/login', { method: 'POST', xff: ip });
    expect(res.status).toBe(429);
    const data = await res.json();
    expect(data.error).toBe(rl.RATE_LIMIT_MESSAGE);
    expect(data.error).toMatch(/しばらく待ってから/);
    expect(data.code).toBe('rate_limited');
    expect(data.retry_after_sec).toBeGreaterThan(0);
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
  });

  test('成功したログインは数えない（同じ Wi-Fi から大勢が入っても枠を食わない）', async () => {
    const ip = '203.0.113.11';
    for (let i = 0; i < 10; i++) expect((await call('/auth/login', { method: 'POST', xff: ip, body: { ok: true } })).status).toBe(200);
    expect((await call('/auth/login', { method: 'POST', xff: ip })).status).toBe(401);
  });

  test('X-Forwarded-For の先頭を書き換えても別人扱いにならない（直前のプロキシが付けた末尾の値で数える）', async () => {
    const edge = '203.0.113.20';
    for (let i = 0; i < 3; i++) {
      expect((await call('/auth/login', { method: 'POST', xff: `10.0.0.${i}, ${edge}` })).status).toBe(401);
    }
    expect((await call('/auth/login', { method: 'POST', xff: `10.0.0.99, ${edge}` })).status).toBe(429);
  });

  test('別の IP は別に数える', async () => {
    expect((await call('/auth/login', { method: 'POST', xff: '203.0.113.30' })).status).toBe(401);
  });
});

describe('パスワード再認証の回数制限（ユーザーごと・IP 共有枠とは別）', () => {
  test('同じ IP でも別ユーザーは別に数える', async () => {
    const ip = '203.0.113.40';
    for (let i = 0; i < 2; i++) expect((await call('/auth/reauth-password', { method: 'POST', xff: ip, user: 'a1' })).status).toBe(401);
    expect((await call('/auth/reauth-password', { method: 'POST', xff: ip, user: 'a1' })).status).toBe(429);
    expect((await call('/auth/reauth-password', { method: 'POST', xff: ip, user: 'a2' })).status).toBe(401);
    // ログインの IP 枠も食っていない
    expect((await call('/auth/login', { method: 'POST', xff: ip })).status).toBe(401);
  });
});

describe('Google ログインの回数制限', () => {
  test('開始（/auth/google）は loginFail に next を渡し、進行中の状態を消す', async () => {
    const ip = '198.51.100.1';
    sessions.set('s1', { googleLoginNonce: 'n', googleReauthUserId: 'leftover' });
    for (let i = 0; i < 2; i++) expect((await call('/auth/google', { xff: ip })).status).toBe(200);
    const res = await call('/auth/google?next=%2Fharuka.html%3Fcreative%3D1', { xff: ip, session: 's1' });
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('/login.html?error=rate_limited');
    // /auth/google はセッションに再認証の印が残っていても再認証扱いにしない
    expect(calls).toEqual([{ kind: 'loginFail', code: 'rate_limited', next: '/haruka.html?creative=1' }]);
    expect(sessions.get('s1')).toEqual({});
  });

  test('戻り（callback）には掛けない（Google で認証を終えた人を捨てない）', async () => {
    const ip = '198.51.100.1'; // 上のテストで開始の枠を使い切った IP
    for (let i = 0; i < 10; i++) expect((await call('/auth/google/callback', { xff: ip })).status).toBe(200);
  });

  test('再認証はユーザーごとの別枠で、reauthRedirect に req.query.next を渡す', async () => {
    const ip = '198.51.100.2';
    sessions.set('s2', { googleLoginNonce: 'n', googleReauthUserId: 'r1' });
    for (let i = 0; i < 2; i++) expect((await call('/auth/google/reauth', { xff: ip, user: 'r1' })).status).toBe(200);
    const res = await call('/auth/google/reauth?next=%2Fharuka.html%3Fpage%3Dpayout', { xff: ip, user: 'r1', session: 's2' });
    expect(res.status).toBe(302);
    expect(calls).toEqual([{ kind: 'reauth', next: '/haruka.html?page=payout', params: { reauth_error: 'rate_limited' } }]);
    expect(sessions.get('s2')).toEqual({});
    // 同じ IP の別ユーザー・同じ IP の Google ログイン開始は影響なし
    expect((await call('/auth/google/reauth', { xff: ip, user: 'r2' })).status).toBe(200);
    expect((await call('/auth/google', { xff: ip })).status).toBe(200);
  });
});

describe('振込 onLimit（銀行接続の判定）', () => {
  const handler = (req, res) => rl.buildBankOnLimit({
    redirectBack: (r, next, params) => { r.out = { next, params }; },
  })(req, res, 60000);
  const fakeRes = () => ({ headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } });

  test.each(['/connect', '/connect/'])('GET /bank%s は接続中の状態を消して redirectBack に next を渡す', (p) => {
    const res = fakeRes();
    const session = { aozoraConnectNonce: 'a', aozoraOidcNonce: 'b', other: 1 };
    handler({ method: 'GET', baseUrl: '/api/haruka/admin/bank', path: p, query: { next: '/haruka.html?page=payout' }, session }, res);
    expect(res.out).toEqual({ next: '/haruka.html?page=payout', params: { bank_error: 'rate_limited' } });
    expect(session).toEqual({ other: 1 });
  });

  test('それ以外は JSON の 429', () => {
    const res = fakeRes();
    handler({ method: 'GET', baseUrl: '/api/haruka/admin/bank', path: '/connection', query: {} }, res);
    expect(res.code).toBe(429);
    expect(res.body.code).toBe('rate_limited');
  });
});

describe('既定の上限（普通の使い方では届かない緩さ）', () => {
  test('値', () => {
    expect(rl.LIMITS.login).toEqual({ windowMs: 15 * 60 * 1000, limit: 300 });
    expect(rl.LIMITS.register).toEqual({ windowMs: 15 * 60 * 1000, limit: 100 });
    expect(rl.LIMITS.reauthPw).toEqual({ windowMs: 15 * 60 * 1000, limit: 30 });
    expect(rl.LIMITS.googleLogin).toEqual({ windowMs: 15 * 60 * 1000, limit: 200 });
    expect(rl.LIMITS.googleReauth).toEqual({ windowMs: 15 * 60 * 1000, limit: 30 });
    expect(rl.LIMITS.bank).toEqual({ windowMs: 60 * 1000, limit: 60 });
    expect(rl.LIMITS.meishiIntake).toEqual({ windowMs: 60 * 1000, limit: 60 });
  });

  test('IP の鍵: IPv4 射影を外し、IPv6 は /64 でまとめる', () => {
    expect(rl.ipKey({ ip: '::ffff:203.0.113.5' })).toBe('ip:203.0.113.5');
    expect(rl.ipKey({ ip: '2001:db8:abcd:1200::1' })).toBe(rl.ipKey({ ip: '2001:db8:abcd:1200:ffff::2' }));
    expect(rl.ipKey({ ip: '2001:db8:abcd:1200::1' })).not.toBe(rl.ipKey({ ip: '2001:db8:abcd:1201::1' }));
    expect(rl.userKey({ user: { id: 7 }, ip: '1.2.3.4' })).toBe('u:7');
    expect(rl.userKey({ ip: '1.2.3.4' })).toBe('ip:1.2.3.4');
    expect(rl.ipKey({ ip: '', socket: {} })).toBeNull();
    expect(rl.userKey({ ip: '' })).toBeNull();
  });

  test('IP が判定できないときは共有の鍵にまとめず、警告して制限をスキップ', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    for (let i = 0; i < 5; i++) expect((await call('/no-ip', { method: 'POST' })).status).toBe(401);
    expect(warn.mock.calls.some((c) => /制限をスキップ/.test(String(c[0])))).toBe(true);
    warn.mockRestore();
  });

  test('ログイン系以外の API には掛けていない', async () => {
    for (let i = 0; i < 20; i++) expect((await call('/api/haruka/creatives', { xff: '203.0.113.10' })).status).toBe(200);
  });
});

describe('失敗だけ数える制限（名刺アプリからの受け取り口・ADR 064）', () => {
  const fakeRes = () => ({ headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } });
  const reqOf = (ip) => ({ ip, method: 'POST', baseUrl: '/intake/meishi', path: '/v1' });
  /** 入口を通れたか（通れたら true、429 なら false） */
  const passes = (limiter, ip) => {
    let passed = false;
    const res = fakeRes();
    limiter.guard(reqOf(ip), res, () => { passed = true; });
    return passed ? true : res;
  };

  let warn;
  beforeEach(() => { warn = jest.spyOn(console, 'warn').mockImplementation(() => {}); });
  afterEach(() => warn.mockRestore());

  test('失敗を数えなければ、何通通しても止めない（同時に届いても同じ）', () => {
    const limiter = rl.createFailureLimiter({ name: 't', windowMs: 60000, limit: 3 });
    for (let i = 0; i < 500; i++) expect(passes(limiter, '203.0.113.7')).toBe(true);
    expect(limiter.size()).toBe(0);
  });

  test('失敗が上限に達した接続元だけ、窓が明けるまで 429。明けたらまた通る', () => {
    let t = 1_000_000;
    const limiter = rl.createFailureLimiter({ name: 't', windowMs: 60000, limit: 3, now: () => t });
    for (let i = 0; i < 2; i++) limiter.fail(reqOf('203.0.113.7'));
    expect(passes(limiter, '203.0.113.7')).toBe(true);
    limiter.fail(reqOf('203.0.113.7'));
    t += 20000;
    const res = passes(limiter, '203.0.113.7');
    expect(res.code).toBe(429);
    expect(res.body).toMatchObject({ code: 'rate_limited', retry_after_sec: 40 });
    expect(res.headers['Retry-After']).toBe('40');
    // ほかの接続元は止めない
    expect(passes(limiter, '203.0.113.8')).toBe(true);
    t += 40000;
    expect(passes(limiter, '203.0.113.7')).toBe(true);
    expect(limiter.size()).toBe(0);
  });

  test('窓は、最初の失敗から数える（失敗が続いても延びない）', () => {
    let t = 0;
    const limiter = rl.createFailureLimiter({ name: 't', windowMs: 60000, limit: 2, now: () => t });
    limiter.fail(reqOf('203.0.113.7'));
    t = 59000;
    limiter.fail(reqOf('203.0.113.7'));
    expect(passes(limiter, '203.0.113.7').code).toBe(429);
    t = 60000;
    expect(passes(limiter, '203.0.113.7')).toBe(true);
  });

  test('接続元を判定できないときは、数えずに通す（全員を 1 つにまとめて止めない）', () => {
    const limiter = rl.createFailureLimiter({ name: 't', windowMs: 60000, limit: 1 });
    for (let i = 0; i < 5; i++) limiter.fail(reqOf(''));
    expect(passes(limiter, '')).toBe(true);
    expect(limiter.size()).toBe(0);
  });

  test('覚えておく接続元の数には上限がある（メモリを食いつぶさない）', () => {
    let t = 0;
    const limiter = rl.createFailureLimiter({ name: 't', windowMs: 60000, limit: 1, maxKeys: 3, now: () => t });
    for (let i = 1; i <= 3; i++) limiter.fail(reqOf(`203.0.113.${i}`));
    expect(limiter.size()).toBe(3);
    // 窓が明けたものから忘れる
    t = 61000;
    limiter.fail(reqOf('203.0.113.4'));
    expect(limiter.size()).toBe(1);
    // 明けていなくても、上限を超えたら古い順に忘れる
    for (let i = 5; i <= 9; i++) limiter.fail(reqOf(`203.0.113.${i}`));
    expect(limiter.size()).toBe(3);
    expect(passes(limiter, '203.0.113.9').code).toBe(429);
    expect(passes(limiter, '203.0.113.4')).toBe(true);
  });
});
