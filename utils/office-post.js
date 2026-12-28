// 📮 納品ポスト（ADR 071）：オフィスのスクリーンに出す作品から、「そっと納品する」を選んだ人の名前を外す
/**
 * @param {Array<{creators?: Array<{id: string}>}>} works 作品
 * @param {Array<{user_id: string}>|null} quiet 名前を出さない人の行。null（読めなかった）なら、だれの名前も出さない
 */
function hideQuiet(works, quiet) {
  const ids = quiet && new Set(quiet.map((r) => r.user_id));
  return works.map((w) => ({ ...w, creators: ids ? (w.creators || []).filter((c) => !ids.has(c.id)) : [] }));
}
module.exports = { hideQuiet };
