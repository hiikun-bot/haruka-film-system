// ルーター配下（/api/haruka/*）の API でログインが切れていたら、302 ではなく 401 JSON を返すこと。
// req.path はルーター相対（'/clients'）になるため、originalUrl で判定している（2026-12-03）。
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'http://localhost';
process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'x';
const { requireAuth } = require('../auth');

function mockRes() {
  const r = { statusCode: 200, body: null, redirectedTo: null };
  r.status = (c) => { r.statusCode = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  r.redirect = (u) => { r.statusCode = 302; r.redirectedTo = u; return r; };
  return r;
}
const unauth = (over) => ({ isAuthenticated: () => false, xhr: false, method: 'GET', ...over });

test('ルーター配下の API（req.path が相対）でも 401 JSON', () => {
  const res = mockRes();
  requireAuth(unauth({ method: 'PUT', path: '/clients/abc', originalUrl: '/api/haruka/clients/abc' }), res, () => {});
  expect(res.statusCode).toBe(401);
  expect(res.body.error).toBe('ログインが必要です');
});

test('画面（haruka.html）は従来どおりログイン画面へリダイレクト', () => {
  const res = mockRes();
  requireAuth(unauth({ path: '/haruka.html', originalUrl: '/haruka.html?creative=1' }), res, () => {});
  expect(res.statusCode).toBe(302);
  expect(res.redirectedTo).toMatch(/^\/login\.html\?next=/);
});

test('ログイン済みなら通す', () => {
  const next = jest.fn();
  requireAuth({ isAuthenticated: () => true }, mockRes(), next);
  expect(next).toHaveBeenCalled();
});
