// 請求書の振込先に出す支店名の表記（「支店」の二重表示を防ぐ）。PDF のモデルまで通して確かめる
const { branchLabel, branchLine } = require('../../utils/bank-branch-label');
const { buildInvoicePdfModel } = require('../../utils/invoice-pdf');

describe('branchLabel', () => {
  test('「支店」で終わっていれば足さない（二重にしない）', () => {
    expect(branchLabel('かわせみ支店')).toBe('かわせみ支店');
    expect(branchLabel('リズム支店')).toBe('リズム支店');
  });

  test('「出張所」「営業部」「本店」で終わっていても足さない', () => {
    expect(branchLabel('駅前出張所')).toBe('駅前出張所');
    expect(branchLabel('法人営業部')).toBe('法人営業部');
    expect(branchLabel('本店営業部')).toBe('本店営業部');
    expect(branchLabel('本店')).toBe('本店');
  });

  test('「支店」なしで登録されていれば補う', () => {
    expect(branchLabel('ピアノ')).toBe('ピアノ支店');
    expect(branchLabel('タクト')).toBe('タクト支店');
    expect(branchLabel('神戸')).toBe('神戸支店');
  });

  test('前後の空白（全角含む）は落としてから判定する', () => {
    expect(branchLabel('  かわせみ支店　')).toBe('かわせみ支店');
    expect(branchLabel('　ピアノ ')).toBe('ピアノ支店');
  });

  test('途中に「支店」を含むだけなら補う（末尾だけを見る）', () => {
    expect(branchLabel('支店前')).toBe('支店前支店');
  });

  test('空・未設定は空文字', () => {
    expect(branchLabel('')).toBe('');
    expect(branchLabel('   ')).toBe('');
    expect(branchLabel(null)).toBe('');
    expect(branchLabel(undefined)).toBe('');
  });
});

describe('branchLine', () => {
  test('支店コードがあればかっこで添える', () => {
    expect(branchLine('かわせみ支店', '007')).toBe('かわせみ支店 (007)');
    expect(branchLine('ピアノ', '201')).toBe('ピアノ支店 (201)');
  });

  test('支店コードが無ければ支店名だけ・支店名が無ければ空', () => {
    expect(branchLine('リズム支店', null)).toBe('リズム支店');
    expect(branchLine('リズム支店', '')).toBe('リズム支店');
    expect(branchLine('', '007')).toBe('');
    expect(branchLine(null, null)).toBe('');
  });
});

describe('請求書 PDF の振込先（buildInvoicePdfModel の bank_lines）', () => {
  const invoice = (issuerOver, invOver = {}) => ({
    id: 'inv-1', invoice_number: 'INV-202611-001', year: 2026, month: 11, total_amount: 11000, issued_at: null, notes: '',
    projects: null,
    issuer: {
      id: 'u1', full_name: 'テスト 太郎', bank_name: 'テスト銀行', bank_code: '0001', branch_name: '神戸', branch_code: '500',
      account_type: '普通', account_number: '1234567', account_holder_kana: 'テスト タロウ', ...issuerOver,
    },
    invoice_items: [{ id: 'i1', creative_id: null, label: '作業', quantity: 1, unit: '式', unit_price: 11000, total_amount: 11000, sort_order: 0 }],
    ...invOver,
  });
  const exclusive = { status: 'submitted', tax_mode: 'exclusive', withholding_enabled: true, subtotal_amount: 10000, tax_amount: 1000, total_amount: 11000, withholding_amount: 1021, payout_amount: 9979 };

  test('旧方式: 「かわせみ支店」は「かわせみ支店支店」にならない', () => {
    const m = buildInvoicePdfModel(invoice({ branch_name: 'かわせみ支店', branch_code: '007' }));
    expect(m.bank_lines[1]).toBe('かわせみ支店 (007)');
    expect(m.bank_lines.join('\n')).not.toMatch(/支店支店/);
  });

  test('新方式（税抜＋源泉）でも同じ', () => {
    const m = buildInvoicePdfModel(invoice({ branch_name: 'かわせみ支店', branch_code: '007' }, exclusive));
    expect(m.bank_lines[1]).toBe('かわせみ支店 (007)');
    const m2 = buildInvoicePdfModel(invoice({ branch_name: 'ピアノ', branch_code: null }, exclusive));
    expect(m2.bank_lines[1]).toBe('ピアノ支店');
  });

  test('「支店」なしの登録は従来どおり「支店」が付く', () => {
    const m = buildInvoicePdfModel(invoice({}));
    expect(m.bank_lines[1]).toBe('神戸支店 (500)');
  });

  test('支店名が無ければ支店の行そのものを出さない', () => {
    const m = buildInvoicePdfModel(invoice({ branch_name: null, branch_code: '500' }));
    expect(m.bank_lines).toEqual(['テスト銀行 (0001)', '普通 1234567', '口座名義：テスト タロウ']);
  });
});
