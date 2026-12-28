// 請求書エディタ（public/js/invoice-editor.js）の理由欄などで、日本語入力（IME）の変換を
// ヘッドレス Chrome の本物の IME 入力（CDP Input.imeSetComposition / Input.insertText）で再現して確かめる。
// 2026-11-30「最初に打った文字が 2 つ出る」（変換中に行を作り直していた）の再発防止用。jest ではなく手で走らせる。
//
//   node scripts/ime-check/check-invoice-editor-ime.mjs            # 今の public/js/invoice-editor.js
//   node scripts/ime-check/check-invoice-editor-ime.mjs <editor.js> # 別のファイル（例: 直す前の版）で比べる
//   CHROME=/path/to/chrome node scripts/ime-check/...               # Chrome の場所が違うとき
//
// 通信（apiFetch）は偽物で、本番 DB には触らない。Node 22 以上（組み込みの WebSocket / fetch を使う）。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const editorSrc = path.resolve(process.argv[2] || path.join(root, 'public/js/invoice-editor.js'));
const variant = path.basename(editorSrc);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hfs-ime-check-'));
fs.copyFileSync(path.join(root, 'utils/invoice-editor.js'), path.join(dir, 'calc.js'));
fs.copyFileSync(editorSrc, path.join(dir, 'editor.js'));
const page = path.join(dir, 'harness.html');
fs.writeFileSync(page, fs.readFileSync(path.join(here, 'invoice-editor-harness.html'), 'utf8').replace('EDITOR_SRC', 'editor.js'));

// 画面は 127.0.0.1 の使い捨てサーバーから配る（file:// は環境によって読み込めないため）
const FILES = { '/harness.html': 'text/html', '/calc.js': 'text/javascript', '/editor.js': 'text/javascript' };
const server = http.createServer((req, res) => {
  const type = FILES[req.url.split('?')[0]];
  if (!type) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Type': `${type}; charset=utf-8` });
  res.end(fs.readFileSync(path.join(dir, req.url.split('?')[0])));
});
await new Promise(r => server.listen(0, '127.0.0.1', r));

const port = 9300 + Math.floor(Math.random() * 500);
const prof = path.join(dir, 'profile');
const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${prof}`, '--no-first-run', '--allow-file-access-from-files', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

let ws, id = 0; const pending = new Map();
async function connect() {
  for (let k = 0; k < 50; k++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const t = list.find(x => x.type === 'page');
      if (t) { ws = new WebSocket(t.webSocketDebuggerUrl); await new Promise(r => ws.onopen = r); break; }
    } catch (_) {}
    await sleep(200);
  }
  ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); } if (d.method === 'Runtime.exceptionThrown') console.log('EXC', JSON.stringify(d.params.exceptionDetails).slice(0, 400)); };
}
const send = (method, params = {}) => new Promise(r => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails)); return r.result.result.value; };

async function typeIme(selector, steps, commit) {
  await ev(`(() => { const el = document.querySelector('${selector}'); el.focus(); el.setSelectionRange(el.value.length, el.value.length); window.__node = el; return true; })()`);
  for (const s of steps) { await send('Input.imeSetComposition', { text: s, selectionStart: s.length, selectionEnd: s.length }); await sleep(30); }
  await send('Input.insertText', { text: commit });
  await sleep(100);
  return ev(`(() => { const el = document.querySelector('${selector}'); return { value: el.value, sameNode: el === window.__node, focused: document.activeElement === el }; })()`);
}

let fail = 0;
function check(name, cond, info) { console.log(`${cond ? 'PASS' : 'FAIL'} [${variant}] ${name}`, info ? JSON.stringify(info) : ''); if (!cond) fail++; }

try {
  await connect();
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/harness.html` });
  for (let k = 0; k < 50 && !(await ev('!!window.HFSInvoiceEditor')); k++) await sleep(200);
  if (!(await ev('!!window.HFSInvoiceEditor'))) throw new Error('画面の読み込みに失敗しました: ' + await ev('location.href'));
  await ev(`HFSInvoiceEditor.open('inv1').then(() => true)`);
  await sleep(200);
  const fields = [
    ['HFS外の行の理由', 'input.ie-in[data-col="reason"][data-i="0"]', 'manual_reason'],
    ['単価変更の理由（参考単価より高い）', 'input.ie-in[data-col="reason"][data-i="1"]', 'price_change_reason'],
    ['領収書なしの理由', 'input.ie-in[data-col="rreason"][data-i="2"]', 'receipt_missing_reason'],
  ];
  for (const [name, sel, key] of fields) {
    const exists = await ev(`!!document.querySelector('${sel}')`);
    if (!exists) { check(`${name}: 欄がある`, false); continue; }
    const r = await typeIme(sel, ['r', 'り', 'りy', 'りゆ', 'りゆう'], '理由');
    check(`${name}: 1文字目から変換して確定 → 「理由」だけが入る`, r.value === '理由', r);
    check(`${name}: 確定後もフォーカスが欄にある`, r.focused, r);
    // 2 回目（欄に文字がある状態）で続けて打っても重ならない
    const r2 = await typeIme(sel, ['t', 'て', 'てs', 'てす', 'てすと'], 'テスト');
    check(`${name}: 続けて打つ → 「理由テスト」`, r2.value === '理由テスト', r2);
    const issues = await ev(`document.querySelector('${sel}').closest('tr').querySelector('.ie-msg')?.textContent || ''`);
    check(`${name}: 確定後に「理由が必要」の赤表示が消える`, !/理由/.test(issues), { issues });
  }
  // 変換中の Enter / Esc がエディタの操作（行移動・閉じる）にならない
  const sel0 = 'input.ie-in[data-col="reason"][data-i="0"]';
  await ev(`document.querySelector('${sel0}').focus()`);
  await ev(`document.querySelector('${sel0}').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, isComposing: true, bubbles: true, cancelable: true }))`);
  const stillFocused = await ev(`document.activeElement === document.querySelector('${sel0}')`);
  check('変換中の Enter で別の行へ移動しない', stillFocused);
  await ev(`document.querySelector('${sel0}').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 229, isComposing: true, bubbles: true, cancelable: true }))`);
  const open = await ev(`getComputedStyle(document.getElementById('ie-overlay')).display !== 'none'`);
  check('変換中の Esc でエディタが閉じない', open);
  // 変換していない普通の Enter は従来どおり下の行へ動く
  await ev(`document.querySelector('${sel0}').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))`);
  const moved = await ev(`document.activeElement !== document.querySelector('${sel0}')`);
  check('変換していない Enter は従来どおり移動する', moved);
  // 自動保存に確定後の値が乗る
  await sleep(1800);
  const saved = await ev(`(() => { const p = window.saved[window.saved.length - 1]; return p ? p.items.map(x => [x.manual_reason, x.price_change_reason, x.receipt_missing_reason || '']) : null; })()`);
  check('自動保存に確定後の値が送られる', saved && saved[0][0] === '理由テスト' && saved[1][1] === '理由テスト' && saved[2][2] === '理由テスト', saved);
} catch (e) { console.log('ERROR', e); fail++; }
finally { try { ws && ws.close(); } catch (_) {} chrome.kill(); server.close(); await sleep(300); fs.rmSync(dir, { recursive: true, force: true }); }
console.log(`[${variant}] fail=${fail}`);
process.exit(fail ? 1 : 0);
