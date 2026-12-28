// 🚁 飛行日誌（ADR 076）: 検査・飛行時間の計算と API。見える範囲と、送り直しで二重にならないことを確かめる。名前・番号はすべて架空
jest.mock('../supabase', () => require('./helpers/fake-drone-log-db'));
const crypto = require('crypto');
const express = require('express');
const D = require('../utils/drone-log');
const { isSafeNextPath } = require('../utils/google-login');
const { db } = require('./helpers/fake-drone-log-db');

const HANA = { id: 'u-hana', role: 'editor' }, KEN = { id: 'u-ken', role: 'admin' }, MEI = { id: 'u-mei', role: 'designer' };
let server, base, user;
beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.user = user; req.isAuthenticated = () => !!user; next(); });
  app.use('/api/haruka/drone-log', require('../routes/drone-log'));
  await new Promise(r => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}/api/haruka/drone-log`;
});
afterAll(() => new Promise(r => server.close(r)));
beforeEach(() => { db.drone_aircraft = []; db.drone_log_entries = []; db.error = null; db.users = [{ id: HANA.id, full_name: '見本　花子' }]; user = HANA; });
const call = async (method, path = '', body) => {
  const r = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
};
const flight = (o = {}) => ({ date: '2027-01-08', takeoff: '13:05', landing: '13:20', pilot: '見本　花子', pilot_license: 'TEST-1', purpose: '空撮', takeoff_place: '見本県見本市', landing_place: '見本県見本市', special: ['目視外'], ...o });
const checks = (o = {}) => Object.fromEntries(D.CHECKS.map(([k]) => [k, { ok: true, ...o[k] }]));
async function addAir(shared = false, o = {}) { const id = crypto.randomUUID(); await call('PUT', '/aircraft/' + id, { rev: 0, shared, data: { name: '見本機', base_minutes: 60, ...o } }); return id; }
const put = (id, aircraft_id, data = flight(), rev = 0, kind = 'flight') => call('PUT', '/entries/' + id, { rev, aircraft_id, kind, data });

describe('検査と計算', () => {
  test('飛行時間は分で出し、日付をまたいでも数える', () => {
    expect(D.minutes('13:05', '13:20')).toBe(15);
    expect(D.minutes('23:50', '00:10')).toBe(20);
    expect(D.minutes('', '13:20')).toBeNull();
    expect(D.minutes('24:00', '13:20')).toBeNull();
  });
  test('日時は日本時間として扱い、決まった項目だけを残す', () => {
    const c = D.cleanEntry('flight', flight({ evil: 1, special: ['目視外', '知らない'], minutes: 999 }));
    expect(c.happened_at).toBe('2027-01-08T04:05:00.000Z');
    expect(c.data.minutes).toBe(15);
    expect(c.data.special).toEqual(['目視外']);
    expect(c.data).not.toHaveProperty('evil');
  });
  test.each([['date', '2027-02-30'], ['pilot', ''], ['purpose', ''], ['takeoff_place', ' '], ['landing_place', ''], ['takeoff', ''], ['landing', '9:5']])('飛行記録の %s が足りなければ断る', (k, v) => {
    expect(D.cleanEntry('flight', flight({ [k]: v })).error).toBeTruthy();
  });
  test('日常点検は全項目が要り、異常には備考が要る', () => {
    const d = { date: '2027-01-08', time: '12:30', place: '見本市', inspector: '見本　花子' };
    expect(D.cleanEntry('daily', { ...d, checks: checks() }).data.checks.battery).toEqual({ ok: true, note: '' });
    expect(D.cleanEntry('daily', { ...d, checks: { ...checks(), motor: {} } }).error).toMatch('まだ');
    expect(D.cleanEntry('daily', { ...d, checks: checks({ motor: { ok: false } }) }).error).toMatch('備考');
    expect(D.cleanEntry('daily', { ...d, checks: checks({ motor: { ok: false, note: '音が大きい' } }) }).error).toBeUndefined();
  });
  test('点検整備と申請の検査', () => {
    expect(D.cleanEntry('maintenance', { date: '2027-01-08', work: 'プロペラ交換', reason: '傷', place: '事務所', inspector: '花子', total_minutes: null }).data.total_minutes).toBeNull();
    expect(D.cleanEntry('maintenance', { date: '2027-01-08', reason: '傷' }).error).toBeTruthy();
    const p = { date: '2026-12-01', title: '包括', state: '許可・承認ずみ', number: '見本1号', from: '2026-12-18', until: '2027-12-17', special: ['目視外', '夜間'] };
    expect(D.cleanEntry('permit', p).error).toBeUndefined();
    expect(D.cleanEntry('permit', { ...p, until: '' }).error).toBeTruthy();
    expect(D.cleanEntry('permit', { ...p, until: '2026-01-01' }).error).toBeTruthy();
    expect(D.cleanEntry('permit', { ...p, url: 'javascript:alert(1)' }).error).toBeTruthy();
    const e = [{ kind: 'permit', data: D.cleanEntry('permit', p).data }];
    expect(D.permitsFor(e, '2027-12-17', ['目視外'])).toHaveLength(1);
    expect(D.permitsFor(e, '2027-12-18', ['目視外'])).toHaveLength(0);
    expect(D.permitsFor(e, '2027-01-08', ['目視外', '催し場所上空'])).toHaveLength(0);
    expect(D.daysLeft('2027-01-08', '2026-12-28')).toBe(11);
    expect(D.cleanEntry('constructor', p).error).toBeTruthy();
  });
  test('総飛行時間は、使い始め前の時間に古い順で足す', () => {
    const e = (id, date, takeoff, landing) => { const c = D.cleanEntry('flight', flight({ date, takeoff, landing })); return { id, kind: 'flight', ...c }; };
    const list = [e('b', '2027-01-09', '10:00', '10:30'), e('a', '2027-01-08', '13:00', '13:15')];
    const a = { data: { base_minutes: 60 } };
    expect(D.withTotals(a, list).map(x => [x.id, x.total])).toEqual([['a', 75], ['b', 105]]);
    expect(D.totalMinutes(a, list, '2027-01-08')).toBe(75);
    expect(D.totalMinutes(a, [])).toBe(60);
    expect(D.hm(105)).toBe('1:45');
  });
  test('ログイン後に /drone-log/ へ戻れる', () => {
    expect(isSafeNextPath('/drone-log/')).toBe(true);
    expect(isSafeNextPath('/drone-log/x')).toBe(false);
  });
});

describe('API', () => {
  test('未ログインは 401', async () => { user = null; expect((await call('GET')).status).toBe(401); });
  test('自分の機体だけが見え、admin にも見えない・書けない', async () => {
    const a = await addAir(), id = crypto.randomUUID();
    expect((await put(id, a)).status).toBe(201);
    expect((await call('GET')).body).toMatchObject({ me: { name: '見本　花子' }, aircraft: [{ id: a, mine: true }], entries: [{ id, editable: true, data: { pilot_license: 'TEST-1' } }] });
    user = KEN;
    expect((await call('GET')).body).toMatchObject({ aircraft: [], entries: [] });
    expect((await put(crypto.randomUUID(), a)).status).toBe(404);
    expect((await put(id, a, flight({ purpose: '趣味' }), 1)).status).toBe(404);
    expect((await call('DELETE', '/entries/' + id)).status).toBe(404);
    expect((await call('PUT', '/aircraft/' + a, { rev: 1, data: { name: '横取り' } })).status).toBe(404);
    expect((await call('PUT', '/aircraft/' + a, { rev: 0, data: { name: '横取り' } })).status).toBe(404);
    expect((await call('DELETE', '/aircraft/' + a)).status).toBe(404);
  });
  test('共有した機体は、見る・足すができる。人の記録は直せず、技能証明の番号も見えない', async () => {
    const a = await addAir(true), id = crypto.randomUUID(), ken = crypto.randomUUID();
    await put(id, a);
    user = KEN;
    const seen = (await call('GET')).body;
    expect(seen.aircraft[0]).toMatchObject({ id: a, mine: false });
    expect(seen.entries[0].editable).toBe(false);
    expect(seen.entries[0].data).not.toHaveProperty('pilot_license');
    expect((await put(id, a, flight({ purpose: '趣味' }), 1)).status).toBe(404);
    expect((await call('DELETE', '/entries/' + id)).status).toBe(404);
    expect((await put(ken, a)).status).toBe(201);
    user = MEI;
    expect((await call('GET')).body.entries.every(e => !('pilot_license' in e.data))).toBe(true);
    user = HANA; // 持ち主は直せる
    expect((await put(ken, a, flight({ purpose: '測量' }), 1)).body).toMatchObject({ rev: 2, data: { purpose: '測量' } });
  });
  test('同じ内容の送り直しは成功し、二重に作らない。違う内容の上書きは 409', async () => {
    const a = await addAir(), id = crypto.randomUUID();
    await put(id, a);
    expect((await put(id, a)).status).toBe(200);
    expect(db.drone_log_entries).toHaveLength(1);
    expect((await put(id, a, flight({ purpose: '趣味' }))).status).toBe(409);
    expect((await put(id, a, flight({ purpose: '趣味' }), 1)).body.rev).toBe(2);
    expect((await put(id, a, flight({ purpose: '趣味' }), 1)).status).toBe(200); // 返事が届かず送り直した
    expect((await put(id, a, flight({ purpose: '測量' }), 1)).status).toBe(409);
  });
  test('ほかの機体の記録に付け替えたり、消した記録を送り直しで戻したりできない', async () => {
    const a = await addAir(), b = await addAir(), id = crypto.randomUUID();
    await put(id, a);
    expect((await put(id, b, flight(), 1)).status).toBe(404);
    expect((await call('DELETE', '/entries/' + id)).status).toBe(200);
    expect((await put(id, a)).status).toBe(404);
    expect((await call('GET')).body.entries).toHaveLength(0);
  });
  test('機体を消すと記録も見えず、足せない', async () => {
    const a = await addAir(); await put(crypto.randomUUID(), a);
    expect((await call('DELETE', '/aircraft/' + a)).status).toBe(200);
    expect((await call('GET')).body).toMatchObject({ aircraft: [], entries: [] });
    expect((await put(crypto.randomUUID(), a)).status).toBe(404);
  });
  test('1000件を超えても全部返す', async () => {
    const a = await addAir(), c = D.cleanEntry('flight', flight());
    for (let i = 0; i < 1203; i++) db.drone_log_entries.push({ id: String(i).padStart(6, '0'), aircraft_id: a, created_by: HANA.id, kind: 'flight', rev: 1, deleted_at: null, ...c });
    expect((await call('GET')).body.entries).toHaveLength(1203);
  });
  test('おかしな入力は 400、表が無いときは 503、DB の中身は返さない', async () => {
    const a = await addAir();
    expect((await put(crypto.randomUUID(), a, flight({ pilot: '' }))).status).toBe(400);
    expect((await put(crypto.randomUUID(), a, flight(), 'x')).status).toBe(400);
    expect((await put('abc', a)).status).toBe(404);
    expect((await call('PUT', '/aircraft/' + a, { rev: 1, data: { name: '' } })).status).toBe(400);
    db.error = { code: '42P01', message: 'secret' };
    const r = await call('GET');
    expect(r.status).toBe(503); expect(JSON.stringify(r.body)).not.toMatch('secret');
  });
});
