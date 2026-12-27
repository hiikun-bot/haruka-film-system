// クライアント向け書類の PDF（ADR 068）。フォントはメンバー請求書（utils/invoice-pdf.js）と共用。
const { FONT_REGULAR, FONT_BOLD, assetsAvailable } = require('./invoice-pdf');
const { computeTotals, amountOf } = require('./client-documents');

const TITLES = { invoice: '請求書', estimate: '見積書', receipt: '領収書' };
const DARK = '#1f6f6c'; const PALE = '#EBF9F9'; const LINE = '#dddddd';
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
  const L = 46; const W = doc.page.width - 92; const R = L + W; const BOTTOM = doc.page.height - 60;
  let y = 44;
  const font = (o) => doc.font(o.bold ? 'jpb' : 'jp').fontSize(o.size || 9.5).fillColor(o.color || '#222');
  const height = (s, w, o = {}) => { font(o); return doc.heightOfString(String(s || ' '), { width: w }); };
  const put = (s, x, yy, w, o = {}) => { font(o); doc.text(String(s ?? ''), x, yy, { width: w, align: o.align || 'left' }); };
  const space = (h, again) => { if (y + h > BOTTOM) { doc.addPage(); y = 44; if (again) again(); } };

  put(longDate(d.issue_date), L, y, W, { align: 'right', size: 9 });
  put(`${title}番号：${d.number}`, L, y + 14, W, { align: 'right', size: 9 });
  y += 38; put(title.split('').join(' '), L, y, W, { align: 'center', bold: true, size: 21 }); y += 46;

  const lw = W * 0.55; const rx = L + W * 0.62; const rw = W * 0.38; let ly = y; let ry = y;
  const left = (s, o = {}) => { put(s, L, ly, lw, o); ly += height(s, lw, o) + (o.gap ?? 5); };
  const right = (s, o = {}) => { if (!s) return; put(s, rx, ry, rw, o); ry += height(s, rw, o) + 4; };
  left(`${d.client_name}${d.honorific ? ' ' + d.honorific : ''}`, { bold: true, size: 13.5, gap: 8 });
  if (d.subject) left(`件名：${d.subject}`);
  left(d.kind === 'estimate' ? '下記のとおりお見積もり申し上げます。' : d.kind === 'receipt' ? '下記のとおり領収いたしました。' : '下記のとおりご請求申し上げます。', { gap: 9 });
  doc.rect(L, ly, lw, 32).fill(PALE);
  put(d.kind === 'estimate' ? 'お見積金額' : d.kind === 'receipt' ? '領収金額' : 'ご請求金額', L + 10, ly + 9, 100);
  put(`¥${num(d.total)}`, L + 100, ly + 4, lw - 110, { bold: true, size: 16, align: 'right' }); ly += 40;
  if (d.due_date && d.kind !== 'receipt') left(`${d.kind === 'estimate' ? '有効期限' : 'お支払期限'}：${longDate(d.due_date)}`);
  const iss = d.issuer || {};
  right(iss.name, { bold: true, size: 11.5 }); right(iss.detail_text, { size: 9 });
  if (iss.registration_number) right(`登録番号：${iss.registration_number}`, { size: 9 });
  y = Math.max(ly, ry) + 14;

  const cw = [W - 215, 60, 70, 85]; const cx = [L, L + cw[0], L + cw[0] + 60, L + cw[0] + 130];
  const head = () => {
    doc.rect(L, y, W, 23).fill(DARK);
    ['品目', '数量', '単価', '金額'].forEach((h, i) => put(h, cx[i] + 8, y + 5, cw[i] - 16, { bold: true, color: '#fff', align: i ? 'right' : 'left', size: 9 }));
    y += 23;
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
  const sum = (k, v, bold) => { space(20); if (bold) doc.moveTo(sx, y).lineTo(R, y).lineWidth(1.2).strokeColor(DARK).stroke(); put(k, sx, y + 4, sw / 2 + 30, { bold }); put(v, sx + sw / 2, y + 4, sw / 2 - 8, { bold, align: 'right' }); y += 20; };
  sum('小計', num(d.subtotal));
  // 引き継いだ書類は記録の税額をそのまま出す（こちらで計算し直さない）
  const t = computeTotals(d.items);
  if (t.tax === Number(d.tax)) for (const x of t.taxes.filter(v => v.rate)) sum(`消費税（${x.rate}%対象 ${num(x.base)}）`, num(x.tax)); else sum(Number(d.subtotal) === Number(d.total) && Number(d.tax) ? '消費税（内税）' : '消費税', num(d.tax));
  if (Number(d.withholding)) sum('源泉徴収税', `-${num(Math.abs(d.withholding))}`);
  sum('合計', `${num(d.total)}円`, true);
  if (reduced) { space(16); put('※は軽減税率（8%）の対象です', L, y, W, { size: 8.5 }); y += 16; }
  const block = (h, s) => {
    if (!s) return;
    y += 12; space(34); put(h, L, y, W, { bold: true }); y += 16;
    for (const line of String(s).split('\n')) { const lh = height(line, W, { size: 9 }); space(lh); put(line, L, y, W, { size: 9 }); y += lh + 1; }
  };
  if (d.kind === 'invoice') block('振込先', iss.bank_text);
  block('備考', d.note);
  const range = doc.bufferedPageRange();
  if (range.count > 1) for (let i = 0; i < range.count; i++) { doc.switchToPage(i); doc.page.margins.bottom = 0; put(`${i + 1} / ${range.count}`, L, doc.page.height - 32, W, { size: 8, align: 'center', color: '#888' }); }
  doc.end();
  return done;
}
const pdfFileName = (d) => `${TITLES[d.kind] || '書類'}_${d.number}_${d.client_name}.pdf`.replace(/[\\/:*?"<>|\r\n]/g, '_');
module.exports = { renderClientDocumentPdf, pdfFileName };
