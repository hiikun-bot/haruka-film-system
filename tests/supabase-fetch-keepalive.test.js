// supabase-fetch の「接続の使い回し（keep-alive）」のテスト。
// Node 同梱の fetch は使っていない接続を 4 秒で閉じるので、Supabase 用に保持時間を延ばしている。

const path = require('path');
const { execFileSync } = require('child_process');

const GLOBAL_DISPATCHER = Symbol.for('undici.globalDispatcher.1');
const realFetch = global.fetch;

function loadFresh(envValue) {
  jest.resetModules();
  const saved = process.env.SUPABASE_KEEPALIVE_MS;
  if (envValue === undefined) delete process.env.SUPABASE_KEEPALIVE_MS;
  else process.env.SUPABASE_KEEPALIVE_MS = envValue;
  try {
    return require('../utils/supabase-fetch');
  } finally {
    if (saved === undefined) delete process.env.SUPABASE_KEEPALIVE_MS;
    else process.env.SUPABASE_KEEPALIVE_MS = saved;
  }
}

// jest の中では Node 同梱 undici の既定 dispatcher が見えないので、同じ形の代役を置く。
// （本物の Agent を使った確認は、下の「実際の接続」で別プロセスにして行う）
function installFakeAgent() {
  const created = [];
  class Agent {
    constructor(options) { this.options = options; this.handlers = {}; created.push(this); }
    dispatch() {}
    on(name, fn) { this.handlers[name] = fn; return this; }
  }
  const original = globalThis[GLOBAL_DISPATCHER];
  globalThis[GLOBAL_DISPATCHER] = new Agent(undefined);
  created.length = 0;
  return {
    created,
    restore() {
      if (original === undefined) delete globalThis[GLOBAL_DISPATCHER];
      else globalThis[GLOBAL_DISPATCHER] = original;
    },
  };
}

function captureFetch() {
  const calls = [];
  global.fetch = async (input, init) => { calls.push(init); return { status: 200 }; };
  return calls;
}

describe('supabase-fetch keep-alive（組み立て）', () => {
  let logSpy;
  let fake;
  beforeEach(() => {
    logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    fake = installFakeAgent();
  });
  afterEach(() => {
    global.fetch = realFetch;
    fake.restore();
    logSpy.mockRestore();
  });

  test('既定は 120 秒で、専用の Agent を 1 つだけ作って毎回渡す', async () => {
    const supabaseFetch = loadFresh(undefined);
    // 最初の通信までは用意しない
    expect(supabaseFetch.getKeepAliveInfo()).toMatchObject({ keepAliveMs: 120000, enabled: null });
    expect(fake.created).toHaveLength(0);

    const calls = captureFetch();
    await supabaseFetch('http://example.invalid/rest/v1/x', { method: 'GET' });
    await supabaseFetch('http://example.invalid/rest/v1/y');

    expect(fake.created).toHaveLength(1);
    expect(fake.created[0].options).toEqual({ keepAliveTimeout: 120000, keepAliveMaxTimeout: 120000 });
    expect(calls).toHaveLength(2);
    expect(calls[0].dispatcher).toBe(fake.created[0]);
    expect(calls[1].dispatcher).toBe(fake.created[0]);
    // これまでどおり method とタイムアウト用の signal も渡る
    expect(calls[0].method).toBe('GET');
    expect(calls[0].signal).toBeInstanceOf(AbortSignal);
    expect(supabaseFetch.getKeepAliveInfo().enabled).toBe(true);
  });

  test('つないだ回数・切れた回数を数える', async () => {
    const supabaseFetch = loadFresh('30000');
    captureFetch();
    await supabaseFetch('http://example.invalid/rest/v1/x');
    const agent = fake.created[0];
    expect(agent.options).toEqual({ keepAliveTimeout: 30000, keepAliveMaxTimeout: 30000 });
    agent.handlers.connect();
    agent.handlers.connect();
    agent.handlers.disconnect();
    expect(supabaseFetch.getKeepAliveInfo()).toMatchObject({ connects: 2, disconnects: 1 });
  });

  test('SUPABASE_KEEPALIVE_MS=0 なら Agent を作らず、dispatcher も渡さない', async () => {
    const supabaseFetch = loadFresh('0');
    const calls = captureFetch();
    await supabaseFetch('http://example.invalid/rest/v1/x');
    expect(fake.created).toHaveLength(0);
    expect(calls[0].dispatcher).toBeUndefined();
    expect(supabaseFetch.getKeepAliveInfo()).toMatchObject({ keepAliveMs: 0, enabled: false });
  });

  test('数字でない・マイナス・上限（300 秒）超えの指定は、警告して既定の 120 秒として扱う', () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(loadFresh('abc').getKeepAliveInfo().keepAliveMs).toBe(120000);
      expect(loadFresh('-5').getKeepAliveInfo().keepAliveMs).toBe(120000);
      // 相手（400 秒）より長いと「こちらが先に閉じる」が崩れる
      expect(loadFresh('400000').getKeepAliveInfo().keepAliveMs).toBe(120000);
      // タイマーがあふれる大きさ
      expect(loadFresh('2147483648').getKeepAliveInfo().keepAliveMs).toBe(120000);
      expect(warnSpy).toHaveBeenCalledTimes(4);
    } finally {
      warnSpy.mockRestore();
    }
  });

  test('空は既定、範囲内の値はそのまま（小数は切り捨て）', () => {
    expect(loadFresh('').getKeepAliveInfo().keepAliveMs).toBe(120000);
    expect(loadFresh('30000.9').getKeepAliveInfo().keepAliveMs).toBe(30000);
    expect(loadFresh('300000').getKeepAliveInfo().keepAliveMs).toBe(300000);
  });

  test('呼び出し側が dispatcher を指定したときはそれを使う', async () => {
    const supabaseFetch = loadFresh(undefined);
    const mine = { dispatch() {} };
    const calls = captureFetch();
    await supabaseFetch('http://example.invalid/rest/v1/x', { dispatcher: mine });
    expect(calls[0].dispatcher).toBe(mine);
  });

  test('既定の dispatcher が Agent 以外（プロキシ用など）のときは触らない', async () => {
    class ProxyAgent { dispatch() {} }
    globalThis[GLOBAL_DISPATCHER] = new ProxyAgent();
    const supabaseFetch = loadFresh(undefined);
    const calls = captureFetch();
    await supabaseFetch('http://example.invalid/rest/v1/x');
    expect(calls[0].dispatcher).toBeUndefined();
    expect(supabaseFetch.getKeepAliveInfo().enabled).toBe(false);
  });

  test('既定の dispatcher が見つからない環境では、これまでどおり動く', async () => {
    delete globalThis[GLOBAL_DISPATCHER];
    const supabaseFetch = loadFresh(undefined);
    const calls = captureFetch();
    const res = await supabaseFetch('http://example.invalid/rest/v1/x');
    expect(res.status).toBe(200);
    expect(calls[0].dispatcher).toBeUndefined();
    expect(supabaseFetch.getKeepAliveInfo().enabled).toBe(false);
  });

  // Node を上げて、fetch が Agent を受け付けなくなった場合の備え
  function rejectDispatcher(calls) {
    global.fetch = async (input, init) => {
      calls.push(init);
      if (init.dispatcher) {
        const cause = Object.assign(new Error('invalid onRequestStart method'), { code: 'UND_ERR_INVALID_ARG' });
        throw Object.assign(new TypeError('fetch failed'), { cause });
      }
      return { status: 200 };
    };
  }

  test('最初の通信で Agent が断られたら、既定の接続管理に戻してやり直す', async () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const supabaseFetch = loadFresh(undefined);
      const calls = [];
      rejectDispatcher(calls);
      const res = await supabaseFetch('http://example.invalid/rest/v1/x', { method: 'POST', body: '{}' });
      expect(res.status).toBe(200);
      // 1 回目は Agent つき → 断られる → 2 回目は Agent なしでやり直し
      expect(calls).toHaveLength(2);
      expect(calls[0].dispatcher).toBeTruthy();
      expect(calls[1].dispatcher).toBeUndefined();
      expect(calls[1].method).toBe('POST');
      expect(supabaseFetch.getKeepAliveInfo().enabled).toBe(false);
      expect(supabaseFetch.getStatus()).toBe('closed');
      // 以後は最初から Agent なし
      await supabaseFetch('http://example.invalid/rest/v1/y');
      expect(calls).toHaveLength(3);
      expect(calls[2].dispatcher).toBeUndefined();
    } finally {
      warnSpy.mockRestore();
    }
  });

  test('一度でも使えた Agent なら、同じエラーが出ても外さず、やり直しもしない', async () => {
    const supabaseFetch = loadFresh(undefined);
    const calls = captureFetch();
    await supabaseFetch('http://example.invalid/rest/v1/x');
    expect(calls[0].dispatcher).toBeTruthy();

    const failing = [];
    rejectDispatcher(failing);
    await expect(supabaseFetch('http://example.invalid/rest/v1/y')).rejects.toThrow('fetch failed');
    expect(failing).toHaveLength(1);
    expect(supabaseFetch.getKeepAliveInfo().enabled).toBe(true);
  });

  test('通信そのものの失敗（接続できない等）では Agent を外さない', async () => {
    const supabaseFetch = loadFresh(undefined);
    const calls = [];
    global.fetch = async (input, init) => {
      calls.push(init);
      throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) });
    };
    await expect(supabaseFetch('http://example.invalid/rest/v1/x')).rejects.toThrow('fetch failed');
    expect(calls).toHaveLength(1);
    expect(supabaseFetch.getKeepAliveInfo().enabled).toBe(true);
  });

  test('Agent の用意に失敗しても通信は止めない', async () => {
    class Agent { constructor() { throw new Error('boom'); } }
    // constructor だけ Agent に見せる（new すると投げる）
    globalThis[GLOBAL_DISPATCHER] = Object.create(Agent.prototype);
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const supabaseFetch = loadFresh(undefined);
      const calls = captureFetch();
      const res = await supabaseFetch('http://example.invalid/rest/v1/x');
      expect(res.status).toBe(200);
      expect(calls[0].dispatcher).toBeUndefined();
      expect(warnSpy).toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
    }
  });
});

// 本物の Agent・本物の接続での確認。jest の外（素の Node）で動かす。
// 時間に頼る判定は、CI が一時的に止まっても落ちないよう余裕を大きく取っている。
describe('supabase-fetch keep-alive（実際の接続）', () => {
  const child = path.join(__dirname, 'helpers', 'supabase-fetch-keepalive-child.js');

  function runChild(keepAliveMs, steps) {
    const out = execFileSync(process.execPath, [child, ...steps], {
      env: { ...process.env, SUPABASE_KEEPALIVE_MS: String(keepAliveMs) },
      encoding: 'utf8',
      timeout: 60000,
    });
    const line = out.split('\n').filter((l) => l.startsWith('RESULT ')).pop();
    return JSON.parse(line.slice('RESULT '.length));
  }

  test('保持時間のあいだは同じ接続を使い回す', () => {
    const r = runChild(20000, ['gap:50', 'gap:50']);
    expect(r.error).toBeUndefined();
    expect(r.counts).toEqual([1, 1, 1]);
    expect(r.info).toMatchObject({ keepAliveMs: 20000, enabled: true, connects: 1 });
  }, 70000);

  test('保持時間を過ぎたらこちらから閉じ、次の通信はつなぎ直す', () => {
    // 保持 1 秒。閉じるのを最長 15 秒待つ（固定の待ち時間に頼らない）
    const r = runChild(1000, ['idle-close:15000']);
    expect(r.error).toBeUndefined();
    expect(r.closed).toEqual([true]);
    expect(r.counts).toEqual([1, 2]);
    expect(r.info).toMatchObject({ enabled: true, connects: 2 });
  }, 70000);

  test('Node の既定（4 秒）より長く空いても、保持時間内なら使い回す', () => {
    const kept = runChild(60000, ['gap:6500']);
    expect(kept.error).toBeUndefined();
    expect(kept.counts).toEqual([1, 1]);
    expect(kept.info).toMatchObject({ enabled: true, connects: 1 });

    // 無効（0）のときは、Node の既定どおり数秒で閉じてつなぎ直しになる＝延ばした分が効いている
    const off = runChild(0, ['idle-close:20000']);
    expect(off.error).toBeUndefined();
    expect(off.closed).toEqual([true]);
    expect(off.counts).toEqual([1, 2]);
    expect(off.info).toMatchObject({ enabled: false });
  }, 70000);

  test('相手から先に切られても、次の通信は新しい接続で通る', () => {
    const r = runChild(60000, ['server-close', 'gap:50']);
    expect(r.error).toBeUndefined();
    expect(r.closed).toEqual([true]);
    expect(r.counts).toEqual([1, 2, 2]);
    expect(r.info).toMatchObject({ enabled: true, connects: 2 });
  }, 70000);
});
