// utils/office-chatwork.js — 会議の呼び出しを Chatwork へ送る順番（ADR 075）
//   ① 呼んだ本人の名前で、相手との個別チャット → ② 全体チャットに、残りの人をまとめて宛先にして 1 通 → ③ 今までどおりの個別（システムの名前・Slack）
//   ②に出すのは「だれが・どの部屋で呼んでいるか」だけ。会議のひとことは書かない。手紙とクエストは、ここを通さない（全員に見えると困るため）
const supabase = require('../supabase');
const CW = require('../lib/chatwork-oauth');
const { notifyMember } = require('./member-notify');
const U = require('./office');
const P = require('./office-play');

const ROOM_KEY = 'office_call_chatwork_room';
const digits = (v) => (/^\d{1,20}$/.test(String(v ?? '').trim()) ? String(v).trim() : '');
/** Chatwork の部屋の URL（…#!rid123）か番号 → 番号。形が違えば null */
function cleanRoom(v) { const m = String(v ?? '').trim().match(/^(?:https:\/\/(?:www\.)?chatwork\.com\/(?:\S*)#!rid)?(\d{1,20})(?:-\d+)?$/); return m ? m[1] : null; }

async function getRoom() {
  const { data, error } = await supabase.from('system_settings').select('value').eq('key', ROOM_KEY).maybeSingle();
  if (error) throw error; return digits(data?.value);
}
async function setRoom(id) {
  const { error } = await supabase.from('system_settings').upsert({ key: ROOM_KEY, value: id, updated_at: new Date().toISOString() });
  if (error) throw error;
}

const named = (u) => U.withSan(U.callName(u));
const selfText = (to, room, url) => `${to}\nバーチャルオフィスの「${room}」で会議をします！\n\n来られそうなら、ここから入ってください。\n${url}\n\nむずかしいときは、そのままで大丈夫です😊\n（バーチャルオフィスから送っています）`;
const toLine = (users) => users.map((u) => `[To:${digits(u.chatwork_dm_id)}]${named(u)}`).join('\n');
const groupText = (users, from, room, url) => P.callText(toLine(users), from, room, url);

const attempt = async (what, fn, or) => { try { return await fn(); } catch (e) { console.warn(`[office] ${what}`, e.message); return or; } };

/** caller が rows の人たちを呼ぶ。どこかで失敗しても、次の手段へ進む。
 *  text(宛先, 差出人 or null＝本人の名前で送る, 全体チャットか) を渡すと、文を差し替える（会議の予約・ADR 086） */
async function sendCall(caller, rows, room, url, text = (to, from) => (from ? P.callText(to, from, room, url) : selfText(to, room, url))) {
  const access = await attempt('Chatwork の許可', () => CW.accessToken(caller.id), null);
  const rooms = access ? await attempt('Chatwork のコンタクト', () => CW.directRooms(access), new Map()) : new Map();
  let left = [];
  for (const u of rows) {
    const rid = rooms.get(digits(u.chatwork_dm_id));
    if (!rid || !(await attempt('本人の名前での送信', () => CW.post(access, rid, text(named(u), null, false)), false))) left.push(u);
  }
  const some = left.filter((u) => digits(u.chatwork_dm_id));
  const group = some.length ? await attempt('全体チャットの設定', getRoom, '') : '';
  if (group) {
    const body = text(toLine(some), named(caller), true);
    const sent = (access && await attempt('全体チャットへの送信', () => CW.post(access, group, body), false))
      || (await attempt('全体チャットへの送信', () => require('../notifications').sendChatworkRoom(group, body), {})).ok;
    if (sent) left = left.filter((u) => !some.includes(u));
  }
  for (const u of left) {
    const body = text(named(u), named(caller), false);
    const r = await notifyMember(u, { chatwork: body, slack: body }, { privateOnly: true, noForward: true });
    if (!r.ok) console.warn('[office] お知らせが届きませんでした', r.reason);
  }
}

module.exports = { ROOM_KEY, cleanRoom, getRoom, setRoom, selfText, groupText, sendCall };
