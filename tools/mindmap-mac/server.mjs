// マインドマップの声とAIを動かす、本人のMacの道具（ADR 070 の追記）。このMacの中だけで動く小さなサーバー。
//   声 → Haruka Voice の聞き取り（whisper-server・Macの中）→ 文字 → Claude（claude -p）→ 枝
// 画面とマップは持たない。どちらも HFS のものを、鍵で取り寄せる（だから、いつも本番と同じ版になる）。
// Macの中に残すのは、話した内容の文字・相談の記録・鍵だけ（DATA_DIR）。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { SYSTEM, TIDY, buildPrompt, buildTidy, parseLine, parseTidy, cleanSpeech, shaky } from './brain.mjs';
import { ASK, buildAsk, parseAsk } from './ask.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3479;
const DATA = process.env.DATA_DIR || path.join(ROOT, 'data');
const HFS = process.env.HFS_BASE || 'https://app.harukafilm.com';
// HFSの画面の住所。前の住所（railway.app）も同じHFSなので、そちらで開いていても声とAIを使えるようにする
const SCREENS = [HFS, 'https://haruka-film-system-production.up.railway.app'];
const MODEL = process.env.MODEL || 'claude-sonnet-5-6';
const ASK_MODEL = process.env.ASK_MODEL || 'claude-opus-5-6';
// 本人の事情を書いたノート（無くてもよい）。相談のときだけ読む
const ABOUT = process.env.ABOUT_FILE || '';
const CLAUDE = process.env.CLAUDE_BIN || 'claude';
const EMPTY = fs.mkdtempSync(path.join(os.tmpdir(), 'koe-mindmap-'));   // AIを動かす空の場所（手元のファイルを見せない）
const TALK = path.join(DATA, 'talk');
fs.mkdirSync(TALK, { recursive: true });
const ASKS = path.join(DATA, 'ask');
fs.mkdirSync(ASKS, { recursive: true, mode: 0o700 });
const KOE = path.join(os.homedir(), 'Library/Application Support/koe-input');
/** よく出る言葉：Haruka Voice の辞書と、この道具だけの 言葉.txt（1行に1つ） */
const words = f => { try { return fs.readFileSync(f, 'utf8').split('\n').map(s => s.replace('★', '').trim()).filter(Boolean); } catch { return []; } };
const dict = () => [...new Set([...words(path.join(KOE, '辞書.txt')).slice(0, 120), ...words(path.join(DATA, '言葉.txt'))])];

class Stop extends Error { constructor(status, msg) { super(msg); this.status = status; } }

// ---------- 聞き取り：動いている Haruka Voice のエンジンを借りる ----------
let enginePort = 0;
function findEngine() {
  try {
    const m = execFileSync('/bin/ps', ['-axo', 'command'], { encoding: 'utf8', maxBuffer: 2e7 }).split('\n')
      .filter(l => l.startsWith('/opt/homebrew/bin/whisper-server')).map(l => l.match(/--port (\d+)/)).find(Boolean);
    return m ? Number(m[1]) : 0;
  } catch { return 0; }
}
const NOT_RUNNING = 'Haruka Voice が動いていません。Haruka Voice を起動してから、もう一度お試しください';
/** Haruka Voice が覚えた聞き間違いを、こちらでも直す（短い言葉は、別の言葉まで変えてしまうので使わない） */
function fixWords(t) {
  try {
    const list = JSON.parse(fs.readFileSync(path.join(KOE, '置換.json'), 'utf8'));
    for (const { from, to } of list) if (typeof from === 'string' && from.length >= 4 && typeof to === 'string') t = t.split(from).join(to);
  } catch { /* 無ければそのまま */ }
  return t;
}
/** しばらく使っていないと、最初の聞き取りだけ5秒ほどかかる。話しはじめる前に、無音を1つ聞かせて起こしておく */
let usedAt = 0;
function wakeEngine() {
  if (!enginePort || Date.now() - usedAt < 60000) return;
  usedAt = Date.now();
  const wav = Buffer.alloc(44 + 32000); wav.write('RIFF', 0); wav.writeUInt32LE(36 + 32000, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(16000, 24); wav.writeUInt32LE(32000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(32000, 40);
  transcribe(wav, '').catch(() => {});
}
async function transcribe(wav, heads) {
  enginePort ||= findEngine();
  if (!enginePort) throw new Stop(503, NOT_RUNNING);
  usedAt = Date.now();
  // 11.9秒までの話は、聞く幅を短くして速くする（幅768。koe-input で正確さを比べて決めた値）
  const seconds = (wav.length - 44) / 32000, prompt = [...dict(), ...(heads ? [heads] : [])].join('、') + '。';
  const send = ctx => {
    const f = new FormData();
    // 設定は毎回すべて送る（エンジンが前の回の設定を持ち越すことがあるため。koe-input/main.swift と同じ）
    for (const [k, v] of Object.entries({ response_format: 'json', temperature: '0', temperature_inc: '0.2', audio_ctx: String(ctx), beam_size: '-1', no_language_probabilities: 'false', prompt })) f.set(k, v);
    f.set('file', new Blob([wav], { type: 'audio/wav' }), 'a.wav');
    return fetch(`http://127.0.0.1:${enginePort}/inference`, { method: 'POST', body: f, signal: AbortSignal.timeout(40000) });
  };
  const ask = async ctx => {
    let r;
    try { r = await send(ctx); } catch (e) {
      if (e.name === 'TimeoutError') throw new Stop(504, '聞き取りに時間がかかりすぎました');
      enginePort = findEngine();                       // Haruka Voice を起動し直すと番号が変わる
      if (!enginePort) throw new Stop(503, NOT_RUNNING);
      r = await send(ctx);
    }
    const j = await r.json().catch(() => ({}));
    if (typeof j.text !== 'string') throw new Stop(502, '声を文字にできませんでした');
    return j.text;
  };
  const fast = seconds + 1.7 <= 768 / 50;
  let text = await ask(fast ? 768 : 0);
  if (fast && shaky(text)) text = await ask(0);
  return cleanSpeech(fixWords(text));
}

// ---------- 枝を考える ----------
// AIの起動に約0.5秒かかるので、話している間に1つ起動して待たせておく。1つの話に1つ使い切る
// 相談のときだけ、Webの検索を使える（ページを開く・手元のファイルを読む・書く道具は渡さない）
const ARGS = system => ['-p', '--model', system === ASK ? ASK_MODEL : MODEL, '--system-prompt', system, ...(system === ASK ? ['--tools', 'WebSearch', '--allowedTools', 'WebSearch'] : ['--tools', '']), '--setting-sources', '', '--strict-mcp-config', '--no-session-persistence', '--effort', 'low',
  '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages'];
let spare = null, spareTimer;
function launch(system = SYSTEM) {
  const env = { ...process.env }; delete env.CLAUDECODE; delete env.CLAUDE_CODE_ENTRYPOINT;
  const p = spawn(CLAUDE, ARGS(system), { cwd: EMPTY, env });
  p.err = ''; p.stderr.on('data', d => { p.err = (p.err + d).slice(-600); }); p.stdin.on('error', () => {});
  p.on('error', () => { p.dead = true; }); p.on('close', () => { p.dead = true; if (spare === p) spare = null; });
  return p;
}
const dropSpare = () => { const p = spare; spare = null; if (p) p.kill(); };
function warm() {
  if (!spare || spare.dead) spare = launch();
  clearTimeout(spareTimer); spareTimer = setTimeout(dropSpare, 90000); spareTimer.unref();   // 使わなければ片付ける
}
process.on('exit', dropSpare);
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => process.exit(0));

/** 頼みごとを1つ渡して、返ってきた文字を onText へ流す。最後まで返らなければ失敗 */
function talkTo(p, content, onText, gone, limit, onLook) {
  return new Promise((ok, ng) => {
    let buf = '', whole = false;
    const t = setTimeout(() => p.kill(), limit);
    gone(() => p.kill());
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', d => {
      buf += d; const a = buf.split('\n'); buf = a.pop();
      for (const l of a) {
        if (!/text_delta|"result"|"tool_use"/.test(l)) continue;
        try { const e = JSON.parse(l); if (e.event?.delta?.type === 'text_delta') onText(e.event.delta.text); if (onLook && e.type === 'assistant') for (const c of e.message.content) if (c.type === 'tool_use') onLook(String(c.input?.query || '').slice(0, 100)); if (e.type === 'result' && !e.is_error) whole = true; } catch { /* 途中の知らせは読めなくてもよい */ }
      }
    });
    p.on('error', () => { clearTimeout(t); ng(new Stop(502, 'AIを呼び出せませんでした')); });
    p.on('close', () => { clearTimeout(t); if (!whole) console.error('AIの返事が途中で終わりました:', p.err.slice(-300)); ok(whole); });
    p.stdin.end(JSON.stringify({ type: 'user', message: { role: 'user', content } }) + '\n');
  });
}
/** できた枝から onOp へ渡す。1つも読めなければ失敗 */
async function think(body, onOp, gone) {
  const p = spare && !spare.dead ? spare : launch(); spare = null;
  let out = '', seen = 0;
  const lines = end => { const a = out.split('\n'); out = end ? '' : a.pop(); for (const l of a) { const o = parseLine(l); if (o) { seen++; if (!o.none) onOp(o); } } };
  const done = talkTo(p, buildPrompt(body, dict()), s => { out += s; lines(); }, gone, 45000);
  warm();
  await done; lines(true);
  if (!seen) throw new Stop(502, 'AIの返事を読めませんでした');
}
/** マップ全体の並べ直しの案。途中で切れた案は使わない */
async function tidy(body, gone) {
  let out = '';
  const whole = await talkTo(launch(TIDY), buildTidy(body, dict()), s => { out += s; }, gone, 180000);
  const plan = parseTidy(out);
  if (!whole || !plan.rows.length) throw new Stop(502, '整理の案を作れませんでした。もう一度お試しください');
  return plan;
}

// ---------- AIに相談する ----------
const ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const fileOf = (dir, id) => { if (!ID.test(id)) throw new Stop(404, 'マップが見つかりません'); return path.join(dir, id + '.json'); };
const askFile = id => fileOf(ASKS, id);
const askLog = id => { try { return JSON.parse(fs.readFileSync(askFile(id), 'utf8')); } catch (e) { if (e instanceof Stop) throw e; return []; } };
async function ask(id, body, put, gone) {
  if (typeof body.q !== 'string' || !body.q.trim() || body.q.length > 4000) throw new Stop(400, '相談の文字を入れてください（4000文字まで）');
  const past = askLog(id).slice(-6); let about = '', out = '', left = false;
  try { about = fs.readFileSync(ABOUT, 'utf8').slice(0, 40000); } catch { /* 無くても答えられる */ }
  const today = new Date().toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', dateStyle: 'full', timeStyle: 'short' });
  const whole = await talkTo(launch(ASK), buildAsk(body, past, about, today, dict()), s => { out += s; put({ text: s }); }, kill => gone(() => { left = true; kill(); }), 240000, look => { out = ''; put({ look }); });
  if (left) return;
  const { a, ops } = parseAsk(out, Array.isArray(body.map) ? body.map : []);
  if (!whole || !a) throw new Stop(502, '返事が途中で終わりました。もう一度お試しください');
  const row = { at: new Date().toISOString(), q: body.q.trim(), a, ops }, f = askFile(id);
  fs.writeFileSync(f + '.tmp', JSON.stringify([...askLog(id), row].slice(-100)), { mode: 0o600 }); fs.renameSync(f + '.tmp', f);
  put({ end: row });
}

// ---------- 話した内容の記録（文字だけ。録音は残さない） ----------
function talk(method, id, b) {
  const f = fileOf(TALK, id);
  if (method === 'PUT') {
    if (!Array.isArray(b.rows)) throw new Stop(400, '記録の形が違います');
    const rows = b.rows.slice(-3000).map(r => ({ at: String(r.at).slice(0, 30), t: String(r.t).slice(0, 1000), n: Number.isInteger(r.n) ? r.n : null, ...(r.w === 'me' || r.w === 'them' ? { w: r.w } : {}), ...(r.p ? { p: String(r.p).slice(0, 20) } : {}), ...(r.i ? { i: String(r.i).slice(0, 80) } : {}) }));
    const ai = Object.fromEntries(Object.entries(b.ai && typeof b.ai === 'object' ? b.ai : {}).filter(([k, v]) => /^[\w-]{1,40}$/.test(k) && typeof v === 'string').slice(0, 1500));
    if (rows.length || Object.keys(ai).length) { fs.writeFileSync(f + '.tmp', JSON.stringify({ rows, ai })); fs.renameSync(f + '.tmp', f); } else fs.rmSync(f, { force: true });
    return {};
  }
  try { const j = JSON.parse(fs.readFileSync(f, 'utf8')); return Array.isArray(j) ? { rows: j, ai: {} } : j; } catch { return { rows: [], ai: {} }; }
}

// ---------- HFS から取り寄せる（画面・マップ） ----------
const LINK = path.join(DATA, 'link.json'), APP = path.join(DATA, 'app');
fs.mkdirSync(APP, { recursive: true });
const put600 = (f, t) => { fs.writeFileSync(f + '.tmp', t, { mode: 0o600 }); fs.renameSync(f + '.tmp', f); };
let link = null; try { link = JSON.parse(fs.readFileSync(LINK, 'utf8')); } catch { /* まだつないでいない */ }
// 前の道具で作ったマップの番号 → HFSへ移したあとの番号（前のリンクから来ても開けるように）
let moved = {}; try { moved = JSON.parse(fs.readFileSync(path.join(DATA, 'moved.json'), 'utf8')); } catch { /* 無ければそのまま */ }
const NOT_LINKED = 'HFSとつながっていません。このMacのブラウザで、HFSのマインドマップを一度開いてください';
async function hfs(p, method = 'GET', body) {
  if (!link) throw new Stop(503, NOT_LINKED);
  const used = link.key; let r;
  try { r = await fetch(`${HFS}/api/mindmap-mac${p}`, { method, headers: { Authorization: `Bearer ${used}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body, redirect: 'error', signal: AbortSignal.timeout(20000) }); } catch { throw new Stop(502, 'HFSにつながりません'); }
  if (r.status === 401 && link?.key === used) { link = null; fs.rmSync(LINK, { force: true }); }      // 鍵が使えなくなった。次にHFSを開いたとき、つなぎ直す
  return { status: r.status, type: r.headers.get('content-type') || 'application/json', body: Buffer.from(await r.arrayBuffer()) };
}
/** 画面のファイル。HFSにつながらないときは、前に取り寄せたものを出す */
async function screen(name) {
  const f = path.join(APP, name);
  try { const r = await hfs('/app/' + name); if (r.status === 200) { fs.writeFileSync(f, r.body); return r.body; } if (r.status === 404) return null; if (r.status === 401) throw new Stop(503, NOT_LINKED); } catch (e) { if (!link || !fs.existsSync(f)) throw e; }
  return fs.existsSync(f) ? fs.readFileSync(f) : null;
}
const WAITING = `<!DOCTYPE html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>マインドマップ</title><style>body{font:15px/1.9 'Hiragino Sans',sans-serif;color:#1a1a1a;background:#f7faf9;padding:32px 24px;margin:0}a{display:inline-block;background:#2d7a75;color:#fff;font-weight:600;text-decoration:none;border-radius:8px;padding:10px 18px}</style><p>まだHFSとつながっていません。<br>下のボタンで、HFSのマインドマップを一度開いてください。つながると、この画面が自動で変わります。</p><a href="${HFS}/mindmap/" target="_blank" rel="noopener">HFSのマインドマップを開く</a><script>setInterval(async()=>{try{if((await(await fetch('/voice/state')).json()).user)location.reload()}catch(e){}},2500)</script></html>`;

// ---------- 入口 ----------
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
const read = (q, max) => new Promise((ok, ng) => { const c = []; let n = 0; q.on('data', d => { n += d.length; if (n > max) { ng(new Stop(413, '大きすぎます')); q.destroy(); } else c.push(d); }); q.on('end', () => ok(Buffer.concat(c))); q.on('error', ng); });
const HOSTS = [`127.0.0.1:${PORT}`, `localhost:${PORT}`];
// スマホから：Tailscale（本人の機器だけの網）の入口を通り、持ち主本人として入ってきたものだけ
const PHONE_PORT = Number(process.env.PHONE_PORT) || 8444;
let owner = null, ownerAt = 0;
function findOwner() {
  if (!owner && Date.now() - ownerAt > 5000) {
    ownerAt = Date.now();
    try { const d = JSON.parse(execFileSync('/opt/homebrew/bin/tailscale', ['status', '--json'], { encoding: 'utf8', timeout: 5000, maxBuffer: 2e7 })); owner = { host: d.Self.DNSName.replace(/\.$/, '') + ':' + PHONE_PORT, login: d.User[d.Self.UserID].LoginName }; } catch (e) { console.error('Tailscale の状態を読めませんでした:', e.message.slice(0, 200)); }
  }
  return owner;
}
const phoneOk = h => /\.ts\.net:\d+$/.test(h.host || '') && !!findOwner() && h.host === owner.host && h['tailscale-user-login'] === owner.login && (!h.origin || h.origin === 'https://' + owner.host || SCREENS.includes(h.origin));

http.createServer(async (q, r) => {
  const cors = SCREENS.includes(q.headers.origin) ? { 'Access-Control-Allow-Origin': q.headers.origin, Vary: 'Origin' } : {};
  const send = (s, b) => { r.writeHead(s, { ...cors, 'Content-Type': 'application/json; charset=utf-8' }); r.end(JSON.stringify(b)); };
  try {
    // 使ってよいのは、このMacの中の画面・持ち主のスマホ・HFSの画面だけ
    if (!phoneOk(q.headers) && (!HOSTS.includes(q.headers.host) || (q.headers.origin && !SCREENS.includes(q.headers.origin) && !HOSTS.some(h => q.headers.origin === 'http://' + h)))) return send(403, { error: '使えません' });
    const u = new URL(q.url, 'http://x'), p = u.pathname;
    // HFSの画面から使えるのは、声とAIだけ（マップは、HFSの画面なら HFS に直接頼む）
    if (cors.Vary && !p.startsWith('/voice/')) return send(403, { error: '使えません' });
    if (q.method === 'OPTIONS') { r.writeHead(204, { ...cors, 'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Allow-Private-Network': 'true', 'Access-Control-Max-Age': '600' }); return r.end(); }
    const json = async () => { try { return JSON.parse((await read(q, 15e6)).toString() || '{}'); } catch (e) { throw e instanceof Stop ? e : new Stop(400, '読めませんでした'); } };
    if (p === '/voice/state' && q.method === 'GET') { const o = findOwner(); return send(200, { user: link?.user || null, phone: o ? 'https://' + o.host : null }); }
    if (p === '/voice/pair' && q.method === 'POST') {
      const b = await json(); if (!SCREENS.includes(q.headers.origin) || !HOSTS.includes(q.headers.host) || !/^[\w-]{43}$/.test(b.key) || typeof b.user !== 'string' || b.user.length > 60) throw new Stop(400, 'つなげませんでした');
      link = { key: b.key, user: b.user }; put600(LINK, JSON.stringify(link)); return send(200, {});
    }
    if (p === '/voice/ready' && q.method === 'POST') { warm(); enginePort ||= findEngine(); if (!enginePort) throw new Stop(503, NOT_RUNNING); wakeEngine(); return send(200, { busy: os.loadavg()[0] > os.cpus().length }); }
    if (p === '/voice/hear' && q.method === 'POST') { warm(); return send(200, { text: await transcribe(await read(q, 3e6), (u.searchParams.get('words') || '').slice(0, 200)) }); }
    if (p === '/voice/think' && q.method === 'POST') {
      const b = await json(), put = o => r.write(JSON.stringify(o) + '\n');
      r.writeHead(200, { ...cors, 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store' }); r.flushHeaders();
      try { await think(b, put, kill => r.on('close', () => { if (!r.writableEnded) kill(); })); put({ end: true }); } catch (e) { put({ error: e instanceof Stop ? e.message : 'うまくいきませんでした' }); }
      return r.end();
    }
    if (p === '/voice/tidy' && q.method === 'POST') { const b = await json(); return send(200, await tidy(b, kill => r.on('close', () => { if (!r.writableEnded) kill(); }))); }
    const c = p.match(/^\/voice\/ask\/([0-9a-f-]{36})$/);
    if (c && q.method === 'POST') {
      const b = await json(), put = o => { if (!r.writableEnded && !r.destroyed) r.write(JSON.stringify(o) + '\n'); };
      askFile(c[1]); r.writeHead(200, { ...cors, 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store' }); r.flushHeaders();
      try { await ask(c[1], b, put, kill => r.on('close', () => { if (!r.writableEnded) kill(); })); } catch (e) { if (!(e instanceof Stop)) console.error(e); put({ error: e instanceof Stop ? e.message : 'うまくいきませんでした' }); }
      return r.end();
    }
    if (c && q.method === 'DELETE') { fs.rmSync(askFile(c[1]), { force: true }); return send(200, {}); }
    if (c) return send(200, { rows: askLog(c[1]) });
    const k = p.match(/^\/voice\/talk\/([\w-]+)$/);
    if (k) return send(200, talk(q.method, k[1], q.method === 'PUT' ? await json() : {}));
    if (p === '/api/haruka/mindmaps/mac') return send(200, { ok: true, here: true });
    const m = p.match(/^\/api\/haruka\/mindmaps(\/[\w-]*)?(\/(?:copy|restore))?$/);
    if (m && ['GET', 'POST', 'PUT', 'DELETE'].includes(q.method)) {
      const id = (m[1] || '/').slice(1), a = await hfs(`/maps/${moved[id] || id}${m[2] || ''}`, q.method, q.method === 'GET' ? undefined : JSON.stringify(await json()));
      if (a.status === 401) throw new Stop(503, NOT_LINKED);      // 画面は、書いた内容を手元に残したまま、つながるまで送り直す
      r.writeHead(a.status, { 'Content-Type': a.type, 'Cache-Control': 'no-store' }); return r.end(a.body);
    }
    if (p === '/' || p === '/mindmap') { r.writeHead(302, { Location: '/mindmap/' }); return r.end(); }
    // 画面を中に入れてよいのは、HARUKA TALK と、このMacの中のページだけ
    const page = (b, t) => { r.writeHead(200, { 'Content-Security-Policy': "frame-ancestors 'self' https://talk.harukafilm.com https://remote-rec-studio.hiikun-ascs.workers.dev http://localhost:*", 'Content-Type': t, 'Cache-Control': 'no-store' }); r.end(b); };
    const name = p === '/mindmap/' ? 'index.html' : (p.match(/^\/mindmap\/([\w-]+\.(?:js|css))$/) || [])[1];
    if (q.method !== 'GET' || !name) return send(404, { error: '見つかりません' });
    let b; try { b = await screen(name); } catch (e) { if (!link && name === 'index.html') return page(WAITING, TYPES['.html']); throw e; }
    return b ? page(b, TYPES[path.extname(name)]) : send(404, { error: '見つかりません' });
  } catch (e) { if (!(e instanceof Stop)) console.error(e); send(e.status || 500, { error: e instanceof Stop ? e.message : 'うまくいきませんでした' }); }
}).listen(PORT, '127.0.0.1', () => console.log(`マインドマップの声とAI: http://localhost:${PORT}/`));
