// 🧠 本人のMacで動く、マインドマップの声・AIの道具（tools/mindmap-mac）。本物を起動して、偽の HFS とつなぐ。AI・聞き取りは呼ばない
const { spawn } = require('child_process');
const express = require('express'), fs = require('fs'), http = require('http'), os = require('os'), path = require('path');
const { rebuild, due } = require('../private/mindmap/tidy');
const KEY = 'K'.repeat(43), ID = '11111111-2222-3333-4444-555555555555', OLD = '99999999-2222-3333-4444-555555555555';
let hfsServer, HFS, port, child, dir, seen, down = false;

/** Origin・Host を好きに付けて頼む（fetch では Host を変えられないため） */
const ask = (method, p, { origin, host, body } = {}) => new Promise((ok, ng) => {
  const q = http.request({ host: '127.0.0.1', port, method, path: p, headers: { Host: host || `localhost:${port}`, ...(origin ? { Origin: origin } : {}), 'Content-Type': 'application/json' } }, r => { let t = ''; r.on('data', d => { t += d; }); r.on('end', () => { let j = t; try { j = JSON.parse(t); } catch { /* 画面 */ } ok({ status: r.statusCode, headers: r.headers, body: j }); }); });
  q.on('error', ng); q.end(body && JSON.stringify(body));
});
beforeAll(async () => {
  const app = express(); app.use(express.json());
  app.use('/api/mindmap-mac', (q, r) => {
    if (down) return r.socket.destroy();
    if (q.get('authorization') !== `Bearer ${KEY}`) return r.status(401).json({ error: '切れています' });
    seen.push([q.method, q.path, q.body]);
    if (q.path === '/app/index.html') return r.type('html').send('<p>本番の画面</p>');
    if (q.path.startsWith('/app/')) return r.status(404).json({});
    r.json({ mine: [], shared: [] });
  });
  await new Promise(r => { hfsServer = app.listen(0, '127.0.0.1', r); }); HFS = `http://127.0.0.1:${hfsServer.address().port}`;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-mac-')); fs.writeFileSync(path.join(dir, 'moved.json'), JSON.stringify({ [OLD]: ID }));
  port = await new Promise(r => { const s = http.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
  child = spawn(process.execPath, [path.join(__dirname, '../tools/mindmap-mac/server.mjs')], { env: { ...process.env, PORT: port, DATA_DIR: dir, HFS_BASE: HFS, CLAUDE_BIN: '/usr/bin/false' }, stdio: ['ignore', 'pipe', 'ignore'] });
  await new Promise((ok, ng) => { child.stdout.once('data', ok); child.once('exit', () => ng(new Error('起動しませんでした'))); });
}, 20000);
afterAll(async () => { if (child) child.kill(); await new Promise(r => { hfsServer.close(r); hfsServer.closeAllConnections(); }); fs.rmSync(dir, { recursive: true, force: true }); });
beforeEach(() => { seen = []; });

test('つなぐ前：案内の画面だけ。マップは 503（書いた内容は画面側に残る）', async () => {
  expect((await ask('GET', '/mindmap/')).body).toContain('まだHFSとつながっていません');
  expect((await ask('GET', '/api/haruka/mindmaps/')).status).toBe(503);
  expect((await ask('GET', '/voice/state', { origin: HFS })).body.user).toBeNull();
});
test('鍵を渡せるのは、HFSの画面からだけ', async () => {
  const b = { key: KEY, user: 'u1' };
  for (const o of [undefined, `http://localhost:${port}`]) expect((await ask('POST', '/voice/pair', { origin: o, body: b })).status).toBe(400);
  for (const o of ['https://evil.example.com', 'null']) expect((await ask('POST', '/voice/pair', { origin: o, body: b })).status).toBe(403);
  expect((await ask('POST', '/voice/pair', { origin: HFS, host: 'evil.example.com', body: b })).status).toBe(403);
  expect((await ask('POST', '/voice/pair', { origin: HFS, body: { key: 'x', user: 'u1' } })).status).toBe(400);
  expect((await ask('POST', '/voice/pair', { origin: HFS, body: b })).status).toBe(200);
  expect((await ask('GET', '/voice/state', { origin: HFS })).body.user).toBe('u1');
  expect(fs.statSync(path.join(dir, 'link.json')).mode & 0o777).toBe(0o600);
});
test('つないだあと：画面とマップは HFS のものを出す。前の番号も新しい番号で開く', async () => {
  const r = await ask('GET', '/mindmap/'); expect(r.body).toContain('本番の画面'); expect(r.headers['content-security-policy']).toMatch(/frame-ancestors 'self' https:\/\/talk\.harukafilm\.com https:\/\/remote-rec-studio\./);
  expect((await ask('GET', '/mindmap/none.js')).status).toBe(404);
  await ask('PUT', `/api/haruka/mindmaps/${ID}`, { body: { rev: 1, title: 'あ' } }); await ask('GET', `/api/haruka/mindmaps/${OLD}`); await ask('POST', `/api/haruka/mindmaps/${ID}/copy`, { body: {} });
  expect(seen.slice(-3)).toEqual([['PUT', `/maps/${ID}`, { rev: 1, title: 'あ' }], ['GET', `/maps/${ID}`, {}], ['POST', `/maps/${ID}/copy`, {}]]);
  expect((await ask('GET', '/api/haruka/mindmaps/mac')).body).toEqual({ ok: true, here: true }); expect((await ask('GET', '/data/link.json')).status).toBe(404);
});
test('HFSの画面から使えるのは声とAIだけ。ほかのサイトは何も使えない', async () => {
  const pre = await ask('OPTIONS', '/voice/think', { origin: HFS }); expect(pre.status).toBe(204); expect(pre.headers['access-control-allow-origin']).toBe(HFS); expect(pre.headers['access-control-allow-private-network']).toBe('true');
  expect((await ask('GET', '/api/haruka/mindmaps/', { origin: HFS })).status).toBe(403);
  for (const o of ['https://evil.example.com', 'null']) for (const p of ['/voice/state', '/voice/talk/' + ID, '/api/haruka/mindmaps/']) { const r = await ask('GET', p, { origin: o }); expect(r.status).toBe(403); expect(r.headers).not.toHaveProperty('access-control-allow-origin'); }
  expect((await ask('GET', '/voice/state', { host: 'a.b.ts.net:8444' })).status).toBe(403);
});
test('前の住所（railway.app）のHFSで開いていても、声とAIを使える。似た住所は使えない', async () => {
  const before = 'https://haruka-film-system-production.up.railway.app';
  for (const [m, p] of [['OPTIONS', '/voice/hear'], ['GET', '/voice/state']]) { const r = await ask(m, p, { origin: before }); expect(r.status).toBeLessThan(300); expect(r.headers['access-control-allow-origin']).toBe(before); }
  expect((await ask('POST', '/voice/pair', { origin: before, body: { key: KEY, user: 'u1' } })).status).toBe(200);
  expect((await ask('GET', '/api/haruka/mindmaps/', { origin: before })).status).toBe(403);
  for (const o of ['https://other.up.railway.app', before + '.evil.example.com', before.replace('https', 'http')]) expect((await ask('GET', '/voice/state', { origin: o })).status).toBe(403);
});
test('話した内容は、Macの中にだけ残る', async () => {
  const rows = [{ at: '2027-01-01T00:00:00Z', t: 'ためし', n: 1 }];
  await ask('PUT', '/voice/talk/' + ID, { origin: HFS, body: { rows, ai: { a1: '枝' } } });
  expect((await ask('GET', '/voice/talk/' + ID, { origin: HFS })).body).toMatchObject({ rows, ai: { a1: '枝' } }); expect(seen).toEqual([]);
  for (const id of ['..%2Flink', 'link', '../link']) expect((await ask('GET', '/voice/talk/' + id)).status).toBe(404);
});
test('HFSにつながらないときは、前に取り寄せた画面を出す。鍵が切れたら、つなぎ直しの案内になる', async () => {
  down = true; expect((await ask('GET', '/mindmap/')).body).toContain('本番の画面'); expect((await ask('GET', '/api/haruka/mindmaps/')).status).toBe(502); down = false;
  await ask('POST', '/voice/pair', { origin: HFS, body: { key: 'Z'.repeat(43), user: 'u1' } });
  expect((await ask('GET', '/api/haruka/mindmaps/')).status).toBe(503); expect((await ask('GET', '/mindmap/')).body).toContain('まだHFSとつながっていません'); expect(fs.existsSync(path.join(dir, 'link.json'))).toBe(false);
});

describe('並べ直し（tidy.js）', () => {
  const each = (n, f) => { f(n); n.c.forEach(c => each(c, f)); };
  test('でたらめな案でも、本人の枝・メモ・色の付いた枝はなくならない', () => {
    let id = 0; const R = n => Math.floor(Math.random() * n), newId = () => 'new' + (++id), bad = [];
    for (let i = 0; i < 1500; i++) {
      const all = [{ id: 'r', t: '中心', c: [] }], own = new Set();
      for (let k = 1; k < 3 + R(14); k++) { const n = { id: 'n' + k, t: '枝' + k, c: [] }; if (R(4) === 0) n.note = 'メモ'; if (R(5) === 0) n.bg = 'y'; if (R(3) === 0) own.add(n.id); all[R(all.length)].c.push(n); all.push(n); }
      const ids = []; each(all[0], n => ids.push(n.id)); const was = JSON.stringify(all[0]), key = () => (R(5) ? String(R(ids.length + 2)) : 'a' + R(4));
      const plan = { rows: Array.from({ length: R(ids.length * 2) }, () => ({ d: R(5) * 2, k: key(), t: R(3) ? '' : '直し' + R(9) })), merge: Array.from({ length: R(5) }, () => ({ from: String(R(ids.length + 1)), to: String(R(ids.length + 1)) })), hint: [] };
      const r = rebuild(all[0], ids, plan, n => !own.has(n.id), newId);
      if (JSON.stringify(all[0]) !== was) bad.push('もとの木を書き換えた'); if (!r) continue;
      const got = new Map(); each(r.tree, n => { if (got.has(n.id)) bad.push('二重'); got.set(n.id, n); });
      const lost = all.filter(n => !got.has(n.id)); if (lost.length !== r.merged || lost.some(n => own.has(n.id) || n.note || n.bg)) bad.push('消えた');
      for (const n of all) if (own.has(n.id) && got.get(n.id)?.t !== n.t) bad.push('本人の文字が変わった');
    }
    expect(bad).toEqual([]);
  });
  test('会議中の自動の整理は、枝がたまって話が途切れたときだけ', () => {
    const b = { added: 9, total: 20, quiet: 5000, since: 90000, touched: 60000, ended: false }, on = o => due({ ...b, ...o });
    expect([on({}), on({ quiet: 500, added: 18 }), on({ ended: true, added: 3 })]).toEqual([true, true, true]);
    expect([on({ quiet: 500 }), on({ added: 7 }), on({ total: 5, added: 5 }), on({ since: 30000 }), on({ touched: 1000 }), on({ ended: true, added: 2 })]).toEqual(Array(6).fill(false));
  });
});
