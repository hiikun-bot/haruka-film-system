// =============================================================
// notification-realtime.js — Phase 1 段階2 Supabase Realtime 購読
//
// 設計参照: docs/notification/notification_API_SPEC.md 第6章
//
// 責務:
//   ・Supabase JS（自オリジン配信: /js/vendor/supabase-js.umd.js）を読み込んで anon key で接続
//     ※ 以前は https://esm.sh/@supabase/supabase-js@2 を動的 import していたが、
//       iPhone Safari で別オリジン script 内の例外が「Script error.」に伏せられ原因不明のまま
//       Slack 通知が繰り返し飛んだため、server.js から node_modules の UMD ビルドを配信する形に変更。
//       同一オリジンなら例外に filename / lineno / stack が付き、バージョンも package.json で固定される。
//   ・notification_logs テーブルの INSERT を user_id=eq.<自分のID> でフィルタ購読
//   ・受信時に CustomEvent('notification:incoming', { detail: payload.new }) を発火
//   ・接続が切れたら再接続（5秒後 → 続けて失敗したら 10 / 20 … 最長5分と間隔を広げる）
//     + つながったら未読件数を再取得して整合性回復
//   ・自分で片付けた古いチャネルの CLOSED は「切断」として扱わない（扱うと永久に張り直し続ける）
//
// 用語メモ:
//   ・「Realtime（リアルタイム）」— Supabase が PostgreSQL のレプリケーション機能を使って
//     INSERT/UPDATE/DELETE をブラウザに即座に流してくれる仕組み。
//   ・「anon key（アノン キー）」— Supabase の公開鍵。RLS（行レベルセキュリティ）で守られる
//     前提でブラウザに置いてOK。service_role キー（管理者鍵）は絶対にフロントへ渡さない。
//   ・「filter（フィルター）」— サーバー側で条件マッチした行だけ送ってもらうための条件式。
//     `user_id=eq.<自分のID>` で「自分宛だけ」に絞る。
// ============================================================= */

const RECONNECT_DELAY_MS     = 5000;
const RECONNECT_MAX_DELAY_MS = 5 * 60 * 1000;  // 続けて失敗したときの最長の間隔
const STABLE_AFTER_MS        = 60 * 1000;      // これだけ続いたら「安定した」とみなし、間隔を最初に戻す
const SYNC_MIN_INTERVAL_MS   = 30 * 1000;      // 未読件数の取り直しは、これより短い間隔では行わない

let supabaseClient = null;
let realtimeChannel = null;
let currentUserId   = null;
let reconnectTimer  = null;
let stableTimer     = null;
let subscribing     = null;   // 実行中の subscribe()（同時に 2 本張らない）
let connected       = false;
let failures        = 0;      // 続けて失敗した回数
let lastAttemptAt   = 0;
let lastSyncAt      = 0;
let syncTimer       = null;

// 未読件数（通知・つぶやき）を取り直す。短い間に何度呼ばれても、間隔をあけて最後の 1 回にまとめる
function syncUnread() {
  if (syncTimer) return;
  const run = () => {
    syncTimer = null;
    lastSyncAt = Date.now();
    window.notificationBell?.refreshUnreadCount?.();
    if (typeof window.refreshTweetsUnread === 'function') window.refreshTweetsUnread();
  };
  const rest = lastSyncAt + SYNC_MIN_INTERVAL_MS - Date.now();
  if (!lastSyncAt || rest <= 0) run();
  else syncTimer = setTimeout(run, rest);
}

// /api/config から URL と anon key を貰う
async function fetchSupabaseConfig() {
  const res = await fetch('/api/config', { credentials: 'same-origin' });
  if (!res.ok) {
    const err = new Error(`/api/config 取得失敗 ${res.status}`);
    err.status = res.status;
    throw err;
  }
  const json = await res.json();
  if (!json?.supabase_url || !json?.supabase_anon_key) {
    throw new Error('Supabase 設定が空です（SUPABASE_URL / SUPABASE_ANON_KEY を確認）');
  }
  return { url: json.supabase_url, anonKey: json.supabase_anon_key };
}

// ログイン中ユーザーIDを取得（既存 /auth/me を再利用）
async function fetchCurrentUserId() {
  // 既に window.currentUser が乗っていればそれを使う（haruka.html の init() が必ずセットする）
  const fromGlobal = window.currentUser?.id || window.currentUser?.supabase_id;
  if (fromGlobal) return fromGlobal;
  const res = await fetch('/auth/me', { credentials: 'same-origin' });
  if (!res.ok) return null;
  const me = await res.json();
  return me?.id || null;
}

// Supabase JS（UMD ビルド）を自オリジンから <script> で読み込む
// UMD は読み込み完了時に window.supabase（{ createClient, ... }）を定義する。
// 同一オリジンの classic script なので、内部で起きた例外は window.onerror に
// filename / lineno / stack 付きで届く（esm.sh 時代の「Script error.」を解消）。
const SUPABASE_LIB_URL = '/js/vendor/supabase-js.umd.js';
let supabaseLibPromise = null;

function loadSupabaseLib() {
  // 既に読み込み済みならそれを返す
  if (window.__supabaseJsLib) return Promise.resolve(window.__supabaseJsLib);
  if (window.supabase?.createClient) {
    window.__supabaseJsLib = window.supabase;
    return Promise.resolve(window.__supabaseJsLib);
  }
  // 読み込み中の Promise を共有（再接続の subscribe() が重ねて呼んでも <script> を二重挿入しない）
  if (supabaseLibPromise) return supabaseLibPromise;

  supabaseLibPromise = new Promise((resolve, reject) => {
    const el = document.createElement('script');
    el.src = SUPABASE_LIB_URL;
    el.async = true;
    el.dataset.vendor = 'supabase-js';
    el.onload = () => {
      if (window.supabase?.createClient) {
        window.__supabaseJsLib = window.supabase;
        try { window.__addBreadcrumb?.('vendor_script_loaded', 'supabase-js'); } catch (_) {}
        resolve(window.__supabaseJsLib);
      } else {
        supabaseLibPromise = null;
        reject(new Error('supabase-js UMD を読み込んだが window.supabase.createClient が見つかりません'));
      }
    };
    el.onerror = () => {
      supabaseLibPromise = null;
      try { el.remove(); } catch (_) {}
      // 失敗時は次の subscribe()（5秒後の再接続）で再挿入する
      reject(new Error(`supabase-js の読み込みに失敗しました: ${SUPABASE_LIB_URL}`));
    };
    document.head.appendChild(el);
  });
  return supabaseLibPromise;
}

async function initClient() {
  if (supabaseClient) return supabaseClient;   // 再接続のたびに設定を取り直さない
  const [{ url, anonKey }, lib] = await Promise.all([
    fetchSupabaseConfig(),
    loadSupabaseLib(),
  ]);
  if (!supabaseClient) {
    supabaseClient = lib.createClient(url, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
      realtime: { params: { eventsPerSecond: 10 } },
    });
  }
  return supabaseClient;
}

// 受信時の CustomEvent 発火
function emitIncoming(notification) {
  if (!notification) return;
  document.dispatchEvent(new CustomEvent('notification:incoming', {
    detail: notification,
  }));
}

// 購読を張る（実行中に重ねて呼ばれたら、同じ処理を待つ）
function subscribe() {
  if (subscribing) return subscribing;
  subscribing = doSubscribe().finally(() => { subscribing = null; });
  return subscribing;
}

async function doSubscribe() {
  clearTimeout(reconnectTimer);
  reconnectTimer = null;
  lastAttemptAt = Date.now();
  try {
    const client = await initClient();
    if (!currentUserId) currentUserId = await fetchCurrentUserId();
    if (!currentUserId) {
      console.warn('[notification-realtime] user_id 未取得。あとで再試行します。');
      // 認証完了イベントを待って再試行
      document.addEventListener('notification:authReady', () => subscribe(), { once: true });
      return;
    }

    // 既存チャネルがあればクリーンアップ。
    //   先に realtimeChannel から外しておくと、片付けで届く CLOSED は下の「古いチャネル」判定で無視される。
    //   片付けが終わる前に同じ名前で作ると、古いチャネルがそのまま返ってくるので await する。
    if (realtimeChannel) {
      const old = realtimeChannel;
      realtimeChannel = null;
      connected = false;
      try { await client.removeChannel(old); } catch (_) {}
    }

    const channel = client
      .channel(`notifications:${currentUserId}`)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'notification_logs',
          filter: `user_id=eq.${currentUserId}`,
        },
        payload => emitIncoming(payload?.new)
      )
      // つぶやき新着（ADR 041）: tweets の INSERT を全員が購読し、ナビ未読バッジ／ホームカードの更新契機にする。
      // 本文は使わない（画面はサーバーから取り直す）。user_id は「自分の投稿か」の判定にだけ使う。
      // tweets は RLS 無し・supabase_realtime publication 登録済み（2026-05-03 段階4 migration）。
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'tweets' },
        payload => {
          const row = payload?.new || {};
          document.dispatchEvent(new CustomEvent('tweets:incoming', {
            detail: { id: row.id, user_id: row.user_id, created_at: row.created_at },
          }));
        }
      );
    realtimeChannel = channel;
    channel.subscribe(status => {
      if (channel !== realtimeChannel) return;   // 片付けた古いチャネルからの知らせ
      // status は SUBSCRIBED / CLOSED / CHANNEL_ERROR / TIMED_OUT
      if (status === 'SUBSCRIBED') {
        console.log('[notification-realtime] 接続成立 user_id=', currentUserId);
        connected = true;
        clearTimeout(stableTimer);
        stableTimer = setTimeout(() => { failures = 0; }, STABLE_AFTER_MS);
        // 接続できたタイミングで未読件数も同期（切断中の取りこぼし救済・つぶやきは ADR 041）
        syncUnread();
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        connected = false;
        clearTimeout(stableTimer);
        // ライブラリは失敗したチャネルを自力でも 1〜10 秒ごとに張り直す。残すとこちらの間隔調整が効かないので
        // その場で片付け、つなぎ直しは scheduleReconnect だけに任せる（このコールバックを抜けてから片付ける）
        realtimeChannel = null;
        Promise.resolve().then(() => client.removeChannel(channel)).catch(() => {});
        scheduleReconnect();
      }
    });
  } catch (e) {
    console.warn('[notification-realtime] 接続失敗', e);
    // ログインが切れたまま開きっぱなしのタブは、最長の間隔でだけ確かめる
    if (e?.status === 401) scheduleReconnect(RECONNECT_MAX_DELAY_MS);
    else scheduleReconnect();
  }
}

function scheduleReconnect(fixedDelay) {
  if (reconnectTimer) return;
  failures += 1;
  const base = fixedDelay || Math.min(RECONNECT_DELAY_MS * 2 ** (failures - 1), RECONNECT_MAX_DELAY_MS);
  // 全員が同時につなぎ直さないよう、少しずらす
  const delay = base * (1 + Math.random() * 0.2);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    console.log('[notification-realtime] 再接続を試みます');
    subscribe();
  }, delay);
  // つながらない状態が続く間も、未読件数だけは再接続のたびに取り直す
  if (!fixedDelay && failures >= 2) syncUnread();
}

// 画面に戻ってきた・通信が戻ったときは、長い間隔を待たずにすぐつなぎ直す
function reconnectNow() {
  if (connected || !reconnectTimer) return;
  if (document.visibilityState !== 'visible') return;
  if (Date.now() - lastAttemptAt < RECONNECT_DELAY_MS) return;
  subscribe();
}
document.addEventListener('visibilitychange', reconnectNow);
window.addEventListener('online', reconnectNow);

// 認証完了イベントを待ってから接続（DOMContentLoaded だと currentUser がまだ無い可能性）
function bootstrap() {
  // 既にユーザーが居ればすぐに購読開始
  if (window.currentUser?.id || window.currentUser?.supabase_id) {
    subscribe();
    return;
  }
  // なければ authReady を待つ
  document.addEventListener('notification:authReady', () => subscribe(), { once: true });
  // 念のため一定時間後に強制試行（authReady イベント未発火時のフォールバック）
  setTimeout(() => {
    if (!realtimeChannel) subscribe();
  }, 4000);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootstrap);
} else {
  bootstrap();
}

// グローバル公開（デバッグ用）
window.notificationRealtime = {
  reconnect: subscribe,
  getClient: () => supabaseClient,
};
