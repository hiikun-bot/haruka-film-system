// utils/office-daily.js — 🎁 机に毎日ひとつ届く の純関数（ADR 079）
const HFP = 10;        // 1 日にもらえる HARUKA FILM ポイント。お金には換えない
const RARE_HFP = 50;   // レアが出た日
const RARE_RATE = 10;  // レアが出る確率（%）
// 小物の番号。名前と形は画面側（private/office/js/daily.js）。数と番号がそろっているかは jest で確かめる
const ITEMS = ['clap', 'cactus', 'mug', 'duck', 'camera', 'globe', 'bonsai', 'rocket', 'books', 'lamp', 'dango', 'star', 'film', 'drone', 'daruma', 'mushroom', 'snow', 'cake', 'balloon', 'crown', 'radio', 'whale', 'gem', 'mochi'];
const RARES = ['goldclap', 'egg', 'saturn', 'comet', 'trophy', 'castle'];   // ✨ レア。24 種類とは別に数える

/** 集めた小物 {番号: 個数} */
function countItems(rows) { const n = {}; for (const r of rows) n[r.item] = (n[r.item] || 0) + 1; return n; }
/** 次の小物。まだ持っていないもの（全部そろったら、いちばん少ないもの）から選ぶ。rand は 0〜n-1 を返す */
function pickItem(have, rand, list = ITEMS) {
  const least = Math.min(...list.map((k) => have[k] || 0));
  const left = list.filter((k) => (have[k] || 0) === least);
  return left[rand(left.length)];
}
/** 今日の中身。RARE_RATE % でレア。ふつうの日も、小物と HFP はかならずもらえる */
function draw(have, rand) {
  const rare = rand(100) < RARE_RATE;
  return { item: pickItem(have, rand, rare ? RARES : ITEMS), hfp: rare ? RARE_HFP : HFP };
}
/** 画面へ返す形。休んだ日・続けた日数は、数えないし返さない */
function toShelf(rows, day) {
  return { waiting: !rows.some((r) => r.day === day), items: countItems(rows), hfp: rows.reduce((a, r) => a + r.hfp, 0), all: ITEMS.length };
}
module.exports = { HFP, RARE_HFP, RARE_RATE, ITEMS, RARES, countItems, pickItem, draw, toShelf };
