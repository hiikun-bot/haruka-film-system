// Supabase HTTP リクエストにタイムアウトとサーキットブレーカーを足す共通 fetch。
// Supabase が Cloudflare 522 などで応答しなくなると、PostgREST クライアントは
// デフォルトでは無制限に待ち続け、Railway 側のワーカーがハングする。これを防ぐ。

const DEFAULT_TIMEOUT_MS = 15000;       // 瞬断後の遅延応答も拾う
const DEFAULT_FAILURE_THRESHOLD = 10;   // 短時間バーストで誤発動しない
const DEFAULT_OPEN_MS = 5000;           // 復活を早期検知（half-open 探査の間隔）

function readPositiveInt(envName, fallback) {
  const raw = process.env[envName];
  if (!raw) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

const TIMEOUT_MS = readPositiveInt('SUPABASE_REQUEST_TIMEOUT_MS', DEFAULT_TIMEOUT_MS);
const FAILURE_THRESHOLD = readPositiveInt('SUPABASE_CB_FAILURE_THRESHOLD', DEFAULT_FAILURE_THRESHOLD);
const OPEN_MS = readPositiveInt('SUPABASE_CB_OPEN_MS', DEFAULT_OPEN_MS);

// ── 接続の使い回し（keep-alive）──────────────────────────────────────
// Node 同梱の fetch（undici）は、使っていない接続を 4 秒で閉じる（既定値）。
// このサーバーは 1 つの画面で DB への問い合わせを 10 本以上まとめて出すので、操作のあいだが
// 4 秒以上空くたびに、ほとんどの接続を TLS からつなぎ直すことになる。
// Supabase 専用の Agent を用意して保持時間を延ばし、一度つないだ接続を次の操作でも使い回す。
//
// Agent は Node 同梱の undici のクラスをそのまま使う（npm の undici は足さない）。
// 同梱の fetch に別の版の Agent を渡すと、Node を上げたときに受け渡しの決まりがずれて
// 「fetch failed」になることがあるため。取れない環境では何もせず、既定の接続管理のまま動く。
//
// SUPABASE_KEEPALIVE_MS=0 で無効（既定の 4 秒に戻る）。指定できるのは 0 か 1〜300000。
// 相手（Supabase の入口＝Cloudflare）は、使っていない接続を 400 秒で切る（2026-12-15 実測）。
// それより十分短くして、こちらが先に閉じるようにする（相手が閉じかけている接続へ送って
// しまう行き違いを減らすため。相手の再起動や途中の経路での切断までは防げない）。
const DEFAULT_KEEPALIVE_MS = 120000;
const MAX_KEEPALIVE_MS = 300000;

function readKeepAliveMs() {
  const raw = process.env.SUPABASE_KEEPALIVE_MS;
  if (raw === undefined || raw === '') return DEFAULT_KEEPALIVE_MS;
  const n = Math.floor(Number(raw));
  if (!Number.isFinite(n) || n < 0 || n > MAX_KEEPALIVE_MS) {
    console.warn(`[supabase-fetch] SUPABASE_KEEPALIVE_MS は 0〜${MAX_KEEPALIVE_MS} で指定してください（既定の ${DEFAULT_KEEPALIVE_MS} を使います）`);
    return DEFAULT_KEEPALIVE_MS;
  }
  return n;
}

const KEEPALIVE_MS = readKeepAliveMs();
const GLOBAL_DISPATCHER = Symbol.for('undici.globalDispatcher.1');

// undefined = まだ用意していない / null = 使わない（既定の接続管理）/ Agent = 使う
let keepAliveDispatcher;
// 用意した Agent で 1 回でも応答を受け取れたら true（＝この Node の fetch で使えると確かめられた）
let keepAliveProven = false;
// 新しくつないだ回数と、切れた回数（効き目の確認・テスト用）
const keepAliveStats = { connects: 0, disconnects: 0 };

function createKeepAliveDispatcher() {
  if (!KEEPALIVE_MS) return null;
  try {
    // 同梱の undici は、Headers などを最初に参照したときに読み込まれ、
    // そのとき既定の dispatcher（Agent）が用意される。
    void globalThis.Headers;
    const current = globalThis[GLOBAL_DISPATCHER];
    const Agent = current && current.constructor;
    // 既定の dispatcher が Agent 以外（プロキシ用・テスト用）に差し替えられているときは触らない
    if (typeof Agent !== 'function' || Agent.name !== 'Agent') return null;
    const agent = new Agent({
      keepAliveTimeout: KEEPALIVE_MS,
      // 相手が Keep-Alive ヘッダーでもっと長い時間を知らせてきても、ここで決めた時間で閉じる
      keepAliveMaxTimeout: KEEPALIVE_MS,
    });
    if (typeof agent.on === 'function') {
      agent.on('connect', () => { keepAliveStats.connects += 1; });
      agent.on('disconnect', () => { keepAliveStats.disconnects += 1; });
    }
    return agent;
  } catch (e) {
    console.warn('[supabase-fetch] keep-alive を用意できませんでした（既定の接続管理で続行）:', e && e.message);
    return null;
  }
}

function getKeepAliveDispatcher() {
  if (keepAliveDispatcher === undefined) {
    keepAliveDispatcher = createKeepAliveDispatcher();
    if (keepAliveDispatcher) console.log(`[supabase-fetch] keep-alive ${KEEPALIVE_MS}ms`);
  }
  return keepAliveDispatcher;
}

// 渡した Agent を fetch が受け付けなかったとき（Node を上げて受け渡しの決まりが変わった等）の印。
// undici は送信を始める前の引数の検査でこのエラーを出すので、何も送られていない。
function isDispatcherRejected(err) {
  return !!(err && err.cause && err.cause.code === 'UND_ERR_INVALID_ARG');
}

// closed: 通常運行 / open: 即時 reject / half-open: 1 回だけ通す
const state = {
  status: 'closed',
  failureCount: 0,
  openedAt: 0,
  halfOpenInflight: false,
};

// 状態遷移を購読するためのコールバック。
// 例: 工事中モード切替 / Slack 通知 / メトリクス送出など
const stateListeners = [];

function emitStateChange(prev, next, reason) {
  for (const cb of stateListeners) {
    try { cb({ prev, next, reason, openedAt: state.openedAt }); }
    catch (e) { console.error('[supabase-cb] listener error:', e && e.message); }
  }
}

function logStateChange(next, reason) {
  console.warn(`[supabase-cb] ${state.status} → ${next}${reason ? ` (${reason})` : ''}`);
}

function toOpen(reason) {
  const prev = state.status;
  if (prev !== 'open') logStateChange('open', reason);
  state.status = 'open';
  state.openedAt = Date.now();
  state.halfOpenInflight = false;
  if (prev !== 'open') emitStateChange(prev, 'open', reason);
}

function toClosed() {
  const prev = state.status;
  if (prev !== 'closed') logStateChange('closed', 'recovered');
  state.status = 'closed';
  state.failureCount = 0;
  state.openedAt = 0;
  state.halfOpenInflight = false;
  if (prev !== 'closed') emitStateChange(prev, 'closed', 'recovered');
}

function tryHalfOpen() {
  if (state.halfOpenInflight) return false;
  const prev = state.status;
  logStateChange('half-open', 'probe');
  state.status = 'half-open';
  state.halfOpenInflight = true;
  emitStateChange(prev, 'half-open', 'probe');
  return true;
}

function recordSuccess() {
  if (state.status === 'half-open') {
    toClosed();
  } else if (state.status === 'closed' && state.failureCount > 0) {
    state.failureCount = 0;
  }
}

function recordFailure(reason) {
  if (state.status === 'half-open') {
    toOpen(`half-open failed: ${reason}`);
    return;
  }
  state.failureCount += 1;
  if (state.failureCount >= FAILURE_THRESHOLD) {
    toOpen(`${state.failureCount} consecutive failures: ${reason}`);
  }
}

function checkCircuit() {
  if (state.status === 'closed') return null;
  if (state.status === 'open') {
    if (Date.now() - state.openedAt >= OPEN_MS) {
      if (tryHalfOpen()) return null;
    }
    const err = new Error('supabase circuit breaker open');
    err.code = 'SUPABASE_CB_OPEN';
    return err;
  }
  // half-open: 同時に複数通すと意味が無いので probe 中は弾く
  if (state.halfOpenInflight) {
    const err = new Error('supabase circuit breaker half-open probe in-flight');
    err.code = 'SUPABASE_CB_PROBE';
    return err;
  }
  return null;
}

// 外部から渡された AbortSignal と内部の timeout 用 AbortController を合成する。
function combineSignals(externalSignal, controller) {
  if (!externalSignal) return;
  if (externalSignal.aborted) {
    controller.abort(externalSignal.reason);
    return;
  }
  externalSignal.addEventListener('abort', () => controller.abort(externalSignal.reason), { once: true });
}

async function supabaseFetch(input, init = {}) {
  const cbErr = checkCircuit();
  if (cbErr) throw cbErr;

  const controller = new AbortController();
  combineSignals(init.signal, controller);
  const timer = setTimeout(() => {
    controller.abort(new Error(`supabase request timeout after ${TIMEOUT_MS}ms`));
  }, TIMEOUT_MS);

  try {
    const fetchInit = { ...init, signal: controller.signal };
    // 呼び出し側が dispatcher を指定しているときはそれを優先する
    let usingKeepAlive = false;
    if (!fetchInit.dispatcher) {
      const dispatcher = getKeepAliveDispatcher();
      if (dispatcher) {
        fetchInit.dispatcher = dispatcher;
        usingKeepAlive = true;
      }
    }
    let res;
    try {
      res = await fetch(input, fetchInit);
      if (usingKeepAlive) keepAliveProven = true;
    } catch (err) {
      // まだ 1 回も成功していない Agent が、送信前の検査で断られたときだけ既定の接続管理に戻す。
      // 一度でも使えた後の同じエラーは、その通信の中身の問題なのでそのまま返す。
      if (!usingKeepAlive || keepAliveProven || !isDispatcherRejected(err)) throw err;
      console.warn('[supabase-fetch] keep-alive の Agent が使えないため、既定の接続管理に戻します:', err.cause.message);
      keepAliveDispatcher = null;
      const { dispatcher: _rejected, ...retryInit } = fetchInit;
      // 送信前に止まっているので、書き込みでも二重にはならない
      res = await fetch(input, retryInit);
    }
    // 5xx は Supabase / Cloudflare 側の障害として扱う（4xx は業務エラーなので素通し）
    if (res.status >= 500) {
      recordFailure(`HTTP ${res.status}`);
    } else {
      recordSuccess();
    }
    return res;
  } catch (err) {
    const reason = err && err.name === 'AbortError' ? 'timeout/abort' : err && err.message || 'unknown';
    recordFailure(reason);
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = supabaseFetch;
module.exports.onStateChange = (cb) => { if (typeof cb === 'function') stateListeners.push(cb); };
module.exports.getStatus = () => state.status;
module.exports.getStateSnapshot = () => ({ ...state });
module.exports.getKeepAliveInfo = () => ({
  keepAliveMs: KEEPALIVE_MS,
  // まだ 1 回も通信していないときは null（用意は最初の通信のとき）
  enabled: keepAliveDispatcher === undefined ? null : !!keepAliveDispatcher,
  connects: keepAliveStats.connects,
  disconnects: keepAliveStats.disconnects,
});
module.exports.__internal = { state, TIMEOUT_MS, FAILURE_THRESHOLD, OPEN_MS, KEEPALIVE_MS };
