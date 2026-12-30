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
  const S = { lookback: 6, data: null, queue: null, sel: new Map(), extSel: new Set(), notifySel: new Set(), loading: false, busy: false, bankText: '', bankAt: 0, made: new Set() };
  const BANK_FRESH_MS = 15 * 60 * 1000; // 貼り付けた銀行の記録を「最新」とみなす時間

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
      const err = new Error((data.error || '処理に失敗しました') + extra);
      err.needsConfirm = data.needs_confirm === true;
      throw err;
    }
    return data;
  }

  // ---------- 選択 ----------
  function rowOf(uid) { return ((S.data && S.data.rows) || []).find(r => String(r.user_id) === String(uid)) || null; }
  function extRows() { return (S.data && S.data.external && S.data.external.available && S.data.external.rows) || []; }
  function extRowOf(uid) { return extRows().find(r => String(r.user_id) === String(uid)) || null; }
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
    // 外部の支払先（ADR 060 Stage 3）: 支払予定ごとに選ぶ
    for (const r of extRows()) {
      if (!r.payable) continue;
      const payments = r.payments.filter(pm => S.extSel.has(String(pm.id)));
      const amount = payments.reduce((s, pm) => s + pm.amount, 0);
      if (!payments.length || amount <= 0) continue;
      out.push({ row: r, months: [], payments, amount, external: true });
    }
    return out;
  }
  function toBody(list) {
    return {
      selections: list.filter(x => !x.external).map(x => ({ user_id: x.row.user_id, months: x.months.map(m => m.key) })),
      external_payment_ids: list.filter(x => x.external).flatMap(x => x.payments.map(pm => pm.id)),
    };
  }

  // ---------- 描画 ----------
  function shell() {
    const opts = [3, 6, 12].map(n => `<option value="${n}" ${n === S.lookback ? 'selected' : ''}>直近 ${n} か月</option>`).join('');
    return `
      <div style="font-size:12px;color:var(--text-muted);margin-bottom:10px;line-height:1.7">
        承認済みの請求書のうち、まだ「振込済み」になっていない分を人ごとにまとめます。①で銀行の記録と照合してから CSV を作り、GMOあおぞらネット銀行の「一括振込（WEBアップロード）」に取り込みます。
        銀行で実行したら、②で銀行の記録ともう一度照合して支払いを記録し、③で着金したあとに本人へ連絡します。②では本人への連絡は送りません。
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
      <div class="card" style="margin-top:10px;padding:12px">
        <div style="font-size:13px;font-weight:700;margin-bottom:4px">🔎 銀行の記録を貼り付ける（二重払いの確認・必須）</div>
        <div style="font-size:12px;color:var(--text-muted);line-height:1.7;margin-bottom:6px">銀行の「残高・明細・振込状況 → 振込状況照会」を開き、表示件数を 100件 にして、画面を全部選んで（⌘A）コピーし、下に貼り付けます。
          100件を超えるときは、次のページも続けて貼り付けてください。貼り付けた内容は保存しません。</div>
        <textarea id="pp-bank-text" class="form-input" rows="3" style="width:100%;font-size:11px" placeholder="ここに貼り付け（⌘V）" oninput="window.__ppBankInput()"></textarea>
        <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-top:6px">
          <button class="btn-sm" onclick="window.__ppBankCheck()">🔎 選択中の人を照合する</button>
          <button class="btn-sm" onclick="window.__ppBankClear()">消す</button>
          <span id="pp-bank-state" style="font-size:12px;color:var(--text-muted)"></span>
        </div>
        <div id="pp-bank-result" style="font-size:12px;line-height:1.7;margin-top:6px"></div>
      </div>
      <div id="pp-csv-bar" style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-top:10px"></div>
      <h3 style="font-size:14px;margin:18px 0 6px">② 銀行で振込の手続きをしたら記録する</h3>
      <div id="pp-mark-bar" style="display:flex;align-items:flex-end;gap:10px;flex-wrap:wrap"></div>
      <h3 style="font-size:14px;margin:18px 0 6px">③ 着金したら本人に連絡する</h3>
      <div id="pp-notify"></div>
      <h3 style="font-size:14px;margin:18px 0 6px">④ 外部の支払先（HFS に請求書の無い外注など）</h3>
      <div id="pp-ext"></div>`;
  }

  function bankCell(r) {
    if (!r.bank) return `<span style="color:#C0392B;font-weight:700">⛔ CSV に入れられません</span><div>${kanaBtn(r)}</div>`;
    const b = r.bank;
    const src = r.name_source === 'transfer'
      ? '<span title="振込用カナ名義を使っています" style="font-size:10px;padding:1px 5px;border-radius:5px;background:#e8f5e9;color:#1b5e20;margin-left:4px">振込用名義</span>' : '';
    return `<div style="font-variant-numeric:tabular-nums">${esc(b.bank_code)}-${esc(b.branch_code)} ${esc(b.account_type_label || '')} ${esc(b.account_number_last4)}</div>
      <div style="font-size:12px">${esc(b.beneficiary_name)}${src}</div>${kanaBtn(r)}`;
  }
  function kanaBtn(r) {
    if (r.kind === 'external' || !(S.data && S.data.transfer_kana_available)) return '';
    const label = r.transfer_holder_kana ? '✏️ 振込用名義を直す' : '✏️ 振込用名義を入れる';
    return `<button class="btn-sm" style="font-size:11px;margin-top:2px" onclick="window.__ppEditKana('${esc(r.user_id)}')" title="屋号つき口座など、口座名義のままでは銀行が受け付けないときの受取人名（例: ﾔﾏﾀﾞｼｮｳﾃﾝ ﾔﾏﾀﾞ ﾀﾛｳ）">${label}</button>`;
  }

  function renderTable() {
    const rows = (S.data && S.data.rows) || [];
    if (!rows.length && !extRows().length) return '<div style="padding:24px;text-align:center;color:var(--text-muted);font-size:13px">まだ払っていない承認済みの請求書はありません</div>';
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
    return `<table class="pp-tbl"><thead><tr>${head}</tr></thead><tbody>${body}${renderExtRows()}</tbody></table>`;
  }

  // 外部の支払先（請求書なし・ADR 060 Stage 3）の行。支払予定ごとにチェック
  function renderExtRows() {
    const rows = extRows();
    if (!rows.length) return '';
    const head = `<tr><td colspan="7" style="background:var(--bg-subtle,#f6f6f6);font-size:12px;font-weight:700">🤝 外部の支払先（請求書なし）</td></tr>`;
    return head + rows.map(r => {
      const uid = esc(r.user_id);
      const pms = r.payments.map(pm => {
        const box = r.payable
          ? `<input type="checkbox" ${S.extSel.has(String(pm.id)) ? 'checked' : ''} onchange="window.__ppToggleExt('${esc(pm.id)}',this.checked)">`
          : '<span title="対象外">—</span>';
        return `<label style="display:flex;gap:6px;align-items:baseline;font-size:12px">${box}
          <span>${esc(pm.title)}</span><span style="color:var(--text-muted)">${pm.year}年${pm.month}月・${esc(pm.invoice_status_label || '')}${pm.due_date ? `・期限 ${esc(pm.due_date.slice(5).replace('-', '/'))}` : ''}</span>
          <span style="margin-left:auto;font-variant-numeric:tabular-nums">${yen(pm.amount)}</span></label>`;
      }).join('');
      const selAmount = r.payments.filter(pm => S.extSel.has(String(pm.id))).reduce((s, pm) => s + pm.amount, 0);
      const notes = [
        ...r.errors.map(e => `<div style="color:#C0392B;font-weight:700">⛔ ${esc(e)}</div>`),
        ...r.warnings.map(w => `<div style="color:#8a6d3b">⚠ ${esc(w)}</div>`),
      ].join('');
      const one = r.payable ? `<button class="btn-sm" onclick="window.__ppCsvOne('${uid}')" title="この相手だけの CSV（1 行）を保存します">📥 1件分</button>` : '';
      return `<tr style="${r.payable ? '' : 'background:#fdf3f2'}">
        <td></td>
        <td style="white-space:nowrap">${esc(r.display_name)}</td>
        <td style="min-width:260px">${pms}</td>
        <td style="text-align:right;font-variant-numeric:tabular-nums;font-weight:700">${yen(selAmount || r.amount)}</td>
        <td style="white-space:nowrap">${bankCell(r)}</td>
        <td style="font-size:11px;min-width:200px;line-height:1.6">${notes}</td>
        <td>${one}</td></tr>`;
    }).join('');
  }

  function renderBars() {
    const list = selectedList();
    const total = list.reduce((s, x) => s + x.amount, 0);
    const s = (S.data && S.data.summary) || {};
    const sum = el('pp-summary');
    if (sum) {
      sum.innerHTML = `${yen(s.people)}人（払える人 ${yen(s.payable_people)}人・${yen(s.payable_amount)}円）`
        + (s.blocked_people ? ` ／ <span style="color:#C0392B;font-weight:700">⛔ 口座の不備などで払えない人 ${yen(s.blocked_people)}人</span>` : '')
        + (s.pending_invoice_count ? ` ／ 承認待ちの請求書 ${yen(s.pending_invoice_count)}件は対象外` : '')
        + ((s.paid_short || []).length ? `<div style="color:#8a6d3b;margin-top:4px">⚠ 支払い済みの月で、承認済みの請求書の方が多い人（払ったあとに承認された分があるかもしれません）: ${s.paid_short.map(x => `${esc(x.display_name)} ${x.month}月分 +${yen(x.diff)}円`).join('、')}</div>` : '')
        + (extRows().length ? ` ／ 外部の支払先 ${yen(extRows().length)}件（${yen(extRows().reduce((a, r) => a + r.amount, 0))}円・選んだものだけ払います）` : '');
    }
    const csv = el('pp-csv-bar');
    if (csv) {
      const dis = list.length ? '' : 'disabled';
      csv.innerHTML = `<strong style="font-size:13px">選択中: ${yen(list.length)}人・${yen(total)}円</strong>
        <button class="btn-primary" ${dis} onclick="window.__ppCsvAll()">📥 まとめて 1 ファイル</button>
        <button class="btn-sm" ${dis} onclick="window.__ppCsvEach()">📥 1 人 1 ファイル（ZIP）</button>
        <span style="font-size:11px;color:var(--text-muted)">Shift_JIS・ヘッダーなし。銀行の画面で件数と合計が上の数字と同じか確かめてください。メンバーの通帳には「11ｶﾞﾂﾌﾞﾝ ｶ)ﾊﾙｶﾌｲﾙﾑ」のように何月分かが出ます（銀行によっては途中まで）</span>`;
    }
    const mark = el('pp-mark-bar');
    if (mark) {
      const prevDate = el('pp-paid-date') ? el('pp-paid-date').value : ''; // 既定は空（今日のまま記録してしまう事故を防ぐ。銀行で指定した着金日を入れる）
      const prevMemo = el('pp-memo') ? el('pp-memo').value : '';
      mark.innerHTML = `
        <label style="font-size:12px">着金日（振込指定日）<br><input type="date" class="form-input" id="pp-paid-date" value="${esc(prevDate)}" style="width:auto"></label>
        <label style="font-size:12px;flex:1;min-width:200px">メモ（任意）<br><input type="text" class="form-input" id="pp-memo" maxlength="200" value="${esc(prevMemo)}" placeholder="受付番号は自動で入ります"></label>
        <button class="btn-primary" ${list.length ? '' : 'disabled'} onclick="window.__ppMarkPaid()">✅ 選択中の ${yen(list.length)}人を支払い済みにする</button>
        <div style="flex-basis:100%;font-size:11px;color:var(--text-muted)">土日祝は指定できません。銀行で実行したら、上の欄に「振込状況照会」を貼り直してから押してください。全員が 1 回ずつ・同じ金額・同じ振込日で入っているときだけ記録します（受付番号は自動で入ります）。本人への連絡は送りません。</div>`;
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
      const note = x.sendable
        ? (x.stale ? '<span style="color:#8a6d3b;font-size:11px">着金から日がたっています。送るときだけチェックしてください</span>' : '')
          + (x.has_detail ? '' : '<span style="color:#8a6d3b;font-size:11px">明細なし（請求書の控えと振込額がそろわないため、定型文だけ送ります）</span>')
        : `<span style="color:#8a6d3b;font-size:11px">着金日（${esc(x.next_landing_date || '')}）が来たら送れます</span>`;
      return `<label style="display:flex;gap:8px;align-items:baseline;font-size:13px;padding:3px 0">${box2}<span>${esc(x.display_name)}</span>
        <span style="color:var(--text-muted);font-size:12px">${esc(months)}</span>${note}</label>${x.sendable ? `<details style="margin:0 0 4px 26px;font-size:12px"><summary style="cursor:pointer;color:var(--text-muted)">送る文面を見る</summary><div style="white-space:pre-wrap;line-height:1.7;padding:8px 10px;margin-top:4px;border:1px solid var(--border);border-radius:8px">${esc(x.text)}</div></details>` : ''}`;
    }).join('');
    const n = q.filter(x => x.sendable && S.notifySel.has(String(x.user_id))).length;
    box.innerHTML = `${lines}
      <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-top:8px">
        <button class="btn-primary" ${n ? '' : 'disabled'} onclick="window.__ppNotify()">📨 選んだ ${yen(n)}人に「振り込みました」を送る</button>
        <span style="font-size:11px;color:var(--text-muted)">1 人 1 通・本人の個別チャットだけに送ります（金額が入るため。届かない人の分はあなたのマイチャットへ）。振込管理の一覧から個別に送った人・「送信なし」で消し込んだ人もここに出ます（直近 40 日）。送らない人はチェックを外してください</span>
      </div>`;
  }

  function renderAll() {
    const tbl = el('pp-table');
    if (tbl) tbl.innerHTML = renderTable();
    renderBars();
    renderNotify();
    renderExt();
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
      if (!keepSelection) { initSelection(); S.extSel = new Set(); }
      else {
        for (const uid of [...S.sel.keys()]) { const r = rowOf(uid); if (!r || !r.payable) S.sel.delete(uid); }
        const live = new Set(extRows().filter(r => r.payable).flatMap(r => r.payments.map(pm => String(pm.id))));
        for (const id of [...S.extSel]) if (!live.has(id)) S.extSel.delete(id);
      }
      S.notifySel = new Set(S.queue.filter(x => x.sendable && !x.stale).map(x => String(x.user_id)));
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

  // ---------- 銀行の記録との照合（ADR 060 追補 2026-12-28）----------
  // 判定はサーバー（utils/payout-bank-check.js）。ここは貼り付けの新しさと、結果の見せ方だけを受け持つ
  const idsOf = (list) => list.flatMap(x => (x.external ? x.payments.map(pm => `e:${pm.id}`) : x.months.map(m => `${x.row.user_id}|${m.key}`)));
  function bankInput() {
    S.bankText = (el('pp-bank-text') || {}).value || '';
    S.bankAt = S.bankText.trim() ? Date.now() : 0;
    S.made = new Set();
    if (el('pp-bank-result')) el('pp-bank-result').innerHTML = '';
    if (el('pp-bank-state')) el('pp-bank-state').textContent = S.bankAt ? `貼り付けた時刻 ${new Date(S.bankAt).toLocaleTimeString('ja-JP', { timeZone: 'Asia/Tokyo', hour: '2-digit', minute: '2-digit' })}（15分たったら貼り直し）` : '';
  }
  function bankClear() { if (el('pp-bank-text')) el('pp-bank-text').value = ''; bankInput(); }
  function needBank() {
    if (!S.bankText.trim()) throw new Error('先に、銀行の「振込状況照会」を貼り付けてください（二重払いの確認）');
    if (Date.now() - S.bankAt > BANK_FRESH_MS) throw new Error('銀行の記録を貼り付けてから 15 分たっています。銀行の画面を開き直して、もう一度貼り付けてください');
  }
  function renderBankResult(out) {
    const box = el('pp-bank-result');
    if (!box) return;
    const mark = { stop: ['⛔', '#C0392B'], confirm: ['⚠', '#8a6d3b'], ok: ['✅', '#1b5e20'] };
    const lines = out.results.map(r => {
      const [icon, color] = mark[r.level];
      const prev = r.previous.length ? `前回: ${r.previous.map(p => `${p.transfer_date} ${yen(p.amount)}円（${p.status}）`).join('、')}` : '銀行の記録では、はじめての相手です。口座と名義を特によく確かめてください';
      return `<div style="padding:3px 0;border-top:0.5px solid var(--border-light)"><span style="color:${color};font-weight:700">${icon} ${esc(r.display_name)} ${yen(r.amount)}円</span>
        ${r.reasons.map(x => `<div style="color:${color}">${esc(x)}</div>`).join('')}<div style="color:var(--text-muted)">${esc(prev)}</div></div>`;
    }).join('');
    box.innerHTML = `<div>銀行の記録 ${yen(out.bank_count)}件（いちばん新しい受付 ${esc(out.bank_newest || '—')}・予約中 ${yen(out.reserved_count)}件）と照合しました</div>${lines}`;
  }
  async function runBankCheck(list) {
    needBank();
    const out = await call('/bank-check', { ...toBody(list), lookback: S.lookback, bank_text: S.bankText });
    renderBankResult(out);
    return out;
  }
  function bankCheckOnly() {
    return withBusy(async () => {
      const list = selectedList();
      if (!list.length) throw new Error('払う人を選んでください');
      const out = await runBankCheck(list);
      if (out.stop_count) toast(`⛔ ${out.stop_count}人は、二重払いのおそれがあります`, 'error');
      else toast(out.confirm_count ? `⚠ ${out.confirm_count}人は、確かめることがあります` : '✅ 二重払いの心配は見つかりませんでした', 'success');
    });
  }
  /** CSV を保存する前の関所。作ってよければ確かめた理由を、やめるときは null を返す */
  async function gate(list) {
    needBank();
    if (idsOf(list).some(id => S.made.has(id))) throw new Error('この人の振込ファイルは、さっき作りました。もう一度作るときは、銀行の「振込状況照会」を貼り直してください（二重の取り込みを防ぐため）');
    const out = await runBankCheck(list);
    const stops = out.results.filter(r => r.level === 'stop');
    if (stops.length) throw new Error('二重払いのおそれがあるため、振込ファイルは作れません。\n\n' + stops.map(r => `⛔ ${r.display_name}\n${r.reasons.join('\n')}`).join('\n\n'));
    const confirmations = [];
    for (const r of out.results.filter(x => x.level === 'confirm')) {
      const reason = prompt(`⚠ ${r.display_name} ${yen(r.amount)}円\n\n${r.reasons.join('\n')}\n\n払ってよい理由を書いてください（例: 11月分。前回は10月分）。\nキャンセルすると、ファイルは作りません。`, '');
      if (reason === null) return null;
      if (reason.trim().length < 4) throw new Error('理由が短すぎます。何の分かを書いてください');
      confirmations.push({ user_id: r.user_id, reason: reason.trim() });
    }
    const total = list.reduce((s, x) => s + x.amount, 0);
    const names = list.map(x => `・${x.row.display_name} ${yen(x.amount)}円（${x.row.bank ? x.row.bank.account_number_last4 : ''}）${out.results.some(r => String(r.user_id) === String(x.row.user_id) && r.first_time) ? ' ★はじめて' : ''}`).join('\n');
    if (!confirm(`この内容で振込ファイルを作ります。\n\n${names}\n\n${list.length}件・合計 ${yen(total)}円\n\n照合した銀行の記録: ${yen(out.bank_count)}件（受付 ${out.bank_oldest || '—'} 〜 ${out.bank_newest || '—'}）\nこの期間より前と、あとに入れた振込は見ていません。古いコピーなら、キャンセルして貼り直してください。\n\n銀行の確認画面でも、件数と合計が同じか確かめてください。`)) return null;
    return confirmations;
  }

  // ---------- CSV ----------
  async function downloadCsv(list, fileName, path = '/csv') {
    const confirmations = await gate(list);
    if (!confirmations) return null;
    const res = await window.apiFetch(api() + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...toBody(list), lookback: S.lookback, bank_text: S.bankText, confirmations, expected_count: list.length, expected_total: list.reduce((s, x) => s + x.amount, 0) }),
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
    idsOf(list).forEach(id => S.made.add(id));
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
      if (!r) return;
      toast(`CSV を保存しました（${yen(r.count)}件・${yen(r.total)}円）`, 'success');
    });
  }
  function csvEach() {
    return withBusy(async () => {
      const list = selectedList();
      if (!list.length) return;
      // 1 人 1 ファイルの CSV を ZIP 1 つにまとめて保存（ブラウザの「複数ファイルのダウンロード」確認を出さない）
      const r = await downloadCsv(list, `GMO一括振込_${stamp()}_1人1ファイル_${list.length}件.zip`, '/csv-zip');
      if (!r) return;
      toast(`ZIP を保存しました（CSV ${yen(r.count)}ファイル・${yen(r.total)}円）`, 'success');
    });
  }
  function csvOne(uid) {
    return withBusy(async () => {
      const ex = extRowOf(uid);
      if (ex) {
        if (!ex.payable) return;
        const chosen = ex.payments.filter(pm => S.extSel.has(String(pm.id)));
        const payments = chosen.length ? chosen : ex.payments;
        const amount = payments.reduce((s, pm) => s + pm.amount, 0);
        const out = await downloadCsv([{ row: ex, months: [], payments, amount, external: true }], `GMO一括振込_${stamp()}_${safeName(ex.display_name)}.csv`);
        if (!out) return;
        toast(`CSV を保存しました（${yen(out.total)}円）`, 'success');
        return;
      }
      const r = rowOf(uid);
      if (!r || !r.payable) return;
      const set = S.sel.get(String(uid));
      const months = payMonths(r).filter(m => !set || !set.size || set.has(m.key));
      const amount = months.reduce((s, m) => s + m.amount, 0);
      const out = await downloadCsv([{ row: r, months, amount }], `GMO一括振込_${stamp()}_${safeName(r.full_name || r.display_name)}.csv`);
      if (!out) return;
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
      needBank();
      const total = list.reduce((s, x) => s + x.amount, 0);
      const msg = `${list.length}人・合計 ${yen(total)}円 を「支払い済み」として記録します。\n着金日: ${paidDate}\nメモ: ${memo || '（なし）'}\n\n貼り付けた銀行の記録と照合し、全員が合ったときだけ記録します。本人への連絡は送りません。`;
      if (!confirm(msg)) return;
      const body = {
        ...toBody(list), lookback: S.lookback, paid_date: paidDate, memo, bank_text: S.bankText,
        expected_count: list.length, expected_total: total,
      };
      let out;
      try { out = await call('/mark-paid', body); }
      catch (e) {
        if (!e.needsConfirm) throw e;
        if (!confirm(`${e.message}\n\n二重の振込でないことを確かめましたか？\nOK＝このまま記録する ／ キャンセル＝記録しない（余分な予約なら、銀行の画面で取り消してください）`)) return;
        out = await call('/mark-paid', { ...body, accept_cautions: true });
      }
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
      const fwd = out.sent.filter(x => x.forwarded);
      toast(`${out.sent.length - fwd.length}人に送りました` + (out.failed.length ? ` ／ 送れなかった人 ${out.failed.length}人` : ''), out.failed.length ? 'error' : 'success');
      if (fwd.length) alert('本人に届けられず、あなたのマイチャットへ送った人（本人に伝えてください）:\n' + fwd.map(x => x.display_name || '').join('\n'));
      if (out.failed.length) alert('送れなかった人:\n' + out.failed.map(f => `${f.display_name || ''}: ${f.reason}`).join('\n'));
      await load({ keepSelection: true });
      if (typeof window.loadPayoutPage === 'function' && el('page-payout') && el('page-payout').classList.contains('active')) window.loadPayoutPage();
    });
  }

  // ---------- 振込用カナ名義（ADR 060 Stage 3）----------
  function editKana(uid) {
    return withBusy(async () => {
      const r = rowOf(uid);
      if (!r) return;
      const cur = r.transfer_holder_kana || '';
      const v = prompt(`${r.display_name} さんの振込用カナ名義（屋号つき口座は「屋号カナ＋氏名カナ」）。\nあれば CSV の受取人名にこちらを使います。空にすると口座名義に戻ります。`, cur);
      if (v === null) return;
      const out = await apiJson('PUT', `/users/${encodeURIComponent(uid)}/transfer-kana`, { transfer_holder_kana: v });
      toast(out.preview ? `振込用カナ名義を保存しました（CSV では ${out.preview}）` : '振込用カナ名義を消しました（口座名義を使います）', 'success');
      await load({ keepSelection: true });
    });
  }

  async function apiJson(method, path, body) {
    const res = await window.apiFetch(api() + path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || '処理に失敗しました');
    return data;
  }

  // ---------- ④ 外部の支払先・支払予定（ADR 060 Stage 3）----------
  const INV_OPTS = [['none', '請求書なし（まだ）'], ['received', '請求書あり'], ['not_needed', '請求書は不要']];
  function renderExt() {
    const box = el('pp-ext');
    if (!box) return;
    const ext = (S.data && S.data.external) || {};
    if (!ext.available) { box.innerHTML = '<div style="font-size:12px;color:var(--text-muted)">外部の支払先は、DB の準備（migration）が済むと使えます。</div>'; return; }
    const payees = ext.payees || [];
    const ym = { y: Number(todayJst().slice(0, 4)), m: Number(todayJst().slice(5, 7)) };
    const payeeOpts = payees.filter(p => p.is_active !== false).map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');
    const unpaid = extRows().flatMap(r => r.payments.map(pm => ({ ...pm, payee: r.display_name })));
    const recent = (ext.recent || []).map(pm => ({ ...pm, payee: (payees.find(p => p.id === pm.payee_id) || {}).name || '' }));
    const unpaidHtml = unpaid.length ? unpaid.map(pm => `<div style="display:flex;gap:8px;align-items:baseline;font-size:12px;padding:2px 0;flex-wrap:wrap">
        <span>${esc(pm.payee)}</span><span>${esc(pm.title)}</span><span style="color:var(--text-muted)">${pm.year}年${pm.month}月${pm.due_date ? `・期限 ${esc(pm.due_date)}` : ''}・${esc(pm.invoice_status_label || '')}</span>
        <span style="font-variant-numeric:tabular-nums">${yen(pm.amount)}円</span>
        <button class="btn-sm" style="font-size:11px" onclick="window.__ppExt('invoice','${esc(pm.id)}')">請求書の有無</button>
        <button class="btn-sm" style="font-size:11px" onclick="window.__ppExt('paidOne','${esc(pm.id)}')" title="CSV を使わずに払ったとき">手で払った</button>
        <button class="btn-sm" style="font-size:11px" onclick="window.__ppExt('cancel','${esc(pm.id)}')">取り消す</button></div>`).join('')
      : '<div style="font-size:12px;color:var(--text-muted)">未払いの支払予定はありません（未払いのものは上の①の一覧に並びます）</div>';
    const recentHtml = recent.length ? `<details style="margin-top:6px"><summary style="font-size:12px;cursor:pointer">最近の支払済み・取消（${recent.length}件）</summary>${recent.map(pm => `<div style="font-size:12px;padding:2px 0">
        ${pm.status === 'paid' ? '✅' : '✖'} ${esc(pm.payee)} ${esc(pm.title)} ${yen(pm.amount)}円 ${pm.paid_at ? `（着金日 ${esc(new Date(pm.paid_at).toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' }))}）` : ''}${pm.memo ? ` ${esc(pm.memo)}` : ''}
        <button class="btn-sm" style="font-size:11px" onclick="window.__ppExt('reopen','${esc(pm.id)}')">未払いに戻す</button></div>`).join('')}</details>` : '';
    const payeeList = payees.length ? payees.map(p => `<span style="display:inline-flex;gap:4px;align-items:center;font-size:12px;margin:2px 8px 2px 0">
        ${p.is_active === false ? '<s>' : ''}${esc(p.name)}${p.is_active === false ? '</s>' : ''}
        <span style="color:var(--text-muted)">${p.has_bank ? `${esc(p.bank_code || '')}-${esc(p.branch_code || '')} ${esc(p.account_number_last4 || '')}` : '口座なし'}</span>
        <button class="btn-sm" style="font-size:11px" onclick="window.__ppExt('editPayee','${esc(p.id)}')">直す</button></span>`).join('') : '<span style="font-size:12px;color:var(--text-muted)">まだ登録がありません</span>';
    box.innerHTML = `
      <div style="font-size:12px;color:var(--text-muted);margin-bottom:6px;line-height:1.7">請求書を HFS で出さない外注先への支払いを、その月の支払予定として入れておくと①の一覧に並び、CSV・支払い記録にも入ります。口座は任意です（無い相手は CSV に入らないので、銀行の画面で手で振り込んで「手で払った」を押します）。</div>
      <div style="font-size:13px;font-weight:600;margin:6px 0 2px">未払いの支払予定</div>${unpaidHtml}${recentHtml}
      <div style="font-size:13px;font-weight:600;margin:10px 0 2px">支払予定を追加</div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:flex-end;font-size:12px">
        <label>支払先<br><select class="form-input" id="pp-ext-payee" style="width:auto">${payeeOpts || '<option value="">（先に支払先を登録）</option>'}</select></label>
        <label>何月分<br><input type="month" class="form-input" id="pp-ext-ym" style="width:auto" value="${ym.y}-${String(ym.m).padStart(2, '0')}"></label>
        <label style="flex:1;min-width:160px">内容<br><input type="text" class="form-input" id="pp-ext-title" maxlength="200" placeholder="例: 撮影補助 11/12"></label>
        <label>金額（円）<br><input type="number" class="form-input" id="pp-ext-amount" min="1" step="1" style="width:120px"></label>
        <label>支払期限<br><input type="date" class="form-input" id="pp-ext-due" style="width:auto"></label>
        <label>請求書<br><select class="form-input" id="pp-ext-inv" style="width:auto">${INV_OPTS.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select></label>
        <button class="btn-primary" onclick="window.__ppExt('addPayment')" ${payeeOpts ? '' : 'disabled'}>＋ 追加</button>
      </div>
      <div style="font-size:13px;font-weight:600;margin:10px 0 2px">支払先</div>
      <div>${payeeList}</div>
      <button class="btn-sm" style="margin-top:4px" onclick="window.__ppExt('addPayee')">＋ 支払先を登録</button>`;
  }

  function askPayee(p) {
    const cur = p || {};
    const name = prompt('支払先の名前（会社名・屋号・氏名）', cur.name || '');
    if (name === null) return null;
    const kind = confirm('個人ですか？（OK=個人 / キャンセル=事業者）') ? 'individual' : 'business';
    const wantBank = confirm(cur.has_bank ? '口座を入れ直しますか？（キャンセル=今の口座のまま）' : '口座を登録しますか？（あとからでも登録できます）');
    const out = { name, payee_kind: kind };
    if (wantBank) {
      const bank = prompt('銀行コード（4桁）', '') ?? '';
      const branch = prompt('支店コード（3桁）', '') ?? '';
      const type = prompt('科目（普通 / 当座）', '普通') ?? '';
      const num = prompt('口座番号（7桁）', '') ?? '';
      const kana = prompt('受取人名（カナ）', '') ?? '';
      Object.assign(out, { bank_code: bank, branch_code: branch, account_type: type, account_number: num, account_holder_kana: kana });
    }
    return out;
  }

  function extActions(action, id) {
    return withBusy(async () => {
      const ext = (S.data && S.data.external) || {};
      if (action === 'addPayee') {
        const body = askPayee(null);
        if (!body) return;
        await apiJson('POST', '/external/payees', body);
        toast('支払先を登録しました', 'success');
      } else if (action === 'editPayee') {
        const p = (ext.payees || []).find(x => String(x.id) === String(id));
        if (!p) return;
        if (p.is_active !== false && confirm(`${p.name} を「使わない」にしますか？（キャンセル=内容を直す）`)) {
          await apiJson('PATCH', `/external/payees/${id}`, { is_active: false });
        } else {
          const body = askPayee(p);
          if (!body) return;
          if (p.is_active === false) body.is_active = true;
          await apiJson('PATCH', `/external/payees/${id}`, body);
        }
        toast('支払先を更新しました', 'success');
      } else if (action === 'addPayment') {
        const ymv = (el('pp-ext-ym') || {}).value || '';
        await apiJson('POST', '/external/payments', {
          payee_id: (el('pp-ext-payee') || {}).value || '',
          year: ymv.slice(0, 4), month: ymv.slice(5, 7),
          title: (el('pp-ext-title') || {}).value || '',
          amount: Number((el('pp-ext-amount') || {}).value || 0),
          due_date: (el('pp-ext-due') || {}).value || null,
          invoice_status: (el('pp-ext-inv') || {}).value || 'none',
        });
        toast('支払予定を追加しました', 'success');
      } else if (action === 'invoice') {
        const v = prompt('請求書の有無: 1=まだ無い / 2=受け取った / 3=不要', '2');
        const map = { 1: 'none', 2: 'received', 3: 'not_needed' };
        if (!v || !map[v.trim()]) return;
        await apiJson('PATCH', `/external/payments/${id}`, { invoice_status: map[v.trim()] });
      } else if (action === 'paidOne') {
        const d = prompt('着金日（YYYY-MM-DD・土日祝は不可）', '');
        if (!d) return;
        const memo = prompt('受付番号（メモ・任意）', '') || '';
        await apiJson('PATCH', `/external/payments/${id}`, { status: 'paid', paid_date: d.trim(), memo });
        toast('支払済みにしました', 'success');
      } else if (action === 'cancel') {
        if (!confirm('この支払予定を取り消しますか？')) return;
        await apiJson('PATCH', `/external/payments/${id}`, { status: 'cancelled' });
      } else if (action === 'reopen') {
        if (!confirm('未払いに戻しますか？（着金日は消えます）')) return;
        await apiJson('PATCH', `/external/payments/${id}`, { status: 'unpaid' });
      }
      await load({ keepSelection: true });
    });
  }

  function open() {
    if (!can()) { toast('この機能を使う権限がありません', 'error'); return; }
    const body = el('pp-body');
    if (body) body.innerHTML = shell();
    bankInput(); // 開き直したら、銀行の記録も貼り直す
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
  window.__ppBankInput = bankInput;
  window.__ppBankClear = bankClear;
  window.__ppBankCheck = bankCheckOnly;
  window.__ppCsvAll = csvAll;
  window.__ppCsvEach = csvEach;
  window.__ppCsvOne = csvOne;
  window.__ppMarkPaid = markPaid;
  window.__ppNotify = notify;
  window.__ppToggleExt = (id, on) => { if (on) S.extSel.add(String(id)); else S.extSel.delete(String(id)); renderAll(); };
  window.__ppEditKana = editKana;
  window.__ppExt = extActions;
})(window, document);
