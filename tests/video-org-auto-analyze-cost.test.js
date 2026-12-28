'use strict';
// AI 解析の費用の抜け道をふさいだ（2026-12-16）
//   - 同時に始まった解析どうしで、解析中の分も「使った」とみなして上限を判定する
//   - AI の返事が読めなかった回も費用を記録する。やり直しは今月の前回分に足す
//   - 一括解析は同時 3 件ずつ流す

const mockRows = new Map();
jest.mock('../supabase', () => ({
  from: () => {
    const st = { op: 'select', payload: null, id: null, inF: null };
    const applyUpdate = () => {
      const row = mockRows.get(st.id);
      if (!row) return [];
      if (st.inF && !st.inF.vals.includes(row[st.inF.k])) return [];
      Object.assign(row, st.payload);
      return [{ ...row }];
    };
    const b = {
      select: () => b,
      update: (p) => { st.op = 'update'; st.payload = p; return b; },
      eq: (_k, v) => { st.id = v; return b; },
      in: (k, vals) => { st.inF = { k, vals }; return b; },
      maybeSingle: async () => ({ data: mockRows.has(st.id) ? { ...mockRows.get(st.id) } : null, error: null }),
      single: async () => {
        if (st.op === 'update') applyUpdate();
        return { data: { ...mockRows.get(st.id) }, error: null };
      },
      then: (ok, ng) => {
        const data = st.op === 'update' ? applyUpdate() : null;
        return Promise.resolve({ data, error: null }).then(ok, ng);
      },
    };
    return b;
  },
}));

const mockQuota = { value: null, gate: null };
jest.mock('../lib/video-organization/guards', () => {
  const actual = jest.requireActual('../lib/video-organization/guards');
  return { ...actual, checkAnalysisQuota: async () => { if (mockQuota.gate) await mockQuota.gate; return mockQuota.value; } };
});
jest.mock('../lib/video-organization/drive', () => ({ downloadFileBuffer: async () => Buffer.from('img') }));
jest.mock('../lib/video-organization/auto-apply', () => ({ applyForRow: async () => ({}) }));

const mockGemini = { calls: 0, release: [], parsed: true };
jest.mock('../lib/video-organization/gemini', () => ({
  analyzeMedia: () => {
    mockGemini.calls += 1;
    return new Promise((resolve) => {
      mockGemini.release.push(() => resolve({
        model: 'gemini-test', promptVersion: 'v', raw: 'not json',
        parsed: mockGemini.parsed ? { summary: 's', tags: [], scenes: [] } : null,
        usage: { promptTokenCount: 1000, candidatesTokenCount: 100, totalTokenCount: 1100 },
      }));
    });
  },
}));

const guards = require('../lib/video-organization/guards');
const auto = require('../lib/video-organization/auto-analyze');

function addRow(id, extra = {}) {
  mockRows.set(id, {
    id, status: 'waiting_approval', drive_file_id: `f-${id}`, mime_type: 'image/jpeg', media_kind: 'image',
    attempt_count: 0, original_filename: `${id}.jpg`, ...extra,
  });
}
const flush = () => new Promise(r => setImmediate(r));
const budgetQuota = (spent, budget) => ({
  mode: 'budget', exceeded: spent >= budget, unknown: false,
  daily: { count: 0, limit: 5 }, budget: { spent_jpy: spent, budget_jpy: budget },
});

const OLD_RESERVE = process.env.ANALYSIS_RESERVE_JPY;
beforeEach(() => {
  mockRows.clear();
  mockGemini.calls = 0; mockGemini.release = []; mockGemini.parsed = true;
  mockQuota.gate = null;
  process.env.ANALYSIS_RESERVE_JPY = '5';
});
afterAll(() => { if (OLD_RESERVE === undefined) delete process.env.ANALYSIS_RESERVE_JPY; else process.env.ANALYSIS_RESERVE_JPY = OLD_RESERVE; });

describe('解析中の分も上限に数える', () => {
  test('予算の残りが 10 円（1 件 5 円とみなす）なら、同時に 5 件始めても 2 件しか Gemini に送らない', async () => {
    mockQuota.value = budgetQuota(2990, 3000);
    for (let i = 0; i < 5; i++) addRow(`r${i}`);
    const runs = [0, 1, 2, 3, 4].map(i => auto.triggerAutoAnalyzeIfEligible({ rowId: `r${i}`, ignoreFeatureFlag: true }));
    for (let i = 0; i < 20; i++) await flush();
    expect(mockGemini.calls).toBe(2);   // 2990+0 / 2990+5 は通り、2990+10 で止まる
    expect(auto.getInflightCount()).toBe(2);
    mockGemini.release.forEach(f => f());
    const results = await Promise.all(runs);
    expect(results.filter(r => r.reason === 'budget-exceeded')).toHaveLength(3);
    expect(auto.getInflightCount()).toBe(0);
  });

  test('日次モードでも解析中の件数を足して止める', async () => {
    mockQuota.value = { mode: 'daily', exceeded: false, unknown: false, daily: { count: 3, limit: 5 }, budget: {} };
    for (let i = 0; i < 4; i++) addRow(`d${i}`);
    const runs = [0, 1, 2, 3].map(i => auto.triggerAutoAnalyzeIfEligible({ rowId: `d${i}`, ignoreFeatureFlag: true }));
    for (let i = 0; i < 20; i++) await flush();
    expect(mockGemini.calls).toBe(2);
    mockGemini.release.forEach(f => f());
    const results = await Promise.all(runs);
    expect(results.filter(r => r.reason === 'daily-limit-exceeded')).toHaveLength(2);
    expect(auto.getInflightCount()).toBe(0);
  });

  test('管理者の個別実行（上限無視）は止めないが、解析中としては数える', async () => {
    mockQuota.value = budgetQuota(3000, 3000);
    addRow('m1');
    const run = auto.triggerAutoAnalyzeIfEligible({ rowId: 'm1', ignoreFeatureFlag: true, ignoreQuota: true });
    for (let i = 0; i < 20; i++) await flush();
    expect(mockGemini.calls).toBe(1);
    expect(auto.getInflightCount()).toBe(1);
    mockGemini.release.forEach(f => f());
    expect((await run).ok).toBe(true);
    expect(auto.getInflightCount()).toBe(0);
  });

  test('集計できないときの理由は unknown として返す', async () => {
    mockQuota.value = { ...budgetQuota(0, 3000), exceeded: true, unknown: true };
    addRow('u1');
    const r = await auto.triggerAutoAnalyzeIfEligible({ rowId: 'u1', ignoreFeatureFlag: true });
    expect(r.reason).toBe('budget-unknown');
  });
});

describe('費用の記録', () => {
  test('AI の返事が読めなかった回も費用を記録する', async () => {
    mockQuota.value = budgetQuota(0, 3000);
    mockGemini.parsed = false;
    addRow('p1');
    const run = auto.triggerAutoAnalyzeIfEligible({ rowId: 'p1', ignoreFeatureFlag: true });
    for (let i = 0; i < 20; i++) await flush();
    mockGemini.release.forEach(f => f());
    const r = await run;
    expect(r.reason).toBe('json-parse-failed');
    expect(mockRows.get('p1').analysis_cost_jpy).toBeGreaterThan(0);
    expect(mockRows.get('p1').processed_at).toBeTruthy();
  });

  test('今月の失敗分はやり直しの費用に足す。先月分は足さない', () => {
    const thisMonth = new Date().toISOString();
    expect(auto.carriedCostJpy({ analysis_cost_jpy: 1.5, processed_at: thisMonth })).toBe(1.5);
    const lastMonth = new Date(new Date(guards.jstMonthStartIso()).getTime() - 1000).toISOString();
    expect(auto.carriedCostJpy({ analysis_cost_jpy: 1.5, processed_at: lastMonth })).toBe(0);
    expect(auto.carriedCostJpy({ analysis_cost_jpy: null, processed_at: thisMonth })).toBe(0);
  });

  test('やり直しで成功したときは前回分と合計で記録する', async () => {
    mockQuota.value = budgetQuota(0, 3000);
    addRow('c1', { status: 'failed', analysis_cost_jpy: 2, processed_at: new Date().toISOString(), attempt_count: 1 });
    const run = auto.triggerAutoAnalyzeIfEligible({ rowId: 'c1', ignoreFeatureFlag: true });
    for (let i = 0; i < 20; i++) await flush();
    mockGemini.release.forEach(f => f());
    expect((await run).ok).toBe(true);
    const cost = guards.estimateCostJpy('gemini-test', { promptTokenCount: 1000, candidatesTokenCount: 100, totalTokenCount: 1100 }).costJpy;
    expect(mockRows.get('c1').analysis_cost_jpy).toBeCloseTo(2 + cost, 3);
  });
});

describe('競合', () => {
  test('同じ素材を同時に 2 回始めても、Gemini に送るのは 1 回だけ', async () => {
    mockQuota.value = budgetQuota(0, 3000);
    addRow('s1');
    const a = auto.triggerAutoAnalyzeIfEligible({ rowId: 's1', ignoreFeatureFlag: true });
    const b = auto.triggerAutoAnalyzeIfEligible({ rowId: 's1', ignoreFeatureFlag: true });
    for (let i = 0; i < 20; i++) await flush();
    expect(mockGemini.calls).toBe(1);
    mockGemini.release.forEach(f => f());
    const rs = await Promise.all([a, b]);
    expect(rs.filter(r => r.ok)).toHaveLength(1);
    expect(auto.getInflightCount()).toBe(0);
  });

  test('集計を読んでいる間に終わった解析も数える（DB にまだ載っていないかもしれないため）', async () => {
    // 日次 上限 5・DB 上は 4 件。1 件が解析中
    mockQuota.value = { mode: 'daily', exceeded: false, unknown: false, daily: { count: 3, limit: 5 }, budget: {} };
    addRow('x1'); addRow('x2');
    const first = auto.triggerAutoAnalyzeIfEligible({ rowId: 'x1', ignoreFeatureFlag: true });
    for (let i = 0; i < 20; i++) await flush();
    expect(auto.getInflightCount()).toBe(1);
    // 2 件目の集計（古い値 4 件）を読んでいる途中で 1 件目が終わる
    mockQuota.value = { mode: 'daily', exceeded: false, unknown: false, daily: { count: 4, limit: 5 }, budget: {} };
    let open; mockQuota.gate = new Promise(r => { open = r; });
    const second = auto.triggerAutoAnalyzeIfEligible({ rowId: 'x2', ignoreFeatureFlag: true });
    for (let i = 0; i < 5; i++) await flush();
    mockGemini.release.forEach(f => f());
    await first;
    expect(auto.getInflightCount()).toBe(0);
    open();
    const r = await second;
    expect(r.reason).toBe('daily-limit-exceeded');   // 4 + 終わった 1 = 5 → 止める
  });
});
