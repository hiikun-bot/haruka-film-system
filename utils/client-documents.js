// クライアント向け書類（請求書など）の計算・検査・採番（純関数・ADR 068）。
// サーバーとブラウザ（/js/client-documents-calc.js）で同じものを使う。
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ClientDocumentsCalc = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const TAX_RATES = [10, 8, 0];
  const MAX_ITEMS = 200;
  const MAX_AMOUNT = 1e10;

  function isYmd(s) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s || ''))) return false;
    const d = new Date(s + 'T00:00:00Z');
    return !isNaN(d) && d.toISOString().slice(0, 10) === s;
  }
  function jstToday(now) { return (now || new Date()).toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' }); }
  // 翌月末（支払期限の初期値）
  function nextMonthEnd(ymd) {
    const [y, m] = ymd.split('-').map(Number);
    return new Date(Date.UTC(y, m + 1, 0)).toISOString().slice(0, 10);
  }
  // 小数の数量（1.5 時間など）の誤差をならしてから切り捨てる
  const floorYen = (n) => (n < 0 ? -1 : 1) * Math.floor(Math.abs(n) + 1e-6);
  const amountOf = (it) => floorYen((Number(it.quantity) || 0) * (Number(it.unit_price) || 0));

  // 単価は税抜。消費税は税率ごとに合計してから 1 回だけ切り捨てる（インボイスの端数処理）
  function computeTotals(items) {
    const by = new Map(TAX_RATES.map(r => [r, 0]));
    for (const it of items || []) {
      const rate = TAX_RATES.includes(Number(it.tax_rate)) ? Number(it.tax_rate) : 10;
      by.set(rate, by.get(rate) + amountOf(it));
    }
    const taxes = TAX_RATES.map(rate => ({ rate, base: by.get(rate), tax: floorYen(by.get(rate) * rate / 100) }));
    const subtotal = taxes.reduce((s, t) => s + t.base, 0);
    const tax = taxes.reduce((s, t) => s + t.tax, 0);
    return { subtotal, tax, total: subtotal + tax, taxes: taxes.filter(t => t.base !== 0) };
  }

  // 画面から来た内容を整える。返り値 { value } か { error }
  function normalizeDocument(body) {
    const b = body || {};
    const str = (v, max) => String(v == null ? '' : v).trim().slice(0, max);
    const client_name = str(b.client_name, 200);
    if (!client_name) return { error: '取引先を入れてください' };
    if (!isYmd(b.issue_date)) return { error: '発行日を入れてください' };
    if (b.due_date && !isYmd(b.due_date)) return { error: '支払期限の日付が正しくありません' };
    if (b.due_date && b.due_date < b.issue_date) return { error: '支払期限が発行日より前になっています' };
    if (!Array.isArray(b.items)) return { error: '明細がありません' };
    if (b.items.length > MAX_ITEMS) return { error: `明細は${MAX_ITEMS}行までです` };
    const items = []; const seen = new Set();
    for (let i = 0; i < b.items.length; i++) {
      const it = b.items[i] || {};
      const name = str(it.name, 500);
      const quantity = Number(it.quantity); const unit_price = Number(it.unit_price); const tax_rate = Number(it.tax_rate);
      if (!name && !unit_price) continue; // 空の行は保存しない
      if (!name) return { error: `${i + 1}行目の品目を入れてください` };
      if (!Number.isFinite(quantity) || !Number.isFinite(unit_price)) return { error: `${i + 1}行目の数量・単価は数字で入れてください` };
      if (Math.abs(quantity * unit_price) > MAX_AMOUNT) return { error: `${i + 1}行目の金額が大きすぎます` };
      if (!TAX_RATES.includes(tax_rate)) return { error: `${i + 1}行目の税率を選んでください` };
      const creative_ids = [];
      for (const id of Array.isArray(it.creative_ids) ? it.creative_ids : []) {
        const s = String(id);
        if (!/^[0-9a-f-]{36}$/i.test(s)) return { error: `${i + 1}行目の制作の情報が正しくありません` };
        if (seen.has(s)) return { error: '同じ制作が2回入っています' };
        seen.add(s); creative_ids.push(s);
      }
      // 納品から入れた行は、本数と制作の数が違うと請求漏れ・二重の元になる
      if (creative_ids.length && creative_ids.length !== quantity) return { error: `${i + 1}行目の数量が、入っている制作の数（${creative_ids.length}）と違います` };
      items.push({ name, quantity, unit: str(it.unit, 20), unit_price, tax_rate, creative_ids });
    }
    const t = computeTotals(items);
    return { value: {
      client_id: b.client_id ? String(b.client_id) : null, client_name,
      honorific: ['御中', '様', ''].includes(b.honorific) ? b.honorific : '御中',
      subject: str(b.subject, 300), issue_date: b.issue_date, due_date: b.due_date || null,
      note: str(b.note, 5000), items, subtotal: t.subtotal, tax: t.tax, total: t.total,
    } };
  }

  // 番号は 発行日-連番（INVOY の 20261130-5 と同じ形）。最大 + 1
  function nextNumber(existing, issueDate) {
    const p = issueDate.replace(/-/g, '') + '-';
    let max = 0;
    for (const n of existing || []) if (String(n).startsWith(p) && /^\d+$/.test(String(n).slice(p.length))) max = Math.max(max, Number(String(n).slice(p.length)));
    return p + (max + 1);
  }

  function displayStatus(doc, today) {
    // INVOY から引き継いだ履歴は入金を照合していないので、期日超過とは言わない
    if (doc.source === 'invoy') return doc.status;
    if (doc.status === 'issued' && doc.kind === 'invoice' && doc.due_date && doc.due_date < (today || jstToday())) return 'overdue';
    return doc.status;
  }

  // 納品の候補を「案件 × 単価」でまとめて明細にする。単価なし・請求済みは入れずに数だけ返す
  function groupDeliveries(candidates, month) {
    const g = new Map(); let billed = 0; let noPrice = 0;
    for (const c of candidates || []) {
      if (c.billed_invoice_number) { billed++; continue; }
      if (!(Number(c.client_fee) > 0)) { noPrice++; continue; }
      const k = `${c.project_name}\n${c.client_fee}`;
      if (!g.has(k)) g.set(k, { name: `【${c.project_name}】クリエイティブ制作（${month}月納品分）`, quantity: 0, unit: '本', unit_price: Number(c.client_fee), tax_rate: 10, creative_ids: [] });
      const it = g.get(k); it.quantity++; it.creative_ids.push(String(c.id));
    }
    return { items: [...g.values()], billed, noPrice };
  }
  return { TAX_RATES, isYmd, jstToday, nextMonthEnd, amountOf, computeTotals, normalizeDocument, nextNumber, displayStatus, groupDeliveries };
});
