/* 音の区切りと、スピーカーから回り込んだ相手の声の見分け（純関数と小さな状態だけ。画面には触らない） */
(function (root, f) { if (typeof module === 'object' && module.exports) module.exports = f(); else root.MindmapEar = f(); })(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const RATE = 16000, FRAME = 512, MS = FRAME / RATE * 1000;
  const QUIET = 550, MAX = 14000, PRE = 320, MIN = 260;      // 区切りの無音・1回の長さの上限・頭の余白・短すぎる音（ミリ秒）
  const EARLY = 250;                                         // この無音で、先に聞き取りを始めておく（そのまま黙れば、その結果を使う）
  /** 続けて話しているほど、短い息つぎで区切る（長く話しても、途中から枝が出るように） */
  const pause = ms => (ms < 4000 ? QUIET : ms < 6500 ? 320 : ms < 9000 ? 190 : 150);
  /** 1つの音の入口。onCut({ f:[音], from:始まりの番号, voiced, early })。onEarly(g) の返り値が early に入る */
  class Ear {
    constructor(who, onCut, onEarly) { this.who = who; this.onCut = onCut; this.onEarly = onEarly; this.seg = null; this.pre = []; this.floor = 0.004; this.loud = 0; this.level = 0; this.env = new Map(); }
    feed(b, no) {
      let s = 0; for (const v of b) s += v * v;
      const rms = Math.sqrt(s / b.length), hit = rms > Math.max(0.007, this.floor * 3);
      if (!hit) this.floor += (rms - this.floor) * 0.05; else this.floor = Math.min(0.02, this.floor * 1.0008);   // まわりの音に合わせる
      this.level = rms; this.env.set(no, rms); this.env.delete(no - 1200);
      if (!this.seg) {
        this.pre.push(b); if (this.pre.length * MS > PRE) this.pre.shift();
        this.loud = hit ? this.loud + 1 : 0;
        if (this.loud >= 3) { this.seg = { f: this.pre, from: no - this.pre.length + 1, voiced: this.loud, quiet: 0 }; this.pre = []; this.loud = 0; }
        return;
      }
      const g = this.seg; g.f.push(b);
      if (hit) { g.voiced++; g.quiet = 0; if (g.early) { g.early.drop(); g.early = null; } } else g.quiet += MS;
      const wait = this.onEarly ? pause(g.f.length * MS) : QUIET;
      if (this.onEarly && !g.early && g.quiet >= EARLY && g.quiet < wait && g.voiced * MS >= MIN) g.early = this.onEarly(g);
      if (g.quiet >= wait || g.f.length * MS >= MAX) this.cut();
    }
    cut() { const g = this.seg; this.seg = null; this.pre = []; this.loud = 0; if (g && g.voiced * MS >= MIN) this.onCut(g, this); else if (g && g.early) g.early.drop(); }
  }
  /** マイクのひと区切り g が、相手の声（them）の回り込みか。音の大きさの上がり下がりが、少し遅れて同じ形なら回り込み */
  function isEcho(g, mic, them) {
    const n = g.f.length; let best = 0;
    for (let lag = 0; lag <= 14; lag++) {
      let c = 0, sa = 0, sb = 0, aa = 0, bb = 0, ab = 0;
      for (let i = 0; i < n; i++) {
        const x = mic.env.get(g.from + i), y = them.env.get(g.from + i - lag); if (x === undefined || y === undefined) continue;
        const a = Math.sqrt(x), b = Math.sqrt(y); c++; sa += a; sb += b; aa += a * a; bb += b * b; ab += a * b;
      }
      if (c < n * 0.6 || c < 8) continue;
      const d = Math.sqrt((aa - sa * sa / c) * (bb - sb * sb / c)); if (d > 1e-6) best = Math.max(best, (ab - sa * sb / c) / d);
    }
    return best > 0.72;
  }
  /** 短いほうの文の、2文字ずつの並びがどれだけ相手の文に入っているか（0〜1） */
  function alike(a, b) {
    const p = s => s.replace(/[\s、。，．,.！!？?「」…]/g, ''); a = p(a); b = p(b);
    if (a.length < 4 || b.length < 4) return a === b ? 1 : 0;
    let hit = 0; for (let i = 0; i < a.length - 1; i++) if (b.includes(a.slice(i, i + 2))) hit++;
    return hit / (a.length - 1);
  }
  return { RATE, FRAME, MS, Ear, isEcho, alike };
});
