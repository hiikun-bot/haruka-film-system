/* 肩をたたく：となりにいるメンバーに、とんとんと知らせる（ADR 077）。
   席をはずしている人へは、端末のお知らせと、開いているタブの見出しでも知らせる。気づいたら、たたいた人に出る */
(() => {
  const O = window.__office, Q = window.officeChat, b = document.querySelector('#tap-btn'); if (!O || !Q || !b) return;
  const san = id => Q.san(Q.nameOf(id)), seen = new Set(), title = document.title; let to = null, busy = false, blink = 0;
  /* となりにいるときだけ、ボタンを出す。作業中・そっといる・通話中の人には出さない */
  setInterval(() => { to = Q.has('tap') ? O.beside() : null; const on = !to || !['open', 'chat', 'away', 'rest'].includes(O.statusOf(to)) || !document.querySelector('#chat').hidden; if (b.hidden !== on) b.hidden = on; if (to && !busy) { const s = `👋 ${san(to)}の肩をたたく`; if (b.textContent !== s) b.textContent = s; } }, 300);
  b.onclick = async () => {
    const id = to; if (!id || busy) return; busy = b.disabled = true;
    try {
      const { sent } = await Q.api('/tap', { to: id }); O.pat(id);
      O.toast(sent === 'here' ? `👋 とんとん。${san(id)}の画面に届けています` : sent === 'push' ? `👋 ${san(id)}は席をはずしています。お知らせを送りました。気づいたら、ここに出ます` : sent === 'night' ? `👋 ${san(id)}は席をはずしています。夜おそいので、スマホへは送っていません。画面にもどったら伝わります` : `👋 ${san(id)}は席をはずしています。お知らせを受け取る設定がないので、気づくまで時間がかかるかもしれません。急ぎでなければ、チャットもどうぞ`);
    } catch (e) { O.toast(e.message); } finally { busy = b.disabled = false; }
  };
  /* とんとん、と小さく2回。まだ一度も画面を押していないときは、ブラウザの決まりで鳴らない */
  let ac; addEventListener('pointerdown', () => { try { ac ??= new (window.AudioContext || window.webkitAudioContext)(); } catch { /* 音が出せなくても動く */ } }, { once: true });
  function knock() {
    if (!ac || (O.hush() && !O.napping())) return; ac.resume?.().catch(() => { /* 鳴らせないとき */ });
    for (const d of [0, .2]) { const o = ac.createOscillator(), g = ac.createGain(), t = ac.currentTime + .05 + d; o.frequency.setValueAtTime(330, t); o.frequency.exponentialRampToValueAtTime(150, t + .1); g.gain.setValueAtTime(.0001, t); g.gain.exponentialRampToValueAtTime(.16, t + .01); g.gain.exponentialRampToValueAtTime(.0001, t + .15); o.connect(g).connect(ac.destination); o.start(t); o.stop(t + .17); }
  }
  const calm = () => { clearInterval(blink); blink = 0; document.title = title; };
  document.addEventListener('visibilitychange', () => { if (!document.hidden) calm(); });
  window.officeTap = { sync(d) { const off = document.hidden || O.napping(); if (!off && blink) calm(); // d.taps=自分をたたいた人、d.noticed=気づいてくれた人
    for (const t of d.taps ?? []) {
      const k = t.from + t.at; if (seen.has(k + off)) continue; seen.add(k + off); knock();
      if (off) { if (!document.hidden) O.patted(t.from); if (!blink) { let i = 0; const s = `👋 ${san(t.from)}が肩をたたいています`; document.title = s; blink = setInterval(() => { document.title = ++i % 2 ? title : s; }, 1200); } continue; }
      O.patted(t.from); O.toast(`👋 ${san(t.from)}が、肩をとんとんしました${t.late ? '（席をはずしている間）' : ''}`);
    }
    for (const n of d.noticed ?? []) if (!seen.has('n' + n.to + n.at)) { seen.add('n' + n.to + n.at); O.toast(`👀 ${san(n.to)}が気づきました！`); }
  } };
})();
