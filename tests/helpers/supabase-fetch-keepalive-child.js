// supabase-fetch-keepalive.test.js から、素の Node（jest の外）で動かす子プロセス。
// jest の中では globalThis が jest 用の別物になり、Node 同梱 undici の既定 dispatcher が見えない。
// 本番と同じ条件で確かめるために、ここだけ別プロセスにしている。
//
// 使い方: SUPABASE_KEEPALIVE_MS=<ms> node supabase-fetch-keepalive-child.js <gapMs> [<gapMs> ...]
// 1 回通信したあと、指定した間隔を空けて通信をくり返し、各回の直後の「接続の本数」を返す。

const http = require('http');
const path = require('path');

const supabaseFetch = require(path.join(__dirname, '..', '..', 'utils', 'supabase-fetch'));
const gaps = process.argv.slice(2).map(Number);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  let connections = 0;
  const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end('{"ok":true}');
  });
  server.on('connection', () => { connections += 1; });
  // Supabase の入口（Cloudflare）と同じ条件にする:
  // 応答に「Keep-Alive: timeout=N」の目安を付けず、サーバー側からは切らない。
  // （Node の http サーバーは既定で timeout=5 を付け、undici はその目安を優先して早く閉じる）
  server.keepAliveTimeout = 0;
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;

  const counts = [];
  const hit = async () => {
    const res = await supabaseFetch(`${base}/x`);
    await res.text();
    counts.push(connections);
  };
  await hit();
  for (const gap of gaps) {
    await sleep(gap);
    await hit();
  }

  const info = supabaseFetch.getKeepAliveInfo();
  process.stdout.write('\nRESULT ' + JSON.stringify({ counts, info }) + '\n');
  if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
  server.close(() => process.exit(0));
})().catch((e) => {
  process.stdout.write('\nRESULT ' + JSON.stringify({ error: String(e && e.message) }) + '\n');
  process.exit(1);
});
