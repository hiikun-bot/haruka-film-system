// ADR 063: 起動時の承認のお知らせ（utils/approval-launch.js）
const AL = require('../utils/approval-launch');

const n = (over) => Object.assign({ id: 'n1', notification_type: 'project_join_request', title: 't', body: 'b', meta: {}, is_read: false, created_at: '2026-12-07T04:58:02Z', link_url: null }, over);

describe('classifyResultNotification', () => {
  test('参加申請の承認・見送りは結果', () => {
    expect(AL.classifyResultNotification(n({ meta: { kind: 'approved' } }))).toEqual({ kind: 'join_request', ok: true });
    expect(AL.classifyResultNotification(n({ meta: { kind: 'rejected' } }))).toEqual({ kind: 'join_request', ok: false });
  });
  test('参加申請が届いた通知（requested）は結果に入れない', () => {
    expect(AL.classifyResultNotification(n({ meta: { kind: 'requested' } }))).toBeNull();
  });
  test('単価の承認・差し戻しは結果、承認待ちの知らせは入れない', () => {
    expect(AL.classifyResultNotification(n({ notification_type: 'pricing_approval', meta: { decision: 'approved' } }))).toEqual({ kind: 'pricing', ok: true });
    expect(AL.classifyResultNotification(n({ notification_type: 'pricing_approval', meta: { decision: 'rejected' } }))).toEqual({ kind: 'pricing', ok: false });
    expect(AL.classifyResultNotification(n({ notification_type: 'pricing_approval', meta: { line_ids: ['x'] } }))).toBeNull();
  });
  test('ほかの種類・壊れた値は null', () => {
    expect(AL.classifyResultNotification(n({ notification_type: 'mention' }))).toBeNull();
    expect(AL.classifyResultNotification(null)).toBeNull();
    expect(AL.classifyResultNotification(n({ meta: null }))).toBeNull();
  });
});

describe('shapeResults', () => {
  test('既読は除き、リンクを補う', () => {
    const out = AL.shapeResults([
      n({ id: 'a', meta: { kind: 'approved', join_request_id: 'jr1' } }),
      n({ id: 'b', is_read: true, meta: { kind: 'approved' } }),
      n({ id: 'c', notification_type: 'pricing_approval', meta: { decision: 'rejected', project_id: 'p1' } }),
    ]);
    expect(out.map(r => r.notification_id)).toEqual(['a', 'c']);
    expect(out[0].link_url).toBe('/haruka.html?join_request=jr1');
    expect(out[1].link_url).toBe('/haruka.html?project=p1&tab=estimate');
    expect(out[1].ok).toBe(false);
  });
  test('link_url があればそれを使う', () => {
    const out = AL.shapeResults([n({ link_url: '/haruka.html?join_request=z', meta: { kind: 'approved', join_request_id: 'jr1' } })]);
    expect(out[0].link_url).toBe('/haruka.html?join_request=z');
  });
  test(`${AL.RESULT_LIMIT} 件で打ち切る`, () => {
    const many = Array.from({ length: 30 }, (_, i) => n({ id: `x${i}`, meta: { kind: 'approved' } }));
    expect(AL.shapeResults(many)).toHaveLength(AL.RESULT_LIMIT);
  });
});

describe('buildLaunchSummary', () => {
  test('何も無ければ total 0（ポップアップを出さない）', () => {
    const s = AL.buildLaunchSummary({});
    expect(s.total).toBe(0);
    expect(s.todo.pricing).toBeNull();
    expect(s.todo.invoices).toBeNull();
    expect(s.todo.contracts).toBeNull();
  });
  test('権限が無い区分（null）は数えず、0 件は 0 のまま', () => {
    const s = AL.buildLaunchSummary({ pricingCount: 0, invoiceCount: null });
    expect(s.todo.pricing).toBe(0);
    expect(s.todo.invoices).toBeNull();
    expect(s.total).toBe(0);
  });
  test('承認待ちと結果を合計する', () => {
    const s = AL.buildLaunchSummary({
      joinRequests: [{ id: 'r1', requester_name: 'テスト（申請者）', client_name: 'C', project_name: 'P', message: 'm', created_at: '2026-11-25T06:20:53Z', extra: 'x' }],
      pricingCount: 2,
      invoiceCount: '3',
      contractCount: -1,
      resultNotifications: [n({ meta: { kind: 'rejected' } })],
    });
    expect(s.todo.join_requests).toEqual([{ id: 'r1', requester_name: 'テスト（申請者）', client_name: 'C', project_name: 'P', message: 'm', created_at: '2026-11-25T06:20:53Z' }]);
    expect(s.todo.invoices).toBe(3);
    expect(s.todo.contracts).toBe(0);
    expect(s.todo_total).toBe(6);
    expect(s.total).toBe(7);
  });
});
