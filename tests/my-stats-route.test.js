// GET /my-stats（ホーム「🏅 マイ実績」・ADR 036・本人専用）の結合テスト。
// 速度改善（DB への問い合わせの並列化）で、返す内容・問い合わせの中身・エラー時の応答が
// 変わらないことを確かめる。supabase は記録つきの偽物（tests/helpers/recording-supabase.js）。
//   - 応答の JSON: fixture から手で数えた値（下の EXPECTED）。並列化する前のコードでも同じ値になる
//   - 問い合わせ: 並列化する前と同じ中身（下の QUERIES）。変わるのは発行の順序・同時性だけ
//     （例外が 1 つ: 担当が 1 本も無い人は、使わない 👍 の問い合わせが 2 本増える。下の QUERIES を参照）
//   - 直列の段数: DB 1 往復 ≒ 170ms なので、段数がそのまま応答時間になる
delete process.env.GOOGLE_SERVICE_ACCOUNT_KEY;

const mockDb = require('./helpers/recording-supabase').createRecordingSupabase();
jest.mock('../supabase', () => mockDb.client);
// ヘッダ x-test-user でログイン中の人を切り替える（本人専用の API なのでロールは見ない）
jest.mock('../auth', () => {
  const pass = (req, _res, next) => {
    req.user = { id: req.headers['x-test-user'] || 'u-ed', role: req.headers['x-test-role'] || 'editor' };
    next();
  };
  return {
    requireAuth: pass, requireRole: () => pass, requireLevel: () => pass, requirePermission: () => pass,
    requireAnyPermission: () => pass, requireSuperAdmin: pass, isSuperAdminUser: () => false,
    userHasPermission: async () => false, getEffectiveRole: (req) => req.user.role,
    getEffectiveRoleCodes: async (req) => [req.user.role],
    invalidatePermissionsCache: () => {}, invalidateUserCache: () => {},
  };
});

const express = require('express');
// 今 = 2026-12-15 12:00（JST）。今月 = 2026-12、先月 = 2026-11、納期遵守の対象 = 2026-10〜12
const NOW = new Date('2026-12-15T03:00:00.000Z');
const MONTH_START = '2026-11-30T15:00:00.000Z'; // JST 12/1 00:00
const MONTH_END = '2026-12-31T15:00:00.000Z';   // JST 1/1 00:00
let server; let base;
beforeAll(async () => {
  // 時計だけ固定し、タイマーは本物のまま
  jest.useFakeTimers({
    now: NOW,
    doNotFake: ['nextTick', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'queueMicrotask', 'hrtime', 'performance'],
  });
  const app = express(); app.use(express.json());
  app.use('/api', require('../routes/haruka'));
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}/api`;
});
afterAll(() => { jest.useRealTimers(); return server && server.close(); });

// p1 = D: u-dir / P: u-prod、p2 = D: u-dir2（以前は u-dir）/ P: u-prod、p3 = D/P なし
const P = {
  p1: { id: 'p1', director_id: 'u-dir', producer_id: 'u-prod' },
  p2: { id: 'p2', director_id: 'u-dir2', producer_id: 'u-prod' },
  p3: { id: 'p3', director_id: null, producer_id: null },
};
const cr = (id, project, assignees, extra = {}) => ({
  id, status: '編集', delivered_at: null, final_deadline: null, first_draft_submitted_at: null,
  delivered_director_ids: [], delivered_producer_ids: [],
  project_id: project.id, projects: project, creative_assignments: assignees.map(user_id => ({ user_id })), ...extra,
});
const delivered = (at, deadline, directorIds, producerIds, extra = {}) => ({
  status: '納品', delivered_at: at, final_deadline: deadline,
  delivered_director_ids: directorIds, delivered_producer_ids: producerIds, ...extra,
});
const like = (id, user_id, created_at, creative_id) => ({ id, user_id, created_at, creative_files: { creative_id } });
const reaction = (id, user_id, created_at, creative_id) => ({ id, user_id, created_at, creative_id });

function seed() {
  mockDb.tables = {
    projects: Object.values(P),
    creatives: [
      // u-ed の担当（p1）。12/10 納品・期限どおり・初稿も今月
      cr('s-01', P.p1, ['u-ed'], delivered('2026-12-10T05:00:00.000Z', '2026-12-10', ['u-dir'], ['u-prod'], { first_draft_submitted_at: '2026-12-05T01:00:00.000Z' })),
      // JST 12/2 01:00 納品（期限 12/1 → 遅れ）。初稿は先月
      cr('s-02', P.p1, ['u-ed'], delivered('2026-12-01T16:00:00.000Z', '2026-12-01', ['u-dir'], ['u-prod'], { first_draft_submitted_at: '2026-11-20T01:00:00.000Z' })),
      // JST 11/30 23:59 納品 → 先月分
      cr('s-03', P.p1, ['u-ed'], delivered('2026-11-30T14:59:00.000Z', '2026-11-30', ['u-dir'], ['u-prod'])),
      // JST 12/1 00:00 納品 → 今月分（期限なし＝納期遵守の分母に入らない）
      cr('s-04', P.p1, ['u-ed'], delivered('2026-11-30T15:00:00.000Z', null, ['u-dir'], ['u-prod'])),
      // 未納品。初稿が JST 12/1 00:30 → 今月の初稿
      cr('s-05', P.p3, ['u-ed'], { status: 'クライアントチェック中', first_draft_submitted_at: '2026-11-30T15:30:00.000Z' }),
      // ほかの人（u-ed2）の担当
      cr('s-06', P.p3, ['u-ed2'], delivered('2026-12-08T03:00:00.000Z', '2026-12-09', [], [])),
      // 9 月納品。納品時の D は u-dir（いまの案件の D は u-dir2）→ スナップショット経由で u-dir の分
      cr('s-07', P.p2, ['u-ed3'], delivered('2026-09-15T03:00:00.000Z', '2026-09-20', ['u-dir'], ['u-prod'])),
      cr('s-08', P.p1, ['u-ed3'], delivered('2026-10-20T03:00:00.000Z', '2026-10-25', ['u-dir'], ['u-prod'])),
      // 未納品（p2）。いまの案件の P = u-prod の分になる
      cr('s-09', P.p2, ['u-ed3'], { status: 'クライアントチェック中', first_draft_submitted_at: '2026-12-03T03:00:00.000Z' }),
      // p1 だが、納品時の D/P は別の人 → 案件経路で取れても u-dir / u-prod の分ではない
      cr('s-10', P.p1, ['u-ed3'], delivered('2026-08-01T03:00:00.000Z', '2026-08-05', ['u-old'], ['u-oldp'])),
    ],
    creative_file_likes: [
      like(1, 'u-dir', '2026-12-11T02:00:00.000Z', 's-01'),
      like(2, 'u-ed', '2026-12-11T03:00:00.000Z', 's-01'),   // u-ed 本人の 👍（本人の集計からは除く）
      like(3, 'u-prod', '2026-12-12T02:00:00.000Z', 's-06'),
      like(4, 'u-dir', '2026-11-30T14:00:00.000Z', 's-02'),  // 先月（範囲外）
      like(5, 'u-ed3', '2026-12-31T14:59:59.000Z', 's-05'),  // JST 12/31 23:59:59（範囲内）
      like(6, 'u-ed3', '2026-12-31T15:00:00.000Z', 's-01'),  // JST 1/1 00:00（範囲外）
      like(7, 'u-ed3', '2026-12-13T02:00:00.000Z', 's-08'),
    ],
    portfolio_reactions: [
      reaction(1, 'u-prod', '2026-12-11T05:00:00.000Z', 's-01'),
      reaction(2, 'u-ed', '2026-12-11T06:00:00.000Z', 's-03'),
      reaction(3, 'u-dir', '2026-12-11T07:00:00.000Z', 's-06'),
      reaction(4, 'u-ed2', '2026-12-14T07:00:00.000Z', 's-07'),
    ],
  };
}

let warnSpy; let errorSpy;
beforeEach(() => {
  seed(); mockDb.failWhen(null); mockDb.maxRows = null; mockDb.reset();
  jest.setSystemTime(NOW);
  warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
  errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  warnSpy.mockRestore(); errorSpy.mockRestore();
  expect(mockDb.mockErrors).toEqual([]);
});

const get = async (userId, query = '', headers = {}) => {
  mockDb.reset();
  const r = await fetch(`${base}/my-stats${query}`, { headers: { 'x-test-user': userId, ...headers } });
  return { status: r.status, body: await r.json() };
};

// ---- 問い合わせの中身（並列化する前のコードと同じ）----
const CR_COLS = 'id,status,delivered_at,final_deadline,first_draft_submitted_at,delivered_director_ids,delivered_producer_ids,project_id,projects(id,director_id,producer_id),creative_assignments(user_id)';
const PAGE1 = 'order("id",{"ascending":true}) range(0,999)';
const THIS_MONTH = `gte("created_at","${MONTH_START}") lt("created_at","${MONTH_END}")`;
const Q = {
  directed: (uid) => `projects: select(id) eq("director_id","${uid}")`,
  produced: (uid) => `projects: select(id) eq("producer_id","${uid}")`,
  assigned: (uid) => `creatives: select(${CR_COLS},assignee_filter:creative_assignments!inner(user_id)) eq("assignee_filter.user_id","${uid}") ${PAGE1}`,
  leader: (pids) => `creatives: select(${CR_COLS}) in("project_id",${JSON.stringify(pids)}) ${PAGE1}`,
  snapshotDir: (uid) => `creatives: select(${CR_COLS}) contains("delivered_director_ids",["${uid}"]) ${PAGE1}`,
  snapshotProd: (uid) => `creatives: select(${CR_COLS}) contains("delivered_producer_ids",["${uid}"]) ${PAGE1}`,
  fileLikes: (uid) => `creative_file_likes: select(id,user_id,created_at,creative_files!inner(creative_id)) neq("user_id","${uid}") ${THIS_MONTH} ${PAGE1}`,
  portfolio: (uid) => `portfolio_reactions: select(id,user_id,created_at,creative_id) neq("user_id","${uid}") ${THIS_MONTH} ${PAGE1}`,
};
const common = (uid) => [Q.directed(uid), Q.produced(uid), Q.assigned(uid), Q.snapshotDir(uid), Q.snapshotProd(uid)];
const likes = (uid) => [Q.fileLikes(uid), Q.portfolio(uid)];
const QUERIES = {
  'u-ed': [...common('u-ed'), ...likes('u-ed')],                              // 担当の編集者
  'u-dir': [...common('u-dir'), Q.leader(['p1']), ...likes('u-dir')],         // 案件の担当 D
  'u-prod': [...common('u-prod'), Q.leader(['p1', 'p2']), ...likes('u-prod')], // 案件の担当 P
  // 担当が 1 本も無い人。並列化の前は 👍 の 2 本を問い合わせなかった（common だけ）。
  // 並列化後は「CR があるか」が分かる前に投げておくので 2 本増える（結果は使わない＝応答は同じ）
  'u-new': [...common('u-new'), ...likes('u-new')],
};

// ---- 応答の JSON（fixture から手で数えた値）----
const EXPECTED = {
  'u-ed': {
    month: '2026-12',
    delivered_this_month: 3, delivered_last_month: 1, delivered_total: 4,   // s-01 s-02 s-04 / s-03
    first_draft_this_month: 2,                                              // s-01 s-05
    on_time_rate_3m: 2 / 3, on_time_denominator: 3, on_time_numerator: 2,   // s-01 ○ s-02 × s-03 ○
    likes_this_month: 3, likes_file_this_month: 2, likes_portfolio_this_month: 1,
    milestones: ['🎯 累計10本まであと6本！', '📈 今月の納品は先月超え（3本 > 1本）'],
  },
  'u-dir': {
    month: '2026-12',
    delivered_this_month: 3, delivered_last_month: 1, delivered_total: 6,   // ＋ s-08（10月）s-07（9月・スナップショット）
    first_draft_this_month: 1,
    on_time_rate_3m: 0.75, on_time_denominator: 4, on_time_numerator: 3,
    likes_this_month: 5, likes_file_this_month: 2, likes_portfolio_this_month: 3,
    milestones: ['🎯 累計10本まであと4本！', '📈 今月の納品は先月超え（3本 > 1本）'],
  },
  'u-prod': {
    month: '2026-12',
    delivered_this_month: 3, delivered_last_month: 1, delivered_total: 6,
    first_draft_this_month: 2,                                              // s-01 s-09
    on_time_rate_3m: 0.75, on_time_denominator: 4, on_time_numerator: 3,
    likes_this_month: 5, likes_file_this_month: 3, likes_portfolio_this_month: 2,
    milestones: ['🎯 累計10本まであと4本！', '📈 今月の納品は先月超え（3本 > 1本）'],
  },
  'u-new': {
    month: '2026-12',
    delivered_this_month: 0, delivered_last_month: 0, delivered_total: 0,
    first_draft_this_month: 0,
    on_time_rate_3m: null, on_time_denominator: 0, on_time_numerator: 0,
    likes_this_month: 0, likes_file_this_month: 0, likes_portfolio_this_month: 0,
    milestones: [],
  },
};

// 直列の段数（DB 1 往復 ≒ 170ms × 段数）
//   並列化の前: 担当の編集者 4 / 案件の担当 D 4 / 案件の担当 P 4 / 担当なし 2
//   （同じテストを並列化する前のコードで動かして確かめた値）
const STAGES_BEFORE = { 'u-ed': 4, 'u-dir': 4, 'u-prod': 4, 'u-new': 2 };
const STAGES = { 'u-ed': 1, 'u-dir': 2, 'u-prod': 2, 'u-new': 1 };

const USERS = ['u-ed', 'u-dir', 'u-prod', 'u-new'];

describe('GET /my-stats: 返す内容と問い合わせは並列化の前後で同じ', () => {
  test.each(USERS)('%s: 応答の JSON が一致する', async (uid) => {
    const r = await get(uid);
    expect(r.status).toBe(200);
    expect(r.body).toEqual(EXPECTED[uid]);
    expect(Object.keys(r.body)).toEqual(Object.keys(EXPECTED[uid])); // キーの並びも同じ
    expect(warnSpy).not.toHaveBeenCalled();
  });
  test.each(USERS)('%s: 問い合わせの中身が一致する（順序は問わない）', async (uid) => {
    await get(uid);
    expect(mockDb.signatures()).toEqual([...QUERIES[uid]].sort());
  });
  test('本人専用: ほかの人の ID をクエリやヘッダーで渡しても、ログイン中の人の分だけ返す', async () => {
    const r = await get('u-ed', '?user_id=u-dir&uid=u-dir', { 'x-view-as': 'admin', 'x-test-role': 'admin' });
    expect(r.body).toEqual(EXPECTED['u-ed']);
    expect(mockDb.signatures()).toEqual([...QUERIES['u-ed']].sort());
  });
});

describe('GET /my-stats: 直列の段数', () => {
  test.each(USERS)('%s', async (uid) => {
    await get(uid);
    expect(mockDb.stageCount()).toBe(STAGES[uid]);
    expect(STAGES[uid]).toBeLessThan(STAGES_BEFORE[uid]);
  });
  test('案件の担当 D: どの問い合わせが同時に走るか', async () => {
    await get('u-dir');
    expect(mockDb.byStage()).toEqual([
      // 1 段目: ログイン中の人の ID と「今月」だけで決まるもの
      [...common('u-dir'), ...likes('u-dir')].sort(),
      // 2 段目: 自分が D/P の案件の ID が要る
      [Q.leader(['p1'])],
    ]);
  });
});

// 並列化で 1 つだけ変わった点: 「今月」を決める時刻を、DB の応答を待った後 → 受け付けた時点 にした。
// 月が変わる瞬間（JST 1 日 0:00）をまたいだ問い合わせだけ結果が変わりうる（以前は「応答が返った時点の月」）。
// 👍 の取得範囲と集計の月が食い違わないこと（どちらも受け付けた時点の月）をここで固定する
describe('GET /my-stats: 月が変わる瞬間をまたいだとき', () => {
  test('受け付けた時点の月で、👍 の範囲も集計もそろえる', async () => {
    jest.setSystemTime(new Date('2026-12-31T14:59:59.900Z')); // JST 12/31 23:59:59.9
    // DB の最初の応答が返った時には JST 1/1 になっている
    mockDb.failWhen(() => { jest.setSystemTime(new Date('2026-12-31T15:00:00.100Z')); return null; });
    const r = await get('u-ed');
    expect(r.status).toBe(200);
    expect(r.body).toEqual(EXPECTED['u-ed']); // 12 月分のまま（month: '2026-12'・👍 も 12 月の範囲）
    expect(mockDb.signatures()).toEqual([...QUERIES['u-ed']].sort());
  });
});

// ---- エラー時の応答 ----
const kindOf = (q) => {
  if (q.table === 'projects') return q.has('eq', 'director_id') ? 'directed' : 'produced';
  if (q.table === 'creatives') {
    if (q.has('eq', 'assignee_filter.user_id')) return 'assigned';
    if (q.has('in', 'project_id')) return 'leader';
    return q.has('contains', 'delivered_director_ids') ? 'snapshotDir' : 'snapshotProd';
  }
  if (q.table === 'creative_file_likes') return 'fileLikes';
  if (q.table === 'portfolio_reactions') return 'portfolio';
  return 'other';
};
const failing = (...kinds) => mockDb.failWhen(q => (kinds.includes(kindOf(q)) ? { message: `E-${kindOf(q)}` } : null));

describe('GET /my-stats: DB エラー時の応答（従来どおり）', () => {
  // 案件の担当 D（u-dir）は全部の問い合わせを通る
  test.each(['directed', 'produced', 'assigned', 'leader', 'snapshotDir', 'snapshotProd', 'fileLikes'])('%s が失敗 → 500 とそのエラー文言', async (kind) => {
    failing(kind);
    const r = await get('u-dir');
    expect(r.status).toBe(500);
    expect(r.body).toEqual({ error: `E-${kind}` });
  });
  test('作品ギャラリーの拍手（portfolio_reactions）だけ失敗 → 200。ファイルの 👍 だけで数える', async () => {
    failing('portfolio');
    const r = await get('u-dir');
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ ...EXPECTED['u-dir'], likes_this_month: 2, likes_file_this_month: 2, likes_portfolio_this_month: 0 });
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledWith('[my-stats] portfolio_reactions の取得に失敗（ファイル👍のみで続行）:', 'E-portfolio');
  });
  // 複数が同時に失敗したとき、どのエラー文言を返すか（従来の直列コードで先に確かめていた方）。
  // CR の 4 経路どうしは、もともと同時に走っていて「先に失敗が返った方」になる（順不同）ので組み合わせに入れない
  test.each([
    [['directed', 'produced'], 'directed'],
    [['directed', 'assigned'], 'directed'],
    [['produced', 'snapshotDir'], 'produced'],
    [['produced', 'fileLikes'], 'produced'],
    [['assigned', 'fileLikes'], 'assigned'],
    [['leader', 'fileLikes'], 'leader'],
    [['snapshotProd', 'fileLikes'], 'snapshotProd'],
    [['fileLikes', 'portfolio'], 'fileLikes'],
  ])('%j が同時に失敗 → %s のエラーを返す', async (kinds, first) => {
    failing(...kinds);
    const r = await get('u-dir');
    expect(r.status).toBe(500);
    expect(r.body).toEqual({ error: `E-${first}` });
    expect(warnSpy).not.toHaveBeenCalled();
  });
  test('担当が 1 本も無い人: 👍 の 2 表が落ちていても 200（結果を使わないので、警告も出さない）', async () => {
    failing('fileLikes', 'portfolio');
    const r = await get('u-new');
    expect(r.status).toBe(200);
    expect(r.body).toEqual(EXPECTED['u-new']);
    expect(warnSpy).not.toHaveBeenCalled();
    expect(errorSpy).not.toHaveBeenCalled();
  });
});
