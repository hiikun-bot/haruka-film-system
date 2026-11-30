// tests/utils/monthend-notify.test.js — 月末の請求の知らせ（ADR 059）の純関数テスト
// TZ=UTC / TZ=Asia/Tokyo どちらで実行しても同じ結果になること（Railway は UTC 動作）。

const M = require('../../utils/monthend-notify');

const CFG = M.parseConfig({});

describe('parseConfig', () => {
  test('既定は A も B も OFF・20/24/25 日・締め日 25・点検 20', () => {
    expect(CFG).toEqual({ invoiceEnabled: false, midmonthEnabled: false, invoiceDays: [20, 24, 25], deadlineDay: 25, midmonthDay: 20 });
  });
  test('スイッチは true 系の文字だけ ON・A と B は別々', () => {
    const c = M.parseConfig({ monthend_notify_invoice_enabled: 'TRUE', monthend_notify_midmonth_enabled: 'false' });
    expect(c.invoiceEnabled).toBe(true);
    expect(c.midmonthEnabled).toBe(false);
    expect(M.parseConfig({ monthend_notify_midmonth_enabled: 'on' }).midmonthEnabled).toBe(true);
    expect(M.parseConfig({ monthend_notify_invoice_enabled: 'はい' }).invoiceEnabled).toBe(false);
  });
  test('送る日は範囲外（10 未満・28 超）と締め日より後を捨て、締め日は必ず含める', () => {
    const c = M.parseConfig({ monthend_notify_invoice_days: '18, 23,26,5', monthend_notify_invoice_deadline_day: '24' });
    expect(c.invoiceDays).toEqual([18, 23, 24]);
    expect(c.deadlineDay).toBe(24);
  });
  test('読めない値は既定に戻す', () => {
    const c = M.parseConfig({ monthend_notify_invoice_days: 'abc', monthend_notify_invoice_deadline_day: '31', monthend_notify_midmonth_day: '' });
    expect(c.invoiceDays).toEqual([20, 24, 25]);
    expect(c.deadlineDay).toBe(25);
    expect(c.midmonthDay).toBe(20);
  });
});

describe('monthSchedule / planForDate（土日祝は直前の平日）', () => {
  test('2026-12: 20 日（日）→ 18 日（金）。24・25 日は平日のまま', () => {
    const s = M.monthSchedule(2026, 12, CFG);
    expect(s.invoiceSendDates).toEqual(['2026-12-18', '2026-12-24', '2026-12-25']);
    expect(s.midmonthYmd).toBe('2026-12-18');
    expect(s.deadlineYmd).toBe('2026-12-25');
    expect(s.finalSendYmd).toBe('2026-12-25');
  });
  test('2027-04: 24 日（土）・25 日（日）は 23 日（金）に寄せて 1 回にまとめる。締め日は暦どおり 25 日', () => {
    const s = M.monthSchedule(2027, 4, CFG);
    expect(s.invoiceSendDates).toEqual(['2027-04-20', '2027-04-23']);
    expect(s.deadlineYmd).toBe('2027-04-25');
    expect(s.finalSendYmd).toBe('2027-04-23');
  });
  test('祝日も避ける: 2027-09-20（敬老の日・月）→ 17 日（金）', () => {
    expect(M.monthSchedule(2027, 9, CFG).midmonthYmd).toBe('2027-09-17');
  });
  test('planForDate: 送る日・最後の日・締め日までの日数', () => {
    const p = M.planForDate('2027-04-23', CFG);
    expect(p.invoice).toEqual({ send: true, isFinalDay: true });
    expect(p.midmonth.send).toBe(false);
    expect(p.daysLeft).toBe(2);
    const q = M.planForDate('2026-12-18', CFG);
    expect(q.invoice.send).toBe(true);
    expect(q.invoice.isFinalDay).toBe(false);
    expect(q.midmonth.send).toBe(true);
    expect(M.planForDate('2026-12-21', CFG).invoice.send).toBe(false);
  });
});

// ---------- A ----------

const project = (over = {}) => ({ id: 'p1', name: '案件1', director_id: 'dir', producer_id: 'prod', billing_timing: null, clients: { name: 'クライアントA' }, ...over });
const cr = (over = {}) => ({
  id: 'c1', status: '納品', delivered_at: '2026-12-03T03:00:00.000Z', first_draft_submitted_at: null,
  final_deadline: '2026-12-05', draft_deadline: null,
  delivered_director_ids: ['dir'], delivered_producer_ids: ['prod'], project_id: 'p1',
  projects: project(),
  creative_assignments: [{ user_id: 'ed', role: 'editor', rank_applied: 'A' }, { user_id: 'wc', role: 'wcheck', rank_applied: null }],
  ...over,
});
const users = new Map([
  ['ed', { id: 'ed', nickname: 'えでぃ', full_name: '編集 太郎' }],
  ['dir', { id: 'dir', nickname: 'でぃれ', full_name: '監督 花子' }],
  ['prod', { id: 'prod', nickname: 'ぷろ', full_name: 'P 次郎' }],
  ['wc', { id: 'wc', nickname: 'だぶる', full_name: 'W 三郎' }],
  ['hr', { id: 'hr', nickname: 'じかん', full_name: '時間 四郎' }],
  ['gone', { id: 'gone', nickname: '退会', full_name: '退会 者', is_active: false }],
]);
const base = (over = {}) => ({
  creatives: [cr()], targetYm: '2026-12', exclusiveFrom: '2026-10', billedKeys: new Set(),
  invoices: [], usersById: users, ...over,
});

describe('selectInvoiceTargets（請求書エディタの候補と同じ基準）', () => {
  test('当月に納品がある編集・D・P が対象。Wチェック担当は請求の役割にならないので対象外', () => {
    const out = M.selectInvoiceTargets(base());
    expect(out.map(t => t.user_id).sort()).toEqual(['dir', 'ed', 'prod']);
    expect(out.every(t => t.state === 'none' && t.billable_count === 1)).toBe(true);
  });
  test('提出済み・承認済みのメンバー請求書がある人は対象外。下書き・差し戻しは対象（状態つき）', () => {
    const out = M.selectInvoiceTargets(base({ invoices: [
      { id: 'i1', issuer_id: 'ed', status: 'submitted' },
      { id: 'i2', issuer_id: 'dir', status: 'draft' },
      { id: 'i3', issuer_id: 'prod', status: 'rejected' },
      { id: 'i4', issuer_id: 'prod', status: 'draft' },
      { id: 'i5', issuer_id: 'prod', status: 'approved', invoice_type: 'client' }, // クライアント請求書は見ない
    ] }));
    const by = Object.fromEntries(out.map(t => [t.user_id, t]));
    expect(by.ed).toBeUndefined();
    expect(by.dir).toMatchObject({ state: 'draft', draft_count: 1, open_invoice_id: 'i2' });
    expect(by.prod).toMatchObject({ state: 'rejected', draft_count: 1, rejected_count: 1, open_invoice_id: null });
    expect(M.invoiceStateLabel(by.prod)).toBe('差し戻し中 1件・下書き 1件');
  });
  test('すでに提出済みの請求書に入っている役割は数えない（二重請求の判定）', () => {
    const out = M.selectInvoiceTargets(base({ billedKeys: new Set([M.issuerBilledKey('ed', 'c1', 'base_fee')]) }));
    expect(out.map(t => t.user_id).sort()).toEqual(['dir', 'prod']);
  });
  test('受取人指定で D費 がほかの人に向いていれば、案件の D でも対象外', () => {
    const out = M.selectInvoiceTargets(base({
      designationsFor: (c, uid) => (uid === 'dir' ? { designatedRoles: [], blockedRoles: ['director'] } : null),
    }));
    expect(out.map(t => t.user_id).sort()).toEqual(['ed', 'prod']);
  });
  test('前月までの未請求だけの人には送らない（当月に請求できるものがある人だけ）', () => {
    const old = cr({ delivered_at: '2026-11-10T03:00:00.000Z' });
    expect(M.selectInvoiceTargets(base({ creatives: [old] }))).toEqual([]);
    const out = M.selectInvoiceTargets(base({ creatives: [old, cr({ id: 'c2' })] }));
    expect(out.find(t => t.user_id === 'ed')).toMatchObject({ billable_count: 1, previous_count: 1 });
  });
  test('JST の月で判定: 12/31 23:30 JST（UTC 14:30）の納品は 12 月分、1/1 00:30 JST は 1 月分', () => {
    const late = cr({ delivered_at: '2026-12-31T14:30:00.000Z' });
    const next = cr({ delivered_at: '2026-12-31T15:30:00.000Z' });
    expect(M.selectInvoiceTargets(base({ creatives: [late] })).length).toBe(3);
    expect(M.selectInvoiceTargets(base({ creatives: [next] })).length).toBe(0);
  });
  test('作業時間・月額定額だけの人も対象。退会者・除外（管理者）は対象外', () => {
    const out = M.selectInvoiceTargets(base({
      creatives: [], hourlyUserIds: new Set(['hr', 'gone']), installmentUserIds: new Set(['dir']), excludeUserIds: new Set(['dir']),
    }));
    expect(out.map(t => t.user_id)).toEqual(['hr']);
    expect(out[0]).toMatchObject({ has_hourly: true, billable_count: 0 });
  });
});

describe('hourlyBillableUserIds / installmentUserIds', () => {
  test('時給×時間で 1 円以上、または立替経費がある人。単価未設定の時間だけの人は対象外', () => {
    const s = M.hourlyBillableUserIds([
      { user_id: 'a', project_id: 'p', minutes: 60, hourly_rate_applied: 1500 },
      { user_id: 'b', project_id: 'p', minutes: 60, hourly_rate_applied: null },
      { user_id: 'c', project_id: null, minutes: 0, hourly_rate_applied: null, expense_amount: 800 },
    ]);
    expect([...s].sort()).toEqual(['a', 'c']);
  });
  test('支払額 0 の分割行は数えない', () => {
    expect([...M.installmentUserIds([{ payee_user_id: 'a', payment_amount: 50000 }, { payee_user_id: 'b', payment_amount: 0 }])]).toEqual(['a']);
  });
});

describe('buildInvoiceReminder（文面）', () => {
  const t = { user: users.get('ed'), state: 'draft', draft_count: 1, rejected_count: 0, billable_count: 3, previous_count: 1, has_hourly: true, has_installment: false };
  test('状態・締め日・リンク・カレンダー登録があり、金額は書かない', () => {
    const m = M.buildInvoiceReminder({ target: t, ym: '2026-12', todayYmd: '2026-12-18', deadlineYmd: '2026-12-25', editorUrl: 'https://app/haruka.html?page=invoices&invoice=i2', guideUrl: 'https://app/guide-invoice-editor.html' });
    expect(m.title).toBe('🧾 12月分の請求書の提出をお願いします（締め日 12/25(金)）');
    expect(m.body).toContain('締め日は 12/25(金)（あと7日）です。');
    expect(m.body).toContain('■ いまの状態: 下書き 1件（「提出する」がまだです）');
    expect(m.body).toContain('納品済みのクリエイティブ 3件 / 作業時間の報告');
    expect(m.body).toContain('前の月までの未請求が 1件');
    expect(m.body).toContain('https://app/guide-invoice-editor.html');
    expect(m.body).toContain('📅 カレンダー登録：https://calendar.google.com/calendar/render?action=TEMPLATE');
    expect(m.body).toContain('dates=20261225%2F20261226');
    expect(m.body).toContain('ctz=Asia%2FTokyo');
    expect(m.body).not.toMatch(/[¥￥]|円/);
    expect(m.chatwork.startsWith('[info][title]')).toBe(true);
  });
  test('締め日当日は「本日が締め日」', () => {
    const m = M.buildInvoiceReminder({ target: { ...t, state: 'none', draft_count: 0 }, ym: '2026-12', todayYmd: '2026-12-25', deadlineYmd: '2026-12-25' });
    expect(m.title).toBe('🧾 本日が締め日です：12月分の請求書を提出してください');
    expect(m.body).toContain('未着手（12月分の請求書がまだ作られていません）');
  });
});

describe('buildAdminUnsubmittedSummary', () => {
  test('人名と状態だけ。締め日が週末なら「◯日時点」を添える', () => {
    const targets = [
      { user: users.get('ed'), draft_count: 0, rejected_count: 0 },
      { user: users.get('dir'), draft_count: 1, rejected_count: 0 },
    ];
    const s = M.buildAdminUnsubmittedSummary({ targets, ym: '2027-04', todayYmd: '2027-04-23', deadlineYmd: '2027-04-25', undelivered: ['えでぃ（編集 太郎）'] });
    expect(s.title).toBe('🧾 4月分の請求書 未提出の一覧（締め日 4/25(日)・4/23(金) 時点）');
    expect(s.body).toContain('・えでぃ（編集 太郎）: 未着手');
    expect(s.body).toContain('・でぃれ（監督 花子）: 下書き 1件');
    expect(s.body).toContain('本人へ直接届けられなかった人');
    expect(s.count).toBe(2);
  });
  test('0 人なら「全員提出済み」', () => {
    expect(M.buildAdminUnsubmittedSummary({ targets: [], ym: '2026-12', todayYmd: '2026-12-25', deadlineYmd: '2026-12-25' }).body)
      .toContain('全員提出済み');
  });
});

// ---------- B ----------

describe('selectMidmonthTargets', () => {
  const mk = (over) => ({
    id: 'x', status: '編集中', delivered_at: null, final_deadline: '2026-12-28', draft_deadline: null, created_at: '2026-12-01T00:00:00Z',
    force_delivered: false, project_id: 'p1', projects: { id: 'p1', name: '案件1', director_id: 'dir', producer_id: 'dir', clients: { name: 'A社', status: '取引中' } },
    creative_assignments: [{ role: 'editor', user_id: 'ed', users: { id: 'ed', team_id: null } }],
    ...over,
  });
  test('D と P を兼ねる人は 1 人として数え、案件ごとに納品済み・制作中を数える', () => {
    const out = M.selectMidmonthTargets({
      creatives: [mk({ id: 'a' }), mk({ id: 'b', status: '納品', delivered_at: '2026-12-10T03:00:00Z' }), mk({ id: 'c', status: '納品', delivered_at: '2026-11-30T14:00:00Z' })],
      targetYm: '2026-12',
    });
    expect([...out.keys()]).toEqual(['dir']);
    expect(out.get('dir').projects).toEqual([{ project_id: 'p1', client_name: 'A社', project_name: '案件1', delivered: 1, in_progress: 1 }]);
  });
  test('JST の月: 12/1 00:30 JST（UTC 11/30 15:30）の納品は 12 月に数える（11/30 23:00 JST は上のテストで数えない）', () => {
    const out = M.selectMidmonthTargets({
      creatives: [mk({ id: 'n', status: '納品', delivered_at: '2026-11-30T15:30:00Z' })], targetYm: '2026-12',
    });
    expect(out.get('dir').projects[0].delivered).toBe(1);
  });
  test('止まっている古い未納品（先月より前が締切）と取引終了クライアントは数えない', () => {
    const out = M.selectMidmonthTargets({
      creatives: [
        mk({ id: 'old', final_deadline: '2026-07-01' }),
        mk({ id: 'end', projects: { id: 'p2', name: '終', director_id: 'dir', clients: { name: 'B社', status: 'クライアント取引終了' } } }),
      ],
      targetYm: '2026-12',
    });
    expect(out.size).toBe(0);
  });
  test('作業時間: 今月の合計と最終登録日（先月だけの案件も載せる）', () => {
    const out = M.selectMidmonthTargets({
      creatives: [], targetYm: '2026-12',
      workEntries: [
        { user_id: 'hr', project_id: 'p9', work_date: '2026-12-03', minutes: 90, project: { name: 'H案件', clients: { name: 'H社' } } },
        { user_id: 'hr', project_id: 'p9', work_date: '2026-12-15', minutes: 50, project: { name: 'H案件', clients: { name: 'H社' } } },
        { user_id: 'hr', project_id: 'p8', work_date: '2026-11-20', minutes: 120, project: { name: 'G案件', clients: { name: 'G社' } } },
      ],
    });
    const e = out.get('hr');
    expect(e.hourly.find(h => h.project_id === 'p9')).toMatchObject({ minutes: 140, last_date: '2026-12-15' });
    const m = M.buildMidmonthCheck({ entry: e, ym: '2026-12', todayYmd: '2026-12-18', midmonthDay: 20, appUrl: 'https://app/haruka.html' });
    expect(m.body).toContain('・H社 / H案件: 合計 2.33時間・最終登録日 12/15');
    expect(m.body).toContain('・G社 / G案件: 今月の登録はまだありません（先月は 2.00時間）');
  });
});

describe('buildMidmonthCheck（文面）', () => {
  test('3 つの問いと HFS の事実。金額・単価は書かない', () => {
    const entry = { projects: [{ project_id: 'p1', client_name: 'A社', project_name: '案件1', delivered: 4, in_progress: 2 }], hourly: [] };
    const m = M.buildMidmonthCheck({ entry, ym: '2026-12', todayYmd: '2026-12-18', midmonthDay: 20, appUrl: 'https://app/haruka.html' });
    expect(m.title).toBe('📋 12月の途中の点検（請求の準備）— 12/18(金) 時点');
    expect(m.body).toContain('・A社 / 案件1: 納品済み 4件・制作中 2件');
    expect(m.body).toContain('① 見積の数量を超える追加依頼・作り直しは出ていませんか。出ていれば、月内に追加の見積を依頼してください。');
    expect(m.body).toContain('② 元請けの制作費管理アプリの登録は、実態（納品数・金額の変更）と合っていますか。');
    expect(m.body).toContain('③ 月初・月末にまたがって請求が発生しそうな案件があれば、今のうちに管理者へ知らせてください。');
    expect(m.body).not.toMatch(/[¥￥]|円/);
  });
});

describe('expectedRoute（空撃ち用・送らない）', () => {
  test('個別チャット → Slack DM → 管理者マイチャットへ転送', () => {
    expect(M.expectedRoute({ chatwork_direct_room_id: '123' }).code).toBe('chatwork_direct');
    expect(M.expectedRoute({ chatwork_direct_room_id: 'abc', slack_dm_id: 'U0ABC' }).code).toBe('slack_dm');
    expect(M.expectedRoute({ chatwork_dm_id: '999' }).code).toBe('admin_mychat_forward');
  });
});
