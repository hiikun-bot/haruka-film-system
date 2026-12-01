// 請求書の自動点検（ADR 058）の純関数テスト。
const IR = require('../../utils/invoice-review');
const IE = require('../../utils/invoice-editor');

const okIssuer = (over = {}) => ({
  id: 'u1', full_name: '山田 花子', nickname: 'はな', business_type: 'sole_proprietor',
  bank_code: '0310', branch_code: '101', account_type: '普通', account_number: '1234567', account_holder_kana: 'ヤマダ ハナコ',
  ...over,
});
const crItem = (over = {}) => ({
  id: 'it1', creative_id: 'c1', cost_type: 'base_fee', creative_label: 'A社_15s_001', label: 'A社｜A社_15s_001',
  unit_price: 5000, quantity: 1, total_amount: 5000, original_unit_price: 5000, ...over,
});
// 明細から請求書の合計を正しく作る（新方式）
const exclusiveInvoice = (items, over = {}) => {
  const withholding = over.withholding_enabled !== false;
  const t = IE.computeTotals(items, { withholding_enabled: withholding });
  return {
    id: 'inv1', invoice_number: 'INV-1', issuer_id: 'u1', status: 'submitted', year: 2026, month: 10, tax_mode: 'exclusive',
    withholding_enabled: withholding, subtotal_amount: t.subtotal, tax_amount: t.tax, total_amount: t.total,
    withholding_amount: t.withholding, payout_amount: t.payout, ...over,
  };
};
const review = (items, invOver = {}, extra = {}) => IR.reviewInvoice({
  invoice: exclusiveInvoice(items, invOver), items, issuer: okIssuer(), exclusiveFromYm: '2026-10', ...extra,
});
const codes = (r) => r.findings.map(f => f.code);

describe('reviewInvoice: 問題なし', () => {
  test('検算が合い、源泉あり、単価が参考どおり、口座 OK なら ok', () => {
    const r = review([crItem(), crItem({ id: 'it2', creative_id: 'c2', creative_label: 'A社_15s_002' })]);
    expect(r).toEqual({ level: 'ok', findings: [] });
  });

  test('作業時間報告・一式（分割支払）の行、領収書つきの立替経費は ok のまま', () => {
    const items = [
      crItem(),
      { id: 'h1', creative_id: null, cost_type: 'hourly_fee', label: '時間報酬', unit_price: 12000, quantity: 1, total_amount: 12000 },
      { id: 'i1', creative_id: null, cost_type: 'installment_fee', label: 'LP一式 1/2', unit_price: 50000, quantity: 1, total_amount: 50000 },
      { id: 'e1', creative_id: null, cost_type: 'expense', label: 'タクシー代', unit_price: 2300, quantity: 1, total_amount: 2300,
        expense_date: '2026-10-25', expense_payee: '○○交通', receipt_status: 'attached', receipt_file_id: 'drive1' },
    ];
    expect(review(items).level).toBe('ok');
  });

  test('法人のメンバーは源泉「なし」でも指摘しない', () => {
    const items = [crItem()];
    const r = IR.reviewInvoice({ invoice: exclusiveInvoice(items, { withholding_enabled: false }), items, issuer: okIssuer({ business_type: 'corporation' }) });
    expect(r.level).toBe('ok');
  });
});

describe('reviewInvoice: 1. 検算', () => {
  test('請求書の合計が明細と合わなければ ng（どの項目がいくら違うかを出す）', () => {
    const r = review([crItem()], { total_amount: 9999, payout_amount: 1 });
    expect(r.level).toBe('ng');
    const f = r.findings.find(x => x.code === 'TOTAL_MISMATCH');
    expect(f.message).toContain('税込: 請求書 9,999円 / 明細から計算 5,500円');
    expect(f.message).toContain('差引お振込額');
    expect(f.message).not.toContain('消費税'); // 合っている項目は出さない
  });

  test('源泉「なし」なのに源泉額が入っている（＝再計算と合わない）と ng', () => {
    const items = [crItem()];
    const inv = { ...exclusiveInvoice(items), withholding_enabled: false }; // 金額は「あり」のまま
    const r = IR.reviewInvoice({ invoice: inv, items, issuer: okIssuer() });
    expect(codes(r)).toEqual(expect.arrayContaining(['TOTAL_MISMATCH', 'WITHHOLDING_OFF']));
    expect(r.level).toBe('ng');
  });

  test('行の金額が 単価×数量 と合わなければ ng', () => {
    const r = review([crItem({ total_amount: 6000 })]);
    expect(codes(r)).toContain('ITEM_AMOUNT_MISMATCH');
    expect(r.findings.find(f => f.code === 'ITEM_AMOUNT_MISMATCH').item_id).toBe('it1');
    expect(r.level).toBe('ng');
  });

  test('明細が 1 行も無い請求書は ng', () => {
    const r = IR.reviewInvoice({ invoice: { id: 'x', tax_mode: 'exclusive', total_amount: 0 }, items: [], issuer: okIssuer() });
    expect(codes(r)).toEqual(['EMPTY']);
    expect(r.level).toBe('ng');
  });

  test('旧方式（内税）は明細の合計＝請求額。合わなければ warn（古い請求書は手直しがあり得るので ng にしない）', () => {
    const items = [{ id: 'a', creative_id: 'c1', cost_type: 'base_fee', creative_label: 'x', unit_price: 5000, total_amount: 5000, original_unit_price: 5000 }];
    const base = { id: 'old', tax_mode: 'inclusive', year: 2026, month: 6, issuer_id: 'u1' };
    expect(IR.reviewInvoice({ invoice: { ...base, total_amount: 5000 }, items, issuer: okIssuer(), exclusiveFromYm: '2026-10' }).level).toBe('ok');
    const r = IR.reviewInvoice({ invoice: { ...base, total_amount: 7000 }, items, issuer: okIssuer(), exclusiveFromYm: '2026-10' });
    expect(codes(r)).toEqual(['LEGACY_TOTAL_MISMATCH']);
    expect(r.level).toBe('warn');
  });
});

describe('reviewInvoice: 2. 源泉徴収', () => {
  test('新方式で源泉「なし」（個人）は warn', () => {
    const r = review([crItem()], { withholding_enabled: false });
    expect(codes(r)).toEqual(['WITHHOLDING_OFF']);
    expect(r.level).toBe('warn');
  });

  test('新方式の月なのに旧方式（内税）で作られていたら warn', () => {
    const items = [{ id: 'a', creative_id: 'c1', cost_type: 'base_fee', creative_label: 'x', unit_price: 5000, total_amount: 5000, original_unit_price: 5000 }];
    const r = IR.reviewInvoice({ invoice: { id: 'o', tax_mode: 'inclusive', year: 2026, month: 10, total_amount: 5000 }, items, issuer: okIssuer(), exclusiveFromYm: '2026-10' });
    expect(codes(r)).toEqual(['LEGACY_TAX_MODE']);
  });
});

describe('reviewInvoice: 3. 二重請求', () => {
  const other = (over = {}) => ({ creative_id: 'c1', cost_type: 'base_fee', invoice_id: 'inv0', invoice_number: 'INV-0', status: 'approved', year: 2026, month: 9, ...over });

  test('同じ CR × 同じ役割が、同じ人の提出済み・承認済みの請求書にあれば ng', () => {
    const r = review([crItem()], {}, { sameIssuerRows: [other()] });
    const f = r.findings.find(x => x.code === 'DUPLICATE_BILLED');
    expect(f.message).toContain('INV-0・2026年9月分');
    expect(f.item_id).toBe('it1');
    expect(r.level).toBe('ng');
  });

  test('相手が差し戻し・ロック解除中なら warn', () => {
    const r = review([crItem()], {}, { sameIssuerRows: [other({ status: 'rejected' })] });
    expect(codes(r)).toEqual(['DUPLICATE_RETURNED']);
    expect(r.level).toBe('warn');
  });

  test('役割が違う・自分自身の請求書の行は数えない', () => {
    const r = review([crItem()], {}, { sameIssuerRows: [other({ cost_type: 'director_fee' }), other({ invoice_id: 'inv1' })] });
    expect(r.level).toBe('ok');
  });

  test('同じ請求書の中で同じ CR × 同じ役割が 2 行あれば ng', () => {
    const r = review([crItem(), crItem({ id: 'it2' })]);
    expect(codes(r)).toContain('DUPLICATE_IN_INVOICE');
    expect(r.level).toBe('ng');
  });

  test('人をまたいだ疑い（渡された分）は warn', () => {
    const r = review([crItem()], {}, { crossFindings: [{ item_id: 'it1', message: '重なっている疑い' }] });
    expect(r.findings).toEqual([{ code: 'CROSS_MEMBER_DUPLICATE', level: 'warn', message: '重なっている疑い', item_id: 'it1' }]);
    expect(r.level).toBe('warn');
  });
});

describe('reviewInvoice: 4. 単価', () => {
  test('参考単価より高い行は warn（理由を添える）', () => {
    const r = review([crItem({ unit_price: 8000, total_amount: 8000, price_change_reason: '尺が長いため' })]);
    expect(codes(r)).toEqual(['PRICE_OVER_REFERENCE']);
    expect(r.findings[0].message).toContain('単価 8,000円 が参考単価 5,000円 より高いです（理由: 尺が長いため）');
    expect(r.level).toBe('warn');
  });

  test('参考単価より低い行も warn', () => {
    const r = review([crItem({ unit_price: 3000, total_amount: 3000 })]);
    expect(codes(r)).toEqual(['PRICE_UNDER_REFERENCE']);
  });

  test('参考単価が無い（0 / null）行は比べない', () => {
    expect(review([crItem({ original_unit_price: null })]).level).toBe('ok');
    expect(review([crItem({ original_unit_price: 0 })]).level).toBe('ok');
  });

  test('HFS外（手入力）の行は warn', () => {
    const r = review([crItem(), { id: 'm1', creative_id: null, cost_type: 'manual', label: '撮影補助', unit_price: 3000, quantity: 2, total_amount: 6000, manual_reason: '現場対応' }]);
    expect(codes(r)).toEqual(['MANUAL_LINE']);
    expect(r.findings[0].message).toContain('6,000円・理由: 現場対応');
  });

  test('過払いの調整の行は warn', () => {
    const r = review([crItem(), { id: 'ad', creative_id: null, cost_type: 'adjustment', label: '10月分の調整', unit_price: 1000, quantity: 1, total_amount: -1000, manual_reason: '二重受取' }]);
    expect(codes(r)).toEqual(['ADJUSTMENT_LINE']);
  });

  test('0円の行は warn', () => {
    const r = review([crItem(), crItem({ id: 'z', creative_id: 'c9', unit_price: 0, total_amount: 0, original_unit_price: 0 })]);
    expect(codes(r)).toEqual(['ZERO_AMOUNT']);
  });
});

describe('reviewInvoice: 5. 立替経費の領収書', () => {
  const exp = (over = {}) => ({ id: 'e1', creative_id: null, cost_type: 'expense', label: '駐車場代', unit_price: 800, quantity: 1, total_amount: 800, expense_date: '2026-10-25', expense_payee: 'タイムズ', ...over });

  test('「領収書なし」（理由つき）は warn で、本人の理由を出す', () => {
    const r = review([crItem(), exp({ receipt_status: 'missing', receipt_missing_reason: '紛失' })]);
    expect(codes(r)).toEqual(['RECEIPT_MISSING']);
    expect(r.findings[0].message).toContain('本人の理由: 紛失');
  });

  test('状態が無い・添付と言いつつファイルが無い行も warn', () => {
    expect(codes(review([crItem(), exp()]))).toEqual(['RECEIPT_MISSING']);
    expect(codes(review([crItem(), exp({ receipt_status: 'attached', receipt_file_id: '' })]))).toEqual(['RECEIPT_MISSING']);
  });

  test('領収書の列が無い環境（requireReceipt=false）では見ない', () => {
    expect(review([crItem(), exp()], {}, { requireReceipt: false }).level).toBe('ok');
  });
});

describe('reviewInvoice: 6. 口座', () => {
  test('口座情報が総合振込の形式で NG なら ng（入力値は文面に出さない）', () => {
    const items = [crItem()];
    const r = IR.reviewInvoice({ invoice: exclusiveInvoice(items), items, issuer: okIssuer({ bank_code: '99999', branch_code: null }) });
    const f = r.findings.find(x => x.code === 'BANK_INFO_NG');
    expect(f.message).toContain('銀行コードが不正です');
    expect(f.message).toContain('支店コードが未設定です');
    expect(f.message).not.toContain('99999');
    expect(r.level).toBe('ng');
  });

  test('発行者が見つからなければ ng', () => {
    const items = [crItem()];
    expect(codes(IR.reviewInvoice({ invoice: exclusiveInvoice(items), items, issuer: null }))).toEqual(['ISSUER_MISSING']);
  });
});

describe('reviewInvoices: まとめて点検', () => {
  const inv = (id, issuerId, items, over = {}) => ({ ...exclusiveInvoice(items, { id, issuer_id: issuerId, invoice_number: id.toUpperCase(), ...over }), invoice_items: items, issuer: okIssuer({ id: issuerId }) });
  const usersById = new Map([['u1', { full_name: '山田 花子', nickname: 'はな' }], ['u2', { full_name: '佐藤 次郎', nickname: '' }]]);

  test('同じ人のほかの請求書（承認済み）にある行は ng。別の CR だけの請求書は ok', () => {
    const a = inv('a', 'u1', [crItem({ id: 'a1' })]);
    const b = inv('b', 'u1', [crItem({ id: 'b1', creative_id: 'c2' })]);
    const related = [
      { id: 'old1', invoice_id: 'old', creative_id: 'c1', cost_type: 'base_fee', total_amount: 5000, inv: { id: 'old', status: 'approved', issuer_id: 'u1', invoice_number: 'OLD', year: 2026, month: 9, invoice_type: 'member' } },
      // 自分自身の行・下書き・クライアント宛ての請求書は数えない
      { id: 'a1', invoice_id: 'a', creative_id: 'c1', cost_type: 'base_fee', total_amount: 5000, inv: { id: 'a', status: 'submitted', issuer_id: 'u1', invoice_number: 'A', year: 2026, month: 10, invoice_type: 'member' } },
      { id: 'd1', invoice_id: 'dr', creative_id: 'c2', cost_type: 'base_fee', total_amount: 5000, inv: { id: 'dr', status: 'draft', issuer_id: 'u1', invoice_number: 'DR', year: 2026, month: 10, invoice_type: 'member' } },
      { id: 'cl1', invoice_id: 'cl', creative_id: 'c2', cost_type: 'base_fee', total_amount: 9000, inv: { id: 'cl', status: 'submitted', issuer_id: 'u1', invoice_number: 'C-1', year: 2026, month: 10, invoice_type: 'client' } },
    ];
    const out = IR.reviewInvoices({ invoices: [a, b], relatedRows: related, usersById });
    expect(out.get('a').level).toBe('ng');
    expect(out.get('a').findings.map(f => f.code)).toEqual(['DUPLICATE_BILLED']);
    expect(out.get('b')).toEqual({ level: 'ok', findings: [] });
  });

  test('点検対象どうしで同じ CR × 同じ役割を出していたら、両方とも ng', () => {
    const a = inv('a', 'u1', [crItem({ id: 'a1' })]);
    const b = inv('b', 'u1', [crItem({ id: 'b1' })]);
    const row = (it, v) => ({ id: it.id, invoice_id: v.id, creative_id: 'c1', cost_type: 'base_fee', total_amount: 5000, inv: { id: v.id, status: 'submitted', issuer_id: 'u1', invoice_number: v.invoice_number, year: 2026, month: 10, invoice_type: null } });
    const out = IR.reviewInvoices({ invoices: [a, b], relatedRows: [row(a.invoice_items[0], a), row(b.invoice_items[0], b)], usersById });
    expect(out.get('a').level).toBe('ng');
    expect(out.get('b').level).toBe('ng');
  });

  test('別の人が同じ CR・同じ役割を請求していたら、どちらにも warn（相手の名前と請求書番号つき）', () => {
    const a = inv('a', 'u1', [crItem({ id: 'a1' })]);
    const related = [
      { id: 'x1', invoice_id: 'x', creative_id: 'c1', cost_type: 'base_fee', creative_label: 'A社_15s_001', unit_price: 5000, quantity: 1, total_amount: 5000,
        inv: { id: 'x', status: 'approved', issuer_id: 'u2', invoice_number: 'INV-X', year: 2026, month: 9, invoice_type: 'member' } },
    ];
    const out = IR.reviewInvoices({ invoices: [a], relatedRows: related, usersById });
    const r = out.get('a');
    expect(r.level).toBe('warn');
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0].code).toBe('CROSS_MEMBER_DUPLICATE');
    expect(r.findings[0].message).toContain('佐藤 次郎さんの請求書（INV-X・2026年9月分）');
    expect(r.findings[0].item_id).toBe('a1');
  });

  test('別の人の相手が差し戻し中なら、人をまたいだ疑いには数えない', () => {
    const a = inv('a', 'u1', [crItem({ id: 'a1' })]);
    const related = [{ id: 'x1', invoice_id: 'x', creative_id: 'c1', cost_type: 'base_fee', total_amount: 5000, inv: { id: 'x', status: 'rejected', issuer_id: 'u2', invoice_number: 'INV-X', year: 2026, month: 9, invoice_type: 'member' } }];
    expect(IR.reviewInvoices({ invoices: [a], relatedRows: related, usersById }).get('a').level).toBe('ok');
  });
});

describe('summarizeStale: 過去月に残っている承認待ち', () => {
  const rows = [
    { year: 2026, month: 10 }, { year: 2026, month: 10 },
    { year: 2026, month: 9 }, { year: 2026, month: 6 }, { year: 2026, month: 6 }, { year: null, month: null },
  ];

  test('いまの対象月（先月・JST）より前を数える。「◯月分以前」は残りのうち一番新しい月', () => {
    const s = IR.summarizeStale(rows, '2026-11-30T03:00:00Z'); // JST 11/30 12:00 → 対象は 10 月分
    expect(s.before_ym).toBe('2026-10');
    expect(s.count).toBe(4);
    expect(s.latest).toEqual({ year: 2026, month: 9 });
    expect(s.months).toEqual([
      { year: 2026, month: 9, count: 1 }, { year: 2026, month: 6, count: 2 }, { year: null, month: null, count: 1 },
    ]);
  });

  test('月の境目は JST（UTC ではまだ 11/30 でも、JST で 12/1 なら 10 月分が「残り」になる）', () => {
    const s = IR.summarizeStale(rows, '2026-11-30T15:30:00Z'); // JST 12/1 00:30
    expect(s.before_ym).toBe('2026-11');
    expect(s.count).toBe(6);
    expect(s.latest).toEqual({ year: 2026, month: 10 });
  });

  test('年をまたぐ（1 月は前年 12 月分が対象）・残りが無ければ 0 件', () => {
    const s = IR.summarizeStale([{ year: 2026, month: 12 }, { year: 2026, month: 11 }], '2027-01-10T00:00:00Z');
    expect(s.before_ym).toBe('2026-12');
    expect(s.count).toBe(1);
    expect(IR.summarizeStale([{ year: 2026, month: 10 }], '2026-11-30T03:00:00Z')).toMatchObject({ count: 0, latest: null, months: [] });
  });
});

describe('billedAmountOf / userLabel', () => {
  test('新方式は 税込＋立替経費、旧方式は total_amount', () => {
    const items = [crItem(), { id: 'e', creative_id: null, cost_type: 'expense', label: 'x', unit_price: 800, quantity: 1 }];
    expect(IR.billedAmountOf(exclusiveInvoice(items), items)).toBe(5500 + 800);
    expect(IR.billedAmountOf({ tax_mode: 'inclusive', total_amount: 7000 }, [])).toBe(7000);
  });
  test('名前は「ニックネーム（名前）」', () => {
    expect(IR.userLabel({ nickname: 'はな', full_name: '山田 花子' })).toBe('はな（山田 花子）');
    expect(IR.userLabel({ nickname: '', full_name: '山田 花子' })).toBe('山田 花子');
    expect(IR.userLabel(null)).toBe('');
  });
});
