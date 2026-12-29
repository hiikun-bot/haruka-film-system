// utils/office-book.js — 📅 会議の予約の純関数（ADR 086）。時刻はすべて日本時間で受け取り、日本時間で見せる
const MINUTES = [15, 30, 60, 90, 120];
const DAYS = 60;                        // 何日先まで予約できるか
const MAX_OPEN = 10;                    // 1 人が同時に持てる予約
const MAX_WHO = 20;
const REMIND_MS = 10 * 60 * 1000;       // 何分前に知らせるか
const HOLD_MS = 15 * 60 * 1000;         // 予約のこの前から、ほかの人はその部屋で会議をひらけない

/** 画面の「2027-01-07T21:00」（日本時間）→ 時刻。実在しない日時は null */
function parseAt(v) {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v)) return null;
  const t = Date.parse(`${v}:00+09:00`);
  return Number.isFinite(t) && new Date(t + 9 * 3600000).toISOString().slice(0, 16) === v ? t : null;
}
/** 予約の時刻の検査。だめなら理由 */
function checkTime(at, min, now) {
  const start = parseAt(at);
  if (start === null || !MINUTES.includes(min)) return { error: '日にち・時刻・長さを選んでください' };
  if (start <= now) return { error: 'もう過ぎている時刻です。これからの時刻を選んでください' };
  if (start - now > DAYS * 86400000) return { error: `予約できるのは${DAYS}日先までです` };
  return { start, end: start + min * 60000 };
}
const wall = (t) => new Date(new Date(t).getTime() + 9 * 3600000);
const hm = (t) => { const d = wall(t); return `${d.getUTCHours()}:${String(d.getUTCMinutes()).padStart(2, '0')}`; };
const day = (t) => { const d = wall(t); return `${d.getUTCMonth() + 1}/${d.getUTCDate()}（${'日月火水木金土'[d.getUTCDay()]}）`; };
/** 1/7（木）21:00〜21:30 */
const when = (a, b) => `${day(a)}${hm(a)}〜${day(a) === day(b) ? '' : day(b)}${hm(b)}`;
const overlaps = (a, b) => Date.parse(a.starts_at) < Date.parse(b.ends_at) && Date.parse(b.starts_at) < Date.parse(a.ends_at);

/** Google カレンダーに登録するリンク */
function calUrl(b, room, url) {
  const f = (t) => wall(t).toISOString().slice(0, 19).replace(/[-:]/g, '');
  return `https://calendar.google.com/calendar/render?${new URLSearchParams({ action: 'TEMPLATE', text: `HARUKA FILM 会議（${room}）`, dates: `${f(b.starts_at)}/${f(b.ends_at)}`, ctz: 'Asia/Tokyo', details: `${b.note ? `${b.note}\n` : ''}バーチャルオフィスの「${room}」に集まります。\n時間になったら、ここから「${room}」に入ってください。\n${url}`, location: url })}`;
}
/** 送る文。from が空なら、予約した本人の名前で届く文。1 行に 1 文。open=true は全体チャット用で、ひとことを書かない */
const say = (to, head, b, room, tail, open) => `${to}\n${head}\n\n日時：${when(b.starts_at, b.ends_at)}\n場所：バーチャルオフィスの「${room}」${b.open ? '\n参加：☝️ だれでもOK' : ''}${b.note && !open ? `\n内容：${b.note}` : ''}\n\n${tail}`;
const SENT = '\n（バーチャルオフィスから送っています）';
const bookText = (to, from, b, room, url, open) => say(to, from ? `${from}が、会議の予約をしました！` : '会議の予約をしました！', b, room, `時間になったら、ここから「${room}」に入ってください。\n${url}\n\n📅 カレンダー登録：${calUrl(open ? { ...b, note: '' } : b, room, url)}\n\nむずかしいときは、オフィスの「会議の予約」から知らせてください😊${from ? '' : SENT}`, open);
const cancelText = (to, from, b, room, open) => say(to, from ? `${from}が予約した会議は、とりやめになりました。` : '予約していた会議を、とりやめにします。', b, room, 'カレンダーに登録していたら、消しておいてください🙏' + (from ? '' : SENT), open);
const remindText = (to, b, room, url) => say(to, 'もうすぐ、会議の時間です！', b, room, `ここから「${room}」に入ってください。\n${url}`, false);

module.exports = { MINUTES, DAYS, MAX_OPEN, MAX_WHO, REMIND_MS, HOLD_MS, parseAt, checkTime, hm, when, overlaps, calUrl, bookText, cancelText, remindText };
