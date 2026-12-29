// クライアント向け書類の PDF（ADR 068）。フォントはメンバー請求書（utils/invoice-pdf.js）と共用。
const fs = require('fs');
const path = require('path');
const { FONT_REGULAR, FONT_BOLD, assetsAvailable } = require('./invoice-pdf');
const { computeTotals, amountOf } = require('./client-documents');

const TITLES = { invoice: '請求書', estimate: '見積書', receipt: '領収書' };
// HARUKA FILM の標準の色（文字・ティール・強調文字・淡い面・細線・補助文字）
const INK = '#1f4c4e'; const TEAL = '#13b3b3'; const DARK = '#0c9d9e'; const PALE = '#eafafa'; const LINE = '#cbe6e6'; const SUB = '#6d8a8a';
const LOGO = path.join(__dirname, '..', 'assets', 'brand', 'haruka-film-logo.png');
const hasLogo = (issuer) => /HARUKA\s*FILM/i.test(issuer?.name || '') && fs.existsSync(LOGO);
const num = (n) => Number(n || 0).toLocaleString('ja-JP', { maximumFractionDigits: 3 });
const longDate = (s) => { if (!s) return ''; const [y, m, d] = String(s).slice(0, 10).split('-').map(Number); return `${y}年${m}月${d}日`; };

async function renderClientDocumentPdf(d) {
  if (!assetsAvailable()) throw new Error('PDF用のフォントが見つかりません');
  const PDFDocument = require('pdfkit');
  const title = TITLES[d.kind] || '請求書';
  const doc = new PDFDocument({ size: 'A4', margins: { top: 44, bottom: 44, left: 46, right: 46 }, bufferPages: true, info: { Title: `${title} ${d.number}`, Author: d.issuer?.name || '' } });
  const chunks = []; doc.on('data', c => chunks.push(c));
  const done = new Promise((res, rej) => { doc.on('end', () => res(Buffer.concat(chunks))); doc.on('error', rej); });
  doc.registerFont('jp', FONT_REGULAR); doc.registerFont('jpb', FONT_BOLD);
  const L = 46; const W = doc.page.width - 92; const R = L + W; const BOTTOM = doc.page.height - 60; const BLOCK_BOTTOM = doc.page.height - 44; // 最後のかたまりは下の余白ぎりぎりまで使う
  let y = 44;
  const font = (o) => doc.font(o.bold ? 'jpb' : 'jp').fontSize(o.size || 9.5).fillColor(o.color || INK);
  const height = (s, w, o = {}) => { font(o); return doc.heightOfString(String(s || ' '), { width: w }); };
  const put = (s, x, yy, w, o = {}) => { font(o); doc.text(String(s ?? ''), x, yy, { width: w, align: o.align || 'left' }); };
  const topLine = () => doc.moveTo(L, 32).lineTo(R, 32).lineWidth(1.6).strokeColor(TEAL).stroke();
  const space = (h, again) => { if (y + h > BOTTOM) { doc.addPage(); topLine(); y = 50; if (again) again(); } };

  topLine(); y = 48;
  put(title.split('').join(' '), L, y, W * 0.5, { bold: true, size: 23 });
  put(`${title}番号　${d.number}`, L, y + 6, W, { align: 'right', size: 9, color: SUB });
  put(`発行日　${longDate(d.issue_date)}`, L, y + 21, W, { align: 'right', size: 9, color: SUB });
  y += 66;

  const lw = W * 0.52; const rx = L + W * 0.6; const rw = W * 0.4; let ly = y; let ry = y;
  const iss = d.issuer || {}; const withLogo = hasLogo(iss);
  // ロゴは社名の左に小さく（2026-12-27 さとるさん決定）
  const tx = withLogo ? 50 : 0;
  if (withLogo) doc.image(LOGO, rx - 4, y - 6, { width: 50 });
  const left = (t, o = {}) => { put(t, L, ly, lw, o); ly += height(t, lw, o) + (o.gap ?? 5); };
  const right = (t, o = {}) => { if (!t) return; put(t, rx + tx, ry, rw - tx, o); ry += height(t, rw - tx, o) + 4; };
  left(`${d.client_name}${d.honorific ? ' ' + d.honorific : ''}`, { bold: true, size: 14, gap: 7 });
  doc.moveTo(L, ly).lineTo(L + lw, ly).lineWidth(0.7).strokeColor(LINE).stroke(); ly += 8;
  if (d.subject) left(`件名　${d.subject}`);
  left(d.kind === 'estimate' ? '下記のとおりお見積もり申し上げます。' : d.kind === 'receipt' ? '下記のとおり領収いたしました。' : '下記のとおりご請求申し上げます。', { size: 9, color: SUB });
  right(iss.name, { bold: true, size: 11.5 }); right(iss.detail_text, { size: 8.5 });
  if (iss.registration_number) right(`登録番号　${iss.registration_number}`, { size: 8.5 });
  y = Math.max(ly, ry) + 14;

  doc.rect(L, y, W, 46).fill(PALE);
  put(d.kind === 'estimate' ? 'お見積金額' : d.kind === 'receipt' ? '領収金額' : 'ご請求金額', L + 14, y + 15, 80, { bold: true });
  put(`¥${num(d.total)}`, L + 92, y + 5, 170, { bold: true, size: 22, color: '#0a7f80' });
  if (d.due_date && d.kind !== 'receipt') {
    put(d.kind === 'estimate' ? '有効期限' : 'お支払期限', L + W * 0.58, y + 15, 70, { bold: true });
    put(longDate(d.due_date), L + W * 0.58 + 60, y + 11, W * 0.42 - 74, { bold: true, size: 13, align: 'right' });
  }
  y += 62;

  const cw = [W - 215, 60, 70, 85]; const cx = [L, L + cw[0], L + cw[0] + 60, L + cw[0] + 130];
  const head = () => {
    ['品目', '数量', '単価', '金額'].forEach((h, i) => put(h, cx[i] + 8, y + 5, cw[i] - 16, { bold: true, color: SUB, align: i ? 'right' : 'left', size: 9 }));
    y += 23; doc.moveTo(L, y).lineTo(R, y).lineWidth(1.2).strokeColor(TEAL).stroke();
  };
  head();
  const reduced = (d.items || []).some(i => Number(i.tax_rate) === 8);
  for (const it of d.items || []) {
    const name = it.name + (Number(it.tax_rate) === 8 ? ' ※' : Number(it.tax_rate) === 0 ? '（対象外）' : '');
    const h = height(name, cw[0] - 16) + 13;
    space(h, head);
    put(name, cx[0] + 8, y + 6, cw[0] - 16);
    put(`${num(it.quantity)}${it.unit || ''}`, cx[1] + 4, y + 6, cw[1] - 12, { align: 'right' });
    put(num(it.unit_price), cx[2] + 4, y + 6, cw[2] - 12, { align: 'right' });
    put(num(amountOf(it)), cx[3] + 4, y + 6, cw[3] - 12, { align: 'right' });
    y += h; doc.moveTo(L, y).lineTo(R, y).lineWidth(0.5).strokeColor(LINE).stroke();
  }

  const sx = L + W * 0.52; const sw = W * 0.48; y += 10;
  const sums = []; const sum = (...a) => sums.push(a);
  const drawSum = (k, v, bold) => { if (bold) y += 5; if (bold) doc.moveTo(sx, y).lineTo(R, y).lineWidth(1.2).strokeColor(DARK).stroke(); put(k, sx, y + 4, sw / 2 + 30, { bold }); put(v, sx + sw / 2, y + 4, sw / 2 - 8, { bold, align: 'right' }); y += 20; };
  sum('小計', num(d.subtotal));
  // 引き継いだ書類は記録の税額をそのまま出す（こちらで計算し直さない）
  const t = computeTotals(d.items);
  if (t.tax === Number(d.tax)) for (const x of t.taxes.filter(v => v.rate)) sum(`消費税（${x.rate}%対象 ${num(x.base)}）`, num(x.tax)); else sum(Number(d.subtotal) === Number(d.total) && Number(d.tax) ? '消費税（内税）' : '消費税', num(d.tax));
  if (Number(d.withholding)) sum('源泉徴収税', `-${num(Math.abs(d.withholding))}`);
  sum('合計', `${num(d.total)}円`, true);
  space(sums.length * 20 + 5); // 小計から合計までは、ページをまたがせない
  sums.forEach(a => drawSum(...a));
  if (reduced) { space(16); put('※は軽減税率（8%）の対象です', L, y, W, { size: 8.5 }); y += 16; }
  const block = (h, s) => {
    if (!s) return;
    // 振込先や備考が途中で切れて、口座番号だけ次のページに落ちないよう、1ページに入る長さならまとめて送る
    const lines = String(s).split('\n').map(line => [line, height(line, W, { size: 9 })]);
    const all = 17 + lines.reduce((n, [, lh]) => n + lh + 1, 0);
    y += 12;
    if (y + all > BLOCK_BOTTOM) space(50 + all <= BLOCK_BOTTOM ? doc.page.height : 34);
    put(h, L, y, W, { bold: true, color: '#0a7f80' }); y += 17;
    for (const [line, lh] of lines) { if (y + lh > BLOCK_BOTTOM) space(doc.page.height); put(line, L, y, W, { size: 9 }); y += lh + 1; }
  };
  if (d.kind === 'invoice') block('振込先', iss.bank_text);
  block('備考', d.note);
  const range = doc.bufferedPageRange();
  if (range.count > 1) for (let i = 0; i < range.count; i++) { doc.switchToPage(i); doc.page.margins.bottom = 0; put(`${i + 1} / ${range.count}`, L, doc.page.height - 32, W, { size: 8, align: 'center', color: SUB }); }
  doc.end();
  return done;
}
const pdfFileName = (d) => `${TITLES[d.kind] || '書類'}_${d.number}_${d.client_name}.pdf`.replace(/[\\/:*?"<>|\r\n]/g, '_');
module.exports = { renderClientDocumentPdf, pdfFileName };
