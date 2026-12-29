/* 会議の呼び出しを、本人の名前で Chatwork へ送る設定：HFS の中（/office/）だけ。
   つなぐのは本人がボタンを押したときだけ。全体チャットの部屋を決めるのは最高管理者だけ（サーバーでも確かめる） */
(() => {
  const Q = window.officeChat, O = window.__office; if (!Q || !O) return;
  const $ = s => document.querySelector(s), URL_ = id => id ? 'https://www.chatwork.com/#!rid' + id : '';
  const back = new URLSearchParams(location.search).get('chatwork'); if (back) history.replaceState(null, '', location.pathname);
  const SAY = { connected: 'Chatworkとつながりました！ビデオ通話に誘うと、あなたの名前で届きます', denied: 'Chatworkとは、つないでいません', other: 'HFSに登録しているChatworkと、別のアカウントでした。ログインし直してから、もう一度お試しください', off: 'Chatworkとつなぐ準備が、まだできていません', retry: 'つなげませんでした。もう一度お試しください' };
  let d = null;
  const err = t => { $('#cw-err').textContent = t; };
  function paint() {
    const on = d.connected; $('#cw-btn').hidden = !d.ready || !Q.has('ping'); $('#cw-btn').textContent = on ? '💬 Chatwork：つながっています' : '💬 Chatworkとつなぐ';
    $('#cw-lead').textContent = on ? 'ビデオ通話に誘うと、オフィスにいない人へ、あなたの名前で個別に届きます。' : 'つなぐと、ビデオ通話に誘ったとき、オフィスにいない人へ、あなたの名前で個別に届きます。';
    $('#cw-go').hidden = on; $('#cw-off').hidden = !on; $('#cl-cw').textContent = !d.ready ? '' : on ? 'あなたの名前で届きます。' : 'あなたの名前で送るには、「仲間と部屋」の「Chatworkとつなぐ」を押してください。';
    $('#of-cw').hidden = d.room === undefined; if (d.room !== undefined) { $('#of-room').value = URL_(d.room); $('#of-room-s').textContent = d.room ? '個別に送れない人は、この部屋に宛先つきで出します。' : 'いまは出しません（今までどおり、個別にだけ送ります）。'; }
  }
  const read = async () => { d = await Q.api('/chatwork'); paint(); };
  $('#cw-btn').onclick = () => { err(''); $('#list-x').click(); $('#dl-cw').showModal(); };
  $('#cw-go').onclick = () => { location.href = '/oauth/chatwork/start'; };
  $('#cw-off').onclick = async () => { const b = $('#cw-off'); b.disabled = true; err(''); try { await Q.api('/chatwork/off', {}); await read(); $('#dl-cw').close(); O.toast('Chatworkとのつながりを、はずしました'); } catch (e) { err(e.message); } finally { b.disabled = false; } };
  $('#of-cw').onsubmit = async e => {
    e.preventDefault(); const b = $('#of-room-go'); if (b.disabled) return; b.disabled = true; $('#of-err').textContent = '';
    try { const r = await fetch('/api/haruka/office/chatwork/room', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: $('#of-room').value.trim() }) }), x = await r.json().catch(() => ({})); if (!r.ok) throw new Error(x.error || '通信に失敗しました'); d.room = x.room; paint(); O.toast('保存しました'); }
    catch (x) { $('#of-err').textContent = x.message; } finally { b.disabled = false; }
  };
  const wait = setInterval(() => { if (!Q.me()) return; clearInterval(wait); read().catch(() => { /* 読めないときは、ボタンを出さない */ }); }, 500);
  if (back) { const t = setInterval(() => { if (!Q.me() || O.picking()) return; clearInterval(t); O.toast(SAY[back] || SAY.retry); }, 500); }
})();
