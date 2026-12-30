// v3: chart.js を cdn.jsdelivr.net から自オリジン /js/vendor/chart.umd.js に切り替え（旧 CDN エントリを捨てる）。
// /js/vendor/chart.umd.js は URL にバージョンを含まずキャッシュ優先で返すため、chart.js を更新するときは
// package.json と一緒にこの CACHE_NAME も上げること（上げないと旧ビルドが SW キャッシュから返り続ける）。
const CACHE_NAME = 'haruka-film-v3';

// キャッシュするスタティックリソース（アプリシェル）
// 注意: /haruka.html は認証必須ページのため SW キャッシュ対象から除外する
// （未ログイン時に addAll が失敗し SW install ごと壊れる事故を防ぐ）
const STATIC_ASSETS = [
  '/HARUKA%20FILM%20%E3%83%AD%E3%82%B4.png',
  '/manifest.json',
  'https://fonts.googleapis.com/css2?family=Noto+Sans+JP:wght@300;400;500;700&family=Montserrat:wght@700;800;900&display=swap',
  '/js/vendor/chart.umd.js',
];

// インストール: スタティックアセットをキャッシュ
self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache => {
      return cache.addAll(STATIC_ASSETS).catch(() => {});
    }).then(() => self.skipWaiting())
  );
});

// アクティベート: 古いキャッシュを削除
self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

// フェッチ: APIリクエストはネットワーク優先、それ以外はキャッシュ優先
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);

  // API・外部リクエストはネットワークのみ（キャッシュしない）
  if (url.pathname.startsWith('/api/') || url.hostname !== self.location.hostname) {
    // Google Fonts はキャッシュから返す（chart.js は自オリジン配信になったので下の「その他」キャッシュ優先経路を通る）
    if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
      event.respondWith(
        caches.match(event.request).then(cached => cached || fetch(event.request).then(res => {
          const clone = res.clone();
          caches.open(CACHE_NAME).then(c => c.put(event.request, clone));
          return res;
        }))
      );
      return;
    }
    return; // APIはそのまま通す
  }

  // HTMLファイル: ネットワークのみ（認証必須のためキャッシュにフォールバックしない）
  // 古い SW v1 が /haruka.html をキャッシュしていたため、シークレットモードでないと
  // 動作しない不具合があった。v2 では navigate を一切キャッシュ介在させない。
  if (event.request.mode === 'navigate') {
    event.respondWith(fetch(event.request));
    return;
  }

  // その他（アイコン等）: キャッシュ優先
  event.respondWith(
    caches.match(event.request).then(cached => cached || fetch(event.request))
  );
});

// お知らせ（バーチャルオフィス・ADR 065）: 画面を開いていなくても、スマホ・PC に出す
self.addEventListener('push', event => {
  let d = {};
  try { d = event.data.json(); } catch (_) { /* 中身が読めないときは既定の文 */ }
  // 開いているオフィスのタブにも伝える。タブの題名とアイコンに、すぐ印がつく（ADR 089）
  const tabs = self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    for (const c of list) if (new URL(c.url).pathname === '/office/') c.postMessage({ type: 'office-alert' });
  }).catch(() => {});
  event.waitUntil(Promise.all([tabs, self.registration.showNotification(d.title || 'HARUKA バーチャルオフィス', {
    body: d.body || '', tag: d.tag || 'office', icon: '/icon-192.png', badge: '/icon-192.png', data: { url: d.url || '/office/' },
    // 呼び出し・ノック・肩たたき：同じ相手から2回目でも鳴らし、パソコンでは押すまで残す
    ...(d.ring ? { renotify: true, requireInteraction: true, vibrate: [300, 150, 300, 150, 300] } : {}),
  })]));
});
self.addEventListener('notificationclick', event => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || '/office/', self.location.origin);
  if (url.origin !== self.location.origin) return;
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    const open = list.find(c => new URL(c.url).pathname === '/office/');
    if (!open || url.pathname !== '/office/') return self.clients.openWindow(url.href);
    open.postMessage({ type: 'office-chat', peer: url.searchParams.get('chat'), go: url.searchParams.get('go') });
    return open.focus();
  }));
});
