// GET /api/haruka/contracts/me（ホームの「📝 契約・登録手続き」案内・ADR 035・本人専用）の結合テスト。
// 速度改善（DB への問い合わせの並列化）で、返す内容・問い合わせの中身・エラー時の応答が
// 変わらないことを確かめる。supabase は記録つきの偽物（tests/helpers/recording-supabase.js）。
//   - 応答の JSON: 並列化する前のコードで取った値（下の EXPECTED）と完全一致
//   - 問い合わせ: 並列化する前と同じ中身（下の QUERIES）。変わるのは発行の順序・同時性だけ
//   - 直列の段数: DB 1 往復 ≒ 170ms なので、段数がそのまま応答時間になる
delete process.env.GOOGLE_SERVICE_ACCOUNT_KEY;
process.env.APP_URL = 'https://hfs.example.com';

const mockDb = require('./helpers/recording-supabase').createRecordingSupabase();
jest.mock('../supabase', () => mockDb.client);
// ヘッダ x-test-user でログイン中の人を切り替える（本人専用の API なのでロールは見ない）
jest.mock('../auth', () => {
  const pass = (req, _res, next) => {
    req.user = { id: req.headers['x-test-user'] || 'u-me', role: req.headers['x-test-role'] || 'editor' };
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
// 今 = 2026-12-15 12:00（JST）。依頼 URL の期限切れ判定（token_expired）に効く
const NOW = new Date('2026-12-15T03:00:00.000Z');
let server; let base;
beforeAll(async () => {
  // 時計だけ固定し、タイマーは本物のまま
  jest.useFakeTimers({
    now: NOW,
    doNotFake: ['nextTick', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'queueMicrotask', 'hrtime', 'performance'],
  });
  const app = express(); app.use(express.json());
  app.use('/api/haruka/contracts', require('../routes/contracts'));
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}/api/haruka/contracts`;
});
afterAll(() => { jest.useRealTimers(); return server && server.close(); });

// ---- fixture（select('*') で全部の列が返るので、画面用の整形が読む列を全部持たせる）----
const request = (id, user_id, extra = {}) => ({
  id, user_id, party_code: 'kojin', status: 'open', due_date: '2026-12-31', channel: 'chatwork',
  sent_at: '2026-12-01T01:00:00.000Z', first_viewed_at: null, submitted_at: null, completed_at: null, cancelled_at: null,
  last_reminded_at: null, remind_count: 0, draft_state: null, onboarding_record_id: null,
  requested_by: 'u-admin', requested_at: '2026-12-01T00:00:00.000Z', token_expires_at: '2027-03-01T00:00:00.000Z',
  signer_name: null, message: null, token: `tok-${id}`, send_result: null,
  created_at: '2026-12-01T00:00:00.000Z', updated_at: '2026-12-01T00:00:00.000Z', ...extra,
});
const contract = (id, user_id, extra = {}) => ({
  id, user_id, request_id: null, document_id: 'doc-basic', document_version_id: 'ver-basic-2', party_code: 'kojin',
  status: 'requested', execution_method: 'hfs', contract_date: null, start_date: null, end_date: null,
  auto_renew: true, renew_notice_days: 30, switch_method: null, switch_date: null, predecessor_contract_id: null,
  billing_party_code: null, first_viewed_at: null, viewed_completed_at: null, submitted_at: null, signed_at: null,
  approved_at: null, revision_requested_at: null, revision_reason: null, ended_at: null, end_reason: null,
  expiry_notice_stage: 0, external_pdf_drive_file_id: null, external_pdf_url: null,
  // 一覧（/me）では返さない列。応答に混ざらないことも EXPECTED との完全一致で確かめる
  fill_snapshot: { name: '（本人の入力）' }, storage_note: '保管メモ', note: '管理メモ', external_note: null,
  has_existing_projects: false, existing_projects_party: null, approved_by: null, revision_requested_by: null,
  ended_by: null, created_by: 'u-admin',
  created_at: '2026-12-01T00:00:00.000Z', updated_at: '2026-12-01T00:00:00.000Z', ...extra,
});
const version = (id, document_id, version_no, extra = {}) => ({
  id, document_id, version_no, version_label: `第${version_no}版`, status: 'published', effective_from: '2026-10-01',
  pdf_drive_file_id: null, pdf_file_name: null, pdf_size_bytes: null, pdf_sha256: null, body_sha256: `sha-${id}`,
  fill_fields: [], change_summary: null, requires_reconsent: false, published_at: '2026-10-01T00:00:00.000Z',
  published_by: 'u-admin', supersedes_version_id: null, created_by: 'u-admin',
  created_at: '2026-09-30T00:00:00.000Z', updated_at: '2026-10-01T00:00:00.000Z',
  body_markdown: '（本文。一覧では読まない列）', ...extra,
});

function seed() {
  mockDb.tables = {
    billing_parties: [
      { code: 'houjin', display_name: '株式会社サンプル', legal_name: '株式会社サンプル', sort_order: 2, is_active: true },
      { code: 'kojin', display_name: 'サンプル個人事業', legal_name: 'サンプル個人事業', sort_order: 1, is_active: true },
    ],
    contract_documents: [
      { id: 'doc-basic', doc_type: 'basic_agreement', title: '業務委託基本契約書', party_code: 'kojin', sort_order: 1 },
      { id: 'doc-rules', doc_type: 'rules_confirmation', title: 'ルール確認書', party_code: 'houjin', sort_order: 2 },
    ],
    contract_document_versions: [
      version('ver-basic-1', 'doc-basic', 1, { status: 'superseded' }),
      version('ver-basic-2', 'doc-basic', 2, { pdf_drive_file_id: 'drive-file-dummy', pdf_file_name: 'basic-v2.pdf', pdf_size_bytes: 1234, pdf_sha256: 'pdfsha-dummy', supersedes_version_id: 'ver-basic-1' }),
      version('ver-rules-1', 'doc-rules', 1),
    ],
    contract_requests: [
      // u-me: 依頼 2 件（新しい順に返る）。r-1 は入力途中、r-2 は完了済みで URL の期限切れ
      request('r-1', 'u-me', { draft_state: { step: 2 }, first_viewed_at: '2026-12-02T03:00:00.000Z', message: 'ご確認ください' }),
      request('r-2', 'u-me', { status: 'completed', requested_at: '2026-10-01T00:00:00.000Z', completed_at: '2026-10-05T00:00:00.000Z', token_expires_at: '2026-10-30T00:00:00.000Z', signer_name: '見本 太郎', send_result: { ok: true } }),
      request('r-3', 'u-rev', { requested_at: '2026-12-03T00:00:00.000Z' }),
      request('r-4', 'u-req', { requested_at: '2026-12-04T00:00:00.000Z' }),
      request('r-9', 'u-other', { requested_at: '2026-12-05T00:00:00.000Z' }),
    ],
    member_contracts: [
      // u-me: 依頼中（入力途中）・有効・再同意待ち
      contract('c-1', 'u-me', { request_id: 'r-1', created_at: '2026-12-01T00:00:00.000Z' }),
      contract('c-2', 'u-me', { request_id: 'r-2', status: 'active', document_version_id: 'ver-basic-1', contract_date: '2026-10-05', start_date: '2026-10-05', end_date: '2027-10-04', signed_at: '2026-10-04T05:00:00.000Z', approved_at: '2026-10-05T00:00:00.000Z', created_at: '2026-10-01T00:00:00.000Z' }),
      contract('c-3', 'u-me', { status: 'reconsent_required', document_id: 'doc-rules', document_version_id: 'ver-rules-1', party_code: 'houjin', execution_method: 'paper', external_pdf_drive_file_id: 'drive-ext-dummy', external_pdf_url: 'https://example.com/ext.pdf', created_at: '2026-11-01T00:00:00.000Z' }),
      // u-rev: 修正依頼あり（＋別の依頼中）
      contract('c-4', 'u-rev', { request_id: 'r-3', status: 'revision_requested', revision_requested_at: '2026-12-10T00:00:00.000Z', revision_reason: '氏名の表記', created_at: '2026-12-03T00:00:00.000Z' }),
      contract('c-5', 'u-rev', { request_id: 'r-3', document_id: 'doc-rules', document_version_id: 'ver-rules-1', party_code: 'houjin', created_at: '2026-12-03T01:00:00.000Z' }),
      // u-req: 依頼中のみ。版・書類・契約主体がマスタに無い（消えた）ものも落ちないこと
      contract('c-6', 'u-req', { request_id: 'r-4', document_id: 'doc-gone', document_version_id: 'ver-gone', party_code: 'gone', created_at: '2026-12-04T00:00:00.000Z' }),
      contract('c-9', 'u-other', { request_id: 'r-9', created_at: '2026-12-05T00:00:00.000Z' }),
    ],
  };
}

let errorSpy;
beforeEach(() => {
  seed(); mockDb.failWhen(null); mockDb.maxRows = null; mockDb.reset();
  errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  errorSpy.mockRestore();
  expect(mockDb.mockErrors).toEqual([]);
});

const get = async (userId, query = '', headers = {}) => {
  mockDb.reset();
  const r = await fetch(`${base}/me${query}`, { headers: { 'x-test-user': userId, ...headers } });
  return { status: r.status, body: await r.json() };
};

// ---- 問い合わせの中身（並列化する前のコードと同じ）----
const VERSION_COLS = 'id,document_id,version_no,version_label,status,effective_from,pdf_drive_file_id,pdf_file_name,pdf_size_bytes,pdf_sha256,body_sha256,fill_fields,change_summary,requires_reconsent,published_at,published_by,supersedes_version_id,created_by,created_at,updated_at';
const Q = {
  requests: (uid) => `contract_requests: select(*) eq("user_id","${uid}") order("requested_at",{"ascending":false})`,
  contracts: (uid) => `member_contracts: select(*) eq("user_id","${uid}") order("created_at",{"ascending":false})`,
  parties: 'billing_parties: select(*) order("sort_order",{})',
  documents: 'contract_documents: select(*) order("sort_order",{})',
  versions: `contract_document_versions: select(${VERSION_COLS}) order("version_no",{"ascending":false})`,
};
const queriesOf = (uid) => [Q.requests(uid), Q.contracts(uid), Q.parties, Q.documents, Q.versions].sort();

// ---- 応答の JSON（並列化する前のコードで取ったもの）----
//   u-me : 依頼 2 件（入力途中／完了済みで URL 期限切れ）＋ 契約 3 件（依頼中・有効・再同意待ち）
//   u-rev: 修正依頼あり → 案内は「修正」が最優先
//   u-req: 依頼中のみ。書類・版・契約主体がマスタに無い契約でも落ちない
//   u-none: 依頼も契約も無い
const EXPECTED = {
  'u-me': {
    requests: [
      {
        id: 'r-1', user_id: 'u-me', party_code: 'kojin', status: 'open', due_date: '2026-12-31', channel: 'chatwork', sent_at: '2026-12-01T01:00:00.000Z',
        first_viewed_at: '2026-12-02T03:00:00.000Z', submitted_at: null, completed_at: null, cancelled_at: null, last_reminded_at: null, remind_count: 0,
        has_draft: true, onboarding_record_id: null, requested_by: 'u-admin', requested_at: '2026-12-01T00:00:00.000Z',
        token_expires_at: '2027-03-01T00:00:00.000Z', token_expired: false, draft_state: { step: 2 }, signer_name: null, message: 'ご確認ください',
        url: 'https://hfs.example.com/haruka.html?contract_req=tok-r-1', token: 'tok-r-1', send_result: null,
      },
      {
        id: 'r-2', user_id: 'u-me', party_code: 'kojin', status: 'completed', due_date: '2026-12-31', channel: 'chatwork',
        sent_at: '2026-12-01T01:00:00.000Z', first_viewed_at: null, submitted_at: null, completed_at: '2026-10-05T00:00:00.000Z', cancelled_at: null,
        last_reminded_at: null, remind_count: 0, has_draft: false, onboarding_record_id: null, requested_by: 'u-admin',
        requested_at: '2026-10-01T00:00:00.000Z', token_expires_at: '2026-10-30T00:00:00.000Z', token_expired: true, draft_state: null, signer_name: '見本 太郎',
        message: null, url: 'https://hfs.example.com/haruka.html?contract_req=tok-r-2', token: 'tok-r-2', send_result: { ok: true },
      },
    ],
    contracts: [
      {
        id: 'c-1', user_id: 'u-me', request_id: 'r-1', document_id: 'doc-basic', document_version_id: 'ver-basic-2', party_code: 'kojin',
        party_name: 'サンプル個人事業', document: { id: 'doc-basic', doc_type: 'basic_agreement', title: '業務委託基本契約書', party_code: 'kojin' },
        version: { id: 'ver-basic-2', version_no: 2, version_label: '第2版', effective_from: '2026-10-01', status: 'published', pdf_sha256: 'pdfsha-dummy', has_pdf: true },
        status: 'requested', member_status_label: '入力中', execution_method: 'hfs', contract_date: null, start_date: null, end_date: null, auto_renew: true,
        renew_notice_days: 30, switch_method: null, switch_date: null, predecessor_contract_id: null, billing_party_code: null, first_viewed_at: null,
        viewed_completed_at: null, submitted_at: null, signed_at: null, approved_at: null, revision_requested_at: null, revision_reason: null, ended_at: null,
        end_reason: null, expiry_notice_stage: 0, has_external_pdf: false, external_pdf_url: null, created_at: '2026-12-01T00:00:00.000Z',
        updated_at: '2026-12-01T00:00:00.000Z',
      },
      {
        id: 'c-3', user_id: 'u-me', request_id: null, document_id: 'doc-rules', document_version_id: 'ver-rules-1', party_code: 'houjin',
        party_name: '株式会社サンプル', document: { id: 'doc-rules', doc_type: 'rules_confirmation', title: 'ルール確認書', party_code: 'houjin' },
        version: { id: 'ver-rules-1', version_no: 1, version_label: '第1版', effective_from: '2026-10-01', status: 'published', pdf_sha256: null, has_pdf: false },
        status: 'reconsent_required', member_status_label: '再同意が必要', execution_method: 'paper', contract_date: null, start_date: null, end_date: null,
        auto_renew: true, renew_notice_days: 30, switch_method: null, switch_date: null, predecessor_contract_id: null, billing_party_code: null,
        first_viewed_at: null, viewed_completed_at: null, submitted_at: null, signed_at: null, approved_at: null, revision_requested_at: null,
        revision_reason: null, ended_at: null, end_reason: null, expiry_notice_stage: 0, has_external_pdf: true,
        external_pdf_url: 'https://example.com/ext.pdf', created_at: '2026-11-01T00:00:00.000Z', updated_at: '2026-12-01T00:00:00.000Z',
      },
      {
        id: 'c-2', user_id: 'u-me', request_id: 'r-2', document_id: 'doc-basic', document_version_id: 'ver-basic-1', party_code: 'kojin',
        party_name: 'サンプル個人事業', document: { id: 'doc-basic', doc_type: 'basic_agreement', title: '業務委託基本契約書', party_code: 'kojin' },
        version: { id: 'ver-basic-1', version_no: 1, version_label: '第1版', effective_from: '2026-10-01', status: 'superseded', pdf_sha256: null, has_pdf: false },
        status: 'active', member_status_label: '契約手続き完了', execution_method: 'hfs', contract_date: '2026-10-05', start_date: '2026-10-05',
        end_date: '2027-10-04', auto_renew: true, renew_notice_days: 30, switch_method: null, switch_date: null, predecessor_contract_id: null,
        billing_party_code: null, first_viewed_at: null, viewed_completed_at: null, submitted_at: null, signed_at: '2026-10-04T05:00:00.000Z',
        approved_at: '2026-10-05T00:00:00.000Z', revision_requested_at: null, revision_reason: null, ended_at: null, end_reason: null, expiry_notice_stage: 0,
        has_external_pdf: false, external_pdf_url: null, created_at: '2026-10-01T00:00:00.000Z', updated_at: '2026-12-01T00:00:00.000Z',
      },
    ],
    pending_count: 2,
    banner: { kind: 'reconsent', request_id: 'r-1' },
  },
  'u-rev': {
    requests: [
      {
        id: 'r-3', user_id: 'u-rev', party_code: 'kojin', status: 'open', due_date: '2026-12-31', channel: 'chatwork', sent_at: '2026-12-01T01:00:00.000Z',
        first_viewed_at: null, submitted_at: null, completed_at: null, cancelled_at: null, last_reminded_at: null, remind_count: 0, has_draft: false,
        onboarding_record_id: null, requested_by: 'u-admin', requested_at: '2026-12-03T00:00:00.000Z', token_expires_at: '2027-03-01T00:00:00.000Z',
        token_expired: false, draft_state: null, signer_name: null, message: null, url: 'https://hfs.example.com/haruka.html?contract_req=tok-r-3',
        token: 'tok-r-3', send_result: null,
      },
    ],
    contracts: [
      {
        id: 'c-5', user_id: 'u-rev', request_id: 'r-3', document_id: 'doc-rules', document_version_id: 'ver-rules-1', party_code: 'houjin',
        party_name: '株式会社サンプル', document: { id: 'doc-rules', doc_type: 'rules_confirmation', title: 'ルール確認書', party_code: 'houjin' },
        version: { id: 'ver-rules-1', version_no: 1, version_label: '第1版', effective_from: '2026-10-01', status: 'published', pdf_sha256: null, has_pdf: false },
        status: 'requested', member_status_label: '未着手', execution_method: 'hfs', contract_date: null, start_date: null, end_date: null, auto_renew: true,
        renew_notice_days: 30, switch_method: null, switch_date: null, predecessor_contract_id: null, billing_party_code: null, first_viewed_at: null,
        viewed_completed_at: null, submitted_at: null, signed_at: null, approved_at: null, revision_requested_at: null, revision_reason: null, ended_at: null,
        end_reason: null, expiry_notice_stage: 0, has_external_pdf: false, external_pdf_url: null, created_at: '2026-12-03T01:00:00.000Z',
        updated_at: '2026-12-01T00:00:00.000Z',
      },
      {
        id: 'c-4', user_id: 'u-rev', request_id: 'r-3', document_id: 'doc-basic', document_version_id: 'ver-basic-2', party_code: 'kojin',
        party_name: 'サンプル個人事業', document: { id: 'doc-basic', doc_type: 'basic_agreement', title: '業務委託基本契約書', party_code: 'kojin' },
        version: { id: 'ver-basic-2', version_no: 2, version_label: '第2版', effective_from: '2026-10-01', status: 'published', pdf_sha256: 'pdfsha-dummy', has_pdf: true },
        status: 'revision_requested', member_status_label: '修正依頼あり', execution_method: 'hfs', contract_date: null, start_date: null, end_date: null,
        auto_renew: true, renew_notice_days: 30, switch_method: null, switch_date: null, predecessor_contract_id: null, billing_party_code: null,
        first_viewed_at: null, viewed_completed_at: null, submitted_at: null, signed_at: null, approved_at: null,
        revision_requested_at: '2026-12-10T00:00:00.000Z', revision_reason: '氏名の表記', ended_at: null, end_reason: null, expiry_notice_stage: 0,
        has_external_pdf: false, external_pdf_url: null, created_at: '2026-12-03T00:00:00.000Z', updated_at: '2026-12-01T00:00:00.000Z',
      },
    ],
    pending_count: 2,
    banner: { kind: 'revision', request_id: 'r-3' },
  },
  'u-req': {
    requests: [
      {
        id: 'r-4', user_id: 'u-req', party_code: 'kojin', status: 'open', due_date: '2026-12-31', channel: 'chatwork', sent_at: '2026-12-01T01:00:00.000Z',
        first_viewed_at: null, submitted_at: null, completed_at: null, cancelled_at: null, last_reminded_at: null, remind_count: 0, has_draft: false,
        onboarding_record_id: null, requested_by: 'u-admin', requested_at: '2026-12-04T00:00:00.000Z', token_expires_at: '2027-03-01T00:00:00.000Z',
        token_expired: false, draft_state: null, signer_name: null, message: null, url: 'https://hfs.example.com/haruka.html?contract_req=tok-r-4',
        token: 'tok-r-4', send_result: null,
      },
    ],
    contracts: [
      {
        id: 'c-6', user_id: 'u-req', request_id: 'r-4', document_id: 'doc-gone', document_version_id: 'ver-gone', party_code: 'gone', party_name: 'gone',
        document: null, version: null, status: 'requested', member_status_label: '未着手', execution_method: 'hfs', contract_date: null, start_date: null,
        end_date: null, auto_renew: true, renew_notice_days: 30, switch_method: null, switch_date: null, predecessor_contract_id: null,
        billing_party_code: null, first_viewed_at: null, viewed_completed_at: null, submitted_at: null, signed_at: null, approved_at: null,
        revision_requested_at: null, revision_reason: null, ended_at: null, end_reason: null, expiry_notice_stage: 0, has_external_pdf: false,
        external_pdf_url: null, created_at: '2026-12-04T00:00:00.000Z', updated_at: '2026-12-01T00:00:00.000Z',
      },
    ],
    pending_count: 1,
    banner: { kind: 'requested', request_id: 'r-4' },
  },
  'u-none': {
    requests: [],
    contracts: [],
    pending_count: 0,
    banner: null,
  },
};

// 直列の段数（DB 1 往復 ≒ 170ms × 段数）。どの人も同じ 5 本
//   並列化の前: 2（本人の 2 表 → マスタ 3 表。同じテストを並列化する前のコードで動かして確かめた値）
const STAGES_BEFORE = 2;
const STAGES = 1;

const USERS = ['u-me', 'u-rev', 'u-req', 'u-none'];

describe('GET /contracts/me: 返す内容と問い合わせは並列化の前後で同じ', () => {
  test.each(USERS)('%s: 応答の JSON が一致する（キーの並びも）', async (uid) => {
    const r = await get(uid);
    expect(r.status).toBe(200);
    expect(r.body).toEqual(EXPECTED[uid]);
    expect(JSON.stringify(r.body)).toBe(JSON.stringify(EXPECTED[uid]));
  });
  test.each(USERS)('%s: 問い合わせの中身が一致する（順序は問わない）', async (uid) => {
    await get(uid);
    expect(mockDb.signatures()).toEqual(queriesOf(uid));
  });
  test('本人専用: ほかの人の ID をクエリやヘッダーで渡しても、ログイン中の人の分だけ返す', async () => {
    const r = await get('u-me', '?user_id=u-other&uid=u-other', { 'x-view-as': 'admin', 'x-test-role': 'admin' });
    expect(r.body).toEqual(EXPECTED['u-me']);
    expect(mockDb.signatures()).toEqual(queriesOf('u-me'));
    expect(JSON.stringify(r.body)).not.toContain('u-other');
  });
});

describe('GET /contracts/me: 直列の段数', () => {
  test.each(USERS)('%s', async (uid) => {
    await get(uid);
    expect(mockDb.stageCount()).toBe(STAGES);
    expect(STAGES).toBeLessThan(STAGES_BEFORE);
  });
});

// ---- エラー時の応答 ----
const TABLE_OF = { requests: 'contract_requests', contracts: 'member_contracts', parties: 'billing_parties', documents: 'contract_documents', versions: 'contract_document_versions' };
const kindOf = (q) => Object.keys(TABLE_OF).find(k => TABLE_OF[k] === q.table) || 'other';
const failing = (...kinds) => mockDb.failWhen(q => (kinds.includes(kindOf(q)) ? { message: `E-${kindOf(q)}` } : null));
const MIGRATION_HINT = '契約管理テーブルが未作成です。migrations/2026-09-07_contracts.sql を適用してください';

describe('GET /contracts/me: DB エラー時の応答（従来どおり）', () => {
  test.each(Object.keys(TABLE_OF))('%s が失敗 → 500「表の名前: エラー文言」', async (kind) => {
    failing(kind);
    const r = await get('u-me');
    expect(r.status).toBe(500);
    expect(r.body).toEqual({ error: `${TABLE_OF[kind]}: E-${kind}` });
    expect(errorSpy).toHaveBeenCalledTimes(1);
  });
  test.each(Object.keys(TABLE_OF))('%s の表がまだ無い → 503 と migration の案内', async (kind) => {
    mockDb.failWhen(q => (kindOf(q) === kind
      ? { code: 'PGRST205', message: `Could not find the table 'public.${TABLE_OF[kind]}' in the schema cache` } : null));
    const r = await get('u-me');
    expect(r.status).toBe(503);
    expect(r.body).toEqual({ error: MIGRATION_HINT });
  });
  // 複数が同時に失敗したとき、どのエラー文言を返すか（従来のコードで先に確かめていた方）。
  // マスタ 3 表（契約主体・書類・版）どうしは、もともと同時に走っていて「先に失敗が返った方」になる（順不同）ので組み合わせに入れない
  test.each([
    [['requests', 'contracts'], 'requests'],
    [['requests', 'parties'], 'requests'],
    [['contracts', 'parties'], 'contracts'],
    [['contracts', 'versions'], 'contracts'],
    [['requests', 'contracts', 'parties', 'documents', 'versions'], 'requests'],
  ])('%j が同時に失敗 → %s のエラーを返す', async (kinds, first) => {
    failing(...kinds);
    const r = await get('u-me');
    expect(r.status).toBe(500);
    expect(r.body).toEqual({ error: `${TABLE_OF[first]}: E-${first}` });
    expect(errorSpy).toHaveBeenCalledTimes(1);
  });
  test('本人の依頼は普通のエラー・マスタは「表が無い」→ 先に確かめる本人の依頼のエラー（500）を返す', async () => {
    mockDb.failWhen((q) => {
      if (kindOf(q) === 'requests') return { message: 'E-requests' };
      if (kindOf(q) === 'parties') return { code: 'PGRST205', message: "Could not find the table 'public.billing_parties' in the schema cache" };
      return null;
    });
    const r = await get('u-me');
    expect(r.status).toBe(500);
    expect(r.body).toEqual({ error: 'contract_requests: E-requests' });
  });
});
