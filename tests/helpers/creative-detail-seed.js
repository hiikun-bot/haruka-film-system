// tests/helpers/creative-detail-seed.js
// クリエイティブ詳細まわりの読み取り API の特性テストで共用する、偽 DB の元データとテスト用アプリ。
// ID・名前・メールはすべてダミー（実在のものは書かない）。
'use strict';

const AVATAR_DATA_URL = 'data:image/png;base64,' + 'A'.repeat(64); // base64 のアバター（配信 URL へ置き換わる側）

function users() {
  const u = (id, role, extra = {}) => ({
    id, email: `${id}@example.test`, full_name: `氏名_${id}`, nickname: `呼び名_${id}`, role,
    rank: 'B', team_id: null, workspace_id: null, is_active: true, avatar_url: null, ...extra,
  });
  return [
    u('u-boss', 'admin', { email: 'boss@example.test' }),          // 最高管理者（X-View-As を使える）
    u('u-admin', 'admin'),
    u('u-sec', 'secretary'),
    u('u-prod', 'producer', { avatar_url: AVATAR_DATA_URL }),      // p-video の担当 P
    u('u-dir', 'director', { avatar_url: AVATAR_DATA_URL }),       // p-video の担当 D
    u('u-dir2', 'director'),                                      // t-b のリーダー（案件の担当ではない）
    u('u-pd', 'producer_director'),                               // P と D を兼ねる人（user_roles は 2 行）
    u('u-ed', 'editor', { team_id: 't-a', avatar_url: AVATAR_DATA_URL }),
    u('u-ed2', 'editor'),                                         // どこにも担当していない編集者
    u('u-des', 'designer'),                                       // team_id なし・team_members で t-b に所属
    u('u-wc', 'editor', { avatar_url: 'https://img.example.test/wc.png' }), // data: でない avatar_url はそのまま返る
    u('u-sub-d', 'director'),
    u('u-sub-p', 'producer', { avatar_url: AVATAR_DATA_URL }),
    u('u-team-dir', 'director', { avatar_url: AVATAR_DATA_URL }),  // t-a のリーダー
    u('u-noname', 'director', { full_name: '' }),                  // 氏名が空の D（チーム代表へのフォールバック確認用）
    u('u-legacy', 'editor'),                                      // user_roles に行が無い人（users.role で代替）
  ];
}

function roleTables() {
  const roles = [
    { id: 'r-admin', code: 'admin', sort_order: 10 },
    { id: 'r-sec', code: 'secretary', sort_order: 20 },
    { id: 'r-prod', code: 'producer', sort_order: 30 },
    { id: 'r-dir', code: 'director', sort_order: 40 },
    { id: 'r-ed', code: 'editor', sort_order: 50 },
    { id: 'r-des', code: 'designer', sort_order: 60 },
  ];
  const ur = (user_id, role_id) => ({ id: `ur-${user_id}-${role_id}`, user_id, role_id });
  const user_roles = [
    ur('u-boss', 'r-admin'), ur('u-admin', 'r-admin'), ur('u-sec', 'r-sec'), ur('u-prod', 'r-prod'),
    ur('u-dir', 'r-dir'), ur('u-dir2', 'r-dir'), ur('u-pd', 'r-prod'), ur('u-pd', 'r-dir'),
    ur('u-ed', 'r-ed'), ur('u-ed2', 'r-ed'), ur('u-des', 'r-des'), ur('u-wc', 'r-ed'),
    ur('u-sub-d', 'r-dir'), ur('u-sub-p', 'r-prod'), ur('u-team-dir', 'r-dir'), ur('u-noname', 'r-dir'),
    // u-legacy は行なし
  ];
  // 既定のシードどおり: project.create_edit / project.delete は admin・秘書・P 層だけ
  const role_permissions = [];
  for (const key of ['project.create_edit', 'project.delete']) {
    for (const [code, allowed] of [['admin', true], ['secretary', true], ['producer', true], ['director', false], ['editor', false], ['designer', false]]) {
      role_permissions.push({ id: `rp-${key}-${code}`, role: code, permission_key: key, allowed, role_id: `r-${{ admin: 'admin', secretary: 'sec', producer: 'prod', director: 'dir', editor: 'ed', designer: 'des' }[code]}` });
    }
    // 合成値 producer_director の行は role_id なし（TEXT だけ）
    role_permissions.push({ id: `rp-${key}-pd`, role: 'producer_director', permission_key: key, allowed: true, role_id: null });
  }
  return { roles, user_roles, role_permissions };
}

// 全テスト共通の土台（人・ロール・チーム・クライアント・カテゴリ・案件）
function baseSeed() {
  return {
    users: users(),
    ...roleTables(),
    teams: [
      { id: 't-a', team_code: 'A', team_name: 'Aチーム', team_type: 'video', director_id: 'u-team-dir', producer_id: null },
      { id: 't-b', team_code: 'B', team_name: 'Bチーム', team_type: 'video', director_id: 'u-dir2', producer_id: 'u-prod' },
      { id: 't-c', team_code: 'C', team_name: 'Cチーム', team_type: 'design', director_id: null, producer_id: null },
    ],
    team_members: [
      { id: 'tm-1', team_id: 't-a', user_id: 'u-ed' },
      { id: 'tm-2', team_id: 't-b', user_id: 'u-ed' },
      { id: 'tm-3', team_id: 't-b', user_id: 'u-des' },
      { id: 'tm-4', team_id: 't-c', user_id: 'u-wc' },
      { id: 'tm-5', team_id: 't-b', user_id: 'u-wc' },   // u-wc は 2 チームに所属（users.team_id は無し）
    ],
    clients: [
      { id: 'cl-1', name: 'ダミー商事', client_code: 'DMY', status: 'active', note: null },
      { id: 'cl-2', name: 'サンプル工業', client_code: 'SMP', status: 'active', note: null },
    ],
    client_teams: [
      { id: 'ct-1', client_id: 'cl-1', team_id: 't-a', sort_order: 0 },
      { id: 'ct-2', client_id: 'cl-1', team_id: 't-b', sort_order: 1 },
    ],
    creative_categories: [
      { id: 'cat-video', code: 'video', name: '動画', color: '#3ECFCA', render_kind: 'video', wcheck_default: false, is_active: true, sort_order: 1 },
      { id: 'cat-image', code: 'image', name: '静止画', color: '#F5A623', render_kind: 'image', wcheck_default: true, is_active: true, sort_order: 2 },
      { id: 'cat-lp', code: 'lp', name: 'LP', color: '#7B61FF', render_kind: 'longpage', wcheck_default: false, is_active: true, sort_order: 3 },
      { id: 'cat-hp', code: 'hp', name: 'HP', color: '#999999', render_kind: 'longpage', wcheck_default: null, is_active: true, sort_order: 4 },
    ],
    creative_status_templates: [
      { id: 'tpl-lp-b', category_id: 'cat-lp', name: 'LP 簡易', is_default: false },
      { id: 'tpl-lp-a', category_id: 'cat-lp', name: 'LP 標準', is_default: true },
    ],
    creative_status_template_items: [
      { id: 'ti-1', template_id: 'tpl-lp-a', code: 'design', label: 'デザイン', sort_order: 2, is_milestone: false },
      { id: 'ti-2', template_id: 'tpl-lp-a', code: 'wire', label: 'ワイヤー', sort_order: 1, is_milestone: false },
      { id: 'ti-3', template_id: 'tpl-lp-a', code: 'coding', label: 'コーディング', sort_order: 3, is_milestone: true },
      { id: 'ti-4', template_id: 'tpl-lp-b', code: 'all', label: '一式', sort_order: 1, is_milestone: true },
    ],
    projects: [
      {
        id: 'p-video', name: '動画案件', director_id: 'u-dir', producer_id: 'u-prod', sub_director_ids: ['u-sub-d'], sub_producer_ids: ['u-sub-p'],
        client_id: 'cl-1', regulation_url: 'https://docs.example.test/reg', primary_category_id: 'cat-video', wcheck_required: null, billing_timing: 'delivery',
      },
      {
        id: 'p-nodir', name: 'D/P 未設定の案件', director_id: null, producer_id: null, sub_director_ids: null, sub_producer_ids: null,
        client_id: 'cl-2', regulation_url: null, primary_category_id: 'cat-image', wcheck_required: true, billing_timing: null,
      },
      {
        id: 'p-lp', name: 'LP 案件', director_id: 'u-pd', producer_id: 'u-pd', sub_director_ids: [], sub_producer_ids: [],
        client_id: 'cl-1', regulation_url: null, primary_category_id: 'cat-lp', wcheck_required: false, billing_timing: 'first_draft',
      },
      {
        id: 'p-hp', name: 'HP 案件', director_id: 'u-dir', producer_id: null, sub_director_ids: [], sub_producer_ids: [],
        client_id: 'cl-2', regulation_url: null, primary_category_id: 'cat-hp', wcheck_required: null, billing_timing: null,
      },
      {
        id: 'p-bare', name: 'クライアント・カテゴリなしの案件', director_id: 'u-noname', producer_id: null, sub_director_ids: ['u-sub-d', 'u-gone'], sub_producer_ids: [],
        client_id: null, regulation_url: null, primary_category_id: null, wcheck_required: null, billing_timing: null,
      },
      {
        id: 'p-image', name: '静止画の案件（Wチェックはカテゴリの初期値まかせ）', director_id: 'u-dir', producer_id: 'u-prod', sub_director_ids: [], sub_producer_ids: ['u-sub-p'],
        client_id: 'cl-2', regulation_url: null, primary_category_id: 'cat-image', wcheck_required: null, billing_timing: null,
      },
    ],
    project_cycles: [{ id: 'cy-1', project_id: 'p-video', year: 2026, month: 12 }],
  };
}

// テスト用アプリ。ヘッダ x-test-user（users.id）でログイン中の人を切り替える（本物の auth.js・utils/roles.js を通す）
function buildApp(fake) {
  const express = require('express');
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const id = req.headers['x-test-user'];
    const u = id ? fake.rows('users').find(r => r.id === id) : null;
    if (u) {
      const { id: uid, email, full_name, nickname, role, rank, team_id, workspace_id, is_active } = u;
      req.user = { id: uid, email, full_name, nickname, role, rank, team_id, workspace_id, is_active };
    }
    req.isAuthenticated = () => !!u;
    next();
  });
  app.use('/api', require('../../routes/haruka'));
  return app;
}

async function listen(app) {
  let server;
  await new Promise((r) => { server = app.listen(0, r); });
  return { server, base: `http://127.0.0.1:${server.address().port}/api` };
}

// ロール・権限・アバター・マスタのプロセス内キャッシュを空にする（1 回目の問い合わせ＝冷えた状態を作る）
function clearServerCaches() {
  const rolesUtil = require('../../utils/roles');
  rolesUtil.invalidateRolesCache();
  rolesUtil.invalidatePermissionsCache();
  rolesUtil.invalidateUserRolesCache();
  require('../../utils/avatar-ref').invalidateAvatarRefCache();
  require('../../utils/ttl-cache').invalidateAll();
}

module.exports = { AVATAR_DATA_URL, baseSeed, buildApp, listen, clearServerCaches };
