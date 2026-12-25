// 🏝 ハルカ島オフィス（ADR 065）: 純関数と、入口（メンバーだけ）・花壇のルート
const O = require('../utils/office');

describe('上映会の時刻', () => {
  const at = s => O.screeningTimes(new Date(s));
  test('金曜 17:00 JST。始まる前は先週、ちょうどからは今週', () => {
    expect(at('2026-12-25T16:59:59+09:00')).toEqual({ last: '2026-12-18T08:00:00.000Z', next: '2026-12-25T08:00:00.000Z' });
    expect(at('2026-12-25T17:00:00+09:00')).toEqual({ last: '2026-12-25T08:00:00.000Z', next: '2027-01-01T08:00:00.000Z' });
  });
  test('UTC では前日になる JST の早朝・土日でもずれない', () => {
    expect(at('2026-12-25T01:00:00+09:00').next).toBe('2026-12-25T08:00:00.000Z');
    expect(at('2026-12-26T00:30:00+09:00').last).toBe('2026-12-25T08:00:00.000Z');
    expect(at('2026-12-27T12:00:00+09:00').next).toBe('2027-01-01T08:00:00.000Z');
  });
});

describe('上映の順番', () => {
  const START = '2026-12-25T08:00:00.000Z';
  const c = (id, d, ...who) => ({ creative_id: id, delivered_at: d, creators: who.map(i => ({ id: i })) });
  test('前 7 日だけ・古い順。まとめは顔ぶれごとに 1 本で、つくった人を落とさない', () => {
    const l = O.buildLineup([
      { type: 'single', creative: c('late', '2026-12-25T08:00:00Z', 'a') },
      { type: 'single', creative: c('s', '2026-12-24T00:00:00Z', 'a') },
      { type: 'single', creative: c('old', '2026-12-18T07:59:59Z', 'a') },
      { type: 'bundle', creatives: [c('b1', '2026-12-20T00:00:00Z', 'a', 'b'), c('b2', '2026-12-20T00:00:00Z', 'b', 'a'), c('b3', '2026-12-20T01:00:00Z', 'c')] },
    ], START);
    expect(l.map(x => [x.creative_id, x.more])).toEqual([['b1', 1], ['b3', 0], ['s', 0]]);
  });
  test('いま何本目か', () => {
    expect(O.lineupAt(2, 1000, 999)).toBeNull();
    expect(O.lineupAt(2, 1000, 1000)).toEqual({ index: 0, offsetMs: 0 });
    expect(O.lineupAt(2, 0, O.WORK_MS + 5)).toEqual({ index: 1, offsetMs: 5 });
    expect(O.lineupAt(2, 0, O.WORK_MS * 2)).toBeNull();
    expect(O.lineupAt(0, 0, 0)).toBeNull();
  });
});

test('呼び方: ニックネーム → 名字 → 氏名', () => {
  expect(O.callName({ nickname: 'はなっち', full_name: '見本　花子' })).toBe('はなっちさん');
  expect(O.callName({ full_name: '見本　花子' })).toBe('見本さん');
  expect(O.callName({ full_name: '見本花子' })).toBe('見本花子さん');
  expect(O.callName({ nickname: 'はなちゃん' })).toBe('はなちゃん');
});

test('島にいる人: 時間がたつと消える・決まった値だけ配る・自分は含めない', () => {
  const p = O.createPresence({ ttlMs: 100, cheerMs: 50 });
  p.touch({ id: 'a', email: 'secret' }, { x: 1e9, y: 'x', look: { kind: '<img>', wear: O.WEARS[2] }, cheer: '<b>' }, 0);
  p.touch({ id: 'b' }, { x: 5, y: 5, cheer: 'clap' }, 0);
  const [a] = p.list('b', 10);
  expect(a).toMatchObject({ id: 'a', x: O.WORLD.w, y: 720, cheer: null, look: { ...O.defaultLook('a'), wear: O.WEARS[2] } });
  expect(a).not.toHaveProperty('email');
  expect(p.list('a', 10)[0].cheer).toEqual({ type: 'clap', at: 0 });
  expect(p.list('a', 60)[0].cheer).toBeNull();
  expect(p.list('z', 101)).toEqual([]);
});

// ---- ルート ----
let mockMember; let mockComments; let mockMemberError = null;
jest.mock('../supabase', () => ({
  from: table => {
    const q = {};
    for (const m of ['select', 'is', 'eq', 'order', 'limit', 'in']) q[m] = () => q;
    q.maybeSingle = async () => ({ data: mockMember, error: mockMemberError });
    q.then = (ok, ng) => Promise.resolve({ data: table === 'portfolio_comments' ? mockComments : [{ id: 'dir', full_name: '監督 一', nickname: '' }], error: null }).then(ok, ng);
    return q;
  },
}));
const express = require('express');
let server; let base; let user; let n = 0;
beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.isAuthenticated = () => !!user; req.user = user; next(); });
  app.use('/api/haruka/office', require('../routes/office'));
  await new Promise(r => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}/api/haruka/office`;
});
afterAll(() => new Promise(r => server.close(r)));
beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  user = { id: 'u' + (++n), full_name: '見本 花子' }; mockMemberError = null; mockComments = [];
  mockMember = { id: user.id, is_active: true, is_external: false };
});
const presence = () => fetch(base + '/presence', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"x":1,"y":2}' });

test('未ログインは 401', async () => { user = null; expect((await fetch(base)).status).toBe(401); expect((await presence()).status).toBe(401); });
test.each([
  ['社外の人', { is_active: true, is_external: true }],
  ['在籍していない人', { is_active: false, is_external: false }],
  ['確かめられない人（列が無い）', { is_active: true }],
  ['users に居ない人', null],
])('%s は 403', async (_, m) => { mockMember = m; expect((await fetch(base)).status).toBe(403); expect((await presence()).status).toBe(403); });
test('DB を読めないときは通さない（503）', async () => { mockMemberError = { message: 'x' }; expect((await fetch(base)).status).toBe(503); });

test('花壇: 機密案件と本人のひとことは出さず、贈った人・つくった人が付く', async () => {
  const row = (id, by, hidden) => ({ id, user_id: by, body: id, created_at: 't', users: { id: by, full_name: '贈る 人' },
    creatives: { id: 'c', file_name: 'f', delivered_director_ids: ['dir'], projects: { name: '案件', showcase_hidden: hidden },
      creative_assignments: [{ role: 'editor', users: { id: 'ed', full_name: '編集 者' } }, { role: 'producer', users: { id: 'pr' } }] } });
  mockComments = [row('ok', 'x', false), row('hidden', 'x', true), row('unknown', 'x', undefined), row('self', 'ed', false), row('selfdir', 'dir', false)];
  const r = await (await fetch(base)).json();
  expect(r.flowers.map(f => f.id)).toEqual(['ok']);
  expect(r.flowers[0].to.map(u => u.id)).toEqual(['ed', 'dir']);
  expect(r.screening.next > r.now).toBe(true);
});
test('メンバー同士は互いが見え、出ると消える', async () => {
  const a = user; await presence();
  user = { id: 'other' }; mockMember = { is_active: true, is_external: false };
  expect((await (await presence()).json()).people.map(p => p.id)).toContain(a.id);
  user = a; await fetch(base + '/leave', { method: 'POST' });
  user = { id: 'other' };
  expect((await (await presence()).json()).people.map(p => p.id)).not.toContain(a.id);
});
