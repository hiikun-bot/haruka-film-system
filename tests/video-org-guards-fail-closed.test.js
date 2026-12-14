'use strict';
// AI 解析の上限（月の予算・1 日の件数）は、使った額・件数を DB から数えられないときは「使い切った」扱いで止める
// （費用が上限なしで増えるのを防ぐ・2026-12-15）

// 表ごとに返す結果を差し替えられる偽 DB
const mockResults = {};
jest.mock('../supabase', () => ({
  from: (table) => {
    const q = {
      select: () => q, gte: () => q, not: () => q, eq: () => q,
      then: (ok, ng) => Promise.resolve(mockResults[table] || { data: [], error: null, count: 0 }).then(ok, ng),
    };
    return q;
  },
}));

const guards = require('../lib/video-organization/guards');

const OLD = process.env.MONTHLY_ANALYSIS_BUDGET_JPY;
beforeEach(() => {
  process.env.MONTHLY_ANALYSIS_BUDGET_JPY = '3000';
  for (const k of Object.keys(mockResults)) delete mockResults[k];
});
afterAll(() => { if (OLD === undefined) delete process.env.MONTHLY_ANALYSIS_BUDGET_JPY; else process.env.MONTHLY_ANALYSIS_BUDGET_JPY = OLD; });

describe('月の予算', () => {
  test('使った額が予算より少なければ止めない', async () => {
    mockResults.video_file_organization_tests = { data: [{ analysis_cost_jpy: 100 }, { analysis_cost_jpy: 50.5 }], error: null };
    const b = await guards.checkMonthlyBudget();
    expect(b.exceeded).toBe(false);
    expect(b.unknown).toBeUndefined();
    expect(b.spent_jpy).toBe(150.5);
  });

  test('予算に達したら止める', async () => {
    mockResults.video_file_organization_tests = { data: [{ analysis_cost_jpy: 3000 }], error: null };
    expect((await guards.checkMonthlyBudget()).exceeded).toBe(true);
  });

  test('使った額を読めなければ止める（以前は通していた）', async () => {
    mockResults.video_file_organization_tests = { data: null, error: { message: 'timeout', code: '57014' } };
    const b = await guards.checkMonthlyBudget();
    expect(b.exceeded).toBe(true);
    expect(b.unknown).toBe(true);
  });

  test('外部作品の AI 費用が読めなければ止める。表がまだ無い環境だけは 0 扱いで通す', async () => {
    mockResults.video_file_organization_tests = { data: [{ analysis_cost_jpy: 10 }], error: null };
    mockResults.portfolio_external_works = { data: null, error: { message: 'boom', code: 'XX000' } };
    expect((await guards.checkMonthlyBudget()).exceeded).toBe(true);
    mockResults.portfolio_external_works = { data: null, error: { message: 'relation does not exist', code: '42P01' } };
    const b = await guards.checkMonthlyBudget();
    expect(b.exceeded).toBe(false);
    expect(b.spent_jpy).toBe(10);
  });

  test('予算モードのまとめ判定でも止まる', async () => {
    mockResults.video_file_organization_tests = { data: null, error: { message: 'timeout' }, count: null };
    expect((await guards.checkAnalysisQuota()).exceeded).toBe(true);
  });
});

describe('1 日の件数', () => {
  test('件数を数えられなければ止める（以前は通していた）', async () => {
    mockResults.video_file_organization_tests = { data: null, error: { message: 'timeout' }, count: null };
    const d = await guards.checkDailyLimit();
    expect(d.exceeded).toBe(true);
    expect(d.unknown).toBe(true);
  });

  test('上限より少なければ止めない', async () => {
    mockResults.video_file_organization_tests = { data: null, error: null, count: 2 };
    expect((await guards.checkDailyLimit()).exceeded).toBe(false);
  });
});
