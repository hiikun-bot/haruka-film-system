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

  test('数字でない・マイナス・空の指定は既定の 120 秒として扱う', () => {
    expect(loadFresh('abc').getKeepAliveInfo().keepAliveMs).toBe(120000);
    expect(loadFresh('-5').getKeepAliveInfo().keepAliveMs).toBe(120000);
    expect(loadFresh('').getKeepAliveInfo().keepAliveMs).toBe(120000);
    expect(loadFresh('30000.9').getKeepAliveInfo().keepAliveMs).toBe(30000);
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
describe('supabase-fetch keep-alive（実際の接続）', () => {
  const child = path.join(__dirname, 'helpers', 'supabase-fetch-keepalive-child.js');

  function runChild(keepAliveMs, gaps) {
    const out = execFileSync(process.execPath, [child, ...gaps.map(String)], {
      env: { ...process.env, SUPABASE_KEEPALIVE_MS: String(keepAliveMs) },
      encoding: 'utf8',
      timeout: 30000,
    });
    const line = out.split('\n').filter((l) => l.startsWith('RESULT ')).pop();
    return JSON.parse(line.slice('RESULT '.length));
  }

  test('保持時間のあいだは同じ接続を使い回し、過ぎたらつなぎ直す', () => {
    // 保持 1 秒: 50ms 後は使い回し（1 本のまま）→ 1.9 秒後はつなぎ直し（2 本目）
    const r = runChild(1000, [50, 1900]);
    expect(r.error).toBeUndefined();
    expect(r.counts).toEqual([1, 1, 2]);
    expect(r.info).toMatchObject({ keepAliveMs: 1000, enabled: true, connects: 2 });
  }, 40000);

  test('Node の既定（4 秒）より長く空いても、保持時間内なら使い回す', () => {
    const kept = runChild(20000, [4500]);
    expect(kept.error).toBeUndefined();
    expect(kept.counts).toEqual([1, 1]);
    expect(kept.info).toMatchObject({ enabled: true, connects: 1 });

    // 無効（0）にすると、同じ間隔でつなぎ直しになる＝延ばした分が効いている
    const off = runChild(0, [4500]);
    expect(off.error).toBeUndefined();
    expect(off.counts).toEqual([1, 2]);
    expect(off.info).toMatchObject({ enabled: false });
  }, 40000);
});
