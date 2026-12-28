// routes/office-daily.js — 🏢 机に毎日ひとつ届く（ADR 079）。routes/office.js から組み込む
//   GET  /daily       … 今日の分が届いているか・集めた小物・HFP（本人の分だけ。管理者にも見せない）
//   POST /daily/open  … 今日の分を開ける（1 日 1 回・日本時間の 0 時に次が届く）
const crypto = require('crypto');
const supabase = require('../supabase');
const U = require('../utils/office');
const D = require('../utils/office-daily');
const F = require('../utils/office-features');

module.exports = function officeDaily(router, { wrap, ok, gate }) {
  const today = () => U.jst(Date.now()).date;
  const mine = async (me) => ok(await supabase.from('office_daily').select('day, item, hfp').eq('user_id', me));

  router.get('/daily', gate('daily'), wrap(async (req, res, me) => res.json(D.toShelf(await mine(me), today()))));

  router.post('/daily/open', gate('daily'), wrap(async (req, res, me) => {
    const day = today(); const rows = await mine(me);
    const row = { day, ...D.draw(D.countItems(rows), (n) => crypto.randomInt(n)) };
    // 1 日 1 回は、表の主キー（人と日）が守る。2 つの画面から同時に押しても、入るのは 1 つだけ
    const { error } = rows.some((r) => r.day === day) ? { error: { code: '23505' } } : await supabase.from('office_daily').insert({ user_id: me, ...row });
    if (error?.code === '23505') return res.status(409).json({ error: '今日のひとつは、もう開けました。次は明日、届きます' });
    if (error) throw error;
    res.json({ item: row.item, got: row.hfp, rare: D.RARES.includes(row.item), ...D.toShelf([...rows, row], day) });
  }));

  /** ホームの 1 行用。ここが読めなくても、未読の数は止めない */
  async function waiting(me) {
    try { return (await F.isOpen('daily')) && !ok(await supabase.from('office_daily').select('day').eq('user_id', me).eq('day', today()).maybeSingle()); } catch (e) { console.error('[office] 今日のひとつ', e.message); return false; }
  }
  return { waiting };
};
