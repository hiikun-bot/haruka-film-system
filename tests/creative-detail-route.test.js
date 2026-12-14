// GET /creatives/:id（クリエイティブ詳細）の特性テスト。
// 速度改善（DB への問い合わせを並べる・重複をなくす）の前後で、返す内容が 1 文字も変わらないことを確かめる。
//   - 応答（ステータスと JSON 全体・キーの並び順まで）は tests/golden/creative-detail.responses.json と突き合わせる。
//     この正解データは速度改善の前のコードで作ったもの（作り直すときは UPDATE_GOLDEN=1）。
//   - 問い合わせの中身と「直列の DB 往復の段数」は tests/golden/creative-detail.queries.json と、下の段数の検査で確かめる。
// supabase は tests/helpers/wave-fake-supabase.js（列の切り出し・埋め込み・段数の記録つきの偽 DB）。
// auth.js・utils/roles.js は本物を通す（ロール・権限のキャッシュも本番と同じ動き）。
delete process.env.GOOGLE_SERVICE_ACCOUNT_KEY;
process.env.SUPER_ADMIN_EMAILS = 'boss@example.test';

jest.mock('../supabase', () => require('./helpers/wave-fake-supabase').client);

const fake = require('./helpers/wave-fake-supabase');
const { baseSeed, buildApp, listen, clearServerCaches } = require('./helpers/creative-detail-seed');
const { createGolden } = require('./helpers/golden');

const goldenResponses = createGolden('creative-detail.responses.json');
const goldenQueries = createGolden('creative-detail.queries.json');

let server; let base;
beforeAll(async () => {
  ({ server, base } = await listen(buildApp(fake)));
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterAll(() => {
  goldenResponses.save();
  goldenQueries.save();
  console.warn.mockRestore();
  console.error.mockRestore();
  if (server) server.close();
});

// ── 元データ ──
const cr = (id, over = {}) => ({
  id, file_name: `ファイル_${id}`, status: 'Dチェック', status_code: null, project_id: 'p-video', cycle_id: null, team_id: null,
  category_id: null, creative_type: '動画', revision_count: 0, wcheck_required: null, wcheck_requested_by: null,
  wcheck_requested_at: null, wcheck_comment: null, delivered_at: null, force_delivered: false,
  draft_deadline: '2026-12-20', final_deadline: '2026-12-25', note: null, material_folder_url: null,
  ball_holder_id: null, updated_at: '2026-12-10T01:00:00+00:00', ...over,
});
const asn = (id, creative_id, user_id, role, rank_applied = 'B') => ({ id, creative_id, user_id, role, rank_applied });
const tr = (id, creative_id, to_status, changed_at) => ({ id, creative_id, from_status: 'Dチェック', to_status, changed_at });

function seedAll() {
  fake.seed({
    ...baseSeed(),
    creatives: [
      // ふつうの動画（案件に担当 D/P・サブ D/P あり・チーム A・編集者 1 人）
      cr('c-video', { cycle_id: 'cy-1', team_id: 't-a', note: 'メモ' }),
      // 案件に D/P なし → 編集者の users.team_id（チーム A）のリーダーがボールを持つ
      cr('c-team-fallback', { project_id: 'p-nodir', team_id: 't-b', status: 'Dチェック', creative_type: '静止画' }),
      // 案件に D/P なし・担当は team_id の無いデザイナー → team_members 経由（チーム B）のリーダー
      cr('c-member-fallback', { project_id: 'p-nodir', status: 'Dチェック', creative_type: '静止画' }),
      // LP（工程テンプレあり・status_code 未設定 → 先頭の工程で埋める）・D 担当 1 人・P 担当 2 人
      cr('c-lp', { project_id: 'p-lp', status: 'Pチェック', creative_type: 'LP' }),
      // HP（工程テンプレ未登録 → 空）・担当なし
      cr('c-hp', { project_id: 'p-hp', status: '未着手', status_code: 'x', creative_type: 'HP' }),
      // 案件は動画だが、このクリエイティブだけ静止画（カテゴリ個別指定）・Wチェックは個別に不要と指定・Wチェック担当 2 人
      cr('c-image-override', {
        team_id: 't-b', category_id: 'cat-image', status: 'Wチェック', wcheck_required: false, revision_count: 1,
        wcheck_requested_by: 'u-ed', wcheck_requested_at: '2026-12-09T03:00:00+00:00', wcheck_comment: '確認お願いします',
      }),
      // 納品済み（修正 3 回＝社内 2・クライアント 1）
      cr('c-delivered', { team_id: 't-b', status: '納品', delivered_at: '2026-12-01T00:00:00+00:00', revision_count: 3 }),
      // 遷移ログが足りない（修正 5 回なのにログは 1 件）→ 内訳は出さない
      cr('c-mismatch', { status: 'Dチェック後修正', revision_count: 5 }),
      // 案件なし・担当なし
      cr('c-noproject', { project_id: null, status: '未着手' }),
      // 案件の D の氏名が空・クライアントもカテゴリも無い案件・サブ D に存在しない人が混ざる
      cr('c-noname-dir', { project_id: 'p-bare', team_id: 't-c', status: 'クライアントチェック中' }),
      // 案件の指定で Wチェック必須（静止画の案件）・担当なし
      cr('c-wcheck-proj', { project_id: 'p-nodir', status: '未着手', creative_type: '静止画' }),
      // 担当行の人が消えている（users が null）＋ 氏名が空の D 担当 → 編集者のチームのリーダーを引く
      cr('c-ghost', { project_id: 'p-nodir', team_id: 't-a', status: 'Dチェック' }),
      // 制作担当が 2 行（先頭の人で判定する）・ボール表に無いステータス
      cr('c-two-workers', { project_id: 'p-nodir', status: 'なぞの状態' }),
      // 保留（編集者がボールを持つ）
      cr('c-hold', { team_id: 't-c', status: '保留', force_delivered: true }),
      // 静止画の案件。Wチェックの要否は案件でも個別でも決めていない → カテゴリの初期値（必須）
      cr('c-image-default', { project_id: 'p-image', status: 'Wチェック', creative_type: '静止画' }),
      // 案件に D なし・編集者は 2 チームに所属（users.team_id なし）→ 先に返ってきたチームのリーダー
      cr('c-multi-team', { project_id: 'p-nodir', status: 'Dチェック' }),
    ],
    creative_assignments: [
      asn('a-1', 'c-video', 'u-ed', 'editor'),
      asn('a-2', 'c-team-fallback', 'u-ed', 'editor', 'A'),
      asn('a-3', 'c-member-fallback', 'u-des', 'designer', 'C'),
      asn('a-4', 'c-lp', 'u-des', 'designer'),
      asn('a-5', 'c-lp', 'u-dir', 'director'),
      asn('a-6', 'c-lp', 'u-prod', 'producer'),
      asn('a-7', 'c-lp', 'u-pd', 'producer'),
      asn('a-8', 'c-image-override', 'u-ed', 'editor'),
      asn('a-9', 'c-image-override', 'u-wc', 'wcheck'),
      asn('a-10', 'c-image-override', 'u-ed2', 'wcheck'),
      asn('a-11', 'c-delivered', 'u-ed', 'editor'),
      asn('a-12', 'c-delivered', 'u-dir', 'director'),
      asn('a-13', 'c-mismatch', 'u-ed2', 'editor'),
      asn('a-14', 'c-noname-dir', 'u-ed', 'editor'),
      asn('a-15', 'c-ghost', null, 'wcheck'),
      asn('a-16', 'c-ghost', 'u-noname', 'director'),
      asn('a-17', 'c-ghost', 'u-ed', 'director_as_editor'),
      asn('a-18', 'c-two-workers', 'u-ed2', 'editor'),
      asn('a-19', 'c-two-workers', 'u-des', 'designer'),
      asn('a-20', 'c-hold', 'u-wc', 'editor'),
      asn('a-21', 'c-hold', 'u-dir2', 'producer'),
      asn('a-22', 'c-image-default', 'u-des', 'designer'),
      asn('a-23', 'c-multi-team', 'u-wc', 'editor'),
    ],
    creative_status_transitions: [
      tr('tr-1', 'c-delivered', 'Dチェック後修正', '2026-11-20T00:00:00+00:00'),
      tr('tr-2', 'c-delivered', 'Dチェック', '2026-11-21T00:00:00+00:00'),
      tr('tr-3', 'c-delivered', 'Dチェック後修正', '2026-11-22T00:00:00+00:00'),
      tr('tr-4', 'c-delivered', 'クライアントチェック後修正', '2026-11-25T00:00:00+00:00'),
      tr('tr-5', 'c-delivered', '納品', '2026-12-01T00:00:00+00:00'),
      tr('tr-6', 'c-mismatch', 'Dチェック後修正', '2026-12-05T00:00:00+00:00'),
      tr('tr-7', 'c-image-override', 'Wチェック後修正', '2026-12-08T00:00:00+00:00'),
    ],
  });
}

beforeEach(() => {
  seedAll();
  fake.clearFailures();
  fake.clearProblems();
  clearServerCaches();
});
afterEach(() => {
  // 偽 DB が対応していない使い方をされていたら、結果は当てにならないので落とす
  expect(fake.problems()).toEqual([]);
});

async function get(path, viewer, headers = {}) {
  const res = await fetch(`${base}${path}`, { headers: { ...(viewer ? { 'x-test-user': viewer } : {}), ...headers } });
  const text = await res.text();
  let body;
  try { body = JSON.parse(text); } catch (_) { body = text; }
  return { status: res.status, body };
}

// 1 回のリクエストを測る。
//   cold: false（既定）… 先に同じリクエストを 1 回流して、ロール・権限・アバター等のキャッシュが温まった状態で測る（ふだんの状態）
//   cold: true        … キャッシュが空の状態で測る（サーバー再起動の直後）
//   failures          … 測るリクエストにだけ効かせる失敗の注入
async function measure(path, viewer, { headers, cold = false, failures = [] } = {}) {
  if (!cold) await get(path, viewer, headers);
  fake.resetLog();
  failures.forEach(f => fake.failOn(f));
  const r = await get(path, viewer, headers);
  return { ...r, stages: fake.stages(), waves: fake.byWave() };
}

// 2 つの JSON の違い（どのキーがどう変わったか）。正解データを小さく・読みやすくするために使う
function diffJson(a, b, path = '') {
  if (JSON.stringify(a) === JSON.stringify(b)) return {};
  const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
  if (isObj(a) && isObj(b)) {
    const out = {};
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (!(k in b)) out[`${path}${k}`] = '(キーなし)';
      else if (!(k in a)) out[`${path}${k}`] = { '(追加)': b[k] };
      else Object.assign(out, diffJson(a[k], b[k], `${path}${k}.`));
    }
    if (!Object.keys(out).length) out[`${path}(キーの並び)`] = Object.keys(b);
    return out;
  }
  return { [path.replace(/\.$/, '')]: b };
}

// 応答と問い合わせを正解データと突き合わせる
function checkGolden(name, r) {
  goldenResponses.check(name, { status: r.status, body: r.body });
  goldenQueries.check(name, { stages: r.stages, waves: r.waves });
}

const ALL_CREATIVES = [
  'c-video', 'c-team-fallback', 'c-member-fallback', 'c-lp', 'c-hp', 'c-image-override',
  'c-delivered', 'c-mismatch', 'c-noproject', 'c-noname-dir', 'c-wcheck-proj',
  'c-ghost', 'c-two-workers', 'c-hold', 'c-image-default', 'c-multi-team',
];

describe('GET /creatives/:id — 応答の全体（管理者で見たとき）', () => {
  test.each(ALL_CREATIVES)('%s', async (id) => {
    const r = await measure(`/creatives/${id}`, 'u-admin');
    expect(r.status).toBe(200);
    checkGolden(`全体/${id}/u-admin`, r);
  });

  test('キャッシュが空（再起動直後）でも同じ内容を返す', async () => {
    for (const id of ALL_CREATIVES) {
      const warm = await measure(`/creatives/${id}`, 'u-admin');
      clearServerCaches();
      const cold = await measure(`/creatives/${id}`, 'u-admin', { cold: true });
      expect(cold.status).toBe(200);
      expect(JSON.stringify(cold.body)).toBe(JSON.stringify(warm.body));
    }
  });

  // perm 用のチームまで読む人（全件を編集できない実効ロール）でも、キャッシュの有無で内容は変わらない
  test.each(['u-ed', 'u-team-dir', 'u-des'])('キャッシュが空（再起動直後）でも同じ内容を返す（%s で見たとき）', async (viewer) => {
    for (const id of ALL_CREATIVES) {
      const warm = await measure(`/creatives/${id}`, viewer);
      clearServerCaches();
      const cold = await measure(`/creatives/${id}`, viewer, { cold: true });
      expect(cold.status).toBe(200);
      expect(JSON.stringify(cold.body)).toBe(JSON.stringify(warm.body));
    }
  });

  // キャッシュの切れ方（全部・本人のロールだけ・権限表だけ）がどうであっても、見る人ごとの内容は変わらない
  const COLD_KINDS = [
    ['全部が空', () => clearServerCaches()],
    ['本人のロールだけ切れている', () => require('../utils/roles').invalidateUserRolesCache()],
    ['権限表だけ切れている', () => require('../utils/roles').invalidatePermissionsCache()],
  ];
  const COLD_VIEWERS = ['u-admin', 'u-sec', 'u-prod', 'u-pd', 'u-dir', 'u-team-dir', 'u-ed', 'u-des', 'u-legacy'];
  test.each(COLD_KINDS)('キャッシュが切れていても同じ内容を返す（%s・9 人それぞれ）', async (_label, makeCold) => {
    for (const viewer of COLD_VIEWERS) {
      for (const id of ['c-video', 'c-team-fallback', 'c-lp', 'c-noproject']) {
        const warm = await measure(`/creatives/${id}`, viewer);
        makeCold();
        const cold = await measure(`/creatives/${id}`, viewer, { cold: true });
        expect(cold.status).toBe(200);
        expect(JSON.stringify(cold.body)).toBe(JSON.stringify(warm.body));
      }
    }
  });
});

describe('GET /creatives/:id — 見る人ごとの出し分け（perm）', () => {
  // perm 以外は誰が見ても同じ。perm は正解データと突き合わせる
  const VIEWERS = ['u-admin', 'u-sec', 'u-prod', 'u-dir', 'u-dir2', 'u-team-dir', 'u-pd', 'u-ed', 'u-ed2', 'u-des', 'u-wc', 'u-sub-d', 'u-sub-p', 'u-legacy'];
  const TARGETS = ['c-video', 'c-delivered', 'c-lp', 'c-image-override', 'c-noproject', 'c-team-fallback'];

  test.each(TARGETS)('%s を 14 人それぞれで開く', async (id) => {
    const admin = await measure(`/creatives/${id}`, 'u-admin');
    const { perm: _adminPerm, ...adminRest } = admin.body;
    const perms = {};
    const stages = {};
    for (const viewer of VIEWERS) {
      const r = await measure(`/creatives/${id}`, viewer);
      expect(r.status).toBe(200);
      const { perm, ...rest } = r.body;
      expect(JSON.stringify(rest)).toBe(JSON.stringify(adminRest));
      // perm は応答の最後のキー（並び順も変えない）
      expect(Object.keys(r.body).pop()).toBe('perm');
      perms[viewer] = perm;
      stages[viewer] = r.stages;
    }
    goldenResponses.check(`perm/${id}`, perms);
    goldenQueries.check(`perm/${id}`, stages);
  });

  test('最高管理者の X-View-As（ロールのプレビュー）で perm が切り替わる。最高管理者でなければ無視', async () => {
    const out = {};
    for (const viewAs of ['editor', 'director', 'producer', 'producer_director', 'secretary', 'nope']) {
      const r = await measure('/creatives/c-video', 'u-boss', { headers: { 'x-view-as': viewAs } });
      expect(r.status).toBe(200);
      out[`u-boss as ${viewAs}`] = r.body.perm;
    }
    // 最高管理者でない管理者・一般メンバーのヘッダは無視される
    for (const viewer of ['u-admin', 'u-prod', 'u-ed']) {
      const r = await measure('/creatives/c-video', viewer, { headers: { 'x-view-as': 'editor' } });
      out[`${viewer} as editor`] = r.body.perm;
    }
    goldenResponses.check('perm/x-view-as', out);
  });
});

describe('GET /creatives/:id — 見つからない・読めないとき', () => {
  test('ログインしていなければ 401（DB は読まない）', async () => {
    const r = await measure('/creatives/c-video', null, { cold: true });
    expect(r.status).toBe(401);
    expect(r.stages).toBe(0);
    goldenResponses.check('401', { status: r.status, body: r.body });
  });

  test('存在しない ID は 404', async () => {
    const r = await measure('/creatives/nope', 'u-ed');
    expect(r.status).toBe(404);
    checkGolden('404', r);
  });

  test('本体の読み出しが失敗したら 500', async () => {
    const r = await measure('/creatives/c-video', 'u-ed', {
      failures: [{ table: 'creatives', message: 'connection reset' }],
    });
    expect(r.status).toBe(500);
    checkGolden('500/本体', r);
  });

  test('projects.wcheck_required 列が無い環境: 列を外して読み直す', async () => {
    const r = await measure('/creatives/c-team-fallback', 'u-ed', {
      failures: [{ table: 'creatives', selectIncludes: 'wcheck_required', message: 'column projects_1.wcheck_required does not exist' }],
    });
    expect(r.status).toBe(200);
    checkGolden('列なし/projects.wcheck_required', r);
  });

  test('読み直しも失敗したら 500', async () => {
    const r = await measure('/creatives/c-video', 'u-ed', {
      failures: [
        { table: 'creatives', selectIncludes: 'wcheck_required', message: 'column projects_1.wcheck_required does not exist' },
        { table: 'creatives', message: 'still broken' },
      ],
    });
    expect(r.status).toBe(500);
    checkGolden('500/読み直し', r);
  });

  // 付随する情報が読めなくても詳細自体は返す（読めなかった所だけ空・null になる）
  const PARTIAL = [
    ['カテゴリが読めない', 'c-lp', 'u-ed', [{ table: 'creative_categories', selectIncludes: 'id, code, name, color', message: 'boom' }]],
    ['カテゴリの wcheck_default 列が無い', 'c-image-default', 'u-ed', [{ table: 'creative_categories', selectIncludes: 'id, code, name, color, wcheck_default', message: 'column creative_categories.wcheck_default does not exist' }]],
    ['カテゴリの読み出しが例外', 'c-lp', 'u-ed', [{ table: 'creative_categories', selectIncludes: 'id, code, name, color', kind: 'throw', message: 'socket hang up' }]],
    ['工程テンプレが読めない', 'c-lp', 'u-ed', [{ table: 'creative_status_templates', message: 'boom' }]],
    ['個別カテゴリ（Wチェック判定用）が読めない', 'c-image-override', 'u-ed', [{ table: 'creative_categories', selectIncludes: 'code, wcheck_default', message: 'boom' }]],
    ['個別カテゴリの wcheck_default 列が無い', 'c-image-override', 'u-ed', [{ table: 'creative_categories', selectIncludes: 'code, wcheck_default', message: 'column creative_categories.wcheck_default does not exist' }]],
    ['自分のチームが読めない', 'c-video', 'u-admin', [{ table: 'teams', selectIncludes: 'id, team_code, team_name', message: 'boom' }]],
    ['自分のチームの読み出しが例外', 'c-video', 'u-admin', [{ table: 'teams', selectIncludes: 'id, team_code, team_name', kind: 'throw', message: 'socket hang up' }]],
    ['サブ D/P の人が読めない', 'c-video', 'u-ed', [{ table: 'users', selectIncludes: 'id, full_name, nickname, role, rank, team_id, is_active', message: 'boom' }]],
    ['クライアントのチームが読めない', 'c-video', 'u-ed', [{ table: 'client_teams', message: 'boom' }]],
    ['ボール判定用の team_members が例外', 'c-team-fallback', 'u-ed', [{ table: 'team_members', kind: 'throw', message: 'socket hang up' }]],
    ['ボール判定用の teams が読めない', 'c-team-fallback', 'u-ed', [{ table: 'teams', selectIncludes: 'team_members(user_id)', message: 'boom' }]],
    ['ボール判定用の teams が例外', 'c-member-fallback', 'u-ed', [{ table: 'teams', selectIncludes: 'team_members(user_id)', kind: 'throw', message: 'socket hang up' }]],
    ['修正回数の遷移ログが読めない', 'c-delivered', 'u-ed', [{ table: 'creative_status_transitions', message: 'boom' }]],
    ['修正回数の遷移ログが例外', 'c-delivered', 'u-ed', [{ table: 'creative_status_transitions', kind: 'throw', message: 'socket hang up' }]],
    // perm 用のチーム（リーダー判定）が読めないときは perm を付けない（画面は今までどおり出し、押したときにサーバーが判定する）
    ['perm 用のチームが読めない', 'c-video', 'u-team-dir', [{ table: 'teams', selectIncludes: 'id, director_id, producer_id', message: 'boom' }]],
    ['perm 用のチームの読み出しが例外', 'c-video', 'u-ed', [{ table: 'teams', selectIncludes: 'id, director_id, producer_id', kind: 'throw', message: 'socket hang up' }]],
  ];
  test.each(PARTIAL)('%s（%s・%s）', async (label, id, viewer, failures) => {
    const ok = await measure(`/creatives/${id}`, viewer);
    const r = await measure(`/creatives/${id}`, viewer, { failures });
    expect(r.status).toBe(200);
    // 失敗なしの応答とどこが違うかを正解データと突き合わせる（違いが出るのは読めなかった所だけ）
    goldenResponses.check(`一部失敗/${label}`, { status: r.status, diff: diffJson(ok.body, r.body) });
    goldenQueries.check(`一部失敗/${label}`, { stages: r.stages, waves: r.waves });
  });

  // 速度改善で出さなくする予定の問い合わせが、いま失敗するとどうなるかの記録。
  //   - 案件の読み直し（サブ D/P の ID）: 同じ行の同じ列を、本体の読み出し（projects の埋め込み）で読み済み
  //   - ボール判定用の team_members / teams: c-video は案件に担当 D がいるので、読んでも結果には使われない
  const SOON_REMOVED = [
    ['案件の読み直し（サブ D/P の ID）が読めない', 'c-video', 'u-ed', [{ table: 'projects', selectIncludes: 'sub_director_ids, sub_producer_ids', message: 'boom' }]],
    ['案件の読み直し（サブ D/P の ID）が例外', 'c-video', 'u-ed', [{ table: 'projects', selectIncludes: 'sub_director_ids, sub_producer_ids', kind: 'throw', message: 'socket hang up' }]],
    ['使われない team_members が読めない', 'c-video', 'u-ed', [{ table: 'team_members', message: 'boom' }]],
    ['使われない team_members が例外', 'c-video', 'u-ed', [{ table: 'team_members', kind: 'throw', message: 'socket hang up' }]],
    ['使われない teams（ボール判定用）が読めない', 'c-video', 'u-ed', [{ table: 'teams', selectIncludes: 'team_members(user_id)', message: 'boom' }]],
    ['使われない teams（ボール判定用）が例外', 'c-video', 'u-ed', [{ table: 'teams', selectIncludes: 'team_members(user_id)', kind: 'throw', message: 'socket hang up' }]],
  ];
  test.each(SOON_REMOVED)('%s（%s・%s）', async (label, id, viewer, failures) => {
    const ok = await measure(`/creatives/${id}`, viewer);
    const r = await measure(`/creatives/${id}`, viewer, { failures });
    expect(r.status).toBe(200);
    goldenResponses.check(`出さなくなる問い合わせ/${label}`, { status: r.status, diff: diffJson(ok.body, r.body) });
    goldenQueries.check(`出さなくなる問い合わせ/${label}`, { stages: r.stages, waves: r.waves });
  });

  test('ロール・権限が読めない（再起動直後に DB エラー）ときも詳細は返す', async () => {
    const out = {};
    for (const [label, failures] of [
      ['user_roles が読めない', [{ table: 'user_roles', message: 'boom' }]],
      ['role_permissions が読めない', [{ table: 'role_permissions', message: 'boom', times: Infinity }]],
      ['user_roles の読み出しが例外', [{ table: 'user_roles', kind: 'throw', message: 'socket hang up' }]],
    ]) {
      clearServerCaches();
      fake.clearFailures();
      const r = await measure('/creatives/c-video', 'u-team-dir', { cold: true, failures });
      expect(r.status).toBe(200);
      out[label] = r.body.perm === undefined ? '(perm なし)' : r.body.perm;
    }
    goldenResponses.check('一部失敗/ロール・権限', out);
  });

  test('アバターの一覧が読めない（再起動直後）ときは avatar_url を null で返す', async () => {
    const r = await measure('/creatives/c-video', 'u-ed', {
      cold: true,
      failures: [{ table: 'users', selectIncludes: 'id, avatar_url', message: 'boom' }],
    });
    expect(r.status).toBe(200);
    clearServerCaches();
    fake.clearFailures();
    const ok = await measure('/creatives/c-video', 'u-ed');
    goldenResponses.check('一部失敗/アバター', { status: r.status, diff: diffJson(ok.body, r.body) });
  });
});

describe('GET /creatives/:id — 途中で返すとき（404 / 500）に、拾われない失敗を残さない', () => {
  // 誰にも受け取られなかった Promise の失敗（unhandledRejection）は、本番ではプロセスごと落ちる原因になる。
  // 「ロールが読めない」と「クリエイティブが無い・読めない」が重なっても、今までどおり 404 / 500 を返すだけであること。
  // 確かめ方: jest（jest-circus）は、テストの実行中に拾われない失敗が起きるとそのテストを落とす。
  //           なので応答を受け取ったあと、後始末が終わるまで少し待つ（settle）だけでよい。
  const settle = () => new Promise((resolve) => { setTimeout(resolve, 30); });

  const ROLE_FAILURES = [
    ['user_roles の読み出しが例外', { table: 'user_roles', kind: 'throw', message: 'socket hang up' }],
    ['user_roles が読めない', { table: 'user_roles', message: 'boom' }],
    ['role_permissions の読み出しが例外', { table: 'role_permissions', kind: 'throw', message: 'socket hang up', times: Infinity }],
  ];
  test.each(ROLE_FAILURES)('存在しない ID ＋ %s → 404 のまま', async (_label, roleFailure) => {
    const r = await measure('/creatives/nope', 'u-ed', { cold: true, failures: [roleFailure] });
    expect(r.status).toBe(404);
    expect(r.body).toEqual({ error: 'このクリエイティブは見つかりません（削除されている可能性があります）' });
    await settle();
  });
  test.each(ROLE_FAILURES)('本体の読み出しが失敗 ＋ %s → 500 のまま', async (_label, roleFailure) => {
    const r = await measure('/creatives/c-video', 'u-ed', {
      cold: true,
      failures: [{ table: 'creatives', message: 'connection reset' }, roleFailure],
    });
    expect(r.status).toBe(500);
    expect(r.body).toEqual({ error: 'connection reset' });
    await settle();
  });
  test.each(ROLE_FAILURES)('ふつうに開く ＋ %s → 200（perm は付かないか、出さない側になる）', async (label, roleFailure) => {
    const r = await measure('/creatives/c-video', 'u-ed', { cold: true, failures: [roleFailure] });
    expect(r.status).toBe(200);
    await settle();
    goldenResponses.check(`一部失敗/ロール・権限（担当の編集者）/${label}`, r.body.perm === undefined ? '(perm なし)' : r.body.perm);
  });

  // キャッシュが空のとき（再起動直後・しばらく操作していなかったあと）に、perm 用のチーム（リーダー判定）が読めない場合。
  //   - 全件を編集できる人: このチームの情報は判定に使わないので、perm は失敗なしのときと同じ
  //   - それ以外の人: perm を付けない
  const PERM_TEAM_ERROR = { table: 'teams', selectIncludes: 'id, director_id, producer_id', message: 'boom', times: Infinity };
  const PERM_TEAM_THROW = { table: 'teams', selectIncludes: 'id, director_id, producer_id', kind: 'throw', message: 'socket hang up', times: Infinity };
  const COLD_PERM_TEAM = [
    ['管理者・読めない', 'u-admin', PERM_TEAM_ERROR],
    ['管理者・例外', 'u-admin', PERM_TEAM_THROW],
    ['プロデューサー・読めない', 'u-prod', PERM_TEAM_ERROR],
    ['プロデューサー・例外', 'u-prod', PERM_TEAM_THROW],
    ['P と D を兼ねる人・例外', 'u-pd', PERM_TEAM_THROW],
    ['チームのリーダー・読めない', 'u-team-dir', PERM_TEAM_ERROR],
    ['チームのリーダー・例外', 'u-team-dir', PERM_TEAM_THROW],
    ['担当の編集者・例外', 'u-ed', PERM_TEAM_THROW],
  ];
  test.each(COLD_PERM_TEAM)('キャッシュが空 ＋ perm 用のチームが読めない（%s）', async (label, viewer, failure) => {
    const ok = await measure('/creatives/c-video', viewer);
    clearServerCaches();
    const r = await measure('/creatives/c-video', viewer, { cold: true, failures: [{ ...failure }] });
    expect(r.status).toBe(200);
    await settle();
    goldenResponses.check(`キャッシュが空/perm 用のチームが読めない/${label}`, { status: r.status, diff: diffJson(ok.body, r.body) });
  });
});

describe('GET /creatives/:id — 直列の DB 往復の段数', () => {
  // 段数 = 「前の結果を待ってから次を問い合わせる」回数。本番は 1 段 ≒ 170ms
  const stagesOf = async (id, viewer, opt) => (await measure(`/creatives/${id}`, viewer, opt)).stages;

  // 右のコメントの「前」は速度改善（第3弾）の前の段数
  test('ふつうの動画（案件に担当 D あり）: 本体 → 付随情報の 2 段', async () => {
    expect(await stagesOf('c-video', 'u-admin')).toBe(2);    // 管理者（perm 用のチームは読まない）。前 3
    expect(await stagesOf('c-video', 'u-ed')).toBe(2);       // 担当の編集者。前 4
    expect(await stagesOf('c-video', 'u-team-dir')).toBe(2); // チームのリーダー。前 4
  });
  test('LP（カテゴリを読んでから工程テンプレを読む）: 3 段のまま', async () => {
    expect(await stagesOf('c-lp', 'u-admin')).toBe(3);       // 前 3
    expect(await stagesOf('c-lp', 'u-des')).toBe(3);         // チーム未設定 → perm 用のチームは読まない。前 3
  });
  test('案件に D がいない（編集者のチームのリーダーを引く: team_members → teams）: 3 段', async () => {
    expect(await stagesOf('c-team-fallback', 'u-ed')).toBe(3);   // 前 4
    expect(await stagesOf('c-member-fallback', 'u-des')).toBe(3); // 前 3
  });
  test('案件なし・担当なし', async () => {
    expect(await stagesOf('c-noproject', 'u-ed2')).toBe(2);  // 前 2
  });
  test('キャッシュが空（再起動直後・しばらく操作していなかったあと）でも 2 段', async () => {
    expect(await stagesOf('c-video', 'u-ed', { cold: true })).toBe(2);    // 前 6（最後にロール → 権限表 → チームを順に読んでいた）
    expect(await stagesOf('c-video', 'u-admin', { cold: true })).toBe(2); // 前 4
  });
  test('キャッシュの一部だけ切れているときも 2 段', async () => {
    const roles = require('../utils/roles');
    await get('/creatives/c-video', 'u-ed');
    roles.invalidateUserRolesCache();
    expect(await stagesOf('c-video', 'u-ed', { cold: true })).toBe(2);    // 本人のロールだけ切れている。前 5
    roles.invalidatePermissionsCache();
    expect(await stagesOf('c-video', 'u-ed', { cold: true })).toBe(2);    // 権限表だけ切れている
  });

  // 読む量を増やしていないことの確認: ふだん（キャッシュが温まっている）は、perm 用のチームを読むのは「全件を編集できない人」だけ
  test('perm 用のチームは、ふだんは要る人のときだけ読む', async () => {
    const permTeamReads = async (viewer, opt) => (await measure('/creatives/c-video', viewer, opt)).waves.flat()
      .filter(q => q.startsWith('teams.select [id, director_id, producer_id]')).length;
    expect(await permTeamReads('u-admin')).toBe(0);
    expect(await permTeamReads('u-prod')).toBe(0);
    expect(await permTeamReads('u-ed')).toBe(1);
    expect(await permTeamReads('u-team-dir')).toBe(1);
    // キャッシュが空のときだけは、権限の結果を待たずに読み始める（全件を編集できる人では結果を使わない）
    clearServerCaches();
    expect(await permTeamReads('u-prod', { cold: true })).toBe(1);
    clearServerCaches();
    expect(await permTeamReads('u-ed', { cold: true })).toBe(1);
  });
});
