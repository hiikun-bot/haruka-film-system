// チェック依頼・修正依頼などを、操作した本人の名前で Chatwork へ送る（ADR 087）
const mockDetail = {};
const mockUsers = {};
jest.mock('../supabase', () => ({
  from: (t) => {
    let id;
    const q = {
      select: () => q, order: () => q, limit: () => q,
      eq: (k, v) => { if (k === 'id') id = v; return q; },
      maybeSingle: async () => ({ data: t === 'creatives' ? mockDetail.row : t === 'users' ? (mockUsers[id] || null) : null, error: null }),
      then: (a, b) => Promise.resolve({ data: [], error: null }).then(a, b),
    };
    return q;
  },
}));
jest.mock('../utils/notification', () => ({ createBulkNotifications: jest.fn(async () => {}) }));
jest.mock('axios');
const mockCW = { NOTIFY: 'notify', accessToken: jest.fn(), post: jest.fn() };
jest.mock('../lib/chatwork-oauth', () => mockCW);

const axios = require('axios');
const { notifyCreativeStatusChange, buildSenderLead } = require('../notifications');

const editor = { id: 'u-editor', full_name: '見本 花子', nickname: 'はなちゃん', chatwork_dm_id: '201' };
const director = { id: 'u-director', full_name: '例山　次郎', chatwork_dm_id: '202' };
const owner = { id: 'u-owner', full_name: '持主 三郎', chatwork_dm_id: '900' };
const w = { id: 'u-w', full_name: '確認 四郎', chatwork_dm_id: '204' };
const OLD = process.env.CHATWORK_API_TOKEN;
let systemOk;
beforeEach(() => {
  jest.clearAllMocks(); process.env.CHATWORK_API_TOKEN = 'system-token'; systemOk = () => true;
  Object.assign(mockUsers, { [editor.id]: editor, [director.id]: director, [owner.id]: owner, [w.id]: w });
  mockDetail.row = {
    id: 'c1', file_name: 'sample_001', project_id: 'p1',
    projects: { id: 'p1', name: '見本案件', director_id: director.id, chatwork_room_id: '777', clients: { id: 'k', name: '見本社', chatwork_room_id: '888' } },
    creative_assignments: [{ role: 'editor', users: editor }],
  };
  mockCW.accessToken.mockResolvedValue(null); mockCW.post.mockResolvedValue(true);
  axios.get.mockResolvedValue({ status: 200, data: { account_id: 900 } });
  axios.post.mockImplementation(async (u) => (systemOk(u) ? { status: 200, data: { message_id: '1' } } : { status: 403, data: {} }));
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterAll(() => { if (OLD === undefined) delete process.env.CHATWORK_API_TOKEN; else process.env.CHATWORK_API_TOKEN = OLD; jest.restoreAllMocks(); });
const system = () => axios.post.mock.calls.filter(([u]) => u.includes('/rooms/')).map(([u, b]) => ({ room: u.match(/rooms\/(\d+)/)[1], text: b.get('body') }));
const go = (actor, newStatus, oldStatus = '制作中') => notifyCreativeStatusChange({ creative: { id: 'c1' }, oldStatus, newStatus, comment: '見てください', actorUserId: actor.id });
const LEAD = '[picon:201] 見本さんからの連絡です。\n返信は、見本さん宛にお願いします。\n';

test('つないだ人は、本人の名前で1通だけ。案内の行は付かない', async () => {
  mockCW.accessToken.mockResolvedValue('acc'); await go(editor, 'Dチェック');
  expect(mockCW.accessToken).toHaveBeenCalledWith(editor.id, 'notify');
  expect(mockCW.post).toHaveBeenCalledTimes(1);
  const [access, room, text] = mockCW.post.mock.calls[0];
  expect([access, room]).toEqual(['acc', '777']); expect(text).toMatch(/^\[To:202\]\n\[info\]/); expect(text).not.toContain('からの連絡です');
  expect(system()).toEqual([]);
});
test('つないでいない人は、システムの名前で、一番上にだれからの連絡かを書く。本人に通知は飛ばさない', async () => {
  await go(editor, 'Dチェック');
  expect(mockCW.post).not.toHaveBeenCalled(); expect(system()).toHaveLength(1);
  expect(system()[0].text.startsWith(`[To:202]\n${LEAD}[info]`)).toBe(true); expect(system()[0].text).not.toContain('[To:201]');
});
test('その部屋に入っていない・許可が切れているときも、システムの名前で必ず届く', async () => {
  mockCW.accessToken.mockResolvedValue('acc'); mockCW.post.mockResolvedValue(false); await go(editor, 'Dチェック');
  expect(system()).toHaveLength(1); expect(system()[0].text).toContain(LEAD);
  axios.post.mockClear(); mockCW.accessToken.mockRejectedValue(new Error('invalid_grant')); await go(editor, 'Dチェック');
  expect(system()).toHaveLength(1); expect(system()[0].text).toContain(LEAD);
});
test('案件の部屋へ出せないときの代わりの部屋にも、案内の行が付く', async () => {
  systemOk = (u) => !u.includes('/777/'); await go(editor, 'Dチェック');
  expect(system().map((p) => p.room).slice(0, 2)).toEqual(['777', '888']); expect(system()[1].text).toContain(LEAD);
});
test('トークンの持ち主が操作したときは、もう本人の名前なので案内の行を付けない', async () => {
  await go(owner, 'Dチェック後修正', 'Dチェック');
  expect(system()).toHaveLength(1); expect(system()[0].text).toMatch(/^\[To:201\]\n\[info\]/);
});
test('宛先が自分だけのときは、本人の名前で送らない（自分に通知が来なくなるため）', async () => {
  mockCW.accessToken.mockResolvedValue('acc'); await go(director, 'Dチェック');
  expect(mockCW.post).not.toHaveBeenCalled(); expect(system()[0].text).toMatch(/^\[To:202\]\n\[info\]/);
});
test('Wチェックの修正依頼を別の人が代わりに押したら、押した人の名前では送らず、Wチェック担当からと書く', async () => {
  mockDetail.row.creative_assignments.push({ role: 'wcheck', users: w }); mockCW.accessToken.mockResolvedValue('acc');
  await go(director, 'Wチェック後修正', 'Wチェック');
  expect(mockCW.post).not.toHaveBeenCalled(); expect(system()[0].text).toContain('確認さんからの連絡です。');
});
test('クライアント確認: 本人あての文面案は今までどおり。制作担当あてだけ本人の名前', async () => {
  mockCW.accessToken.mockResolvedValue('acc'); await go(director, 'クライアントチェック中', 'Dチェック');
  expect(system()).toHaveLength(1); expect(system()[0].text).toMatch(/^\[To:202\]\n\[info\]/); expect(system()[0].text).not.toContain('からの連絡です');
  expect(mockCW.post).toHaveBeenCalledTimes(1); expect(mockCW.post.mock.calls[0][2]).toMatch(/^\[To:201\]/);
});
test('案内の行: 番号が数字でなければ顔は出さない。名前が無ければ出さない', () => {
  expect(buildSenderLead({ full_name: '例山　次郎', chatwork_dm_id: 'abc' })).toBe('例山さんからの連絡です。\n返信は、例山さん宛にお願いします。\n');
  expect(buildSenderLead(null)).toBe('');
});
