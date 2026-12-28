// GET /dashboard/my-focus（ホーム「いま、あなたにボールがあるもの」・ADR 040）の結合テスト。
// 速度改善（DB への問い合わせの並列化）で、返す内容・問い合わせの中身・エラー時の応答が
// 変わらないことを確かめる。supabase は記録つきの偽物（tests/helpers/recording-supabase.js）。
//   - 応答の JSON: 並列化する前のコードで取った値（下の EXPECTED）と完全一致
//   - 問い合わせ: 並列化する前と同じ中身（下の QUERIES）。変わるのは発行の順序・同時性だけ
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
let server; let base;
beforeAll(async () => {
  // 今日 = 2026-12-15（火・JST）、今週の日曜 = 2026-12-20。時計だけ固定し、タイマーは本物のまま
  jest.useFakeTimers({
    now: new Date('2026-12-15T03:00:00Z'),
    doNotFake: ['nextTick', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'queueMicrotask', 'hrtime', 'performance'],
  });
  const app = express(); app.use(express.json());
  app.use('/api', require('../routes/haruka'));
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}/api`;
});
afterAll(() => { jest.useRealTimers(); return server && server.close(); });

const user = (id, full_name, nickname, team_id) => ({ id, full_name, nickname, team_id });
const U = {
  ed: user('u-ed', '編集 一郎', 'いち', 't1'),
  ed2: user('u-ed2', '編集 二郎', '', null),
  ed3: user('u-ed3', '編集 三郎', 'さぶ', 't2'),
  dir: user('u-dir', '監督 花子', 'はな', null),
  td: user('u-td', '代表 次郎', 'じろ', null),
  td2: user('u-td2', '代表 四郎', '', null),
  prod: user('u-prod', '制作 三奈', 'みな', null),
  fresh: user('u-new', '新人 五郎', '', null),
};
const P = {
  p1: { id: 'p1', name: '案件A', director_id: 'u-dir', producer_id: 'u-prod', sheet_url: 'https://example.com/sheet-a', regulation_url: 'https://example.com/reg-a', clients: { id: 'c1', name: 'クライアントA' } },
  p2: { id: 'p2', name: '案件B', director_id: 'u-td', producer_id: 'u-prod', sheet_url: null, regulation_url: null, clients: { id: 'c2', name: 'クライアントB' } },
  p3: { id: 'p3', name: '案件C', director_id: null, producer_id: null, sheet_url: null, regulation_url: null, clients: null },
};
const asn = (role, u) => ({ role, user_id: u.id, users: { ...u } });
const cr = (id, project, status, final_deadline, assignments, extra = {}) => ({
  id, file_name: `${id}_動画`, status, final_deadline, draft_deadline: null, help_flag: false,
  project_id: project.id, team_id: null, projects: project, creative_assignments: assignments, ...extra,
});

function seed() {
  mockDb.tables = {
    users: Object.values(U),
    // t1 = 代表 u-td（メンバー表に u-ed2、users.team_id 経由で u-ed）/ t2 = 代表 u-td2
    teams: [
      { id: 't1', director_id: 'u-td', director: { full_name: '代表 次郎' }, team_members: [{ user_id: 'u-ed2' }] },
      { id: 't2', director_id: 'u-td2', director: { full_name: '代表 四郎' }, team_members: [{ user_id: 'u-ed3' }] },
    ],
    projects: Object.values(P),
    creatives: [
      cr('cr-01', P.p1, '編集', '2026-12-14', [asn('editor', U.ed)], { draft_deadline: '2026-12-10' }),
      cr('cr-02', P.p1, 'Dチェック', '2026-12-18', [asn('editor', U.ed)]),
      cr('cr-03', P.p1, 'Pチェック', '2026-12-25', [asn('editor', U.ed3)], { help_flag: true }),
      cr('cr-04', P.p2, 'クライアントチェック中', null, [asn('editor', U.ed2), asn('director', U.td)]),
      cr('cr-05', P.p3, 'Dチェック', '2026-12-16', [asn('editor', U.ed2)]),
      cr('cr-06', P.p3, '編集', '2026-12-10', [asn('editor', U.ed)]),
      cr('cr-07', P.p1, '納品', '2026-12-01', [asn('editor', U.ed)]),
      cr('cr-08', P.p2, 'Wチェック', '2026-12-19', [asn('editor', U.ed3), asn('wcheck', U.ed)]),
    ],
  };
}

beforeEach(() => { seed(); mockDb.failWhen(null); mockDb.maxRows = null; mockDb.reset(); });
afterEach(() => { expect(mockDb.mockErrors).toEqual([]); });

const get = async (userId, query = '') => {
  mockDb.reset();
  const r = await fetch(`${base}/dashboard/my-focus${query}`, { headers: { 'x-test-user': userId } });
  return { status: r.status, body: await r.json() };
};

// ---- 問い合わせの中身（並列化する前のコードで記録したもの）----
const CR_COLS = 'id,file_name,status,final_deadline,draft_deadline,help_flag,project_id,team_id,projects(id,name,director_id,producer_id,sheet_url,regulation_url,clients(id,name)),creative_assignments(role,user_id,users(id,full_name,nickname,team_id))';
const NOT_DELIVERED = 'not("status","in","(\\"納品\\",\\"完納\\",\\"納品済\\")")';
const PAGE1 = 'order("id",{"ascending":true}) range(0,999)';
const Q = {
  myTeams: (uid) => `teams: select(id,team_members(user_id)) eq("director_id","${uid}")`,
  directed: (uid) => `projects: select(id) eq("director_id","${uid}")`,
  produced: (uid) => `projects: select(id) eq("producer_id","${uid}")`,
  teamsAll: 'teams: select(id,director_id,director:director_id(full_name),team_members(user_id))',
  routeA: (uid) => `creatives: select(${CR_COLS},assignee_filter:creative_assignments!inner(user_id)) eq("assignee_filter.user_id","${uid}") ${NOT_DELIVERED} ${PAGE1}`,
  routeB: (pids) => `creatives: select(${CR_COLS}) in("project_id",${JSON.stringify(pids)}) ${NOT_DELIVERED} ${PAGE1}`,
  routeC: (uids) => `creatives: select(${CR_COLS},team_filter:creative_assignments!inner(user_id)) in("team_filter.user_id",${JSON.stringify(uids)}) ${NOT_DELIVERED} ${PAGE1}`,
  usersInTeams: (tids) => `users: select(id) in("team_id",${JSON.stringify(tids)})`,
  projUsers: (uids) => `users: select(id,full_name) in("id",${JSON.stringify(uids)})`,
};

// ---- 応答の JSON（並列化する前のコードで取ったもの）----
const EXPECTED = {
  'u-ed': {
    counts: { balls: 3, overdue: 2, due_this_week: 2, client_wait: 0 },
    items: [
      { id: 'cr-06', file_name: 'cr-06_動画', status: '編集', final_deadline: '2026-12-10', draft_deadline: null, help_flag: false, project_id: 'p3', project_name: '案件C', client_name: '', sheet_url: '', regulation_url: '', ball_type: 'editor', days_left: -5 },
      { id: 'cr-01', file_name: 'cr-01_動画', status: '編集', final_deadline: '2026-12-14', draft_deadline: '2026-12-10', help_flag: false, project_id: 'p1', project_name: '案件A', client_name: 'クライアントA', sheet_url: 'https://example.com/sheet-a', regulation_url: 'https://example.com/reg-a', ball_type: 'editor', days_left: -1 },
      { id: 'cr-08', file_name: 'cr-08_動画', status: 'Wチェック', final_deadline: '2026-12-19', draft_deadline: null, help_flag: false, project_id: 'p2', project_name: '案件B', client_name: 'クライアントB', sheet_url: '', regulation_url: '', ball_type: 'wcheck', days_left: 4 },
    ],
    has_more: false,
    team: {
      enabled: false,
      counts: { sos: 0, overdue: 0, due_this_week: 0 },
      items: [],
      has_more: false,
    },
    today: '2026-12-15', week_end: '2026-12-20',
  },
  'u-dir': {
    counts: { balls: 1, overdue: 1, due_this_week: 1, client_wait: 0 },
    items: [
      { id: 'cr-02', file_name: 'cr-02_動画', status: 'Dチェック', final_deadline: '2026-12-18', draft_deadline: null, help_flag: false, project_id: 'p1', project_name: '案件A', client_name: 'クライアントA', sheet_url: 'https://example.com/sheet-a', regulation_url: 'https://example.com/reg-a', ball_type: 'director', days_left: 3 },
    ],
    has_more: false,
    team: {
      enabled: true,
      counts: { sos: 1, overdue: 1, due_this_week: 0 },
      items: [
        { id: 'cr-03', file_name: 'cr-03_動画', status: 'Pチェック', final_deadline: '2026-12-25', days_left: 10, help_flag: true, project_id: 'p1', project_name: '案件A', client_name: 'クライアントA', ball_type: 'producer', ball_holder_user: { id: 'u-prod', full_name: '制作 三奈', nickname: '' }, ball_holder_label: '', reason: 'sos' },
        { id: 'cr-01', file_name: 'cr-01_動画', status: '編集', final_deadline: '2026-12-14', days_left: -1, help_flag: false, project_id: 'p1', project_name: '案件A', client_name: 'クライアントA', ball_type: 'editor', ball_holder_user: { id: 'u-ed', full_name: '編集 一郎', nickname: 'いち' }, ball_holder_label: '', reason: 'overdue' },
      ],
      has_more: false,
    },
    today: '2026-12-15', week_end: '2026-12-20',
  },
  'u-td': {
    counts: { balls: 2, overdue: 0, due_this_week: 2, client_wait: 1 },
    items: [
      { id: 'cr-05', file_name: 'cr-05_動画', status: 'Dチェック', final_deadline: '2026-12-16', draft_deadline: null, help_flag: false, project_id: 'p3', project_name: '案件C', client_name: '', sheet_url: '', regulation_url: '', ball_type: 'director', days_left: 1 },
      { id: 'cr-04', file_name: 'cr-04_動画', status: 'クライアントチェック中', final_deadline: null, draft_deadline: null, help_flag: false, project_id: 'p2', project_name: '案件B', client_name: 'クライアントB', sheet_url: '', regulation_url: '', ball_type: 'client', days_left: null },
    ],
    has_more: false,
    team: {
      enabled: true,
      counts: { sos: 0, overdue: 2, due_this_week: 2 },
      items: [
        { id: 'cr-06', file_name: 'cr-06_動画', status: '編集', final_deadline: '2026-12-10', days_left: -5, help_flag: false, project_id: 'p3', project_name: '案件C', client_name: '', ball_type: 'editor', ball_holder_user: { id: 'u-ed', full_name: '編集 一郎', nickname: 'いち' }, ball_holder_label: '', reason: 'overdue' },
        { id: 'cr-01', file_name: 'cr-01_動画', status: '編集', final_deadline: '2026-12-14', days_left: -1, help_flag: false, project_id: 'p1', project_name: '案件A', client_name: 'クライアントA', ball_type: 'editor', ball_holder_user: { id: 'u-ed', full_name: '編集 一郎', nickname: 'いち' }, ball_holder_label: '', reason: 'overdue' },
        { id: 'cr-02', file_name: 'cr-02_動画', status: 'Dチェック', final_deadline: '2026-12-18', days_left: 3, help_flag: false, project_id: 'p1', project_name: '案件A', client_name: 'クライアントA', ball_type: 'director', ball_holder_user: { id: 'u-dir', full_name: '監督 花子', nickname: '' }, ball_holder_label: '', reason: 'due' },
        { id: 'cr-08', file_name: 'cr-08_動画', status: 'Wチェック', final_deadline: '2026-12-19', days_left: 4, help_flag: false, project_id: 'p2', project_name: '案件B', client_name: 'クライアントB', ball_type: 'wcheck', ball_holder_user: { id: 'u-ed', full_name: '編集 一郎', nickname: 'いち' }, ball_holder_label: '', reason: 'due' },
      ],
      has_more: false,
    },
    today: '2026-12-15', week_end: '2026-12-20',
  },
  'u-new': {
    counts: { balls: 0, overdue: 0, due_this_week: 0, client_wait: 0 },
    items: [],
    has_more: false,
    team: {
      enabled: false,
      counts: { sos: 0, overdue: 0, due_this_week: 0 },
      items: [],
      has_more: false,
    },
    today: '2026-12-15', week_end: '2026-12-20',
  },
};

// 人ごとの問い合わせ一覧（並べ替え済みで比べる）
const QUERIES = {
  // 担当の編集者（チーム代表でも案件 D/P でもない）
  'u-ed': [Q.myTeams('u-ed'), Q.directed('u-ed'), Q.produced('u-ed'), Q.routeA('u-ed'), Q.teamsAll, Q.projUsers(['u-dir', 'u-prod', 'u-td'])],
  // 案件の担当 D（チーム代表ではない）
  'u-dir': [Q.myTeams('u-dir'), Q.directed('u-dir'), Q.produced('u-dir'), Q.routeA('u-dir'), Q.routeB(['p1']), Q.teamsAll, Q.projUsers(['u-dir', 'u-prod'])],
  // チームの代表ディレクター（案件 D でもある）
  'u-td': [Q.myTeams('u-td'), Q.usersInTeams(['t1']), Q.directed('u-td'), Q.produced('u-td'), Q.routeA('u-td'), Q.routeB(['p2']), Q.routeC(['u-ed2', 'u-ed']), Q.teamsAll, Q.projUsers(['u-td', 'u-prod', 'u-dir'])],
  // 担当が 1 本も無い人
  'u-new': [Q.myTeams('u-new'), Q.directed('u-new'), Q.produced('u-new'), Q.routeA('u-new'), Q.teamsAll],
};

// 直列の段数（DB 1 往復 ≒ 170ms × 段数）
//   並列化の前: 担当の編集者 5 / 案件の担当 D 5 / チームの代表ディレクター 6 / 担当なし 4
//   （同じテストを並列化する前のコードで動かして確かめた値）
const STAGES_BEFORE = { 'u-ed': 5, 'u-dir': 5, 'u-td': 6, 'u-new': 4 };
const STAGES = { 'u-ed': 2, 'u-dir': 3, 'u-td': 4, 'u-new': 1 };

const USERS = ['u-ed', 'u-dir', 'u-td', 'u-new'];

describe('GET /dashboard/my-focus: 返す内容と問い合わせは並列化の前後で同じ', () => {
  test.each(USERS)('%s: 応答の JSON が一致する', async (uid) => {
    const r = await get(uid);
    expect(r.status).toBe(200);
    expect(r.body).toEqual(EXPECTED[uid]);
  });
  test.each(USERS)('%s: 問い合わせの中身が一致する（順序は問わない）', async (uid) => {
    await get(uid);
    expect(mockDb.signatures()).toEqual([...QUERIES[uid]].sort());
  });
  test('limit を付けると items だけ減り、件数（counts）は変わらない', async () => {
    const r = await get('u-ed', '?limit=1');
    expect(r.status).toBe(200);
    expect(r.body.items.map(i => i.id)).toEqual(['cr-06']);
    expect(r.body.has_more).toBe(true);
    expect(r.body.counts).toEqual(EXPECTED['u-ed'].counts);
  });
  test('本人専用: ほかの人の ID をクエリやヘッダーで渡しても、ログイン中の人の分だけ返す', async () => {
    mockDb.reset();
    const r = await fetch(`${base}/dashboard/my-focus?user_id=u-td`, { headers: { 'x-test-user': 'u-ed', 'x-view-as': 'admin' } });
    expect(await r.json()).toEqual(EXPECTED['u-ed']);
    expect(mockDb.signatures()).toEqual([...QUERIES['u-ed']].sort());
  });
});

describe('GET /dashboard/my-focus: 直列の段数', () => {
  test.each(USERS)('%s', async (uid) => {
    await get(uid);
    expect(mockDb.stageCount()).toBe(STAGES[uid]);
    expect(STAGES[uid]).toBeLessThan(STAGES_BEFORE[uid]);
  });
  test('チームの代表ディレクター: どの問い合わせが同時に走るか', async () => {
    await get('u-td');
    expect(mockDb.byStage()).toEqual([
      // 1 段目: ログイン中の人の ID だけで決まるもの
      [Q.myTeams('u-td'), Q.directed('u-td'), Q.produced('u-td'), Q.routeA('u-td'), Q.teamsAll].sort(),
      // 2 段目: 自分のチームの ID が要る
      [Q.usersInTeams(['t1'])],
      // 3 段目: チームのメンバーと、自分が D/P の案件の ID が要る
      [Q.routeB(['p2']), Q.routeC(['u-ed2', 'u-ed'])].sort(),
      // 4 段目: 候補の CR から案件の D/P を拾ってから
      [Q.projUsers(['u-td', 'u-prod', 'u-dir'])],
    ]);
  });
});

// ---- エラー時の応答 ----
const kindOf = (q) => {
  if (q.table === 'teams') return q.has('eq', 'director_id') ? 'myTeams' : 'teamsAll';
  if (q.table === 'projects') return q.has('eq', 'director_id') ? 'directed' : 'produced';
  if (q.table === 'users') return q.has('in', 'team_id') ? 'usersInTeams' : (q.has('in', 'id') ? 'projUsers' : 'usersOther');
  if (q.table === 'creatives') {
    if (q.has('eq', 'assignee_filter.user_id')) return 'routeA';
    return q.has('in', 'project_id') ? 'routeB' : 'routeC';
  }
  return 'other';
};
const failing = (...kinds) => mockDb.failWhen(q => (kinds.includes(kindOf(q)) ? { message: `E-${kindOf(q)}` } : null));

describe('GET /dashboard/my-focus: DB エラーは 500 とそのエラー文言（従来どおり）', () => {
  // チーム代表（u-td）は全部の問い合わせを通る
  test.each(['myTeams', 'usersInTeams', 'directed', 'produced', 'routeA', 'routeB', 'routeC', 'teamsAll', 'projUsers'])('%s が失敗', async (kind) => {
    failing(kind);
    const r = await get('u-td');
    expect(r.status).toBe(500);
    expect(r.body).toEqual({ error: `E-${kind}` });
  });
  // 複数が同時に失敗したとき、どのエラー文言を返すか（従来の直列コードで先に確かめていた方）
  test.each([
    [['myTeams', 'directed'], 'myTeams'],
    [['myTeams', 'routeA'], 'myTeams'],
    [['usersInTeams', 'directed'], 'usersInTeams'],
    [['usersInTeams', 'teamsAll'], 'usersInTeams'],
    [['directed', 'produced'], 'directed'],
    [['produced', 'routeA'], 'produced'],
    [['produced', 'teamsAll'], 'produced'],
    [['routeA', 'teamsAll'], 'routeA'],
    [['routeB', 'teamsAll'], 'routeB'],
    [['routeC', 'teamsAll'], 'routeC'],
    [['teamsAll', 'projUsers'], 'teamsAll'],
  ])('%j が同時に失敗 → %s のエラーを返す', async (kinds, first) => {
    failing(...kinds);
    const r = await get('u-td');
    expect(r.status).toBe(500);
    expect(r.body).toEqual({ error: `E-${first}` });
  });
});
