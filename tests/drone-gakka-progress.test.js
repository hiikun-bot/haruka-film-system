/**
 * ドローン二等 学科トレーニングの学習記録 API（ADR 061）。本人の記録だけを読み書きする。
 */
const mockRows = {};
let mockFail = null;
let mockBeforeUpdate = null;   // 読んだ後・書く前に割り込む（同時保存の再現）
jest.mock('../supabase', () => ({
  from: () => {
    const q = { _eq: {} };
    q.select = () => q;
    q.eq = (c, v) => { q._eq[c] = v; return q; };
    q.maybeSingle = async () => (mockFail ? { data: null, error: mockFail } : { data: mockRows[q._eq.user_id] ? JSON.parse(JSON.stringify(mockRows[q._eq.user_id])) : null, error: null });
    q.insert = async (row) => {
      if (mockFail) return { error: mockFail };
      if (mockRows[row.user_id]) return { error: { code: '23505', message: 'dup' } };
      mockRows[row.user_id] = { state: row.state, updated_at: row.updated_at }; return { error: null };
    };
    q.update = (vals) => {
      const u = { _eq: {} };
      u.eq = (c, v) => { u._eq[c] = v; return u; };
      u.select = async () => {
        if (mockFail) return { data: null, error: mockFail };
        if (mockBeforeUpdate) { const f = mockBeforeUpdate; mockBeforeUpdate = null; f(); }
        const cur = mockRows[u._eq.user_id];
        if (!cur || cur.updated_at !== u._eq.updated_at) return { data: [], error: null };
        mockRows[u._eq.user_id] = { state: vals.state, updated_at: vals.updated_at };
        return { data: [{ user_id: u._eq.user_id }], error: null };
      };
      return u;
    };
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
  expect(got.me.id).toBe('u1');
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

test('回答ごとの差分を足し込む：スマホとパソコンで同時に解いても、どちらの分も消えない', async () => {
  user = { id: 'u3' };
  // スマホ：q1 を 1 回（正解）。パソコン：q1 を 1 回（不正解・後）と q2 を 1 回
  const a = await (await put({ deltas: { q1: { n: 1, ok: 1, last: true, at: 100 } } })).json();
  expect(a.state.progress.q1).toMatchObject({ n: 1, ok: 1, last: true });
  const b = await (await put({ deltas: { q1: { n: 1, ok: 0, last: false, at: 200 }, q2: { n: 1, ok: 1, last: true, at: 200 } } })).json();
  expect(b.state.progress.q1).toMatchObject({ n: 2, ok: 1, last: false, at: 200 });
  expect(b.state.progress.q2).toMatchObject({ n: 1, ok: 1 });
  // 遅れて届いた古い回答は回数だけ足し、「直近」は新しい方のまま
  const c = await (await put({ deltas: { q1: { n: 1, ok: 1, last: true, at: 150 } } })).json();
  expect(c.state.progress.q1).toMatchObject({ n: 3, ok: 2, last: false, at: 200 });
});

test('読んでから書くまでの間に別の端末が保存しても、読み直して両方を残す', async () => {
  user = { id: 'u4' };
  await put({ deltas: { q1: { n: 1, ok: 1, last: true, at: 1 } } });
  mockBeforeUpdate = () => {
    const cur = mockRows.u4;
    cur.state.progress.q9 = { n: 1, ok: 1, last: true, at: 5 };
    cur.updated_at = new Date(Date.parse(cur.updated_at) + 5).toISOString();
  };
  const r = await (await put({ deltas: { q2: { n: 1, ok: 0, last: false, at: 6 } } })).json();
  expect(Object.keys(r.state.progress).sort()).toEqual(['q1', 'q2', 'q9']);
  expect(mockRows.u4.state.progress.q9.n).toBe(1);
});

test('古いアプリの記録全体（state）は上書きせず、回数の多い方で合わせる', async () => {
  user = { id: 'u5' };
  await put({ deltas: { q1: { n: 3, ok: 3, last: true, at: 10 } } });
  const r = await (await put({ state: { progress: { q1: { n: 1, ok: 0, last: false, at: 20 }, q2: { n: 1, ok: 1, last: true, at: 20 } } } })).json();
  expect(r.state.progress.q1.n).toBe(3);
  expect(r.state.progress.q2.n).toBe(1);
});

test('通信が切れて同じ送信をもう一度送っても、2 回は足さない', async () => {
  user = { id: 'u6' };
  const body = { bid: 'b-123456', deltas: { q1: { n: 1, ok: 1, last: true, at: 1 } } };
  await put(body);
  const r = await (await put(body)).json();
  expect(r.state.progress.q1.n).toBe(1);
});

test('おかしな差分ははじく', async () => {
  user = { id: 'u1' };
  expect((await put({ deltas: { q1: { n: 0, ok: 0, at: 1 } } })).status).toBe(400);
  expect((await put({ deltas: { q1: { n: 1, ok: 2, at: 1 } } })).status).toBe(400);
  expect((await put({ deltas: { q1: { n: 1.5, ok: 0, at: 1 } } })).status).toBe(400);
  expect((await put({ results: { a: 5 } })).status).toBe(400);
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
