// public/js/passkey-settings.js
// 🔐 パスキーの登録・一覧・削除の画面と、スマホでの「顔認証でログインしませんか？」のおすすめ（ADR 062）。
// haruka.html から読む。ブラウザ側の処理は /js/passkey.js（HfsPasskey）。
//   openPasskeyModal() … ヘッダーの 🔐 / ドロワーの「🔐 パスキー」から開く
// 登録の前に HFS アカウントの本人確認（Google かパスワード・10 分以内）が要る。
//   Google で確認 → /auth/google/reauth → /haruka.html?page=passkey&reauth=ok に戻り、この画面を開き直す
(function () {
  const NUDGE_KEY = 'hfs_passkey_nudge_until';     // 「あとで」を押したら 30 日出さない
  const HERE_KEY = 'hfs_passkey_registered_here';  // この端末で登録した（名前を変えてもおすすめを出さない）
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (iso) => { if (!iso) return '—'; try { return new Date(iso).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }); } catch (_) { return '—'; } };
  const toast = (m, t) => { if (typeof showToast === 'function') showToast(m, t); else alert(m); };

  function ensureModal() {
    let el = document.getElementById('modal-passkeys');
    if (el) return el;
    el = document.createElement('div');
    el.className = 'modal-overlay'; el.id = 'modal-passkeys';
    el.innerHTML = '<div class="modal-card" style="max-width:440px">'
      + '<div class="modal-title">🔐 パスキー（顔認証・指紋でログイン）<button class="modal-close" type="button" onclick="closeModal(\'modal-passkeys\')">×</button></div>'
      + '<div class="modal-body">'
      + '<p style="font-size:13px;line-height:1.8;margin:0 0 12px">この端末を登録しておくと、次からログイン画面の「顔認証・指紋でログイン」を押すだけで入れます。パスワードの入力は要りません。</p>'
      + '<div id="pk-list" style="display:flex;flex-direction:column;gap:8px;margin-bottom:12px"></div>'
      + '<div id="pk-msg" style="font-size:12px;color:var(--text-muted);line-height:1.7"></div>'
      + '<div id="pk-reauth" style="display:none;margin-top:12px;padding:12px;border:1px solid var(--border,#e5e5e5);border-radius:10px;background:var(--bg-subtle,#fafafa)">'
      + '<div style="font-weight:600;font-size:13px;margin-bottom:4px">🔐 まず本人確認をお願いします</div>'
      + '<div style="font-size:12px;color:var(--text-muted);line-height:1.7;margin-bottom:10px">別の場所でもログインできる鍵を作るので、登録の前に HFS アカウントの本人確認をします（確認から10分間有効）。</div>'
      + '<button type="button" class="btn-primary" id="pk-reauth-google" style="width:100%;margin-bottom:10px">Google で本人確認</button>'
      + '<div id="pk-reauth-pw-wrap" style="display:flex;gap:6px"><input type="password" class="form-input" id="pk-reauth-pw" autocomplete="current-password" placeholder="またはパスワードを入力" style="flex:1;min-width:0"><button type="button" class="btn" id="pk-reauth-pw-btn">確認</button></div>'
      + '</div>'
      + '</div>'
      + '<div class="modal-footer"><button class="btn-primary" id="pk-add" type="button">この端末を登録する</button><button class="btn" type="button" onclick="closeModal(\'modal-passkeys\')">閉じる</button></div>'
      + '</div>';
    document.body.appendChild(el);
    el.querySelector('#pk-add').addEventListener('click', addThisDevice);
    el.querySelector('#pk-reauth-google').addEventListener('click', () => {
      location.href = '/auth/google/reauth?next=' + encodeURIComponent('/haruka.html?page=passkey');
    });
    el.querySelector('#pk-reauth-pw-btn').addEventListener('click', reauthPassword);
    el.querySelector('#pk-reauth-pw').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) reauthPassword(); });
    return el;
  }

  function showReauth(googleOk) {
    const box = document.getElementById('pk-reauth');
    box.style.display = '';
    document.getElementById('pk-reauth-google').style.display = googleOk === false ? 'none' : '';
    const pw = document.getElementById('pk-reauth-pw');
    pw.placeholder = googleOk === false ? 'パスワードを入力' : 'またはパスワードを入力';
  }

  async function reauthPassword() {
    const pw = document.getElementById('pk-reauth-pw'); const btn = document.getElementById('pk-reauth-pw-btn');
    if (!pw.value) return pw.focus();
    btn.disabled = true;
    try {
      const res = await fetch('/auth/reauth-password', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: pw.value }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { toast(data.error || '本人確認に失敗しました', 'error'); return; }
      pw.value = '';
      document.getElementById('pk-reauth').style.display = 'none';
      toast('本人確認できました。続けて顔認証・指紋で登録します', 'success');
      addThisDevice();
    } finally { btn.disabled = false; }
  }


  async function loadList() {
    const box = document.getElementById('pk-list'); const msg = document.getElementById('pk-msg'); const add = document.getElementById('pk-add');
    box.innerHTML = '<div style="font-size:13px;color:var(--text-muted)">読み込み中…</div>';
    if (!window.HfsPasskey || !HfsPasskey.supported()) {
      add.disabled = true; msg.textContent = 'このブラウザはパスキーに対応していません。スマホの Safari や Chrome で開いてください。';
    }
    try {
      const res = await fetch('/api/haruka/passkeys', { credentials: 'include' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '読み込めませんでした');
      if (data.ready === false) { box.innerHTML = ''; add.disabled = true; msg.textContent = 'パスキーはまだ準備中です。'; return []; }
      const items = data.items || [];
      box.innerHTML = items.length ? items.map((p) => '<div style="display:flex;align-items:center;gap:10px;padding:10px 12px;border:1px solid var(--border,#e5e5e5);border-radius:10px">'
        + '<div style="flex:1;min-width:0"><div style="font-weight:600;font-size:14px">' + esc(p.device_name || '端末') + (p.backed_up ? ' <span style="font-size:11px;color:var(--text-muted)">（ほかの端末にも同期）</span>' : '') + '</div>'
        + '<div style="font-size:11.5px;color:var(--text-muted)">登録 ' + fmt(p.created_at) + '　最後に使用 ' + fmt(p.last_used_at) + '</div></div>'
        + '<button type="button" class="btn" data-del="' + esc(p.id) + '" style="padding:6px 10px;font-size:12px">削除</button></div>').join('')
        : '<div style="font-size:13px;color:var(--text-muted)">まだ登録されていません。</div>';
      box.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', () => removeOne(b.dataset.del)));
      return items;
    } catch (e) {
      box.innerHTML = ''; msg.textContent = e.message || '読み込めませんでした';
      return [];
    }
  }

  async function addThisDevice() {
    const btn = document.getElementById('pk-add');
    btn.disabled = true; const t = btn.textContent; btn.textContent = '登録中…';
    try {
      await HfsPasskey.register('');
      document.getElementById('pk-reauth').style.display = 'none';
      hideNudge();
      toast('この端末を登録しました。次から顔認証・指紋でログインできます', 'success');
      localStorage.removeItem(NUDGE_KEY);
      localStorage.setItem(HERE_KEY, '1');
      await loadList();
    } catch (e) {
      if (e.code === 'reauth_required') showReauth(e.data && e.data.google_reauth_available);
      else if (!e.cancelled) toast(e.message || '登録できませんでした', 'error');
    } finally { btn.disabled = false; btn.textContent = t; }
  }

  async function removeOne(id) {
    if (!confirm('このパスキーを削除しますか？\nこの端末では、顔認証・指紋でのログインができなくなります（端末の側に残った鍵は、端末の設定から消せます）。')) return;
    const res = await fetch('/api/haruka/passkeys/' + encodeURIComponent(id), { method: 'DELETE', credentials: 'include' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return toast(data.error || '削除できませんでした', 'error');
    toast('削除しました', 'success');
    loadList();
  }

  // 登録できたら、画面下のおすすめバーは片付ける（本人確認から戻った直後に出ていたものが残らないように）
  function hideNudge() { const b = document.getElementById('pk-nudge'); if (b) b.remove(); }

  window.openPasskeyModal = function (ret) {
    hideNudge();
    ensureModal();
    document.getElementById('pk-reauth').style.display = 'none';
    if (ret && ret.reauth === 'ok') setTimeout(() => toast('本人確認できました。「この端末を登録する」を押してください', 'success'), 300);
    else if (ret && ret.reauth_error) setTimeout(() => toast(ret.reauth_error === 'email_mismatch' ? 'ログイン中の HFS アカウントと別の Google アカウントでした。同じアカウントを選んでください' : '本人確認に失敗しました（' + ret.reauth_error + '）', 'error'), 300);
    if (typeof closeNavDrawer === 'function') { try { closeNavDrawer(); } catch (_) { /* noop */ } }
    if (typeof openModal === 'function') openModal('modal-passkeys'); else document.getElementById('modal-passkeys').classList.add('open');
    loadList();
  };

  // ---- まだこの端末を登録していない人に 1 回だけおすすめを出す ----
  //   スマホ: パスキーが 1 つも無い人だけ（従来どおり）
  //   パソコン（Touch ID・Windows Hello などがあるもの）: スマホだけ登録していても、このパソコンの OS 名の鍵が無ければ出す。
  //   鍵は端末ごとに別なので、スマホで登録済みでもパソコンでは指紋が使えないため。
  async function nudge() {
    try {
      if (!window.HfsPasskey || !(await HfsPasskey.platformAvailable())) return;
      const ua = navigator.userAgent;
      const isMobile = window.matchMedia('(max-width: 768px)').matches || /iPhone|iPad|Android/.test(ua);
      const pcOs = isMobile ? '' : /Macintosh|Mac OS X/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : '';
      if (!isMobile && !pcOs) return;
      if (!isMobile && localStorage.getItem(HERE_KEY)) return;                    // このパソコンで登録した
      if (Number(localStorage.getItem(NUDGE_KEY) || 0) > Date.now()) return;
      if (/[?&]page=passkey\b/.test(location.search)) return;                    // 登録画面を開いて戻ってきたところ
      const modal = document.getElementById('modal-passkeys');
      if (modal && modal.classList.contains('open')) return;                     // 登録画面を開いている間は出さない
      const res = await fetch('/api/haruka/passkeys', { credentials: 'include' });
      if (!res.ok) return;
      const data = await res.json();
      if (data.ready === false || data.rp_ok === false) return;
      const items = data.items || [];
      if (isMobile ? items.length : items.some((p) => String(p.device_name || '').startsWith(pcOs))) return;
      const m2 = document.getElementById('modal-passkeys');
      if (m2 && m2.classList.contains('open')) return;
      if (document.getElementById('pk-nudge')) return;
      const bar = document.createElement('div');
      bar.id = 'pk-nudge';
      bar.setAttribute('role', 'status');
      bar.style.cssText = 'position:fixed;left:12px;right:12px;max-width:560px;margin:0 auto;bottom:calc(12px + env(safe-area-inset-bottom,0px));z-index:9000;display:flex;align-items:center;gap:10px;padding:12px 14px;border-radius:14px;background:#1a1a1a;color:#fff;box-shadow:0 8px 28px rgba(0,0,0,.3);font-size:13px;line-height:1.5';
      bar.innerHTML = '<span style="font-size:20px" aria-hidden="true">🔐</span><span style="flex:1">' + (isMobile ? '次から<b>顔認証・指紋だけ</b>でログインできます' : '次から<b>このパソコンの指紋</b>（' + (pcOs === 'Mac' ? 'Touch ID' : 'Windows Hello') + '）でログインできます') + '</span>'
        + '<button type="button" id="pk-nudge-yes" style="border:0;border-radius:999px;padding:8px 14px;background:#4ECDC4;color:#0f3d3a;font-weight:700;font-size:13px">登録する</button>'
        + '<button type="button" id="pk-nudge-no" aria-label="あとで" style="border:0;background:none;color:#fff;opacity:.7;font-size:13px;padding:8px 4px">あとで</button>';
      document.body.appendChild(bar);
      bar.querySelector('#pk-nudge-no').addEventListener('click', () => { localStorage.setItem(NUDGE_KEY, String(Date.now() + 30 * 864e5)); bar.remove(); });
      bar.querySelector('#pk-nudge-yes').addEventListener('click', () => {
        bar.remove();
        window.openPasskeyModal();
        setTimeout(addThisDevice, 400);   // 本人確認が要れば、その欄が出る
      });
    } catch (_) { /* おすすめを出さないだけ */ }
  }
  if (document.readyState === 'complete') setTimeout(nudge, 2500); else window.addEventListener('load', () => setTimeout(nudge, 2500));
})();
