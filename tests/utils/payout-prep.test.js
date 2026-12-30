// utils/payout-prep.js（ADR 060 月末の支払い準備）の純関数テスト
// 合算・突き合わせ・口座の不備・振込用カナ名義の優先・GMO 一括振込 CSV（Shift_JIS・CRLF・ヘッダーなし）・着金日の検証

const prep = require('../../utils/payout-prep');

const NOW = new Date('2026-11-30T03:00:00Z').getTime(); // JST 2026-11-30 12:00
const TODAY = '2026-11-30';

const user = (over = {}) => ({
  id: 'u1', full_name: '山田 太郎', nickname: 'たろう', is_active: true,
  bank_code: '310', branch_code: '1', account_type: '普通', account_number: '12345',
  account_holder_kana: 'ヤマダ タロウ', bank_info_updated_at: '2026-01-01T00:00:00Z',
  ...over,
});

const inv = (over = {}) => ({
  id: 101, invoice_number: 'INV-1', issuer_id: 'u1', status: 'approved', year: 2026, month: 10,
  invoice_type: 'member', tax_mode: 'exclusive',
  subtotal_amount: 100000, tax_amount: 10000, total_amount: 110000, withholding_amount: 10210, payout_amount: 99790,
  ...over,
});

const build = (p) => prep.buildUnpaidRows({ todayJst: TODAY, now: NOW, payoutRecords: [], users: [user()], ...p });

describe('buildUnpaidRows（未払い分の突き合わせと合算）', () => {
  test('新方式は payout_amount、旧方式（内税）は payout_amount が NULL なので total_amount', () => {
    const r = build({
      invoices: [
        inv(),
        inv({ id: 102, issuer_id: 'u2', tax_mode: 'inclusive', total_amount: 55000, payout_amount: null, withholding_amount: null }),
      ],
      users: [user(), user({ id: 'u2', full_name: '佐藤 花子', nickname: null, account_holder_kana: 'サトウ ハナコ' })],
    });
    const byId = Object.fromEntries(r.rows.map(x => [x.user_id, x]));
    expect(byId.u1.amount).toBe(99790);
    expect(byId.u2.amount).toBe(55000);
    expect(r.summary.payable_amount).toBe(99790 + 55000);
  });

  test('同じ人の複数請求書・過去月の出し忘れも 1 行に合算（内訳は月ごと）', () => {
    const r = build({
      invoices: [
        inv({ id: 1, month: 10, payout_amount: 30000 }),
        inv({ id: 2, month: 10, payout_amount: 20000, invoice_number: 'INV-2' }),
        inv({ id: 3, month: 8, payout_amount: 5000, invoice_number: 'INV-3' }),
      ],
    });
    expect(r.rows).toHaveLength(1);
    const row = r.rows[0];
    expect(row.amount).toBe(55000);
    expect(row.invoice_count).toBe(3);
    expect(row.months.map(m => m.key)).toEqual(['2026-08', '2026-10']);
    expect(row.months[1].amount).toBe(50000);
    expect(row.warnings.join()).toMatch(/2 件あるため合算/);
  });

  test('payout_records が paid の月は出さない（unpaid の月は出す）', () => {
    const r = build({
      invoices: [inv({ id: 1, month: 9 }), inv({ id: 2, month: 10 })],
      payoutRecords: [
        { id: 'r9', user_id: 'u1', year: 2026, month: 9, status: 'paid' },
        { id: 'r10', user_id: 'u1', year: 2026, month: 10, status: 'unpaid', invoice_amount: 99790 },
      ],
    });
    expect(r.rows[0].months.map(m => m.key)).toEqual(['2026-10']);
    expect(r.rows[0].months[0].has_record).toBeUndefined(); // 内部行には payout_record_id
    expect(r.rows[0].months[0].payout_record_id).toBe('r10');
  });

  test('支払い済みの月に、あとから承認された分があれば知らせる（同額・額の記録なしは知らせない）', () => {
    const at = (invoice_amount) => build({
      invoices: [inv({ id: 1, month: 10, payout_amount: 30000 }), inv({ id: 2, month: 10, payout_amount: 5000, invoice_number: 'INV-2' })],
      payoutRecords: [{ id: 'r10', user_id: 'u1', year: 2026, month: 10, status: 'paid', invoice_amount }],
    });
    expect(at(30000).rows).toHaveLength(0);
    expect(at(30000).summary.paid_short).toMatchObject([{ user_id: 'u1', key: '2026-10', diff: 5000 }]);
    expect(at(35000).summary.paid_short).toEqual([]);
    expect(at(null).summary.paid_short).toEqual([]);
  });

  test('承認待ちだけの月は対象外（件数だけ）・クライアント請求書や却下は無視', () => {
    const r = build({
      invoices: [
        inv({ id: 1, status: 'submitted' }),
        inv({ id: 2, invoice_type: 'client', month: 11 }),
        inv({ id: 3, status: 'rejected', month: 9 }),
      ],
    });
    expect(r.rows).toHaveLength(0);
    expect(r.summary.pending_invoice_count).toBe(1);
  });

  test('lookback より古い月は出さない', () => {
    const r = build({ invoices: [inv({ year: 2025, month: 1 })], lookbackMonths: 6 });
    expect(r.rows).toHaveLength(0);
  });

  test('総合振込（ADR 054）を依頼中・完了の月は対象外（二重振込防止）', () => {
    const r = build({ invoices: [inv()], blockedKeys: new Set(['u1|2026-10']) });
    expect(r.rows[0].payable).toBe(false);
    expect(r.rows[0].months[0].blocked).toBe(true);
  });
});

describe('口座の不備を先に知らせる', () => {
  test('銀行・支店コードが NULL の人は payable=false・理由つき・CSV に入れられない', () => {
    const r = build({ invoices: [inv()], users: [user({ bank_code: null, branch_code: null })] });
    const row = r.rows[0];
    expect(row.payable).toBe(false);
    expect(row.default_selected).toBe(false);
    expect(row.errors.join()).toMatch(/銀行コードが未設定/);
    expect(row.errors.join()).toMatch(/支店コードが未設定/);
    expect(r.summary.blocked_people).toBe(1);
    expect(() => prep.gmoCsvLine(row)).toThrow(/口座情報に不備/);
  });

  test('口座変更から 7 日以内は払えるが既定では選ばない', () => {
    const r = build({ invoices: [inv()], users: [user({ bank_info_updated_at: '2026-11-28T00:00:00Z' })] });
    expect(r.rows[0].payable).toBe(true);
    expect(r.rows[0].default_selected).toBe(false);
    expect(r.rows[0].bank_recent_days_remaining).toBeGreaterThan(0);
  });

  test('口座名義に漢字が混ざる（屋号つき口座）と確認を促す', () => {
    const r = build({ invoices: [inv()], users: [user({ account_holder_kana: '山田商店 ヤマダ タロウ' })] });
    expect(r.rows[0].name_needs_check).toBe(true);
    expect(r.rows[0].warnings.join()).toMatch(/屋号カナ＋氏名カナ/);
  });
});

describe('振込用カナ名義（transfer_holder_kana）の優先', () => {
  test('あれば口座名義より優先し、確認の警告は出さない', () => {
    const b = prep.beneficiaryOf(user({ account_holder_kana: '山田商店 ヤマダ タロウ', transfer_holder_kana: 'ヤマダシヨウテン ヤマダ タロウ' }));
    expect(b.ok).toBe(true);
    expect(b.name_source).toBe('transfer');
    expect(b.name_needs_check).toBe(false);
    expect(b.item.beneficiary_name).toBe('ﾔﾏﾀﾞｼﾖｳﾃﾝ ﾔﾏﾀﾞ ﾀﾛｳ');
  });
  test('無い（列が無い・空）ときは口座名義', () => {
    expect(prep.beneficiaryOf(user()).name_source).toBe('account');
    expect(prep.beneficiaryOf(user({ transfer_holder_kana: '  ' })).name_source).toBe('account');
  });
});

describe('applySelection', () => {
  const rows = () => build({ invoices: [inv({ id: 1, month: 9, payout_amount: 1000 }), inv({ id: 2, month: 10, payout_amount: 2000 })] }).rows;
  test('月を外すと金額を計算し直す', () => {
    const s = prep.applySelection(rows(), [{ user_id: 'u1', months: ['2026-10'] }]);
    expect(s.problems).toEqual([]);
    expect(s.rows[0].amount).toBe(2000);
  });
  test('払えない月・見つからない人は problems', () => {
    expect(prep.applySelection(rows(), [{ user_id: 'u1', months: ['2026-07'] }]).problems).toHaveLength(1);
    expect(prep.applySelection(rows(), [{ user_id: 'nobody' }]).problems).toHaveLength(1);
  });
});

describe('GMOあおぞら 一括振込 CSV', () => {
  const rowsFor = () => build({
    invoices: [inv(), inv({ id: 2, issuer_id: 'u2', payout_amount: 5000 })],
    users: [user(), user({ id: 'u2', full_name: '佐藤 花子', bank_code: '0005', branch_code: '123', account_type: '当座', account_number: '7654321', account_holder_kana: 'サトウ ハナコ' })],
  }).rows;

  test('形式: 銀行4桁,支店3桁,種別1,口座7桁,受取人カナ(半角),金額,,振込依頼人名,  ／ CRLF ／ ヘッダーなし', () => {
    const csv = prep.buildGmoCsv(rowsFor());
    const lines = csv.text.split('\r\n');
    expect(lines[lines.length - 1]).toBe(''); // 最後の行も CRLF で終わる
    expect(csv.text).not.toMatch(/[^\r]\n/);
    const byName = lines.filter(Boolean).sort();
    expect(byName).toContain('0005,123,2,7654321,ｻﾄｳ ﾊﾅｺ,5000,,10ｶﾞﾂﾌﾞﾝ ｶ)ﾊﾙｶﾌｲﾙﾑ,');
    expect(byName).toContain('0310,001,1,0012345,ﾔﾏﾀﾞ ﾀﾛｳ,99790,,10ｶﾞﾂﾌﾞﾝ ｶ)ﾊﾙｶﾌｲﾙﾑ,');
    expect(csv.count).toBe(2);
    expect(csv.total).toBe(104790);
  });

  test('Shift_JIS: 半角カナは 1 バイト（0xA1〜0xDF）', () => {
    const csv = prep.buildGmoCsv([rowsFor().find(r => r.user_id === 'u2')]);
    // ｻ=0xBB ﾄ=0xC4 ｳ=0xB3
    const idx = csv.buffer.indexOf(Buffer.from([0xBB, 0xC4, 0xB3]));
    expect(idx).toBeGreaterThan(0);
    expect(csv.buffer.length).toBe(Buffer.byteLength(csv.text.replace(/[｡-ﾟ]/g, 'x'), 'ascii'));
    expect(csv.buffer.slice(-2)).toEqual(Buffer.from([0x0D, 0x0A]));
    expect(() => prep.encodeShiftJis('漢')).toThrow(/Shift_JIS/);
    // 本物の Shift_JIS デコーダで戻すと元の文字列になる（express の依存の iconv-lite）
    expect(require('iconv-lite').decode(csv.buffer, 'Shift_JIS')).toBe(csv.text);
  });

  test('1 人 1 ファイル: 各ファイル 1 行・同じ形式', () => {
    const files = prep.buildGmoCsvFiles(rowsFor());
    expect(files).toHaveLength(2);
    for (const f of files) {
      expect(f.name).toMatch(/^\d{2}_.+\.csv$/);
      expect(f.buffer.toString('latin1').split('\r\n').filter(Boolean)).toHaveLength(1);
    }
    expect(prep.safeFileName('a/b:c *d')).toBe('a_b_c_d');
  });

  test('金額が 0 以下・空は作らない', () => {
    expect(() => prep.buildGmoCsv([])).toThrow();
    const r = rowsFor()[0];
    expect(() => prep.gmoCsvLine({ ...r, amount: 0 })).toThrow(/振込額/);
  });
});

describe('着金日（振込指定日）', () => {
  test('土日・祝日・12/31・年始は不可', () => {
    expect(prep.validatePaidDate('2026-12-26', TODAY).ok).toBe(false); // 土
    expect(prep.validatePaidDate('2026-11-23', TODAY).ok).toBe(false); // 勤労感謝の日
    expect(prep.validatePaidDate('2026-12-31', TODAY).error).toMatch(/年末年始/);
    expect(prep.validatePaidDate('2027-01-04', TODAY).ok).toBe(true);
  });
  test('平日は OK（未来なら is_future）・形式違い・遠すぎる日は不可', () => {
    const ok = prep.validatePaidDate('2026-12-30', TODAY);
    expect(ok).toMatchObject({ ok: true, value: '2026-12-30', is_future: true, holiday_checked: true });
    expect(prep.validatePaidDate('2026/12/30', TODAY).ok).toBe(false);
    expect(prep.validatePaidDate('2026-02-30', TODAY).ok).toBe(false);
    expect(prep.validatePaidDate('2027-03-31', TODAY).ok).toBe(false);
  });
  test('paid_at は着金日の 0:00 JST', () => {
    expect(prep.paidAtIso('2026-12-30')).toBe('2026-12-29T15:00:00.000Z');
    expect(prep.isoToJstYmd('2026-12-29T15:00:00.000Z')).toBe('2026-12-30');
  });
});

describe('支払い記録（buildPaidPatch）', () => {
  test('複数請求書: invoice_id は先頭・invoice_count・金額は合算・立替経費は expense_amount', () => {
    const r = build({
      invoices: [
        inv({ id: 11, invoice_number: 'A', payout_amount: 60000, total_amount: 55000, withholding_amount: 0, expense_amount: 5000 }),
        inv({ id: 12, invoice_number: 'B', payout_amount: 40000, total_amount: 44000, withholding_amount: 4000 }),
      ],
    });
    const month = r.rows[0].months[0];
    const { patch, insert } = prep.buildPaidPatch({ userId: 'u1', month, paidDate: '2026-12-30', memo: '受付 123', existingMemo: '前のメモ', now: new Date(NOW) });
    expect(patch.status).toBe('paid');
    expect(patch.paid_via).toBe('manual');
    expect(patch.paid_at).toBe('2026-12-29T15:00:00.000Z');
    expect(patch.memo).toBe('前のメモ\n受付 123');
    expect(patch.ledger_snapshot).toMatchObject({ amount: 100000, invoice_id: 11, invoice_count: 2, invoice_number: 'A, B', expense_amount: 5000 });
    expect(insert).toMatchObject({ user_id: 'u1', year: 2026, month: 10, invoice_amount: 100000, status: 'paid' });
    expect(patch).not.toHaveProperty('message_sent_at'); // 連絡は別操作
  });
  test('同じメモは二重に足さない', () => {
    expect(prep.mergeMemo('受付 123', '受付 123')).toBe('受付 123');
    expect(prep.mergeMemo(null, '')).toBeNull();
    // 長いメモでも受付番号は残る
    const long = prep.memoWithReceipt('あ'.repeat(200), '受付 2026-12-30 10:00:00 / 000001');
    expect(long).toHaveLength(200);
    expect(long).toMatch(/000001$/);
  });
});

describe('連絡待ち（着金前に送らない）', () => {
  const users = [user(), user({ id: 'u2', full_name: '佐藤 花子' })];
  test('着金日が来ていない人は送れない・来ている人は 1 人 1 通', () => {
    const q = prep.buildNotifyQueue({
      todayJst: TODAY, users,
      records: [
        { id: 'a', user_id: 'u1', year: 2026, month: 10, status: 'paid', paid_at: prep.paidAtIso('2026-12-30') },
        { id: 'b', user_id: 'u2', year: 2026, month: 9, status: 'paid', paid_at: prep.paidAtIso('2026-11-27') },
        { id: 'c', user_id: 'u2', year: 2026, month: 10, status: 'paid', paid_at: prep.paidAtIso('2026-11-27') },
        { id: 'd', user_id: 'u2', year: 2026, month: 8, status: 'paid', paid_at: prep.paidAtIso('2026-11-27'), message_sent_at: '2026-11-27T00:00:00Z' },
      ],
    });
    const byId = Object.fromEntries(q.map(x => [x.user_id, x]));
    expect(byId.u1.sendable).toBe(false);
    expect(byId.u1.next_landing_date).toBe('2026-12-30');
    expect(byId.u1.text).toBe('');
    expect(byId.u2.sendable).toBe(true);
    expect(byId.u2.records.map(r => r.id)).toEqual(['b', 'c']);
    expect(byId.u2.text).toMatch(/10月分を振り込みました/);
    expect(byId.u2.text).toMatch(/9月分・10月分をあわせて/);
  });
});

describe('通帳に出る振込依頼人名', () => {
  const m = (year, month) => ({ year, month });
  test('月を先頭に・2〜3 か月は並べる（年をまたいでも古い順）・銀行の上限 48 文字以内', () => {
    expect(prep.payerNameFor({ months: [m(2026, 11)] })).toBe('11ｶﾞﾂﾌﾞﾝ ｶ)ﾊﾙｶﾌｲﾙﾑ');
    const three = prep.payerNameFor({ months: [m(2027, 1), m(2026, 11), m(2026, 12)] });
    expect(three).toBe('11.12.1ｶﾞﾂﾌﾞﾝ ｶ)ﾊﾙｶﾌｲﾙﾑ');
    expect(three.length).toBeLessThanOrEqual(48);
    expect(() => prep.encodeShiftJis(three)).not.toThrow();
  });
  test('外部の支払先（月なし）と 4 か月以上は空', () => {
    expect(prep.payerNameFor({ months: [] })).toBe('');
    expect(prep.payerNameFor({ months: [m(2026, 1), m(2026, 2), m(2026, 3), m(2026, 4)] })).toBe('');
  });
});

describe('連絡文の明細', () => {
  const snap = (o = {}) => ({ invoice_count: 1, invoice_number: 'INV-TEST-1', total_amount: 13200, withholding_amount: 1225, expense_amount: 0, ...o });
  const rec = (o = {}) => ({ id: 'a', user_id: 'u1', year: 2026, month: 11, status: 'paid', invoice_amount: 11975, paid_at: prep.paidAtIso('2026-12-30'), ledger_snapshot: snap(), ...o });
  const q = (records, todayJst = '2026-12-30') => prep.buildNotifyQueue({ todayJst, users: [user()], records })[0];

  test('税込・源泉・振込額と、次の支払いの予定が入る', () => {
    const r = q([rec()]);
    expect(r.has_detail).toBe(true);
    expect(r.stale).toBe(false);
    expect(r.text).toBe([
      '今月もお疲れ様でした！', '11月分を振り込みましたので、ご確認をお願いします。', '',
      '【11月分の明細】', '請求書：INV-TEST-1', 'ご請求額（税込）：13,200円', '源泉所得税：−1,225円', 'お振込額：11,975円', '',
      'お支払いは月末締め・翌月末払いなので、12月分は1月末ごろに振り込みます。', '',
      'いつも助かっております！', '来月もどうぞよろしくお願いいたします！',
    ].join('\n'));
  });
  test('立替経費を足す・まとめ払いは合計も出す', () => {
    const r = q([
      rec({ invoice_amount: 14975, ledger_snapshot: snap({ expense_amount: 3000 }) }),
      rec({ id: 'b', month: 10, invoice_amount: 5000, ledger_snapshot: snap({ total_amount: 5000, withholding_amount: 0 }) }),
    ]);
    expect(r.text).toMatch(/10月分・11月分を振り込みました/);
    expect(r.text).toMatch(/立替経費：＋3,000円/);
    expect(r.text).toMatch(/お振込の合計：19,975円/);
  });
  test('控えが無い・1 円でも合わないときは明細を出さず定型文だけ', () => {
    for (const x of [rec({ ledger_snapshot: null }), rec({ invoice_amount: 11976 })]) {
      const r = q([x]);
      expect(r.has_detail).toBe(false);
      expect(r.text).toMatch(/11月分を振り込みました/);
      expect(r.text).not.toMatch(/明細|円/);
    }
  });
  test('別の日に着金した前の月は混ぜない・日がたった分は stale', () => {
    const old = rec({ id: 'b', month: 10, paid_at: prep.paidAtIso('2026-11-30') });
    const r = q([old, rec()]);
    expect(r.records.map(x => x.id)).toEqual(['a']);
    expect(r.text).not.toMatch(/10月分/);
    expect(q([old]).stale).toBe(true);
  });
  test('次の支払い月: 年またぎ・もう過ぎた月は書かない', () => {
    expect(prep.nextPayoutOf({ year: 2026, month: 12, paid_date: '2027-01-29' })).toEqual({ month: 1, pay_month: 2 });
    expect(prep.nextPayoutOf({ year: 2026, month: 10, paid_date: '2026-12-30' })).toBeNull();
  });
});

describe('publicRow（API に返す形）', () => {
  test('口座番号は下 4 桁だけ・内部用の請求書行を落とす', () => {
    const row = build({ invoices: [inv()] }).rows[0];
    const pub = prep.publicRow(row);
    expect(JSON.stringify(pub)).not.toContain('0012345');
    expect(pub.bank.account_number_last4).not.toBe('0012345');
    expect(pub.months[0]).not.toHaveProperty('_invoices');
    expect(pub.months[0].has_record).toBe(false);
  });
});

describe('振込用カナ名義の検証（ADR 060 Stage 3）', () => {
  test('全角カナ OK・半角のプレビュー・空は消す', () => {
    expect(prep.validateTransferKana('ヤマダシヨウテン ヤマダ タロウ')).toEqual({ ok: true, value: 'ヤマダシヨウテン ヤマダ タロウ', preview: 'ﾔﾏﾀﾞｼﾖｳﾃﾝ ﾔﾏﾀﾞ ﾀﾛｳ' });
    expect(prep.validateTransferKana('  ')).toEqual({ ok: true, value: null, preview: null });
  });
  test('漢字・カンマ・30 文字超は保存させない', () => {
    expect(prep.validateTransferKana('山田商店 ヤマダ').ok).toBe(false);
    expect(prep.validateTransferKana('ヤマダ,タロウ').ok).toBe(false);
    expect(prep.validateTransferKana('ア'.repeat(31)).ok).toBe(false);
  });
  test('publicRow に振込用カナ名義を載せる', () => {
    const row = build({ invoices: [inv()], users: [user({ transfer_holder_kana: 'ヤマダ タロウ' })] }).rows[0];
    expect(prep.publicRow(row)).toMatchObject({ kind: 'member', transfer_holder_kana: 'ヤマダ タロウ', name_source: 'transfer' });
  });
});

describe('外部の支払先（ADR 060 Stage 3）', () => {
  const P1 = '11111111-1111-1111-1111-111111111111';
  const P2 = '22222222-2222-2222-2222-222222222222';
  const payees = [
    { id: P1, name: '株式会社エー', is_active: true, bank_code: '5', branch_code: '12', account_type: '普通', account_number: '1234567', account_holder_kana: 'カ）エー', bank_info_updated_at: '2026-01-01T00:00:00Z' },
    { id: P2, name: '外注 ビー', is_active: true },
  ];
  const payments = [
    { id: 'a1', payee_id: P1, year: 2026, month: 11, title: '撮影補助', amount: 30000, due_date: '2026-12-25', invoice_status: 'received', status: 'unpaid' },
    { id: 'a2', payee_id: P1, year: 2026, month: 11, title: '機材', amount: 5000, due_date: null, invoice_status: 'none', status: 'unpaid' },
    { id: 'b1', payee_id: P2, year: 2026, month: 11, title: '編集', amount: 20000, due_date: '2026-11-20', invoice_status: 'none', status: 'unpaid' },
    { id: 'z9', payee_id: P2, year: 2026, month: 10, title: '済み', amount: 1, status: 'paid' },
  ];
  const rows = () => prep.buildExternalRows({ payees, payments, todayJst: TODAY, now: NOW });

  test('相手ごとに 1 行・未払いだけ・既定では選ばない', () => {
    const r = rows();
    expect(r.map(x => x.display_name)).toEqual(['外注 ビー', '株式会社エー']);
    const a = r.find(x => x.payee_id === P1);
    expect(a).toMatchObject({ kind: 'external', amount: 35000, payable: true, default_selected: false });
    expect(a.beneficiary).toMatchObject({ bank_code: '0005', branch_code: '012', account_number: '1234567' });
    expect(a.warnings.join()).toMatch(/請求書をまだ受け取っていません/);
  });

  test('口座の無い相手は CSV に入れられない・期限切れを知らせる', () => {
    const b = rows().find(x => x.payee_id === P2);
    expect(b.payable).toBe(false);
    expect(b.errors.join()).toMatch(/口座が登録されていません/);
    expect(b.warnings.join()).toMatch(/支払期限（2026-11-20）を過ぎています/);
  });

  test('支払予定の id で絞る・払えない相手や一覧に無い id は problems', () => {
    const ok = prep.applyExternalSelection(rows(), ['a1']);
    expect(ok.problems).toEqual([]);
    expect(ok.rows[0].amount).toBe(30000);
    const csv = prep.buildGmoCsv(ok.rows);
    expect(csv.text).toBe('0005,012,1,1234567,ｶ)ｴ-,30000,,,\r\n');
    expect(prep.applyExternalSelection(rows(), ['b1']).problems.join()).toMatch(/口座/);
    expect(prep.applyExternalSelection(rows(), ['z9']).problems.join()).toMatch(/未払いの一覧にありません/);
  });

  test('API に返す形は口座番号の全桁を含まない', () => {
    const pub = prep.publicExternalRow(rows().find(x => x.payee_id === P1));
    expect(JSON.stringify(pub)).not.toContain('1234567');
    expect(pub.payments[0].invoice_status_label).toBe('請求書あり');
  });

  test('支払先の入力: 口座は任意・入れるなら振込に使える形', () => {
    expect(prep.validateExternalPayee({ name: '外注 シー' })).toMatchObject({ ok: true, value: { name: '外注 シー', payee_kind: 'business' } });
    expect(prep.validateExternalPayee({ name: '' }).ok).toBe(false);
    expect(prep.validateExternalPayee({ name: 'x', bank_code: '5', branch_code: '', account_type: '普通', account_number: '1', account_holder_kana: 'エ' }).error).toMatch(/支店コード/);
    const ok = prep.validateExternalPayee({ name: 'x', bank_code: '5', branch_code: '1', account_type: '普通', account_number: '1', account_holder_kana: 'エー' });
    expect(ok.ok).toBe(true);
    // 口座の項目を全部空で送ると口座を消す
    expect(prep.validateExternalPayee({ bank_code: '', account_number: '' }, { partial: true }).value).toMatchObject({ bank_code: null, account_number: null });
  });

  test('支払予定の入力', () => {
    const base = { payee_id: P1, year: 2026, month: 11, title: '撮影', amount: 1000 };
    expect(prep.validateExternalPayment(base)).toMatchObject({ ok: true, value: { invoice_status: 'none', due_date: null } });
    expect(prep.validateExternalPayment({ ...base, amount: 0 }).ok).toBe(false);
    expect(prep.validateExternalPayment({ ...base, amount: 1.5 }).ok).toBe(false);
    expect(prep.validateExternalPayment({ ...base, payee_id: 'x' }).ok).toBe(false);
    expect(prep.validateExternalPayment({ ...base, invoice_status: 'foo' }).ok).toBe(false);
    expect(prep.validateExternalPayment({ amount: 5 }, { partial: true }).value).toEqual({ amount: 5 });
  });
});
