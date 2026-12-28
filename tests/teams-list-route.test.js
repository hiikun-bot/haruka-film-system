// GET /teams（チーム一覧）の特性テスト。
// 速度改善の前後で「応答が 1 バイトも変わらない」ことと、DB への問い合わせの中身・段数を確かめる。
// supabase はメモリ上の偽物（tests/helpers/list-perf-fake.js）。select に書いた列だけを返すので、
// 「DB から base64 のアバターを引いているか」もここで分かる。
jest.mock('../supabase', () => require('./helpers/list-perf-fake').client);
jest.mock('../auth', () => require('./helpers/list-perf-fake').authMock());

const fake = require('./helpers/list-perf-fake');
const { invalidateAll } = require('../utils/ttl-cache');
const { invalidateAvatarRefCache, avatarRefUrl, avatarVer } = require('../utils/avatar-ref');

let app;
beforeAll(async () => { app = await fake.startApp(require('../routes/haruka')); });
afterAll(() => app && app.close());

// アバターは base64 の data URL（本番は 1 人あたり最大 300KB。ここでは短いダミー）
const AVATAR_D = `data:image/jpeg;base64,${'D'.repeat(4000)}`;
const AVATAR_P = `data:image/png;base64,${'P'.repeat(3000)}`;
const ME = { 'x-test-user': 'u-dir', 'x-test-role': 'director' };

beforeEach(() => {
  fake.reset();
  invalidateAll();            // teams:list（30 秒キャッシュ）
  invalidateAvatarRefCache(); // アバターの参照キャッシュ（10 分）
  fake.state.tables = {
    users: [
      { id: 'u-dir', full_name: '監督 太郎', nickname: 'かんとく', avatar_url: AVATAR_D },
      { id: 'u-prod', full_name: '製作 花子', nickname: null, avatar_url: AVATAR_P },
      { id: 'u-plain', full_name: '無印 次郎', nickname: 'むじ', avatar_url: null },
      // 万一 data: 以外の文字列が入っている人（そのまま返す）
      { id: 'u-legacy', full_name: '旧式 三郎', nickname: null, avatar_url: 'https://example.test/legacy.png' },
    ],
    teams: [
      { id: 't-b', team_code: 'B', team_name: 'Bチーム', team_type: 'video', director_id: 'u-dir', producer_id: 'u-prod', is_active: true, created_at: '2026-01-02T00:00:00+00:00', updated_at: '2026-06-01T00:00:00+00:00' },
      { id: 't-a', team_code: 'A', team_name: 'Aチーム', team_type: 'video', director_id: 'u-plain', producer_id: null, is_active: true, created_at: '2026-01-01T00:00:00+00:00', updated_at: '2026-06-01T00:00:00+00:00' },
      // 同じ人が複数チームの D（変更前は、その人の base64 がチームの数だけ DB から流れていた）
      { id: 't-d1', team_code: 'D1', team_name: 'デザイン1', team_type: 'design', director_id: 'u-dir', producer_id: 'u-legacy', is_active: true, created_at: '2026-01-03T00:00:00+00:00', updated_at: '2026-06-01T00:00:00+00:00' },
      { id: 't-s', team_code: 'S', team_name: '秘書', team_type: 'secretary', director_id: null, producer_id: null, is_active: false, created_at: '2026-01-04T00:00:00+00:00', updated_at: '2026-06-01T00:00:00+00:00' },
    ],
    team_members: [
      { team_id: 't-b', user_id: 'u-dir', leader_rank: 'leader' },
      { team_id: 't-b', user_id: 'u-plain', leader_rank: null },
      { team_id: 't-a', user_id: 'u-plain', leader_rank: 'sub_leader' },
    ],
  };
  fake.state.relations = {
    teams: {
      'users!teams_director_id_fkey': { table: 'users', kind: 'one', local: 'director_id' },
      'users!teams_producer_id_fkey': { table: 'users', kind: 'one', local: 'producer_id' },
      team_members: { table: 'team_members', kind: 'many', foreign: 'team_id' },
    },
  };
});

const getTeams = (headers = ME) => fake.httpGet(`${app.base}/teams`, headers);
const snap = ({ status, body, sha256 }) => ({ status, body, sha256 });

// D / P の avatar_url（base64）は teams の select に含めない。アバターは参照キャッシュ（utils/avatar-ref.js）から入れる
const TEAMS_SELECT = 'teams select(*,director:users!teams_director_id_fkey(id,full_name,nickname),producer:users!teams_producer_id_fkey(id,full_name,nickname),team_members(user_id,leader_rank)) order(team_code.asc)';
const TEAMS_SELECT_FALLBACK = 'teams select(*,director:users!teams_director_id_fkey(id,full_name,nickname),producer:users!teams_producer_id_fkey(id,full_name,nickname),team_members(user_id)) order(team_code.asc)';
// アバターの参照を温める問い合わせ（10 分に 1 回。GET /members・GET /creatives と共有）
const Q_AVATAR = 'users select(id,avatar_url) not.is(avatar_url,null)';
// 段ごとに並べ替えた問い合わせの一覧（同じ段の中の出した順は問わない）
const queriesByWave = () => fake.queries().slice().sort();

describe('GET /teams の応答（変更の前後で同じ）', () => {
  test('チームコード順。D / P のアバターは参照 URL で返り、base64 は応答に出ない', async () => {
    const r = await getTeams();
    expect(snap(r)).toMatchSnapshot();
    expect(r.status).toBe(200);
    expect(r.body.map(t => t.team_code)).toEqual(['A', 'B', 'D1', 'S']);
    const b = r.body.find(t => t.id === 't-b');
    // 画面は <img src> にそのまま入れる（haruka.html の avatarHtml）
    expect(b.director).toEqual({ id: 'u-dir', full_name: '監督 太郎', nickname: 'かんとく', avatar_url: avatarRefUrl('u-dir', avatarVer(AVATAR_D)) });
    expect(b.producer.avatar_url).toBe(avatarRefUrl('u-prod', avatarVer(AVATAR_P)));
    expect(Object.keys(b.director)).toEqual(['id', 'full_name', 'nickname', 'avatar_url']);
    expect(b.team_members).toEqual([{ user_id: 'u-dir', leader_rank: 'leader' }, { user_id: 'u-plain', leader_rank: null }]);
    // アバター未設定は null、data: 以外の文字列はそのまま、D / P 未設定のチームは null
    expect(r.body.find(t => t.id === 't-a').director.avatar_url).toBeNull();
    expect(r.body.find(t => t.id === 't-a').producer).toBeNull();
    expect(r.body.find(t => t.id === 't-d1').producer.avatar_url).toBe('https://example.test/legacy.png');
    expect(r.body.find(t => t.id === 't-s')).toMatchObject({ director: null, producer: null, team_members: [] });
    expect(r.text).not.toContain('base64');
  });

  test('30 秒以内の 2 回目は DB を引かず、同じ応答を返す', async () => {
    const first = await getTeams();
    fake.clearLog();
    const second = await getTeams({ 'x-test-user': 'u-plain', 'x-test-role': 'editor' });
    expect(second.sha256).toBe(first.sha256);
    expect(fake.queries()).toEqual([]);
  });

  test('leader_rank 列が無い環境では user_id だけで取り直す', async () => {
    fake.state.columns.team_members = ['team_id', 'user_id'];
    const r = await getTeams();
    expect(snap(r)).toMatchSnapshot();
    expect(r.status).toBe(200);
    expect(r.body.find(t => t.id === 't-b').team_members).toEqual([{ user_id: 'u-dir' }, { user_id: 'u-plain' }]);
    expect(r.body.find(t => t.id === 't-b').director.avatar_url).toBe(avatarRefUrl('u-dir', avatarVer(AVATAR_D)));
    expect(r.text).not.toContain('base64');
  });

  test('取り直しも失敗したら 500（エラーはキャッシュしない）', async () => {
    fake.state.failWhen = (q) => (q.table === 'teams' ? { message: 'teams が読めません', code: 'XX000' } : null);
    const r = await getTeams();
    expect(snap(r)).toMatchSnapshot();
    expect(r.status).toBe(500);
    expect(r.body).toEqual({ error: 'teams が読めません' });
    fake.state.failWhen = null;
    expect((await getTeams()).status).toBe(200);
  });

  test('ログインしていなければ 401', async () => {
    const r = await getTeams({});
    expect(r.status).toBe(401);
    expect(fake.queries()).toEqual([]);
  });

  // ここだけ変更前と違う: 変更前は teams の select にアバターが入っていたので、この失敗の影響を受けなかった。
  // GET /members・GET /creatives と同じく、アバターだけ null（画面はイニシャル表示）にして一覧は返す。
  test('アバターの参照が取れない: avatar_url は null で一覧は返す', async () => {
    fake.state.failWhen = (q) => (q.table === 'users' ? { message: 'avatar が読めません', code: 'XX000' } : null);
    const r = await getTeams();
    expect(r.status).toBe(200);
    expect(r.body.map(t => t.team_code)).toEqual(['A', 'B', 'D1', 'S']);
    const b = r.body.find(t => t.id === 't-b');
    expect(b.director).toEqual({ id: 'u-dir', full_name: '監督 太郎', nickname: 'かんとく', avatar_url: null });
    expect(b.producer).toEqual({ id: 'u-prod', full_name: '製作 花子', nickname: null, avatar_url: null });
    expect(r.body.find(t => t.id === 't-s')).toMatchObject({ director: null, producer: null });
  });
});

describe('GET /teams の DB への問い合わせ', () => {
  test('1 段。teams からは base64 を受け取らない（アバターの参照を温める 1 本が同じ段で並ぶ）', async () => {
    const r = await getTeams();
    expect(queriesByWave()).toEqual([`1| ${TEAMS_SELECT}`, `1| ${Q_AVATAR}`].sort());
    expect(fake.stages()).toBe(1);
    expect(fake.receivedText('teams')).not.toContain('base64');
    // teams から受け取る量は、アバター 1 人分よりずっと小さい（変更前は「チーム数 × D・P」人分の base64 が流れていた）
    expect(fake.receivedBytes('teams')).toBeLessThan(AVATAR_P.length);
    expect(fake.receivedBytes('teams')).toBeLessThan(Buffer.byteLength(r.text));
  });

  test('アバターの参照キャッシュが温まっているとき: teams の 1 本だけ。base64 は DB から受け取らない', async () => {
    const first = await getTeams();
    invalidateAll(); // teams:list の 30 秒キャッシュだけ切る（アバターの参照キャッシュは残る）
    fake.clearLog();
    const second = await getTeams();
    expect(second.sha256).toBe(first.sha256);
    expect(fake.queries()).toEqual([`1| ${TEAMS_SELECT}`]);
    expect(fake.receivedText()).not.toContain('base64');
  });

  test('leader_rank 列が無い環境は 2 段（失敗 → 取り直し）', async () => {
    fake.state.columns.team_members = ['team_id', 'user_id'];
    await getTeams();
    expect(queriesByWave()).toEqual([`1| ${TEAMS_SELECT}`, `1| ${Q_AVATAR}`, `2| ${TEAMS_SELECT_FALLBACK}`].sort());
    expect(fake.stages()).toBe(2);
  });
});
