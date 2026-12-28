// utils/office-daily.js — 🎁 机に毎日ひとつ届く の純関数（ADR 079）
const HFP = 10;   // 1 日にもらえる HARUKA FILM ポイント。お金には換えない
// 小物の番号。名前と形は画面側（private/office/js/daily.js）。数と番号がそろっているかは jest で確かめる
const ITEMS = ['clap', 'cactus', 'mug', 'duck', 'camera', 'globe', 'bonsai', 'rocket', 'books', 'lamp', 'dango', 'star', 'film', 'drone', 'daruma', 'mushroom', 'snow', 'cake', 'balloon', 'crown', 'radio', 'whale', 'gem', 'mochi'];

/** 集めた小物 {番号: 個数} */
function countItems(rows) { const n = {}; for (const r of rows) n[r.item] = (n[r.item] || 0) + 1; return n; }
/** 次の小物。まだ持っていないもの（全部そろったら、いちばん少ないもの）から選ぶ。rand は 0〜n-1 を返す */
function pickItem(have, rand) {
  const least = Math.min(...ITEMS.map((k) => have[k] || 0));
  const left = ITEMS.filter((k) => (have[k] || 0) === least);
  return left[rand(left.length)];
}
/** 画面へ返す形。休んだ日・続けた日数は、数えないし返さない */
function toShelf(rows, day) {
  return { waiting: !rows.some((r) => r.day === day), items: countItems(rows), hfp: rows.reduce((a, r) => a + r.hfp, 0), all: ITEMS.length };
}
module.exports = { HFP, ITEMS, countItems, pickItem, toShelf };
