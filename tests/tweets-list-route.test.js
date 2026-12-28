// つぶやき一覧 GET /tweets の結合テスト（速度改善の前後で同じ結果を返すことの確認）。
//   前半（特性）: 応答の JSON・並び順・ステータス・問い合わせの条件。直す前のコードでも通る。
//   後半（速度）: 一覧の問い合わせが base64 のアバター（users.avatar_url）を引かないこと・直列の往復の段数。
// supabase は tests/helpers/postgrest-fake.js（メモリ上の表＋問い合わせの記録）。現在時刻は 2026-12-15 12:00 JST に固定。
delete process.env.GOOGLE_SERVICE_ACCOUNT_KEY;

const { createFakeSupabase, signature, dumpResponse, FAKE_DATE_ONLY } = require('./helpers/postgrest-fake');

jest.useFakeTimers({ now: new Date('2026-12-15T03:00:00.000Z'), doNotFake: FAKE_DATE_ONLY });
const NOW_ISO = '2026-12-15T03:00:00.000Z';

const mockFake = createFakeSupabase({
  relations: {
    tweets: { users: { table: 'users', type: 'one', local: 'user_id', foreign: 'id' } },
    tweet_reactions: { users: { table: 'users', type: 'one', local: 'user_id', foreign: 'id' } },
    user_roles: { roles: { table: 'roles', type: 'one', local: 'role_id', foreign: 'id' } },
  },
});
jest.mock('../supabase', () => mockFake.client);
// ヘッダ x-test-user でログイン中の人を切り替える
jest.mock('../auth', () => {
  const pass = (req, _res, next) => {
    req.user = { id: req.headers['x-test-user'] || 'u-editor', role: req.headers['x-test-role'] || 'editor' };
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
const { avatarRefUrl, avatarVer, invalidateAvatarRefCache } = require('../utils/avatar-ref');

let server; let base;
beforeAll(async () => {
  const app = express(); app.use(express.json());
  app.use('/api', require('../routes/haruka'));
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}/api`;
});
afterAll(() => server && server.close());

// ---- データ（すべて架空） ----
const IMG = `data:image/jpeg;base64,${'Z'.repeat(2000)}`;             // つぶやきの画像（一覧に出てはいけない）
const AV_ADMIN = `data:image/png;base64,${'A'.repeat(600)}`;          // アバター（base64）
const AV_EDITOR = `data:image/jpeg;base64,${'B'.repeat(900)}`;
const AV_PD = 'https://example.com/avatars/pd.png';                    // data URL でない値はそのまま返る
const REF_ADMIN = avatarRefUrl('u-admin', avatarVer(AV_ADMIN));        // 画面に返る値（/members/:id/avatar?v=…）
const REF_EDITOR = avatarRefUrl('u-editor', avatarVer(AV_EDITOR));

const tweet = (o) => ({
  expires_at: '2027-03-01T00:00:00+00:00', is_pinned: false, edited_at: null, mentioned_user_ids: [],
  reaction_count: 0, comment_count: 0, image_data: null, ...o,
});

function seed() {
  return {
    users: [
      { id: 'u-admin', full_name: '管理 太郎', nickname: 'かんり', role: 'admin', avatar_url: AV_ADMIN },
      { id: 'u-editor', full_name: '編集 花子', nickname: null, role: 'editor', avatar_url: AV_EDITOR },
      { id: 'u-director', full_name: '進行 次郎', nickname: 'じろー', role: 'director', avatar_url: null },
      { id: 'u-pd', full_name: '兼任 三郎', nickname: null, role: 'producer_director', avatar_url: AV_PD },
      { id: 'u-sec', full_name: '秘書 四季', nickname: null, role: 'secretary', avatar_url: null },      // user_roles に行が無い（旧 users.role だけ）
      { id: 'u-promoted', full_name: '昇格 五月', nickname: null, role: 'editor', avatar_url: null },    // user_roles は admin・旧 role は editor
    ],
    roles: [
      { id: 'r-admin', code: 'admin' }, { id: 'r-secretary', code: 'secretary' }, { id: 'r-producer', code: 'producer' },
      { id: 'r-director', code: 'director' }, { id: 'r-editor', code: 'editor' },
    ],
    user_roles: [
      { user_id: 'u-admin', role_id: 'r-admin' },
      { user_id: 'u-editor', role_id: 'r-editor' },
      { user_id: 'u-director', role_id: 'r-director' },
      { user_id: 'u-pd', role_id: 'r-producer' },
      { user_id: 'u-pd', role_id: 'r-director' },
      { user_id: 'u-promoted', role_id: 'r-admin' },
    ],
    tweets: [
      tweet({ id: 't-pin', user_id: 'u-admin', body: '📌 年末の予定です #連絡', is_pinned: true, expires_at: '2026-10-01T00:00:00+00:00', created_at: '2026-07-01T00:00:00+00:00', reaction_count: 2, comment_count: 1 }),
      tweet({ id: 't-new', user_id: 'u-editor', body: 'できた！ #勝ちクリエイティブ', created_at: '2026-12-15T02:00:00+00:00', reaction_count: 3, image_data: IMG }),
      tweet({ id: 't-multi', user_id: 'u-director', body: '現場の写真 #勝ち です', created_at: '2026-12-14T10:00:00+00:00', edited_at: '2026-12-14T11:00:00+00:00', mentioned_user_ids: ['u-editor'], reaction_count: null, comment_count: null }),
      tweet({ id: 't-both', user_id: 'u-admin', body: '写真 3 枚（旧形式の 1 枚も残っている）', created_at: '2026-12-13T12:00:00+00:00', image_data: IMG }),
      tweet({ id: 't-pd', user_id: 'u-pd', body: '進行メモ', created_at: '2026-12-13T09:00:00+00:00' }),
      tweet({ id: 't-sec', user_id: 'u-sec', body: '経理より #連絡', created_at: '2026-12-12T09:00:00+00:00' }),
      tweet({ id: 't-promoted', user_id: 'u-promoted', body: '引き継ぎました', created_at: '2026-12-11T09:00:00+00:00', comment_count: 2 }),
      tweet({ id: 't-ghost', user_id: 'u-gone', body: '投稿者が引けない投稿', created_at: '2026-12-10T09:00:00+00:00' }),
      tweet({ id: 't-expired', user_id: 'u-editor', body: '期限切れ #連絡', created_at: '2026-09-01T00:00:00+00:00', expires_at: '2026-12-01T00:00:00+00:00' }),
    ],
    tweet_images: [
      { id: 'i1', tweet_id: 't-multi', position: 0, image_data: IMG },
      { id: 'i2', tweet_id: 't-multi', position: 1, image_data: IMG },
      { id: 'i3', tweet_id: 't-both', position: 0, image_data: IMG },
      { id: 'i4', tweet_id: 't-both', position: 1, image_data: IMG },
      { id: 'i5', tweet_id: 't-both', position: 2, image_data: IMG },
    ],
    tweet_reactions: [
      { tweet_id: 't-pin', user_id: 'u-editor', reaction_type: 'good' },
      { tweet_id: 't-pin', user_id: 'u-director', reaction_type: 'heart' },
      { tweet_id: 't-new', user_id: 'u-admin', reaction_type: 'heart' },
      { tweet_id: 't-new', user_id: 'u-director', reaction_type: 'heart' },
      { tweet_id: 't-new', user_id: 'u-editor', reaction_type: 'clap' },
      { tweet_id: 't-multi', user_id: 'u-gone', reaction_type: 'good' },       // 押した人が引けない
      { tweet_id: 't-expired', user_id: 'u-admin', reaction_type: 'good' },
    ],
    tweet_comments: [
      { id: 'c1', tweet_id: 't-promoted', user_id: 'u-editor', deleted_at: null },
      { id: 'c2', tweet_id: 't-promoted', user_id: 'u-editor', deleted_at: null },                        // 同じ投稿に 2 回
      { id: 'c3', tweet_id: 't-pin', user_id: 'u-editor', deleted_at: '2026-12-01T00:00:00+00:00' },      // 消した返信
      { id: 'c4', tweet_id: 't-expired', user_id: 'u-editor', deleted_at: null },                         // 期限切れの投稿への返信
      { id: 'c5', tweet_id: 't-sec', user_id: 'u-admin', deleted_at: null },
    ],
  };
}

beforeEach(() => {
  mockFake.tables = seed();
  mockFake.failWhen = null;
  mockFake.missingTables = new Set();
  mockFake.missingColumns = {};
  invalidateAvatarRefCache();
});

let dumpSeq = 0;
async function get(path, headers = {}) {
  mockFake.reset();
  const r = await fetch(`${base}${path}`, { headers });
  const text = await r.text();
  await mockFake.idle();
  dumpSeq += 1;
  dumpResponse(`tweets-${String(dumpSeq).padStart(3, '0')}-${expect.getState().currentTestName}`, `${r.status}\n${text}`);
  return { status: r.status, text, body: text ? JSON.parse(text) : null };
}
const ids = (r) => r.body.map((t) => t.id);
const ADMIN = { 'x-test-user': 'u-admin', 'x-test-role': 'admin' };

// アバター参照（users の id と avatar_url だけを 10 分に 1 回まとめて引く）の問い合わせ
const isAvatarWarm = (e) => e.table === 'users' && e.select === 'id,avatar_url';
// 問い合わせの条件だけ（どの列を引くかは「速度」のほうで確かめる）。同時に投げる順は実装の都合なので並べ替えて比べる
const conditions = () => mockFake.log.filter((e) => !isAvatarWarm(e))
  .map((e) => signature({ ...e, select: '…' })).sort();

const sorted = (list) => [...list].sort();

const ACTIVE = `or(is_pinned.eq.true,expires_at.gt.${NOW_ISO})`;

describe('GET /tweets（特性: 応答と問い合わせの条件）', () => {
  test('通常の一覧: ピン留め → 新しい順。期限切れは出ない。画像は枚数だけ・リアクションは集計して返す', async () => {
    const r = await get('/tweets');
    expect(r.status).toBe(200);
    expect(r.body).toEqual([
      {
        id: 't-pin', user_id: 'u-admin', body: '📌 年末の予定です #連絡',
        expires_at: '2026-10-01T00:00:00+00:00', is_pinned: true, created_at: '2026-07-01T00:00:00+00:00', edited_at: null,
        mentioned_user_ids: [], reaction_count: 2, comment_count: 1,
        users: { id: 'u-admin', full_name: '管理 太郎', avatar_url: REF_ADMIN, role: 'admin' },
        has_image: false, image_count: 0,
        reaction_counts: { good: 1, heart: 1 },
        reaction_users: {
          good: [{ id: 'u-editor', full_name: '編集 花子', nickname: null }],
          heart: [{ id: 'u-director', full_name: '進行 次郎', nickname: 'じろー' }],
        },
        my_reactions: ['good'], like_count: 1, my_liked: false,
      },
      {
        id: 't-new', user_id: 'u-editor', body: 'できた！ #勝ちクリエイティブ',
        expires_at: '2027-03-01T00:00:00+00:00', is_pinned: false, created_at: '2026-12-15T02:00:00+00:00', edited_at: null,
        mentioned_user_ids: [], reaction_count: 3, comment_count: 0,
        users: { id: 'u-editor', full_name: '編集 花子', avatar_url: REF_EDITOR, role: 'editor' },
        has_image: true, image_count: 1,
        reaction_counts: { heart: 2, clap: 1 },
        reaction_users: {
          heart: [{ id: 'u-admin', full_name: '管理 太郎', nickname: 'かんり' }, { id: 'u-director', full_name: '進行 次郎', nickname: 'じろー' }],
          clap: [{ id: 'u-editor', full_name: '編集 花子', nickname: null }],
        },
        my_reactions: ['clap'], like_count: 2, my_liked: false,
      },
      {
        id: 't-multi', user_id: 'u-director', body: '現場の写真 #勝ち です',
        expires_at: '2027-03-01T00:00:00+00:00', is_pinned: false, created_at: '2026-12-14T10:00:00+00:00', edited_at: '2026-12-14T11:00:00+00:00',
        mentioned_user_ids: ['u-editor'], reaction_count: 0, comment_count: 0,
        users: { id: 'u-director', full_name: '進行 次郎', avatar_url: null, role: 'director' },
        has_image: true, image_count: 2,
        reaction_counts: { good: 1 }, reaction_users: {},
        my_reactions: [], like_count: 0, my_liked: false,
      },
      {
        id: 't-both', user_id: 'u-admin', body: '写真 3 枚（旧形式の 1 枚も残っている）',
        expires_at: '2027-03-01T00:00:00+00:00', is_pinned: false, created_at: '2026-12-13T12:00:00+00:00', edited_at: null,
        mentioned_user_ids: [], reaction_count: 0, comment_count: 0,
        users: { id: 'u-admin', full_name: '管理 太郎', avatar_url: REF_ADMIN, role: 'admin' },
        has_image: true, image_count: 3,
        reaction_counts: {}, reaction_users: {}, my_reactions: [], like_count: 0, my_liked: false,
      },
      {
        id: 't-pd', user_id: 'u-pd', body: '進行メモ',
        expires_at: '2027-03-01T00:00:00+00:00', is_pinned: false, created_at: '2026-12-13T09:00:00+00:00', edited_at: null,
        mentioned_user_ids: [], reaction_count: 0, comment_count: 0,
        users: { id: 'u-pd', full_name: '兼任 三郎', avatar_url: AV_PD, role: 'producer_director' },
        has_image: false, image_count: 0,
        reaction_counts: {}, reaction_users: {}, my_reactions: [], like_count: 0, my_liked: false,
      },
      {
        id: 't-sec', user_id: 'u-sec', body: '経理より #連絡',
        expires_at: '2027-03-01T00:00:00+00:00', is_pinned: false, created_at: '2026-12-12T09:00:00+00:00', edited_at: null,
        mentioned_user_ids: [], reaction_count: 0, comment_count: 0,
        users: { id: 'u-sec', full_name: '秘書 四季', avatar_url: null, role: 'secretary' },
        has_image: false, image_count: 0,
        reaction_counts: {}, reaction_users: {}, my_reactions: [], like_count: 0, my_liked: false,
      },
      {
        id: 't-promoted', user_id: 'u-promoted', body: '引き継ぎました',
        expires_at: '2027-03-01T00:00:00+00:00', is_pinned: false, created_at: '2026-12-11T09:00:00+00:00', edited_at: null,
        mentioned_user_ids: [], reaction_count: 0, comment_count: 2,
        users: { id: 'u-promoted', full_name: '昇格 五月', avatar_url: null, role: 'editor' },
        has_image: false, image_count: 0,
        reaction_counts: {}, reaction_users: {}, my_reactions: [], like_count: 0, my_liked: false,
      },
      {
        id: 't-ghost', user_id: 'u-gone', body: '投稿者が引けない投稿',
        expires_at: '2027-03-01T00:00:00+00:00', is_pinned: false, created_at: '2026-12-10T09:00:00+00:00', edited_at: null,
        mentioned_user_ids: [], reaction_count: 0, comment_count: 0,
        users: null,
        has_image: false, image_count: 0,
        reaction_counts: {}, reaction_users: {}, my_reactions: [], like_count: 0, my_liked: false,
      },
    ]);
    // 画像・アバターの base64 は応答に出ない
    expect(r.text).not.toContain('data:image');
    expect(conditions()).toEqual(sorted([
      'tweet_images select(…) | in(tweet_id,#8)',
      'tweet_reactions select(…) | in(tweet_id,#8)',
      `tweets select(…) | ${ACTIVE} | order=is_pinned.desc,created_at.desc | limit=200`,
      'tweets select(…) | not.is(image_data,null) in(id,#8)',
    ]));
  });

  test('見る人が変わると my_reactions / my_liked だけが変わる', async () => {
    const r = await get('/tweets', ADMIN);
    const byId = Object.fromEntries(r.body.map((t) => [t.id, t]));
    expect(byId['t-new'].my_reactions).toEqual(['heart']);
    expect(byId['t-new'].my_liked).toBe(true);
    expect(byId['t-pin'].my_reactions).toEqual([]);
    expect(byId['t-new'].reaction_counts).toEqual({ heart: 2, clap: 1 });
  });

  test('order=recent&limit=3（ホームのカード）: ピン留めを優先せず新しい順に 3 件', async () => {
    const r = await get('/tweets?order=recent&limit=3');
    expect(ids(r)).toEqual(['t-new', 't-multi', 't-both']);
    expect(conditions()).toEqual(sorted([
      'tweet_images select(…) | in(tweet_id,#3)',
      'tweet_reactions select(…) | in(tweet_id,#3)',
      `tweets select(…) | ${ACTIVE} | order=created_at.desc | limit=3`,
      'tweets select(…) | not.is(image_data,null) in(id,#3)',
    ]));
  });

  test('limit は 1〜200 に丸める', async () => {
    expect(ids(await get('/tweets?limit=2'))).toEqual(['t-pin', 't-new']);
    expect(ids(await get('/tweets?limit=0'))).toEqual(['t-pin']);
    expect((await get('/tweets?limit=9999')).body).toHaveLength(8);
  });

  test('tag: 本文に「#タグ」として含む投稿だけ（部分一致の候補は落とす）', async () => {
    expect(ids(await get(`/tweets?tag=${encodeURIComponent('勝ち')}`))).toEqual(['t-multi']);
    expect(conditions()).toEqual(sorted([
      'tweet_images select(…) | in(tweet_id,#1)',
      'tweet_reactions select(…) | in(tweet_id,#1)',
      `tweets select(…) | ${ACTIVE} ilike(body,%勝ち%) | order=is_pinned.desc,created_at.desc | limit=200`,
      'tweets select(…) | not.is(image_data,null) in(id,#1)',
    ]));
    expect(ids(await get(`/tweets?tag=${encodeURIComponent('＃連絡')}`))).toEqual(['t-pin', 't-sec']);
    expect((await get(`/tweets?tag=${encodeURIComponent('無いタグ')}`)).body).toEqual([]);
  });

  test('roles: user_roles と旧 users.role のどちらかに当てはまる人の投稿', async () => {
    const r = await get('/tweets?roles=admin,secretary');
    expect(ids(r)).toEqual(['t-pin', 't-both', 't-sec', 't-promoted']);
    expect(conditions()).toEqual(sorted([
      'tweet_images select(…) | in(tweet_id,#4)',
      'tweet_reactions select(…) | in(tweet_id,#4)',
      `tweets select(…) | ${ACTIVE} in(user_id,#3) | order=is_pinned.desc,created_at.desc | limit=200`,
      'tweets select(…) | not.is(image_data,null) in(id,#4)',
      'user_roles select(…) | in(roles.code,#2)',
      'users select(…) | in(role,#2)',
    ]));
    // 絞り込む user_id の並びも同じ（user_roles で見つかった人 → 旧 role で見つかった人）
    const list = mockFake.log.find((e) => e.table === 'tweets' && e.order.length);
    expect(list.args.find((a) => a.column === 'user_id').value).toEqual(['u-admin', 'u-promoted', 'u-sec']);
  });

  test('staff_only=1 は roles=admin,secretary と同じ', async () => {
    const a = await get('/tweets?staff_only=1');
    const b = await get('/tweets?roles=admin,secretary');
    expect(a.body).toEqual(b.body);
  });

  test('roles=producer_director だけのときは user_roles を引かない（旧 role だけで探す）', async () => {
    expect(ids(await get('/tweets?roles=producer_director'))).toEqual(['t-pd']);
    expect(mockFake.log.some((e) => e.table === 'user_roles')).toBe(false);
  });

  test('roles に当てはまる人がいなければ [] （一覧は引かない）。知らないロール名は無視', async () => {
    const r = await get('/tweets?roles=designer');
    expect(r.status).toBe(200);
    expect(r.body).toEqual([]);
    expect(mockFake.log.map((e) => e.table).sort()).toEqual(['user_roles', 'users']);
    expect((await get('/tweets?roles=bogus')).body).toHaveLength(8);
  });

  test('mine=1: 自分の投稿・自分宛てのメンション・自分が返信した投稿', async () => {
    const r = await get('/tweets?mine=1');
    expect(ids(r)).toEqual(['t-new', 't-multi', 't-promoted']);
    expect(conditions()).toEqual(sorted([
      'tweet_comments select(…) | eq(user_id,u-editor) is(deleted_at,null)',
      'tweet_images select(…) | in(tweet_id,#3)',
      'tweet_reactions select(…) | in(tweet_id,#3)',
      `tweets select(…) | ${ACTIVE} in(id,#2)`,
      `tweets select(…) | ${ACTIVE} or(user_id.eq.u-editor,mentioned_user_ids.cs.{u-editor})`,
      'tweets select(…) | not.is(image_data,null) in(id,#3)',
    ]));
    // 通常の一覧と同じ形で返る
    const all = await get('/tweets');
    expect(r.body).toEqual(['t-new', 't-multi', 't-promoted'].map((id) => all.body.find((t) => t.id === id)));
    expect(ids(await get('/tweets?mine=1', ADMIN))).toEqual(['t-pin', 't-both', 't-sec']);
  });

  test('mine=1 と tag / roles / limit の併用', async () => {
    expect(ids(await get(`/tweets?mine=1&tag=${encodeURIComponent('勝ち')}`))).toEqual(['t-multi']);
    expect(ids(await get('/tweets?mine=1&roles=director'))).toEqual(['t-multi']);
    expect(ids(await get('/tweets?mine=1&limit=1'))).toEqual(['t-new']);
    expect((await get('/tweets?mine=1&roles=designer')).body).toEqual([]);
  });

  test('mine=1 で返信が 1 件も無ければ、返信先を引く問い合わせは出さない', async () => {
    mockFake.tables.tweet_comments = [];
    expect(ids(await get('/tweets?mine=1'))).toEqual(['t-new', 't-multi']);
    expect(mockFake.log.filter((e) => e.table === 'tweets' && e.filters.some((f) => f.startsWith('in(id,')) && !e.filters.some((f) => f.startsWith('not.'))).length).toBe(0);
  });

  test('有効な投稿が無ければ []', async () => {
    mockFake.tables.tweets = mockFake.tables.tweets.filter((t) => t.id === 't-expired');
    const r = await get('/tweets');
    expect(r.status).toBe(200);
    expect(r.body).toEqual([]);
    expect(conditions()).toEqual(sorted([`tweets select(…) | ${ACTIVE} | order=is_pinned.desc,created_at.desc | limit=200`]));
    expect((await get('/tweets?mine=1')).body).toEqual([]);
  });

  describe('問い合わせが失敗したとき', () => {
    const isList = (e) => e.table === 'tweets' && e.order.length > 0;
    const isOwn = (e) => e.table === 'tweets' && e.filters.some((f) => f.startsWith('or(user_id.eq.'));
    const isCommented = (e) => e.table === 'tweets' && e.filters.some((f) => f.startsWith('in(id,')) && !e.filters.some((f) => f.startsWith('not.'));
    const failOn = (pred, message) => { mockFake.failWhen = (e) => (pred(e) ? { message } : null); };

    test('一覧の問い合わせ → 500', async () => {
      failOn(isList, 'list boom');
      const r = await get('/tweets');
      expect(r.status).toBe(500);
      expect(r.body).toEqual({ error: 'list boom' });
    });
    test('roles: 旧 users.role の問い合わせ → 500。user_roles の失敗は無視して旧 role だけで続ける', async () => {
      failOn((e) => e.table === 'users' && !isAvatarWarm(e), 'legacy boom');
      const r = await get('/tweets?roles=admin,secretary');
      expect(r.status).toBe(500);
      expect(r.body).toEqual({ error: 'legacy boom' });

      failOn((e) => e.table === 'user_roles', 'ur boom');
      const r2 = await get('/tweets?roles=admin,secretary');
      expect(r2.status).toBe(200);
      expect(ids(r2)).toEqual(['t-pin', 't-both', 't-sec']);
    });
    test('roles: 両方失敗したら旧 users.role の失敗を返す', async () => {
      mockFake.failWhen = (e) => (e.table === 'user_roles' ? { message: 'ur boom' } : (e.table === 'users' && !isAvatarWarm(e) ? { message: 'legacy boom' } : null));
      const r = await get('/tweets?roles=admin,secretary');
      expect(r.status).toBe(500);
      expect(r.body).toEqual({ error: 'legacy boom' });
    });
    test('mine: 返信の問い合わせ → 500 / 自分の投稿の問い合わせ → 500 / 返信先の問い合わせ → 500', async () => {
      failOn((e) => e.table === 'tweet_comments', 'comments boom');
      expect((await get('/tweets?mine=1')).body).toEqual({ error: 'comments boom' });
      failOn(isOwn, 'own boom');
      const r = await get('/tweets?mine=1');
      expect(r.status).toBe(500);
      expect(r.body).toEqual({ error: 'own boom' });
      failOn(isCommented, 'commented boom');
      expect((await get('/tweets?mine=1')).body).toEqual({ error: 'commented boom' });
    });
    test('mine: 返信と自分の投稿の両方が失敗したら、返信の失敗を返す', async () => {
      mockFake.failWhen = (e) => (e.table === 'tweet_comments' ? { message: 'comments boom' } : (isOwn(e) ? { message: 'own boom' } : null));
      expect((await get('/tweets?mine=1')).body).toEqual({ error: 'comments boom' });
    });
    test('リアクション・画像の集計が失敗しても一覧は返す（集計なし）', async () => {
      failOn((e) => e.table === 'tweet_reactions' || e.table === 'tweet_images' || (e.table === 'tweets' && e.filters.some((f) => f.startsWith('not.'))), 'enrich boom');
      const r = await get('/tweets');
      expect(r.status).toBe(200);
      expect(ids(r)).toHaveLength(8);
      expect(r.body.every((t) => t.image_count === 0 && t.has_image === false && Object.keys(t.reaction_counts).length === 0)).toBe(true);
    });
  });
});

describe('GET /tweets（速度: base64 を引かない・直列の往復の段数）', () => {
  const tweetSelects = () => mockFake.log.filter((e) => e.table === 'tweets').map((e) => e.select);

  test('一覧の問い合わせは users.avatar_url（base64）も image_data も引かない', async () => {
    for (const path of ['/tweets', '/tweets?mine=1', '/tweets?roles=admin,secretary', '/tweets?order=recent&limit=3']) {
      await get(path);
      for (const e of mockFake.log) {
        if (isAvatarWarm(e)) continue;
        expect(e.select).not.toContain('avatar_url');
        expect(e.select).not.toContain('image_data');
        expect(e.select).not.toContain('*');
      }
    }
    await get('/tweets');
    expect(tweetSelects().sort()).toEqual([
      'id',
      'id,user_id,body,expires_at,is_pinned,created_at,edited_at,mentioned_user_ids,reaction_count,comment_count,users!user_id(id,full_name,role)',
    ]);
  });

  test('アバターは参照キャッシュから入れる（users の問い合わせは 10 分に 1 回・2 回目は出さない）', async () => {
    const first = await get('/tweets');
    expect(mockFake.log.filter(isAvatarWarm).map(signature)).toEqual(['users select(id,avatar_url) | not.is(avatar_url,null)']);
    const second = await get('/tweets');
    expect(mockFake.log.filter(isAvatarWarm)).toEqual([]);
    expect(second.body).toEqual(first.body);
    expect(first.body.find((t) => t.id === 't-new').users.avatar_url).toBe(REF_EDITOR);
  });

  test('アバター参照が引けなくても一覧は返す（アバターなし＝イニシャル表示）', async () => {
    mockFake.failWhen = (e) => (isAvatarWarm(e) ? { message: 'avatar boom' } : null);
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const r = await get('/tweets');
    warn.mockRestore();
    expect(r.status).toBe(200);
    expect(ids(r)).toHaveLength(8);
    expect(r.body.filter((t) => t.users).every((t) => t.users.avatar_url === null)).toBe(true);
  });

  test('直列の往復の段数（段の数え方は tests/helpers/postgrest-fake.js）', async () => {
    const depthOf = async (path) => { await get(path); return mockFake.depth(); };
    const depths = {
      // アバター参照が冷えている 1 回目でも段は増えない（集計と同時に引く）
      通常: await depthOf('/tweets'),                              // 一覧 → 集計
      ホームのカード: await depthOf('/tweets?order=recent&limit=3'),
      roles: await depthOf('/tweets?roles=admin,secretary'),       // [user_roles ∥ users] → 一覧 → 集計
      mine: await depthOf('/tweets?mine=1'),                       // [返信 ∥ 自分の投稿] → 返信先 → 集計
      mineとroles: await depthOf('/tweets?mine=1&roles=director'),
    };
    mockFake.tables.tweets = [];
    depths['0件'] = await depthOf('/tweets');
    // 直す前: 通常 2 / ホームのカード 2 / roles 4 / mine 3 / mineとroles 5 / 0件 1
    expect(depths).toEqual({ 通常: 2, ホームのカード: 2, roles: 3, mine: 3, mineとroles: 4, '0件': 1 });
  });
});
