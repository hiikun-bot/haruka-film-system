// GET /creatives（クリエイティブ一覧）の特性テスト。
// 速度改善の前後で「応答が 1 バイトも変わらない」ことと、DB への問い合わせの中身・段数を確かめる。
// 行ごとの出し分け（perm）は admin / プロデューサー / ディレクター / 編集者 と VIEW AS で確かめる（ADR 015）。
// supabase はメモリ上の偽物（tests/helpers/list-perf-fake.js）。
jest.mock('../supabase', () => require('./helpers/list-perf-fake').client);
jest.mock('../auth', () => require('./helpers/list-perf-fake').authMock());
// 権限（project.create_edit / project.delete）は偽 DB の grants で決める
jest.mock('../utils/roles', () => ({
  ...jest.requireActual('../utils/roles'),
  roleCodesHavePermission: (codes, key) => require('./helpers/list-perf-fake').roleCodesHavePermission(codes, key),
}));

const fake = require('./helpers/list-perf-fake');
const { invalidateAvatarRefCache, avatarRefUrl, avatarVer } = require('../utils/avatar-ref');

let app;
beforeAll(async () => { app = await fake.startApp(require('../routes/haruka')); });
afterAll(() => app && app.close());

// ---------- 問い合わせ（偽 DB の記録の書き方。routes/haruka.js の GET /creatives と同じ並び） ----------
const COLS_HEAD = 'id,file_name,status,draft_deadline,final_deadline,internal_code,help_flag,talent_flag,special_payable_by,memo,appeal_type_id,frameio_url,delivered_at,creative_type,team_id,project_id,created_at,updated_at';
const COLS_OPTIONAL = ',force_delivered,force_delivered_reason,force_delivered_at';
const EMBED_TAIL = 'project_cycles(id,year,month),creative_files(id,version,uploaded_at),creative_assignments(id,role,rank_applied,created_at,users(id,full_name,nickname,role,rank,team_id))';
const PROJECT_COLS = '(id,name,client_id,producer_id,director_id,sub_director_ids,sub_producer_ids,sheet_url,regulation_url,clients(id,name,status))';
const CA_FILTER = ',ca_filter:creative_assignments!inner(user_id)';
const mainSelect = ({ optional = true, inner = false, assignee = false } = {}) =>
  `creatives select(${COLS_HEAD}${optional ? COLS_OPTIONAL : ''},projects${inner ? '!inner' : ''}${PROJECT_COLS},${EMBED_TAIL}${assignee ? CA_FILTER : ''}) count=exact`;
const lightSelect = ({ inner = false, assignee = false } = {}) =>
  `creatives select(id,file_name,status,draft_deadline,final_deadline,help_flag,creative_type,project_id,created_at,projects${inner ? '!inner' : ''}(id,name,client_id,clients(id,name)),creative_assignments(id,role,users(id,full_name,nickname))${assignee ? CA_FILTER : ''}) count=exact`;
const ORDER = 'order(final_deadline.asc.nullslast)';
const Q_MAIN_DEFAULT = `${mainSelect()} neq(status,納品) ${ORDER} range(0,49)`;
const Q_TEAMS = 'teams select(id,team_code,team_name,director_id,producer_id,director:director_id(id,full_name,nickname),team_members(user_id))';
const Q_AVATAR = 'users select(id,avatar_url) not.is(avatar_url,null)';
const Q_PROJECT_USERS = (ids) => `users select(id,full_name,nickname) in(id,[${ids.join(',')}])`;
const Q_CLIENT_AXES = (ids) => `client_appeal_axes select(id,name) in(id,[${ids.join(',')}])`;
const Q_PROJECT_AXES = (ids) => `project_appeal_axes select(id,name) in(id,[${ids.join(',')}])`;
const Q_NAME_SEARCH = (pat) => `creative_assignments select(creative_id,users!inner(full_name,nickname)) or@users(full_name.ilike.${pat},nickname.ilike.${pat})`;
const Q_ROLES = (id) => `user_roles select(role_id) eq(user_id,${id})`;

const AVATAR_D = `data:image/jpeg;base64,${'D'.repeat(3000)}`;
const AVATAR_E = `data:image/png;base64,${'E'.repeat(2000)}`;

const ADMIN = { 'x-test-user': 'u-admin', 'x-test-role': 'admin' };
const PRODUCER = { 'x-test-user': 'u-pd', 'x-test-role': 'producer' };
const DIRECTOR = { 'x-test-user': 'u-dir', 'x-test-role': 'director' };
const EDITOR = { 'x-test-user': 'u-ed', 'x-test-role': 'editor' };
// 最高管理者が編集者として見る（VIEW AS）
const ADMIN_AS_EDITOR = { ...ADMIN, 'x-test-super': '1', 'x-view-as': 'editor' };

const user = (id, full_name, role, extra = {}) => ({ id, full_name, nickname: null, role, rank: 'B', team_id: null, avatar_url: null, ...extra });
const creative = (id, file_name, status, final_deadline, extra = {}) => ({
  id, file_name, status, draft_deadline: null, final_deadline, internal_code: null, help_flag: false, talent_flag: false,
  special_payable_by: null, memo: null, appeal_type_id: null, frameio_url: null, delivered_at: null,
  creative_type: 'video_short', team_id: null, project_id: null, cycle_id: null,
  created_at: '2026-12-01T00:00:00+00:00', updated_at: '2026-12-02T00:00:00+00:00',
  force_delivered: false, force_delivered_reason: null, force_delivered_at: null, ...extra,
});
const assign = (id, creative_id, user_id, role, extra = {}) => ({ id, creative_id, user_id, role, rank_applied: null, created_at: '2026-12-01T00:00:00+00:00', ...extra });

beforeEach(() => {
  fake.reset();
  invalidateAvatarRefCache();
  // 既定の権限（supabase_schema.sql のシードと同じ向き）: 案件の編集・削除は admin と P 層
  fake.state.grants = { producer: ['project.create_edit', 'project.delete'], secretary: ['project.create_edit', 'project.delete'] };
  fake.state.relations = {
    creatives: {
      projects: { table: 'projects', kind: 'one', local: 'project_id' },
      project_cycles: { table: 'project_cycles', kind: 'one', local: 'cycle_id' },
      creative_files: { table: 'creative_files', kind: 'many', foreign: 'creative_id' },
      creative_assignments: { table: 'creative_assignments', kind: 'many', foreign: 'creative_id' },
    },
    projects: { clients: { table: 'clients', kind: 'one', local: 'client_id' } },
    creative_assignments: { users: { table: 'users', kind: 'one', local: 'user_id' } },
    teams: {
      director_id: { table: 'users', kind: 'one', local: 'director_id' },
      team_members: { table: 'team_members', kind: 'many', foreign: 'team_id' },
    },
  };
  fake.state.columns.user_roles = ['user_id', 'role_id'];
  fake.state.tables = {
    users: [
      user('u-admin', '管理 一郎', 'admin'),
      user('u-pd', '製作 二葉', 'producer', { nickname: 'ふたば' }),
      user('u-dir', '監督 三太', 'director', { team_id: 't-1', avatar_url: AVATAR_D, rank: 'A' }),
      user('u-dir2', '監督 四郎', 'director', { team_id: 't-2' }),
      user('u-ed', '編集 五月', 'editor', { team_id: 't-1', avatar_url: AVATAR_E, nickname: 'さつき', rank: 'A' }),
      user('u-ed2', '編集 六花', 'editor'),
      user('u-des', '意匠 七海', 'designer', { team_id: 't-2' }),
      user('u-wc', '確認 八雲', 'editor'),
    ],
    user_roles: [],
    teams: [
      { id: 't-1', team_code: 'A', team_name: 'Aチーム', director_id: 'u-dir', producer_id: 'u-pd' },
      { id: 't-2', team_code: 'B', team_name: 'Bチーム', director_id: 'u-dir2', producer_id: null },
      { id: 't-3', team_code: 'C', team_name: 'Cチーム', director_id: null, producer_id: null },
    ],
    team_members: [
      { team_id: 't-1', user_id: 'u-ed' },
      { team_id: 't-2', user_id: 'u-ed2' },
      { team_id: 't-2', user_id: 'u-des' },
      { team_id: 't-3', user_id: 'u-wc' },
    ],
    clients: [
      { id: 'cl-1', name: 'クライアント甲', status: 'active' },
      { id: 'cl-2', name: 'クライアント乙', status: 'ended' },
    ],
    projects: [
      { id: 'p-1', name: '案件一', client_id: 'cl-1', producer_id: 'u-pd', director_id: 'u-dir', sub_director_ids: [], sub_producer_ids: [], sheet_url: 'https://example.test/sheet/p-1', regulation_url: null },
      { id: 'p-2', name: '案件二', client_id: 'cl-2', producer_id: null, director_id: null, sub_director_ids: null, sub_producer_ids: null, sheet_url: null, regulation_url: 'https://example.test/regulation/p-2' },
      { id: 'p-3', name: '案件三', client_id: 'cl-1', producer_id: 'u-pd', director_id: 'u-dir2', sub_director_ids: ['u-dir'], sub_producer_ids: [], sheet_url: null, regulation_url: null },
    ],
    project_cycles: [
      { id: 'cy-1', year: 2026, month: 12 },
      { id: 'cy-2', year: 2027, month: 1 },
    ],
    creatives: [
      creative('c-01', 'A_動画_編集中.mp4', '編集', '2026-12-20', { project_id: 'p-1', team_id: 't-1', cycle_id: 'cy-1', appeal_type_id: 'ax-c1', memo: '急ぎ対応', internal_code: 'IC-001', help_flag: true }),
      creative('c-02', 'B_動画_Dチェック.mp4', 'Dチェック', '2026-12-18', { project_id: 'p-1', team_id: 't-1', cycle_id: 'cy-1', appeal_type_id: 'ax-p1', creative_type: 'video_long' }),
      creative('c-03', 'C_バナー_Dチェック.png', 'Dチェック', '2026-12-25', { project_id: 'p-2', cycle_id: 'cy-2', creative_type: 'design_banner' }),
      creative('c-04', 'D_動画_Pチェック.mp4', 'Pチェック', '2026-12-19', { project_id: 'p-1', team_id: 't-1', cycle_id: 'cy-1', appeal_type_id: 'ax-both', frameio_url: 'https://example.test/frame/c-04' }),
      creative('c-05', 'E_動画_クライアント確認.mp4', 'クライアントチェック中', '2026-12-22', { project_id: 'p-3', team_id: 't-2', talent_flag: true }),
      creative('c-06', 'F_動画_納品済.mp4', '納品', '2026-11-30', { project_id: 'p-1', team_id: 't-1', delivered_at: '2026-11-29T03:00:00+00:00' }),
      creative('c-07', 'G_LP_Wチェック', 'Wチェック', '2026-12-21', { project_id: 'p-3', team_id: 't-2', creative_type: 'lp' }),
      creative('c-08', 'H_未着手_期限なし', '未着手', null, { team_id: 't-3' }),
      creative('c-09', 'I_サムネ_保留.png', '保留', '2026-12-23', { project_id: 'p-2', creative_type: 'design_thumbnail', appeal_type_id: 'ax-missing', memo: 'バナーと同時進行' }),
      creative('c-10', 'J_HP_状態不明', '謎の状態', '2026-12-24', { project_id: 'p-1', team_id: 't-1', creative_type: 'hp', special_payable_by: 'u-pd' }),
      creative('c-11', 'K_動画_強制納品.mp4', 'Dチェック後修正', '2026-12-26', { project_id: 'p-3', team_id: 't-1', force_delivered: true, force_delivered_reason: 'テスト', force_delivered_at: '2026-12-10T00:00:00+00:00' }),
    ],
    creative_assignments: [
      assign('a-01', 'c-01', 'u-ed', 'editor', { rank_applied: 'A' }),
      assign('a-02', 'c-02', 'u-ed', 'editor'),
      assign('a-03', 'c-03', 'u-ed2', 'editor'),
      assign('a-04', 'c-04', 'u-ed', 'editor'),
      assign('a-05', 'c-04', 'u-dir', 'director'),
      assign('a-06', 'c-04', 'u-pd', 'producer'),
      assign('a-07', 'c-05', 'u-dir2', 'director_as_editor'),
      assign('a-08', 'c-06', 'u-ed', 'editor'),
      assign('a-09', 'c-07', 'u-des', 'designer'),
      assign('a-10', 'c-07', 'u-wc', 'wcheck'),
      assign('a-11', 'c-09', 'u-des', 'designer'),
      assign('a-12', 'c-11', 'u-ed', 'editor'),
      assign('a-13', 'c-10', 'u-gone', 'director'), // 相手のユーザーが居ない担当行（users は null）
    ],
    creative_files: [
      { id: 'f-1', creative_id: 'c-01', version: 1, uploaded_at: '2026-12-01T01:00:00+00:00' },
      { id: 'f-2', creative_id: 'c-01', version: 2, uploaded_at: '2026-12-02T01:00:00+00:00' },
      { id: 'f-3', creative_id: 'c-06', version: 1, uploaded_at: '2026-11-20T01:00:00+00:00' },
      { id: 'f-4', creative_id: 'c-02', version: 1, uploaded_at: '2026-12-03T01:00:00+00:00' },
      { id: 'f-5', creative_id: 'c-02', version: 1, uploaded_at: '2026-12-04T01:00:00+00:00' },
    ],
    client_appeal_axes: [
      { id: 'ax-c1', name: '訴求A（クライアント側）' },
      { id: 'ax-both', name: '訴求C（クライアント側）' },
    ],
    project_appeal_axes: [
      { id: 'ax-p1', name: '訴求B（案件側）' },
      { id: 'ax-both', name: '訴求C（案件側）' },
    ],
  };
});

const getCreatives = (query, headers) => fake.httpGet(`${app.base}/creatives${query ? `?${query}` : ''}`, headers);
// 応答の控え。snap は中身ごと（代表のケースだけ）、fingerprint は指紋だけ（本文が 1 バイトでも変われば sha256 が変わる）
const snap = ({ status, body, sha256 }) => ({ status, body, sha256 });
const fingerprint = ({ status, sha256 }) => ({ status, sha256 });
const ids = (r) => r.body.data.map(c => c.id);
const byId = (r) => Object.fromEntries(r.body.data.map(c => [c.id, c]));
// 段ごとに並べ替えた問い合わせの一覧（同じ段の中の出した順は問わない）
const queriesByWave = () => fake.queries().slice().sort();

// 納品済みを除いた既定の並び（最終納期の昇順・納期なしは最後）
const DEFAULT_ORDER = ['c-02', 'c-04', 'c-01', 'c-07', 'c-05', 'c-09', 'c-10', 'c-03', 'c-11', 'c-08'];
// 既定の一覧に出てくる案件の D / P（出てきた順）と訴求軸
const DEFAULT_PROJECT_USERS = ['u-dir', 'u-pd', 'u-dir2'];
const DEFAULT_APPEAL_IDS = ['ax-p1', 'ax-both', 'ax-c1', 'ax-missing'];

describe('GET /creatives の応答（変更の前後で同じ）', () => {
  test('admin・既定: 納品済みを除き、最終納期の順。ボール・チーム・訴求軸・サムネ・perm を付ける', async () => {
    const r = await getCreatives('', ADMIN);
    expect(snap(r)).toMatchSnapshot();
    expect(r.status).toBe(200);
    expect(ids(r)).toEqual(DEFAULT_ORDER);
    expect({ total: r.body.total, limit: r.body.limit, offset: r.body.offset }).toEqual({ total: 10, limit: 50, offset: 0 });
    const c = byId(r);
    // 応答に載せない埋め込み
    expect(r.body.data.some(x => 'creative_files' in x || 'ca_filter' in x)).toBe(false);
    // サムネ: 版が大きい方 → 同じ版なら新しい方
    expect([c['c-01'].thumb_file_id, c['c-02'].thumb_file_id, c['c-03'].thumb_file_id]).toEqual(['f-2', 'f-5', null]);
    // 訴求軸: クライアント側 → 案件側 の順で名前を引く。どちらにも無ければ null
    expect([c['c-01'].appeal_name, c['c-02'].appeal_name, c['c-04'].appeal_name, c['c-09'].appeal_name, c['c-03'].appeal_name])
      .toEqual(['訴求A（クライアント側）', '訴求B（案件側）', '訴求C（クライアント側）', null, null]);
    // チーム
    expect(c['c-01'].teams).toEqual({ id: 't-1', team_code: 'A', team_name: 'Aチーム' });
    expect(c['c-03'].teams).toBeNull();
    // ボール
    expect(c['c-01'].ball_holder).toMatchObject({ type: 'editor', user_id: 'u-ed', holder: '編集 五月' });
    expect(c['c-02'].ball_holder).toMatchObject({ type: 'director', user_id: 'u-dir', user_ids: ['u-dir'] });   // 案件の担当 D
    expect(c['c-03'].ball_holder).toMatchObject({ type: 'director', user_id: 'u-dir2', user_ids: ['u-dir2'] }); // 所属チームの D
    expect(c['c-04'].ball_holder).toMatchObject({ type: 'producer', user_id: 'u-pd', user_ids: ['u-pd'] });     // 担当行の P
    expect(c['c-05'].ball_holder).toMatchObject({ type: 'client', user_id: null, user_ids: ['u-dir2'] });
    expect(c['c-07'].ball_holder).toMatchObject({ type: 'wcheck', user_id: 'u-wc' });
    expect(c['c-08'].ball_holder).toMatchObject({ type: 'editor', user_id: null, holder: '編集者' });
    expect(c['c-09'].ball_holder).toMatchObject({ type: 'editor', user_id: 'u-des' });
    expect(c['c-10'].ball_holder).toMatchObject({ type: 'unknown' });
    // アバターは参照 URL（担当行・ボール保持者・案件の D）
    const refD = avatarRefUrl('u-dir', avatarVer(AVATAR_D));
    const refE = avatarRefUrl('u-ed', avatarVer(AVATAR_E));
    expect(c['c-01'].creative_assignments[0].users.avatar_url).toBe(refE);
    expect(c['c-01'].ball_holder.holder_user.avatar_url).toBe(refE);
    expect(c['c-02'].ball_holder.holder_user).toEqual({ id: 'u-dir', full_name: '監督 三太', nickname: null, avatar_url: refD });
    expect(c['c-03'].ball_holder.holder_user).toEqual({ id: 'u-dir2', full_name: '監督 四郎', nickname: null, avatar_url: null });
    expect(c['c-10'].creative_assignments[0].users).toBeNull();
    // admin は全部できる
    expect(r.body.data.every(x => x.perm.can_edit && x.perm.can_edit_assignees && x.perm.can_delete)).toBe(true);
    expect(r.text).not.toContain('base64');
  });

  test('プロデューサー（案件の編集・削除の権限あり）: admin と同じく全部できる', async () => {
    const r = await getCreatives('', PRODUCER);
    expect(fingerprint(r)).toMatchSnapshot();
    expect(r.body.data.every(x => x.perm.can_edit && x.perm.can_edit_assignees && x.perm.can_delete)).toBe(true);
  });

  test('ディレクター: 案件の担当 D・チームのリーダー・担当行のあるものだけ', async () => {
    const r = await getCreatives('', DIRECTOR);
    expect(fingerprint(r)).toMatchSnapshot();
    const c = byId(r);
    expect(c['c-02'].perm).toEqual({ can_edit: true, can_edit_assignees: true, can_delete: true });   // 案件 p-1 の担当 D
    expect(c['c-05'].perm).toEqual({ can_edit: true, can_edit_assignees: true, can_delete: true });   // 案件 p-3 のサブ D
    expect(c['c-03'].perm).toEqual({ can_edit: false, can_edit_assignees: false, can_delete: false }); // 関係のない案件
    expect(c['c-08'].perm).toEqual({ can_edit: false, can_edit_assignees: false, can_delete: false });
  });

  test('編集者: 自分が担当のものだけ。納品済み（強制納品を含む）は削除できない', async () => {
    const r = await getCreatives('include_done=1', EDITOR);
    expect(fingerprint(r)).toMatchSnapshot();
    const c = byId(r);
    expect(c['c-01'].perm).toEqual({ can_edit: true, can_edit_assignees: true, can_delete: true });
    expect(c['c-06'].perm).toEqual({ can_edit: true, can_edit_assignees: true, can_delete: false });  // 納品
    expect(c['c-11'].perm).toEqual({ can_edit: true, can_edit_assignees: true, can_delete: false });  // 強制納品
    expect(c['c-03'].perm).toEqual({ can_edit: false, can_edit_assignees: false, can_delete: false }); // 担当外
  });

  test('VIEW AS（最高管理者 → 編集者）: 編集者の権限で判定する（本人は担当ではないので全部不可）', async () => {
    const r = await getCreatives('', ADMIN_AS_EDITOR);
    expect(fingerprint(r)).toMatchSnapshot();
    expect(r.body.data.some(x => x.perm.can_edit || x.perm.can_edit_assignees || x.perm.can_delete)).toBe(false);
  });

  test('最高管理者でない人の X-View-As は無視される', async () => {
    const plain = await getCreatives('', PRODUCER);
    const spoofed = await getCreatives('', { ...PRODUCER, 'x-view-as': 'editor' });
    expect(spoofed.sha256).toBe(plain.sha256);
  });

  test('ログインしていなければ 401', async () => {
    const r = await getCreatives('', {});
    expect(snap(r)).toMatchSnapshot();
    expect(r.status).toBe(401);
    expect(fake.queries()).toEqual([]);
  });
});

describe('GET /creatives の絞り込み・ページ送り（変更の前後で同じ）', () => {
  test('include_done=1: 納品済みも含める', async () => {
    const r = await getCreatives('include_done=1', ADMIN);
    expect(fingerprint(r)).toMatchSnapshot();
    expect(ids(r)).toEqual(['c-06', ...DEFAULT_ORDER]);
    expect(byId(r)['c-06'].ball_holder).toMatchObject({ type: 'done', holder: '完了' });
  });

  test('limit・offset: 件数は全体、行は範囲だけ', async () => {
    const r = await getCreatives('limit=3&offset=2', ADMIN);
    expect(fingerprint(r)).toMatchSnapshot();
    expect(ids(r)).toEqual(['c-01', 'c-07', 'c-05']);
    expect({ total: r.body.total, limit: r.body.limit, offset: r.body.offset }).toEqual({ total: 10, limit: 3, offset: 2 });
  });

  test('project_id・cycle_id・status', async () => {
    const r = await getCreatives('project_id=p-1&cycle_id=cy-1&status=' + encodeURIComponent('Dチェック'), ADMIN);
    expect(fingerprint(r)).toMatchSnapshot();
    expect(ids(r)).toEqual(['c-02']);
  });

  test('tab=video / tab=design（design は lp・hp・line も含む）', async () => {
    const video = await getCreatives('tab=video', ADMIN);
    const design = await getCreatives('tab=design', ADMIN);
    expect(fingerprint(video)).toMatchSnapshot();
    expect(fingerprint(design)).toMatchSnapshot();
    expect(ids(video)).toEqual(['c-02', 'c-04', 'c-01', 'c-05', 'c-11', 'c-08']);
    expect(ids(design)).toEqual(['c-07', 'c-09', 'c-10', 'c-03']);
  });

  test('client_id: 1 件・複数', async () => {
    const one = await getCreatives('client_id=cl-2', ADMIN);
    const many = await getCreatives('client_id=cl-1,cl-2', ADMIN);
    expect(fingerprint(one)).toMatchSnapshot();
    expect(fingerprint(many)).toMatchSnapshot();
    expect(ids(one)).toEqual(['c-09', 'c-03']);
    expect(ids(many)).toEqual(DEFAULT_ORDER.filter(id => id !== 'c-08')); // 案件の無い c-08 は落ちる
  });

  test('assignee_id: 1 人・複数。絞り込み用の埋め込み（ca_filter）は応答に載せず、担当者は全員返す', async () => {
    const one = await getCreatives('assignee_id=u-dir', ADMIN);
    const many = await getCreatives('assignee_id=u-des,u-ed2', ADMIN);
    expect(fingerprint(one)).toMatchSnapshot();
    expect(fingerprint(many)).toMatchSnapshot();
    expect(ids(one)).toEqual(['c-04']);
    expect(one.body.data[0].creative_assignments.map(a => a.id)).toEqual(['a-04', 'a-05', 'a-06']);
    expect('ca_filter' in one.body.data[0]).toBe(false);
    expect(ids(many)).toEqual(['c-07', 'c-09', 'c-03']);
  });

  test('q: ファイル名・メモ・担当者の名前で探す（納品済みも含む）', async () => {
    const byFile = await getCreatives('q=' + encodeURIComponent('バナー'), ADMIN);
    const byName = await getCreatives('q=' + encodeURIComponent('五月'), ADMIN);
    const byNick = await getCreatives('q=' + encodeURIComponent('さつ(き)'), ADMIN); // カッコは取り除かれる
    expect(fingerprint(byFile)).toMatchSnapshot();
    expect(fingerprint(byName)).toMatchSnapshot();
    expect(ids(byFile)).toEqual(['c-09', 'c-03']);                         // メモ・ファイル名
    expect(ids(byName)).toEqual(['c-06', 'c-02', 'c-04', 'c-01', 'c-11']); // 担当者の名前
    expect(ids(byNick)).toEqual(ids(byName));
  });

  test('該当なし: 空の一覧', async () => {
    const r = await getCreatives('project_id=p-none', ADMIN);
    expect(snap(r)).toMatchSnapshot();
    expect(r.body).toEqual({ data: [], total: 0, limit: 50, offset: 0 });
  });

  test('fields=light: 集計用の軽い列だけ。ボール・チーム・perm・アバターは付けない', async () => {
    const r = await getCreatives('fields=light&include_done=1&limit=500', ADMIN);
    expect(snap(r)).toMatchSnapshot();
    expect(ids(r)).toEqual(['c-06', ...DEFAULT_ORDER]);
    expect(Object.keys(r.body.data[0])).toEqual(['id', 'file_name', 'status', 'draft_deadline', 'final_deadline', 'help_flag', 'creative_type', 'project_id', 'created_at', 'projects', 'creative_assignments']);
    expect(r.body.data[0].creative_assignments[0].users).toEqual({ id: 'u-ed', full_name: '編集 五月', nickname: 'さつき' });
    expect({ total: r.body.total, limit: r.body.limit, offset: r.body.offset }).toEqual({ total: 11, limit: 500, offset: 0 });
  });

  test('fields=light と assignee_id: ca_filter は応答に載せない', async () => {
    const r = await getCreatives('fields=light&assignee_id=u-wc', ADMIN);
    expect(fingerprint(r)).toMatchSnapshot();
    expect(ids(r)).toEqual(['c-07']);
    expect('ca_filter' in r.body.data[0]).toBe(false);
  });
});

describe('GET /creatives: 列・表が無い環境と失敗時（変更の前後で同じ）', () => {
  test('force_delivered などの列が無い: その列を外して取り直す', async () => {
    fake.state.columns.creatives = Object.keys(fake.state.tables.creatives[0]).filter(k => !k.startsWith('force_delivered'));
    const r = await getCreatives('', ADMIN);
    expect(fingerprint(r)).toMatchSnapshot();
    expect(r.status).toBe(200);
    expect(ids(r)).toEqual(DEFAULT_ORDER);
    expect('force_delivered' in r.body.data[0]).toBe(false);
  });

  test('一覧本体が読めない: 500', async () => {
    fake.state.failWhen = (q) => (q.table === 'creatives' ? { code: 'XX000', message: 'creatives が読めません' } : null);
    const r = await getCreatives('', ADMIN);
    expect(snap(r)).toMatchSnapshot();
    expect(r.status).toBe(500);
    expect(r.body).toEqual({ error: 'creatives が読めません' });
  });

  test('q の担当者名の検索が読めない: 500（一覧本体は引かない）', async () => {
    fake.state.failWhen = (q) => (q.table === 'creative_assignments' ? { code: 'XX000', message: '担当者の検索に失敗' } : null);
    const r = await getCreatives('q=' + encodeURIComponent('五月'), ADMIN);
    expect(snap(r)).toMatchSnapshot();
    expect(r.status).toBe(500);
    expect(fake.queries()).toEqual([`1| ${Q_NAME_SEARCH('%五月%')}`]);
  });

  test('teams が読めない: チーム・チーム経由のディレクターを付けずに返す', async () => {
    fake.state.failWhen = (q) => (q.table === 'teams' ? { code: 'XX000', message: 'teams が読めません' } : null);
    const r = await getCreatives('', ADMIN);
    expect(fingerprint(r)).toMatchSnapshot();
    expect(r.status).toBe(200);
    const c = byId(r);
    expect(c['c-01'].teams).toBeNull();
    expect(c['c-03'].ball_holder).toMatchObject({ type: 'director', holder: 'ディレクター', user_ids: [] });
  });

  test('アバターの参照が取れない: avatar_url は null で一覧は返す', async () => {
    fake.state.failWhen = (q) => (q.table === 'users' && fake.describe(q) === Q_AVATAR ? { code: 'XX000', message: 'avatar が読めません' } : null);
    const r = await getCreatives('', ADMIN);
    expect(fingerprint(r)).toMatchSnapshot();
    expect(r.status).toBe(200);
    expect(byId(r)['c-01'].creative_assignments[0].users.avatar_url).toBeNull();
    expect(byId(r)['c-02'].ball_holder.holder_user.avatar_url).toBeNull();
  });

  test('案件の D / P が読めない: 案件経由のボール保持者は付かない（チーム経由にフォールバック）', async () => {
    fake.state.failWhen = (q) => (q.table === 'users' && fake.describe(q).startsWith('users select(id,full_name,nickname)') ? { code: 'XX000', message: 'users が読めません' } : null);
    const r = await getCreatives('', ADMIN);
    expect(fingerprint(r)).toMatchSnapshot();
    expect(r.status).toBe(200);
    const c = byId(r);
    expect(c['c-02'].ball_holder).toMatchObject({ type: 'director', user_id: 'u-dir' }); // 編集者のチームの D
    expect(c['c-05'].ball_holder).toMatchObject({ type: 'client', user_ids: ['u-dir2'] });
  });

  test('訴求軸の表が読めない: appeal_name は null', async () => {
    fake.state.failWhen = (q) => (/appeal_axes$/.test(q.table) ? { code: '42P01', message: `relation "public.${q.table}" does not exist` } : null);
    const r = await getCreatives('', ADMIN);
    expect(fingerprint(r)).toMatchSnapshot();
    expect(r.status).toBe(200);
    expect(r.body.data.every(x => x.appeal_name === null)).toBe(true);
  });

  test('訴求軸がクライアント側の表だけ読めない: 案件側の名前で埋める', async () => {
    fake.state.failWhen = (q) => (q.table === 'client_appeal_axes' ? { code: 'XX000', message: '読めません' } : null);
    const r = await getCreatives('', ADMIN);
    expect(fingerprint(r)).toMatchSnapshot();
    const c = byId(r);
    expect([c['c-01'].appeal_name, c['c-02'].appeal_name, c['c-04'].appeal_name]).toEqual([null, '訴求B（案件側）', '訴求C（案件側）']);
  });

  test('権限が読めない: perm を付けずに返す（画面は今までどおり出し、押したときにサーバーが判定する）', async () => {
    fake.state.permError = '権限が読めません';
    const r = await getCreatives('', EDITOR);
    expect(fingerprint(r)).toMatchSnapshot();
    expect(r.status).toBe(200);
    expect(ids(r)).toEqual(DEFAULT_ORDER);
    expect(r.body.data.some(x => 'perm' in x)).toBe(false);
  });
});

describe('GET /creatives の DB への問い合わせ（直列の段数）', () => {
  test('既定: 3 段（一覧本体と teams・アバター → 案件の D / P → 訴求軸）', async () => {
    await getCreatives('', ADMIN);
    expect(queriesByWave()).toEqual([
      `1| ${Q_MAIN_DEFAULT}`,
      `1| ${Q_TEAMS}`,
      `1| ${Q_AVATAR}`,
      `2| ${Q_PROJECT_USERS(DEFAULT_PROJECT_USERS)}`,
      `3| ${Q_CLIENT_AXES(DEFAULT_APPEAL_IDS)}`,
      `3| ${Q_PROJECT_AXES(DEFAULT_APPEAL_IDS)}`,
    ].sort());
    expect(fake.stages()).toBe(3);
    // 一覧本体・teams では base64 を引かない（引くのはアバターの参照を温める 1 回だけ）
    expect(fake.receivedText('creatives')).not.toContain('base64');
    expect(fake.receivedText('teams')).not.toContain('base64');
  });

  test('アバターの参照キャッシュが温まっているとき: base64 は DB から受け取らない', async () => {
    await getCreatives('', ADMIN);
    fake.clearLog();
    await getCreatives('', ADMIN);
    expect(queriesByWave()).toEqual([
      `1| ${Q_MAIN_DEFAULT}`,
      `1| ${Q_TEAMS}`,
      `2| ${Q_PROJECT_USERS(DEFAULT_PROJECT_USERS)}`,
      `3| ${Q_CLIENT_AXES(DEFAULT_APPEAL_IDS)}`,
      `3| ${Q_PROJECT_AXES(DEFAULT_APPEAL_IDS)}`,
    ].sort());
    expect(fake.stages()).toBe(3);
    expect(fake.receivedText()).not.toContain('base64');
  });

  test('ロールのキャッシュが切れているとき: 実効ロールの取得は一覧本体と同じ段に入る（段は増えない）', async () => {
    await getCreatives('', { ...EDITOR, 'x-test-cold-roles': '1' });
    expect(queriesByWave()).toEqual([
      `1| ${Q_MAIN_DEFAULT}`,
      `1| ${Q_TEAMS}`,
      `1| ${Q_AVATAR}`,
      `1| ${Q_ROLES('u-ed')}`,
      `2| ${Q_PROJECT_USERS(DEFAULT_PROJECT_USERS)}`,
      `3| ${Q_CLIENT_AXES(DEFAULT_APPEAL_IDS)}`,
      `3| ${Q_PROJECT_AXES(DEFAULT_APPEAL_IDS)}`,
    ].sort());
    expect(fake.stages()).toBe(3);
  });

  test('訴求軸の付いた行が無いとき: 2 段（訴求軸は引かない）', async () => {
    await getCreatives('project_id=p-3', ADMIN);
    expect(queriesByWave()).toEqual([
      `1| ${mainSelect()} eq(project_id,p-3) neq(status,納品) ${ORDER} range(0,49)`,
      `1| ${Q_TEAMS}`,
      `1| ${Q_AVATAR}`,
      `2| ${Q_PROJECT_USERS(['u-dir2', 'u-pd'])}`,
    ].sort());
    expect(fake.stages()).toBe(2);
  });

  test('案件の D / P が居ないとき: 2 段（users は引かない）', async () => {
    await getCreatives('project_id=p-2', ADMIN);
    expect(queriesByWave()).toEqual([
      `1| ${mainSelect()} eq(project_id,p-2) neq(status,納品) ${ORDER} range(0,49)`,
      `1| ${Q_TEAMS}`,
      `1| ${Q_AVATAR}`,
      `2| ${Q_CLIENT_AXES(['ax-missing'])}`,
      `2| ${Q_PROJECT_AXES(['ax-missing'])}`,
    ].sort());
    expect(fake.stages()).toBe(2);
  });

  test('該当なし: 1 段', async () => {
    await getCreatives('project_id=p-none', ADMIN);
    expect(queriesByWave()).toEqual([
      `1| ${mainSelect()} eq(project_id,p-none) neq(status,納品) ${ORDER} range(0,49)`,
      `1| ${Q_TEAMS}`,
      `1| ${Q_AVATAR}`,
    ].sort());
    expect(fake.stages()).toBe(1);
  });

  test('fields=light: 1 段（一覧本体だけ。teams・アバター・権限は引かない）', async () => {
    await getCreatives('fields=light&include_done=1&limit=500', { ...ADMIN, 'x-test-cold-roles': '1' });
    expect(fake.queries()).toEqual([`1| ${lightSelect()} ${ORDER} range(0,499)`]);
    expect(fake.stages()).toBe(1);
  });

  test('絞り込みの条件が問い合わせにそのまま載る（tab・client_id・assignee_id・ページ送り）', async () => {
    await getCreatives('tab=design&client_id=cl-1,cl-2&assignee_id=u-des&limit=3&offset=2&include_done=true', ADMIN);
    expect(fake.queries().filter(q => q.includes('creatives select('))).toEqual([
      `1| ${mainSelect({ inner: true, assignee: true })} or(creative_type.like.design_%,creative_type.eq.lp,creative_type.eq.hp,creative_type.eq.line) in(projects.client_id,[cl-1,cl-2]) eq(ca_filter.user_id,u-des) ${ORDER} range(2,4)`,
    ]);
    fake.clearLog();
    await getCreatives('tab=video&client_id=cl-1&assignee_id=u-ed,u-dir&fields=light', ADMIN);
    expect(fake.queries()).toEqual([
      `1| ${lightSelect({ inner: true, assignee: true })} like(creative_type,video_%) neq(status,納品) eq(projects.client_id,cl-1) in(ca_filter.user_id,[u-ed,u-dir]) ${ORDER} range(0,49)`,
    ]);
  });

  test('q: 担当者名の検索が先に 1 段入る（4 段）。納品済みを除く条件は付けない', async () => {
    await getCreatives('q=' + encodeURIComponent('五月'), ADMIN);
    expect(queriesByWave()).toEqual([
      `1| ${Q_NAME_SEARCH('%五月%')}`,
      `2| ${mainSelect()} or(file_name.ilike.%五月%,memo.ilike.%五月%,id.in.(c-01,c-02,c-04,c-06,c-11)) ${ORDER} range(0,49)`,
      `2| ${Q_TEAMS}`,
      `2| ${Q_AVATAR}`,
      `3| ${Q_PROJECT_USERS(['u-dir', 'u-pd', 'u-dir2'])}`,
      `4| ${Q_CLIENT_AXES(['ax-p1', 'ax-both', 'ax-c1'])}`,
      `4| ${Q_PROJECT_AXES(['ax-p1', 'ax-both', 'ax-c1'])}`,
    ].sort());
    expect(fake.stages()).toBe(4);
  });

  test('force_delivered などの列が無い: 一覧本体の取り直しの分だけ段が増える', async () => {
    fake.state.columns.creatives = Object.keys(fake.state.tables.creatives[0]).filter(k => !k.startsWith('force_delivered'));
    await getCreatives('', ADMIN);
    expect(queriesByWave()).toEqual([
      `1| ${Q_MAIN_DEFAULT}`,
      `1| ${Q_TEAMS}`,
      `1| ${Q_AVATAR}`,
      `2| ${mainSelect({ optional: false })} neq(status,納品) ${ORDER} range(0,49)`,
      `3| ${Q_PROJECT_USERS(DEFAULT_PROJECT_USERS)}`,
      `4| ${Q_CLIENT_AXES(DEFAULT_APPEAL_IDS)}`,
      `4| ${Q_PROJECT_AXES(DEFAULT_APPEAL_IDS)}`,
    ].sort());
    expect(fake.stages()).toBe(4);
  });
});
