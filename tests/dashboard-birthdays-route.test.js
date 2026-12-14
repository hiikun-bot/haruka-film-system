// GET /dashboard/birthdays（ホームの誕生日一覧）の特性テスト。
// 速度改善の前後で「応答が 1 バイトも変わらない」ことと、DB への問い合わせの中身・段数を確かめる。
// supabase はメモリ上の偽物（tests/helpers/list-perf-fake.js）。select に書いた列だけを返すので、
// 「DB から base64 のアバターを引いているか」もここで分かる。
jest.mock('../supabase', () => require('./helpers/list-perf-fake').client);
jest.mock('../auth', () => require('./helpers/list-perf-fake').authMock());

const fake = require('./helpers/list-perf-fake');
const { invalidateAvatarRefCache, avatarRefUrl, avatarVer } = require('../utils/avatar-ref');

let app;
beforeAll(async () => { app = await fake.startApp(require('../routes/haruka')); });
afterAll(() => app && app.close());

// 「今日」を固定する（Date だけ偽物にする。タイマーは本物のまま＝HTTP と偽 DB の待ちが動く）。
// 日本時間では 2026-12-15 00:30、UTC ではまだ 12-14。日本時間で数えていることも一緒に確かめる。
const NOW = new Date('2026-12-14T15:30:00Z');
const REAL_TIMERS = ['hrtime', 'nextTick', 'performance', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame',
  'requestIdleCallback', 'cancelIdleCallback', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'];
beforeAll(() => { jest.useFakeTimers({ now: NOW, doNotFake: REAL_TIMERS }); });
afterAll(() => { jest.useRealTimers(); });

const AVATAR_1 = `data:image/jpeg;base64,${'A'.repeat(4000)}`;
const AVATAR_2 = `data:image/png;base64,${'B'.repeat(3000)}`;
const ME = { 'x-test-user': 'u-today', 'x-test-role': 'editor' };

const user = (id, full_name, birthday, extra = {}) => ({
  id, full_name, birthday, avatar_url: null, role: 'editor', hide_birth_year: false, is_active: true, ...extra,
});

beforeEach(() => {
  fake.reset();
  invalidateAvatarRefCache();
  fake.state.tables = {
    users: [
      user('u-far', '三月 遠子', '1992-03-01', { avatar_url: AVATAR_2 }),             // 31 日より先 → 出さない
      user('u-newyear', '年明 一郎', '1995-01-10', { role: 'director' }),              // 年をまたぐ（26 日後）
      user('u-today', '今日 花子', '1990-12-15', { avatar_url: AVATAR_1 }),            // 日本時間の今日
      user('u-utc-today', '昨日 次郎', '1985-12-14', { avatar_url: AVATAR_2 }),        // UTC では今日だが日本時間では昨日 → 来年扱い
      user('u-hidden', '秘密 三郎', '2000-12-25', { hide_birth_year: true, avatar_url: AVATAR_2, role: 'designer' }), // 年を隠す
      user('u-edge30', '境目 四郎', '1988-01-14'),                                     // ちょうど 30 日後 → 出す
      user('u-edge31', '境外 五郎', '1988-01-15'),                                     // 31 日後 → 出さない
      user('u-legacy', '旧式 六郎', '1993-12-20', { avatar_url: 'https://example.test/legacy.png' }), // data: 以外の文字列
      user('u-empty', '空欄 七郎', '1994-12-21', { avatar_url: '' }),                  // 空文字 → null
      user('u-inactive', '退職 八郎', '1991-12-16', { is_active: false, avatar_url: AVATAR_1 }),
      user('u-nobd', '未登録 九郎', null, { avatar_url: AVATAR_1 }),
    ],
  };
});

const getBirthdays = (headers = ME) => fake.httpGet(`${app.base}/dashboard/birthdays`, headers);
const snap = ({ status, body, sha256 }) => ({ status, body, sha256 });

const USERS_SELECT = 'users select(id,full_name,birthday,avatar_url,role,hide_birth_year) eq(is_active,true) not.is(birthday,null)';
const USERS_SELECT_FALLBACK = 'users select(id,full_name,birthday,avatar_url,role) eq(is_active,true) not.is(birthday,null)';

describe('GET /dashboard/birthdays の応答（変更の前後で同じ）', () => {
  test('今日〜30 日先を、今日 → 近い順で返す。アバターは参照 URL で、base64 は応答に出ない', async () => {
    const r = await getBirthdays();
    expect(snap(r)).toMatchSnapshot();
    expect(r.status).toBe(200);
    expect(r.body.map(p => [p.id, p.days_until])).toEqual([
      ['u-today', 0], ['u-legacy', 5], ['u-empty', 6], ['u-hidden', 10], ['u-newyear', 26], ['u-edge30', 30],
    ]);
    expect(r.body[0]).toEqual({
      id: 'u-today', full_name: '今日 花子', birthday: '1990-12-15', month: 12, day: 15, days_until: 0, is_today: true,
      hide_birth_year: false, avatar_url: avatarRefUrl('u-today', avatarVer(AVATAR_1)), role: 'editor', age_turning: 36,
    });
    // 画面は p.avatar_url をそのまま <img src> に入れる（haruka.html の loadDashboardBirthdays）
    const byId = Object.fromEntries(r.body.map(p => [p.id, p]));
    expect(byId['u-legacy'].avatar_url).toBe('https://example.test/legacy.png');
    expect(byId['u-empty'].avatar_url).toBeNull();
    expect(byId['u-newyear'].avatar_url).toBeNull();
    // 年を隠している人は、生年月日・年齢を返さない
    expect(byId['u-hidden']).toMatchObject({
      birthday: null, age_turning: null, hide_birth_year: true, month: 12, day: 25,
      avatar_url: avatarRefUrl('u-hidden', avatarVer(AVATAR_2)),
    });
    expect(byId['u-newyear'].age_turning).toBe(32);
    expect(r.text).not.toContain('base64');
  });

  test('hide_birth_year 列が無い環境では、その列を外して取り直す', async () => {
    fake.state.columns.users = ['id', 'full_name', 'birthday', 'avatar_url', 'role', 'is_active'];
    const r = await getBirthdays();
    expect(snap(r)).toMatchSnapshot();
    expect(r.status).toBe(200);
    expect(r.body.map(p => p.id)).toEqual(['u-today', 'u-legacy', 'u-empty', 'u-hidden', 'u-newyear', 'u-edge30']);
    expect(r.body.find(p => p.id === 'u-hidden')).toMatchObject({ birthday: '2000-12-25', hide_birth_year: false, age_turning: 26 });
    expect(r.body[0].avatar_url).toBe(avatarRefUrl('u-today', avatarVer(AVATAR_1)));
    expect(r.text).not.toContain('base64');
  });

  test('誕生日が近い人がいなければ空の配列', async () => {
    fake.state.tables.users = [user('u-far', '三月 遠子', '1992-03-01', { avatar_url: AVATAR_2 })];
    const r = await getBirthdays();
    expect(snap(r)).toMatchSnapshot();
    expect(r.body).toEqual([]);
  });

  test('users が読めなければ 500', async () => {
    fake.state.failWhen = (q) => (q.table === 'users' && /birthday/.test(q.select) ? { message: 'users が読めません', code: 'XX000' } : null);
    const r = await getBirthdays();
    expect(snap(r)).toMatchSnapshot();
    expect(r.status).toBe(500);
    expect(r.body).toEqual({ error: 'users が読めません' });
  });

  test('ログインしていなければ 401', async () => {
    const r = await getBirthdays({});
    expect(r.status).toBe(401);
    expect(fake.queries()).toEqual([]);
  });
});

describe('GET /dashboard/birthdays の DB への問い合わせ', () => {
  test('1 段。誕生日を登録している有効な人全員の base64 を DB から受け取っている', async () => {
    await getBirthdays();
    expect(fake.queries()).toEqual([`1| ${USERS_SELECT}`]);
    expect(fake.stages()).toBe(1);
    expect(fake.receivedText()).toContain('base64');
    // 30 日以内でない人（u-far / u-utc-today）の分まで流れている
    expect(fake.receivedBytes()).toBeGreaterThan(AVATAR_1.length + AVATAR_2.length * 3);
  });

  test('hide_birth_year 列が無い環境は 2 段（失敗 → 取り直し）', async () => {
    fake.state.columns.users = ['id', 'full_name', 'birthday', 'avatar_url', 'role', 'is_active'];
    await getBirthdays();
    expect(fake.queries()).toEqual([`1| ${USERS_SELECT}`, `2| ${USERS_SELECT_FALLBACK}`]);
  });
});
