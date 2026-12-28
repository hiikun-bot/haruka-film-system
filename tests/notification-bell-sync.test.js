'use strict';
// ベルと Verup情報の未読件数が、タブごとに食い違ったまま残らないこと（public/js/notification-bell.js）
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = fs.readFileSync(path.join(__dirname, '../public/js/notification-bell.js'), 'utf8').replace(/^export /gm, '');
const flush = () => new Promise(r => setImmediate(r));

// 同じブラウザの 2 つのタブ。server.unread が本当の未読件数
function makeBrowser(server) {
  const channels = [];
  class FakeChannel extends EventTarget {
    constructor() { super(); channels.push(this); }
    postMessage(data) { channels.filter(c => c !== this).forEach(c => c.dispatchEvent(Object.assign(new Event('message'), { data }))); }
  }
  return function openTab({ user = { id: 'user-1' }, channel = true } = {}) {
    const el = () => ({ hidden: true, textContent: '0', offsetWidth: 0, classList: { add() {}, remove() {}, toggle() {} }, setAttribute() {} });
    const els = { 'notification-badge': el(), 'notification-bell': el() };
    const document = new EventTarget();
    Object.assign(document, { readyState: 'complete', visibilityState: 'visible', getElementById: id => els[id] });
    const tab = { document, badge: els['notification-badge'], fetches: 0, verup: 0, ticks: [] };
    const window = { currentUser: user, loadVerupUnreadCount: () => { tab.verup += 1; } };
    tab.window = window;
    vm.runInNewContext(SRC, {
      window, document, console, setTimeout,
      BroadcastChannel: channel ? FakeChannel : undefined,
      setInterval: (fn) => { tab.ticks.push(fn); },
      fetch: async () => {
        tab.fetches += 1;
        const n = server.unread;
        if (server.gate) await server.gate;
        return { ok: true, json: async () => ({ unread_count: n }) };
      },
    });
    tab.show = (state) => { document.visibilityState = state; document.dispatchEvent(new Event('visibilitychange')); };
    tab.read = (count) => document.dispatchEvent(Object.assign(new Event('notification:read'), { detail: { count } }));
    return tab;
  };
}

test('ほかの端末で既読にした分は、タブに戻ると反映される', async () => {
  const server = { unread: 49 };
  const tab = makeBrowser(server)();
  await flush();
  expect(tab.badge.textContent).toBe('49');
  tab.show('hidden');
  server.unread = 3;
  await flush();
  expect(tab.fetches).toBe(1);      // 見えていない間は取りに行かない
  tab.show('visible');
  await flush();
  expect(tab.badge.textContent).toBe('3');
  expect(tab.verup).toBe(1);
});

test('別タブで既読にすると、見えているタブの件数もすぐ合う', async () => {
  const server = { unread: 10 };
  const open = makeBrowser(server);
  const a = open(); const b = open();
  await flush();
  server.unread = 8;
  a.read(2);
  await flush();
  expect(a.badge.textContent).toBe('8');
  expect(b.badge.textContent).toBe('8');
  expect(b.verup).toBe(1);
  server.unread = 0;
  a.document.dispatchEvent(new Event('notification:readAll'));
  await flush();
  expect(a.badge.hidden).toBe(true);
  expect(b.badge.hidden).toBe(true);
});

test('取り直しの途中で既読にしても、古い件数に戻らない', async () => {
  const server = { unread: 5 };
  const tab = makeBrowser(server)();
  await flush();
  let release;
  server.gate = new Promise(r => { release = r; });
  tab.show('visible');              // 5 件のときの取得が返ってこないうちに
  server.unread = 4;
  tab.read(1);                      // 1 件既読
  release();
  await flush();
  expect(tab.badge.textContent).toBe('4');
});

test('ログイン前は取りに行かず、BroadcastChannel が無いブラウザでも動く', async () => {
  const server = { unread: 2 };
  const open = makeBrowser(server);
  const guest = open({ user: null });
  await flush();
  guest.show('visible');
  expect(guest.fetches).toBe(1);    // 起動時の 1 回だけ
  const old = open({ channel: false });
  await flush();
  server.unread = 1;
  old.read(1);
  old.ticks.forEach(fn => fn());    // 10 分ごとの取り直し
  await flush();
  expect(old.badge.textContent).toBe('1');
});
