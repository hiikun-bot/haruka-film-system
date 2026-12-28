// 銀行の記録との照合（ADR 060 追補 2026-12-28）。名前・口座はすべて架空。
const c = require('../../utils/payout-bank-check');

const TODAY = '2026-12-28';
const line = (o = {}) => {
  const e = { at: '2026/11/30 16:14:39', date: '2026/12/30', kind: '振込・振替（WEBアップロード）', bank: '見本銀行 アオ支店', acct: '0012345', name: 'ヤマダ　タロウ', amount: '99,790', status: '予約中', no: '000004', ...o };
  return `${e.at}\n${e.date}\n\t${e.kind}\n${e.bank} 普通 ${e.acct} ${e.name}\n\t${e.amount}円\n\n0円\n\n\t${e.amount}円\n\n${e.status}\n\n${e.no}\n`;
};
const page = (lines, total = lines.length) => `振込状況照会\n1\n2\n1-${lines.length}件 / 全${total}件\n20件\n50件\n受付日時\n振込日\n${lines.join('\n')}\n1\n2\n【振込の取消手順】\nステータスが「予約中」の場合`;
const row = (o = {}) => ({
  user_id: 'u1', display_name: '山田 太郎', amount: 99790, months: [{ amount: 99790 }],
  beneficiary: { bank_code: '0310', branch_code: '001', account_type_code: '1', account_number: '0012345', beneficiary_name: 'ﾔﾏﾀﾞ ﾀﾛｳ' }, ...o,
});
const before = (rows, lines) => c.checkBeforeTransfer({ rows, entries: c.parseBankHistory(page(lines)).entries, todayJst: TODAY });
const after = (rows, lines, paidDate = '2026-12-30') => c.checkAfterTransfer({ rows, entries: c.parseBankHistory(page(lines)).entries, paidDate });

describe('parseBankHistory', () => {
  test('画面のコピーを読む', () => {
    const r = c.parseBankHistory(page([line(), line({ no: '000005', kind: '振込・振替（個別）', status: '手続済', acct: '7654321', name: 'カ）ミホン' })]));
    expect(r.problems).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.entries[0]).toMatchObject({ accepted_at: '2026-11-30 16:14:39', transfer_date: '2026-12-30', account_number: '0012345', amount: 99790, status: '予約中', receipt_no: '000004', reserved: true });
    expect(r.entries[1]).toMatchObject({ name: 'カ）ミホン', reserved: false, active: true });
  });
  test('改行が 1 つの空白につぶれていても読む', () => {
    expect(c.parseBankHistory(page([line()]).replace(/\s+/g, ' ')).ok).toBe(true);
  });
  test('ページが足りないと止める・続けて貼ればそろう（重なりは 1 件）', () => {
    const a = line(); const b = line({ no: '000005' });
    const short = c.parseBankHistory(page([a], 2));
    expect(short.ok).toBe(false);
    expect(short.problems.join()).toMatch(/全 2 件ですが、1 件しか/);
    expect(c.parseBankHistory(page([a], 2) + page([a, b], 2))).toMatchObject({ ok: true, total: 2 });
  });
  test('読めない行・件数なし・空・ページ間の件数ちがいは止める', () => {
    expect(c.parseBankHistory(page([line(), line({ no: '000005', amount: '？' })])).problems.join()).toMatch(/読み取れない行が 1 件/);
    expect(c.parseBankHistory(line()).problems.join()).toMatch(/件数の表示/);
    expect(c.parseBankHistory('').ok).toBe(false);
    expect(c.parseBankHistory(page([line()], 1) + page([line({ no: '000005' })], 2)).problems.join()).toMatch(/全体の件数が違います/);
  });
});

describe('checkBeforeTransfer', () => {
  test('同じ相手・同じ金額の予約があれば止める（理由を書いても通らない）', () => {
    const r = before([row()], [line()]);
    expect(r.results[0].level).toBe('stop');
    expect(c.blockersOf(r, c.parseConfirmations([{ user_id: 'u1', reason: '別の分です' }]))).toHaveLength(1);
  });
  test('今日もう払った同じ金額は、手続済でも止める', () => {
    expect(before([row()], [line({ status: '手続済', date: '2026/12/28' })]).results[0].level).toBe('stop');
  });
  test('合算した額の 1 か月分だけが予約ずみでも止める', () => {
    expect(before([row({ amount: 104790, months: [{ amount: 5000 }, { amount: 99790 }] })], [line()]).results[0].level).toBe('stop');
  });
  test('別の金額の予約は、理由を書いたときだけ通す', () => {
    const r = before([row()], [line({ amount: '1,000' })]);
    expect(r.results[0].level).toBe('confirm');
    expect(c.blockersOf(r, new Map())).toHaveLength(1);
    expect(c.blockersOf(r, c.parseConfirmations([{ user_id: 'u1', reason: 'ok' }]))).toHaveLength(1);
    expect(c.blockersOf(r, c.parseConfirmations([{ user_id: 'u1', reason: '10月分なので別' }]))).toHaveLength(0);
  });
  test('最近の同額（毎月同じ額の人）は確かめる・古い同額と別の額は前回として見せるだけ', () => {
    expect(before([row()], [line({ status: '手続済', date: '2026/11/30' })]).results[0].level).toBe('confirm');
    expect(before([row()], [line({ status: '手続済', date: '2026/09/30' })]).results[0].level).toBe('ok');
    const other = before([row()], [line({ status: '手続済', date: '2026/11/30', amount: '500' })]).results[0];
    expect(other.level).toBe('ok');
    expect(other.previous).toHaveLength(1);
  });
  test('口座が変わった・名義が違うは確かめる', () => {
    const past = { status: '手続済', date: '2026/09/30', amount: '500' };
    expect(before([row()], [line({ ...past, acct: '9999999' })]).results[0].reasons.join()).toMatch(/口座番号が前回と違います/);
    expect(before([row()], [line({ ...past, name: 'スズキ イチロウ' })]).results[0].reasons.join()).toMatch(/名義が違います/);
  });
  test('取消ずみの予約・ほかの人の予約は数えない。初めての相手は印を付ける', () => {
    expect(before([row()], [line({ status: '取消済' }), line({ acct: '7654321', name: 'サトウ ハナコ', no: '000005' })]).results[0]).toMatchObject({ level: 'ok', first_time: true });
  });
  test('選んだ人どうしの口座が同じなら両方止める', () => {
    const r = before([row(), row({ user_id: 'ext:1', display_name: '山田商店' })], [line({ acct: '7654321', name: 'サトウ' })]);
    expect(r.stop_count).toBe(2);
  });
  test('口座番号の全桁を結果に入れない', () => {
    expect(JSON.stringify(before([row()], [line()]))).not.toContain('0012345');
  });
});

describe('checkAfterTransfer', () => {
  test('1 回ずつ同じ金額・同じ日なら OK（受付番号つき）', () => {
    expect(after([row()], [line()])).toMatchObject({ ok: true, matched_count: 1, matched_total: 99790, results: [{ receipt: '受付 2026-11-30 16:14:39 / 000004' }] });
  });
  test('2 回入っている・見つからない・金額ちがい・日ちがい・口座ちがいは止める', () => {
    expect(after([row()], [line(), line({ no: '000005' })]).results[0].problems.join()).toMatch(/2 回入っています/);
    expect(after([row()], [line({ acct: '7654321', name: 'サトウ' })]).results[0].problems.join()).toMatch(/見つかりません/);
    expect(after([row()], [line({ amount: '99,970' })]).results[0].problems.join()).toMatch(/金額が違います/);
    expect(after([row()], [line({ date: '2026/12/29' })]).ok).toBe(false);
    expect(after([row()], [line({ acct: '0012346' })]).results[0].problems.join()).toMatch(/口座番号が違います/);
  });
  test('同じ日の別の金額・別の日の同じ金額は、確かめてもらう（止めはしない）', () => {
    const other = after([row()], [line(), line({ no: '000005', amount: '300' })]);
    expect(other).toMatchObject({ ok: true, caution_count: 1 });
    expect(other.results[0].cautions.join()).toMatch(/ほかの振込も入っています/);
    const twice = after([row()], [line(), line({ no: '000005', date: '2026/12/29' })]);
    expect(twice).toMatchObject({ ok: true, caution_count: 1 });
    expect(twice.results[0].cautions.join()).toMatch(/別の日にも、同じ金額/);
  });
  test('前の月末の同額（毎月の定額）と、取消ずみの同額は知らせない', () => {
    expect(after([row()], [line(), line({ no: '000005', date: '2026/11/30', status: '手続済' })]).caution_count).toBe(0);
    expect(after([row()], [line(), line({ no: '000005', date: '2026/12/29', status: '取消済' })]).caution_count).toBe(0);
  });
  test('だれも選んでいなければ OK と言わない', () => { expect(after([], [line()]).ok).toBe(false); });
});
