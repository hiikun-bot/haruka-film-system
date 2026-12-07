/**
 * 🔐 パスキー（顔認証・指紋でログイン）ADR 062
 *  - utils/passkey.js の小さな部品
 *  - routes/passkeys.js（登録・一覧・削除）… 本人のものだけ触れる・許可外ホストでは登録させない
 */
const mockState = { rows: [], lastDelete: null };
jest.mock('../supabase', () => {
  const q = (table) => {
    const f = { filters: {} };
    const api = {
      select() { return api; },
      eq(k, v) { f.filters[k] = v; return api; },
      order() { return Promise.resolve({ data: mockState.rows.filter((r) => r.user_id === f.filters.user_id), error: null }); },
      insert(row) { f.insert = row; return api; },
      delete() { f.del = true; return api; },
      single() { mockState.rows.push({ id: 'new', ...f.insert }); return Promise.resolve({ data: { id: 'new', device_name: f.insert.device_name }, error: null }); },
      then(res, rej) {
        if (f.del) {
          mockState.lastDelete = { ...f.filters };
          const hit = mockState.rows.filter((r) => r.id === f.filters.id && r.user_id === f.filters.user_id);
          mockState.rows = mockState.rows.filter((r) => !hit.includes(r));
          return Promise.resolve({ data: hit.map((r) => ({ id: r.id })), error: null }).then(res, rej);
        }
        return Promise.resolve({ data: mockState.rows.filter((r) => r.user_id === f.filters.user_id), error: null }).then(res, rej);
      },
    };
    return api;
  };
  return { from: q };
});
jest.mock('@simplewebauthn/server', () => ({
  generateRegistrationOptions: jest.fn(async (o) => ({ challenge: 'chal-1', rp: { id: o.rpID }, authenticatorSelection: o.authenticatorSelection, excludeCredentials: o.excludeCredentials })),
  verifyRegistrationResponse: jest.fn(async () => ({ verified: true, registrationInfo: { credential: { id: 'cred-A', publicKey: new Uint8Array([1, 2, 3]), counter: 0, transports: ['internal'] }, credentialBackedUp: true } })),
}));

const P = require('../utils/passkey');
const express = require('express');

describe('utils/passkey', () => {
  const env = { NODE_ENV: 'production', GOOGLE_LOGIN_ALLOWED_HOSTS: 'hfs.example.com,app.example.com' };
  test('許可リストのホストだけ rpID になる', () => {
    expect(P.resolveRp('hfs.example.com', env)).toEqual({ rpID: 'hfs.example.com', origin: 'https://hfs.example.com' });
    expect(P.resolveRp('HTTPS://App.Example.com/', env)).toEqual({ rpID: 'app.example.com', origin: 'https://app.example.com' });
    expect(P.resolveRp('evil.example.net', env)).toBeNull();
    expect(P.resolveRp('', env)).toBeNull();
  });
  test('localhost は http・ポートは rpID から外す', () => {
    expect(P.resolveRp('localhost:3000', { NODE_ENV: 'development' })).toEqual({ rpID: 'localhost', origin: 'http://localhost:3000' });
  });
  test('challenge は 1 回だけ・5 分で切れる', () => {
    const s = { k: { challenge: 'x', at: 1000 } };
    expect(P.takeChallenge(s, 'k', 2000)).toEqual({ challenge: 'x', at: 1000 });
    expect(P.takeChallenge(s, 'k', 2000)).toBeNull();
    const old = { k: { challenge: 'x', at: 0 } };
    expect(P.takeChallenge(old, 'k', P.CHALLENGE_TTL_MS + 1)).toBeNull();
    expect(old.k).toBeUndefined();
  });
  test('端末名', () => {
    expect(P.deviceLabel('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit Version/18.0 Mobile Safari/604.1')).toBe('iPhone（Safari）');
    expect(P.deviceLabel('Mozilla/5.0 (Linux; Android 15) Chrome/131.0 Mobile Safari/537.36')).toBe('Android（Chrome）');
    expect(P.cleanName('  仕事用\u0007スマホ ', '')).toBe('仕事用スマホ');
    expect(P.cleanName('', 'Windows NT 10.0 Edg/131')).toBe('Windows（Edge）');
  });
});

describe('routes/passkeys', () => {
  let server; let base; let session;
  const user = { id: 'u1', email: 'a@example.com', nickname: 'あ' };
  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    app.use((req, res, next) => { req.isAuthenticated = () => true; req.user = user; req.session = session; next(); });
    app.use('/p', require('../routes/passkeys'));
    await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
    base = 'http://127.0.0.1:' + server.address().port;
    process.env.GOOGLE_LOGIN_ALLOWED_HOSTS = '127.0.0.1:' + server.address().port;   // fetch は Host を書き換えられないので、開いたポートを許可する
  });
  afterAll(() => { delete process.env.GOOGLE_LOGIN_ALLOWED_HOSTS; return new Promise((r) => server.close(r)); });
  beforeEach(() => { session = { reauth_at: Date.now() }; mockState.rows = [{ id: 'k1', user_id: 'u1', credential_id: 'old' }, { id: 'k2', user_id: 'u2', credential_id: 'other' }]; });

  const call = (method, p, body) => fetch(base + p, {
    method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
  });

  test('一覧は自分のものだけ', async () => {
    const r = await call('GET', '/p/');
    const j = await r.json();
    expect(j.items.map((x) => x.id)).toEqual(['k1']);
    expect(j.ready).toBe(true);
  });

  test('登録：顔認証必須・登録済みは除外・セッションに challenge', async () => {
    const r = await call('POST', '/p/register/options');
    const j = await r.json();
    expect(r.status).toBe(200);
    expect(j.authenticatorSelection).toEqual({ residentKey: 'required', userVerification: 'required' });
    expect(j.excludeCredentials.map((c) => c.id)).toEqual(['old']);
    expect(session.passkey_reg.challenge).toBe('chal-1');
    const v = await call('POST', '/p/register/verify', { response: { id: 'cred-A' }, name: '' });
    expect(v.status).toBe(200);
    const saved = mockState.rows.find((x) => x.credential_id === 'cred-A');
    expect(saved).toMatchObject({ user_id: 'u1', public_key: 'AQID', backed_up: true, transports: ['internal'] });
    expect(session.passkey_reg).toBeUndefined();
  });

  test('HFS アカウントの再認証が 10 分以内でなければ登録させない（IP 自動ログイン・開きっぱなし対策）', async () => {
    session = {};
    const r = await call('POST', '/p/register/options');
    expect(r.status).toBe(401);
    expect((await r.json()).code).toBe('reauth_required');
    expect(session.passkey_reg).toBeUndefined();
    session = { reauth_at: Date.now() - 11 * 60 * 1000, passkey_reg: { challenge: 'chal-1', at: Date.now() } };
    const v = await call('POST', '/p/register/verify', { response: { id: 'cred-B' } });
    expect(v.status).toBe(401);
    expect(mockState.rows.find((x) => x.credential_id === 'cred-B')).toBeUndefined();
  });

  test('challenge なしの verify は断る', async () => {
    const v = await call('POST', '/p/register/verify', { response: {} });
    expect(v.status).toBe(400);
  });

  test('許可外のホストでは登録を始めない', async () => {
    const keep = process.env.GOOGLE_LOGIN_ALLOWED_HOSTS;
    process.env.GOOGLE_LOGIN_ALLOWED_HOSTS = 'hfs.example.com';
    try {
      const r = await call('POST', '/p/register/options');
      expect(r.status).toBe(400);
      expect(session.passkey_reg).toBeUndefined();
    } finally { process.env.GOOGLE_LOGIN_ALLOWED_HOSTS = keep; }
  });

  test('他人のパスキーは消せない', async () => {
    const r = await call('DELETE', '/p/k2');
    expect(r.status).toBe(404);
    expect(mockState.lastDelete).toEqual({ id: 'k2', user_id: 'u1' });
    const ok = await call('DELETE', '/p/k1');
    expect(ok.status).toBe(200);
  });
});
