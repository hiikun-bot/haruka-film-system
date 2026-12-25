/**
 * バーチャルオフィス（/office/）の配信。ログインした人だけに配信し、ログイン後に戻れること。
 * server.js と同じ組み方（requireAuth ＋ private/office の静的配信）で確かめる。
 */
jest.mock('../supabase', () => ({ from: () => ({ select: async () => ({ data: [], error: null }) }) }));
const fs = require('fs');
const path = require('path');
const express = require('express');
const { requireAuth } = require('../auth');

let server; let base; let authed = false;
beforeAll(async () => {
  const app = express();
  app.use((req, res, next) => { req.isAuthenticated = () => authed; next(); });
  app.use('/office', requireAuth, express.static(path.join(__dirname, '../private/office')));
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = 'http://127.0.0.1:' + server.address().port;
});
afterAll(() => new Promise((r) => { server.close(r); server.closeAllConnections(); }));
const get = (p) => fetch(base + p, { redirect: 'manual' });

test('未ログインはログイン画面へ送り、ログイン後に /office/ へ戻す', async () => {
  authed = false;
  const r = await get('/office/');
  expect(r.status).toBe(302);
  expect(r.headers.get('location')).toBe('/login.html?next=' + encodeURIComponent('/office/'));
  expect((await get('/office/js/main.js')).status).toBe(302);
});

test('ログイン済みは画面と部品を受け取れる', async () => {
  authed = true;
  const r = await get('/office/');
  expect(r.status).toBe(200);
  expect(await r.text()).toContain('HARUKA バーチャルオフィス');
  for (const f of ['js/main.js', 'js/chars.js', 'vendor/three.min.js', 'img/01.png']) expect((await get('/office/' + f)).status).toBe(200);
});

test('ログイン画面の戻り先の許可が、サーバーとそろっている', () => {
  const html = fs.readFileSync(path.join(__dirname, '../public/login.html'), 'utf8');
  expect(html).toContain('office' + String.fromCharCode(92) + '/');
});
