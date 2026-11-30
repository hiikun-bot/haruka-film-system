// tests/utils/monthend-notify-source.test.js — 月末の請求の知らせ（ADR 059）の読み出し。
// フェイクの supabase で「全員分を期間で 1 回読む（N+1 にしない）」「請求書エディタと同じ取得条件」「管理者は A の対象外」を確かめる。

jest.mock('../../supabase', () => ({}));
jest.mock('../../utils/roles', () => ({
  getUsersRolesMap: jest.fn(async (ids) => new Map(ids.map(id => [id, id === 'boss' ? ['admin'] : ['director']]))),
  roleCodesHavePermission: jest.fn(async (codes, key) => key === 'payout.page' && codes.includes('admin')),
}));

const IE = require('../../utils/invoice-editor');
const S = require('../../utils/monthend-notify-source');

function fakeSupabase(tables) {
  const calls = [];
  return {
    calls,
    from(table) {
      const rec = { table, ops: [] };
      calls.push(rec);
      const q = {};
      ['select', 'eq', 'in', 'or', 'gte', 'lt', 'neq', 'not', 'order', 'contains'].forEach(k => {
        q[k] = (...a) => { rec.ops.push([k, ...a]); return q; };
      });
      const result = () => {
        const v = tables[table];
        return { data: typeof v === 'function' ? v(rec) : (v || []), error: null };
      };
      q.range = (from, to) => { rec.ops.push(['range', from, to]); return Promise.resolve(from === 0 ? result() : { data: [], error: null }); };
      q.maybeSingle = () => Promise.resolve({ data: (tables[`${table}:single`] || null) });
      q.then = (res, rej) => Promise.resolve(result()).then(res, rej);
      return q;
    },
  };
}

const proj = { id: 'p1', name: '案件1', director_id: 'dir', producer_id: 'boss', billing_timing: null, clients: { name: 'A社' } };
const crs = [
  { id: 'c1', status: '納品', delivered_at: '2026-12-03T03:00:00Z', delivered_director_ids: ['dir'], delivered_producer_ids: ['boss'], project_id: 'p1', projects: proj, creative_assignments: [{ user_id: 'ed', role: 'editor', rank_applied: 'A' }] },
  // 未納品（当月締切）は「請求できません」側なので対象にしない
  { id: 'c2', status: '編集中', delivered_at: null, final_deadline: '2026-12-20', delivered_director_ids: null, delivered_producer_ids: null, project_id: 'p1', projects: proj, creative_assignments: [{ user_id: 'ed2', role: 'editor' }] },
];

describe('loadInvoiceTargets', () => {
  test('エディタと同じ取得条件（candidateOrFilter）で 1 回読み、提出済み・管理者を除いて対象を返す', async () => {
    const sb = fakeSupabase({
      'system_settings:single': { value: '2026-10' },
      creatives: crs,
      users: [
        { id: 'ed', nickname: 'えでぃ', is_active: true }, { id: 'ed2', nickname: 'えでぃ2', is_active: true },
        { id: 'dir', nickname: 'でぃれ', is_active: true }, { id: 'boss', nickname: 'ボス', is_active: true },
      ],
      invoices: [{ id: 'i1', issuer_id: 'dir', status: 'submitted', invoice_type: null }],
      work_hour_entries: [], line_payment_installments: [], invoice_items: [],
    });
    const deps = { loadInvoiceEstimateLines: jest.fn(async () => ({ linesByProject: new Map(), lineCostsByLine: {} })) };
    const r = await S.loadInvoiceTargets(sb, { year: 2026, month: 12, deps });
    expect(r.mode).toBe('exclusive');
    expect(r.targets.map(t => t.user_id)).toEqual(['ed']); // dir は提出済み・boss は管理者・ed2 は未納品のみ
    const crCall = sb.calls.find(c => c.table === 'creatives');
    expect(crCall.ops).toContainEqual(['select', IE.CANDIDATE_CREATIVE_SELECT]);
    expect(crCall.ops).toContainEqual(['or', IE.candidateOrFilter(2026, 12, '2026-10')]);
    expect(sb.calls.filter(c => c.table === 'creatives')).toHaveLength(1); // 人ごとに読まない
    expect(deps.loadInvoiceEstimateLines).toHaveBeenCalledWith(['p1'], 'monthend-notify');
    const items = sb.calls.find(c => c.table === 'invoice_items');
    expect(items.ops).toContainEqual(['in', 'creative_id', ['c1']]);
    expect(items.ops).toContainEqual(['in', 'inv.status', IE.BILLED_STATUSES]);
    // base64 列を読まない
    for (const c of sb.calls) for (const op of c.ops) if (op[0] === 'select') expect(String(op[1])).not.toMatch(/avatar_url|screenshot_data_url/);
  });
  test('旧方式（内税）の月は何も読まずに対象外', async () => {
    const sb = fakeSupabase({ 'system_settings:single': { value: '2026-10' } });
    const r = await S.loadInvoiceTargets(sb, { year: 2026, month: 9, deps: {} });
    expect(r).toMatchObject({ mode: 'inclusive', targets: [] });
    expect(sb.calls.filter(c => c.table === 'creatives')).toHaveLength(0);
  });
  test('提出済みの CR が 150 件を超えても .in() は 150 件ずつ', async () => {
    const many = Array.from({ length: 320 }, (_, i) => ({ ...crs[0], id: `c${i}` }));
    const sb = fakeSupabase({
      'system_settings:single': { value: '2026-10' }, creatives: many,
      users: [{ id: 'ed', is_active: true }], invoices: [],
    });
    await S.loadInvoiceTargets(sb, { year: 2026, month: 12, deps: { loadInvoiceEstimateLines: async () => ({ linesByProject: new Map(), lineCostsByLine: {} }) } });
    const sizes = sb.calls.filter(c => c.table === 'invoice_items').map(c => c.ops.find(o => o[0] === 'in' && o[1] === 'creative_id')[2].length);
    expect(sizes).toEqual([150, 150, 20]);
  });
});

describe('loadMidmonthTargets', () => {
  test('当月の納品＋動いている未納品＋作業時間を期間で読み、退会者は外す', async () => {
    const sb = fakeSupabase({
      creatives: (rec) => (rec.ops.some(o => o[0] === 'eq' && o[1] === 'status')
        ? [{ id: 'd1', status: '納品', delivered_at: '2026-12-05T03:00:00Z', project_id: 'p1', projects: { id: 'p1', name: '案件1', director_id: 'dir', producer_id: 'gone', clients: { name: 'A社' } }, creative_assignments: [] }]
        : [{ id: 'w1', status: '編集中', final_deadline: '2026-12-28', project_id: 'p1', projects: { id: 'p1', name: '案件1', director_id: 'dir', producer_id: 'gone', clients: { name: 'A社' } }, creative_assignments: [] }]),
      teams: [],
      work_hour_entries: [],
      users: [{ id: 'dir', nickname: 'でぃれ', is_active: true }, { id: 'gone', is_active: false }],
    });
    const r = await S.loadMidmonthTargets(sb, { year: 2026, month: 12 });
    expect([...r.entries.keys()]).toEqual(['dir']);
    expect(r.entries.get('dir').projects[0]).toMatchObject({ delivered: 1, in_progress: 1 });
    const und = sb.calls.find(c => c.table === 'creatives' && c.ops.some(o => o[0] === 'neq'));
    expect(und.ops).toContainEqual(['or', 'final_deadline.gte.2026-11-01,final_deadline.is.null']);
    const del = sb.calls.find(c => c.table === 'creatives' && c.ops.some(o => o[0] === 'eq'));
    expect(del.ops).toContainEqual(['gte', 'delivered_at', '2026-11-30T15:00:00.000Z']); // JST 12/1 00:00
  });
});
