/* ギルドの音楽：クエストボードを開いているあいだだけ流す。曲はこのオフィスのためのオリジナル（音のファイルは無く、その場で演奏する）。
   数字は [音の高さ, 長さ（8分音符いくつ分）]。0 は休み。8分の6拍子・ニ短調ふう（ドリア旋法） */
window.guildTune = (() => {
  const STEP = .222, BAR = 6, VOL = .34, KEY = 'hvo-guild-tune';
  const CH = { Dm: [38, 45, 50, 53, 57], C: [36, 43, 48, 52, 55], Am: [33, 45, 48, 52, 57], F: [41, 45, 48, 53, 57], G: [43, 47, 50, 55, 59] };
  const BARS = 'Dm C Dm Am Dm C Am Dm F C G Dm F C Am Dm'.split(' ');
  const SONG = [[74, 2], [76, 1], [77, 2], [76, 1], [74, 2], [72, 1], [67, 3], [69, 2], [72, 1], [74, 2], [76, 1], [72, 3], [69, 3], [74, 2], [76, 1], [77, 2], [79, 1], [79, 2], [76, 1], [72, 3], [76, 2], [74, 1], [72, 2], [69, 1], [74, 5], [0, 1],
    [81, 3], [77, 2], [79, 1], [79, 2], [76, 1], [72, 3], [79, 2], [76, 1], [74, 3], [77, 2], [76, 1], [74, 3], [77, 2], [79, 1], [81, 3], [79, 2], [76, 1], [79, 3], [76, 2], [74, 1], [72, 2], [72, 1], [74, 5], [0, 1]];
  const LEN = BARS.length * BAR, at = new Map(); let p = 0; for (const [n, d] of SONG) { if (n) at.set(p, [n, d]); p += d; }
  const AC = window.AudioContext || window.webkitAudioContext, hz = n => 440 * 2 ** ((n - 69) / 12); let ac, out, room, timer, next = 0, step = 0, open = false, off = 0; const cache = new Map();
  let on = true; try { on = localStorage.getItem(KEY) !== '0'; } catch { /* 覚えられなければ、流す */ }

  function setup() {
    ac = new AC(); out = ac.createGain(); out.gain.value = 0; out.connect(ac.destination); room = ac.createGain(); room.gain.value = .22;
    const n = ac.sampleRate * 1.6 | 0, b = ac.createBuffer(2, n, ac.sampleRate); for (let c = 0; c < 2; c++) { const d = b.getChannelData(c); for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / n) ** 3; } // 石造りの広間の響き
    const v = ac.createConvolver(); v.buffer = b; room.connect(v); v.connect(out);
  }
  function string(n) { // リュートの音：はじいた弦のふるえを計算する
    if (cache.has(n)) return cache.get(n); const r = ac.sampleRate, N = Math.round(r / hz(n)), len = r * 1.8 | 0, b = ac.createBuffer(1, len, r), d = b.getChannelData(0); let q = 0;
    for (let i = 0; i < N; i++) q = d[i] = q * .55 + (Math.random() * 2 - 1) * .45; for (let i = N; i < len; i++) d[i] = (d[i - N] + d[Math.max(0, i - N - 1)]) * .4982; for (let i = 0; i < 2000; i++) d[len - 1 - i] *= i / 2000; cache.set(n, b); return b;
  }
  const wire = (g, wet) => { g.connect(out); if (wet) g.connect(room); };
  function pluck(n, t, v) { const s = ac.createBufferSource(), g = ac.createGain(); s.buffer = string(n); g.gain.value = v; s.connect(g); wire(g, true); s.start(t); }
  function flute(n, t, d) {
    const o = ac.createOscillator(), w = ac.createOscillator(), wg = ac.createGain(), f = ac.createBiquadFilter(), g = ac.createGain(), end = t + d * .94; o.type = 'triangle'; o.frequency.value = hz(n); w.frequency.value = 5.2; wg.gain.setValueAtTime(0, t); wg.gain.linearRampToValueAtTime(hz(n) * .006, t + .35);
    f.type = 'lowpass'; f.frequency.value = 2400; g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(.17, t + .06); g.gain.setValueAtTime(.15, Math.max(t + .07, end - .07)); g.gain.linearRampToValueAtTime(0, end); w.connect(wg); wg.connect(o.frequency); o.connect(f); f.connect(g); wire(g, true); o.start(t); w.start(t); o.stop(end + .02); w.stop(end + .02);
  }
  function drum(t, v) { const o = ac.createOscillator(), g = ac.createGain(); o.frequency.setValueAtTime(130, t); o.frequency.exponentialRampToValueAtTime(62, t + .12); g.gain.setValueAtTime(v, t); g.gain.exponentialRampToValueAtTime(.001, t + .24); o.connect(g); wire(g); o.start(t); o.stop(t + .26); }
  function beat(k, t) {
    const pass = k / LEN | 0, i = k % LEN, c = CH[BARS[i / BAR | 0]], j = i % BAR, m = at.get(i); // 1周目は笛、2周目はリュートの独奏、3周目は両方
    pluck(c[[0, 2, 3, 1, 4, 3][j]] + (j ? 12 : 0), t, j ? .2 : .42); if (!j) pluck(c[0] + 12, t + .012, .16); if (pass !== 1 && (j === 0 || j === 3)) drum(t, j ? .13 : .24); if (pass === 2 && j === 5) drum(t, .07);
    if (m) { if (pass !== 1) flute(m[0], t, m[1] * STEP); if (pass) pluck(m[0], t + .01, pass === 1 ? .42 : .2); }
  }
  function pump() { if (ac.state !== 'running') return; if (next < ac.currentTime) next = ac.currentTime + .08; while (next < ac.currentTime + .7) { beat(step, next); next += STEP; step = (step + 1) % (LEN * 3); } }
  const fade = (v, s) => { const g = out.gain, t = ac.currentTime; g.cancelScheduledValues(t); g.setValueAtTime(g.value, t); g.linearRampToValueAtTime(v, t + s); };
  function sync() {
    const go = open && on && !document.hidden;
    if (go) { if (!AC) return; if (!ac) setup(); clearTimeout(off); off = 0; ac.resume().catch(() => { /* 次に押したときに鳴る */ }); if (!timer) { if (step % BAR) step -= step % BAR; next = 0; fade(VOL, 1.2); pump(); timer = setInterval(pump, 150); } }
    else if (timer) { clearInterval(timer); timer = 0; fade(0, .5); off = setTimeout(() => ac.suspend(), 700); }
  }
  document.addEventListener('visibilitychange', sync);
  return {
    wake() { if (!on || !AC) return; if (!ac) setup(); ac.resume().catch(() => { /* 次に押したときに鳴る */ }); }, // スマホは、押した瞬間にしか音を出せるようにならない
    show(v) { open = v; if (v) step = 0; sync(); }, sync, on: () => on,
    set(v) { on = v; try { localStorage.setItem(KEY, v ? '1' : '0'); } catch { /* この画面のあいだだけ */ } sync(); },
    state: () => ({ playing: !!timer && ac.state === 'running', ctx: ac?.state, level: out?.gain.value }), ear: () => { const a = ac.createAnalyser(); a.fftSize = 32768; out.connect(a); return () => { const d = new Float32Array(a.fftSize); a.getFloatTimeDomainData(d); return Math.max(...d.map(Math.abs)); }; },
  };
})();
