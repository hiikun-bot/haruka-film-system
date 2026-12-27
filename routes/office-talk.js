// routes/office-talk.js — 🏢 近くで話す（吹き出し）と部屋のロック（ADR 067）。routes/office.js から組み込む
//   POST /lock … {zone, on} いる部屋にロックをかける／外す
// 言葉は個別チャットと同じ表に、ふたりのやりとりとして残る。まわりの人へは、送った瞬間に近くにいた人だけに、
// サーバーのメモリから 10 秒だけ渡す（あとから来た人・離れた人・ロックの外の人には、言葉を渡さない）。
const T = require('../utils/office-talk');

const talks = [];            // {id, from, to, body, at, see: Map(user_id → 言葉まで見えるか)}
const locks = new Map();     // zone → Map(中の人の user_id → 最後に中にいた時刻)

module.exports = function officeTalk(router, { wrap, online, isOnline, called }) {
  const lockAt = (p) => { const z = T.roomOf(p); return z && locks.get(z); };

  /** 位置が届くたびに、出た人を外し、だれもいなくなった部屋のロックを外す */
  function tidy(me) {
    const now = Date.now();
    for (const [zone, inside] of locks) {
      if (T.inRoom(zone, online.get(me))) { if (inside.has(me) || called(me, zone)) inside.set(me, now); } else inside.delete(me);
      for (const [id, at] of inside) if (now - at > T.LOCK_MS) inside.delete(id);
      if (!inside.size) locks.delete(zone);
    }
    while (talks.length && now - talks[0].at > T.SHOW_MS) talks.shift();
  }

  router.post('/lock', wrap(async (req, res, me) => {
    const { zone, on } = req.body; tidy(me); const inside = locks.get(zone);
    if (!Object.hasOwn(T.ROOMS, String(zone)) || typeof on !== 'boolean') return res.status(400).json({ error: '部屋が正しくありません' });
    if (inside ? !inside.has(me) : !isOnline(me) || !T.inRoom(zone, online.get(me))) return res.status(409).json({ error: inside ? 'この部屋は、いまロック中です' : '部屋の中に入ってから、もう一度押してください' });
    if (!on) locks.delete(zone);
    else if (!inside) locks.set(zone, new Map([...online].filter(([id, p]) => isOnline(id) && T.inRoom(zone, p)).map(([id]) => [id, Date.now()])));
    res.json({ locks: locksFor(me) });
  }));

  const locksFor = (me) => [...locks].map(([zone, inside]) => ({ zone, open: inside.has(me) || called(me, zone) }));

  return {
    /** 近くにいるか。離れていれば、まわりに見せない個別チャットとして送る */
    close: (a, b) => isOnline(a) && isOnline(b) && T.far(online.get(a), online.get(b)) <= T.REACH,
    say(m) {
      const a = online.get(m.sender_id); const b = online.get(m.recipient_id); const inside = lockAt(a) || lockAt(b);
      talks.push({ id: m.id, from: m.sender_id, to: m.recipient_id, body: m.body, at: Date.now(), see: T.audience([...online].filter(([id]) => isOnline(id)), m.sender_id, m.recipient_id, a, b, inside || null) });
    },
    sync(me) {
      tidy(me);
      return {
        locks: locksFor(me),
        talks: talks.filter((t) => t.from === me || t.to === me || t.see.has(me)).map((t) => ({ id: t.id, from: t.from, to: t.to, body: t.from === me || t.to === me || t.see.get(me) ? t.body : null })),
      };
    },
    /** ロックの外にいて、呼ばれてもいないか */
    barred: (me, zone) => { const inside = locks.get(zone); return !!inside && !inside.has(me) && !called(me, zone); },
    /** 通話中で画面が裏にあるあいだも、ロックを続ける */
    keep(me) { for (const inside of locks.values()) if (inside.has(me)) inside.set(me, Date.now()); },
    leave(me) { for (const [zone, inside] of locks) { inside.delete(me); if (!inside.size) locks.delete(zone); } },
  };
};
