// クライアントへの請求書の統計（純関数・ADR 068 追補）。
// サーバーとブラウザ（/js/client-document-stats.js）で同じものを使う。
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ClientDocumentStats = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const OTHER = 'その他';
  // 上から順に見て、最初に当てはまったもの
  const RULES = [
    [OTHER, /預り金|繰越|交通費|書籍/],
    ['動画', /絵コンテ/],
    ['ディレクション', /ディレクション|進行管理|プロジェクト管理|品質管理/],
    ['静止画・デザイン', /静止画|バナー/],
    ['動画', /動画|映像|リール|ショート|YouTube|MV|MP4|DVD|編集/i],
    ['広告運用', /広告運用|Meta広告/i],
    ['LP・ホームページ', /LP|ホームページ|HP|ファーストビュー|コーディング|ランディング/],
    ['SNS投稿', /キャプション|概要欄/],
    ['LINE・サポート', /LINE|サポート|秘書|事務|コンサル|DX|研修|ミーティング|打ち合わせ|定例/i],
    ['アプリ・システム', /アプリ|システム|ツール|プログラム|開発/],
    ['撮影', /撮影|ドローン/],
    ['静止画・デザイン', /サムネ|画像|チラシ|デザイン/],
    ['SNS投稿', /投稿|タイトル設計|Instagram|ストーリーズ/i],
  ];
  const KINDS = [...new Set([...RULES.slice(1).map(r => r[0]), OTHER])];
  const byRule = (s) => { const r = s && RULES.find(x => x[1].test(s)); return r ? r[0] : null; };

  // 品目名 → 仕事の種類。【取引先や区分】と（補足）は、本文で決まらないときだけ見る
  function classify(name, subject) {
    const s = String(name || '').normalize('NFKC');
    const tags = (s.match(/【[^】]*】/g) || []).join(' ');
    const notes = (s.replace(/【[^】]*】/g, '').match(/\([^)]*\)|〈[^〉]*〉/g) || []).join(' ');
    const body = s.replace(/【[^】]*】|\([^)]*\)|〈[^〉]*〉/g, ' ');
    if (/YouTube|動画編集/i.test(tags) && !/事務/.test(body)) return '動画';
    return byRule(body) || byRule(tags) || byRule(notes) || byRule(String(subject || '').normalize('NFKC')) || OTHER;
  }

  const cleanName = (s) => String(s || '').normalize('NFKC').replace(/\s+/g, ' ').trim();
  const partyOf = (issuer) => { const n = cleanName(issuer && issuer.name); return !n ? '' : /会社|法人/.test(n) ? 'corp' : 'person'; };
  // 税抜。小計がそのまま合計になっている内税の書類は、合計から税を引く
  function netOf(d) {
    const [s, x, w, t] = [d.subtotal, d.tax, d.withholding, d.total].map(v => Number(v) || 0);
    return s === t && x && !w ? t - x : s;
  }
  // 税込。源泉徴収は税金の前払いなので、引く前の額にする
  const grossOf = (d) => (Number(d.total) || 0) + Math.abs(Number(d.withholding) || 0);

  // target を weights の比で分ける。端数は累計で丸めて、合計を必ず target にそろえる
  function split(target, weights) {
    const sum = weights.reduce((a, b) => a + b, 0);
    if (!sum) return null;
    let acc = 0; let prev = 0;
    return weights.map(w => { acc += w; const now = Math.round(target * acc / sum); const v = now - prev; prev = now; return v; });
  }

  // 書類 1 枚を、統計に要る分だけに縮める
  function toRow(d) {
    const net = netOf(d); const gross = grossOf(d);
    const w = new Map();
    for (const it of d.items || []) {
      const k = classify(it.name, d.subject);
      w.set(k, (w.get(k) || 0) + (Number(it.quantity) || 0) * (Number(it.unit_price) || 0));
    }
    const names = [...w.keys()]; const ws = [...w.values()];
    const n = split(net, ws); const g = split(gross, ws);
    const parts = n ? names.map((kind, i) => ({ kind, net: n[i], gross: g[i] })) : [{ kind: OTHER, net, gross }];
    return { month: Number(String(d.issue_date).slice(5, 7)), client: cleanName(d.client_name), party: partyOf(d.issuer), source: d.source, status: d.status, net, gross, parts };
  }

  // opt: { party: ''|'person'|'corp', tax: 'net'|'gross', drafts: bool, names: {名前: まとめ先}, months: 平均に使う月数 }
  function aggregate(rows, opt) {
    const o = opt || {}; const key = o.tax === 'gross' ? 'gross' : 'net'; const names = o.names || {};
    const has = (n) => Object.prototype.hasOwnProperty.call(names, n);
    const zero = () => ({ amount: 0, count: 0 });
    const add = (t, v) => { t.amount += v; t.count++; };
    const out = { total: 0, count: 0, months: Array(12).fill(0), paid: zero(), waiting: zero(), drafts: zero(), history: 0 };
    const clients = new Map(); const kinds = new Map();
    const put = (map, name, month, v) => {
      if (!map.has(name)) map.set(name, { name, amount: 0, count: 0, months: Array(12).fill(0) });
      const e = map.get(name); e.amount += v; e.count++; e.months[month - 1] += v;
    };
    for (const r of rows || []) {
      if (o.party && r.party !== o.party) continue;
      const v = r[key];
      if (r.status === 'draft') { add(out.drafts, v); if (!o.drafts) continue; }
      out.total += v; out.count++; out.months[r.month - 1] += v;
      if (r.source !== 'hfs') out.history++;
      else if (r.status === 'paid') add(out.paid, v);
      else if (r.status === 'issued') add(out.waiting, v);
      put(clients, has(r.client) ? names[r.client] : r.client, r.month, v);
      for (const p of r.parts) put(kinds, p.kind, r.month, p[key]);
    }
    const list = (map) => [...map.values()].map(e => ({ ...e, share: out.total ? e.amount / out.total : 0 })).sort((a, b) => b.amount - a.amount);
    out.clients = list(clients); out.kinds = list(kinds);
    out.average = o.months ? Math.round(out.total / o.months) : 0;
    return out;
  }

  // 平均に使う月数。今年は今月まで、過ぎた年は12か月
  function monthsOf(year, today) {
    const y = Number(today.slice(0, 4));
    return year < y ? 12 : year === y ? Number(today.slice(5, 7)) : 0;
  }

  function toCsv(s) {
    const cell = (v) => {
      let t = String(v);
      if (typeof v === 'string' && /^[=+\-@\t\r]/.test(t)) t = "'" + t; // 表計算で式として動かさない
      return /[",\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
    };
    const line = (type, e) => [type, e.name, ...e.months, e.amount, (e.share * 100).toFixed(1) + '%'];
    const rows = [['区分', '名前', ...Array.from({ length: 12 }, (_, i) => `${i + 1}月`), '合計', '割合'],
      line('全体', { name: '合計', months: s.months, amount: s.total, share: s.total ? 1 : 0 }),
      ...s.clients.map(e => line('取引先', e)), ...s.kinds.map(e => line('仕事の種類', e))];
    return '\uFEFF' + rows.map(r => r.map(cell).join(',')).join('\r\n') + '\r\n';
  }
  return { KINDS, classify, cleanName, toRow, aggregate, monthsOf, toCsv };
});
