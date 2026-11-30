// 請求書の発行者の口座が振込ファイルを作れる状態か（銀行コード・支店コードの未設定など）を早めに知らせる部品
const { bankWarningsOf, loadBankWarnings, BANK_CHECK_COLUMNS } = require('../../utils/invoice-bank-warnings');
const { buildBeneficiary } = require('../../utils/zengin-format');

const okUser = { id: 'u-ok', bank_code: '0036', branch_code: '201', account_type: '普通', account_number: '1234567', account_holder_kana: 'テスト タロウ' };

describe('bankWarningsOf', () => {
  test('そろっていれば空', () => {
    expect(bankWarningsOf(okUser)).toEqual([]);
  });

  test('銀行名・支店名・口座番号はあるが、銀行コード・支店コードが未設定（月末に発覚した実例の形）', () => {
    const w = bankWarningsOf({ ...okUser, bank_name: 'テスト銀行', branch_name: 'ピアノ', bank_code: null, branch_code: null });
    expect(w).toEqual(['銀行コードが未設定です', '支店コードが未設定です']);
  });

  test('支店コードだけ空', () => {
    expect(bankWarningsOf({ ...okUser, branch_name: 'リズム支店', branch_code: '' })).toEqual(['支店コードが未設定です']);
  });

  test('振込ファイルを作るときの判定（buildBeneficiary）と必ず同じ結果になる', () => {
    const cases = [okUser, { ...okUser, bank_code: null }, { ...okUser, account_number: '' }, { ...okUser, account_type: null }, { ...okUser, account_holder_kana: '' }, {}];
    for (const u of cases) {
      const b = buildBeneficiary(u);
      expect(bankWarningsOf(u)).toEqual(b.ok ? [] : b.errors);
    }
  });

  test('行が無い（判定できない）ときは警告にしない', () => {
    expect(bankWarningsOf(null)).toEqual([]);
    expect(bankWarningsOf(undefined)).toEqual([]);
  });
});

describe('loadBankWarnings', () => {
  const fakeSupabase = (rows, { error = null, calls = [] } = {}) => ({
    calls,
    from(table) {
      return {
        select(cols) {
          return {
            in: async (col, ids) => {
              calls.push({ table, cols, col, ids });
              if (error) return { data: null, error };
              return { data: rows.filter(r => ids.includes(r[col])), error: null };
            },
          };
        },
      };
    },
  });

  test('問題のある人だけ Map に入る・発行者が何人でも 1 クエリ（N+1 にしない）', async () => {
    const sb = fakeSupabase([okUser, { ...okUser, id: 'u-ng', bank_code: null, branch_code: null }]);
    const map = await loadBankWarnings(sb, ['u-ok', 'u-ng', 'u-ok', null, 'u-ng']);
    expect([...map.keys()]).toEqual(['u-ng']);
    expect(map.get('u-ng')).toEqual(['銀行コードが未設定です', '支店コードが未設定です']);
    expect(sb.calls).toHaveLength(1);
    expect(sb.calls[0]).toMatchObject({ table: 'users', col: 'id', ids: ['u-ok', 'u-ng'] });
  });

  test('読むのは判定に要る列だけ（銀行名・支店名は読まない）', async () => {
    const sb = fakeSupabase([okUser]);
    await loadBankWarnings(sb, ['u-ok']);
    expect(sb.calls[0].cols).toBe(BANK_CHECK_COLUMNS);
    expect(BANK_CHECK_COLUMNS.split(',').map(s => s.trim()).sort())
      .toEqual(['account_holder_kana', 'account_number', 'account_type', 'bank_code', 'branch_code', 'id']);
  });

  test('発行者が多いときは 100 人ごとに分けて読む', async () => {
    const ids = Array.from({ length: 230 }, (_, i) => `u${i}`);
    const sb = fakeSupabase(ids.map(id => ({ ...okUser, id })));
    const map = await loadBankWarnings(sb, ids);
    expect(map.size).toBe(0);
    expect(sb.calls.map(c => c.ids.length)).toEqual([100, 100, 30]);
  });

  test('対象なしはクエリを出さない', async () => {
    const sb = fakeSupabase([]);
    expect((await loadBankWarnings(sb, [])).size).toBe(0);
    expect((await loadBankWarnings(sb, [null, undefined])).size).toBe(0);
    expect(sb.calls).toHaveLength(0);
  });

  test('読めなかったときは空（警告を出さないだけで、呼び出し元は止めない）', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect((await loadBankWarnings(fakeSupabase([], { error: { message: 'boom' } }), ['u-ok'])).size).toBe(0);
      const throwing = { from() { throw new Error('down'); } };
      expect((await loadBankWarnings(throwing, ['u-ok'])).size).toBe(0);
    } finally {
      warn.mockRestore();
    }
  });
});
