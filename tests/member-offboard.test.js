// やめた人のつながりを外す（ADR 089）。supabase はメモリ上の偽物。ID はダミー。
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'http://localhost';
process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'x';
const mockDb = { tables: {}, errors: {} };
jest.mock('../supabase', () => ({
  from: (table) => {
    const st = { op: 'select', filters: [] };
    const run = () => {
      if (mockDb.errors[table]) return { data: null, error: mockDb.errors[table] };
      const rows = mockDb.tables[table] || [];
      const hit = rows.filter((r) => st.filters.every((f) => f(r)));
      if (st.op === 'delete') mockDb.tables[table] = rows.filter((r) => !hit.includes(r));
      if (st.op === 'update') hit.forEach((r) => Object.assign(r, st.payload));
      return { data: hit.map((r) => ({ ...r })), error: null };
    };
    const b = {
      select: () => b,
      delete: () => { st.op = 'delete'; return b; },
      update: (p) => { st.op = 'update'; st.payload = p; return b; },
      eq: (k, v) => { st.filters.push((r) => r[k] === v); return b; },
      in: (k, vs) => { st.filters.push((r) => vs.includes(r[k])); return b; },
      maybeSingle: async () => { const r = run(); return { ...r, data: r.data && r.data[0] ? r.data[0] : null }; },
      then: (a, z) => Promise.resolve(run()).then(a, z),
    };
    return b;
  },
}));
const { disconnectMembers, sweepInactiveMembers } = require('../utils/member-offboard');

beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  mockDb.errors = {};
  mockDb.tables = {
    users: [{ id: 'gone', is_active: false }, { id: 'stay', is_active: true }],
    user_oauth_tokens: [
      { user_id: 'gone', provider: 'chatwork', scope_key: 'notify' }, { user_id: 'gone', provider: 'chatwork', scope_key: 'office.call' },
      { user_id: 'gone', provider: 'google', scope_key: 'gmail.send' }, { user_id: 'stay', provider: 'chatwork', scope_key: 'notify' },
    ],
    user_passkeys: [{ user_id: 'gone' }, { user_id: 'stay' }],
    office_push_subscriptions: [{ user_id: 'gone' }, { user_id: 'stay' }],
    sales_mail_delegates: [{ owner_user_id: 'gone', delegate_user_id: 'stay' }, { owner_user_id: 'stay', delegate_user_id: 'gone' }, { owner_user_id: 'stay', delegate_user_id: 'other' }],
    mindmap_macs: [{ user_id: 'gone' }],
    member_working_hours_profile: [
      { user_id: 'gone', gcal_connected: true, gcal_refresh_token_encrypted: 'x', weekday_slots: ['朝'] },
      { user_id: 'stay', gcal_connected: true, gcal_refresh_token_encrypted: 'y' },
    ],
  };
});
afterEach(() => jest.restoreAllMocks());

const expectOnlyStayLeft = () => {
  const t = mockDb.tables;
  expect(t.user_oauth_tokens).toEqual([{ user_id: 'stay', provider: 'chatwork', scope_key: 'notify' }]);
  expect(t.user_passkeys).toEqual([{ user_id: 'stay' }]);
  expect(t.office_push_subscriptions).toEqual([{ user_id: 'stay' }]);
  expect(t.sales_mail_delegates).toEqual([{ owner_user_id: 'stay', delegate_user_id: 'other' }]);
  expect(t.mindmap_macs).toEqual([]);
  expect(t.member_working_hours_profile[0]).toMatchObject({ gcal_connected: false, gcal_refresh_token_encrypted: null, weekday_slots: ['朝'] });
  expect(t.member_working_hours_profile[1]).toMatchObject({ gcal_connected: true, gcal_refresh_token_encrypted: 'y' });
};

test('その人のつながりだけを全部外す（勤務時間とほかの人の分は残す）', async () => {
  const r = await disconnectMembers('gone');
  expect(r.failed).toEqual([]);
  expect(r.removed).toEqual({ oauth: 3, passkey: 1, push: 1, mail_delegate: 2, mindmap_mac: 1, calendar: 1 });
  expectOnlyStayLeft();
});

test('見回り: やめた人だけが対象・2 回目は何もしない', async () => {
  expect((await sweepInactiveMembers()).total).toBe(9);
  expectOnlyStayLeft();
  expect((await sweepInactiveMembers()).total).toBe(0);
});

test('1 か所が失敗しても残りは外し、失敗を返す。表が無い環境は失敗にしない', async () => {
  mockDb.errors = { user_passkeys: { message: 'timeout' }, mindmap_macs: { code: '42P01', message: 'relation does not exist' } };
  const r = await disconnectMembers('gone');
  expect(r.failed).toEqual(['passkey']);
  expect(mockDb.tables.user_oauth_tokens).toHaveLength(1);
});

test('相手の指定が無いときは何も消さない', async () => {
  expect(await disconnectMembers([undefined, null, ''])).toEqual({ removed: {}, total: 0, failed: [] });
  expect(mockDb.tables.user_oauth_tokens).toHaveLength(4);
});

test('ログイン中の画面: やめた人は「ログインしていない」扱い（キャッシュに残っていても）', async () => {
  const passport = require('passport');
  require('../auth');
  const load = (id) => new Promise((ok, ng) => passport.deserializeUser(id, (e, u) => (e ? ng(e) : ok(u))));
  expect(await load('gone')).toBe(false);
  expect(await load('gone')).toBe(false);
  expect(await load('stay')).toMatchObject({ id: 'stay' });
});
