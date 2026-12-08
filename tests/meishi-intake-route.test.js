// 📇 名刺アプリからの受け皿（routes/meishi-intake.js・ADR 064）の結合テスト。
// DB はメモリ上の偽物。「本物の名刺アプリからの知らせだけ受け取るか」「届く順番が入れ替わっても壊れないか」を確かめる。
// 番号はすべて作りもの（実在の人・名刺の番号は書かない）。

const mockDb = { meishi_people: [], meishi_card_images: [], meishi_intake_log: [] };
const mockKeys = { meishi_people: ['id'], meishi_card_images: ['card_id', 'seq'], meishi_intake_log: ['delivery_id'] };
const mockState = { missing: false, failOn: null };

// supabase-js の問い合わせのうち、このルートが使う分だけをまねる（主キーの重なりは 23505 で返す）
function mockQuery(table) {
  const st = { op: 'select', filters: [], payload: null, single: false, limit: null, conflict: null };
  const q = {
    select() { return q; },
    insert(p) { st.op = 'insert'; st.payload = p; return q; },
    update(p) { st.op = 'update'; st.payload = p; return q; },
    upsert(p, o) { st.op = 'upsert'; st.payload = p; st.conflict = String(o.onConflict).split(','); return q; },
    delete() { st.op = 'delete'; return q; },
    eq(c, v) { st.filters.push((r) => r[c] === v); return q; },
    neq(c, v) { st.filters.push((r) => r[c] !== v); return q; },
    in(c, vs) { st.filters.push((r) => vs.includes(r[c])); return q; },
    lte(c, v) { st.filters.push((r) => new Date(r[c]).getTime() <= new Date(v).getTime()); return q; },
    limit(n) { st.limit = n; return q; },
    maybeSingle() { st.single = true; return q; },
    then(resolve, reject) { return Promise.resolve().then(run).then(resolve, reject); },
  };
  function run() {
    if (mockState.missing) return { data: null, error: { code: 'PGRST205', message: `Could not find the table 'public.${table}' in the schema cache` } };
    if (mockState.failOn === table) return { data: null, error: { code: 'XX000', message: 'boom' } };
    const rows = mockDb[table];
    const hit = () => rows.filter((r) => st.filters.every((f) => f(r)));
    let out;
    if (st.op === 'select') {
      out = hit();
    } else if (st.op === 'insert') {
      if (rows.some((r) => mockKeys[table].every((k) => r[k] === st.payload[k]))) {
        return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint' } };
      }
      rows.push({ ...st.payload });
      out = [st.payload];
    } else if (st.op === 'update') {
      out = hit();
      out.forEach((r) => Object.assign(r, st.payload));
    } else if (st.op === 'upsert') {
      const found = rows.find((r) => st.conflict.every((k) => r[k] === st.payload[k]));
      if (found) Object.assign(found, st.payload); else rows.push({ ...st.payload });
      out = [st.payload];
    } else {
      out = hit();
      mockDb[table] = rows.filter((r) => !out.includes(r));
    }
    if (st.limit) out = out.slice(0, st.limit);
    out = out.map((r) => ({ ...r }));
    return st.single ? { data: out[0] || null, error: null } : { data: out, error: null };
  }
  return q;
}

jest.mock('../supabase', () => ({ from: (t) => mockQuery(t) }));

const express = require('express');
const M = require('../utils/meishi-intake');

const SECRET = 'test-secret-0123456789-abcdefghijklmnop';
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const OWNER = id(9);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]), Buffer.alloc(16)]);
const PNG_URL = `data:image/png;base64,${PNG.toString('base64')}`;
const minutesAgo = (m) => new Date(Date.now() - m * 60 * 1000).toISOString();

let deliverySeq = 5000;
const nextDelivery = () => id(++deliverySeq);

const person = (over = {}) => ({
  id: id(1),
  owner_id: OWNER,
  updated_at: minutesAgo(30),
  name: '見本 太郎',
  kana: 'みほん たろう',
  contacts: [{ kind: 'email', value: 'taro@example.co.jp' }],
  cards: [{ id: id(21), company: '見本株式会社', title: '部長', captured_at: minutesAgo(60), images: [{ seq: 1 }, { seq: 2 }] }],
  encounters: [{ met_on: '2026-12-01', event: { name: '見本の交流会' } }],
  ...over,
});

const startApp = async (router) => {
  const app = express();
  app.use('/intake/meishi', router);
  // 受け皿より後ろには、HFS 本体（ログインが要る側）があるつもり。ここまで流れてきたら失敗
  app.use((req, res) => res.status(418).json({ leaked: true }));
  const server = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
  return { server, base: `http://127.0.0.1:${server.address().port}` };
};

let server; let base;

beforeAll(async () => {
  process.env.MEISHI_INTAKE_SECRET = SECRET;
  delete process.env.MEISHI_INTAKE_OWNER_IDS;
  ({ server, base } = await startApp(require('../routes/meishi-intake')));
});
afterAll(() => server && server.close());
beforeEach(() => {
  mockDb.meishi_people = [];
  mockDb.meishi_card_images = [];
  mockDb.meishi_intake_log = [];
  mockState.missing = false;
  mockState.failOn = null;
});

/** 署名つきで送る。opts で「わざと壊した送り方」もできる */
async function post(body, { secret = SECRET, timestamp = String(Math.floor(Date.now() / 1000)), signature, sentBody, headers, to = base, path = '/intake/meishi/v1', method = 'POST' } = {}) {
  const raw = typeof body === 'string' ? body : JSON.stringify(body);
  const res = await fetch(to + path, {
    method,
    headers: {
      'content-type': 'application/json',
      'x-meishi-timestamp': timestamp,
      'x-meishi-signature': signature ?? M.sign({ secret, timestamp, rawBody: raw }),
      ...headers,
    },
    body: method === 'GET' ? undefined : (sentBody ?? raw),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

const send = (kind, extra = {}, opts) => post({ delivery_id: nextDelivery(), kind, sent_at: new Date().toISOString(), ...extra }, opts);
const personRow = (pid = id(1)) => mockDb.meishi_people.find((r) => r.id === pid);
const imageKeys = () => mockDb.meishi_card_images.map((r) => `${r.person_id}/${r.card_id}:${r.seq}`).sort();

describe('本物の名刺アプリからの知らせだけ受け取る', () => {
  test('合言葉が置かれていないあいだは休眠（404）', async () => {
    delete process.env.MEISHI_INTAKE_SECRET;
    try {
      expect((await send('ping')).status).toBe(404);
      process.env.MEISHI_INTAKE_SECRET = 'short';
      expect((await send('ping', {}, { secret: 'short' })).status).toBe(404);
    } finally {
      process.env.MEISHI_INTAKE_SECRET = SECRET;
    }
  });

  test('正しい署名なら ping が通る', async () => {
    const r = await send('ping');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, result: 'pong', payload_version: 1 });
    expect(mockDb.meishi_intake_log).toHaveLength(0);
  });

  test('署名が無い・合言葉が違う・本文が書き換えられた・時刻が古い → 401（何も入らない）', async () => {
    const body = { delivery_id: nextDelivery(), kind: 'person.upsert', person: person() };
    expect(await post(body, { signature: '' })).toMatchObject({ status: 401, body: { ok: false, code: 'bad_signature' } });
    expect(await post(body, { headers: { 'x-meishi-timestamp': '' } })).toMatchObject({ status: 401, body: { code: 'bad_timestamp' } });
    expect(await post(body, { secret: `${SECRET}x` })).toMatchObject({ status: 401, body: { code: 'bad_signature' } });
    expect(await post(body, { sentBody: JSON.stringify({ ...body, person: person({ name: '別人' }) }) })).toMatchObject({ status: 401, body: { code: 'bad_signature' } });
    const old = String(Math.floor(Date.now() / 1000) - 600);
    expect(await post(body, { timestamp: old })).toMatchObject({ status: 401, body: { code: 'timestamp_out_of_range' } });
    expect(mockDb.meishi_people).toHaveLength(0);
  });

  test('POST /v1 のほかは 404。HFS 本体（ログインが要る側）へは流さない', async () => {
    expect((await post({}, { method: 'GET' })).status).toBe(404);
    expect((await post({}, { path: '/intake/meishi/v2' })).status).toBe(404);
    expect((await post({}, { path: '/intake/meishi/' })).status).toBe(404);
  });

  test('本文が大きすぎれば 413', async () => {
    const r = await post({ delivery_id: nextDelivery(), kind: 'ping', pad: 'x'.repeat(3.2 * 1024 * 1024) });
    expect(r).toMatchObject({ status: 413, body: { ok: false, code: 'too_large' } });
  });

  test('形がおかしい知らせは 400（何も入らない）', async () => {
    expect(await post('not json')).toMatchObject({ status: 400, body: { code: 'invalid_json' } });
    expect(await post({ kind: 'ping' })).toMatchObject({ status: 400, body: { code: 'invalid_delivery_id' } });
    expect(await send('person.rename')).toMatchObject({ status: 400, body: { code: 'unknown_kind' } });
    expect(await send('person.upsert', { person: person({ id: 'x' }) })).toMatchObject({ status: 400, body: { code: 'invalid_person' } });
    expect(await send('person.upsert', { person: person({ updated_at: new Date(Date.now() + 3600 * 1000).toISOString() }) })).toMatchObject({ status: 400, body: { code: 'updated_at_in_future' } });
    expect(mockDb.meishi_people).toHaveLength(0);
    expect(mockDb.meishi_intake_log).toHaveLength(0);
  });
});

describe('人を受け取る', () => {
  test('はじめての人は入り、まだ届いていない画像が返る', async () => {
    const r = await send('person.upsert', { person: person() });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, result: 'applied' });
    expect(r.body.missing_images).toEqual([{ card_id: id(21), seq: 1 }, { card_id: id(21), seq: 2 }]);
    expect(personRow()).toMatchObject({
      id: id(1), source_owner_id: OWNER, name: '見本 太郎', name_kana: 'みほん たろう', company: '見本株式会社', job_title: '部長',
      primary_email: 'taro@example.co.jp', last_met_on: '2026-12-01', last_event_name: '見本の交流会', card_count: 1, deleted_at: null,
    });
    expect(personRow().payload.cards[0].images.map((im) => im.seq)).toEqual([1, 2]);
    expect(mockDb.meishi_intake_log).toHaveLength(1);
    expect(mockDb.meishi_intake_log[0]).toMatchObject({ kind: 'person.upsert', person_id: id(1), result: 'applied' });
    expect(JSON.stringify(mockDb.meishi_intake_log)).not.toContain('見本');
  });

  test('同じ知らせが 2 回届いても、結果は同じ（記録は 1 行）', async () => {
    const body = { delivery_id: nextDelivery(), kind: 'person.upsert', person: person() };
    expect((await post(body)).body.result).toBe('applied');
    const again = await post(body);
    expect(again.body).toMatchObject({ ok: true, result: 'applied' });
    expect(again.body.missing_images).toHaveLength(2);
    expect(mockDb.meishi_people).toHaveLength(1);
    expect(mockDb.meishi_intake_log).toHaveLength(1);
  });

  test('新しい知らせは上書きし、遅れて届いた古い知らせは捨てる', async () => {
    await send('person.upsert', { person: person({ updated_at: minutesAgo(30), name: '見本 太郎' }) });
    const newer = await send('person.upsert', { person: person({ updated_at: minutesAgo(10), name: '見本 太郎（改）' }) });
    expect(newer.body.result).toBe('applied');
    const older = await send('person.upsert', { person: person({ updated_at: minutesAgo(20), name: '古い名前' }) });
    expect(older).toMatchObject({ status: 200, body: { ok: true, result: 'stale' } });
    expect(older.body).not.toHaveProperty('missing_images');
    expect(personRow().name).toBe('見本 太郎（改）');
    expect(mockDb.meishi_intake_log.map((l) => l.result)).toEqual(['applied', 'applied', 'stale']);
  });

  test('受け取ってよい利用者を絞っているとき、ほかの利用者の分は 403', async () => {
    process.env.MEISHI_INTAKE_OWNER_IDS = id(8);
    try {
      expect(await send('person.upsert', { person: person() })).toMatchObject({ status: 403, body: { code: 'owner_not_allowed' } });
      expect(await send('person.delete', { person: { id: id(1), owner_id: OWNER, updated_at: minutesAgo(1) } })).toMatchObject({ status: 403 });
      expect(mockDb.meishi_people).toHaveLength(0);
      expect((await send('person.upsert', { person: person({ owner_id: id(8) }) })).body.result).toBe('applied');
    } finally {
      delete process.env.MEISHI_INTAKE_OWNER_IDS;
    }
  });
});

describe('名刺の画像を受け取る', () => {
  const image = (over = {}) => ({ person_id: id(1), card_id: id(21), seq: 1, width: 1000, height: 600, data_url: PNG_URL, ...over });

  test('その人が先に届いていなければ 409', async () => {
    expect(await send('card_image.upsert', { image: image() })).toMatchObject({ status: 409, body: { code: 'person_not_found' } });
    expect(mockDb.meishi_card_images).toHaveLength(0);
  });

  test('その人の内容に載っていない画像は 409', async () => {
    await send('person.upsert', { person: person() });
    expect(await send('card_image.upsert', { image: image({ seq: 3 }) })).toMatchObject({ status: 409, body: { code: 'image_not_listed' } });
    expect(await send('card_image.upsert', { image: image({ card_id: id(22) }) })).toMatchObject({ status: 409, body: { code: 'image_not_listed' } });
  });

  test('載っている画像は入り、次からは「届いていない画像」に出ない。送り直すと置き換わる', async () => {
    await send('person.upsert', { person: person() });
    expect(await send('card_image.upsert', { image: image() })).toMatchObject({ status: 200, body: { ok: true, result: 'applied' } });
    expect(mockDb.meishi_card_images).toHaveLength(1);
    expect(mockDb.meishi_card_images[0].image_data.startsWith('data:image/png;base64,')).toBe(true);
    const again = await send('person.upsert', { person: person({ updated_at: minutesAgo(5) }) });
    expect(again.body.missing_images).toEqual([{ card_id: id(21), seq: 2 }]);
    await send('card_image.upsert', { image: image({ width: 2000 }) });
    expect(mockDb.meishi_card_images).toHaveLength(1);
    expect(mockDb.meishi_card_images[0].width).toBe(2000);
  });

  test('画像でないものは 400', async () => {
    await send('person.upsert', { person: person() });
    const bad = `data:image/png;base64,${Buffer.from('<svg onload=alert(1)>').toString('base64')}`;
    expect(await send('card_image.upsert', { image: image({ data_url: bad }) })).toMatchObject({ status: 400, body: { code: 'invalid_image' } });
  });

  test('内容から外れた画像は消える（名刺を消した・撮り直して枚数が減った）', async () => {
    await send('person.upsert', { person: person() });
    await send('card_image.upsert', { image: image({ seq: 1 }) });
    await send('card_image.upsert', { image: image({ seq: 2 }) });
    expect(imageKeys()).toEqual([`${id(1)}/${id(21)}:1`, `${id(1)}/${id(21)}:2`]);
    const r = await send('person.upsert', { person: person({ updated_at: minutesAgo(5), cards: [{ id: id(21), company: '見本株式会社', images: [{ seq: 1 }] }] }) });
    expect(r.body.missing_images).toEqual([]);
    expect(imageKeys()).toEqual([`${id(1)}/${id(21)}:1`]);
  });

  test('名刺を別の人へ移したら、画像も付いていく。元の人の知らせが後から届いても消えない', async () => {
    await send('person.upsert', { person: person() });
    await send('card_image.upsert', { image: image({ seq: 1 }) });
    const moved = await send('person.upsert', { person: person({ id: id(2), name: '見本 花子', updated_at: minutesAgo(5), cards: [{ id: id(21), images: [{ seq: 1 }] }] }) });
    expect(moved.body.missing_images).toEqual([]);
    expect(imageKeys()).toEqual([`${id(2)}/${id(21)}:1`]);
    await send('person.upsert', { person: person({ updated_at: minutesAgo(4), cards: [] }) });
    expect(imageKeys()).toEqual([`${id(2)}/${id(21)}:1`]);
  });
});

describe('名刺アプリで人が消された', () => {
  const del = (over = {}) => ({ id: id(1), owner_id: OWNER, updated_at: minutesAgo(5), ...over });

  test('中身と画像を消して、番号だけ残す', async () => {
    await send('person.upsert', { person: person() });
    await send('card_image.upsert', { image: { person_id: id(1), card_id: id(21), seq: 1, data_url: PNG_URL } });
    const r = await send('person.delete', { person: del() });
    expect(r).toMatchObject({ status: 200, body: { ok: true, result: 'applied' } });
    const row = personRow();
    expect(row.deleted_at).toBeTruthy();
    expect(row).toMatchObject({ name: null, name_kana: null, company: null, job_title: null, primary_email: null, last_event_name: null, card_count: 0, payload: {} });
    expect(JSON.stringify(row)).not.toContain('見本');
    expect(mockDb.meishi_card_images).toHaveLength(0);
  });

  test('消したあとに遅れて届いた古い知らせでは、よみがえらない。画像も入らない', async () => {
    await send('person.upsert', { person: person({ updated_at: minutesAgo(30) }) });
    await send('person.delete', { person: del({ updated_at: minutesAgo(5) }) });
    expect((await send('person.upsert', { person: person({ updated_at: minutesAgo(20) }) })).body.result).toBe('stale');
    expect(personRow().deleted_at).toBeTruthy();
    expect(personRow().name).toBeNull();
    expect(await send('card_image.upsert', { image: { person_id: id(1), card_id: id(21), seq: 1, data_url: PNG_URL } })).toMatchObject({ status: 409, body: { code: 'person_not_found' } });
  });

  test('まだ届いていない人の「消した」も覚えておく（あとから古い知らせが来ても入れない）', async () => {
    expect((await send('person.delete', { person: del({ updated_at: minutesAgo(5) }) })).body.result).toBe('applied');
    expect((await send('person.upsert', { person: person({ updated_at: minutesAgo(20) }) })).body.result).toBe('stale');
    expect(personRow().deleted_at).toBeTruthy();
  });

  test('消したあとの新しい知らせ（名刺アプリで戻した）は入る', async () => {
    await send('person.upsert', { person: person({ updated_at: minutesAgo(30) }) });
    await send('person.delete', { person: del({ updated_at: minutesAgo(20) }) });
    expect((await send('person.upsert', { person: person({ updated_at: minutesAgo(5) }) })).body.result).toBe('applied');
    expect(personRow()).toMatchObject({ name: '見本 太郎', deleted_at: null });
  });

  test('古い「消した」は、新しい内容を消さない', async () => {
    await send('person.upsert', { person: person({ updated_at: minutesAgo(5) }) });
    expect((await send('person.delete', { person: del({ updated_at: minutesAgo(20) }) })).body.result).toBe('stale');
    expect(personRow()).toMatchObject({ name: '見本 太郎', deleted_at: null });
  });
});

describe('うまく受け取れないとき', () => {
  test('表がまだ無い（migration 未適用）→ 503 not_ready', async () => {
    mockState.missing = true;
    expect(await send('ping')).toMatchObject({ status: 503, body: { ok: false, code: 'not_ready' } });
    expect(await send('person.upsert', { person: person() })).toMatchObject({ status: 503, body: { code: 'not_ready' } });
  });

  test('DB の失敗 → 500。ログに人の名前や連絡先を書かない', async () => {
    mockState.failOn = 'meishi_people';
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(await send('person.upsert', { person: person() })).toMatchObject({ status: 500, body: { ok: false, code: 'server_error' } });
      const logged = JSON.stringify(spy.mock.calls);
      expect(logged).toContain('people.update');
      expect(logged).not.toContain('見本');
      expect(logged).not.toContain('taro@example.co.jp');
    } finally {
      spy.mockRestore();
    }
  });

  test('受け取りの記録に失敗しても、受け取り自体は成功のまま', async () => {
    mockState.failOn = 'meishi_intake_log';
    const spy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect((await send('person.upsert', { person: person() })).body).toMatchObject({ ok: true, result: 'applied' });
      expect(mockDb.meishi_people).toHaveLength(1);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('回数制限', () => {
  let s2; let base2;
  beforeAll(async () => {
    let router;
    jest.isolateModules(() => { router = require('../routes/meishi-intake'); });
    ({ server: s2, base: base2 } = await startApp(router));
  });
  afterAll(() => s2 && s2.close());

  test('うまくいった受け取りは何通続いても止めない。失敗が 60 回続いたら 429', async () => {
    const spy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      for (let i = 0; i < 70; i++) expect((await send('ping', {}, { to: base2 })).status).toBe(200);
      for (let i = 0; i < 60; i++) expect((await send('ping', {}, { to: base2, secret: `${SECRET}x` })).status).toBe(401);
      expect(await send('ping', {}, { to: base2, secret: `${SECRET}x` })).toMatchObject({ status: 429, body: { code: 'rate_limited' } });
    } finally {
      spy.mockRestore();
    }
  });
});
