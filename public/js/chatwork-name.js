// public/js/chatwork-name.js
// 💬 チェック依頼・修正依頼などを、自分の名前で Chatwork へ送る設定の画面（ADR 087）。haruka.html から読む。
//   openChatworkNameModal() … ヘッダーの 💬 / ドロワーの「💬 Chatworkにつなぐ」/ ?page=chatwork から開く
//   つなぐ → /oauth/chatwork/start?purpose=notify → Chatwork で許可 → /haruka.html?page=chatwork&chatwork=<結果>
(function () {
  const RESULT = {
    connected: ['つながりました！次から、あなたの名前で届きます', 'success'],
    denied: ['つなぐのをやめました。いつでもつなげます', 'info'],
    other: ['HFSに登録してあるChatworkと、別のアカウントでした。Chatworkにログインし直してから、もう一度お試しください', 'error'],
    retry: ['うまくつながりませんでした。もう一度「Chatworkにつなぐ」を押してください', 'error'],
    off: ['いまは準備中です', 'error'],
  };
  const $ = (id) => document.getElementById(id);
  const toast = (m, t) => { if (typeof showToast === 'function') showToast(m, t); else alert(m); };

  function ensureModal() {
    if ($('modal-chatwork-name')) return;
    const el = document.createElement('div');
    el.className = 'modal-overlay'; el.id = 'modal-chatwork-name';
    el.innerHTML = '<div class="modal-card" style="max-width:460px">'
      + '<div class="modal-title">💬 Chatworkにつなぐ<button class="modal-close" type="button" onclick="closeModal(\'modal-chatwork-name\')">×</button></div>'
      + '<div class="modal-body" style="font-size:13px;line-height:1.8">'
      + '<p style="margin:0 0 12px">チェック依頼や修正依頼が、<b>あなたの名前</b>でChatworkに届くようになります。相手の返信も、あなたに届きます。</p>'
      + '<div id="cwn-state" role="status" style="padding:10px 12px;border:1px solid var(--border,#e5e5e5);border-radius:10px;font-weight:600;margin-bottom:12px">読み込み中…</div>'
      + '<ul style="margin:0;padding-left:1.3em;color:var(--text-muted)">'
      + '<li>あなたの名前で送るのは、HFSであなたが操作したときの「チェック依頼」「修正依頼」「クライアントチェックに進みました」だけです。</li>'
      + '<li>Chatworkのメッセージを読む権限は、もらいません。</li>'
      + '<li>あなたが入っていない部屋には、今までどおりシステムから送ります。</li>'
      + '<li>いつでも、この画面でやめられます。</li></ul>'
      + '<div id="cwn-help" style="display:none;margin-top:12px;padding:10px 12px;border-radius:10px;background:var(--surface,#F5FCFC)">'
      + '<b>エラーの画面が出たとき</b>（Error Code 16000 など）<br>'
      + 'Chatworkのログインに時間がかかると、受付の時間が切れて出ることがあります。画面を閉じてここに戻り、もう一度「Chatworkにつなぐ」を押してください。何度も出るときは、パソコンのChromeからお試しください。</div>'
      + '</div>'
      + '<div class="modal-footer"><button class="btn-primary" id="cwn-on" type="button" style="display:none">Chatworkにつなぐ</button><button class="btn" id="cwn-off" type="button" style="display:none">つなぐのをやめる</button><button class="btn" type="button" onclick="closeModal(\'modal-chatwork-name\')">閉じる</button></div>'
      + '</div>';
    document.body.appendChild(el);
    $('cwn-on').addEventListener('click', (e) => {
      // 続けて 2 回押すと、前の受付が無効になる。少しのあいだ押せなくする（戻ってきたら、また押せる）
      const b = e.currentTarget; if (b.disabled) return;
      b.disabled = true; setTimeout(() => { b.disabled = false; }, 5000);
      location.href = '/oauth/chatwork/start?purpose=notify';
    });
    $('cwn-off').addEventListener('click', turnOff);
  }

  async function load() {
    const state = $('cwn-state');
    $('cwn-on').style.display = 'none'; $('cwn-off').style.display = 'none'; $('cwn-help').style.display = 'none';
    try {
      const res = await fetch('/api/haruka/chatwork-name', { credentials: 'include' });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error);
      state.textContent = !d.ready ? 'いまは準備中です' : d.connected ? '✅ つながっています' : 'まだつながっていません';
      if (d.ready && !d.connected) $('cwn-help').style.display = '';
      if (d.ready) $(d.connected ? 'cwn-off' : 'cwn-on').style.display = '';
    } catch (e) { state.textContent = e.message || '読み込めませんでした'; }
  }

  async function turnOff() {
    if (!confirm('つなぐのをやめますか？\n次から、チェック依頼などはシステムの名前で届きます。')) return;
    const res = await fetch('/api/haruka/chatwork-name/off', { method: 'POST', credentials: 'include' }).catch(() => null);
    toast(res?.ok ? 'つなぐのをやめました' : 'やめられませんでした。もう一度お試しください', res?.ok ? 'success' : 'error');
    load();
  }

  window.openChatworkNameModal = function (result) {
    ensureModal();
    if (typeof openModal === 'function') openModal('modal-chatwork-name'); else $('modal-chatwork-name').classList.add('open');
    if (Object.prototype.hasOwnProperty.call(RESULT, result || '')) setTimeout(() => toast(...RESULT[result]), 300);
    load();
  };
})();
