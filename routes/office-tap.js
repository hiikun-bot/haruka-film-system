// routes/office-tap.js — 👋 肩をたたく（ADR 077）。となりにいる人へ、とんとんと知らせる
//   席をはずしている（別のタブを見ている）人へは、端末のお知らせも送る。本人が画面にもどったら、たたいた人へ「気づきました」を返す。夜10時〜朝8時は、端末へは送らない。
//   表は無く、サーバーのメモリだけ（在室・会議の呼びかけと同じ）。だれが・いつたたいたかの記録は残さない。
const U = require('../utils/office');
const T = require('../utils/office-talk');
const push = require('../utils/office-push');

const NEAR = 4;                    // となり、とみなす距離
const AGAIN_MS = 3 * 60000;        // 同じ人をもう一度たたけるまで
const KEEP_MS = 30 * 60000;        // もどってこないとき、覚えておく時間
const SHOW_MS = 9000;              // 返事が届かなかったときのため、少しの間はくり返し渡す（画面側で1回にまとめる）

module.exports = (router, { wrap, gate, online, isOnline, watching, isHere, inCall, barred }) => {
  let taps = [];                   // { from, to, at, away, seen }
  const tidy = () => { const now = Date.now(); taps = taps.filter((t) => now - t.at < KEEP_MS && now - (t.seen || now) < AGAIN_MS); };

  router.post('/tap', gate('tap'), wrap(async (req, res, me) => {
    const { to } = req.body; tidy();
    if (!U.isUuid(to) || to === me) return res.status(400).json({ error: '相手が正しくありません' });
    if (!isOnline(me) || !isHere(to)) return res.status(409).json({ error: 'いまは、オフィスにいないようです' });
    const you = online.get(to); const room = T.roomOf(you);
    if (T.far(online.get(me), you) > NEAR || (room && barred(me, room))) return res.status(409).json({ error: 'もう少し近づくと、肩をたたけます' });
    if (['work', 'quiet'].includes(you.st) || inCall(to)) return res.status(409).json({ error: 'いまは、そっとしておきましょう。チャットに書いておくと、あとで読めます' });
    if (taps.some((t) => t.from === me && t.to === to && Date.now() - t.at < AGAIN_MS)) return res.status(429).json({ error: 'さっき、たたいたばかりです。少し待ってみましょう' });
    const away = !watching(to); const night = !U.canAnnounce(Date.now()); const t = { from: me, to, at: Date.now(), away, seen: 0 }; taps.push(t);
    const n = away && !night ? await push.pushTo([to], { title: `👋 ${U.withSan(U.callName(req.user))}が肩をたたいています`, body: 'バーチャルオフィスで、となりにいます', tag: `office-tap-${me}`, url: '/office/' }) : 0;
    res.json({ sent: !away ? 'here' : n ? 'push' : night ? 'night' : 'tab' });
  }));

  const mine = (me) => taps.filter((t) => t.to === me && (!t.seen || Date.now() - t.seen < SHOW_MS));
  return {
    /** 別のタブを見ている・離席中の本人へ。見出しで知らせるだけで、まだ「気づいた」にはしない */
    peek(me) { tidy(); return { taps: mine(me).filter((t) => !t.seen).map((t) => ({ from: t.from, at: t.at })) }; },
    /** 画面を見ている本人へ渡し、たたいた人には「気づきました」を返す（はじめから画面を見ていた人のときは出さない） */
    sync(me) {
      tidy(); if (!watching(me)) return { ...this.peek(me), noticed: [] };   // 離席中は、画面が開いていても「気づいた」にしない
      const got = mine(me); const now = Date.now(); for (const t of got) t.seen = t.seen || now;
      return {
        taps: got.map((t) => ({ from: t.from, at: t.at, late: t.away && t.seen - t.at > 60000 })),
        noticed: taps.filter((t) => t.from === me && t.away && t.seen && now - t.seen < SHOW_MS * 2).map((t) => ({ to: t.to, at: t.at })),
      };
    },
  };
};
