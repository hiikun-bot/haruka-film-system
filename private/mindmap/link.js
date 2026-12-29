/* 🧠 会議で使うマップを1枚選んで、本人のMacの会議用マップへ鍵を渡す（ADR 070 の追記）。
   鍵を渡す先は、このMacの中（localhost:3479）だけ。ほかのサイトから開かれても、鍵は届かない */
(function () {
  'use strict';
  const TO = 'http://localhost:3479', API = '/api/haruka/mindmaps', $ = id => document.getElementById(id);
  const say = t => { $('msg').textContent = t; };
  const get = async (path, method) => {
    const r = await fetch(API + path, { method: method || 'GET' }), j = await r.json().catch(() => ({}));
    if (r.status === 401) { location.href = '/login.html?next=' + encodeURIComponent('/mindmap/?link=1'); throw new Error('ログインが必要です'); }
    if (!r.ok) throw new Error(j.error || 'うまくいきませんでした');
    return j;
  };
  const when = iso => new Date(iso).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  if (!window.opener) { $('q').hidden = true; return say('この画面は、HARUKA TALK の「マップ」から開いてください。ログインし直したあとは、いったん閉じて、もう一度「HFSのマップを開く」を押してください。'); }
  let maps = [], busy = false;
  async function pick(m) {
    if (busy) return; busy = true; say('つないでいます');
    try {
      const { key } = await get(`/${m.id}/link`, 'POST');
      window.opener.postMessage({ hfs: 'link', id: m.id, key }, TO);
      say(`「${m.title}」をつなぎました。この窓は閉じます`); setTimeout(() => window.close(), 600);
    } catch (e) { busy = false; say(e.message); }
  }
  function draw() {
    const q = $('q').value.trim().toLowerCase(), hit = maps.filter(m => m.title.toLowerCase().includes(q));
    $('rows').replaceChildren(...hit.map(m => {
      const b = document.createElement('button'), t = document.createElement('b'), s = document.createElement('span');
      t.textContent = m.title; s.textContent = `最後の更新 ${when(m.updated_at)}`; b.append(t, s); b.onclick = () => pick(m); return b;
    }));
    if (!hit.length) $('rows').textContent = maps.length ? '見つかりませんでした' : 'まだマップがありません';
  }
  $('q').oninput = draw;
  get('/').then(r => { maps = r.mine.filter(m => !m.is_template); draw(); $('q').focus(); }, e => say(e.message));
})();
