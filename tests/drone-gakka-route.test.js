/**
 * ドローン二等 学科トレーニング（/drone-gakka/）の配信。
 * 講習動画（YouTube 限定公開）へのリンクを含むので、ログインした人だけに配信する。
 * server.js と同じ組み方（requireAuth ＋ private/drone-gakka の静的配信）で確かめる。
 */
jest.mock('../supabase', () => ({ from: () => ({ select: async () => ({ data: [], error: null }) }) }));
const path = require('path');
const express = require('express');
const { requireAuth } = require('../auth');

let server; let base; let authed = false;
beforeAll(async () => {
  const app = express();
  app.use((req, res, next) => { req.isAuthenticated = () => authed; next(); });
  app.get('/drone-gakka', (req, res, next) => (req.originalUrl.split('?')[0] === '/drone-gakka' ? res.redirect('/drone-gakka/') : next()));
  app.get('/drone-gakka/data.json', requireAuth, require('../routes/drone-gakka').serveData);
  app.use('/drone-gakka', requireAuth, express.static(path.join(__dirname, '../private/drone-gakka'), {
    setHeaders: (res) => { res.setHeader('Cache-Control', 'no-cache'); },
  }));
  await new Promise((r) => { server = app.listen(0, r); });
  base = 'http://127.0.0.1:' + server.address().port;
});
afterAll(() => new Promise((r) => server.close(r)));
const get = (p) => fetch(base + p, { redirect: 'manual' });

test('未ログインはログイン画面へ。アプリの入口ならログイン後に戻れるよう next を付ける', async () => {
  authed = false;
  const r = await get('/drone-gakka/');
  expect(r.status).toBe(302);
  expect(r.headers.get('location')).toBe('/login.html?next=' + encodeURIComponent('/drone-gakka/'));
  const d = await get('/drone-gakka/data.json');
  expect(d.status).toBe(302);
  expect(d.headers.get('location')).toBe('/login.html');
  const n = await get('/drone-gakka');
  expect(n.headers.get('location')).toBe('/drone-gakka/');
});

test('ログイン済みはアプリとデータを受け取れる（毎回最新を取りに来る）', async () => {
  authed = true;
  const r = await get('/drone-gakka/');
  expect(r.status).toBe(200);
  expect(await r.text()).toContain('ドローン二等 学科トレーニング');
  expect(r.headers.get('cache-control')).toBe('no-cache');
  const d = await get('/drone-gakka/data.json');
  expect(d.status).toBe(200);
  const body = await d.text();
  expect(Array.isArray(JSON.parse(body))).toBe(true);
  expect(body).not.toMatch(/youtu/i);          // DB に動画が無ければ、動画の ID は一切出ない
});
