// utils/meishi-intake.js
// =============================================================
// 📇 名刺アプリからの受け皿（ADR 064）— 純関数
//
// 名刺アプリ（別システム・人の情報の正本）が送ってくる知らせを、
//   1. 合言葉つきの署名で「本当に名刺アプリから来たか」確かめる
//   2. 中身を検査して、決めた形にそろえる（知らない項目は捨てる・長すぎる文字は切る）
// ここには DB もネットワークも出てこない（routes/meishi-intake.js が使う）。
// =============================================================

'use strict';

const crypto = require('crypto');
const SAFE_IMAGE = require('./safe-image');

const SIGNATURE_VERSION = 'v1';
// 送ってから届くまでに許す時刻のずれ（秒）。これを超えた知らせは、盗み見たものの使い回しとみなして断る
const TIMESTAMP_TOLERANCE_SEC = 300;
// 合言葉の最短の長さ。短い合言葉では受け皿を開けない
const MIN_SECRET_LENGTH = 32;
// 「更新時刻が未来すぎる」知らせを断る幅（ミリ秒）。未来の時刻で保存されると、以後の正しい知らせが古い扱いになる
const FUTURE_TOLERANCE_MS = 10 * 60 * 1000;
const PAYLOAD_VERSION = 1;

const KINDS = Object.freeze(['ping', 'person.upsert', 'person.delete', 'card_image.upsert']);
const CONTACT_KINDS = Object.freeze(['tel', 'email', 'web', 'line', 'sns', 'address', 'other']);
const CARD_KINDS = Object.freeze(['meishi', 'card', 'flyer', 'other']);

const LIMITS = Object.freeze({
  contacts: 40,
  cards: 30,
  imagesPerCard: 6,
  encounters: 100,
  services: 20,
  extraBytes: 8 * 1024,
  imageBytes: 2 * 1024 * 1024,
  imageSeqMax: 20,
});

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SIGNATURE_RE = /^v1=([0-9a-f]{64})$/;

// ----- 合言葉と署名 -----

/** 環境変数 MEISHI_INTAKE_SECRET を読む。カンマ区切りで複数置ける（入れ替えのあいだ、新旧どちらも通すため） */
function parseSecrets(value) {
  return String(value || '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length >= MIN_SECRET_LENGTH);
}

/** 受け皿が開いているか。合言葉（32 文字以上）が 1 つも無ければ閉じたまま */
function isEnabled(env = process.env) {
  return parseSecrets(env.MEISHI_INTAKE_SECRET).length > 0;
}

/** 署名を作る（送る側と同じ計算。テストと、送る側を作るときの見本） */
function sign({ secret, timestamp, rawBody }) {
  const h = crypto.createHmac('sha256', String(secret));
  h.update(`${timestamp}.`);
  h.update(Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody ?? ''), 'utf8'));
  return `${SIGNATURE_VERSION}=${h.digest('hex')}`;
}

/**
 * 署名のヘッダーが、形として正しいか・時刻が許す範囲かを見る（本文を読む前にできる検査）。
 * @returns {{ok: true, timestamp: string, signatureHex: string} | {ok: false, reason: 'bad_timestamp'|'timestamp_out_of_range'|'bad_signature'}}
 */
function checkSignatureHeaders({ timestampHeader, signatureHeader, nowMs = Date.now() }) {
  const ts = String(timestampHeader || '').trim();
  if (!/^\d{9,11}$/.test(ts)) return { ok: false, reason: 'bad_timestamp' };
  if (Math.abs(nowMs / 1000 - Number(ts)) > TIMESTAMP_TOLERANCE_SEC) return { ok: false, reason: 'timestamp_out_of_range' };
  const m = SIGNATURE_RE.exec(String(signatureHeader || '').trim().toLowerCase());
  if (!m) return { ok: false, reason: 'bad_signature' };
  return { ok: true, timestamp: ts, signatureHex: m[1] };
}

/**
 * 署名を確かめる。
 * @returns {{ok: true} | {ok: false, reason: 'no_secret'|'bad_timestamp'|'timestamp_out_of_range'|'bad_signature'}}
 */
function verifySignature({ secrets, timestampHeader, signatureHeader, rawBody, nowMs = Date.now() }) {
  if (!Array.isArray(secrets) || !secrets.length) return { ok: false, reason: 'no_secret' };
  const head = checkSignatureHeaders({ timestampHeader, signatureHeader, nowMs });
  if (!head.ok) return head;
  const given = Buffer.from(head.signatureHex, 'hex');
  let matched = false;
  for (const secret of secrets) {
    const expected = Buffer.from(sign({ secret, timestamp: head.timestamp, rawBody }).slice(SIGNATURE_VERSION.length + 1), 'hex');
    // 途中でやめない（合言葉が何番目かを、かかった時間から読み取られないように）
    if (expected.length === given.length && crypto.timingSafeEqual(expected, given)) matched = true;
  }
  return matched ? { ok: true } : { ok: false, reason: 'bad_signature' };
}

/**
 * 受け取ってよい「名刺アプリの利用者」の一覧（環境変数 MEISHI_INTAKE_OWNER_IDS・カンマ区切りの UUID）。
 * 空なら絞らない。何か書いてあれば、そこに載っている利用者の分だけ受け取る
 * （書きまちがいで読めない値しか無いときは、だれの分も受け取らない＝ゆるむ方向には倒さない）。
 */
function parseOwnerAllowlist(value) {
  const parts = String(value || '').split(',').map((s) => s.trim()).filter(Boolean);
  return { restricted: parts.length > 0, ids: new Set(parts.filter((s) => UUID_RE.test(s)).map((s) => s.toLowerCase())) };
}

/** その利用者の分を受け取ってよいか */
function isOwnerAllowed(allowlist, ownerId) {
  return !allowlist || !allowlist.restricted || allowlist.ids.has(String(ownerId || '').toLowerCase());
}

// ----- 値のそろえ方 -----

const fail = (code, error) => ({ ok: false, code, error });

// 片割れの文字（絵文字や「𠮷」の半分だけ）。DB（PostgreSQL）が受け付けないので、置き換える
const LONE_SURROGATE_RE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
const wellFormed = (s) => (typeof s.toWellFormed === 'function' ? s.toWellFormed() : s.replace(LONE_SURROGATE_RE, '�'));
// リンクにしたとき危ない書き出し（表示の段でも確かめるが、ここでも入れない）
const UNSAFE_SCHEME_RE = /^\s*(javascript|data|vbscript|file|blob)\s*:/i;

/** 文字をそろえる。制御文字と片割れの文字を取り、前後の空白を取り、長すぎれば文字の境目で切る。空なら null */
function text(v, max) {
  if (v === null || v === undefined) return null;
  if (typeof v !== 'string' && typeof v !== 'number') return null;
  // eslint-disable-next-line no-control-regex
  const s = wellFormed(String(v)).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
  if (!s) return null;
  if (s.length <= max) return s;
  // 文字の境目で切る（絵文字などを真ん中で割らない）
  let out = '';
  for (const ch of s) {
    if (out.length + ch.length > max) break;
    out += ch;
  }
  return out.trim() || null;
}

/** 住所（URL）や ID として使う文字。危ない書き出し（javascript: など）は入れない */
function linkText(v, max) {
  const s = text(v, max);
  return s && !UNSAFE_SCHEME_RE.test(s) ? s : null;
}

const uuid = (v) => (typeof v === 'string' && UUID_RE.test(v) ? v.toLowerCase() : null);

function isoDate(v) {
  if (typeof v !== 'string' || !DATE_RE.test(v)) return null;
  const d = new Date(`${v}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v ? null : v;
}

// 時刻は、必ず時差つき（Z か +09:00 など）。時差の無い時刻は、サーバーの置き場所で読み方が変わるので受け取らない
const ISO_TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/;

function isoTime(v) {
  if (typeof v !== 'string' || !ISO_TIME_RE.test(v)) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

const intOrNull = (v, min, max) => (Number.isInteger(v) && v >= min && v <= max ? v : null);

const isPlainObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const EXTRA_MAX_DEPTH = 8;

/** JSON の値を、DB に入れられる形にそろえる（片割れの文字・NUL・危ない名前の項目を取る） */
function cleanJson(v, depth = 0) {
  if (v === null || typeof v === 'boolean') return v;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string') return wellFormed(v).replace(/\u0000/g, '');
  if (typeof v !== 'object' || depth >= EXTRA_MAX_DEPTH) return null;
  if (Array.isArray(v)) return v.map((x) => cleanJson(x, depth + 1));
  const out = {};
  for (const [k, val] of Object.entries(v)) {
    if (UNSAFE_KEYS.has(k) || k.includes('\u0000') || wellFormed(k) !== k) continue;
    out[k] = cleanJson(val, depth + 1);
  }
  return out;
}

/** 決まっていない追加の項目（extra）。小さな JSON だけ、中身の意味は見ずに持つ */
function extraOf(v) {
  if (!isPlainObject(v)) return null;
  let json;
  try { json = JSON.stringify(cleanJson(v)); } catch (e) { return null; }
  return Buffer.byteLength(json, 'utf8') <= LIMITS.extraBytes ? JSON.parse(json) : null;
}

function listOf(v, max, code) {
  if (v === null || v === undefined) return { ok: true, list: [] };
  if (!Array.isArray(v)) return fail(code, `${code}: 配列ではありません`);
  if (v.length > max) return fail(code, `${code}: 多すぎます（上限 ${max}）`);
  return { ok: true, list: v };
}

/** 更新時刻（必須）。未来すぎるものは断る */
function updatedAtOf(v, nowMs) {
  const iso = isoTime(v);
  if (!iso) return fail('invalid_updated_at', 'updated_at が日時として読めません');
  if (new Date(iso).getTime() > nowMs + FUTURE_TOLERANCE_MS) return fail('updated_at_in_future', 'updated_at が未来の時刻です');
  return { ok: true, iso };
}

// ----- 1 通の外側 -----

/**
 * 受け取った本文（生のバイト列）を読む。
 * @returns {{ok: true, envelope: {delivery_id: string, kind: string, body: object}} | {ok: false, code, error}}
 */
function parseEnvelope(rawBody) {
  let body;
  try {
    body = JSON.parse(Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody ?? ''));
  } catch (e) {
    return fail('invalid_json', '本文が JSON として読めません');
  }
  if (!isPlainObject(body)) return fail('invalid_json', '本文が JSON のオブジェクトではありません');
  const deliveryId = uuid(body.delivery_id);
  if (!deliveryId) return fail('invalid_delivery_id', 'delivery_id（1 通ごとの番号）が UUID ではありません');
  if (!KINDS.includes(body.kind)) return fail('unknown_kind', 'kind が決めたもののどれでもありません');
  return { ok: true, envelope: { delivery_id: deliveryId, kind: body.kind, body } };
}

// ----- 人（person.upsert） -----

function sanitizeContact(c) {
  if (!isPlainObject(c)) return null;
  const value = linkText(c.value, 500);
  if (!value) return null;
  return {
    id: uuid(c.id),
    kind: CONTACT_KINDS.includes(c.kind) ? c.kind : 'other',
    value,
    label: text(c.label, 100),
    card_id: uuid(c.card_id),
  };
}

function sanitizeCard(c) {
  if (!isPlainObject(c)) return fail('invalid_card', 'cards の要素がオブジェクトではありません');
  const id = uuid(c.id);
  if (!id) return fail('invalid_card', 'cards[].id が UUID ではありません');
  const images = listOf(c.images, LIMITS.imagesPerCard, 'too_many_images');
  if (!images.ok) return images;
  const services = listOf(c.services, LIMITS.services, 'too_many_services');
  if (!services.ok) return services;
  const imgs = [];
  for (const im of images.list) {
    const seq = isPlainObject(im) ? intOrNull(im.seq, 1, LIMITS.imageSeqMax) : null;
    if (!seq) return fail('invalid_card_image', 'cards[].images[].seq は 1〜20 の整数です');
    if (imgs.some((x) => x.seq === seq)) return fail('invalid_card_image', 'cards[].images[].seq が重なっています');
    // 画像の番号は必須。撮り直し・差し替えを、この番号が変わったことで見分ける
    const imageId = uuid(im.id);
    if (!imageId) return fail('invalid_card_image', 'cards[].images[].id が UUID ではありません');
    imgs.push({ id: imageId, seq, width: intOrNull(im.width, 1, 20000), height: intOrNull(im.height, 1, 20000) });
  }
  const web = isPlainObject(c.website) ? { url: linkText(c.website.url, 500), fact: text(c.website.fact, 1000) } : null;
  return {
    ok: true,
    card: {
      id,
      kind: CARD_KINDS.includes(c.kind) ? c.kind : 'meishi',
      company: text(c.company, 200),
      title: text(c.title, 200),
      captured_at: isoTime(c.captured_at),
      event_id: uuid(c.event_id),
      catch_copy: text(c.catch_copy, 500),
      business_line: text(c.business_line, 1000),
      services: services.list.map((s) => text(s, 200)).filter(Boolean),
      website: web && (web.url || web.fact) ? web : null,
      images: imgs.sort((a, b) => a.seq - b.seq),
      extra: extraOf(c.extra),
    },
  };
}

function sanitizeEncounter(e) {
  if (!isPlainObject(e)) return fail('invalid_encounter', 'encounters の要素がオブジェクトではありません');
  const metOn = isoDate(e.met_on);
  if (!metOn) return fail('invalid_encounter', 'encounters[].met_on は YYYY-MM-DD の日付です');
  const ev = isPlainObject(e.event)
    ? { id: uuid(e.event.id), name: text(e.event.name, 200), held_on: isoDate(e.event.held_on), place: text(e.event.place, 200) }
    : null;
  return {
    ok: true,
    encounter: {
      id: uuid(e.id),
      met_on: metOn,
      note: text(e.note, 2000),
      card_id: uuid(e.card_id),
      event: ev && (ev.id || ev.name) ? ev : null,
    },
  };
}

/**
 * person.upsert の中身を検査して、保存する形（doc）にそろえる。
 * @returns {{ok: true, doc: object} | {ok: false, code, error}}
 */
function sanitizePerson(input, { nowMs = Date.now() } = {}) {
  if (!isPlainObject(input)) return fail('invalid_person', 'person がオブジェクトではありません');
  const id = uuid(input.id);
  if (!id) return fail('invalid_person', 'person.id が UUID ではありません');
  const ownerId = uuid(input.owner_id);
  if (!ownerId) return fail('invalid_person', 'person.owner_id が UUID ではありません');
  const updated = updatedAtOf(input.updated_at, nowMs);
  if (!updated.ok) return updated;

  const contacts = listOf(input.contacts, LIMITS.contacts, 'too_many_contacts');
  if (!contacts.ok) return contacts;
  const cards = listOf(input.cards, LIMITS.cards, 'too_many_cards');
  if (!cards.ok) return cards;
  const encounters = listOf(input.encounters, LIMITS.encounters, 'too_many_encounters');
  if (!encounters.ok) return encounters;

  const cardDocs = [];
  for (const c of cards.list) {
    const r = sanitizeCard(c);
    if (!r.ok) return r;
    if (cardDocs.some((x) => x.id === r.card.id)) return fail('invalid_card', 'cards[].id が重なっています');
    cardDocs.push(r.card);
  }
  // 画像の番号は、その人の中で 1 つずつ（同じ番号が 2 か所にあると、どちらの画像か決められない）
  const imageIds = cardDocs.flatMap((c) => c.images.map((im) => im.id));
  if (new Set(imageIds).size !== imageIds.length) return fail('invalid_card_image', 'cards[].images[].id が重なっています');
  const encounterDocs = [];
  for (const e of encounters.list) {
    const r = sanitizeEncounter(e);
    if (!r.ok) return r;
    encounterDocs.push(r.encounter);
  }

  return {
    ok: true,
    doc: {
      id,
      owner_id: ownerId,
      updated_at: updated.iso,
      name: text(input.name, 200),
      kana: text(input.kana, 200),
      roman: text(input.roman, 200),
      memo: text(input.memo, 4000),
      contacts: contacts.list.map(sanitizeContact).filter(Boolean),
      cards: cardDocs,
      encounters: encounterDocs,
      extra: extraOf(input.extra),
    },
  };
}

/** 一覧・検索のために、doc から取り出しておく列 */
function deriveColumns(doc) {
  const byNewest = [...doc.cards].sort((a, b) => String(b.captured_at || '').localeCompare(String(a.captured_at || '')));
  const firstContact = (kind) => (doc.contacts.find((c) => c.kind === kind) || {}).value || null;
  const lastMet = [...doc.encounters].sort((a, b) => b.met_on.localeCompare(a.met_on))[0] || null;
  return {
    company: (byNewest.find((c) => c.company) || {}).company || null,
    job_title: (byNewest.find((c) => c.title) || {}).title || null,
    primary_email: firstContact('email'),
    primary_phone: firstContact('tel'),
    last_met_on: lastMet ? lastMet.met_on : null,
    last_event_name: lastMet && lastMet.event ? lastMet.event.name : null,
    card_count: doc.cards.length,
  };
}

/** meishi_people に入れる 1 行 */
function buildPersonRow(doc, { nowIso = new Date().toISOString() } = {}) {
  return {
    id: doc.id,
    source_owner_id: doc.owner_id,
    name: doc.name,
    name_kana: doc.kana,
    name_roman: doc.roman,
    ...deriveColumns(doc),
    payload: doc,
    payload_version: PAYLOAD_VERSION,
    source_updated_at: doc.updated_at,
    received_at: nowIso,
    deleted_at: null,
  };
}

/**
 * 保存してある内容（payload）に載っている画像の一覧。鍵は「名刺の番号:何枚目」、値は画像の番号。
 * 同じ「何枚目」でも、画像の番号が違えば別の画像（撮り直し・差し替え）として扱う。
 */
function imageMapOf(payload) {
  const map = new Map();
  const cards = payload && Array.isArray(payload.cards) ? payload.cards : [];
  for (const c of cards) {
    if (!c || !Array.isArray(c.images)) continue;
    for (const im of c.images) if (im && im.id) map.set(`${c.id}:${im.seq}`, im.id);
  }
  return map;
}

/** 保存してある内容（payload）に、その名刺の・その何枚目に・その番号の画像が載っているか */
function listsImage(payload, cardId, seq, imageId) {
  return !!imageId && imageMapOf(payload).get(`${cardId}:${seq}`) === imageId;
}

// ----- 人を消す（person.delete） -----

function sanitizeDelete(input, { nowMs = Date.now() } = {}) {
  if (!isPlainObject(input)) return fail('invalid_person', 'person がオブジェクトではありません');
  const id = uuid(input.id);
  if (!id) return fail('invalid_person', 'person.id が UUID ではありません');
  const ownerId = uuid(input.owner_id);
  if (!ownerId) return fail('invalid_person', 'person.owner_id が UUID ではありません');
  const updated = updatedAtOf(input.updated_at, nowMs);
  if (!updated.ok) return updated;
  return { ok: true, id, owner_id: ownerId, updated_at: updated.iso };
}

/**
 * 消された人の行（中身は空にして、番号と時刻だけ残す）。
 * 行ごと消さないのは、消したあとに遅れて届いた古い知らせで、その人がよみがえらないようにするため。
 */
function buildTombstoneRow({ id, owner_id: ownerId, updated_at: updatedAt }, { nowIso = new Date().toISOString() } = {}) {
  return {
    id,
    source_owner_id: ownerId,
    name: null,
    name_kana: null,
    name_roman: null,
    company: null,
    job_title: null,
    primary_email: null,
    primary_phone: null,
    last_met_on: null,
    last_event_name: null,
    card_count: 0,
    payload: {},
    payload_version: PAYLOAD_VERSION,
    source_updated_at: updatedAt,
    received_at: nowIso,
    deleted_at: nowIso,
  };
}

// ----- 名刺の画像（card_image.upsert） -----

function sanitizeCardImage(input) {
  if (!isPlainObject(input)) return fail('invalid_image', 'image がオブジェクトではありません');
  const personId = uuid(input.person_id);
  const cardId = uuid(input.card_id);
  if (!personId || !cardId) return fail('invalid_image', 'image.person_id / image.card_id が UUID ではありません');
  const seq = intOrNull(input.seq, 1, LIMITS.imageSeqMax);
  if (!seq) return fail('invalid_image', 'image.seq は 1〜20 の整数です');
  const imageId = uuid(input.image_id);
  if (!imageId) return fail('invalid_image', 'image.image_id が UUID ではありません');
  // 種類は申告ではなく中身の先頭で決める。GIF は名刺の画像には使わないので断る
  const parsed = SAFE_IMAGE.parseImageDataUrl(input.data_url, { maxBytes: LIMITS.imageBytes });
  if (!parsed || parsed.mime === 'image/gif') return fail('invalid_image', '画像が読めないか、大きすぎます（JPEG・PNG・WebP、2MB まで）');
  return {
    ok: true,
    row: {
      person_id: personId,
      card_id: cardId,
      seq,
      source_image_id: imageId,
      width: intOrNull(input.width, 1, 20000),
      height: intOrNull(input.height, 1, 20000),
      image_data: parsed.dataUrl,
    },
  };
}

module.exports = {
  SIGNATURE_VERSION,
  TIMESTAMP_TOLERANCE_SEC,
  MIN_SECRET_LENGTH,
  PAYLOAD_VERSION,
  KINDS,
  CONTACT_KINDS,
  CARD_KINDS,
  LIMITS,
  parseSecrets,
  isEnabled,
  sign,
  checkSignatureHeaders,
  verifySignature,
  parseOwnerAllowlist,
  isOwnerAllowed,
  parseEnvelope,
  sanitizePerson,
  deriveColumns,
  buildPersonRow,
  imageMapOf,
  listsImage,
  sanitizeDelete,
  buildTombstoneRow,
  sanitizeCardImage,
};
