'use strict';
// 通知のリアルタイム接続（public/js/notification-realtime.js）が、一度切れたあと
// 「片付けた古いチャネルの CLOSED を切断と勘違い → 5 秒後に張り直し → また片付け…」で
// 永久に張り直し続けていた（本番の通信の約 97% がこれだった・2026-12-16）。
// 本物の supabase-js と手元の WebSocket サーバーをつないで確かめる。モジュール内の待ち時間だけ 1/100 に縮める。
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const http = require('http');
const WebSocket = require('ws');
const { createClient } = require('@supabase/supabase-js');

const SRC = fs.readFileSync(path.join(__dirname, '../public/js/notification-realtime.js'), 'utf8');
const SCALE = 100;
const wait = (ms) => new Promise(r => setTimeout(r, ms));

// Supabase Realtime のふりをする最小のサーバー（phx_join / phx_leave / heartbeat に返事をするだけ）
async function startServer() {
  const st = { joins: 0, refuse: false, sockets: new Set() };
  const server = http.createServer();
  const wss = new WebSocket.Server({ server });
  wss.on('connection', (ws) => {
    st.sockets.add(ws);
    ws.on('close', () => st.sockets.delete(ws));
    ws.on('message', (buf) => {
      const raw = JSON.parse(buf.toString());
      const arr = Array.isArray(raw);
      const m = arr ? { join_ref: raw[0], ref: raw[1], topic: raw[2], event: raw[3], payload: raw[4] } : raw;
      const send = (event, payload, ref = m.ref) => ws.send(JSON.stringify(
        arr ? [m.join_ref, ref, m.topic, event, payload] : { topic: m.topic, event, payload, ref, join_ref: m.join_ref }));
      if (m.event === 'phx_join') {
        st.joins += 1;
        if (st.refuse) return send('phx_reply', { status: 'error', response: { reason: 'refused' } });
        const changes = (m.payload?.config?.postgres_changes || []).map((c, i) => ({ id: i + 1, ...c }));
        st.push = (table, record) => send('postgres_changes', {
          ids: [changes.findIndex(c => c.table === table) + 1],
          data: { type: 'INSERT', schema: 'public', table, commit_timestamp: new Date().toISOString(), columns: [{ name: 'id', type: 'text' }], record, errors: null },
        }, null);
        return send('phx_reply', { status: 'ok', response: { postgres_changes: changes } });
      }
      if (m.event === 'phx_leave') { send('phx_reply', { status: 'ok', response: {} }); return send('phx_close', {}); }
      return send('phx_reply', { status: 'ok', response: {} });
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  st.url = `http://127.0.0.1:${server.address().port}`;
  st.drop = () => st.sockets.forEach(s => s.terminate());
  st.close = async () => { st.sockets.forEach(s => s.terminate()); wss.close(); await new Promise(r => server.close(r)); };
  return st;
}

function boot(server, { configStatus = 200, user = { id: 'user-1' } } = {}) {
  const calls = { config: 0, unread: 0, tweets: 0, incoming: [] };
  const opt = { configStatus };
  const document = new EventTarget();
  document.readyState = 'complete';
  document.visibilityState = 'visible';
  document.addEventListener('notification:incoming', e => calls.incoming.push(e.detail));
  const window = new EventTarget();
  Object.assign(window, {
    currentUser: user,
    __supabaseJsLib: { createClient },
    notificationBell: { refreshUnreadCount: async () => { calls.unread += 1; } },
    refreshTweetsUnread: () => { calls.tweets += 1; },
  });
  const bootedAt = Date.now();
  // モジュールから見た時計。待ち時間と同じく 100 倍の速さで進む
  const clock = { now: () => bootedAt + (Date.now() - bootedAt) * SCALE };
  const timers = new Set();
  let stopped = false;
  vm.runInNewContext(SRC, {
    window, document, CustomEvent, Event, Promise, Date: clock, Math, Error,
    console: { log() {}, warn() {} },
    setTimeout: (fn, ms) => { if (stopped) return 0; const t = setTimeout(() => { timers.delete(t); fn(); }, ms / SCALE); timers.add(t); return t; },
    clearTimeout: (t) => { timers.delete(t); clearTimeout(t); },
    fetch: async (url) => {
      if (url === '/api/config') {
        calls.config += 1;
        return { ok: opt.configStatus === 200, status: opt.configStatus, json: async () => ({ supabase_url: server.url, supabase_anon_key: 'anon-test' }) };
      }
      return { ok: false, status: 401, json: async () => ({}) };
    },
  });
  return {
    calls, opt, document, window,
    stop: async () => {
      stopped = true;
      timers.forEach(clearTimeout);
      const rt = window.notificationRealtime.getClient()?.realtime;
      if (!rt) return;
      const channels = [...rt.getChannels()];
      await rt.removeAllChannels();
      channels.forEach(c => c.teardown());   // 参加を断られたチャネルの自動やり直しも止める
      await rt.disconnect();
    },
  };
}

let server; let app;
beforeEach(async () => { server = await startServer(); });
afterEach(async () => { await app?.stop(); app = null; await server.close(); });

test('一度切れてもつなぎ直しは 1 回で落ち着き、その後も新着が届く', async () => {
  app = boot(server);
  await wait(400);
  expect(server.joins).toBe(1);
  server.drop();
  await wait(3000);              // 実時間で 5 分ぶん（以前はこの間ずっと張り直していた）
  expect(server.joins).toBeGreaterThanOrEqual(2);
  expect(server.joins).toBeLessThanOrEqual(3);
  expect(app.calls.unread).toBeLessThanOrEqual(4);
  server.push('notification_logs', { id: 'n1' });
  await wait(100);
  expect(app.calls.incoming.map(n => n.id)).toEqual(['n1']);
}, 15000);

test('つながらない状態が続くときは間隔を広げる', async () => {
  server.refuse = true;
  app = boot(server);
  await wait(3000);              // 実時間で 5 分ぶん
  // 5 → 10 → 20 → 40 → 80 → 160 秒と広がるので 7 回まで（5 秒ごとのままなら 60 回）
  expect(server.joins).toBeGreaterThanOrEqual(3);
  expect(server.joins).toBeLessThanOrEqual(7);
  expect(app.calls.config).toBe(1);
  expect(app.calls.unread).toBeLessThanOrEqual(7);
  // 失敗したチャネルを残さない（残すとライブラリが 1〜10 秒ごとに自力で張り直す）
  expect(app.window.notificationRealtime.getClient().getChannels()).toHaveLength(0);
  // 受け付けるようになれば復帰する
  server.refuse = false;
  app.document.dispatchEvent(new Event('visibilitychange'));
  await wait(300);
  expect(app.window.notificationRealtime.getClient().getChannels()).toHaveLength(1);
}, 15000);

test('ログインが切れたタブは 5 分に 1 回しか確かめない', async () => {
  app = boot(server, { configStatus: 401 });
  await wait(2500);
  expect(app.calls.config).toBe(1);
  expect(app.calls.unread).toBe(0);
}, 15000);

test('長い待ち時間の途中でも、画面に戻ればすぐつながる', async () => {
  app = boot(server, { configStatus: 401 });
  await wait(100);
  expect(server.joins).toBe(0);
  app.opt.configStatus = 200;
  app.document.visibilityState = 'hidden';
  app.document.dispatchEvent(new Event('visibilitychange'));
  await wait(100);
  expect(server.joins).toBe(0);
  app.document.visibilityState = 'visible';
  app.document.dispatchEvent(new Event('visibilitychange'));
  await wait(300);
  expect(server.joins).toBe(1);
}, 15000);
