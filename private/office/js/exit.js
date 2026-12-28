/* オフィスを出る・ログアウト：HFS の中（/office/）だけ */
(() => {
  const Q = window.officeChat, O = window.__office; if (!Q || !O) return;
  const $ = s => document.querySelector(s), dl = $('#dl-exit'), b = $('#exit-btn'); b.hidden = false;
  b.onclick = () => { $('#ex-err').textContent = ''; $('#list-x').click(); dl.showModal(); };
  $('#ex-home').onclick = () => { location.href = '/haruka.html'; };
  $('#ex-out').onclick = async () => {
    const o = $('#ex-out'); if (o.disabled) return; o.disabled = true; $('#ex-err').textContent = '';
    try { // 先に席を立つ（ログアウトしたあとでは、サーバーに伝えられない）
      await Q.api('/leave', {}).catch(() => { /* 席は、しばらくすると自動で消える */ });
      const r = await fetch('/auth/logout', { method: 'POST', credentials: 'include' }); if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'ログアウトできませんでした。少し待ってから、もう一度お試しください');
      location.href = '/login.html';
    } catch (e) { $('#ex-err').textContent = e instanceof TypeError ? '通信できませんでした。もう一度お試しください' : e.message; o.disabled = false; }
  };
})();
