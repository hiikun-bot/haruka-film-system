// 📇 名刺アプリからの受け皿（utils/meishi-intake.js・ADR 064）の純関数のテスト。
// 番号はすべて作りもの（実在の人・名刺の番号は書かない）。

const M = require('../../utils/meishi-intake');

const SECRET = 'test-secret-0123456789-abcdefghijklmnop'; // 32 文字以上
const NOW = Date.UTC(2026, 11, 8, 3, 0, 0); // 2026-12-08 12:00 JST
const TS = String(Math.floor(NOW / 1000));
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

// 1x1 の PNG・JPEG の先頭だけ（中身の先頭バイトで種類を見分けるので、これで足りる）
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]), Buffer.alloc(16)]);
const GIF = Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(16)]);
const dataUrl = (buf, mime = 'image/png') => `data:${mime};base64,${buf.toString('base64')}`;

const person = (over = {}) => ({
  id: id(1),
  owner_id: id(9),
  updated_at: '2026-12-08T02:00:00.000Z',
  name: '見本 太郎',
  kana: 'みほん たろう',
  roman: 'Taro Mihon',
  memo: '採用の動画に興味あり',
  contacts: [
    { id: id(11), kind: 'email', value: 'taro@example.co.jp', label: '会社', card_id: id(21) },
    { id: id(12), kind: 'tel', value: '03-0000-0000', label: null, card_id: id(21) },
  ],
  cards: [
    {
      id: id(21), kind: 'meishi', company: '見本株式会社', title: '部長', captured_at: '2026-12-08T01:00:00Z', event_id: id(31),
      catch_copy: 'まちの見本をつくる', business_line: '見本の製造', services: ['見本づくり', '見本の相談'],
      website: { url: 'https://example.co.jp', fact: '創業 30 年' },
      images: [{ id: id(42), seq: 2, width: 1000, height: 600 }, { id: id(41), seq: 1, width: 1000, height: 600 }],
    },
  ],
  encounters: [
    { id: id(51), met_on: '2026-12-01', note: '交流会で名刺交換', card_id: id(21), event: { id: id(31), name: '見本の交流会', held_on: '2026-12-01', place: '神戸' } },
  ],
  ...over,
});

describe('合言葉と署名', () => {
  test('合言葉は 32 文字以上のものだけ使う。無ければ受け皿は閉じたまま', () => {
    expect(M.parseSecrets('')).toEqual([]);
    expect(M.parseSecrets('short')).toEqual([]);
    expect(M.parseSecrets(` ${SECRET} , short ,${SECRET}x`)).toEqual([SECRET, `${SECRET}x`]);
    expect(M.isEnabled({})).toBe(false);
    expect(M.isEnabled({ MEISHI_INTAKE_SECRET: 'short' })).toBe(false);
    expect(M.isEnabled({ MEISHI_INTAKE_SECRET: SECRET })).toBe(true);
  });

  test('正しい署名は通る。本文が 1 文字でも違えば通らない', () => {
    const rawBody = Buffer.from('{"kind":"ping"}');
    const signature = M.sign({ secret: SECRET, timestamp: TS, rawBody });
    expect(signature).toMatch(/^v1=[0-9a-f]{64}$/);
    const base = { secrets: [SECRET], timestampHeader: TS, signatureHeader: signature, nowMs: NOW };
    expect(M.verifySignature({ ...base, rawBody })).toEqual({ ok: true });
    expect(M.verifySignature({ ...base, rawBody: Buffer.from('{"kind":"pinG"}') })).toEqual({ ok: false, reason: 'bad_signature' });
    expect(M.verifySignature({ ...base, rawBody, secrets: [`${SECRET}x`] })).toEqual({ ok: false, reason: 'bad_signature' });
    expect(M.verifySignature({ ...base, rawBody, secrets: [] })).toEqual({ ok: false, reason: 'no_secret' });
  });

  test('入れ替えのあいだは、新旧どちらの合言葉でも通る', () => {
    const rawBody = Buffer.from('{}');
    const old = `${SECRET}-old`;
    const signature = M.sign({ secret: old, timestamp: TS, rawBody });
    expect(M.verifySignature({ secrets: [SECRET, old], timestampHeader: TS, signatureHeader: signature, rawBody, nowMs: NOW })).toEqual({ ok: true });
  });

  test('時刻が 5 分より離れた知らせは断る（盗み見たものの使い回し）', () => {
    const rawBody = Buffer.from('{}');
    const at = (sec) => {
      const ts = String(Math.floor(NOW / 1000) + sec);
      return M.verifySignature({ secrets: [SECRET], timestampHeader: ts, signatureHeader: M.sign({ secret: SECRET, timestamp: ts, rawBody }), rawBody, nowMs: NOW });
    };
    expect(at(-300)).toEqual({ ok: true });
    expect(at(300)).toEqual({ ok: true });
    expect(at(-301)).toEqual({ ok: false, reason: 'timestamp_out_of_range' });
    expect(at(301)).toEqual({ ok: false, reason: 'timestamp_out_of_range' });
  });

  test('ヘッダーの形がおかしいものは、本文を読む前に断れる', () => {
    const good = `v1=${'a'.repeat(64)}`;
    expect(M.checkSignatureHeaders({ timestampHeader: TS, signatureHeader: good, nowMs: NOW }).ok).toBe(true);
    expect(M.checkSignatureHeaders({ timestampHeader: '', signatureHeader: good, nowMs: NOW })).toEqual({ ok: false, reason: 'bad_timestamp' });
    expect(M.checkSignatureHeaders({ timestampHeader: 'abc', signatureHeader: good, nowMs: NOW })).toEqual({ ok: false, reason: 'bad_timestamp' });
    expect(M.checkSignatureHeaders({ timestampHeader: TS, signatureHeader: '', nowMs: NOW })).toEqual({ ok: false, reason: 'bad_signature' });
    expect(M.checkSignatureHeaders({ timestampHeader: TS, signatureHeader: `v2=${'a'.repeat(64)}`, nowMs: NOW })).toEqual({ ok: false, reason: 'bad_signature' });
    expect(M.checkSignatureHeaders({ timestampHeader: TS, signatureHeader: 'v1=abc', nowMs: NOW })).toEqual({ ok: false, reason: 'bad_signature' });
  });
});

describe('受け取ってよい利用者の絞り込み', () => {
  test('空なら絞らない', () => {
    const list = M.parseOwnerAllowlist('');
    expect(list.restricted).toBe(false);
    expect(M.isOwnerAllowed(list, id(9))).toBe(true);
  });

  test('書いてあれば、載っている利用者の分だけ', () => {
    const list = M.parseOwnerAllowlist(` ${id(9).toUpperCase()} , ${id(8)} `);
    expect(M.isOwnerAllowed(list, id(9))).toBe(true);
    expect(M.isOwnerAllowed(list, id(8))).toBe(true);
    expect(M.isOwnerAllowed(list, id(7))).toBe(false);
  });

  test('書きまちがいで読めない値しか無いときは、だれの分も受け取らない', () => {
    const list = M.parseOwnerAllowlist('not-a-uuid');
    expect(list.restricted).toBe(true);
    expect(M.isOwnerAllowed(list, id(9))).toBe(false);
  });
});

describe('1 通の外側', () => {
  const env = (o) => M.parseEnvelope(Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)));

  test('番号と種類がそろっていれば読める', () => {
    const r = env({ delivery_id: id(100).toUpperCase(), kind: 'ping', sent_at: '2026-12-08T03:00:00Z' });
    expect(r.ok).toBe(true);
    expect(r.envelope.delivery_id).toBe(id(100));
    expect(r.envelope.kind).toBe('ping');
  });

  test('JSON でない・オブジェクトでない・番号がない・知らない種類は断る', () => {
    expect(env('not json').code).toBe('invalid_json');
    expect(env('[1,2]').code).toBe('invalid_json');
    expect(env('null').code).toBe('invalid_json');
    expect(env({ kind: 'ping' }).code).toBe('invalid_delivery_id');
    expect(env({ delivery_id: 'abc', kind: 'ping' }).code).toBe('invalid_delivery_id');
    expect(env({ delivery_id: id(100), kind: 'person.destroy' }).code).toBe('unknown_kind');
    expect(env({ delivery_id: id(100), kind: 'constructor' }).code).toBe('unknown_kind');
  });
});

describe('人の内容をそろえる', () => {
  test('決めた形にそろう（画像は順番どおり・知らない項目は捨てる）', () => {
    const r = M.sanitizePerson({ ...person(), surprise: 'x', __proto__: { admin: true } }, { nowMs: NOW });
    expect(r.ok).toBe(true);
    const { doc } = r;
    expect(doc).not.toHaveProperty('surprise');
    expect(doc.name).toBe('見本 太郎');
    expect(doc.updated_at).toBe('2026-12-08T02:00:00.000Z');
    expect(doc.contacts).toHaveLength(2);
    expect(doc.cards[0].images.map((im) => im.seq)).toEqual([1, 2]);
    expect(doc.cards[0].services).toEqual(['見本づくり', '見本の相談']);
    expect(doc.cards[0].website).toEqual({ url: 'https://example.co.jp', fact: '創業 30 年' });
    expect(doc.encounters[0].event).toEqual({ id: id(31), name: '見本の交流会', held_on: '2026-12-01', place: '神戸' });
  });

  test('名前が無くても受け取る（会社名だけの名刺）', () => {
    const r = M.sanitizePerson(person({ name: '  ', kana: null, roman: undefined }), { nowMs: NOW });
    expect(r.ok).toBe(true);
    expect(r.doc.name).toBeNull();
    expect(r.doc.kana).toBeNull();
  });

  test('番号がおかしいものは断る', () => {
    expect(M.sanitizePerson(null).code).toBe('invalid_person');
    expect(M.sanitizePerson(person({ id: '1' }), { nowMs: NOW }).code).toBe('invalid_person');
    expect(M.sanitizePerson(person({ owner_id: undefined }), { nowMs: NOW }).code).toBe('invalid_person');
    expect(M.sanitizePerson(person({ cards: [{ id: 'x' }] }), { nowMs: NOW }).code).toBe('invalid_card');
    expect(M.sanitizePerson(person({ cards: [{ id: id(21) }, { id: id(21) }] }), { nowMs: NOW }).code).toBe('invalid_card');
    expect(M.sanitizePerson(person({ cards: [{ id: id(21), images: [{ seq: 0 }] }] }), { nowMs: NOW }).code).toBe('invalid_card_image');
    expect(M.sanitizePerson(person({ cards: [{ id: id(21), images: [{ seq: 1 }, { seq: 1 }] }] }), { nowMs: NOW }).code).toBe('invalid_card_image');
    expect(M.sanitizePerson(person({ encounters: [{ met_on: '2026-02-30' }] }), { nowMs: NOW }).code).toBe('invalid_encounter');
  });

  test('更新時刻が読めない・未来すぎるものは断る（未来の時刻で保存すると、以後の正しい知らせが古い扱いになる）', () => {
    expect(M.sanitizePerson(person({ updated_at: 'きのう' }), { nowMs: NOW }).code).toBe('invalid_updated_at');
    expect(M.sanitizePerson(person({ updated_at: undefined }), { nowMs: NOW }).code).toBe('invalid_updated_at');
    expect(M.sanitizePerson(person({ updated_at: new Date(NOW + 11 * 60 * 1000).toISOString() }), { nowMs: NOW }).code).toBe('updated_at_in_future');
    expect(M.sanitizePerson(person({ updated_at: new Date(NOW + 9 * 60 * 1000).toISOString() }), { nowMs: NOW }).ok).toBe(true);
  });

  test('日本時間つきの時刻も、同じ瞬間として読む', () => {
    const r = M.sanitizePerson(person({ updated_at: '2026-12-08T11:00:00+09:00' }), { nowMs: NOW });
    expect(r.doc.updated_at).toBe('2026-12-08T02:00:00.000Z');
  });

  test('多すぎるものは断り、長すぎる文字は切る', () => {
    const many = (n, f) => Array.from({ length: n }, (_, i) => f(i));
    expect(M.sanitizePerson(person({ contacts: many(41, (i) => ({ kind: 'tel', value: String(i) })) }), { nowMs: NOW }).code).toBe('too_many_contacts');
    expect(M.sanitizePerson(person({ cards: many(31, (i) => ({ id: id(1000 + i) })) }), { nowMs: NOW }).code).toBe('too_many_cards');
    expect(M.sanitizePerson(person({ encounters: many(101, () => ({ met_on: '2026-12-01' })) }), { nowMs: NOW }).code).toBe('too_many_encounters');
    expect(M.sanitizePerson(person({ contacts: 'x' }), { nowMs: NOW }).code).toBe('too_many_contacts');
    const r = M.sanitizePerson(person({ name: 'あ'.repeat(500), memo: `メモ\u0000\u0007です` }), { nowMs: NOW });
    expect(r.doc.name).toHaveLength(200);
    expect(r.doc.memo).toBe('メモです');
  });

  test('連絡先: 値が空のものは捨て、知らない種類は other にする', () => {
    const r = M.sanitizePerson(person({ contacts: [{ kind: 'fax', value: '03-1111-1111' }, { kind: 'tel', value: '  ' }, 'x', { kind: 'line', value: 'mihon' }] }), { nowMs: NOW });
    expect(r.doc.contacts.map((c) => [c.kind, c.value])).toEqual([['other', '03-1111-1111'], ['line', 'mihon']]);
  });

  test('extra は小さな JSON だけ持つ。大きすぎれば捨てる', () => {
    expect(M.sanitizePerson(person({ extra: { tag: 'bni' } }), { nowMs: NOW }).doc.extra).toEqual({ tag: 'bni' });
    expect(M.sanitizePerson(person({ extra: { big: 'x'.repeat(9000) } }), { nowMs: NOW }).doc.extra).toBeNull();
    expect(M.sanitizePerson(person({ extra: 'text' }), { nowMs: NOW }).doc.extra).toBeNull();
  });
});

describe('表に入れる行', () => {
  test('一覧用の列: 会社と肩書きは新しい名刺から、連絡先は最初のもの、会った日は新しいもの', () => {
    const { doc } = M.sanitizePerson(person({
      cards: [
        { id: id(21), company: '古い会社', title: '課長', captured_at: '2026-01-01T00:00:00Z' },
        { id: id(22), company: '新しい会社', title: null, captured_at: '2026-12-01T00:00:00Z' },
      ],
      encounters: [
        { met_on: '2026-01-10', event: { name: '新年会' } },
        { met_on: '2026-12-01', event: { name: '見本の交流会' } },
      ],
    }), { nowMs: NOW });
    const row = M.buildPersonRow(doc, { nowIso: '2026-12-08T03:00:00.000Z' });
    expect(row).toMatchObject({
      id: id(1), source_owner_id: id(9), name: '見本 太郎', name_kana: 'みほん たろう', name_roman: 'Taro Mihon',
      company: '新しい会社', job_title: '課長', primary_email: 'taro@example.co.jp', primary_phone: '03-0000-0000',
      last_met_on: '2026-12-01', last_event_name: '見本の交流会', card_count: 2,
      payload_version: 1, source_updated_at: '2026-12-08T02:00:00.000Z', received_at: '2026-12-08T03:00:00.000Z', deleted_at: null,
    });
    expect(row.payload).toBe(doc);
  });

  test('名刺も連絡先も会った記録も無い人', () => {
    const { doc } = M.sanitizePerson(person({ contacts: undefined, cards: null, encounters: [] }), { nowMs: NOW });
    expect(M.deriveColumns(doc)).toEqual({ company: null, job_title: null, primary_email: null, primary_phone: null, last_met_on: null, last_event_name: null, card_count: 0 });
  });

  test('画像の鍵と、内容に載っているかの照合', () => {
    const { doc } = M.sanitizePerson(person(), { nowMs: NOW });
    expect([...M.imageKeysOf(doc)].sort()).toEqual([`${id(21)}:1`, `${id(21)}:2`]);
    expect(M.listsImage(doc, id(21), 1)).toBe(true);
    expect(M.listsImage(doc, id(21), 3)).toBe(false);
    expect(M.listsImage(doc, id(22), 1)).toBe(false);
    expect(M.listsImage({}, id(21), 1)).toBe(false);
    expect(M.listsImage(null, id(21), 1)).toBe(false);
  });

  test('消された人の行は、番号と時刻だけ残して中身を空にする', () => {
    const r = M.sanitizeDelete({ id: id(1), owner_id: id(9), updated_at: '2026-12-08T02:30:00Z' }, { nowMs: NOW });
    expect(r.ok).toBe(true);
    const row = M.buildTombstoneRow(r, { nowIso: '2026-12-08T03:00:00.000Z' });
    expect(row).toMatchObject({ id: id(1), source_owner_id: id(9), name: null, company: null, primary_email: null, card_count: 0, payload: {}, source_updated_at: '2026-12-08T02:30:00.000Z', deleted_at: '2026-12-08T03:00:00.000Z' });
    expect(M.sanitizeDelete({ id: 'x', owner_id: id(9), updated_at: '2026-12-08T02:30:00Z' }).code).toBe('invalid_person');
    expect(M.sanitizeDelete({ id: id(1), owner_id: id(9) }, { nowMs: NOW }).code).toBe('invalid_updated_at');
  });
});

describe('名刺の画像', () => {
  const image = (over = {}) => ({ person_id: id(1), card_id: id(21), seq: 1, image_id: id(41), width: 1000, height: 600, data_url: dataUrl(PNG), ...over });

  test('中身から種類を決めて、組み立て直す（申告の種類は信じない）', () => {
    const r = M.sanitizeCardImage(image({ data_url: dataUrl(PNG, 'image/jpeg') }));
    expect(r.ok).toBe(true);
    expect(r.row).toMatchObject({ person_id: id(1), card_id: id(21), seq: 1, source_image_id: id(41), width: 1000, height: 600 });
    expect(r.row.image_data.startsWith('data:image/png;base64,')).toBe(true);
  });

  test('画像でないもの・GIF・大きすぎるもの・番号がおかしいものは断る', () => {
    expect(M.sanitizeCardImage(image({ data_url: `data:image/png;base64,${Buffer.from('<svg onload=alert(1)>').toString('base64')}` })).code).toBe('invalid_image');
    expect(M.sanitizeCardImage(image({ data_url: dataUrl(GIF, 'image/gif') })).code).toBe('invalid_image');
    expect(M.sanitizeCardImage(image({ data_url: 'https://example.com/a.png' })).code).toBe('invalid_image');
    expect(M.sanitizeCardImage(image({ data_url: dataUrl(Buffer.concat([PNG, Buffer.alloc(M.LIMITS.imageBytes)])) })).code).toBe('invalid_image');
    expect(M.sanitizeCardImage(image({ seq: 21 })).code).toBe('invalid_image');
    expect(M.sanitizeCardImage(image({ seq: '1' })).code).toBe('invalid_image');
    expect(M.sanitizeCardImage(image({ card_id: 'x' })).code).toBe('invalid_image');
    expect(M.sanitizeCardImage(null).code).toBe('invalid_image');
  });
});
