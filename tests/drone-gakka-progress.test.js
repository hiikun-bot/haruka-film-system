/**
 * ドローン二等 学科トレーニングの学習記録 API（ADR 061）。本人の記録だけを読み書きする。
 */
const mockRows = {};
let mockFail = null;
jest.mock('../supabase', () => ({
  from: () => {
    const q = { _eq: null };
    q.select = () => q;
    q.eq = (_c, v) => { q._eq = v; return q; };
    q.maybeSingle = async () => (mockFail ? { data: null, error: mockFail } : { data: mockRows[q._eq] || null, error: null });
    q.upsert = async (row) => { if (mockFail) return { error: mockFail }; mockRows[row.user_id] = { state: row.state, updated_at: row.updated_at }; return { error: null }; };
    return q;
  },
}));
const express = require('express');
const router = require('../routes/drone-gakka');

let server; let base; let user = null;
beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.user = user; req.isAuthenticated = () => !!user; next(); });
  app.use('/api/haruka/drone-gakka', router);
  await new Promise((r) => { server = app.listen(0, r); });
  base = 'http://127.0.0.1:' + server.address().port + '/api/haruka/drone-gakka/progress';
});
afterAll(() => new Promise((r) => server.close(r)));
beforeEach(() => { mockFail = null; });
const put = (body) => fetch(base, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

test('未ログインは使えない', async () => {
  user = null;
  const r = await fetch(base, { redirect: 'manual' });
  expect([302, 401]).toContain(r.status);
});

test('自分の記録を保存して読み戻せる。他人の記録は見えない', async () => {
  user = { id: 'u1', nickname: 'さとる' };
  expect((await (await fetch(base)).json()).state).toBeNull();
  expect((await put({ state: { progress: { q1: { n: 1, ok: 1, last: true } } } })).status).toBe(200);
  const got = await (await fetch(base)).json();
  expect(got.me.name).toBe('さとる');
  expect(got.state.progress.q1.ok).toBe(1);
  user = { id: 'u2', full_name: '別の人' };
  expect((await (await fetch(base)).json()).state).toBeNull();
});

test('形の悪い記録・大きすぎる記録ははじく', async () => {
  user = { id: 'u1' };
  expect((await put({ state: [1, 2] })).status).toBe(400);
  expect((await put({})).status).toBe(400);
  expect((await put({ state: { big: 'x'.repeat(600 * 1024) } })).status).toBe(413);
});

test('テーブルが無い（migration 未適用）ときは 503 で、アプリは端末の記録だけで動く', async () => {
  user = { id: 'u1' };
  mockFail = { code: '42P01', message: 'relation "drone_gakka_progress" does not exist' };
  expect((await fetch(base)).status).toBe(503);
  expect((await put({ state: {} })).status).toBe(503);
});

test('問題データには、DB にある動画の ID だけを足す（無ければ動画のリンクを外す）', () => {
  const { withVideos } = router._test;
  const recs = [{ type: 'meta' }, { type: 'unit', id: 'ep02', video: { episode: 2, duration_sec: 619 } }, { type: 'unit', id: 'k01', video: null }];
  const out = withVideos(recs, { 2: { id: 'abcDEF12345', title: 't', dur: 619 } });
  expect(out[0].videos[2].id).toBe('abcDEF12345');
  expect(out[1].video).toEqual({ youtube_id: 'abcDEF12345', duration_sec: 619 });
  const none = withVideos(recs, {});
  expect(none[0].videos).toBeUndefined();
  expect(none[1].video).toBeNull();
});
