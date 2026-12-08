// routes/meishi-intake.js
// =============================================================
// 📇 名刺アプリからの受け皿（ADR 064）— 別システムからの受け取り口
//
// mount: server.js で app.use('/intake/meishi', require('./routes/meishi-intake')) を
//        セッション・認証・JSON 読み取りより前に置く（相手は人ではなく名刺アプリ。
//        ログインの代わりに、合言葉で作った署名で確かめる）。
//
//   POST /intake/meishi/v1
//     ヘッダー  X-Meishi-Timestamp: <UNIX 秒>
//               X-Meishi-Signature: v1=<HMAC-SHA256(合言葉, "<秒>.<本文そのまま>") の 16 進>
//     本文      { delivery_id, kind, sent_at, person | image }
//       kind = ping              … つながるか・表があるかを確かめるだけ
//              person.upsert     … 人 1 人ぶんの内容をまるごと（名刺・連絡先・会った記録つき）
//              person.delete     … 名刺アプリで人が消された
//              card_image.upsert … 名刺の画像 1 枚（先にその人が届いていること）
//     返事      200 { ok: true, result: 'pong' | 'applied' | 'stale', … }
//               4xx / 5xx { ok: false, code, error }
//
// - 合言葉（MEISHI_INTAKE_SECRET）が無いあいだは休眠（404）。表が無いあいだは 503。
// - 同じ知らせが 2 回届いても、届く順番が入れ替わっても、結果は同じになる
//   （人は「名刺アプリ側の更新時刻」が新しいものだけ反映する）。
// - ここは受け取るだけ。HFS の画面にはまだ出さない（だれに見せるかは表示の段で決める）。
// - 人の名前や連絡先をログに書かない（番号と結果だけ）。
// =============================================================

'use strict';

const express = require('express');

const supabase = require('../supabase');
const M = require('../utils/meishi-intake');
const { createMeishiIntakeRateLimit } = require('../utils/rate-limit');

const router = express.Router();

// 画像 1 枚（2MB）を base64 にすると約 2.7MB。それに少しの余裕
const BODY_LIMIT = '3mb';
// ping で「表があるか」を見るときに読む列（小さい列だけ。内容や画像は読まない）
const TABLE_PROBES = [['meishi_people', 'id'], ['meishi_card_images', 'card_id'], ['meishi_intake_log', 'id']];

const send = (res, status, body) => res.status(status).json(body);
const reject = (status, code, error) => ({ ok: false, status, code, error });
const isMissingTable = (err) => !!err && (err.code === '42P01' || err.code === 'PGRST205');
const isDuplicateKey = (err) => !!err && err.code === '23505';
const keyOf = (r) => `${r.card_id}:${r.seq}`;

class IntakeDbError extends Error {
  constructor(error, where) {
    super(`${where}: ${error && error.message ? error.message : 'db error'}`);
    this.dbError = error;
    this.where = where;
  }
}

/** DB の返事を開ける。エラーなら投げる（上でまとめて 503 / 500 にする） */
function must(result, where) {
  if (result.error) throw new IntakeDbError(result.error, where);
  return result.data;
}

// ----- 人の行を入れる（新しい知らせだけ） -----

/**
 * 手元より新しい（か同じ）知らせだけを反映する。
 * 届く順番が入れ替わっても、古い内容で新しい内容を上書きしない。
 * @returns {Promise<'applied'|'stale'>}
 */
async function applyPersonRow(row) {
  const tryUpdate = async () => must(
    await supabase.from('meishi_people').update(row).eq('id', row.id).lte('source_updated_at', row.source_updated_at).select('id'),
    'people.update',
  );
  if ((await tryUpdate()).length) return 'applied';
  const inserted = await supabase.from('meishi_people').insert(row).select('id');
  if (!inserted.error) return 'applied';
  if (!isDuplicateKey(inserted.error)) throw new IntakeDbError(inserted.error, 'people.insert');
  // その人の行はもうある: 同時に届いた別の知らせが先に入ったか、手元のほうが新しい
  return (await tryUpdate()).length ? 'applied' : 'stale';
}

/**
 * 画像を、いま届いた内容に合わせる。
 *   1. 内容に載っている名刺の画像が、ほかの人の持ち物になっていたら、この人へ移す（名刺アプリで名刺を別の人へ移したとき）
 *   2. この人の画像のうち、内容に載っていないものを消す（名刺を消した・撮り直して枚数が減った）
 *   3. 内容に載っているのに、まだ届いていない画像を返す（名刺アプリは、それだけ送ればよい）
 */
async function syncImages(doc) {
  const keys = M.imageKeysOf(doc);
  const cardIds = doc.cards.map((c) => c.id);
  if (cardIds.length) {
    must(await supabase.from('meishi_card_images').update({ person_id: doc.id }).in('card_id', cardIds).neq('person_id', doc.id), 'images.move');
  }
  const mine = must(await supabase.from('meishi_card_images').select('card_id, seq').eq('person_id', doc.id), 'images.list');
  const extraByCard = new Map();
  const have = new Set();
  for (const r of mine) {
    if (keys.has(keyOf(r))) { have.add(keyOf(r)); continue; }
    if (!extraByCard.has(r.card_id)) extraByCard.set(r.card_id, []);
    extraByCard.get(r.card_id).push(r.seq);
  }
  for (const [cardId, seqs] of extraByCard) {
    must(await supabase.from('meishi_card_images').delete().eq('person_id', doc.id).eq('card_id', cardId).in('seq', seqs), 'images.delete');
  }
  const missing = [];
  for (const c of doc.cards) for (const im of c.images) if (!have.has(`${c.id}:${im.seq}`)) missing.push({ card_id: c.id, seq: im.seq });
  return missing;
}

// ----- 知らせの種類ごとの処理 -----

async function handlePing() {
  const checks = await Promise.all(TABLE_PROBES.map(([table, column]) => supabase.from(table).select(column).limit(1)));
  checks.forEach((r, i) => must(r, `ping.${TABLE_PROBES[i][0]}`));
  return { ok: true, result: 'pong', extra: { payload_version: M.PAYLOAD_VERSION } };
}

async function handlePersonUpsert(body, allowlist) {
  const parsed = M.sanitizePerson(body.person);
  if (!parsed.ok) return reject(400, parsed.code, parsed.error);
  const { doc } = parsed;
  if (!M.isOwnerAllowed(allowlist, doc.owner_id)) return reject(403, 'owner_not_allowed', 'この利用者の分は、受け取らない設定です');
  const result = await applyPersonRow(M.buildPersonRow(doc));
  if (result !== 'applied') return { ok: true, result, personId: doc.id };
  return { ok: true, result, personId: doc.id, extra: { missing_images: await syncImages(doc) } };
}

async function handlePersonDelete(body, allowlist) {
  const parsed = M.sanitizeDelete(body.person);
  if (!parsed.ok) return reject(400, parsed.code, parsed.error);
  if (!M.isOwnerAllowed(allowlist, parsed.owner_id)) return reject(403, 'owner_not_allowed', 'この利用者の分は、受け取らない設定です');
  const result = await applyPersonRow(M.buildTombstoneRow(parsed));
  if (result === 'applied') must(await supabase.from('meishi_card_images').delete().eq('person_id', parsed.id), 'images.delete_all');
  return { ok: true, result, personId: parsed.id };
}

async function handleCardImage(body) {
  const parsed = M.sanitizeCardImage(body.image);
  if (!parsed.ok) return reject(400, parsed.code, parsed.error);
  const { row } = parsed;
  const person = must(await supabase.from('meishi_people').select('id, deleted_at, payload').eq('id', row.person_id).maybeSingle(), 'people.get');
  if (!person || person.deleted_at) return reject(409, 'person_not_found', 'その人がまだ届いていません。先に person.upsert を送ってください');
  if (!M.listsImage(person.payload, row.card_id, row.seq)) {
    return reject(409, 'image_not_listed', 'その人の内容に、この画像が載っていません。先に新しい person.upsert を送ってください');
  }
  must(await supabase.from('meishi_card_images').upsert({ ...row, received_at: new Date().toISOString() }, { onConflict: 'card_id,seq' }), 'images.upsert');
  return { ok: true, result: 'applied', personId: row.person_id };
}

/** 受け取りの記録（番号と結果だけ）。記録に失敗しても、受け取り自体は成功のまま */
async function writeLog({ deliveryId, kind, personId, result }) {
  try {
    const r = await supabase.from('meishi_intake_log').insert({ delivery_id: deliveryId, kind, person_id: personId || null, result });
    // 同じ番号の知らせが 2 回届いたとき（送り直し）は、最初の 1 行だけ残す
    if (r.error && !isDuplicateKey(r.error)) console.warn('[meishi-intake] 記録に失敗:', r.error.code || '', r.error.message || '');
  } catch (e) {
    console.warn('[meishi-intake] 記録に失敗:', e && e.message);
  }
}

// ----- ルート -----

// 休眠: 合言葉が置かれるまで、この住所は無いものとして振る舞う
router.use((req, res, next) => {
  if (!M.isEnabled()) return send(res, 404, { ok: false, code: 'not_found' });
  return next();
});

// 回数制限（失敗した呼び出しだけ数える。合言葉の当て推量を止めるため）
router.use(createMeishiIntakeRateLimit());

// 本文を読む前に、署名のヘッダーの形と時刻だけ見る（関係のない呼び出しの本文を読み込まない）
function precheck(req, res, next) {
  const head = M.checkSignatureHeaders({ timestampHeader: req.get('x-meishi-timestamp'), signatureHeader: req.get('x-meishi-signature') });
  if (!head.ok) return send(res, 401, { ok: false, code: head.reason });
  return next();
}

router.post('/v1', precheck, express.raw({ type: () => true, limit: BODY_LIMIT }), async (req, res) => {
  const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  const verified = M.verifySignature({
    secrets: M.parseSecrets(process.env.MEISHI_INTAKE_SECRET),
    timestampHeader: req.get('x-meishi-timestamp'),
    signatureHeader: req.get('x-meishi-signature'),
    rawBody,
  });
  if (!verified.ok) return send(res, 401, { ok: false, code: verified.reason });

  const parsed = M.parseEnvelope(rawBody);
  if (!parsed.ok) return send(res, 400, { ok: false, code: parsed.code, error: parsed.error });
  const { delivery_id: deliveryId, kind, body } = parsed.envelope;

  try {
    const allowlist = M.parseOwnerAllowlist(process.env.MEISHI_INTAKE_OWNER_IDS);
    let out;
    if (kind === 'ping') out = await handlePing();
    else if (kind === 'person.upsert') out = await handlePersonUpsert(body, allowlist);
    else if (kind === 'person.delete') out = await handlePersonDelete(body, allowlist);
    else out = await handleCardImage(body);

    if (!out.ok) return send(res, out.status, { ok: false, code: out.code, error: out.error });
    if (kind !== 'ping') await writeLog({ deliveryId, kind, personId: out.personId, result: out.result });
    return send(res, 200, { ok: true, result: out.result, delivery_id: deliveryId, ...(out.extra || {}) });
  } catch (e) {
    const dbError = e instanceof IntakeDbError ? e.dbError : null;
    if (isMissingTable(dbError)) {
      return send(res, 503, { ok: false, code: 'not_ready', error: '受け皿の表がまだありません（migrations/2026-12-08_meishi_intake.sql を適用してください）' });
    }
    console.error('[meishi-intake] 失敗:', kind, deliveryId, e instanceof IntakeDbError ? `${e.where} ${dbError.code || ''}` : (e && e.message));
    return send(res, 500, { ok: false, code: 'server_error', error: '受け取りに失敗しました。時間をおいて送り直してください' });
  }
});

// この住所の下は、ほかのどこにもつながない（ログイン用の仕組みへ流さない）
router.use((req, res) => send(res, 404, { ok: false, code: 'not_found' }));

// 本文が大きすぎる・途中で切れた など
// eslint-disable-next-line no-unused-vars
router.use((err, req, res, next) => {
  if (err && (err.type === 'entity.too.large' || err.status === 413)) {
    return send(res, 413, { ok: false, code: 'too_large', error: '本文が大きすぎます（3MB まで）' });
  }
  if (err && err.status >= 400 && err.status < 500) return send(res, 400, { ok: false, code: 'bad_request', error: '本文を読めませんでした' });
  console.error('[meishi-intake] 失敗:', err && err.message);
  return send(res, 500, { ok: false, code: 'server_error', error: '受け取りに失敗しました。時間をおいて送り直してください' });
});

module.exports = router;
