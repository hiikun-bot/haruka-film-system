// utils/office-features.js — オフィスの機能のスイッチ（ADR 074）。使わなくなった機能を、コードを変えずに閉じる
//   閉じている機能の名前だけを system_settings.office_closed_features に JSON の配列で持つ（無ければ全部ひらいている）。
//   チャット・在室・会議に呼ぶ・声のかけられ方は、オフィスの土台なので、ここには入れない。
const supabase = require('../supabase');

const KEY = 'office_closed_features';
const FEATURES = {
  quest: ['🗺 クエストボード', '困っていること・募集していることを貼る板'],
  ask: ['🙋 ちょっと聞く', 'HFSのホームから、クエストボードに1行で聞く'],
  letter: ['📮 置き手紙とおてがみポスト', '届いている手紙は、閉じたあとも開けられます'],
  screen: ['🎬 作品スクリーン', '納品された作品と「ナイス！」'],
  tree: ['🌱 みんなの木', '話すほど育つ木'],
  finger: ['☝️ みんなを誘う', 'だれでも入れる会議の合図'],
  snap: ['📸 写真をとる', '景色を切りとって、つぶやきにシェア'],
  book: ['📅 会議の予約', '閉じても、予約は残ります（そのあいだの知らせは出ません）'],
  lock: ['🔒 部屋のロックとノック', '閉じると、いまのロックもはずれます'],
  bond: ['💛 なかよし度', '閉じても、これまでの分は残ります'],
  care: ['🐰 村人の声かけ', 'ひとりごとと、ねぎらい'],
  tap: ['👋 肩をたたく', 'となりにいる人へ、とんとんと知らせる'],
  daily: ['🎁 机に毎日ひとつ届く', '閉じても、集めた小物とHFPは残ります'],
  window: ['🪟 オフィスの窓', 'HFSのホームに、いま何人いるかを出す'],
  season: ['🎍 季節のかざり', 'お正月・節分・桜・夏祭りなど、時期に合わせて作戦会議室をかざる'],
  invite: ['📍 場所つきの招待', '「ここにいるよ」のURLで、となりに来てもらう'],
  ping: ['💬 いない人へのお知らせ', 'Chatwork（なければSlack）で、会議・手紙・クエストを知らせる'],
};
const clean = (v) => { try { const a = JSON.parse(v); return Array.isArray(a) ? Object.keys(FEATURES).filter((k) => a.includes(k)) : []; } catch { return []; } };

let cache = null; let at = 0;
async function read() {
  const { data, error } = await supabase.from('system_settings').select('value').eq('key', KEY).maybeSingle();
  if (error) throw error;
  cache = clean(data?.value); at = Date.now(); return cache;
}
/** 閉じている機能。1 分は覚えておく。読めないときは、直前の内容（はじめてなら全部ひらいている）で動かす */
async function closed() {
  if (cache && Math.abs(Date.now() - at) < 60000) return cache;
  try { return await read(); } catch (e) { console.error('[office] 機能のスイッチ', e.message); return cache || []; }
}
const isOpen = async (k) => !(await closed()).includes(k);
async function set(k, open) {
  const now = await read(); const next = Object.keys(FEATURES).filter((x) => (x === k ? !open : now.includes(x)));
  const { error } = await supabase.from('system_settings').upsert({ key: KEY, value: JSON.stringify(next), updated_at: new Date().toISOString() });
  if (error) throw error;
  cache = next; at = Date.now(); return next;
}
module.exports = { FEATURES, clean, closed, isOpen, set };
