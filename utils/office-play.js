// utils/office-play.js — 置き手紙・なかよし度・会議に呼ぶ の純関数（ADR 066）
const { ROOMS } = require('./office-talk');
const ITEMS = { letter: '手紙', coffee: 'コーヒー', donut: 'ドーナツ', choco: 'チョコ', flower: '花束' };
// 何をしたら何点か。質問と答えを一番高くする（聞きやすい場所を作るのが目的なので）
const POINTS = { hello: 1, letter: 2, thanks: 2, ask: 4, answer: 4, meet: 4, quest: 4 };
const LEVELS = [0, 5, 15, 30, 50];   // レベル 1〜5 に必要な点。下がることはない
const PUBLIC = { meet: '作戦会議室', cafe: 'ひらめきカフェ', edit: '編集スタジオ' };   // だれでも入れる会議は、この3部屋だけ
// 個室（2人・4人・6人部屋）。人数で選ぶと、空いている部屋を割り当てる（ADR 090）。1人部屋は集中用なので入れない
const SUITES = Object.entries(ROOMS).filter(([, r]) => r.cap > 1);
const SIZES = Object.fromEntries(SUITES.map(([id, r]) => [id.replace(/\d+$/, ''), { name: `${r.cap}人部屋`, cap: r.cap }]));
const ZONES = { ...PUBLIC, ...Object.fromEntries(SUITES.map(([id, r]) => [id, r.name])) };
/** 選んだ場所（部屋か、個室の人数）→ 候補の部屋。知らない場所は空 */
const roomsFor = (v) => (Object.hasOwn(SIZES, String(v)) ? SUITES.map(([id]) => id).filter((id) => id.replace(/\d+$/, '') === v) : Object.hasOwn(ZONES, String(v)) ? [v] : []);
const capOf = (zone) => ROOMS[zone]?.cap || 0;
/** 個室に、だれでも・定員をこえて誘おうとしていないか。だめなら理由 */
function roomIssue(list, people, open) {
  const cap = capOf(list[0]); if (!cap) return null;
  if (open) return '個室は、相手を選んで誘うときに使えます';
  return people > cap ? `${cap}人部屋に入れるのは、あなたをふくめて${cap}人までです。広い部屋を選んでください` : null;
}
/** 会議の案内に書くリンク。開くと、その部屋の会議に入る（画面側は private/office/js/play.js の go） */
const roomPath = (zone) => `/office/?go=${zone}`;
const CALL_MS = 15 * 60 * 1000;
const LIVE_MS = 30 * 60 * 1000;      // 参加中の人の画面から、これだけ何も届かなければ「抜けた」とみなす
const MAX_MS = 4 * 3600 * 1000;      // 終わりにするのを忘れても、ここで消える

const PING_MS = 10 * 60 * 1000;      // Chatwork での呼び出しは、同じ人へこの間隔に 1 回まで
const LETTER_PING_MS = 20 * 3600 * 1000;   // 手紙のお知らせは、1 日 1 回まで
const letterText = (to, from, item, url) => `${to}\n${from}が、バーチャルオフィスのあなたの席に「${item}」を置きました！\n\nひとことがそえてあります。\n時間のあるときに、開けてみてください😊\n${url}`;
/** Chatwork・Slack での呼び出し文。1 行に 1 文 */
const callText = (to, from, room, url) => `${to}\n${from}が、バーチャルオフィスの「${room}」で、ビデオ通話に誘っています！\n\n来られそうなら、ここから入ってください。\n${url}\n\nむずかしいときは、そのままで大丈夫です😊`;

/** 呼びかけがまだ続いているか。だれかが参加中なら続く。だれも来ない呼びかけは 15 分で消える（予約からひらいた「この指とまれ」も同じ） */
function isLive(c, now) {
  if (now - c.at > MAX_MS) return false;
  const here = Object.keys(c.who).some((id) => c.who[id] === 'join' && now - (c.seen[id] || 0) <= LIVE_MS);
  return here || ((!c.open || !!c.booking) && now - c.at <= CALL_MS);
}

function levelOf(points) {
  const p = Number(points) || 0;
  const level = LEVELS.filter((n) => p >= n).length;
  return { points: p, level, left: level < LEVELS.length ? LEVELS[level] - p : 0 };
}
const pair = (a, b) => (a < b ? [a, b] : [b, a]);

function cleanLetter(b) {
  if (!b || typeof b.body !== 'string' || !Object.hasOwn(ITEMS, String(b.item))) return null;
  const body = b.body.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '').trim();
  return body && body.length <= 200 ? { item: b.item, body } : null;
}

const TALK = 'https://talk.harukafilm.com';   // HARUKA TALK の住所（2027-01-01〜）。前の住所（remote-rec-studio.*.workers.dev）の部屋も、そのまま使える
/** 通話の参加 URL。決まった形だけ通し、うしろに付いたもの（主催者の鍵など）は捨てる */
function cleanRoomUrl(v) {
  try {
    const u = new URL(String(v).trim());
    return u.protocol === 'https:' && !u.port && !u.username && (u.origin === TALK || /^remote-rec-studio\.[a-z0-9-]+\.workers\.dev$/.test(u.hostname)) && /^\/r\/[0-9a-f]{32}$/.test(u.pathname) ? u.origin + u.pathname : null;
  } catch { return null; }
}

/** 短い参加 URL（/kxm-pqrt-wzn）も受け付ける。ページに書いてある会議の番号を読み、長い形にして返す（ロックと入場券に、番号が要る） */
async function roomUrlOf(v) {
  const url = cleanRoomUrl(v); if (url) return url;
  try {
    const u = new URL(String(v).trim());
    if (u.origin !== TALK || u.username || !/^\/[a-z]{3}-[a-z]{4}-[a-z]{3}$/.test(u.pathname)) return null;
    const r = await fetch(TALK + u.pathname, { redirect: 'error', signal: AbortSignal.timeout(5000) });
    const id = r.ok && /<meta name="rrs-room" content="([0-9a-f]{32})"/.exec(await r.text())?.[1];
    return id ? `${TALK}/r/${id}` : null;
  } catch { return null; }
}

/** rows は新しい順のふたりの会話。相手の質問のあと、自分がまだ返していなければ「答え」とみなす */
function isAnswer(rows, me) {
  for (const m of rows) { if (m.sender_id === me) return false; if (m.kind === 'ask') return true; }
  return false;
}

module.exports = { roomPath, PING_MS, LETTER_PING_MS, callText, letterText, ITEMS, POINTS, LEVELS, PUBLIC, SIZES, ZONES, roomsFor, capOf, roomIssue, CALL_MS, LIVE_MS, MAX_MS, isLive, levelOf, pair, cleanLetter, cleanRoomUrl, roomUrlOf, isAnswer };
