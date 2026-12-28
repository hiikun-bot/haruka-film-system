// 候補一覧で「はじめはチェックを付けない」行（ADR 046 追補 2026-12-28）
const IE = require('../../utils/invoice-editor');
const cr = (file_name, ...makers) => ({ file_name, creative_assignments: makers.map(id => ({ user_id: id, role: 'editor' })) });
const D = [{ cost_type: 'director_fee' }];

describe('uncheckedReason', () => {
  test('自分が制作し、D費だけが残っている → 理由を返す', () => {
    expect(IE.uncheckedReason(cr('D-992-4', 'u1'), 'u1', D, [])).toContain('ご自身が制作した作品');
  });
  test('ほかの人の制作・制作費も未請求 → チェックを付ける', () => {
    expect(IE.uncheckedReason(cr('D-992-4', 'e1'), 'u1', D, [])).toBe('');
    expect(IE.uncheckedReason(cr('D-992-4', 'u1'), 'u1', [{ cost_type: 'base_fee' }, ...D], [])).toBe('');
  });
  test('HFS外の行に同じ名前がある → 何月分かを返す', () => {
    const lines = [{ text: '001_ショート動画_261014_未確定（後で設定） _mv_1080_1920_v1 ディレクション費', month: 10 }];
    expect(IE.uncheckedReason(cr('001_ショート動画_261014_未確定（後で設定）_mv_1080_1920_v1', 'e1'), 'u1', D, lines)).toContain('10月分');
    expect(IE.uncheckedReason(cr('001_ショート動画_261018_未確定（後で設定）_mv_1080_1920_v1', 'e1'), 'u1', D, lines)).toBe('');
  });
});

test('containsName: 似た番号や短い名前には当てない', () => {
  expect(IE.containsName('D-55-1 ディレクション費', 'D-55-1.mp4')).toBe(true);
  expect(IE.containsName('D-55-10 ディレクション費', 'D-55-1')).toBe(false);
  expect(IE.containsName('D-55-1-2 ディレクション費', 'D-55-1')).toBe(false);
  expect(IE.containsName('001_ショート動画_261014 D費', '001_ショート動画')).toBe(false);
  expect(IE.containsName('K_46_1_ディレクション費', 'K_46_1')).toBe(true);
  expect(IE.containsName('動画のD費', '動画')).toBe(false);
  expect(IE.containsName('何か', '')).toBe(false);
});
