// 請求の統計の PDF（ADR 068 追補）。フォントと色は請求書の PDF とそろえる。
const { FONT_REGULAR, FONT_BOLD, assetsAvailable } = require('./invoice-pdf');

const INK = '#1f4c4e'; const TEAL = '#13b3b3'; const DARK = '#0c9d9e'; const PALE = '#eafafa'; const LINE = '#cbe6e6'; const SUB = '#6d8a8a';
const yen = (n) => `${Math.round(n || 0).toLocaleString('ja-JP')}円`;

async function renderClientStatsPdf({ year, today, opt, stats: s }) {
  if (!assetsAvailable()) throw new Error('PDF用のフォントが見つかりません');
  const PDFDocument = require('pdfkit');
  const doc = new PDFDocument({ size: 'A4', margins: { top: 40, bottom: 30, left: 46, right: 46 }, info: { Title: `請求の統計 ${year}年` } });
  const chunks = []; doc.on('data', c => chunks.push(c));
  const done = new Promise((res, rej) => { doc.on('end', () => res(Buffer.concat(chunks))); doc.on('error', rej); });
  doc.registerFont('jp', FONT_REGULAR); doc.registerFont('jpb', FONT_BOLD);
  const L = 46; const W = doc.page.width - 92; const BOTTOM = doc.page.height - 50;
  const put = (t, x, y, w, o = {}) => doc.font(o.bold ? 'jpb' : 'jp').fontSize(o.size || 9.5).fillColor(o.color || INK)
    .text(String(t), x, y, { width: w, align: o.align || 'left', height: (o.size || 9.5) * 1.6, ellipsis: true });
  const topLine = () => doc.moveTo(L, 32).lineTo(L + W, 32).lineWidth(1.6).strokeColor(TEAL).stroke();
  let y = 46;
  topLine();
  put(`請求の統計　${year}年`, L, y, W, { bold: true, size: 19 });
  put(`${today.replace(/-/g, '/')} 時点`, L, y + 9, W, { align: 'right', size: 9, color: SUB });
  y += 32;
  const cond = [{ person: '個人の名義', corp: '法人の名義' }[opt.party] || '個人と法人の合計', opt.tax === 'gross' ? '税込（源泉徴収を引く前）' : '税抜', '発行日の月で集計'];
  if (s.drafts.count) cond.push(`下書き${s.drafts.count}件を${opt.drafts ? '含む' : '含まない'}`);
  put(cond.join('　｜　'), L, y, W, { size: 9, color: SUB });
  y += 24;

  const kpi = [['請求した額', yen(s.total), `${s.count}件`], ['1か月あたり', yen(s.average), opt.months ? `1〜${opt.months}月の平均` : ''],
    ['入金ずみ', yen(s.paid.amount), `HFSで発行した${s.paid.count}件`], ['入金待ち', yen(s.waiting.amount), `HFSで発行した${s.waiting.count}件`]];
  const kw = (W - 24) / 4;
  kpi.forEach(([a, b, c], i) => {
    const x = L + i * (kw + 8);
    doc.rect(x, y, kw, 58).fill(PALE);
    put(a, x + 9, y + 6, kw - 18, { size: 8.5 }); put(b, x + 9, y + 20, kw - 14, { bold: true, size: 13, color: '#0a7f80' }); put(c, x + 9, y + 41, kw - 14, { size: 7.5, color: SUB });
  });
  y += 74;

  put('月ごとの請求額', L, y, W, { bold: true, size: 11 }); y += 34;
  const H = 110; const max = Math.max(1, ...s.months); const mw = W / 12;
  s.months.forEach((v, i) => {
    const bh = Math.max(0, v) / max * H; const x = L + i * mw;
    if (bh > 0) doc.rect(x + mw * 0.22, y + H - bh, mw * 0.56, bh).fill(DARK);
    if (v) put(Math.abs(v) >= 1e4 ? `${Math.round(v / 1e4)}万` : Math.round(v).toLocaleString('ja-JP'), x, y + H - bh - 13, mw, { size: 8, align: 'center' });
    put(`${i + 1}月`, x, y + H + 4, mw, { size: 8, align: 'center', color: SUB });
  });
  doc.moveTo(L, y + H).lineTo(L + W, y + H).lineWidth(0.7).strokeColor(LINE).stroke();
  y += H + 28;

  const table = (title, rows) => {
    const head = (t) => { put(t, L, y, W, { bold: true, size: 11 }); y += 19; doc.moveTo(L, y).lineTo(L + W, y).lineWidth(1).strokeColor(TEAL).stroke(); y += 4; };
    if (y + 60 > BOTTOM) { doc.addPage(); topLine(); y = 46; }
    head(title);
    const top = Math.max(1, ...rows.map(r => r.amount));
    for (const r of rows) {
      if (y + 17 > BOTTOM) { doc.addPage(); topLine(); y = 46; head(`${title}（つづき）`); }
      put(r.name, L, y, W * 0.42, { size: 9 });
      const bw = Math.max(0, r.amount) / top * W * 0.26;
      if (bw > 0) doc.rect(L + W * 0.44, y + 4, bw, 6).fill(DARK);
      put(yen(r.amount), L + W * 0.7, y, W * 0.19, { size: 9, align: 'right' });
      put(`${(r.share * 100).toFixed(1)}%`, L + W * 0.89, y, W * 0.11, { size: 9, align: 'right', color: SUB });
      y += 17;
    }
    y += 12;
  };
  table('取引先ごと', s.clients);
  table('仕事の種類ごと', s.kinds);
  doc.end();
  return done;
}
module.exports = { renderClientStatsPdf };
