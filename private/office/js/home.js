/* 📲 ホーム画面に追加：スマホのブラウザで開いていて、まだ追加していない人にだけボタンを出す（ADR 093）
   Android は1回押すだけ（端末の確認が出る）。iPhone はページから追加できない決まりなので、手順を見せる。
   iPhone の Safari からは追加ずみか分からないので、アイコンから開いたときにサーバーへ残し、それを見て消す。 */
(() => {
  const Q = window.officeChat, O = window.__office; if (!Q || !O) return;
  const $ = s => document.querySelector(s), ua = navigator.userAgent, tip = $('#home-tip'), btn = $('#home-btn'), dl = $('#dl-home');
  const os = /Android/.test(ua) ? 'android' : /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1) ? 'ios' : '';
  const app = () => matchMedia('(display-mode:standalone)').matches || navigator.standalone === true;
  const inside = os === 'ios' ? !/Safari\//.test(ua) || /\bLine\//.test(ua) : /; wv\)|\bLine\//.test(ua); // LINE などのアプリの中の画面。ここからは追加できない
  window.officeHome = { os, app, open: () => add() }; if (!os) return;

  const KEY = 'hvo-home-later', DAY = 864e5, rested = () => { try { return Date.now() - (Number(localStorage.getItem(KEY)) || 0) < 30 * DAY; } catch { return false; } };
  const show = on => { btn.hidden = !on; tip.hidden = !on || rested(); };
  const mark = () => Q.api('/home', { os }).catch(() => { /* 次に開いたときに残す */ });

  async function add() {
    const e = window.hvoInstall;
    if (e) { // 端末の確認は、押した操作の中で1回だけ出せる
      window.hvoInstall = null; e.prompt(); const { outcome } = await e.userChoice;
      if (outcome === 'accepted') { show(false); O.toast('📲 ホーム画面に追加しました。次からは、アイコンから開けます'); } else later();
      return;
    }
    if (!$('#list').hidden) $('#list-x').click(); for (const k of ['ios', 'android', 'in']) $('#hm-' + k).hidden = k !== (inside ? 'in' : os); $('#hm-app').textContent = os === 'ios' ? 'Safari' : 'Chrome'; $('#hm-bell').hidden = inside; if (!dl.open) dl.showModal();
  }
  function later() { try { localStorage.setItem(KEY, Date.now()); } catch { /* 覚えられなくても動く */ } tip.hidden = true; }
  btn.onclick = $('#ht-go').onclick = add; $('#ht-x').onclick = () => { later(); O.toast('あとからは「仲間と部屋」の「ホーム画面に追加」でできます'); };
  dl.querySelector('[data-close]').onclick = () => dl.close();
  $('#hm-copy').onclick = async () => { try { await navigator.clipboard.writeText(location.origin + '/office/'); O.toast('URLをコピーしました'); } catch { O.toast('コピーできませんでした。URLの欄を長押ししてください'); } };

  addEventListener('appinstalled', () => { window.hvoInstall = null; show(false); mark(); });
  const boot = setInterval(async () => {
    if (!Q.me() || !Q.entered()) return; clearInterval(boot);
    if (app()) return void mark();
    if (window.hvoInstall) return show(true); // 端末が「まだ追加していない」と教えてくれた
    try { if ((await navigator.getInstalledRelatedApps?.())?.length || (await Q.api('/home?os=' + os)).added) return; } catch { return; } // 分からないときは、出さない
    show(true);
  }, 700);
  addEventListener('hvo-install', () => { if (Q.entered() && !app()) show(true); });
})();
