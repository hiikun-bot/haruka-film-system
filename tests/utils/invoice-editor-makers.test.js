// 制作した人の表示（ADR 046 追補 2026-12-27）
const IE = require('../../utils/invoice-editor');

test('makerIds: D / P / Wチェックを除いた担当・重複なし', () => {
  const c = { creative_assignments: [
    { user_id: 'e1', role: 'editor' }, { user_id: 'd1', role: 'director' }, { user_id: 'p1', role: 'producer' },
    { user_id: 'w1', role: 'wcheck' }, { user_id: 'd1', role: 'director_as_editor' }, { user_id: 'e1', role: 'designer' }, null,
  ] };
  expect(IE.makerIds(c)).toEqual(['e1', 'd1']);
  expect(IE.makerIds(null)).toEqual([]);
});

test('makersText: 名前・担当なし・対象外', () => {
  expect(IE.makersText(['A', 'B'])).toBe('🎬 制作: Aさん・Bさん');
  expect(IE.makersText([])).toBe('🎬 制作: 担当の登録なし');
  expect(IE.makersText(null)).toBe('');
  expect(IE.makersText(undefined)).toBe('');
});

test('HFS外の行 1 行だけの請求書でも金額を計算できる', () => {
  const t = IE.computeTotals([{ creative_id: null, cost_type: null, unit_price: 30000, quantity: 1 }], { withholding_enabled: true });
  expect(t.total).toBe(33000);
  expect(t.payout).toBe(29937);
});
