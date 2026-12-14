// supabase-fetch-keepalive.test.js から、素の Node（jest の外）で動かす子プロセス。
// jest の中では globalThis が jest 用の別物になり、Node 同梱 undici の既定 dispatcher が見えない。
// 本番と同じ条件で確かめるために、ここだけ別プロセスにしている。
//
// 使い方: SUPABASE_KEEPALIVE_MS=<ms> node supabase-fetch-keepalive-child.js <手順> [<手順> ...]
//   最初に 1 回通信し、そのあと手順を順に実行する。手順ごとに直後の「接続の本数」を記録する。
//     gap:<ms>        … 指定ミリ秒待ってから通信する
//     idle-close:<ms> … こちら（クライアント）が使っていない接続を閉じるのを最長 <ms> 待ってから通信する
//     server-close    … サーバー側から接続を切ってから通信する（相手都合の切断）

const http = require('http');
const path = require('path');

const supabaseFetch = require(path.join(__dirname, '..', '..', 'utils', 'supabase-fetch'));
const steps = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  let connections = 0;
  const sockets = new Set();
  const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end('{"ok":true}');
  });
  server.on('connection', (socket) => {
    connections += 1;
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  // Supabase の入口（Cloudflare）と同じ条件にする:
  // 応答に「Keep-Alive: timeout=N」の目安を付けず、サーバー側からは切らない。
  // （Node の http サーバーは既定で timeout=5 を付け、undici はその目安を優先して早く閉じる）
  server.keepAliveTimeout = 0;
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;

  const counts = [];
  const waited = [];
  const hit = async () => {
    const res = await supabaseFetch(`${base}/x`);
    await res.text();
    counts.push(connections);
  };
  // 開いている接続がすべて閉じるまで待つ（最長 limitMs）。閉じたら true
  const waitAllClosed = async (limitMs) => {
    const started = Date.now();
    while (sockets.size > 0 && Date.now() - started < limitMs) await sleep(20);
    waited.push(Date.now() - started);
    return sockets.size === 0;
  };

  await hit();
  const closed = [];
  for (const step of steps) {
    const [kind, arg] = step.split(':');
    if (kind === 'gap') {
      await sleep(Number(arg));
    } else if (kind === 'idle-close') {
      closed.push(await waitAllClosed(Number(arg)));
    } else if (kind === 'server-close') {
      for (const s of sockets) s.destroy();
      closed.push(await waitAllClosed(2000));
      await sleep(50);
    }
    await hit();
  }

  const info = supabaseFetch.getKeepAliveInfo();
  process.stdout.write('\nRESULT ' + JSON.stringify({ counts, closed, waited, info }) + '\n');
  if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
  server.close(() => process.exit(0));
})().catch((e) => {
  process.stdout.write('\nRESULT ' + JSON.stringify({ error: String(e && e.message) }) + '\n');
  process.exit(1);
});
