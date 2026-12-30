/* 呼ばれたら、ブラウザのタブで知らせる（ADR 089）。別のタブを見ているあいだに、ビデオ通話のお誘い・ノック・個別チャット・肩たたきが来たら、
   タブの題名を点滅させ、アイコンに赤い丸（件数）をつけ、小さく鳴らす。オフィスの画面にもどったら、元にもどす */
(() => {
  const O = window.__office, Q = window.officeChat; if (!O || !Q) return;
  const title = document.title, ICON = '/icon-192.png', seen = new Set(); let list = [], taps = [], timer = 0, drawn = 0;
  const link = document.head.appendChild(Object.assign(document.createElement('link'), { rel: 'icon', type: 'image/png', href: ICON })), img = new Image(); img.src = ICON;
  const TEXT = { call: n => `📞 ${n}が呼んでいます`, book: () => '📅 会議の時間です', knock: n => `🚪 ${n}がノックしています`, dm: n => `💬 ${n}からメッセージ`, tap: n => `👋 ${n}が肩をたたいています` };
  function icon(n) { // n＝件数。0なら元の絵
    if (n === drawn) return; drawn = n; if (!n) { link.href = ICON; return; }
    const c = document.createElement('canvas'), g = c.getContext('2d'); c.width = c.height = 64; if (img.complete && img.naturalWidth) g.drawImage(img, 0, 0, 64, 64);
    g.fillStyle = '#fff'; g.beginPath(); g.arc(43, 21, 21, 0, 7); g.fill(); g.fillStyle = '#e02020'; g.beginPath(); g.arc(43, 21, 18, 0, 7); g.fill();
    g.fillStyle = '#fff'; g.font = '800 27px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(n > 9 ? '9+' : n, 43, 22); link.href = c.toDataURL('image/png');
  }
  /* 音：呼び出しは「ピンポーン」を3回、チャットは1回。まだ一度も画面を押していないときは、ブラウザの決まりで鳴らない */
  let ac; addEventListener('pointerdown', () => { try { ac ??= new (window.AudioContext || window.webkitAudioContext)(); } catch { /* 音が出せなくても動く */ } }, { once: true });
  function chime(times) {
    if (!ac || O.hush()) return; ac.resume?.().catch(() => { /* 鳴らせないとき */ });
    for (let k = 0; k < times; k++) for (const [d, f] of [[0, 784], [.28, 622]]) { const o = ac.createOscillator(), g = ac.createGain(), t = ac.currentTime + .05 + k * 1.5 + d; o.frequency.value = f; g.gain.setValueAtTime(.0001, t); g.gain.exponentialRampToValueAtTime(.14, t + .02); g.gain.exponentialRampToValueAtTime(.0001, t + .8); o.connect(g).connect(ac.destination); o.start(t); o.stop(t + .85); }
  }
  const items = () => [...list, ...taps];
  function draw() {
    const a = items(); if (!a.length) return calm(); icon(a.length); if (timer) return;
    let i = 0; const step = () => { const b = items(), x = b[(i >> 1) % b.length]; document.title = i++ % 2 ? `(${b.length}) ${title}` : TEXT[x.kind](Q.san(Q.nameOf(x.from))); }; step(); timer = setInterval(step, 1200);
  }
  function calm() { clearInterval(timer); timer = 0; list = []; taps = []; document.title = title; icon(0); }
  /* もどってきたら、画面に残っている呼び出しのお知らせも片づける */
  const sweep = async () => { try { const r = await navigator.serviceWorker?.getRegistration('/'); for (const n of await r?.getNotifications?.() ?? []) if (/^office-(call|knock|tap|test)/.test(n.tag)) n.close(); } catch { /* 片づけられなくても動く */ } };
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) { calm(); sweep(); return; }
    if (Q.entered()) navigator.sendBeacon('/api/haruka/office/hide', new Blob(['{}'], { type: 'application/json' })); // 画面を閉じた直後の呼び出しも、端末へ届くように
  });
  window.officeAlert = { calm, on: () => !!timer,
    tap(from) { if (!taps.some(x => x.from === from)) taps.push({ kind: 'tap', from }); draw(); },
    sync(d) { // 別のタブを見ているあいだだけ、d.alerts が来る
      if (!document.hidden || !d.alerts) return; list = d.alerts.filter(x => TEXT[x.kind]);
      const fresh = list.filter(x => { const k = x.kind + x.from + x.at; return !seen.has(k) && seen.add(k); }); draw();
      if (fresh.length) chime(fresh.some(x => x.kind !== 'dm') ? 3 : 1);
    } };
})();
