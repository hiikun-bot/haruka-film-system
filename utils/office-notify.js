// utils/office-notify.js — 🔔 オフィスのお知らせの種類と、本人の「受け取らない」設定（ADR 081）
//   はじめは全部受け取る。受け取らない種類だけを office_profiles.notify_off に持つので、あとから種類を足しても、はじめから届く。
//   端末へのお知らせ（office-push）と、Chatwork・Slack への個別の知らせ（office-play の reach）の両方に効く。
const supabase = require('../supabase');

// 種類: [名前, 説明, 閉じていたら出さない機能（utils/office-features.js）]
const KINDS = {
  dm: ['💬 個別のメッセージ', '中身は出ません'],
  call: ['📞 ビデオ通話のお誘い', 'オフにすると、ChatworkやSlackにも送りません'],
  book: ['📅 会議の予約', '予約・とりやめ・10分前。オフにすると、ChatworkやSlackにも送りません', 'book'],
  knock: ['🚪 ノック', '自分がいる部屋に、入りたい人が来たとき', 'lock'],
  tap: ['👋 肩をたたかれたとき', '席をはずしているとき', 'tap'],
  letter: ['💌 置き手紙', 'オフにすると、ChatworkやSlackにも送りません', 'letter'],
  quest: ['📜 クエストボード', '新しい貼り紙と、手があがったこと・答えが来たこと。オフにすると、ChatworkやSlackにも送りません', 'quest'],
  all: ['📣 全体チャット', '10分に1回まで'],
  enter: ['🏢 だれかがオフィスに来たとき', '1人につき1日1回・朝8時〜夜10時'],
};
const has = (k) => typeof k === 'string' && Object.hasOwn(KINDS, k);
/** お知らせの tag（office-dm-<id> など）から種類を出す */
const kindOf = (tag) => String(tag || '').split('-')[1] || '';
const clean = (v) => (Array.isArray(v) ? Object.keys(KINDS).filter((k) => v.includes(k)) : []);
const toList = (off, closed) => Object.entries(KINDS).filter(([, v]) => !closed.includes(v[2])).map(([key, [name, note]]) => ({ key, name, note, on: !off.includes(key) }));

async function offOf(me) {
  const { data, error } = await supabase.from('office_profiles').select('notify_off').eq('user_id', me).maybeSingle();
  if (error) throw error;
  return clean(data?.notify_off);
}
async function set(me, kind, on) {
  const now = await offOf(me); const next = clean(on ? now.filter((k) => k !== kind) : [...now, kind]);
  const { error } = await supabase.from('office_profiles').upsert({ user_id: me, notify_off: next });
  if (error) throw error;
  return next;
}
/** その種類を受け取る人だけを残す。設定を読めないときは投げる（止めた人へ送ってしまわないため、呼び出し元は送らない） */
async function wanting(ids, kind) {
  if (!ids.length || !has(kind)) return ids;
  const { data, error } = await supabase.from('office_profiles').select('user_id, notify_off').in('user_id', ids);
  if (error) throw error;
  const no = new Set((data || []).filter((p) => clean(p.notify_off).includes(kind)).map((p) => p.user_id));
  return ids.filter((id) => !no.has(id));
}
module.exports = { KINDS, has, kindOf, clean, toList, offOf, set, wanting };
