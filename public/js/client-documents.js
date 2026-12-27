/* 🧾 クライアントへの請求（#page-client-docs・ADR 068）
 * 公開: loadClientDocsPage() / ClientDocs。計算は /js/client-documents-calc.js（サーバーと同じもの） */
(function (window, document) {
  'use strict';
  const BASE = '/api/haruka/client-documents';
  const C = window.ClientDocumentsCalc;
  const $ = (id) => document.getElementById(id);
  const yen = (n) => Number(n || 0).toLocaleString('ja-JP') + '円';
  const h = (v) => window.esc(v).replace(/'/g, '&#39;');
  const br = (v) => h(v).replace(/\n/g, '<br>');
  const LABEL = { draft: '下書き', issued: '請求済', paid: '入金済', overdue: '期日超過' };
  const st = { view: 'list', year: Number(C.jstToday().slice(0, 4)), q: '', status: '', client: '', rows: [], issuers: [], clients: [], doc: null, dirty: false, busy: false };
  let pdfUrl = null;

  async function api(path, opt = {}) {
    const init = { method: opt.method || 'GET' };
    if (opt.body) { init.headers = { 'Content-Type': 'application/json' }; init.body = JSON.stringify(opt.body); }
    const r = await window.apiFetch(path.startsWith('/api') ? path : BASE + path, init);
    if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e.error || '通信に失敗しました'); }
    return opt.blob ? r.blob() : r.json();
  }
  // 二度押しを防ぎ、失敗は必ず画面に出す
  async function run(fn) {
    if (st.busy) return;
    st.busy = true;
    try { await fn(); } catch (e) { window.showToast(e.message, 'error'); } finally { st.busy = false; }
  }
  const root = () => $('page-client-docs');
  const badge = (d) => `<span class="cd-st ${d.source === 'invoy' ? 'hist' : h(d.display_status)}">${d.source === 'invoy' ? '履歴・' : ''}${h(LABEL[d.display_status] || '')}</span>`;
  const leaveOk = () => !st.dirty || window.confirm('保存していない変更があります。このまま移動しますか？');
  const hasDelivery = () => st.doc.items.some(i => (i.creative_ids || []).length);

  // ---------- 一覧 ----------
  async function loadList() {
    st.view = 'list'; st.dirty = false; st.doc = null;
    root().innerHTML = '<div class="cd-wrap">読み込み中...</div>';
    st.rows = await api('/?year=' + st.year);
    renderList();
  }
  function renderList() {
    const cur = st.rows.filter(d => d.source === 'hfs');
    const hist = st.rows.length - cur.length;
    const cards = [
      ['発行した請求', '', d => d.status !== 'draft'], ['入金済', 'paid', d => d.status === 'paid'],
      ['入金待ち', 'issued', d => d.display_status === 'issued'], ['期日超過', 'overdue', d => d.display_status === 'overdue'],
    ].map(([t, c, f]) => {
      const a = cur.filter(f);
      return `<div class="cd-card cd-kpi ${c}">${t}<b>${yen(a.reduce((s, d) => s + Number(d.total), 0))}</b><small>${a.length}件</small></div>`;
    }).join('');
    const names = [...new Set(st.rows.map(d => d.client_name))].sort((a, b) => a.localeCompare(b, 'ja'));
    if (st.client && !names.includes(st.client)) st.client = '';
    const years = [];
    for (let y = Number(C.jstToday().slice(0, 4)) + 1; y >= 2026; y--) years.push(y);
    const opt = (v, t, s) => `<option value="${h(v)}" ${String(v) === String(s) ? 'selected' : ''}>${h(t)}</option>`;
    root().innerHTML = `<div class="cd-wrap">
      <div class="cd-row"><h1>クライアントへの請求</h1><i class="cd-sp"></i>
        <button class="btn" onclick="ClientDocs.settings()">請求元・振込先</button>
        <button class="btn-primary" onclick="ClientDocs.create()">＋ 請求書を作る</button></div>
      <div class="cd-kpis">${cards}</div>
      ${hist ? `<p class="cd-hint">INVOYから引き継いだ${hist}件は「履歴」です。上の金額には入っていません。</p>` : ''}
      <div class="cd-row cd-filter">
        <select class="form-select" aria-label="年" onchange="ClientDocs.filter('year',this.value)">${years.map(y => opt(y, y + '年', st.year)).join('')}</select>
        <select class="form-select" aria-label="取引先" onchange="ClientDocs.filter('client',this.value)">${opt('', 'すべての取引先', st.client)}${names.map(n => opt(n, n, st.client)).join('')}</select>
        <select class="form-select" aria-label="状態" onchange="ClientDocs.filter('status',this.value)">${opt('', 'すべての状態', st.status)}${Object.entries(LABEL).map(([k, v]) => opt(k, v, st.status)).join('')}</select>
        <input class="form-input" placeholder="件名・番号でさがす" value="${h(st.q)}" oninput="ClientDocs.filter('q',this.value)"></div>
      <div class="cd-card cd-table"><table><thead><tr><th>取引先・件名</th><th class="r">金額（税込）</th><th>発行日</th><th>期限</th><th>状態</th></tr></thead><tbody id="cd-rows"></tbody></table></div></div>`;
    renderRows();
  }
  function renderRows() {
    const q = st.q.trim().toLowerCase();
    const md = (s) => h(String(s || '').slice(5).replace('-', '/'));
    const a = st.rows.filter(d => (!st.client || d.client_name === st.client) && (!st.status || d.display_status === st.status)
      && (!q || `${d.number} ${d.subject} ${d.client_name}`.toLowerCase().includes(q)));
    $('cd-rows').innerHTML = a.map(d => `<tr tabindex="0" onclick="ClientDocs.open('${h(d.id)}')" onkeydown="if(event.key==='Enter')this.click()">
      <td><b>${h(d.client_name)}</b><small>${h(d.number)}｜${h(d.subject || '件名なし')}</small></td><td class="r"><b>${yen(d.total)}</b></td>
      <td>${md(d.issue_date)}</td><td>${md(d.due_date)}</td><td>${badge(d)}</td></tr>`).join('')
      || '<tr><td colspan="5" class="cd-empty">この条件の請求書はありません</td></tr>';
  }

  // ---------- 作成・編集 ----------
  async function prepare() {
    const [i, c] = await Promise.all([api('/issuers'), st.clients.length ? st.clients : api('/api/haruka/clients')]);
    st.issuers = i;
    st.clients = (Array.isArray(c) ? c : c.clients || c.data || []).slice().sort((a, b) => String(a.name).localeCompare(String(b.name), 'ja'));
  }
  const blank = () => ({ name: '', quantity: 1, unit: '式', unit_price: 0, tax_rate: 10, creative_ids: [] });
  async function create() {
    await prepare();
    if (!st.issuers.length) { window.showToast('はじめに、請求元と振込先を登録してください', 'warn'); return settings(); }
    const t = C.jstToday(); const i = st.issuers[0];
    st.doc = { client_id: null, client_name: '', honorific: '御中', issuer_id: i.id, subject: '', issue_date: t, due_date: C.nextMonthEnd(t), items: [blank()], note: i.default_note || '' };
    st.dirty = false;
    return renderEdit();
  }
  function edit(d) {
    const issuerId = d.issuer?.id || '';
    st.doc = { ...d, due_date: d.due_date || '', issuer_id: st.issuers.some(i => i.id === issuerId) ? issuerId : '', items: d.items.length ? d.items : [blank()] };
    renderEdit();
  }
  function renderEdit() {
    st.view = 'edit';
    const d = st.doc;
    const f = (label, body, w) => `<label style="flex:${w || 1}">${label}${body}</label>`;
    const inp = (k, type) => `<input class="form-input" type="${type || 'text'}" value="${h(d[k])}" oninput="ClientDocs.set('${k}',this.value)">`;
    const sel = (k, list) => `<select class="form-select" onchange="ClientDocs.set('${k}',this.value)">${list.map(([v, t]) => `<option value="${h(v)}" ${v === d[k] ? 'selected' : ''}>${h(t)}</option>`).join('')}</select>`;
    root().innerHTML = `<div class="cd-wrap">
      <div class="cd-row"><button class="btn" onclick="ClientDocs.back()">← もどる</button><h1>請求書を${d.id ? '直す' : '作る'}</h1><i class="cd-sp"></i>
        <button class="btn" onclick="ClientDocs.save()">下書き保存</button><button class="btn-primary" onclick="ClientDocs.save(true)">保存して確認へ</button></div>
      <div class="cd-cols"><div class="cd-main">
        <section class="cd-card"><h2>① 基本の情報</h2>
          <div class="cd-row cd-f">
            ${f('取引先', `<input class="form-input" list="cd-clients" value="${h(d.client_name)}" oninput="ClientDocs.client(this.value)"><datalist id="cd-clients">${st.clients.map(c => `<option value="${h(c.name)}"></option>`).join('')}</datalist>`, 2)}
            ${f('敬称', sel('honorific', [['御中', '御中'], ['様', '様'], ['', 'なし']]), 0.6)}
            ${f('請求元', sel('issuer_id', [...(d.issuer_id ? [] : [['', '選んでください']]), ...st.issuers.map(i => [i.id, i.name])]), 1.5)}</div>
          <div class="cd-row cd-f">${f('番号', `<input class="form-input" disabled value="${h(d.number || '保存すると付きます')}">`)}${f('発行日', inp('issue_date', 'date'))}${f('支払期限', inp('due_date', 'date'))}</div>
          <div class="cd-row cd-f">${f('件名', inp('subject'))}</div></section>
        <section class="cd-card"><div class="cd-row"><h2>② 明細（税抜）</h2><i class="cd-sp"></i>
            <button class="btn-primary" onclick="ClientDocs.deliveries()">✨ <span id="cd-month"></span>の納品から入れる</button><button class="btn" onclick="ClientDocs.addRow()">＋ 1行足す</button></div>
          <div id="cd-msg" class="cd-hint" role="status"></div>
          <div class="cd-table"><table class="cd-items"><thead><tr><th>品目</th><th>数量</th><th>単位</th><th>単価</th><th>税</th><th class="r">金額</th><th></th></tr></thead><tbody id="cd-items"></tbody></table></div>
          <div id="cd-total" class="cd-total"></div></section>
        <section class="cd-card"><h2>③ 備考</h2><textarea class="form-input" rows="4" style="width:100%" oninput="ClientDocs.set('note',this.value)">${h(d.note)}</textarea></section>
      </div><aside><div class="cd-hint">できあがりのイメージ</div><div id="cd-prev" class="cd-paper"></div></aside></div></div>`;
    renderItems(); refresh();
  }
  function renderItems() {
    $('cd-items').innerHTML = st.doc.items.map((it, i) => {
      const lock = (it.creative_ids || []).length > 0;
      const n = (k, w) => `<input class="form-input" type="number" step="any" style="width:${w}px" value="${h(it[k])}" ${k === 'quantity' && lock ? 'disabled title="納品から入れた数です"' : ''} oninput="ClientDocs.item(${i},'${k}',this.value)">`;
      return `<tr><td><textarea class="form-input" rows="2" aria-label="品目" oninput="ClientDocs.item(${i},'name',this.value)">${h(it.name)}</textarea></td><td>${n('quantity', 80)}</td>
        <td><input class="form-input" style="width:60px" aria-label="単位" value="${h(it.unit)}" oninput="ClientDocs.item(${i},'unit',this.value)"></td><td>${n('unit_price', 115)}</td>
        <td><select class="form-select" aria-label="税率" onchange="ClientDocs.item(${i},'tax_rate',this.value)">${C.TAX_RATES.map(r => `<option value="${r}" ${r === Number(it.tax_rate) ? 'selected' : ''}>${r ? r + '%' : '対象外'}</option>`).join('')}</select></td>
        <td class="r"><b id="cd-a${i}"></b></td><td><button class="btn" aria-label="この行を消す" onclick="ClientDocs.delRow(${i})">×</button></td></tr>`;
    }).join('');
  }
  function refresh() {
    const d = st.doc; const t = C.computeTotals(d.items);
    d.items.forEach((it, i) => { const e = $('cd-a' + i); if (e) e.textContent = C.amountOf(it).toLocaleString('ja-JP'); });
    $('cd-month').textContent = C.isYmd(d.issue_date) ? Number(d.issue_date.slice(5, 7)) + '月' : '';
    $('cd-total').innerHTML = `小計 ${yen(t.subtotal)}　消費税 ${yen(t.tax)}　<b>合計 ${yen(t.total)}</b>`;
    const i = st.issuers.find(x => x.id === d.issuer_id) || {};
    $('cd-prev').innerHTML = `<div class="cd-ph"><h3>請求書</h3><small>発行日 ${h(d.issue_date)}</small></div>
      <div class="cd-to"><div><b>${h(d.client_name || '取引先')} ${h(d.honorific)}</b><hr>件名 ${h(d.subject)}</div>
      <div class="cd-from">${/HARUKA\s*FILM/i.test(i.name || '') ? '<img src="/HARUKA%20FILM%20%E3%83%AD%E3%82%B4.png" alt="">' : ''}<div><b>${h(i.name)}</b><br>${br(i.detail_text)}</div></div></div>
      <div class="cd-amt"><span>ご請求金額<b>¥${t.total.toLocaleString('ja-JP')}</b></span><span>お支払期限<strong>${h(d.due_date)}</strong></span></div>
      <table>${d.items.map(x => `<tr><td>${h(x.name)}</td><td class="r">${h(x.quantity)}${h(x.unit)}</td><td class="r">${C.amountOf(x).toLocaleString('ja-JP')}</td></tr>`).join('')}</table>
      <p class="r">小計 ${yen(t.subtotal)}<br>消費税 ${yen(t.tax)}<br><b>合計 ${yen(t.total)}</b></p><p><b class="cd-lb">振込先</b><br>${br(i.bank_text)}</p>${d.note ? `<p><b class="cd-lb">備考</b><br>${br(d.note)}</p>` : ''}`;
  }
  async function deliveries() {
    const d = st.doc;
    if (!d.client_id) throw new Error('取引先を、一覧にある名前から選んでください');
    if (!C.isYmd(d.issue_date)) throw new Error('発行日を入れてください');
    if (hasDelivery() && !window.confirm('納品から入れた行を入れ直しますか？（手で足した行は残ります）')) return;
    const [y, m] = d.issue_date.split('-').map(Number);
    const list = await api(`/api/haruka/client-invoice/items?client_id=${encodeURIComponent(d.client_id)}&year=${y}&month=${m}`);
    const used = await api('/check-billed', { method: 'POST', body: { creative_ids: list.map(c => c.id), document_id: d.id } });
    const g = C.groupDeliveries(list.map(c => ({ ...c, billed_invoice_number: c.billed_invoice_number || used[c.id] })), m);
    d.items = [...g.items, ...d.items.filter(i => !(i.creative_ids || []).length && (i.name || Number(i.unit_price)))];
    if (!d.items.length) d.items = [blank()];
    st.dirty = true; renderItems(); refresh();
    $('cd-msg').textContent = `${m}月の納品 ${g.items.reduce((s, i) => s + i.quantity, 0)}本を入れました。`
      + (g.billed ? `請求済みの${g.billed}本は外しました。` : '')
      + (g.noPrice ? `⚠ 単価がない${g.noPrice}本は入っていません。案件の単価を確認してください。` : '')
      + 'ディレクション費などは「1行足す」で入れてください。';
  }
  async function save(next) {
    const n = C.normalizeDocument(st.doc);
    if (n.error) throw new Error(n.error);
    const d = await api('/' + (st.doc.id || ''), { method: st.doc.id ? 'PUT' : 'POST', body: { ...n.value, issuer_id: st.doc.issuer_id } });
    st.dirty = false;
    window.showToast('下書きを保存しました', 'success');
    return next ? open(d.id) : edit(d);
  }

  // ---------- 詳細 ----------
  async function open(id) {
    const d = await api('/' + id);
    st.view = 'detail'; st.doc = d; st.dirty = false;
    const b = (a, t, c) => `<button class="${c || 'btn'}" onclick="ClientDocs.action('${a}')">${t}</button>`;
    const main = d.source === 'invoy' ? '<p class="cd-hint">INVOYから引き継いだ履歴です。内容は変えられません。</p>'
      : d.status === 'draft' ? '<button class="btn" onclick="ClientDocs.edit()">内容を直す</button>' + b('issue', '発行する', 'btn-primary')
        : d.status === 'issued' ? b('paid', '入金済みにする', 'btn-primary') : b('unpaid', '入金済みを取り消す');
    root().innerHTML = `<div class="cd-wrap"><div class="cd-row"><button class="btn" onclick="ClientDocs.back()">← もどる</button><h1>${h(d.client_name)} ${h(d.honorific)}</h1>${badge(d)}</div>
      <div class="cd-cols"><div class="cd-main cd-pdf"><iframe id="cd-pdf" title="請求書のPDF"></iframe></div>
      <aside><section class="cd-card cd-acts"><b>${h(d.number)}</b><span>${h(d.subject)}</span><b class="cd-big">${yen(d.total)}</b>${main}
        <button class="btn" onclick="ClientDocs.download()">PDFをダウンロード</button>${b('duplicate', '複製して新しく作る')}${d.source === 'hfs' ? b('archive', '取り消して一覧から外す') : ''}
        <small class="cd-hint">HFSからは、だれにも送りません。</small></section></aside></div></div>`;
    if (pdfUrl) { URL.revokeObjectURL(pdfUrl); pdfUrl = null; }
    const blob = await api(`/${id}/pdf`, { blob: true });
    if (!st.doc || st.doc.id !== id || !$('cd-pdf')) return;
    pdfUrl = URL.createObjectURL(blob);
    $('cd-pdf').src = pdfUrl;
  }
  async function action(a) {
    const ask = {
      issue: '発行すると、内容は直せなくなります。発行しますか？',
      archive: 'この請求書を取り消しますか？\n一覧と金額から外れ、入っていた制作はもう一度請求できるようになります。',
      unpaid: '入金済みを取り消しますか？',
    }[a];
    if (ask && !window.confirm(ask)) return;
    const d = await api(`/${st.doc.id}/action`, { method: 'POST', body: { action: a } });
    if (a === 'archive') return loadList();
    if (a === 'duplicate') {
      const old = st.doc;
      await prepare(); edit(d);
      if (old.source === 'invoy' && Number(old.total) !== Number(d.total)) {
        $('cd-msg').textContent = `⚠ もとの履歴は合計 ${yen(old.total)} ですが、税や源泉の扱いが違うため、いまは ${yen(d.total)} になっています。単価と税率を直してください。`;
      }
      return window.showToast('複製しました。日付・件名・請求元を確かめてください', 'success');
    }
    window.showToast({ issue: '発行しました', paid: '入金済みにしました', unpaid: '取り消しました' }[a], 'success');
    return open(d.id);
  }
  function download() {
    if (!pdfUrl) return window.showToast('PDFを準備しています。少し待ってください', 'warn');
    const a = document.createElement('a');
    a.href = pdfUrl; a.download = `請求書_${st.doc.number}_${st.doc.client_name}.pdf`; a.click();
  }

  // ---------- 請求元 ----------
  async function settings() {
    st.view = 'settings'; st.issuers = await api('/issuers');
    const f = (i, k, l, area) => `<label>${l}${area ? `<textarea class="form-input" style="width:100%" rows="4" data-k="${k}">${h(i[k])}</textarea>` : `<input class="form-input" style="width:100%" data-k="${k}" value="${h(i[k])}">`}</label>`;
    root().innerHTML = `<div class="cd-wrap"><div class="cd-row"><button class="btn" onclick="ClientDocs.back()">← もどる</button><h1>請求元・振込先</h1></div>
      <p class="cd-hint">ここを変えても、保存済みの請求書の中身は変わりません。</p>${[...st.issuers, { id: 'new' }].map(i => `<section class="cd-card cd-acts" id="cd-i-${h(i.id)}"><h2>${i.id === 'new' ? '新しく登録する' : h(i.name)}</h2>
      ${f(i, 'name', '名前')}${f(i, 'detail_text', '住所・電話・メール', 1)}${f(i, 'registration_number', '登録番号（T＋13桁。なければ空）')}${f(i, 'bank_text', '振込先', 1)}${f(i, 'default_note', '備考の初期値', 1)}
      <button class="btn-primary" onclick="ClientDocs.saveIssuer('${h(i.id)}')">保存</button></section>`).join('')}</div>`;
  }
  async function saveIssuer(id) {
    const body = {};
    $('cd-i-' + id).querySelectorAll('[data-k]').forEach(e => { body[e.dataset.k] = e.value; });
    await api('/issuers/' + id, { method: 'PUT', body });
    window.showToast('保存しました', 'success');
    return settings();
  }

  const set = (k, v) => { st.doc[k] = v; st.dirty = true; refresh(); };
  window.ClientDocs = {
    create: () => run(create), open: (id) => run(() => open(id)), save: (n) => run(() => save(n)),
    deliveries: () => run(deliveries), action: (a) => run(() => action(a)), settings: () => run(settings),
    saveIssuer: (id) => run(() => saveIssuer(id)), edit: () => run(async () => { await prepare(); edit(st.doc); }),
    back: () => { if (leaveOk()) run(loadList); }, download, set,
    client(v) {
      const c = st.clients.find(x => x.name === v.trim()); const id = c ? c.id : null;
      // 取引先が変わったら、前の取引先の納品の行は残さない
      if (id !== st.doc.client_id && hasDelivery()) {
        st.doc.items = st.doc.items.filter(i => !(i.creative_ids || []).length);
        if (!st.doc.items.length) st.doc.items = [blank()];
        renderItems(); $('cd-msg').textContent = '取引先を変えたので、納品から入れた行を外しました。';
      }
      st.doc.client_id = id; set('client_name', v);
    },
    item(i, k, v) {
      st.doc.items[i][k] = ['quantity', 'unit_price', 'tax_rate'].includes(k) ? (v === '' ? '' : Number(v)) : v;
      st.dirty = true; refresh();
    },
    addRow() { st.doc.items.push(blank()); st.dirty = true; renderItems(); refresh(); },
    delRow(i) { st.doc.items.splice(i, 1); if (!st.doc.items.length) st.doc.items.push(blank()); st.dirty = true; renderItems(); refresh(); },
    filter(k, v) { if (k === 'year') { st.year = Number(v); return run(loadList); } st[k] = v; return renderRows(); },
  };
  window.loadClientDocsPage = function () {
    if (!window.hasPermission('client_document.manage') || !window.isSuperAdmin()) { root().innerHTML = '<div class="cd-wrap">この画面を見る権限がありません</div>'; return; }
    if (st.dirty && st.view === 'edit') return; // 書きかけは残す
    run(loadList);
  };
  window.addEventListener('beforeunload', (e) => { if (st.dirty) { e.preventDefault(); e.returnValue = ''; } });
})(window, document);
