// GET /members（メンバー一覧）の特性テスト。
// 速度改善の前後で「応答が 1 バイトも変わらない」ことと、DB への問い合わせの中身・段数を確かめる。
// 権限による出し分け（一覧できるか・機微情報・時給）は admin / 秘書 / ディレクター / 編集者 と VIEW AS で確かめる（ADR 015）。
// supabase はメモリ上の偽物（tests/helpers/list-perf-fake.js）。
jest.mock('../supabase', () => require('./helpers/list-perf-fake').client);
jest.mock('../auth', () => require('./helpers/list-perf-fake').authMock());

const fake = require('./helpers/list-perf-fake');
const { invalidateAvatarRefCache, avatarRefUrl, avatarVer } = require('../utils/avatar-ref');

let app;
beforeAll(async () => { app = await fake.startApp(require('../routes/haruka')); });
afterAll(() => app && app.close());

// ---------- 列（routes/haruka.js の GET /members と同じ並び） ----------
const BASE_WITHOUT = 'id,email,full_name,nickname,role,job_type,rank,team_id,slack_dm_id,chatwork_dm_id,is_active,left_at,left_reason,weekday_hours,weekend_hours,holiday_weekdays,note,camera_model,tripod_info,lighting_info';
const BASE_LEGACY = 'id,email,full_name,nickname,role,job_type,rank,team_id,slack_dm_id,chatwork_dm_id,is_active,left_at,left_reason,weekday_hours,weekend_hours,note';
const BASE_WITH = 'id,email,full_name,nickname,role,job_type,rank,team_id,slack_dm_id,chatwork_dm_id,is_active,left_at,left_reason,weekday_hours,weekend_hours,holiday_weekdays,note,hide_birth_year,camera_model,tripod_info,lighting_info,default_creative_tab,creative_default_view,creative_default_view_mode,creative_default_group_mode,creative_default_range,creative_default_include_ended,creative_default_include_delivered,creative_default_delayed_only,creative_default_sos_only,creative_default_statuses,creative_default_ball_types,is_external,external_company,hourly_rate,hourly_note';
const SENSITIVE_LEGACY = 'birthday,bank_name,bank_code,branch_name,branch_code,account_type,account_number,account_holder_kana,phone,postal_code,address';
const SENSITIVE = `${SENSITIVE_LEGACY},invoice_registration_number`;
const SENSITIVE_KEYS = SENSITIVE.split(',');
const ALL_USER_COLUMNS = [...BASE_WITH.split(','), ...SENSITIVE_KEYS, 'avatar_url', 'portfolio_urls', 'password_hash'];

// ---------- 問い合わせ（偽 DB の記録の書き方） ----------
const Q_AVATAR = 'users select(id,avatar_url) not.is(avatar_url,null)';
const Q_LIST = (cols) => `users select(${cols}) order(full_name.asc)`;
const Q_SELF_ONLY = (cols, id) => `users select(${cols}) eq(id,${id}) maybeSingle`;
const Q_PORTFOLIO_ALL = 'users select(id,portfolio_urls)';
const Q_PORTFOLIO_ONE = (id) => `users select(id,portfolio_urls) eq(id,${id})`;
const Q_SELF_SENSITIVE = (id) => `users select(id,${SENSITIVE}) eq(id,${id}) maybeSingle`;
const Q_SELF_SENSITIVE_LEGACY = (id) => `users select(id,${SENSITIVE_LEGACY}) eq(id,${id}) maybeSingle`;
const Q_LEADER_RANK = 'team_members select(team_id,user_id,leader_rank) not.is(leader_rank,null)';
const Q_ROLES = (id) => `user_roles select(role_id) eq(user_id,${id})`;

const AVATAR_A = `data:image/jpeg;base64,${'A'.repeat(4000)}`;
const AVATAR_E = `data:image/png;base64,${'E'.repeat(3000)}`;

const member = (id, full_name, role, extra = {}) => ({
  id, email: `${id}@example.test`, full_name, nickname: null, role, job_type: null, rank: 'B', team_id: null,
  slack_dm_id: null, chatwork_dm_id: null, is_active: true, left_at: null, left_reason: null,
  weekday_hours: 3, weekend_hours: 5, holiday_weekdays: [], note: null, hide_birth_year: false,
  camera_model: null, tripod_info: null, lighting_info: null, default_creative_tab: null,
  creative_default_view: null, creative_default_view_mode: null, creative_default_group_mode: null, creative_default_range: null,
  creative_default_include_ended: null, creative_default_include_delivered: null, creative_default_delayed_only: null,
  creative_default_sos_only: null, creative_default_statuses: null, creative_default_ball_types: null,
  is_external: false, external_company: null, hourly_rate: null, hourly_note: null,
  birthday: '1990-01-01', bank_name: `${id} 銀行`, bank_code: '0001', branch_name: '本店', branch_code: '001', account_type: '普通',
  account_number: '0000000', account_holder_kana: 'テスト', phone: '000-0000-0000', postal_code: '000-0000', address: `ダミー県 ${id}`,
  invoice_registration_number: null, avatar_url: null, portfolio_urls: [], password_hash: `hash-of-${id}`, ...extra,
});

const ADMIN = { 'x-test-user': 'u-admin', 'x-test-role': 'admin' };
const SECRETARY = { 'x-test-user': 'u-sec', 'x-test-role': 'secretary' };
const DIRECTOR = { 'x-test-user': 'u-dir', 'x-test-role': 'director' };
const EDITOR = { 'x-test-user': 'u-ed', 'x-test-role': 'editor' };
// 最高管理者がディレクターとして見る（VIEW AS）
const ADMIN_AS_DIRECTOR = { ...ADMIN, 'x-test-super': '1', 'x-view-as': 'director' };

beforeEach(() => {
  fake.reset();
  invalidateAvatarRefCache();
  // 既定の権限: 一覧（member.list）は秘書・ディレクター、機微情報（member.edit_password）は admin だけ
  fake.state.grants = { secretary: ['member.list'], director: ['member.list'] };
  fake.state.columns.users = ALL_USER_COLUMNS.slice();
  fake.state.tables = {
    users: [
      member('u-admin', '管理 一郎', 'admin', { nickname: 'かんり', team_id: 't-a', avatar_url: AVATAR_A, invoice_registration_number: 'T0000000000001', portfolio_urls: [{ url: 'https://example.test/works/admin', title: '実績A' }] }),
      member('u-sec', '秘書 二葉', 'secretary', { hourly_rate: 1500, hourly_note: '時給メモ', team_id: 't-s' }),
      member('u-dir', '監督 三太', 'director', { team_id: 't-a', job_type: 'video', camera_model: 'ダミーカメラ', holiday_weekdays: [0, 6] }),
      member('u-ed', '編集 四季', 'editor', { team_id: 't-a', hourly_rate: 1200, avatar_url: AVATAR_E, hide_birth_year: true, creative_default_statuses: ['編集'], portfolio_urls: [{ url: 'https://example.test/works/ed-1' }, { url: '' }] }),
      member('u-left', '退職 五月', 'editor', { is_active: false, left_at: '2026-06-30', left_reason: '卒業', hourly_rate: 0 }),
    ],
    team_members: [
      { team_id: 't-a', user_id: 'u-dir', leader_rank: 'leader' },
      { team_id: 't-a', user_id: 'u-ed', leader_rank: 'sub_leader' },
      { team_id: 't-b', user_id: 'u-ed', leader_rank: 'leader' },   // 基本チーム（users.team_id）以外の行は使わない
      { team_id: 't-a', user_id: 'u-admin', leader_rank: null },     // leader_rank が無い行は引かない
    ],
    user_roles: [],
  };
  fake.state.columns.user_roles = ['user_id', 'role_id'];
});

const getMembers = (headers) => fake.httpGet(`${app.base}/members`, headers);
// 応答の控え。snap は中身ごと（代表のケースだけ）、fingerprint は指紋だけ（本文が 1 バイトでも変われば sha256 が変わる）
const snap = ({ status, body, sha256 }) => ({ status, body, sha256 });
const fingerprint = ({ status, sha256 }) => ({ status, sha256 });
const byId = (body) => Object.fromEntries(body.map(m => [m.id, m]));
const hasSensitive = (m) => SENSITIVE_KEYS.some(k => Object.prototype.hasOwnProperty.call(m, k));

describe('GET /members の応答（変更の前後で同じ）', () => {
  test('admin: 全員を名前順で返す。機微情報つき・時給はそのまま・アバターは参照 URL', async () => {
    const r = await getMembers(ADMIN);
    expect(snap(r)).toMatchSnapshot();
    expect(r.status).toBe(200);
    expect(r.body.map(m => m.id)).toEqual(['u-dir', 'u-sec', 'u-admin', 'u-ed', 'u-left']); // full_name の順
    const m = byId(r.body);
    expect(r.body.every(hasSensitive)).toBe(true);
    expect(m['u-admin'].invoice_registration_number).toBe('T0000000000001');
    expect([m['u-sec'].hourly_rate, m['u-ed'].hourly_rate, m['u-left'].hourly_rate]).toEqual([1500, 1200, 0]);
    expect(r.body.some(x => 'is_hourly' in x)).toBe(false);
    expect(m['u-admin'].avatar_url).toBe(avatarRefUrl('u-admin', avatarVer(AVATAR_A)));
    expect(m['u-ed'].avatar_url).toBe(avatarRefUrl('u-ed', avatarVer(AVATAR_E)));
    expect(m['u-dir'].avatar_url).toBeNull();
    expect(m['u-admin'].portfolio_urls).toEqual([{ url: 'https://example.test/works/admin', title: '実績A' }]);
    expect(m['u-ed'].portfolio_urls).toEqual([{ url: 'https://example.test/works/ed-1' }]);
    expect(m['u-dir'].portfolio_urls).toEqual([]);
    expect([m['u-dir'].leader_rank, m['u-ed'].leader_rank, m['u-admin'].leader_rank, m['u-sec'].leader_rank]).toEqual(['leader', 'sub_leader', null, null]);
    expect(r.text).not.toContain('base64');
    expect(r.text).not.toContain('hash-of-');
  });

  test('秘書（一覧だけ可）: 他人の機微情報は出ない。自分の分だけ付く。他人の時給は隠して is_hourly だけ', async () => {
    const r = await getMembers(SECRETARY);
    expect(snap(r)).toMatchSnapshot();
    expect(r.status).toBe(200);
    expect(r.body).toHaveLength(5);
    const m = byId(r.body);
    expect(r.body.filter(hasSensitive).map(x => x.id)).toEqual(['u-sec']);
    expect(m['u-sec'].bank_name).toBe('u-sec 銀行');
    expect(m['u-sec']).toMatchObject({ hourly_rate: 1500, hourly_note: '時給メモ' });
    expect('is_hourly' in m['u-sec']).toBe(false);
    expect([m['u-ed'].hourly_rate, m['u-ed'].is_hourly]).toEqual([null, true]);
    expect([m['u-left'].hourly_rate, m['u-left'].is_hourly]).toEqual([null, false]);
    expect([m['u-admin'].hourly_rate, m['u-admin'].is_hourly]).toEqual([null, false]);
    expect(r.text).not.toContain('u-admin 銀行');
    expect(r.text).not.toContain('ダミー県 u-admin');
    expect(r.text).not.toContain('base64');
    expect(r.text).not.toContain('hash-of-');
  });

  test('ディレクター（一覧だけ可）: 秘書と同じ出し分け（自分の機微情報だけ）', async () => {
    const r = await getMembers(DIRECTOR);
    expect(fingerprint(r)).toMatchSnapshot();
    expect(r.body.filter(hasSensitive).map(x => x.id)).toEqual(['u-dir']);
    const m = byId(r.body);
    expect([m['u-sec'].hourly_rate, m['u-sec'].is_hourly]).toEqual([null, true]);
    expect(m['u-dir'].leader_rank).toBe('leader');
  });

  test('秘書に機微情報の権限（member.edit_password）も付けると: 全員の機微情報が出るが、他人の時給は隠したまま', async () => {
    fake.state.grants.secretary = ['member.list', 'member.edit_password'];
    const r = await getMembers(SECRETARY);
    expect(fingerprint(r)).toMatchSnapshot();
    expect(r.body.every(hasSensitive)).toBe(true);
    const m = byId(r.body);
    expect([m['u-ed'].hourly_rate, m['u-ed'].is_hourly]).toEqual([null, true]);
    expect(m['u-sec'].hourly_rate).toBe(1500);
  });

  test('編集者（一覧の権限なし）: 自分の 1 件だけ（機微情報つき）', async () => {
    const r = await getMembers(EDITOR);
    expect(snap(r)).toMatchSnapshot();
    expect(r.status).toBe(200);
    expect(r.body.map(x => x.id)).toEqual(['u-ed']);
    expect(hasSensitive(r.body[0])).toBe(true);
    expect(r.body[0]).toMatchObject({ hourly_rate: 1200, avatar_url: avatarRefUrl('u-ed', avatarVer(AVATAR_E)), portfolio_urls: [{ url: 'https://example.test/works/ed-1' }] });
    expect('leader_rank' in r.body[0]).toBe(false);
    expect(r.text).not.toContain('u-admin');
    expect(r.text).not.toContain('base64');
  });

  test('VIEW AS（最高管理者 → ディレクター）: ディレクターと同じ出し分け。自分（管理者本人）の機微情報だけ付く', async () => {
    const r = await getMembers(ADMIN_AS_DIRECTOR);
    expect(fingerprint(r)).toMatchSnapshot();
    expect(r.body).toHaveLength(5);
    expect(r.body.filter(hasSensitive).map(x => x.id)).toEqual(['u-admin']);
    const m = byId(r.body);
    expect([m['u-sec'].hourly_rate, m['u-sec'].is_hourly]).toEqual([null, true]);
    expect([m['u-ed'].hourly_rate, m['u-ed'].is_hourly]).toEqual([null, true]);
  });

  test('VIEW AS（最高管理者 → 編集者）: 自分の 1 件だけ', async () => {
    const r = await getMembers({ ...ADMIN, 'x-test-super': '1', 'x-view-as': 'editor' });
    expect(fingerprint(r)).toMatchSnapshot();
    expect(r.body.map(x => x.id)).toEqual(['u-admin']);
  });

  test('最高管理者でない人の X-View-As は無視される', async () => {
    const r = await getMembers({ ...EDITOR, 'x-view-as': 'admin' });
    expect(r.body.map(x => x.id)).toEqual(['u-ed']);
  });

  test('ログインしていなければ 401', async () => {
    const r = await getMembers({});
    expect(r.status).toBe(401);
    expect(fake.queries()).toEqual([]);
  });
});

describe('GET /members: 列・表が無い環境と失敗時（変更の前後で同じ）', () => {
  const dropColumns = (...names) => { fake.state.columns.users = ALL_USER_COLUMNS.filter(c => !names.includes(c)); };

  test('invoice_registration_number 列が無い: admin はその列を外して取り直す', async () => {
    dropColumns('invoice_registration_number');
    const r = await getMembers(ADMIN);
    expect(fingerprint(r)).toMatchSnapshot();
    expect(r.status).toBe(200);
    expect(r.body).toHaveLength(5);
    expect('invoice_registration_number' in r.body[0]).toBe(false);
    expect(r.body[0].bank_name).toBeTruthy();
  });

  test('invoice_registration_number 列が無い: 秘書は自分の機微情報をその列なしで取り直す', async () => {
    dropColumns('invoice_registration_number');
    const r = await getMembers(SECRETARY);
    expect(fingerprint(r)).toMatchSnapshot();
    const me = byId(r.body)['u-sec'];
    expect(me.bank_name).toBe('u-sec 銀行');
    expect('invoice_registration_number' in me).toBe(false);
  });

  test('hide_birth_year など新しい列が無い: 2 段目の fallback の列で返す（時給の列が無いので is_hourly も付かない）', async () => {
    dropColumns('invoice_registration_number', 'hide_birth_year', 'default_creative_tab', 'hourly_rate', 'hourly_note');
    const r = await getMembers(SECRETARY);
    expect(fingerprint(r)).toMatchSnapshot();
    expect(r.status).toBe(200);
    expect(Object.keys(byId(r.body)['u-dir'])).toEqual([...BASE_WITHOUT.split(','), 'avatar_url', 'portfolio_urls', 'leader_rank']);
  });

  test('holiday_weekdays・機材の列も無い: 最後の fallback の列で返す（admin・編集者）', async () => {
    dropColumns('invoice_registration_number', 'hide_birth_year', 'default_creative_tab', 'hourly_rate', 'hourly_note', 'holiday_weekdays', 'camera_model');
    const admin = await getMembers(ADMIN);
    expect(fingerprint(admin)).toMatchSnapshot();
    expect(Object.keys(byId(admin.body)['u-dir'])).toEqual([...BASE_LEGACY.split(','), ...SENSITIVE_LEGACY.split(','), 'avatar_url', 'portfolio_urls', 'leader_rank']);
    const editor = await getMembers(EDITOR);
    expect(fingerprint(editor)).toMatchSnapshot();
    expect(Object.keys(editor.body[0])).toEqual([...BASE_LEGACY.split(','), ...SENSITIVE_LEGACY.split(','), 'avatar_url', 'portfolio_urls']);
  });

  test('portfolio_urls 列が無い: portfolio_urls を付けずに返す（空配列にはしない）', async () => {
    dropColumns('portfolio_urls');
    const admin = await getMembers(ADMIN);
    expect(fingerprint(admin)).toMatchSnapshot();
    expect(admin.status).toBe(200);
    expect(admin.body.some(m => 'portfolio_urls' in m)).toBe(false);
    const editor = await getMembers(EDITOR);
    expect(fingerprint(editor)).toMatchSnapshot();
    expect('portfolio_urls' in editor.body[0]).toBe(false);
  });

  test('team_members の leader_rank が読めない: leader_rank を付けずに返す', async () => {
    fake.state.columns.team_members = ['team_id', 'user_id'];
    const r = await getMembers(ADMIN);
    expect(fingerprint(r)).toMatchSnapshot();
    expect(r.status).toBe(200);
    expect(r.body.some(m => 'leader_rank' in m)).toBe(false);
  });

  test('アバターの参照が取れない: avatar_url は null で一覧は返す', async () => {
    fake.state.failWhen = (q) => (q.table === 'users' && fake.describe(q) === Q_AVATAR ? { message: 'アバターが読めません', code: 'XX000' } : null);
    const r = await getMembers(ADMIN);
    expect(fingerprint(r)).toMatchSnapshot();
    expect(r.status).toBe(200);
    expect(r.body.map(m => m.avatar_url)).toEqual([null, null, null, null, null]);
  });

  test('一覧本体が読めない: 500', async () => {
    fake.state.failWhen = (q) => (q.table === 'users' && q.order.length ? { message: 'users が読めません', code: 'XX000' } : null);
    const r = await getMembers(ADMIN);
    expect(snap(r)).toMatchSnapshot();
    expect(r.status).toBe(500);
    expect(r.body).toEqual({ error: 'users が読めません' });
  });

  test('自分の 1 件が読めない（編集者）: 500', async () => {
    fake.state.failWhen = (q) => (q.table === 'users' && q.mode === 'maybeSingle' ? { message: 'users が読めません', code: 'XX000' } : null);
    const r = await getMembers(EDITOR);
    expect(snap(r)).toMatchSnapshot();
    expect(r.status).toBe(500);
  });

  test('自分の行が無い（編集者）: 空の配列', async () => {
    const r = await getMembers({ 'x-test-user': 'u-ghost', 'x-test-role': 'editor' });
    expect(snap(r)).toMatchSnapshot();
    expect(r.body).toEqual([]);
  });
});

describe('GET /members の DB への問い合わせ（直列の段数）', () => {
  test('admin: 3 段（一覧本体 → ポートフォリオ → leader_rank）', async () => {
    await getMembers(ADMIN);
    expect(fake.queries()).toEqual([
      `1| ${Q_AVATAR}`,
      `1| ${Q_LIST(`${BASE_WITH},${SENSITIVE}`)}`,
      `2| ${Q_PORTFOLIO_ALL}`,
      `3| ${Q_LEADER_RANK}`,
    ]);
    expect(fake.stages()).toBe(3);
    expect(fake.receivedText()).toContain('base64'); // アバターの参照キャッシュを作る 1 本だけ（10 分に 1 回）
  });

  test('admin・アバターの参照キャッシュが温まっているとき: base64 は DB から受け取らない', async () => {
    await getMembers(ADMIN);
    fake.clearLog();
    await getMembers(ADMIN);
    expect(fake.queries()).toEqual([
      `1| ${Q_LIST(`${BASE_WITH},${SENSITIVE}`)}`,
      `2| ${Q_PORTFOLIO_ALL}`,
      `3| ${Q_LEADER_RANK}`,
    ]);
    expect(fake.receivedText()).not.toContain('base64');
  });

  test('秘書（一覧だけ可）: 4 段（一覧本体 → ポートフォリオ → 自分の機微情報 → leader_rank）', async () => {
    await getMembers(SECRETARY);
    expect(fake.queries()).toEqual([
      `1| ${Q_AVATAR}`,
      `1| ${Q_LIST(BASE_WITH)}`,
      `2| ${Q_PORTFOLIO_ALL}`,
      `3| ${Q_SELF_SENSITIVE('u-sec')}`,
      `4| ${Q_LEADER_RANK}`,
    ]);
    expect(fake.stages()).toBe(4);
  });

  test('秘書・ロールのキャッシュが切れているとき: 5 段（実効ロールの取得が間に入る）', async () => {
    await getMembers({ ...SECRETARY, 'x-test-cold-roles': '1' });
    expect(fake.queries()).toEqual([
      `1| ${Q_AVATAR}`,
      `1| ${Q_LIST(BASE_WITH)}`,
      `2| ${Q_PORTFOLIO_ALL}`,
      `3| ${Q_ROLES('u-sec')}`,
      `4| ${Q_SELF_SENSITIVE('u-sec')}`,
      `5| ${Q_LEADER_RANK}`,
    ]);
    expect(fake.stages()).toBe(5);
  });

  test('VIEW AS（最高管理者 → ディレクター）: 自分の機微情報は管理者本人の id で引く', async () => {
    await getMembers(ADMIN_AS_DIRECTOR);
    expect(fake.queries()).toEqual([
      `1| ${Q_AVATAR}`,
      `1| ${Q_LIST(BASE_WITH)}`,
      `2| ${Q_PORTFOLIO_ALL}`,
      `3| ${Q_SELF_SENSITIVE('u-admin')}`,
      `4| ${Q_LEADER_RANK}`,
    ]);
  });

  test('編集者（一覧の権限なし）: 2 段（自分の 1 件 → 自分のポートフォリオ）。他人の行は引かない', async () => {
    await getMembers(EDITOR);
    expect(fake.queries()).toEqual([
      `1| ${Q_AVATAR}`,
      `1| ${Q_SELF_ONLY(`${BASE_WITH},${SENSITIVE}`, 'u-ed')}`,
      `2| ${Q_PORTFOLIO_ONE('u-ed')}`,
    ]);
    expect(fake.stages()).toBe(2);
    expect(fake.receivedText('team_members')).toBe('');
  });

  test('invoice_registration_number 列が無い・秘書: 取り直しの分だけ段が増える', async () => {
    fake.state.columns.users = ALL_USER_COLUMNS.filter(c => c !== 'invoice_registration_number');
    await getMembers(SECRETARY);
    expect(fake.queries()).toEqual([
      `1| ${Q_AVATAR}`,
      `1| ${Q_LIST(BASE_WITH)}`,
      `2| ${Q_PORTFOLIO_ALL}`,
      `3| ${Q_SELF_SENSITIVE('u-sec')}`,
      `4| ${Q_SELF_SENSITIVE_LEGACY('u-sec')}`,
      `5| ${Q_LEADER_RANK}`,
    ]);
  });

  test('列が無い環境・admin: 一覧本体を fallback の列で順に取り直す', async () => {
    fake.state.columns.users = ALL_USER_COLUMNS.filter(c => !['invoice_registration_number', 'hide_birth_year', 'holiday_weekdays'].includes(c));
    await getMembers(ADMIN);
    expect(fake.queries()).toEqual([
      `1| ${Q_AVATAR}`,
      `1| ${Q_LIST(`${BASE_WITH},${SENSITIVE}`)}`,
      `2| ${Q_LIST(`${BASE_WITH},${SENSITIVE_LEGACY}`)}`,
      `3| ${Q_LIST(`${BASE_WITHOUT},${SENSITIVE_LEGACY}`)}`,
      `4| ${Q_LIST(`${BASE_LEGACY},${SENSITIVE_LEGACY}`)}`,
      `5| ${Q_PORTFOLIO_ALL}`,
      `6| ${Q_LEADER_RANK}`,
    ]);
  });
});
