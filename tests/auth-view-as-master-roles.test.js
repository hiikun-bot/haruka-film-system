// VIEW AS（X-View-As）: roles マスタにある役割（サブディレクターなど）も、同期版の getEffectiveRole が受け付けること。
// 画面の一覧は roles マスタから作るので、基本の 7 つしか受け付けないと「画面だけ切り替わる」ずれになる。
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'http://localhost';
process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'x';
process.env.SUPER_ADMIN_EMAILS = 'boss@example.com';

const mockRoles = { rows: [] };
jest.mock('../supabase', () => {
  const builder = (table) => {
    const b = {
      select: () => b, eq: () => b, in: () => b,
      then: (res, rej) => Promise.resolve({ data: table === 'roles' ? mockRoles.rows : [], error: null }).then(res, rej),
    };
    return b;
  };
  return { from: (t) => builder(t) };
});

const rolesUtil = require('../utils/roles');
const { getEffectiveRole } = require('../auth');

const boss = { id: 'u1', role: 'admin', email: 'boss@example.com' };
const req = (user, viewAs) => ({ user, headers: viewAs ? { 'x-view-as': viewAs } : {} });

beforeEach(async () => {
  mockRoles.rows = [];
  await rolesUtil.loadRoles(true);
});

test('基本の役割は、マスタを読む前でも切り替わる', () => {
  expect(getEffectiveRole(req(boss, 'editor'))).toBe('editor');
  expect(getEffectiveRole(req(boss))).toBe('admin');
});

test('マスタにある役割は、マスタを読んだあと切り替わる', async () => {
  mockRoles.rows = [{ id: 'r1', code: 'sub_producer', label: 'サブプロデューサー', sort_order: 50, archived_at: null }];
  await rolesUtil.loadRoles(true);
  expect(getEffectiveRole(req(boss, 'sub_producer'))).toBe('sub_producer');
});

test('マスタをまだ読んでいないときは実ロールのまま返し、読み込みを始めておく（次から切り替わる）', async () => {
  // マスタは空で読み込み済み → いまは受け付けない
  mockRoles.rows = [{ id: 'r1', code: 'sub_producer', label: 'サブプロデューサー', sort_order: 50, archived_at: null }];
  rolesUtil.invalidateRolesCache();
  expect(getEffectiveRole(req(boss, 'sub_producer'))).toBe('admin');
  await new Promise((r) => setImmediate(r)); // 始めておいた読み込みが終わるのを待つ
  expect(getEffectiveRole(req(boss, 'sub_producer'))).toBe('sub_producer');
});

test('最高管理者でなければ、どの役割を指定されても無視する', async () => {
  mockRoles.rows = [{ id: 'r1', code: 'sub_producer', label: 'サブプロデューサー', sort_order: 50, archived_at: null }];
  await rolesUtil.loadRoles(true);
  const admin2 = { id: 'u2', role: 'admin', email: 'other@example.com' };
  const editor = { id: 'u3', role: 'editor', email: 'boss@example.com' };
  expect(getEffectiveRole(req(admin2, 'sub_producer'))).toBe('admin');
  expect(getEffectiveRole(req(editor, 'admin'))).toBe('editor');
});

test('マスタに無い文字は無視する', () => {
  expect(getEffectiveRole(req(boss, 'client'))).toBe('admin');
});
