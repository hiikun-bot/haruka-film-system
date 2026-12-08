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
    expect(M.sanitizePerson(person({ cards: [{ id: id(21), images: [{ id: id(41), seq: 0 }] }] }), { nowMs: NOW }).code).toBe('invalid_card_image');
    expect(M.sanitizePerson(person({ cards: [{ id: id(21), images: [{ id: id(41), seq: 1 }, { id: id(42), seq: 1 }] }] }), { nowMs: NOW }).code).toBe('invalid_card_image');
    expect(M.sanitizePerson(person({ encounters: [{ met_on: '2026-02-30' }] }), { nowMs: NOW }).code).toBe('invalid_encounter');
  });

  test('画像には、画像ごとの番号が要る（撮り直しを、番号が変わったことで見分けるため）。同じ番号を 2 か所に書けない', () => {
    const cards = (images, more = []) => [{ id: id(21), images }, ...more];
    expect(M.sanitizePerson(person({ cards: cards([{ seq: 1 }]) }), { nowMs: NOW }).code).toBe('invalid_card_image');
    expect(M.sanitizePerson(person({ cards: cards([{ id: 'x', seq: 1 }]) }), { nowMs: NOW }).code).toBe('invalid_card_image');
    expect(M.sanitizePerson(person({ cards: cards([{ id: id(41), seq: 1 }, { id: id(41), seq: 2 }]) }), { nowMs: NOW }).code).toBe('invalid_card_image');
    expect(M.sanitizePerson(person({ cards: cards([{ id: id(41), seq: 1 }], [{ id: id(22), images: [{ id: id(41), seq: 1 }] }]) }), { nowMs: NOW }).code).toBe('invalid_card_image');
    expect(M.sanitizePerson(person({ cards: cards([{ id: id(41), seq: 1 }], [{ id: id(22), images: [{ id: id(43), seq: 1 }] }]) }), { nowMs: NOW }).ok).toBe(true);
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
    expect(M.sanitizePerson(person({ updated_at: '2026-12-08T02:00:00.123456+00:00' }), { nowMs: NOW }).doc.updated_at).toBe('2026-12-08T02:00:00.123Z');
  });

  test('時差の書いていない時刻は受け取らない（サーバーの置き場所で読み方が変わるため）', () => {
    for (const v of ['2026-12-08T02:00:00', '2026-12-08 02:00:00', '2026-12-08', 'Tue, 08 Dec 2026 02:00:00 GMT', 1796695200000]) {
      expect(M.sanitizePerson(person({ updated_at: v }), { nowMs: NOW }).code).toBe('invalid_updated_at');
    }
    // 必須でない時刻（名刺を撮った時刻）は、読めなければ空にする
    const r = M.sanitizePerson(person({ cards: [{ id: id(21), captured_at: '2026-12-08T01:00:00' }] }), { nowMs: NOW });
    expect(r.doc.cards[0].captured_at).toBeNull();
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

  test('文字の片割れ（絵文字の半分など）は DB が受け付けないので、取り除く。切るときも文字の途中で割らない', () => {
    const r = M.sanitizePerson(person({ name: '見本\uD83D 太郎', memo: `${'あ'.repeat(4999)}😀😀` }), { nowMs: NOW });
    expect(r.ok).toBe(true);
    expect(r.doc.name.isWellFormed()).toBe(true);
    expect(r.doc.name).toBe('見本\uFFFD 太郎');
    expect(r.doc.memo.isWellFormed()).toBe(true);
    expect(r.doc.memo.length).toBeLessThanOrEqual(5000);
    expect(() => JSON.stringify(r.doc)).not.toThrow();
    expect(JSON.stringify(r.doc)).not.toMatch(/\\ud[89ab][0-9a-f]{2}(?!\\ud[c-f])/i);
  });

  test('リンクにすると危ない書き出し（javascript: など）の住所は入れない', () => {
    const r = M.sanitizePerson(person({
      contacts: [{ kind: 'url', value: ' JavaScript:alert(1)' }, { kind: 'url', value: 'data:text/html,x' }, { kind: 'url', value: 'https://example.co.jp' }, { kind: 'tel', value: '03-0000-0000' }],
      cards: [{ id: id(21), website: { url: 'javascript:alert(1)', fact: '創業 30 年' } }, { id: id(22), website: { url: 'vbscript:x' } }],
    }), { nowMs: NOW });
    expect(r.doc.contacts.map((c) => c.value)).toEqual(['https://example.co.jp', '03-0000-0000']);
    expect(r.doc.cards[0].website).toEqual({ url: null, fact: '創業 30 年' });
    expect(r.doc.cards[1].website).toBeNull();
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

  test('extra の中の、DB が受け付けない文字と危ない名前の項目は取り除く', () => {
    const extra = JSON.parse('{"tag":"a\\u0000b","half":"x\\ud83d","__proto__":{"admin":true},"constructor":1,"nest":{"prototype":1,"ok":["y\\u0000",2,null,true]},"bad\\u0000key":1}');
    const out = M.sanitizePerson(person({ extra }), { nowMs: NOW }).doc.extra;
    expect(out).toEqual({ tag: 'ab', half: 'x\uFFFD', nest: { ok: ['y', 2, null, true] } });
    expect(Object.keys(out)).toEqual(['tag', 'half', 'nest']);
    expect(JSON.stringify(out)).not.toContain('\\u0000');
    // 深すぎる入れ子は、途中から空にする（読み込みで固まらない）
    let deep = { v: 1 };
    for (let i = 0; i < 30; i++) deep = { d: deep };
    expect(JSON.stringify(M.sanitizePerson(person({ extra: deep }), { nowMs: NOW }).doc.extra)).not.toContain('"v"');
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
    expect([...M.imageMapOf(doc)]).toEqual([[`${id(21)}:1`, id(41)], [`${id(21)}:2`, id(42)]]);
    expect(M.listsImage(doc, id(21), 1, id(41))).toBe(true);
    // 同じ「何枚目」でも、画像の番号が違えば別の画像（撮り直す前のもの）
    expect(M.listsImage(doc, id(21), 1, id(42))).toBe(false);
    expect(M.listsImage(doc, id(21), 1, undefined)).toBe(false);
    expect(M.listsImage(doc, id(21), 3, id(41))).toBe(false);
    expect(M.listsImage(doc, id(22), 1, id(41))).toBe(false);
    expect(M.listsImage({}, id(21), 1, id(41))).toBe(false);
    expect(M.listsImage(null, id(21), 1, id(41))).toBe(false);
    expect(M.imageMapOf({ cards: [null, { id: id(21) }, { id: id(21), images: [null, { seq: 1 }] }] }).size).toBe(0);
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
    expect(M.sanitizeCardImage(image({ image_id: undefined })).code).toBe('invalid_image');
    expect(M.sanitizeCardImage(image({ image_id: 'x' })).code).toBe('invalid_image');
    expect(M.sanitizeCardImage(null).code).toBe('invalid_image');
  });
});
