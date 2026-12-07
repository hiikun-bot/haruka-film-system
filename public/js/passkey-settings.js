// public/js/passkey-settings.js
// 🔐 パスキーの登録・一覧・削除の画面と、スマホでの「顔認証でログインしませんか？」のおすすめ（ADR 062）。
// haruka.html から読む。ブラウザ側の処理は /js/passkey.js（HfsPasskey）。
//   openPasskeyModal() … ヘッダーの 🔐 / ドロワーの「🔐 パスキー」から開く
(function () {
  const NUDGE_KEY = 'hfs_passkey_nudge_until';     // 「あとで」を押したら 30 日出さない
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
      + '</div>'
      + '<div class="modal-footer"><button class="btn-primary" id="pk-add" type="button">この端末を登録する</button><button class="btn" type="button" onclick="closeModal(\'modal-passkeys\')">閉じる</button></div>'
      + '</div>';
    document.body.appendChild(el);
    el.querySelector('#pk-add').addEventListener('click', addThisDevice);
    return el;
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
      toast('この端末を登録しました。次から顔認証・指紋でログインできます', 'success');
      localStorage.removeItem(NUDGE_KEY);
      await loadList();
    } catch (e) {
      if (!e.cancelled) toast(e.message || '登録できませんでした', 'error');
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

  window.openPasskeyModal = function () {
    ensureModal();
    if (typeof closeNavDrawer === 'function') { try { closeNavDrawer(); } catch (_) { /* noop */ } }
    if (typeof openModal === 'function') openModal('modal-passkeys'); else document.getElementById('modal-passkeys').classList.add('open');
    loadList();
  };

  // ---- スマホで、まだ登録していない人に 1 回だけおすすめを出す ----
  async function nudge() {
    try {
      if (!window.HfsPasskey || !(await HfsPasskey.platformAvailable())) return;
      if (!window.matchMedia('(max-width: 768px)').matches && !/iPhone|iPad|Android/.test(navigator.userAgent)) return;
      if (Number(localStorage.getItem(NUDGE_KEY) || 0) > Date.now()) return;
      const res = await fetch('/api/haruka/passkeys', { credentials: 'include' });
      if (!res.ok) return;
      const data = await res.json();
      if (data.ready === false || data.rp_ok === false || (data.items || []).length) return;
      const bar = document.createElement('div');
      bar.id = 'pk-nudge';
      bar.setAttribute('role', 'status');
      bar.style.cssText = 'position:fixed;left:12px;right:12px;bottom:calc(12px + env(safe-area-inset-bottom,0px));z-index:9000;display:flex;align-items:center;gap:10px;padding:12px 14px;border-radius:14px;background:#1a1a1a;color:#fff;box-shadow:0 8px 28px rgba(0,0,0,.3);font-size:13px;line-height:1.5';
      bar.innerHTML = '<span style="font-size:20px" aria-hidden="true">🔐</span><span style="flex:1">次から<b>顔認証・指紋だけ</b>でログインできます</span>'
        + '<button type="button" id="pk-nudge-yes" style="border:0;border-radius:999px;padding:8px 14px;background:#4ECDC4;color:#0f3d3a;font-weight:700;font-size:13px">登録する</button>'
        + '<button type="button" id="pk-nudge-no" aria-label="あとで" style="border:0;background:none;color:#fff;opacity:.7;font-size:13px;padding:8px 4px">あとで</button>';
      document.body.appendChild(bar);
      bar.querySelector('#pk-nudge-no').addEventListener('click', () => { localStorage.setItem(NUDGE_KEY, String(Date.now() + 30 * 864e5)); bar.remove(); });
      bar.querySelector('#pk-nudge-yes').addEventListener('click', async () => {
        try {
          await HfsPasskey.register('');
          bar.remove();
          toast('登録しました。次から顔認証・指紋でログインできます', 'success');
        } catch (e) { if (!e.cancelled) toast(e.message || '登録できませんでした', 'error'); }
      });
    } catch (_) { /* おすすめを出さないだけ */ }
  }
  if (document.readyState === 'complete') setTimeout(nudge, 2500); else window.addEventListener('load', () => setTimeout(nudge, 2500));
})();
