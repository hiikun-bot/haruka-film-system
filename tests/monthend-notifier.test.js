// tests/monthend-notifier.test.js — 月末の請求の知らせ（ADR 059）のワーカ。
// スイッチ・送る日・1 人 1 通・本人だけの経路・空撃ちで送らないことをモックで検証する（実際の Chatwork には送らない）。
// TZ=UTC / TZ=Asia/Tokyo のどちらでも同じ結果になること。

const mockState = { config: {}, sentLogs: [], settings: {}, upserts: [] };

function mockChain(result) {
  const q = {};
  ['select', 'eq', 'in', 'contains', 'order', 'gte', 'lt', 'neq', 'or', 'not'].forEach(k => { q[k] = jest.fn(() => q); });
  q.maybeSingle = jest.fn(() => Promise.resolve(result()));
  q.then = (res, rej) => Promise.resolve(result()).then(res, rej);
  return q;
}

jest.mock('../supabase', () => ({
  from: jest.fn((table) => {
    if (table === 'notification_logs') return mockChain(() => ({ data: mockState.sentLogs, error: null }));
    if (table === 'system_settings') {
      const q = mockChain(() => ({ data: Object.entries(mockState.config).map(([key, value]) => ({ key, value })), error: null }));
      q.eq = jest.fn((col, key) => { q.maybeSingle = jest.fn(() => Promise.resolve({ data: key in mockState.settings ? { value: mockState.settings[key] } : null })); return q; });
      q.upsert = jest.fn((row) => { mockState.upserts.push(row); return Promise.resolve({ error: null }); });
      return q;
    }
    return mockChain(() => ({ data: [], error: null }));
  }),
}));

const ed = { id: 'ed', nickname: 'えでぃ', full_name: '編集 太郎', chatwork_direct_room_id: '111' };
const dir = { id: 'dir', nickname: 'でぃれ', full_name: '監督 花子' };
const mockInvoiceTargets = jest.fn(async () => ({
  mode: 'exclusive',
  targets: [
    { user_id: 'ed', user: ed, state: 'none', draft_count: 0, rejected_count: 0, billable_count: 2, previous_count: 0, has_hourly: false, has_installment: false, open_invoice_id: null },
    { user_id: 'dir', user: dir, state: 'draft', draft_count: 1, rejected_count: 0, billable_count: 1, previous_count: 0, has_hourly: false, has_installment: false, open_invoice_id: 'inv-1' },
  ],
}));
const mockMidmonthTargets = jest.fn(async () => ({
  entries: new Map([['dir', { projects: [{ project_id: 'p1', client_name: 'A社', project_name: '案件1', delivered: 2, in_progress: 1 }], hourly: [] }]]),
  users: new Map([['dir', dir]]),
}));
jest.mock('../utils/monthend-notify-source', () => {
  const real = jest.requireActual('../utils/monthend-notify-source');
  return {
    ...real,
    loadInvoiceTargets: (...a) => mockInvoiceTargets(...a),
    loadMidmonthTargets: (...a) => mockMidmonthTargets(...a),
  };
});
const mockNotifyMember = jest.fn(async (u) => (u.id === 'dir'
  ? { ok: true, forwarded: true, channel: 'chatwork_mychat_fallback', reason: '未登録' }
  : { ok: true, channel: 'chatwork_direct' }));
jest.mock('../utils/member-notify', () => ({ notifyMember: (...a) => mockNotifyMember(...a) }));
const mockCreateNotification = jest.fn(async () => ({ id: 'n1' }));
jest.mock('../utils/notification', () => ({ createNotification: (...a) => mockCreateNotification(...a) }));
const mockAdminMyChat = jest.fn(async () => ({ ok: true }));
jest.mock('../notifications', () => ({
  buildAppUrl: (p) => `https://app.example/${p}`,
  notifyAdminMyChat: (...a) => mockAdminMyChat(...a),
}));

const W = require('../workers/monthend-notifier');

// JST 10:10 の瞬間（UTC 01:10）
const at = (ymd) => new Date(`${ymd}T01:10:00Z`);

beforeEach(() => {
  mockState.config = {};
  mockState.sentLogs = [];
  mockState.settings = {};
  mockState.upserts = [];
  [mockInvoiceTargets, mockMidmonthTargets, mockNotifyMember, mockCreateNotification, mockAdminMyChat].forEach(f => f.mockClear());
  W.__test.setLastRunDay(null);
});

describe('shouldRunNow', () => {
  test('平日 JST 10 時台・未実行なら true。土日祝・時間外・実行済みは false', () => {
    expect(W.shouldRunNow({ now: at('2026-12-18'), lastRunDay: null })).toBe(true);
    expect(W.shouldRunNow({ now: at('2026-12-18'), lastRunDay: '2026-12-18' })).toBe(false);
    expect(W.shouldRunNow({ now: at('2026-12-20'), lastRunDay: null })).toBe(false); // 日
    expect(W.shouldRunNow({ now: new Date('2026-12-18T00:10:00Z'), lastRunDay: null })).toBe(false); // JST 9 時台
  });
});

describe('既定では送らない', () => {
  test('スイッチが無ければ、送る日でも誰にも送らず、材料も読まない', async () => {
    await W.tick(at('2026-12-18'));
    expect(mockInvoiceTargets).not.toHaveBeenCalled();
    expect(mockMidmonthTargets).not.toHaveBeenCalled();
    expect(mockNotifyMember).not.toHaveBeenCalled();
    // 送る日でスイッチ OFF のときは「実行済み」にしない（当日中に ON にされたら次の tick で送る）
    expect(W.__test.getLastRunDay()).toBe(null);
  });
  test('送る日でなければ今日はもう見ない', async () => {
    mockState.config = { monthend_notify_invoice_enabled: 'true' };
    await W.tick(at('2026-12-21'));
    expect(mockNotifyMember).not.toHaveBeenCalled();
    expect(W.__test.getLastRunDay()).toBe('2026-12-21');
  });
});

describe('A: 請求書の提出', () => {
  test('ON の送る日: 本人だけの経路（privateOnly）で 1 人 1 通＋ベル。B は OFF なので送らない', async () => {
    mockState.config = { monthend_notify_invoice_enabled: 'true' };
    const r = await W.runOnce(at('2026-12-18'));
    expect(r.ran).toEqual(['invoice']);
    expect(mockMidmonthTargets).not.toHaveBeenCalled();
    expect(mockNotifyMember).toHaveBeenCalledTimes(2);
    for (const call of mockNotifyMember.mock.calls) expect(call[2]).toEqual({ privateOnly: true });
    const bell = mockCreateNotification.mock.calls.map(c => c[0]);
    expect(bell.map(b => b.type)).toEqual(['invoice_submit_reminder', 'invoice_submit_reminder']);
    expect(bell[0].meta.digest_date).toBe('2026-12-18');
    expect(bell.find(b => b.userId === 'dir').linkUrl).toBe('/haruka.html?page=invoices&invoice=inv-1');
    // 20 日（18 日に寄せた日）は締め日ではないので管理者への一覧は送らない
    expect(mockAdminMyChat).not.toHaveBeenCalled();
  });
  test('同じ日にすでに送った人には送らない（notification_logs.meta.digest_date）', async () => {
    mockState.config = { monthend_notify_invoice_enabled: 'true' };
    mockState.sentLogs = [{ user_id: 'ed' }];
    await W.runOnce(at('2026-12-18'));
    expect(mockNotifyMember).toHaveBeenCalledTimes(1);
    expect(mockNotifyMember.mock.calls[0][0].id).toBe('dir');
  });
  test('締め日: 管理者マイチャットへ未提出の一覧を 1 通（人名と状態のみ）。同じ日の 2 回目は送らない', async () => {
    mockState.config = { monthend_notify_invoice_enabled: 'true' };
    await W.runOnce(at('2026-12-25'));
    expect(mockAdminMyChat).toHaveBeenCalledTimes(1);
    const text = mockAdminMyChat.mock.calls[0][0];
    expect(text).toContain('・えでぃ（編集 太郎）: 未着手');
    expect(text).toContain('・でぃれ（監督 花子）: 下書き 1件');
    expect(text).toContain('本人へ直接届けられなかった人（転送依頼を別に送っています）: でぃれ（監督 花子）');
    expect(text).not.toMatch(/[¥￥]|円/);
    expect(mockState.upserts).toEqual([expect.objectContaining({ key: 'monthend_notify_admin_last_run', value: '2026-12-25' })]);

    mockState.settings = { monthend_notify_admin_last_run: '2026-12-25' };
    mockAdminMyChat.mockClear();
    await W.runOnce(at('2026-12-25'));
    expect(mockAdminMyChat).not.toHaveBeenCalled();
  });
  test('旧方式の月は対象外', async () => {
    mockState.config = { monthend_notify_invoice_enabled: 'true' };
    mockInvoiceTargets.mockResolvedValueOnce({ mode: 'inclusive', targets: [] });
    const r = await W.runOnce(at('2026-12-18'));
    expect(r.invoice.skipped).toBe('not_exclusive_month');
    expect(mockNotifyMember).not.toHaveBeenCalled();
  });
});

describe('B: 月の途中の点検', () => {
  test('ON の送る日だけ。A が OFF なら A は送らない', async () => {
    mockState.config = { monthend_notify_midmonth_enabled: 'true' };
    await W.tick(at('2026-12-18'));
    expect(mockInvoiceTargets).not.toHaveBeenCalled();
    expect(mockNotifyMember).toHaveBeenCalledTimes(1);
    expect(mockNotifyMember.mock.calls[0][2]).toEqual({ privateOnly: true });
    expect(mockNotifyMember.mock.calls[0][1].chatwork).toContain('・A社 / 案件1: 納品済み 2件・制作中 1件');
    expect(mockCreateNotification.mock.calls[0][0].type).toBe('midmonth_check');
    expect(W.__test.getLastRunDay()).toBe('2026-12-18');
  });
});

describe('空撃ち（preview）', () => {
  test('スイッチ OFF・送る日でなくても、誰に何が届くかを返す。送信・ベル・記録は一切しない', async () => {
    const r = await W.preview({ date: '2026-12-25', kinds: ['invoice', 'midmonth'] });
    expect(r.would_send_on_this_date).toEqual({ invoice: false, midmonth: false });
    expect(r.schedule).toMatchObject({ invoice_send_dates: ['2026-12-18', '2026-12-24', '2026-12-25'], deadline: '2026-12-25', midmonth_send_date: '2026-12-18' });
    expect(r.invoice.recipients.map(x => x.name)).toEqual(['えでぃ（編集 太郎）', 'でぃれ（監督 花子）']);
    expect(r.invoice.recipients[0].route).toBe('Chatwork 個別チャット');
    expect(r.invoice.recipients[1].route).toMatch(/管理者のマイチャットへ転送/);
    expect(r.invoice.admin.body).toContain('でぃれ（監督 花子）: 下書き 1件');
    expect(r.midmonth.recipients[0].body).toContain('① 見積の数量を超える追加依頼');
    expect(mockNotifyMember).not.toHaveBeenCalled();
    expect(mockCreateNotification).not.toHaveBeenCalled();
    expect(mockAdminMyChat).not.toHaveBeenCalled();
    expect(mockState.upserts).toEqual([]);
  });
});
