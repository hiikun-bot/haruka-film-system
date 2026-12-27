// 📅→🧠 予約サービス → マインドマップ（ADR 072）。名前はすべて架空
jest.mock('../supabase', () => require('./helpers/fake-mindmap-db'));
const express = require('express');
const { db } = require('./helpers/fake-mindmap-db');
const { sign } = require('../utils/meishi-intake');
const Y = require('../utils/yoyaku-intake');
const M = require('../utils/mindmap');

const SECRET = 'x'.repeat(40);
const OWNER = '11111111-1111-4111-8111-111111111111';
const START = Date.parse('2027-01-08T15:00:00+09:00');
let server, base;
beforeAll(async () => {
  const app = express();
  app.use('/intake/yoyaku', require('../routes/yoyaku-intake'));
  await new Promise(r => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}/intake/yoyaku`;
});
afterAll(() => new Promise(r => server.close(r)));
beforeEach(() => { db.mindmaps = []; db.error = null; process.env.YOYAKU_INTAKE_SECRET = SECRET; process.env.YOYAKU_INTAKE_OWNER_ID = OWNER; });
afterAll(() => { delete process.env.YOYAKU_INTAKE_SECRET; delete process.env.YOYAKU_INTAKE_OWNER_ID; });

const booking = (o = {}) => ({ id: 'abc123', version: 10, status: 'confirmed', name: '見本 太郎', start: START, page: '30分間打ち合わせ予定', company: '見本商店', message: '動画の相談です\n参考：https://example.com/a', group: '', place: '', url: 'https://talk.example/r/1', guests: 1, history: { count: 0 }, ...o });
const post = async (body, h = {}) => {
  const rawBody = typeof body === 'string' ? body : JSON.stringify(body);
  const timestamp = h.timestamp || String(Math.floor(Date.now() / 1000));
  const r = await fetch(base + '/v1', { method: 'POST', headers: { 'X-Yoyaku-Timestamp': timestamp, 'X-Yoyaku-Signature': sign({ secret: h.secret || SECRET, timestamp, rawBody }) }, body: h.send || rawBody });
  return { status: r.status, ...(await r.json()) };
};
const texts = m => { const a = []; M.each(m.data, n => a.push(n.t)); return a; };

describe('受け取り口', () => {
  test('合言葉か持ち主が無ければ休眠', async () => {
    process.env.YOYAKU_INTAKE_OWNER_ID = ''; expect((await post(booking())).status).toBe(404);
    process.env.YOYAKU_INTAKE_OWNER_ID = OWNER; process.env.YOYAKU_INTAKE_SECRET = 'short'; expect((await post(booking())).status).toBe(404);
  });
  test('署名違い・書き換え・古い時刻・おかしな中身は断る', async () => {
    expect((await post(booking(), { secret: 'y'.repeat(40) })).status).toBe(401);
    expect((await post(booking(), { send: JSON.stringify(booking({ name: '別人' })) })).status).toBe(401);
    expect((await post(booking(), { timestamp: String(Math.floor(Date.now() / 1000) - 900) })).status).toBe(401);
    for (const x of ['{', booking({ id: 'a b' }), booking({ status: 'pending' }), booking({ name: '' }), booking({ start: 'x' })]) expect((await post(x)).status).toBe(400);
    expect(db.mindmaps).toHaveLength(0);
  });
});

describe('マップづくり', () => {
  test('確定で1枚できる。何度届いても増えない。本人だけのもの', async () => {
    expect((await post(booking())).result).toBe('created');
    expect((await post(booking())).result).toBe('same');
    expect(db.mindmaps).toHaveLength(1);
    const m = db.mindmaps[0];
    expect(m).toMatchObject({ owner_id: OWNER, shared: false, title: '1/8 15:00 見本 太郎さん 打ち合わせ', meeting_url: 'https://talk.example/r/1' });
    expect(texts(m)).toEqual(expect.arrayContaining(['予約の内容', '会社：見本商店', '動画の相談です', 'ほかの参加者：1人', 'ご挨拶・関係づくり']));
    expect(m.data.c[0].c[1].c[1].link).toBe('https://example.com/a');
  });
  test('日程変更: 触っていなければ題名も。書き足した内容は残る。古い知らせは無視', async () => {
    await post(booking());
    const m = db.mindmaps[0];
    m.data.c.push({ id: 'mine', t: '自分で足した', c: [] }); m.rev = 5;
    expect((await post(booking({ version: 20, start: START + 86400e3 }))).result).toBe('updated');
    expect(m.title).toBe('1/9 15:00 見本 太郎さん 打ち合わせ'); expect(m.data.t).toBe(m.title);
    expect(texts(m)).toContain('自分で足した'); expect(m.rev).toBe(6);
    expect((await post(booking({ version: 15 }))).result).toBe('stale');
    m.title = '自分の題名';
    await post(booking({ version: 30, start: START }));
    expect(m.title).toBe('自分の題名'); expect(Date.parse(m.meeting_at)).toBe(START);
  });
  test('キャンセル: 触っていなければ片づけ、書き足してあれば印を付けて残す', async () => {
    const cancel = { id: 'abc123', version: 40, status: 'cancelled' };
    expect((await post(cancel)).result).toBe('skipped');
    await post(booking()); await post(booking({ version: 20, start: START + 3600e3 }));
    expect((await post(cancel)).result).toBe('removed');
    expect((await post(booking({ version: 50 }))).result).toBe('skipped');
    db.mindmaps = []; await post(booking()); db.mindmaps[0].rev = 2;
    expect((await post(cancel)).result).toBe('kept'); expect((await post(cancel)).result).toBe('kept');
    expect(db.mindmaps[0].deleted_at).toBeNull(); expect(db.mindmaps[0].title).toBe('【キャンセル】1/8 15:00 見本 太郎さん 打ち合わせ');
  });
  test('自分のテンプレートがあればそれを使う。ほかの人のものは使わない', async () => {
    const t = (o) => ({ id: 't' + Math.random(), owner_id: OWNER, title: '採用 面接（動画編集）', is_template: true, deleted_at: null, updated_at: '2026-12-01', slides_url: 'https://example.com/s', data: M.node('x', [M.node('自分の質問')]), ...o });
    db.mindmaps = [t({ owner_id: 'other', updated_at: '2026-12-09', data: M.node('x', [M.node('他人の質問')]) }), t()];
    await post(booking({ message: '面接をお願いします' }));
    const m = db.mindmaps[2];
    expect(texts(m)).toContain('自分の質問'); expect(texts(m)).not.toContain('他人の質問');
    expect(m).toMatchObject({ is_template: false, slides_url: 'https://example.com/s', title: '1/8 15:00 見本 太郎さん 面接' });
  });
  test('データベースの失敗は 500（予約サービスが送り直す）', async () => { db.error = { code: 'XX' }; expect((await post(booking())).status).toBe(500); });
});

test('テンプレートの選び方', () => {
  const k = o => Y.pickTemplate(Y.parseBooking(JSON.stringify(booking(o))));
  expect(k({})).toBe('first-meeting');
  expect(k({ message: '編集者に応募しました' })).toBe('interview');
  expect(k({ message: '採用動画の相談です。応募を増やしたい' })).toBe('first-meeting');
  expect(k({ group: 'team' })).toBe('member-1on1');
  expect(k({ history: { count: 2 } })).toBe('regular');
});
test('前回の日付（日本時間）と議事録のメモが入る', () => {
  const b = Y.parseBooking(JSON.stringify(booking({ history: { count: 2, last: Date.parse('2026-12-01T23:30:00Z'), summary: '見積を出す' } })));
  const n = Y.buildMap(b, 'regular', null).data.c[0].c.find(x => /これまで/.test(x.t));
  expect(n.t).toBe('これまで2回お話ししています（前回 2026/12/2）'); expect(n.note).toContain('見積を出す');
});
