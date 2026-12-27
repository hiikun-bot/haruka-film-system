// routes/yoyaku-intake.js
// =============================================================
// 📅→🧠 予約サービスからの受け取り口（ADR 072）。予約が確定したら、話すことのマインドマップを用意する
//
// mount: server.js で /intake/yoyaku を、セッション・認証・JSON 読み取りより前に置く（相手は別システム。署名で確かめる）。
//   POST /intake/yoyaku/v1
//     X-Yoyaku-Timestamp: <UNIX 秒> / X-Yoyaku-Signature: v1=<HMAC-SHA256(合言葉, "<秒>.<本文>")>
//     { id, version, status: 'confirmed'|'cancelled', name, start, page, company, message, group, place, url, guests, history }
//   返事 200 { ok:true, result: 'created'|'updated'|'same'|'stale'|'removed'|'kept'|'skipped' }
//
// - YOYAKU_INTAKE_SECRET（32文字以上）と YOYAKU_INTAKE_OWNER_ID（マップの持ち主）がそろうまで休眠（404）。
// - 同じ予約は1枚だけ（owner_id + source_key が一意）。何度届いても、順番が入れ替わっても同じ結果になる。
// - 本人が書き足した内容は上書きしない。日程変更で直すのは日時・会議URLと、自動で付けた題名のままのときの題名だけ。
//   キャンセルでは、だれも触っていないマップだけ片づけ、書き足してあれば題名に印を付けて残す。本人が消したものは作り直さない。
// - 名前や内容をログに書かない。
// =============================================================
'use strict';
const express = require('express');
const supabase = require('../supabase');
const S = require('../utils/meishi-intake');
const Y = require('../utils/yoyaku-intake');
const { meetingTitle } = require('../utils/mindmap');
const { createFailureLimiter } = require('../utils/rate-limit');

const router = express.Router();
const failures = createFailureLimiter({ name: 'yoyaku-intake', windowMs: 60 * 1000, limit: 60 });
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COLS = 'id, title, data, meeting_at, meeting_url, rev, deleted_at, source_version, auto_rev, auto_title';
const CANCEL_MARK = '【キャンセル】';
const table = () => supabase.from('mindmaps');
const must = ({ data, error }) => { if (error) throw error; return data; };

async function create(owner, b) {
  const key = Y.pickTemplate(b);
  const list = must(await table().select('id, title').eq('owner_id', owner).eq('is_template', true).is('deleted_at', null).order('updated_at', { ascending: false }).limit(200));
  const own = Y.ownTemplate(list, key);
  const src = own && must(await table().select('data, slides_url').eq('id', own.id).eq('owner_id', owner).maybeSingle());
  // 自分のテンプレートが大きすぎて予約の枝を足せないときは、はじめから入っているものを使う
  let map = Y.buildMap(b, key, src && src.data);
  if (!map.data) map = Y.buildMap(b, key, null);
  const { error } = await table().insert({
    owner_id: owner, title: map.title, data: map.data, shared: false, is_template: false,
    meeting_at: new Date(b.start).toISOString(), meeting_url: b.url || null, slides_url: (src && src.slides_url) || null,
    source_key: b.key, source_version: b.version, auto_rev: 1, auto_title: map.title,
  }).select('id').single();
  if (!error) return 'created';
  if (error.code === '23505') return null; // 同時に届いた同じ予約が先に入った。読み直す
  throw error;
}

async function apply(owner, b) {
  for (let i = 0; i < 4; i++) {
    const cur = must(await table().select(COLS).eq('owner_id', owner).eq('source_key', b.key).maybeSingle());
    if (!cur) {
      if (b.status === 'cancelled') return 'skipped';
      const r = await create(owner, b);
      if (r) return r;
      continue;
    }
    if (cur.deleted_at) return 'skipped';
    if (cur.source_version > b.version) return 'stale';
    const untouched = cur.rev === cur.auto_rev;
    const set = { source_version: b.version };
    let result = 'updated';
    if (b.status === 'cancelled') {
      if (untouched) { set.deleted_at = new Date().toISOString(); result = 'removed'; }
      else {
        if (cur.title.startsWith(CANCEL_MARK)) return 'kept';
        set.title = (CANCEL_MARK + cur.title).slice(0, 200); result = 'kept';
      }
    } else {
      const at = new Date(b.start).toISOString();
      const moved = !cur.meeting_at || Date.parse(cur.meeting_at) !== b.start;
      const url = b.url || cur.meeting_url;
      if (!moved && url === cur.meeting_url) return 'same';
      set.meeting_at = at; set.meeting_url = url;
      if (moved && cur.auto_title) {
        // 種類（面接・定例など）は最初に決めたまま、日時だけ付け替える
        const next = cur.auto_title.replace(/^\d+\/\d+ \d+:\d+/, meetingTitle({ at }));
        if (cur.title === cur.auto_title) set.title = next;
        if (cur.data.t === cur.auto_title) set.data = { ...cur.data, t: next };
        if (set.title) set.auto_title = next;
      }
    }
    set.rev = cur.rev + 1;
    if (untouched) set.auto_rev = set.rev;
    set.updated_at = new Date().toISOString();
    // 本人の保存と重なったら、読み直してやり直す
    if (must(await table().update(set).eq('id', cur.id).eq('owner_id', owner).eq('rev', cur.rev).is('deleted_at', null).select('id').maybeSingle())) return result;
  }
  throw new Error('保存が重なりました');
}

const no = (res, status, code) => res.status(status).json({ ok: false, code });
router.use((req, res, next) => (S.parseSecrets(process.env.YOYAKU_INTAKE_SECRET).length && UUID_RE.test(process.env.YOYAKU_INTAKE_OWNER_ID || '') ? next() : no(res, 404, 'not_found')));
router.use(failures.guard);
const headers = req => ({ timestampHeader: req.get('x-yoyaku-timestamp'), signatureHeader: req.get('x-yoyaku-signature') });
const denied = (req, res, reason) => { failures.fail(req); return no(res, 401, reason); };
router.post('/v1', (req, res, next) => {
  const h = S.checkSignatureHeaders(headers(req));
  return h.ok ? next() : denied(req, res, h.reason);
}, express.raw({ type: () => true, limit: '64kb', inflate: false }), async (req, res) => {
  const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  const v = S.verifySignature({ secrets: S.parseSecrets(process.env.YOYAKU_INTAKE_SECRET), ...headers(req), rawBody });
  if (!v.ok) return denied(req, res, v.reason);
  const b = Y.parseBooking(rawBody.toString('utf8'));
  if (!b) return no(res, 400, 'bad_request');
  try { return res.json({ ok: true, result: await apply(process.env.YOYAKU_INTAKE_OWNER_ID.toLowerCase(), b) }); } catch (e) {
    console.error('[yoyaku-intake] 失敗:', e && (e.code || e.message));
    return no(res, 500, 'server_error');
  }
});
router.use((req, res) => { failures.fail(req); return no(res, 404, 'not_found'); });
// eslint-disable-next-line no-unused-vars
router.use((err, req, res, next) => { failures.fail(req); return no(res, err && err.status === 413 ? 413 : 400, 'bad_request'); });

module.exports = router;
