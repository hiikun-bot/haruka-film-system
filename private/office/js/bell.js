/* お知らせ：HFS の中（/office/）だけ。はじめから「受け取る」にしておき、入るときに端末の許可をたずねる（ADR 081）。
   端末の許可は、本人が押さないと出せない（ブラウザの決まり）。一度やめた端末には、こちらからは二度と聞かない。 */
(() => {
  const Q = window.officeChat, O = window.__office; if (!Q || !O) return;
  const $ = s => document.querySelector(s), dl = $('#dl-bell'), ask = $('#dl-bell-ask');
  const can = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window, ios = /iPhone|iPad/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const added = !!window.officeHome?.app(), IOS = added ? 'このiPhoneでは、お知らせを受け取れません。iPhoneを新しいiOS（16.4以上）にすると、受け取れます。' : 'iPhoneでお知らせを受け取るには、「仲間と部屋」の下の「📲 ホーム画面に追加」をして、できたアイコンから開いてください。';
  // この端末での選び方：on＝受け取る / off＝やめた / later＝許可を選ばずに閉じた / なし＝まだ聞いていない
  let memo = null; const said = () => { try { return localStorage.getItem('hvo-bell') ?? memo; } catch { return memo; } }, say = v => { memo = v; try { localStorage.setItem('hvo-bell', v); } catch { /* 覚えられなくても動く */ } };
  const reg = () => navigator.serviceWorker.register('/service-worker.js').then(() => navigator.serviceWorker.ready), sub = async () => can ? await (await navigator.serviceWorker.getRegistration('/'))?.pushManager.getSubscription() ?? null : null;
  const bytes = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));

  async function link() { // 許可ずみの端末を、いまログインしている人に付ける
    const old = await sub(), s = old ?? await (await reg()).pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(Q.key()) });
    try { await Q.api('/push', s.toJSON()); } catch (e) { if (!old) await s.unsubscribe(); throw e; } say('on');
  }
  async function start() { // 押した操作の中で呼ぶ（許可の確認を、いちばん先に出す）
    if (!can) return;
    try { const r = await Notification.requestPermission(); if (r !== 'granted') { say('later'); return; } await link(); O.toast('🔔 この端末にお知らせが届くようになりました'); }
    catch (e) { O.toast(e.status ? e.message : 'お知らせを設定できませんでした'); } finally { paint(); }
  }
  async function stop() { const s = await sub(); if (s) { await Q.api('/push/off', { endpoint: s.endpoint }); await s.unsubscribe(); } say('off'); O.toast('この端末のお知らせを止めました'); }

  async function paint() {
    let t, b = '', on = false;
    if (!can) { t = ios ? IOS : 'このブラウザは、お知らせに対応していません。'; b = ios && !added ? '追加のしかたを見る' : ''; }
    else if (Notification.permission === 'denied') t = 'お知らせが止められています。端末の設定で、このサイトの通知を許可してください。';
    else { on = !!await sub().catch(() => null); t = on ? 'この端末にお知らせが届きます。' : 'この端末には、まだ届きません。'; b = on ? 'この端末では止める' : 'お知らせを受け取る'; }
    $('#bl-t').textContent = t; $('#bl-b').hidden = !b; $('#bl-b').textContent = b; $('#bl-b').dataset.on = on ? 1 : ''; $('#bl-try').hidden = !on;
    $('#bl-b').dataset.add = !can && b ? 1 : ''; $('#ch-push-t').textContent = t; $('#ch-push-b').textContent = can && b && !on ? b : 'お知らせの設定'; $('#ch-push-b').dataset.go = can && b && !on ? 'start' : 'set';
  }
  const press = async (b, f) => { if (b.disabled) return; b.disabled = true; try { await f(); } catch (e) { O.toast(e.status ? e.message : 'お知らせを設定できませんでした'); } finally { b.disabled = false; paint(); } };
  $('#bl-b').onclick = () => { if ($('#bl-b').dataset.add) { dl.close(); window.officeHome.open(); } else press($('#bl-b'), $('#bl-b').dataset.on ? stop : start); };
  $('#bl-try button').onclick = () => press($('#bl-try button'), async () => { await Q.api('/push/test', { endpoint: (await sub())?.endpoint }); O.toast('🔔 送りました。数秒で、この端末に届きます'); });
  $('#ch-push-b').onclick = () => press($('#ch-push-b'), $('#ch-push-b').dataset.go === 'start' ? start : show);

  /* ---- 種類ごと：押したその場で保存する ---- */
  function list(d) {
    $('#bl-list').replaceChildren(...d.kinds.map(k => {
      const li = document.createElement('li'), l = document.createElement('label'), i = document.createElement('input'), s = document.createElement('span'), n = document.createElement('small'); i.type = 'checkbox'; i.checked = k.on; i.dataset.k = k.key; n.textContent = k.note; s.append(k.name, n); l.append(i, s); li.append(l);
      i.onchange = async () => { const on = i.checked; i.disabled = true; $('#bl-err').textContent = ''; line = line.then(() => Q.api('/notify', { kind: k.key, on })).catch(e => { i.checked = !on; $('#bl-err').textContent = e.message; }); await line; i.disabled = false; };
      return li;
    }));
  }
  let line = Promise.resolve(); // 続けて押しても、順番に1つずつ保存する
  async function show() { $('#bl-err').textContent = ''; list(await Q.api('/notify')); await paint(); if (!$('#list').hidden) $('#list-x').click(); if (!dl.open) dl.showModal(); }
  $('#bell-btn').hidden = false; $('#bell-btn').onclick = () => press($('#bell-btn'), show); dl.querySelector('[data-close]').onclick = () => dl.close();

  /* ---- はじめの1回 ---- */
  if (!can || Notification.permission === 'denied') { $('#en-bell').checked = false; $('#en-bell-l').hidden = !ios || can; $('#en-bell').hidden = true; if (ios && !can) $('#en-bell-n').textContent = IOS; }
  $('#ba-yes').onclick = () => { ask.close(); start(); }; const no = () => { say('off'); ask.close(); O.toast('あとからは「仲間と部屋」の「お知らせの設定」で変えられます'); }; $('#ba-no').onclick = no; ask.addEventListener('cancel', e => { e.preventDefault(); no(); });
  const quiet = () => Q.entered() && !window.officeGuide?.pending() && !O.picking() && !O.talking() && !document.hidden && !document.querySelector('dialog[open]') && ['#chat', '#tb', '#ring', '#kn', '#list', '#guide', '#tr-up'].every(s => $(s).hidden);
  const boot = setInterval(async () => {
    if (!Q.me()) return; clearInterval(boot); paint(); if (!can) return;
    if (Notification.permission === 'granted') { try { if (await sub() || said() === 'on') await link(); else if (!said()) say('off'); } catch { /* 次に開いたときに付け直す */ } paint(); return; } // 許可ずみで登録が無いのは、前に「止める」を押した端末
    if (Notification.permission !== 'default') return;
    const t = setInterval(() => { if (said()) return clearInterval(t); if (quiet()) { clearInterval(t); ask.showModal(); } }, 1500); // 前から使っている人へ。手があいたところで1回だけ
  }, 400);

  window.officeBell = { paint, first: on => { if (!can || Notification.permission === 'denied') return; if (on) { say('later'); start(); } else say('off'); } };
})();
