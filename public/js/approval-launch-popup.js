// ADR 063: HFS を開いた直後、承認のお知らせを画面中央にポップアップで出す。
// - 自分が承認する番のもの（参加申請・単価・請求書・契約）
// - 自分が出した申請の結果（参加申請・単価の承認／見送り）のうち、まだ見ていないもの
// 中身はサーバー GET /api/haruka/approvals/launch-summary が実効ロールで組み立てる。0 件なら何も出さない。
// 出すタイミング: 起動時に 1 回 ＋ 4 時間以上たってからタブに戻ったとき。
// ほかのモーダル（ディープリンクで開いた申請・初回ガイドなど）が開いている間は、閉じるまで待つ。
(function () {
  'use strict';

  const OVERLAY_ID = 'modal-approval-launch';
  const RECHECK_MS = 4 * 60 * 60 * 1000;
  let lastShownAt = 0;
  let busy = false;

  const escHtml = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const apiBase = () => (typeof API !== 'undefined' ? API : '/api/haruka');
  const doFetch = (url, opts) => (typeof apiFetch === 'function' ? apiFetch(url, opts) : fetch(url, Object.assign({ credentials: 'same-origin' }, opts || {})));

  // VIEW AS 中は出さない（管理者が別ロールの画面を確かめているときに割り込まない）
  function isViewAs() {
    try { return typeof previewRole !== 'undefined' && !!previewRole; } catch (_) { return false; }
  }

  function otherModalOpen() {
    if (document.getElementById('modal-first-login-guide')) return true;
    return !!document.querySelector('.modal-overlay.open');
  }

  function fmtJst(iso) {
    if (!iso) return '';
    try {
      return new Date(iso).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    } catch (_) { return ''; }
  }

  function close() {
    const el = document.getElementById(OVERLAY_ID);
    if (el) el.remove();
  }

  async function markRead(ids) {
    const list = (ids || []).filter(Boolean);
    if (!list.length) return;
    try {
      await doFetch('/api/notifications/bulk-read', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: list }),
      });
      if (window.notificationBell && typeof window.notificationBell.refreshUnreadCount === 'function') window.notificationBell.refreshUnreadCount();
    } catch (e) { console.warn('[approval-launch] mark read failed', e); }
  }

  function goPage(name) {
    close();
    try { if (typeof showPage === 'function') showPage(name); } catch (e) { console.warn('[approval-launch] showPage failed', e); }
  }

  // 結果の通知のリンク先を、ページを読み直さずに開く
  async function openLink(link) {
    if (!link) return;
    let url;
    try { url = new URL(link, window.location.origin); } catch (_) { return; }
    const jr = url.searchParams.get('join_request');
    const pj = url.searchParams.get('project');
    try {
      if (jr && typeof openJoinRequestById === 'function') return void openJoinRequestById(jr);
      if (pj && typeof openProjectPricing === 'function') return void (await openProjectPricing(pj));
    } catch (e) { console.warn('[approval-launch] open link failed', e); }
    window.location.href = url.pathname + url.search;
  }

  function render(data) {
    close();
    const todo = data.todo || {};
    const results = Array.isArray(data.results) ? data.results : [];
    const jrs = Array.isArray(todo.join_requests) ? todo.join_requests : [];

    const todoRows = [];
    jrs.forEach((r) => {
      todoRows.push(`
        <div class="al-row">
          <div class="al-main">
            <div class="al-head">🙋 参加申請 <b>${escHtml(r.requester_name || 'メンバー')}</b> さん</div>
            <div class="al-sub">${escHtml(r.client_name)}${r.client_name ? ' / ' : ''}${escHtml(r.project_name)}・${escHtml(fmtJst(r.created_at))}</div>
            ${r.message ? `<div class="al-msg">「${escHtml(r.message)}」</div>` : ''}
          </div>
          <button type="button" class="btn-primary al-btn" data-act="jr" data-id="${escHtml(r.id)}">確認する</button>
        </div>`);
    });
    const countRow = (icon, label, n, act) => (n > 0 ? `
        <div class="al-row">
          <div class="al-main"><div class="al-head">${icon} ${label} <b>${n}件</b></div></div>
          <button type="button" class="btn-primary al-btn" data-act="${act}">開く</button>
        </div>` : '');
    todoRows.push(countRow('💴', '単価の承認待ち', Number(todo.pricing) || 0, 'pricing'));
    todoRows.push(countRow('🧾', '提出された請求書（承認待ち）', Number(todo.invoices) || 0, 'invoices'));
    todoRows.push(countRow('📝', '契約の承認待ち', Number(todo.contracts) || 0, 'contracts'));
    const todoHtml = todoRows.filter(Boolean).join('');

    const resultHtml = results.map((r) => `
        <div class="al-row ${r.ok ? 'al-ok' : 'al-ng'}">
          <div class="al-main">
            <div class="al-head">${escHtml(r.title)}</div>
            ${r.body ? `<div class="al-sub al-pre">${escHtml(String(r.body).replace(/\s*https?:\/\/\S+/g, '').trim())}</div>` : ''}
            <div class="al-sub">${escHtml(fmtJst(r.created_at))}</div>
          </div>
          ${r.link_url ? `<button type="button" class="btn-sm al-btn" data-act="result" data-nid="${escHtml(r.notification_id)}" data-link="${escHtml(r.link_url)}">見る</button>` : ''}
        </div>`).join('');

    const overlay = document.createElement('div');
    overlay.id = OVERLAY_ID;
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-labelledby', 'al-title');
    overlay.innerHTML = `
      <style>
        #${OVERLAY_ID}{position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:10001;display:flex;align-items:center;justify-content:center;padding:16px}
        #${OVERLAY_ID} .al-box{background:#fff;border-radius:14px;max-width:560px;width:100%;max-height:86vh;display:flex;flex-direction:column;box-shadow:0 12px 36px rgba(0,0,0,.22);overflow:hidden}
        #${OVERLAY_ID} .al-top{padding:18px 22px 14px;background:linear-gradient(135deg,#F59E0B,#F97316);color:#fff}
        #${OVERLAY_ID} .al-top h2{margin:0;font-size:18px;font-weight:700}
        #${OVERLAY_ID} .al-top p{margin:6px 0 0;font-size:12.5px;opacity:.95}
        #${OVERLAY_ID} .al-body{padding:6px 22px 4px;overflow:auto}
        #${OVERLAY_ID} .al-sec{font-size:12px;font-weight:700;color:#92400E;margin:14px 0 6px}
        #${OVERLAY_ID} .al-row{display:flex;align-items:center;gap:12px;padding:10px 12px;border:1px solid #F3E2C2;background:#FFFBF3;border-radius:10px;margin-bottom:8px}
        #${OVERLAY_ID} .al-row.al-ok{background:#F0FBF4;border-color:#BFE8CC}
        #${OVERLAY_ID} .al-row.al-ng{background:#FFF5F5;border-color:#F5C2C2}
        #${OVERLAY_ID} .al-main{flex:1;min-width:0}
        #${OVERLAY_ID} .al-head{font-size:14px;color:#1F2937}
        #${OVERLAY_ID} .al-sub{font-size:12px;color:#6B7280;margin-top:2px}
        #${OVERLAY_ID} .al-pre{white-space:pre-wrap}
        #${OVERLAY_ID} .al-msg{font-size:12px;color:#4B5563;margin-top:4px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
        #${OVERLAY_ID} .al-btn{flex-shrink:0;white-space:nowrap}
        #${OVERLAY_ID} .al-foot{display:flex;justify-content:flex-end;gap:8px;padding:12px 22px 18px;border-top:1px solid #F1F1F1}
      </style>
      <div class="al-box">
        <div class="al-top">
          <h2 id="al-title">🔔 確認してほしいことがあります</h2>
          <p>承認の依頼と、あなたの申請の結果です。</p>
        </div>
        <div class="al-body">
          ${todoHtml ? `<div class="al-sec">あなたの承認待ち</div>${todoHtml}` : ''}
          ${resultHtml ? `<div class="al-sec">あなたの申請の結果</div>${resultHtml}` : ''}
        </div>
        <div class="al-foot">
          <button type="button" class="btn" data-act="later">あとで見る</button>
          ${results.length ? '<button type="button" class="btn-primary" data-act="ack">確認しました</button>' : ''}
        </div>
      </div>`;

    const resultIds = results.map((r) => r.notification_id);
    overlay.addEventListener('click', async (ev) => {
      const btn = ev.target.closest('[data-act]');
      if (!btn) return;
      const act = btn.dataset.act;
      if (act === 'later') return close();
      if (act === 'ack') { close(); return markRead(resultIds); }
      if (act === 'jr') { close(); try { openJoinRequestById(btn.dataset.id); } catch (e) { console.warn(e); } return; }
      if (act === 'pricing') return goPage('pricing-approvals');
      if (act === 'invoices') return goPage('invoices');
      if (act === 'contracts') return goPage('contract-admin');
      if (act === 'result') { close(); markRead([btn.dataset.nid]); return openLink(btn.dataset.link); }
    });
    document.body.appendChild(overlay);
    lastShownAt = Date.now();
  }

  async function check() {
    if (busy || isViewAs()) return;
    if (document.getElementById(OVERLAY_ID)) return;
    busy = true;
    try {
      const res = await doFetch(`${apiBase()}/approvals/launch-summary`);
      if (!res.ok) return;
      const data = await res.json().catch(() => null);
      if (!data || !(Number(data.total) > 0)) { lastShownAt = Date.now(); return; }
      // ほかのモーダルが開いている間は待つ（最大 10 分）
      const deadline = Date.now() + 10 * 60 * 1000;
      while (otherModalOpen() && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 1500));
      }
      if (isViewAs()) return;
      render(data);
    } catch (e) {
      console.warn('[approval-launch] check failed', e);
    } finally {
      busy = false;
    }
  }

  // 起動処理（haruka.html の初期化）から呼ぶ
  window.showApprovalLaunchPopup = function () { setTimeout(check, 1200); };

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || !lastShownAt) return;
    if (Date.now() - lastShownAt >= RECHECK_MS) check();
  });
})();
