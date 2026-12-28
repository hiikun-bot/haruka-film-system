// GET /projects（案件一覧）の特性テスト。
// 応答の中身と、DB への問い合わせの中身・直列の段数を控えておく（速度改善をするときの安全網）。
// この API はロールによる出し分けをしない（ログインしていれば同じ応答）。
// supabase はメモリ上の偽物（tests/helpers/list-perf-fake.js）。
jest.mock('../supabase', () => require('./helpers/list-perf-fake').client);
jest.mock('../auth', () => require('./helpers/list-perf-fake').authMock());

const fake = require('./helpers/list-perf-fake');

let app;
beforeAll(async () => { app = await fake.startApp(require('../routes/haruka')); });
afterAll(() => app && app.close());

// ---------- 問い合わせ（偽 DB の記録の書き方。routes/haruka.js の GET /projects と同じ並び） ----------
const Q_PROJECTS = 'projects select(*,clients(id,name),producer:users!projects_producer_id_fkey(id,full_name),director:users!projects_director_id_fkey(id,full_name,is_external,external_company),liaison:users!projects_liaison_user_id_fkey(id,full_name)) order(created_at.desc)';
const Q_PROJECTS_FALLBACK = 'projects select(*,clients(id,name),producer:users!projects_producer_id_fkey(id,full_name),director:users!projects_director_id_fkey(id,full_name)) order(created_at.desc)';
const Q_TAG_FILTER = (tags) => `project_tags select(project_id,tag) in(tag,[${tags.join(',')}])`;
const Q_LINES = (ids) => `project_estimate_lines select(project_id) in(project_id,[${ids.join(',')}])`;
const Q_ESTIMATES = (ids) => `project_estimates select(project_id) in(project_id,[${ids.join(',')}])`;
const Q_TAGS = (ids) => `project_tags select(project_id,tag) in(project_id,[${ids.join(',')}])`;
const Q_CATEGORIES = 'creative_categories select(id,code,name,color,render_kind)';

const ADMIN = { 'x-test-user': 'u-admin', 'x-test-role': 'admin' };
const EDITOR = { 'x-test-user': 'u-ed', 'x-test-role': 'editor' };

const project = (id, name, created_at, extra = {}) => ({
  id, name, client_id: null, producer_id: null, director_id: null, liaison_user_id: null, primary_category_id: null,
  status: 'active', memo: null, sheet_url: null, sub_director_ids: [], created_at, ...extra,
});

const LIAISON_REL = { table: 'users', kind: 'one', local: 'liaison_user_id' };

beforeEach(() => {
  fake.reset();
  fake.state.relations = {
    projects: {
      clients: { table: 'clients', kind: 'one', local: 'client_id' },
      'users!projects_producer_id_fkey': { table: 'users', kind: 'one', local: 'producer_id' },
      'users!projects_director_id_fkey': { table: 'users', kind: 'one', local: 'director_id' },
      'users!projects_liaison_user_id_fkey': LIAISON_REL,
    },
  };
  fake.state.tables = {
    users: [
      { id: 'u-admin', full_name: '管理 一郎', is_external: false, external_company: null, email: 'u-admin@example.test' },
      { id: 'u-pd', full_name: '製作 二葉', is_external: false, external_company: null, email: 'u-pd@example.test' },
      { id: 'u-dir', full_name: '監督 三太', is_external: false, external_company: null, email: 'u-dir@example.test' },
      { id: 'u-ext', full_name: '外部 四郎', is_external: true, external_company: 'ダミー制作', email: 'u-ext@example.test' },
      { id: 'u-ed', full_name: '編集 五月', is_external: false, external_company: null, email: 'u-ed@example.test' },
    ],
    clients: [
      { id: 'cl-1', name: 'クライアント甲', status: 'active' },
      { id: 'cl-2', name: 'クライアント乙', status: 'ended' },
    ],
    projects: [
      project('p-1', '案件一', '2026-10-01T00:00:00+00:00', { client_id: 'cl-1', producer_id: 'u-pd', director_id: 'u-dir', primary_category_id: 'cat-video', memo: 'メモ', sheet_url: 'https://example.test/sheet/p-1' }),
      project('p-2', '案件二', '2026-12-01T00:00:00+00:00', { client_id: 'cl-2', director_id: 'u-ext', liaison_user_id: 'u-pd', primary_category_id: 'cat-gone' }),
      project('p-3', '案件三', '2026-11-01T00:00:00+00:00', { client_id: 'cl-1', producer_id: 'u-pd', sub_director_ids: ['u-dir'] }),
      project('p-4', '案件四', '2026-09-01T00:00:00+00:00', { status: 'ended' }),
    ],
    project_estimate_lines: [
      { id: 'l-1', project_id: 'p-1' },
      { id: 'l-2', project_id: 'p-1' },
      { id: 'l-3', project_id: 'p-3' },
    ],
    project_estimates: [
      { id: 'e-1', project_id: 'p-2' },
      { id: 'e-2', project_id: 'p-1' },
    ],
    project_tags: [
      { project_id: 'p-1', tag: 'gamma' },
      { project_id: 'p-1', tag: 'alpha' },
      { project_id: 'p-1', tag: 'beta' },
      { project_id: 'p-3', tag: 'beta' },
      { project_id: 'p-3', tag: 'alpha' },
      { project_id: 'p-2', tag: '急ぎ' },
    ],
    creative_categories: [
      { id: 'cat-video', code: 'video', name: '動画', color: '#111111', render_kind: 'video', sort_order: 1, is_active: true },
      { id: 'cat-design', code: 'design', name: 'デザイン', color: '#222222', render_kind: 'image', sort_order: 2, is_active: true },
    ],
  };
});

const getProjects = (query, headers) => fake.httpGet(`${app.base}/projects${query ? `?${query}` : ''}`, headers);
// 応答の控え。snap は中身ごと、fingerprint は指紋だけ（本文が 1 バイトでも変われば sha256 が変わる）
const snap = ({ status, body, sha256 }) => ({ status, body, sha256 });
const fingerprint = ({ status, sha256 }) => ({ status, sha256 });
const byId = (r) => Object.fromEntries(r.body.map(p => [p.id, p]));
// 段ごとに並べ替えた問い合わせの一覧（同じ段の中の出した順は問わない）
const queriesByWave = () => fake.queries().slice().sort();

const ALL_IDS = ['p-2', 'p-3', 'p-1', 'p-4']; // 作成日の新しい順

describe('GET /projects の応答', () => {
  test('既定: 作成日の新しい順。単価・見積の有無、タグ、カテゴリ、担当の名前を付ける', async () => {
    const r = await getProjects('', ADMIN);
    expect(snap(r)).toMatchSnapshot();
    expect(r.status).toBe(200);
    expect(r.body.map(p => p.id)).toEqual(ALL_IDS);
    const p = byId(r);
    expect([p['p-1'].has_rates, p['p-2'].has_rates, p['p-3'].has_rates, p['p-4'].has_rates]).toEqual([true, false, true, false]);
    expect([p['p-1'].has_estimates, p['p-2'].has_estimates, p['p-3'].has_estimates, p['p-4'].has_estimates]).toEqual([true, true, false, false]);
    expect([p['p-1'].tags, p['p-2'].tags, p['p-3'].tags, p['p-4'].tags]).toEqual([['alpha', 'beta', 'gamma'], ['急ぎ'], ['alpha', 'beta'], []]);
    expect(p['p-1'].primary_category).toEqual({ id: 'cat-video', code: 'video', name: '動画', color: '#111111', render_kind: 'video' });
    expect([p['p-2'].primary_category, p['p-3'].primary_category]).toEqual([null, null]); // カテゴリが消えている・未設定
    expect(p['p-1'].clients).toEqual({ id: 'cl-1', name: 'クライアント甲' });
    expect(p['p-1'].producer).toEqual({ id: 'u-pd', full_name: '製作 二葉' });
    expect(p['p-1'].director).toEqual({ id: 'u-dir', full_name: '監督 三太', is_external: false, external_company: null });
    expect(p['p-2'].director).toEqual({ id: 'u-ext', full_name: '外部 四郎', is_external: true, external_company: 'ダミー制作' });
    expect(p['p-2'].liaison).toEqual({ id: 'u-pd', full_name: '製作 二葉' });
    expect([p['p-4'].clients, p['p-4'].producer, p['p-4'].director, p['p-4'].liaison]).toEqual([null, null, null, null]);
    expect(r.text).not.toContain('@example.test'); // 埋め込んだ users の余計な列（email など）は出ない
  });

  test('ロールが違っても応答は同じ（出し分けなし）', async () => {
    const admin = await getProjects('', ADMIN);
    const editor = await getProjects('', EDITOR);
    expect(editor.sha256).toBe(admin.sha256);
  });

  test('tags: 指定したタグを全部持つ案件だけ（AND）。重複・空白は無視', async () => {
    const both = await getProjects('tags=' + encodeURIComponent('alpha, beta,alpha'), ADMIN);
    const one = await getProjects('tags=' + encodeURIComponent('gamma'), ADMIN);
    expect(fingerprint(both)).toMatchSnapshot();
    expect(fingerprint(one)).toMatchSnapshot();
    expect(both.body.map(p => p.id)).toEqual(['p-3', 'p-1']);
    expect(one.body.map(p => p.id)).toEqual(['p-1']);
    expect(one.body[0].tags).toEqual(['alpha', 'beta', 'gamma']); // 絞り込みに使っていないタグも全部付く
  });

  test('tags: どの案件にも無いタグ → 空の配列', async () => {
    const r = await getProjects('tags=' + encodeURIComponent('存在しないタグ'), ADMIN);
    expect(snap(r)).toMatchSnapshot();
    expect(r.body).toEqual([]);
  });

  test('案件が 1 件も無い → 空の配列', async () => {
    fake.state.tables.projects = [];
    fake.state.columns.projects = Object.keys(project('x', 'x', 'x'));
    const r = await getProjects('', ADMIN);
    expect(snap(r)).toMatchSnapshot();
    expect(r.body).toEqual([]);
  });

  test('ログインしていなければ 401', async () => {
    const r = await getProjects('', {});
    expect(snap(r)).toMatchSnapshot();
    expect(r.status).toBe(401);
    expect(fake.queries()).toEqual([]);
  });
});

describe('GET /projects: 列・表が無い環境と失敗時', () => {
  test('窓口担当（liaison）の関連が無い: liaison と外部 D の列を外して取り直す', async () => {
    delete fake.state.relations.projects['users!projects_liaison_user_id_fkey'];
    const r = await getProjects('', ADMIN);
    expect(fingerprint(r)).toMatchSnapshot();
    expect(r.status).toBe(200);
    expect(r.body.map(p => p.id)).toEqual(ALL_IDS);
    expect(r.body.some(p => 'liaison' in p)).toBe(false);
    expect(byId(r)['p-2'].director).toEqual({ id: 'u-ext', full_name: '外部 四郎' });
  });

  test('users に is_external の列が無い: 同じく取り直す', async () => {
    fake.state.columns.users = ['id', 'full_name', 'email'];
    const r = await getProjects('', ADMIN);
    expect(fingerprint(r)).toMatchSnapshot();
    expect(r.status).toBe(200);
    expect(r.body.some(p => 'liaison' in p)).toBe(false);
  });

  test('案件本体が読めない: 500', async () => {
    fake.state.failWhen = (q) => (q.table === 'projects' ? { code: 'XX000', message: 'projects が読めません' } : null);
    const r = await getProjects('', ADMIN);
    expect(snap(r)).toMatchSnapshot();
    expect(r.status).toBe(500);
    expect(r.body).toEqual({ error: 'projects が読めません' });
  });

  test('tags の絞り込みが読めない: 500', async () => {
    fake.state.failWhen = (q) => (q.table === 'project_tags' ? { code: 'XX000', message: 'project_tags が読めません' } : null);
    const r = await getProjects('tags=alpha', ADMIN);
    expect(snap(r)).toMatchSnapshot();
    expect(r.status).toBe(500);
  });

  test('単価・見積・タグ・カテゴリが読めない: 一覧は返す（無し扱い）', async () => {
    fake.state.failWhen = (q) => (q.table !== 'projects' ? { code: '42P01', message: `relation "public.${q.table}" does not exist` } : null);
    const r = await getProjects('', ADMIN);
    expect(fingerprint(r)).toMatchSnapshot();
    expect(r.status).toBe(200);
    expect(r.body.map(p => p.id)).toEqual(ALL_IDS);
    expect(r.body.every(p => p.has_rates === false && p.has_estimates === false && p.tags.length === 0 && p.primary_category === null)).toBe(true);
  });
});

describe('GET /projects の DB への問い合わせ（直列の段数）', () => {
  test('既定: 2 段（案件本体 → 単価・見積・タグ・カテゴリを同時に）', async () => {
    await getProjects('', ADMIN);
    expect(queriesByWave()).toEqual([
      `1| ${Q_PROJECTS}`,
      `2| ${Q_LINES(ALL_IDS)}`,
      `2| ${Q_ESTIMATES(ALL_IDS)}`,
      `2| ${Q_TAGS(ALL_IDS)}`,
      `2| ${Q_CATEGORIES}`,
    ].sort());
    expect(fake.stages()).toBe(2);
  });

  test('tags つき: 3 段（案件本体 → タグの絞り込み → 残った案件の分だけ）', async () => {
    await getProjects('tags=' + encodeURIComponent('alpha,beta'), ADMIN);
    expect(queriesByWave()).toEqual([
      `1| ${Q_PROJECTS}`,
      `2| ${Q_TAG_FILTER(['alpha', 'beta'])}`,
      `3| ${Q_LINES(['p-3', 'p-1'])}`,
      `3| ${Q_ESTIMATES(['p-3', 'p-1'])}`,
      `3| ${Q_TAGS(['p-3', 'p-1'])}`,
      `3| ${Q_CATEGORIES}`,
    ].sort());
    expect(fake.stages()).toBe(3);
  });

  test('tags つきで該当なし: 2 段で終わる', async () => {
    await getProjects('tags=' + encodeURIComponent('存在しないタグ'), ADMIN);
    expect(fake.queries()).toEqual([`1| ${Q_PROJECTS}`, `2| ${Q_TAG_FILTER(['存在しないタグ'])}`]);
  });

  test('案件が 1 件も無い: 1 段で終わる', async () => {
    fake.state.tables.projects = [];
    fake.state.columns.projects = Object.keys(project('x', 'x', 'x'));
    await getProjects('tags=alpha', ADMIN);
    expect(fake.queries()).toEqual([`1| ${Q_PROJECTS}`]);
  });

  test('窓口担当（liaison）の関連が無い: 案件本体の取り直しの分だけ段が増える', async () => {
    delete fake.state.relations.projects['users!projects_liaison_user_id_fkey'];
    await getProjects('', ADMIN);
    expect(queriesByWave()).toEqual([
      `1| ${Q_PROJECTS}`,
      `2| ${Q_PROJECTS_FALLBACK}`,
      `3| ${Q_LINES(ALL_IDS)}`,
      `3| ${Q_ESTIMATES(ALL_IDS)}`,
      `3| ${Q_TAGS(ALL_IDS)}`,
      `3| ${Q_CATEGORIES}`,
    ].sort());
    expect(fake.stages()).toBe(3);
  });
});
