// routes/office-talk.js — 🏢 近くで話す（吹き出し）と部屋のロック（ADR 067）。routes/office.js から組み込む
//   POST /lock         … {zone, on} いる部屋にロックをかける／外す
//   POST /knock        … {zone, on} ロック中の部屋に、外からノックする／やめる
//   POST /knock/answer … {zone, user, ok} 中の人が「どうぞ」「あとで」を返す。だれか1人の返事で決まる
// 言葉は個別チャットと同じ表に、ふたりのやりとりとして残る。まわりの人へは、送った瞬間に近くにいた人だけに、
// サーバーのメモリから 10 秒だけ渡す（あとから来た人・離れた人・ロックの外の人には、言葉を渡さない）。
const T = require('../utils/office-talk');
const U = require('../utils/office');
const push = require('../utils/office-push');
const L = require('../utils/office-lock');

const talks = [];            // {id, from, to, body, at, see: Map(user_id → 言葉まで見えるか)}
const locks = new Map();     // zone → Map(中の人の user_id → 最後に中にいた時刻)
const knocks = new Map();    // ノックした人の user_id → {zone, at, state: 'wait'|'no'|'ok'}。ok は、入るまでの 1 回きりの通行証
const knocked = new Map();   // user_id → 最後にノックした時刻（続けて鳴らさない歯止め）

const told = new Map();      // zone → {url, at} HARUKA TALK にロック中だと伝えてある部屋（ADR 069）
const queue = new Map();     // zone → 送っている途中の Promise（かける・外すの順番を守る）

module.exports = function officeTalk(router, { wrap, gate, online, isOnline, called, roomUrls }) {
  /** 部屋のロックのいまを、つながっている通話に伝える。かけたあとは、期限が切れないよう送り直す */
  function tell(zone) {
    const run = async () => {
      if (!L.secret()) return 'off';
      const url = (await roomUrls())[zone]; const t = told.get(zone); const now = Date.now(); const on = locks.has(zone);
      if (t && (!on || t.url !== url)) { if (await L.sendLock(t.url, false) === 'fail' && now - t.at < L.TTL_SEC * 1000) { if (!on) return 'fail'; } else told.delete(zone); }
      if (!on || !url) return 'off';
      if (told.has(zone) && told.get(zone).url === url && now - t.at < L.RENEW_MS) return 'ok';
      const base = U.appBase();
      const r = await L.sendLock(url, true, base.startsWith('https://') ? `${base}/office/` : null);
      if (r === 'ok') told.set(zone, { url, at: now });
      return r;
    };
    const p = (queue.get(zone) || Promise.resolve()).then(run).catch((e) => { console.error('[office] 通話のロック', e.message); return 'fail'; });
    queue.set(zone, p); p.then(() => { if (queue.get(zone) === p) queue.delete(zone); });
    return p;
  }
  const tellAll = () => { tidy(); return Promise.all([...new Set([...locks.keys(), ...told.keys()])].map(tell)); };
  setInterval(tellAll, 15000).unref();

  const lockAt = (p) => { const z = T.roomOf(p); return z && locks.get(z); };

  const passed = (me, zone) => { const k = knocks.get(me); return !!k && k.zone === zone && k.state === 'ok' && Date.now() - k.at <= T.KNOCK_MS; };
  const may = (me, zone) => called(me, zone) || passed(me, zone);   // 会議に呼ばれた人は、中の人が招いた人なので、ノックはいらない

  /** 位置が届くたびに、出た人を外し、だれもいなくなった部屋のロックを外す */
  function tidy(me) {
    const now = Date.now();
    for (const [zone, inside] of locks) {
      if (T.inRoom(zone, online.get(me))) { if (inside.has(me) || may(me, zone)) { inside.set(me, now); if (knocks.get(me)?.zone === zone) knocks.delete(me); } } else inside.delete(me);
      for (const [id, at] of inside) if (now - at > T.LOCK_MS) inside.delete(id);
      if (!inside.size) locks.delete(zone);
    }
    for (const [id, k] of knocks) if (now - k.at > T.KNOCK_MS || !locks.has(k.zone)) knocks.delete(id);
    for (const [id, at] of knocked) if (now - at > T.AGAIN_MS) knocked.delete(id);
    while (talks.length && now - talks[0].at > T.SHOW_MS) talks.shift();
  }

  router.post('/lock', gate('lock'), wrap(async (req, res, me) => {
    const { zone, on } = req.body; tidy(me); const inside = locks.get(zone);
    if (!Object.hasOwn(T.ROOMS, String(zone)) || typeof on !== 'boolean') return res.status(400).json({ error: '部屋が正しくありません' });
    if (inside ? !inside.has(me) : !isOnline(me) || !T.inRoom(zone, online.get(me))) return res.status(409).json({ error: inside ? 'この部屋は、いまロック中です' : '部屋の中に入ってから、もう一度押してください' });
    if (!on) locks.delete(zone);
    else if (!inside) locks.set(zone, new Map([...online].filter(([id, p]) => isOnline(id) && T.inRoom(zone, p)).map(([id]) => [id, Date.now()])));
    // 通話のロックが届かなかったら、かけた人に知らせる（守られていると思いこまないように）
    const talk = await tell(zone);
    res.json({ locks: locksFor(me), talk });
  }));

  router.post('/knock', gate('lock'), wrap(async (req, res, me) => {
    const { zone, on } = req.body; const now = Date.now(); tidy(me);
    if (!Object.hasOwn(T.ROOMS, String(zone)) || typeof on !== 'boolean') return res.status(400).json({ error: '部屋が正しくありません' });
    const inside = locks.get(zone); const k = knocks.get(me);
    if (!on) { if (k?.zone === zone && k.state === 'wait') knocks.delete(me); return res.json(state(me)); }
    if (!isOnline(me)) return res.status(409).json({ error: 'オフィスに入ってから、もう一度押してください' });
    if (!inside || inside.has(me) || may(me, zone) || (k?.zone === zone && k.state === 'wait')) return res.json(state(me));   // もう入れる・もうノックしている
    const { cap } = T.ROOMS[zone];
    if (cap && [...online].filter(([id, p]) => id !== me && isOnline(id) && T.inRoom(zone, p)).length >= cap) return res.status(409).json({ error: '定員いっぱいです。用があるときは、個別チャットで声をかけてください' });
    if (knocked.has(me)) return res.status(429).json({ error: '少し待ってから、もう一度ノックしてください' });
    knocks.set(me, { zone, at: now, state: 'wait' }); knocked.set(me, now);
    res.json(state(me));
    // 通話のタブにいて、オフィスの画面を見ていない人には、端末のお知らせで伝える
    const away = [...inside.keys()].filter((id) => !(isOnline(id) && now - online.get(id).at < 6000));
    if (away.length) push.pushTo(away, { title: `${U.withSan(U.callName(req.user))}がノックしています`, body: `${T.ROOMS[zone].name}に入ってもらいますか？`, tag: 'office-knock', url: '/office/' });
  }));

  router.post('/knock/answer', wrap(async (req, res, me) => {
    const { zone, user, ok } = req.body; tidy(me);
    if (!Object.hasOwn(T.ROOMS, String(zone)) || !U.isUuid(user) || typeof ok !== 'boolean') return res.status(400).json({ error: '返事が正しくありません' });
    if (!locks.get(zone)?.has(me)) return res.status(403).json({ error: '返事ができるのは、部屋の中にいる人だけです' });
    const k = knocks.get(user);
    if (k?.zone === zone && k.state === 'wait') knocks.set(user, { zone, at: Date.now(), state: ok ? 'ok' : 'no' });   // 先に返事をした人のものを使う
    res.json(state(me));
  }));

  const locksFor = (me) => [...locks].map(([zone, inside]) => ({ zone, open: inside.has(me) || may(me, zone) }));
  /** ロックとノックのいま。knocks は中の人だけ、knock は自分のノックだけ */
  const state = (me) => ({
    locks: locksFor(me),
    knocks: [...knocks].filter(([, k]) => k.state === 'wait' && locks.get(k.zone)?.has(me)).map(([user, k]) => ({ user, zone: k.zone })),
    knock: knocks.has(me) ? { zone: knocks.get(me).zone, state: knocks.get(me).state } : null,
  });

  return {
    tellAll,
    /** ロックの機能を閉じたとき：いまのロックも全部はずす */
    unlockAll() { locks.clear(); knocks.clear(); tellAll(); },
    locked: (zone) => locks.has(zone),
    /** いま、その部屋にいる人 */
    inside: (zone) => [...online].filter(([id, p]) => isOnline(id) && T.inRoom(zone, p)).map(([id]) => id),
    /** 近くにいるか。離れていれば、まわりに見せない個別チャットとして送る */
    close: (a, b) => isOnline(a) && isOnline(b) && T.canTalk(online.get(a), online.get(b)),
    say(m) {
      const a = online.get(m.sender_id); const b = online.get(m.recipient_id); const inside = lockAt(a) || lockAt(b);
      talks.push({ id: m.id, from: m.sender_id, to: m.recipient_id, body: m.body, at: Date.now(), see: T.audience([...online].filter(([id]) => isOnline(id)), m.sender_id, m.recipient_id, a, b, inside || null) });
    },
    sync(me) {
      tidy(me);
      return {
        ...state(me),
        talks: talks.filter((t) => t.from === me || t.to === me || t.see.has(me)).map((t) => ({ id: t.id, from: t.from, to: t.to, body: t.from === me || t.to === me || t.see.get(me) ? t.body : null })),
      };
    },
    /** 自分がいる部屋へのノック。別のタブを見ている本人へ渡す */
    knocking: (me) => [...knocks].filter(([, k]) => k.state === 'wait' && locks.get(k.zone)?.has(me)).map(([from, k]) => ({ kind: 'knock', from, at: k.at })),
    /** ロックの外にいて、呼ばれてもいないか */
    barred: (me, zone) => { const inside = locks.get(zone); return !!inside && !inside.has(me) && !may(me, zone); },
    /** 通話中で画面が裏にあるあいだも、ロックを続ける */
    keep(me) { for (const inside of locks.values()) if (inside.has(me)) inside.set(me, Date.now()); },
    leave(me) { knocks.delete(me); for (const [zone, inside] of locks) { inside.delete(me); if (!inside.size) locks.delete(zone); } },
  };
};
