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
//   （人は「名刺アプリ側の更新時刻」が新しいものだけ反映する。消された人は、より新しい知らせでだけ戻る）。
// - 画像は「名刺の番号・何枚目・画像の番号」の 3 つで見分ける（撮り直したら画像の番号が変わる）。
// - 同じ人の知らせは、送る側が 1 通ずつ順番に送る約束（ADR 064）。ここは 1 つの取引にまとめていないので、
//   同時に届いたときに壊れないよう、書いたあとで読み直して確かめる作りにしている。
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
const timeOf = (v) => { const t = Date.parse(v); return Number.isNaN(t) ? 0 : t; };
// 画像の持ち主を確かめるときに読む列（画像の中身は読まない）
const IMAGE_KEY_COLUMNS = 'card_id, seq, person_id, source_image_id';
const PERSON_CLAIM_COLUMNS = 'id, deleted_at, source_updated_at, payload';

// 署名を通る前の失敗だけ数える（合言葉の当て推量を止める。正しい知らせは何通でも数えない）
const failures = createMeishiIntakeRateLimit();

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
 * 手元より新しい知らせだけを反映する。届く順番が入れ替わっても、古い内容で新しい内容を上書きしない。
 *   - 手元の行が生きている → 新しいか、同じ時刻なら反映（同じ知らせの送り直しは、同じ結果になる）
 *   - 手元の行が消されている → 内容の知らせは「より新しい」ときだけ反映
 *     （消したのと同じ時刻の古い知らせが送り直されても、よみがえらせない）
 *   - 「消した」の知らせ → 新しいか、同じ時刻なら反映（何度届いても、消えたまま）
 * @returns {Promise<'applied'|'stale'>}
 */
async function applyPersonRow(row) {
  const target = () => supabase.from('meishi_people').update(row).eq('id', row.id);
  const hit = async (query, where) => must(await query.select('id'), where).length > 0;
  const tryUpdate = async () => {
    if (row.deleted_at) return hit(target().lte('source_updated_at', row.source_updated_at), 'people.update');
    if (await hit(target().is('deleted_at', null).lte('source_updated_at', row.source_updated_at), 'people.update')) return true;
    return hit(target().not('deleted_at', 'is', null).lt('source_updated_at', row.source_updated_at), 'people.revive');
  };
  if (await tryUpdate()) return 'applied';
  const inserted = await supabase.from('meishi_people').insert(row).select('id');
  if (!inserted.error) return 'applied';
  if (!isDuplicateKey(inserted.error)) throw new IntakeDbError(inserted.error, 'people.insert');
  // その人の行はもうある: 同時に届いた別の知らせが先に入ったか、手元のほうが新しい
  return (await tryUpdate()) ? 'applied' : 'stale';
}

/** その人が、その画像の持ち主だと言えるか（生きていて、保存してある内容に、その番号の画像が載っている） */
const claims = (person, r) => !!person && !person.deleted_at && M.listsImage(person.payload, r.card_id, r.seq, r.source_image_id);
/** 持ち主が、相手より新しい（か同じ）内容で、その画像を持っているか。そうなら取り上げない */
const ownerKeeps = (owner, r, other) => claims(owner, r) && timeOf(owner.source_updated_at) >= timeOf(other.source_updated_at);

/**
 * その人の画像を、保存してある最新の内容に合わせる（いま届いた知らせの内容ではなく、保存してある内容に合わせる。
 * 同じ人の知らせが重なって届いたとき、古いほうの後始末が、新しい内容の画像を消さないように）。
 *   1. この人の画像のうち、内容に載っていないもの・画像の番号が違うもの（撮り直す前の画像）を消す
 *   2. 内容に載っている画像を、ほかの人が持っていたら、この人へ移す（名刺アプリで名刺を別の人へ移したとき）。
 *      ただし、持ち主のほうが新しい内容でその画像を持っているなら、移さない（遅れて届いた古い知らせで取り戻さない）
 *   3. 内容に載っているのに、まだ届いていない画像を返す（名刺アプリは、それだけ送ればよい）
 */
async function syncImages(personId) {
  const images = () => supabase.from('meishi_card_images');
  // 先に画像の一覧、あとで内容を読む（この順なら、間に新しい内容と画像が届いても、古い内容に合わせて消さない）
  const mine = must(await images().select(IMAGE_KEY_COLUMNS).eq('person_id', personId), 'images.list');
  const me = must(await supabase.from('meishi_people').select(PERSON_CLAIM_COLUMNS).eq('id', personId).maybeSingle(), 'people.get');
  if (!me || me.deleted_at) {
    // 間に、その人が消された
    must(await images().delete().eq('person_id', personId), 'images.delete_all');
    return [];
  }
  const want = M.imageMapOf(me.payload);
  const have = new Set();
  const dropIds = [];
  for (const r of mine) {
    if (want.get(keyOf(r)) === r.source_image_id) have.add(keyOf(r));
    else dropIds.push(r.source_image_id);
  }
  if (dropIds.length) must(await images().delete().eq('person_id', personId).in('source_image_id', dropIds), 'images.delete');

  const cardIds = [...new Set([...want.keys()].map((k) => k.split(':')[0]))];
  const others = cardIds.length
    ? must(await images().select(IMAGE_KEY_COLUMNS).in('card_id', cardIds).neq('person_id', personId), 'images.list_others')
    : [];
  const kept = new Set();
  if (others.length) {
    const owners = must(await supabase.from('meishi_people').select(PERSON_CLAIM_COLUMNS).in('id', [...new Set(others.map((r) => r.person_id))]), 'people.owners');
    const ownerById = new Map(owners.map((o) => [o.id, o]));
    for (const r of others) {
      if (ownerKeeps(ownerById.get(r.person_id), r, me)) { kept.add(keyOf(r)); continue; }
      // 別の画像（撮り直す前のもの など）は移さない。新しい画像が届いたときに置き換わる
      if (want.get(keyOf(r)) !== r.source_image_id) continue;
      must(await images().update({ person_id: personId })
        .eq('card_id', r.card_id).eq('seq', r.seq).eq('person_id', r.person_id).eq('source_image_id', r.source_image_id), 'images.move');
      have.add(keyOf(r));
    }
  }

  const missing = [];
  for (const [key, imageId] of want) {
    if (have.has(key) || kept.has(key)) continue;
    const [cardId, seq] = key.split(':');
    missing.push({ card_id: cardId, seq: Number(seq), image_id: imageId });
  }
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
  return { ok: true, result, personId: doc.id, extra: { missing_images: await syncImages(doc.id) } };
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
  const images = () => supabase.from('meishi_card_images');
  const getPerson = async (pid, where) => must(await supabase.from('meishi_people').select(PERSON_CLAIM_COLUMNS).eq('id', pid).maybeSingle(), where);
  const notFound = () => reject(409, 'person_not_found', 'その人がまだ届いていません。先に person.upsert を送ってください');
  const notListed = () => reject(409, 'image_not_listed', 'その人の内容に、この画像が載っていません。先に新しい person.upsert を送ってください');
  const listed = (p) => M.listsImage(p.payload, row.card_id, row.seq, row.source_image_id);

  const person = await getPerson(row.person_id, 'people.get');
  if (!person || person.deleted_at) return notFound();
  if (!listed(person)) return notListed();

  // その場所（名刺の何枚目）の画像を、ほかの人が新しい内容で持っているなら、取り上げない
  const existing = must(await images().select(IMAGE_KEY_COLUMNS).eq('card_id', row.card_id).eq('seq', row.seq).maybeSingle(), 'images.get');
  if (existing && existing.person_id !== row.person_id) {
    const owner = await getPerson(existing.person_id, 'people.get_owner');
    if (ownerKeeps(owner, existing, person)) {
      return reject(409, 'image_owned_by_other', 'この名刺の画像は、いまは別の人のものです。先に新しい person.upsert を送ってください');
    }
  }

  must(await images().upsert({ ...row, received_at: new Date().toISOString() }, { onConflict: 'card_id,seq' }), 'images.upsert');

  // 書いている間に、その人が消された・内容が変わった（画像が外れた・撮り直された）なら、いま書いた画像を取り消す
  const after = await getPerson(row.person_id, 'people.recheck');
  if (!after || after.deleted_at || !listed(after)) {
    must(await images().delete()
      .eq('card_id', row.card_id).eq('seq', row.seq).eq('person_id', row.person_id).eq('source_image_id', row.source_image_id), 'images.undo');
    return !after || after.deleted_at ? notFound() : notListed();
  }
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

// 回数制限（署名を通る前の失敗だけ数える。上限に達した接続元は、窓が明けるまで 429）
router.use(failures.guard);

// 本文を読む前に、署名のヘッダーの形と時刻だけ見る（関係のない呼び出しの本文を読み込まない）
function precheck(req, res, next) {
  const head = M.checkSignatureHeaders({ timestampHeader: req.get('x-meishi-timestamp'), signatureHeader: req.get('x-meishi-signature') });
  if (!head.ok) {
    failures.fail(req);
    return send(res, 401, { ok: false, code: head.reason });
  }
  return next();
}

// 本文は、届いたそのままのバイト列で読む（署名を確かめるため。圧縮された本文は受け取らない）
router.post('/v1', precheck, express.raw({ type: () => true, limit: BODY_LIMIT, inflate: false }), async (req, res) => {
  const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  const verified = M.verifySignature({
    secrets: M.parseSecrets(process.env.MEISHI_INTAKE_SECRET),
    timestampHeader: req.get('x-meishi-timestamp'),
    signatureHeader: req.get('x-meishi-signature'),
    rawBody,
  });
  if (!verified.ok) {
    failures.fail(req);
    return send(res, 401, { ok: false, code: verified.reason });
  }
  // ここから先は、正しい署名つきの知らせ。中身の不備で断っても、回数には数えない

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
router.use((req, res) => {
  failures.fail(req);
  return send(res, 404, { ok: false, code: 'not_found' });
});

// 本文が大きすぎる・途中で切れた など
// eslint-disable-next-line no-unused-vars
router.use((err, req, res, next) => {
  // 本文を読めなかった（署名を確かめる前）。これも失敗として数える
  if (err && (err.type === 'entity.too.large' || err.status === 413)) {
    failures.fail(req);
    return send(res, 413, { ok: false, code: 'too_large', error: '本文が大きすぎます（3MB まで）' });
  }
  if (err && err.status >= 400 && err.status < 500) {
    failures.fail(req);
    return send(res, 400, { ok: false, code: 'bad_request', error: '本文を読めませんでした（圧縮せずに送ってください）' });
  }
  console.error('[meishi-intake] 失敗:', err && err.message);
  return send(res, 500, { ok: false, code: 'server_error', error: '受け取りに失敗しました。時間をおいて送り直してください' });
});

// テスト用: 失敗の回数を消す
router.resetFailureCount = failures.reset;

module.exports = router;
