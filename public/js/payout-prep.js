/* ============================================================
 * payout-prep.js — 🏦 月末の支払い準備（振込管理 #page-payout のモーダル modal-payout-prep）
 *   ADR 060（docs/design/decisions/060-payout-prep-manual-upload.md）。
 *   あおぞら銀行 API（ADR 054）が使えるまでの「CSV を銀行画面に手でアップロードする」経路。
 *
 *   公開 API（window）:
 *     openPayoutPrepModal()   振込管理ヘッダーの「🏦 月末の支払い準備」から
 *
 *   権限（ADR 015）: 判定は hasPermission('payout.page')（VIEW AS 追従）。
 *   サーバー側は requirePermission('payout.page') ＋ requireSuperAdmin。API は必ず apiFetch（X-View-As 付与）。
 *   口座番号は下 4 桁だけ表示する（全桁は CSV の中身にだけ出る）。選択は POST の本文で送り、URL に載せない。
 * ============================================================ */
(function (window, document) {
  'use strict';

  const MODAL_ID = 'modal-payout-prep';
  const S = { lookback: 6, data: null, queue: null, sel: new Map(), notifySel: new Set(), loading: false, busy: false };

  /* global API */
  function api() { return ((typeof API !== 'undefined' && API) ? API : '/api/haruka') + '/admin/payout-prep'; }
  function esc(v) { return (typeof window.esc === 'function') ? window.esc(v) : String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
  function toast(msg, type) { if (typeof window.showToast === 'function') window.showToast(msg, type); }
  function yen(n) { return n == null || n === '' ? '—' : Number(n).toLocaleString('ja-JP'); }
  function can() { return typeof window.hasPermission === 'function' && window.hasPermission('payout.page'); }
  function todayJst() { return new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' }); }
  function el(id) { return document.getElementById(id); }

  async function call(path, opts) {
    const init = opts ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(opts) } : undefined;
    const res = await window.apiFetch(api() + path, init);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const extra = Array.isArray(data.problems) && data.problems.length ? '\n' + data.problems.join('\n') : '';
      throw new Error((data.error || '処理に失敗しました') + extra);
    }
    return data;
  }

  // ---------- 選択 ----------
  function rowOf(uid) { return ((S.data && S.data.rows) || []).find(r => String(r.user_id) === String(uid)) || null; }
  function payMonths(r) { return r.months.filter(m => !m.blocked); }
  function initSelection() {
    S.sel = new Map();
    for (const r of (S.data && S.data.rows) || []) {
      if (r.payable && r.default_selected) S.sel.set(String(r.user_id), new Set(payMonths(r).map(m => m.key)));
    }
  }
  function selectedList() {
    const out = [];
    for (const r of (S.data && S.data.rows) || []) {
      const set = S.sel.get(String(r.user_id));
      if (!r.payable || !set || !set.size) continue;
      const months = payMonths(r).filter(m => set.has(m.key));
      const amount = months.reduce((s, m) => s + m.amount, 0);
      if (!months.length || amount <= 0) continue;
      out.push({ row: r, months, amount });
    }
    return out;
  }
  function toSelections(list) { return list.map(x => ({ user_id: x.row.user_id, months: x.months.map(m => m.key) })); }

  // ---------- 描画 ----------
  function shell() {
    const opts = [3, 6, 12].map(n => `<option value="${n}" ${n === S.lookback ? 'selected' : ''}>直近 ${n} か月</option>`).join('');
    return `
      <div style="font-size:12px;color:var(--text-muted);margin-bottom:10px;line-height:1.7">
        承認済みの請求書のうち、まだ「振込済み」になっていない分を人ごとにまとめます。①で CSV を作って GMOあおぞらネット銀行の「一括振込（WEBアップロード）」に取り込み、
        ②で着金日と受付番号を記録し、③で着金したあとに本人へ連絡します。②では本人への連絡は送りません。
      </div>
      <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:8px">
        <label style="font-size:13px">対象
          <select class="form-input" style="width:auto;margin-left:6px" onchange="window.__ppLookback(this.value)">${opts}</select>
        </label>
        <button class="btn-sm" onclick="window.__ppReload()">🔄 読み込み直す</button>
        <span id="pp-xdup" style="font-size:12px"></span>
      </div>
      <h3 style="font-size:14px;margin:12px 0 6px">① まだ払っていない分 <span id="pp-summary" style="font-weight:400;font-size:12px;color:var(--text-muted)"></span></h3>
      <div class="card" style="padding:0;overflow-x:auto"><div id="pp-table"></div></div>
      <div id="pp-csv-bar" style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-top:10px"></div>
      <h3 style="font-size:14px;margin:18px 0 6px">② 銀行で振込の手続きをしたら記録する</h3>
      <div id="pp-mark-bar" style="display:flex;align-items:flex-end;gap:10px;flex-wrap:wrap"></div>
      <h3 style="font-size:14px;margin:18px 0 6px">③ 着金したら本人に連絡する</h3>
      <div id="pp-notify"></div>`;
  }

  function bankCell(r) {
    if (!r.bank) return '<span style="color:#C0392B;font-weight:700">⛔ CSV に入れられません</span>';
    const b = r.bank;
    const src = r.name_source === 'transfer'
      ? '<span title="振込用カナ名義を使っています" style="font-size:10px;padding:1px 5px;border-radius:5px;background:#e8f5e9;color:#1b5e20;margin-left:4px">振込用名義</span>' : '';
    return `<div style="font-variant-numeric:tabular-nums">${esc(b.bank_code)}-${esc(b.branch_code)} ${esc(b.account_type_label || '')} ${esc(b.account_number_last4)}</div>
      <div style="font-size:12px">${esc(b.beneficiary_name)}${src}</div>`;
  }

  function renderTable() {
    const rows = (S.data && S.data.rows) || [];
    if (!rows.length) return '<div style="padding:24px;text-align:center;color:var(--text-muted);font-size:13px">まだ払っていない承認済みの請求書はありません</div>';
    const head = ['', 'メンバー', '請求書（月ごと）', '振込額', '口座・受取人名', '知らせ', ''].map(h => `<th>${h}</th>`).join('');
    const body = rows.map(r => {
      const uid = esc(r.user_id);
      const set = S.sel.get(String(r.user_id));
      const checked = !!(set && set.size);
      const months = r.months.map(m => {
        const on = !!(set && set.has(m.key));
        const box = (r.payable && !m.blocked)
          ? `<input type="checkbox" ${on ? 'checked' : ''} onchange="window.__ppToggleMonth('${uid}','${esc(m.key)}',this.checked)">`
          : '<span title="対象外">—</span>';
        return `<label style="display:flex;gap:6px;align-items:baseline;font-size:12px;${m.blocked ? 'color:var(--text-muted)' : ''}">${box}
          <span>${m.year}年${m.month}月分</span><span style="color:var(--text-muted)">${esc(m.invoice_numbers.join(', '))}</span>
          <span style="margin-left:auto;font-variant-numeric:tabular-nums">${yen(m.amount)}</span></label>
          ${m.blocked ? `<div style="font-size:11px;color:#8a6d3b">${esc(m.block_reason || '')}</div>` : ''}`;
      }).join('');
      const selAmount = checked ? payMonths(r).filter(m => set.has(m.key)).reduce((s, m) => s + m.amount, 0) : r.amount;
      const notes = [
        ...r.errors.map(e => `<div style="color:#C0392B;font-weight:700">⛔ ${esc(e)}</div>`),
        ...r.warnings.map(w => `<div style="color:#8a6d3b">⚠ ${esc(w)}</div>`),
      ].join('');
      const one = r.payable ? `<button class="btn-sm" onclick="window.__ppCsvOne('${uid}')" title="この人だけの CSV（1 行）を保存します">📥 1人分</button>` : '';
      return `<tr style="${r.payable ? '' : 'background:#fdf3f2'}">
        <td style="text-align:center">${r.payable ? `<input type="checkbox" ${checked ? 'checked' : ''} onchange="window.__ppToggleUser('${uid}',this.checked)">` : ''}</td>
        <td style="white-space:nowrap">${esc(r.display_name)}</td>
        <td style="min-width:260px">${months}</td>
        <td style="text-align:right;font-variant-numeric:tabular-nums;font-weight:700">${yen(selAmount)}</td>
        <td style="white-space:nowrap">${bankCell(r)}</td>
        <td style="font-size:11px;min-width:200px;line-height:1.6">${notes}</td>
        <td>${one}</td></tr>`;
    }).join('');
    return `<table class="pp-tbl"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
  }

  function renderBars() {
    const list = selectedList();
    const total = list.reduce((s, x) => s + x.amount, 0);
    const s = (S.data && S.data.summary) || {};
    const sum = el('pp-summary');
    if (sum) {
      sum.innerHTML = `${yen(s.people)}人（払える人 ${yen(s.payable_people)}人・${yen(s.payable_amount)}円）`
        + (s.blocked_people ? ` ／ <span style="color:#C0392B;font-weight:700">⛔ 口座の不備などで払えない人 ${yen(s.blocked_people)}人</span>` : '')
        + (s.pending_invoice_count ? ` ／ 承認待ちの請求書 ${yen(s.pending_invoice_count)}件は対象外` : '');
    }
    const csv = el('pp-csv-bar');
    if (csv) {
      const dis = list.length ? '' : 'disabled';
      csv.innerHTML = `<strong style="font-size:13px">選択中: ${yen(list.length)}人・${yen(total)}円</strong>
        <button class="btn-primary" ${dis} onclick="window.__ppCsvAll()">📥 まとめて 1 ファイル</button>
        <button class="btn-sm" ${dis} onclick="window.__ppCsvEach()">📥 1 人 1 ファイル（ZIP）</button>
        <span style="font-size:11px;color:var(--text-muted)">Shift_JIS・ヘッダーなし。銀行の画面で件数と合計が上の数字と同じか確かめてください</span>`;
    }
    const mark = el('pp-mark-bar');
    if (mark) {
      const prevDate = el('pp-paid-date') ? el('pp-paid-date').value : ''; // 既定は空（今日のまま記録してしまう事故を防ぐ。銀行で指定した着金日を入れる）
      const prevMemo = el('pp-memo') ? el('pp-memo').value : '';
      mark.innerHTML = `
        <label style="font-size:12px">着金日（振込指定日）<br><input type="date" class="form-input" id="pp-paid-date" value="${esc(prevDate)}" style="width:auto"></label>
        <label style="font-size:12px;flex:1;min-width:200px">受付番号（メモ）<br><input type="text" class="form-input" id="pp-memo" maxlength="200" value="${esc(prevMemo)}" placeholder="銀行の受付番号"></label>
        <button class="btn-primary" ${list.length ? '' : 'disabled'} onclick="window.__ppMarkPaid()">✅ 選択中の ${yen(list.length)}人を支払い済みにする</button>
        <div style="flex-basis:100%;font-size:11px;color:var(--text-muted)">土日祝は指定できません。ここでは本人への連絡は送りません（着金してから③で送ります）。</div>`;
    }
  }

  function renderNotify() {
    const box = el('pp-notify');
    if (!box) return;
    const q = S.queue || [];
    if (!q.length) { box.innerHTML = '<div style="font-size:12px;color:var(--text-muted)">連絡待ちの人はいません</div>'; return; }
    const lines = q.map(x => {
      const uid = esc(x.user_id);
      const months = x.records.map(r => `${r.month}月分（着金日 ${esc(r.paid_date.slice(5).replace('-', '/'))}）`).join('・');
      const box2 = x.sendable
        ? `<input type="checkbox" ${S.notifySel.has(String(x.user_id)) ? 'checked' : ''} onchange="window.__ppToggleNotify('${uid}',this.checked)">`
        : '<span title="着金日がまだ来ていません">⏳</span>';
      const note = x.sendable ? '' : `<span style="color:#8a6d3b;font-size:11px">着金日（${esc(x.next_landing_date || '')}）が来たら送れます</span>`;
      return `<label style="display:flex;gap:8px;align-items:baseline;font-size:13px;padding:3px 0">${box2}<span>${esc(x.display_name)}</span>
        <span style="color:var(--text-muted);font-size:12px">${esc(months)}</span>${note}</label>`;
    }).join('');
    const n = q.filter(x => x.sendable && S.notifySel.has(String(x.user_id))).length;
    box.innerHTML = `${lines}
      <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-top:8px">
        <button class="btn-primary" ${n ? '' : 'disabled'} onclick="window.__ppNotify()">📨 選んだ ${yen(n)}人に「振り込みました」を送る</button>
        <span style="font-size:11px;color:var(--text-muted)">1 人 1 通。振込管理の一覧から個別に送った人・「送信なし」で消し込んだ人もここに出ます（直近 40 日）。送らない人はチェックを外してください</span>
      </div>`;
  }

  function renderAll() {
    const tbl = el('pp-table');
    if (tbl) tbl.innerHTML = renderTable();
    renderBars();
    renderNotify();
  }

  // 人をまたいだ二重請求の疑い（#1306 の既存 API）を、未払いのある月について件数だけ知らせる
  async function loadCrossDup() {
    const box = el('pp-xdup');
    if (!box) return;
    box.innerHTML = '';
    const months = new Map();
    for (const r of (S.data && S.data.rows) || []) for (const m of r.months) months.set(m.key, m);
    const list = [...months.values()].sort((a, b) => (b.year * 12 + b.month) - (a.year * 12 + a.month)).slice(0, 3);
    const hits = [];
    for (const m of list) {
      try {
        const base = (typeof API !== 'undefined' && API) ? API : '/api/haruka';
        const res = await window.apiFetch(`${base}/admin/payouts/cross-duplicates?year=${m.year}&month=${m.month}`);
        if (!res.ok) continue;
        const d = await res.json();
        if ((d.findings || []).length) hits.push(`${m.month}月分 ${d.findings.length}件`);
      } catch (_) { /* 知らせるだけの補助。失敗しても準備は続けられる */ }
    }
    if (hits.length && el('pp-xdup')) {
      el('pp-xdup').innerHTML = `<span style="color:#C0392B;font-weight:700">⚠ 人をまたいだ二重請求の疑い: ${esc(hits.join(' / '))}</span> <span style="color:var(--text-muted)">（振込管理のその月の画面で内容を確かめてください）</span>`;
    }
  }

  async function load({ keepSelection = false } = {}) {
    const body = el('pp-body');
    if (!body) return;
    if (!can()) { body.innerHTML = '<div style="padding:32px;text-align:center;color:var(--text-muted);font-size:13px">この機能を使う権限がありません</div>'; return; }
    if (!el('pp-table')) body.innerHTML = shell();
    if (S.loading) return;
    S.loading = true;
    el('pp-table').innerHTML = '<div style="padding:24px;text-align:center;color:var(--text-muted);font-size:13px">読み込み中…</div>';
    try {
      const [unpaid, nq] = await Promise.all([call(`/unpaid?lookback=${S.lookback}`), call('/notify-queue')]);
      S.data = unpaid;
      S.queue = nq.queue || [];
      if (!keepSelection) initSelection();
      else for (const uid of [...S.sel.keys()]) { const r = rowOf(uid); if (!r || !r.payable) S.sel.delete(uid); }
      S.notifySel = new Set(S.queue.filter(x => x.sendable).map(x => String(x.user_id)));
      renderAll();
      loadCrossDup();
    } catch (e) {
      console.error('[payout-prep]', e);
      el('pp-table').innerHTML = `<div style="padding:24px;text-align:center;color:#C0392B;font-size:13px;white-space:pre-wrap">${esc(e.message)}</div>`;
      toast(e.message, 'error');
    } finally {
      S.loading = false;
    }
  }

  // ---------- CSV ----------
  async function downloadCsv(list, fileName, path = '/csv') {
    const res = await window.apiFetch(api() + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ selections: toSelections(list), lookback: S.lookback }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      const extra = Array.isArray(data.problems) && data.problems.length ? '\n' + data.problems.join('\n') : '';
      throw new Error((data.error || 'CSV の作成に失敗しました') + extra);
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = fileName;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    return { count: Number(res.headers.get('X-Payout-Count')), total: Number(res.headers.get('X-Payout-Total')) };
  }
  function safeName(s) { return String(s || '').replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 40); }
  function stamp() { return todayJst().replace(/-/g, ''); }

  async function withBusy(fn) {
    if (S.busy) return;
    S.busy = true;
    try { await fn(); } catch (e) { console.error('[payout-prep]', e); toast(e.message, 'error'); alert(e.message); }
    finally { S.busy = false; }
  }

  function csvAll() {
    return withBusy(async () => {
      const list = selectedList();
      if (!list.length) return;
      const r = await downloadCsv(list, `GMO一括振込_${stamp()}_${list.length}件.csv`);
      toast(`CSV を保存しました（${yen(r.count)}件・${yen(r.total)}円）`, 'success');
    });
  }
  function csvEach() {
    return withBusy(async () => {
      const list = selectedList();
      if (!list.length) return;
      // 1 人 1 ファイルの CSV を ZIP 1 つにまとめて保存（ブラウザの「複数ファイルのダウンロード」確認を出さない）
      const r = await downloadCsv(list, `GMO一括振込_${stamp()}_1人1ファイル_${list.length}件.zip`, '/csv-zip');
      toast(`ZIP を保存しました（CSV ${yen(r.count)}ファイル・${yen(r.total)}円）`, 'success');
    });
  }
  function csvOne(uid) {
    return withBusy(async () => {
      const r = rowOf(uid);
      if (!r || !r.payable) return;
      const set = S.sel.get(String(uid));
      const months = payMonths(r).filter(m => !set || !set.size || set.has(m.key));
      const amount = months.reduce((s, m) => s + m.amount, 0);
      const out = await downloadCsv([{ row: r, months, amount }], `GMO一括振込_${stamp()}_${safeName(r.full_name || r.display_name)}.csv`);
      toast(`CSV を保存しました（${yen(out.total)}円）`, 'success');
    });
  }

  // ---------- 支払い済みにする（連絡は送らない） ----------
  function markPaid() {
    return withBusy(async () => {
      const list = selectedList();
      if (!list.length) return;
      const paidDate = (el('pp-paid-date') || {}).value || '';
      const memo = ((el('pp-memo') || {}).value || '').trim();
      if (!paidDate) throw new Error('着金日（銀行で指定した振込指定日）を入れてください');
      const total = list.reduce((s, x) => s + x.amount, 0);
      const msg = `${list.length}人・合計 ${yen(total)}円 を「支払い済み」として記録します。\n着金日: ${paidDate}\n受付番号（メモ）: ${memo || '（なし）'}\n\n本人への連絡は送りません。銀行での振込手続きが済んでいることを確かめてください。`;
      if (!confirm(msg)) return;
      const out = await call('/mark-paid', {
        selections: toSelections(list), lookback: S.lookback, paid_date: paidDate, memo,
        expected_count: list.length, expected_total: total,
      });
      const parts = [`${out.marked.length}人を支払い済みにしました`];
      if (out.skipped.length) parts.push(`すでに支払い済みだった月 ${out.skipped.length}件`);
      if (out.errors.length) parts.push(`失敗 ${out.errors.length}件`);
      toast(parts.join(' ／ '), out.errors.length ? 'error' : 'success');
      if (out.errors.length) alert('記録できなかった月があります:\n' + out.errors.map(e => `${e.display_name} ${e.month}: ${e.error}`).join('\n'));
      if (!out.holiday_checked) alert('この年の祝日表が HFS に無いため、土日だけを確かめました。着金日が祝日でないか確かめてください。');
      await load();
      if (typeof window.loadPayoutPage === 'function' && el('page-payout') && el('page-payout').classList.contains('active')) window.loadPayoutPage();
    });
  }

  function notify() {
    return withBusy(async () => {
      const ids = (S.queue || []).filter(x => x.sendable && S.notifySel.has(String(x.user_id))).map(x => x.user_id);
      if (!ids.length) return;
      if (!confirm(`${ids.length}人に「振り込みました」の連絡を送ります。着金を確かめましたか？`)) return;
      const out = await call('/notify', { user_ids: ids });
      toast(`${out.sent.length}人に送りました` + (out.failed.length ? ` ／ 送れなかった人 ${out.failed.length}人` : ''), out.failed.length ? 'error' : 'success');
      if (out.failed.length) alert('送れなかった人:\n' + out.failed.map(f => `${f.display_name || ''}: ${f.reason}`).join('\n'));
      await load({ keepSelection: true });
      if (typeof window.loadPayoutPage === 'function' && el('page-payout') && el('page-payout').classList.contains('active')) window.loadPayoutPage();
    });
  }

  function open() {
    if (!can()) { toast('この機能を使う権限がありません', 'error'); return; }
    const body = el('pp-body');
    if (body) body.innerHTML = shell();
    if (typeof window.openModal === 'function') window.openModal(MODAL_ID);
    load();
  }

  window.openPayoutPrepModal = open;
  window.__ppReload = () => load();
  window.__ppLookback = (v) => { S.lookback = Number(v) || 6; load(); };
  window.__ppToggleUser = (uid, on) => {
    const r = rowOf(uid);
    if (!r || !r.payable) return;
    if (on) S.sel.set(String(uid), new Set(payMonths(r).map(m => m.key))); else S.sel.delete(String(uid));
    renderAll();
  };
  window.__ppToggleMonth = (uid, key, on) => {
    const r = rowOf(uid);
    if (!r || !r.payable) return;
    const set = S.sel.get(String(uid)) || new Set();
    if (on) set.add(key); else set.delete(key);
    if (set.size) S.sel.set(String(uid), set); else S.sel.delete(String(uid));
    renderAll();
  };
  window.__ppToggleNotify = (uid, on) => { if (on) S.notifySel.add(String(uid)); else S.notifySel.delete(String(uid)); renderNotify(); };
  window.__ppCsvAll = csvAll;
  window.__ppCsvEach = csvEach;
  window.__ppCsvOne = csvOne;
  window.__ppMarkPaid = markPaid;
  window.__ppNotify = notify;
})(window, document);
