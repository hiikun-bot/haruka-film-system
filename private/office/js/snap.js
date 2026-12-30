/* 📸 写真をとる：いまの景色をとめて、なぞった範囲を切りとり、本人が確かめてから HFS の「つぶやき」へ。
   写るのは、オフィスの景色とキャラと名前だけ（吹き出し・チャット・ボタンは写さない）。HFS の中（/office/）だけ */
(() => {
  const Q = window.officeChat, O = window.__office, X = O?.stage, btn = document.querySelector('#snap-btn'); if (!Q || !X || !btn) return;
  const $ = s => document.querySelector(s), cam = $('#dl-cam'), sheet = $('#dl-snap'), area = $('#sn-box'), calm = matchMedia('(prefers-reduced-motion:reduce)').matches, MAX = 1600;
  let shot = null, photo = null, box = null, from = null, busy = false, ac = null, url = '';

  setInterval(() => { btn.hidden = !Q.me() || !Q.has('snap') || O.picking(); }, 500);
  /** 景色に、画面に出ている名前だけを書き足す */
  function freeze() {
    const c = X.shoot(), g = c.getContext('2d'), k = c.width / innerWidth; g.textAlign = 'center'; g.textBaseline = 'middle';
    for (const b of document.querySelectorAll('.tag > b')) {
      const r = b.getBoundingClientRect(), s = getComputedStyle(b); if (!r.width || r.right < 0 || r.left > innerWidth || r.bottom < 0 || r.top > innerHeight || !b.checkVisibility?.({ opacityProperty: true, visibilityProperty: true })) continue;
      g.fillStyle = s.backgroundColor; g.beginPath(); g.roundRect(r.left * k, r.top * k, r.width * k, r.height * k, r.height * k / 2); g.fill(); g.fillStyle = s.color; g.font = `${s.fontWeight} ${parseFloat(s.fontSize) * k}px ${s.fontFamily}`; g.fillText(b.firstChild?.textContent ?? '', (r.left + r.width / 2) * k, (r.top + r.height / 2) * k);
    } return c;
  }
  function paint() {
    const ok = !!box && box.w >= 40 && box.h >= 40; area.hidden = !box; if (box) Object.assign(area.style, { left: box.x + 'px', top: box.y + 'px', width: box.w + 'px', height: box.h + 'px' }); cam.classList.toggle('has', !!box);
    $('#sn-go').hidden = !ok; $('#sn-tip').textContent = ok ? 'なぞり直すこともできます' : 'とりたいところを、指やマウスでなぞってください';
  }
  function open() {
    if (cam.open) return; window.officeTalk?.close(); shot = freeze(); $('#sn-pic').src = shot.toDataURL('image/jpeg', .9); box = from = null; paint(); if (sheet.open) sheet.close(); cam.showModal();
  }
  btn.onclick = open; $('#sn-again').onclick = open;

  /* ---- なぞって、範囲をえらぶ ---- */
  const at = e => [Math.max(0, Math.min(innerWidth, e.clientX)), Math.max(0, Math.min(innerHeight, e.clientY))];
  cam.addEventListener('pointerdown', e => { if (busy || e.target.closest('button') || !e.isPrimary) return; e.preventDefault(); from = at(e); try { cam.setPointerCapture(e.pointerId); } catch { /* つかめなくても、なぞれる */ } });
  cam.addEventListener('pointermove', e => { if (!from || !e.isPrimary) return; const [x, y] = at(e); box = { x: Math.min(x, from[0]), y: Math.min(y, from[1]), w: Math.abs(x - from[0]), h: Math.abs(y - from[1]) }; paint(); });
  const end = () => { if (!from) return; from = null; if (box && (box.w < 40 || box.h < 40)) box = null; paint(); }; cam.addEventListener('pointerup', end); cam.addEventListener('pointercancel', end);
  addEventListener('resize', () => { if (cam.open && !busy) cam.close(); }); // 向きを変えると範囲がずれるので、とり直してもらう
  cam.addEventListener('cancel', e => { if (busy) e.preventDefault(); });

  /* ---- パシャッ ---- */
  function click() { // 音：カシャ（短い雑音を2つ）
    try {
      ac ??= new (window.AudioContext || window.webkitAudioContext)(); ac.resume(); const t = ac.currentTime + .02;
      for (const [d, len, hz, v] of [[0, .035, 3200, .3], [.11, .07, 1700, .22]]) { const n = Math.floor(ac.sampleRate * len), b = ac.createBuffer(1, n, ac.sampleRate), a = b.getChannelData(0); for (let i = 0; i < n; i++) a[i] = (Math.random() * 2 - 1) * (1 - i / n) ** 3; const s = ac.createBufferSource(), f = ac.createBiquadFilter(), g = ac.createGain(); s.buffer = b; f.type = 'bandpass'; f.frequency.value = hz; f.Q.value = .8; g.gain.value = v; s.connect(f).connect(g).connect(ac.destination); s.start(t + d); }
    } catch { /* 音が出せなくても、写真はとれる */ }
  }
  async function take(b) {
    if (busy) return; busy = true;
    try {
      const k = shot.width / innerWidth, w = b.w * k, h = b.h * k, q = Math.min(1, MAX / Math.max(w, h)); photo = document.createElement('canvas'); photo.width = Math.round(w * q); photo.height = Math.round(h * q); photo.getContext('2d').drawImage(shot, b.x * k, b.y * k, w, h, 0, 0, photo.width, photo.height);
      click(); if (!calm) { Object.assign($('#sn-eye').style, { left: b.x + 'px', top: b.y + 'px', width: b.w + 'px', height: b.h + 'px' }); $('#sn-eye').style.setProperty('--d', Math.hypot(b.w, b.h) + 'px'); cam.classList.add('snap'); await new Promise(r => setTimeout(r, 620)); }
      const z = window.officeTalk?.zoneAt(...O.pos()), room = window.officeTalk?.rooms()[z]; $('#sp-img').src = photo.toDataURL('image/jpeg', .88); $('#sp-in').value = `${room && !room.cap ? room.name : 'バーチャルオフィス'}で、1枚とりました📸\n\n#オフィスの1枚`; $('#sp-err').textContent = ''; cam.close(); sheet.showModal(); sheet.scrollTop = 0;
    } finally { busy = false; cam.classList.remove('snap'); }
  }
  $('#sn-go').onclick = () => take(box); $('#sn-all').onclick = () => take({ x: 0, y: 0, w: innerWidth, h: innerHeight });

  /* ---- つぶやきへ・端末に保存 ---- */
  const jpg = () => new Promise(r => photo.toBlob(r, 'image/jpeg', .88));
  $('#dl-snap form').onsubmit = async e => {
    e.preventDefault(); const go = $('#sp-go'), text = $('#sp-in').value.trim(); if (go.disabled || !text) return; go.disabled = true; $('#sp-err').textContent = '';
    try {
      const f = new FormData(); f.append('body', `${text}\n${location.origin}/office/`); f.append('images', await jpg(), 'office.jpg');
      const r = await fetch('/api/haruka/tweets', { method: 'POST', body: f }), d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || '投稿できませんでした。もう一度お試しください'); sheet.close(); O.toast('📸 つぶやきに投稿しました！');
    } catch (x) { $('#sp-err').textContent = x.message; } finally { go.disabled = false; }
  };
  $('#sp-save').onclick = async () => {
    const b = await jpg(), file = new File([b], 'haruka-office.jpg', { type: 'image/jpeg' });
    if (matchMedia('(pointer:coarse)').matches && navigator.canShare?.({ files: [file] })) { try { await navigator.share({ files: [file] }); } catch { /* やめただけ */ } return; } // スマホは「画像を保存」が選べる画面を出す
    URL.revokeObjectURL(url); url = URL.createObjectURL(b); const a = document.createElement('a'); a.href = url; a.download = file.name; a.click();
  };
  window.officeSnap = { open };
})();
