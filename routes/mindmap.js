// routes/mindmap.js
// =============================================================
// 🧠 マインドマップ API（ADR 070）
//
// mount: server.js で app.use('/api/haruka/mindmaps', …) を harukaRouter より前に置く。
//
//   GET    /              … { mine, shared }（木は入れず、大項目の先頭5つの文字だけを preview で返す。shared = ほかの人が公開したもの）
//   POST   /              … 新規 { title, data, is_template, meeting_at, meeting_url, slides_url }
//   GET    /:id           … 1件（自分のもの、または公開中のもの）
//   PUT    /:id           … 保存 { rev, …変えた項目 }。rev が違えば 409（ほかの画面で更新された）
//   POST   /:id/copy      … 自分用に写す（公開中のものも可）。チェックは外れる
//   DELETE /:id           … 削除（deleted_at を入れるだけ）
//   POST   /:id/restore   … 削除を取り消す
//
//   GET    /mac           … 声・AIが使えるか { ok, phone }。最高管理者だけ ok になる
//   POST   /mac           … 本人のMacとつなぐ鍵を作る { phone }。1人1台。作り直すと前の鍵は使えない
//   DELETE /mac           … つなぐのをやめる（鍵を捨てる）
//
// mount: app.use('/api/mindmap-mac', router.mac)。本人のMacの道具（tools/mindmap-mac）が、ログインの代わりに鍵（Authorization: Bearer）で使う。
//   /maps/…               … 上と同じもの（本人のマップだけを読み書き）
//   /app/<file>           … 画面のファイル。ハルカトークの「マップ」でも、いつも本番と同じ画面を出すため
//
// 権限: 面談・面接の内容が入るので、本人だけが見られるのが既定。admin も例外にしない（ADR 032 と同じ考え方）。
//   書き込みは必ず .eq('owner_id', req.user.id)。本人が shared=true にしたものだけ、ログインした人が「見る・写す」をできる。
// =============================================================
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const express = require('express');
const supabase = require('../supabase');
const { requireAuth, requireSuperAdmin, isSuperAdminUser } = require('../auth');
const M = require('../utils/mindmap');

const maps = express.Router();

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_BYTES = 1024 * 1024;
const LIST_COLS = 'id, owner_id, title, is_template, shared, meeting_at, updated_at';
const PREVIEW_COLS = LIST_COLS + ', ' + Array.from({ length: 5 }, (_, i) => `b${i}:data->c->${i}->>t`).join(', ');
const MINE_COLS = PREVIEW_COLS + ', meeting_url';   // 会議のリンクは本人の一覧だけ（会議から、準備したマップを見つけるため）
const listOut = (r, uid) => {
  const row = { ...r };
  const preview = Array.from({ length: 5 }, (_, i) => { const v = row[`b${i}`]; delete row[`b${i}`]; return v; }).filter(v => typeof v === 'string' && v.trim());
  return { ...out(row, uid), preview };
};
const FULL_COLS = LIST_COLS + ', data, meeting_url, slides_url, rev';
const NOT_FOUND = { error: 'マインドマップが見つかりません（削除されたか、公開が終わっています）' };

const isMissingTable = (e) => !!e && (e.code === '42P01' || e.code === 'PGRST205');
function fail(res, e) {
  if (isMissingTable(e)) return res.status(503).json({ error: 'マインドマップの保存場所がまだ準備できていません（管理者がデータベースに追加すると使えます）' });
  console.error('[mindmap]', e && (e.message || e));
  return res.status(500).json({ error: 'マインドマップの処理に失敗しました。少し待ってからもう一度お試しください' });
}
const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(e => fail(res, e));

/** 送られてきた項目だけを検査して、保存する形にする。おかしければ { error } */
function readBody(b) {
  const row = {};
  const body = b && typeof b === 'object' ? b : {};
  if (body.title !== undefined) {
    if (typeof body.title !== 'string') return { error: '題名が正しくありません' };
    row.title = body.title.trim().slice(0, M.MAX_TITLE) || '無題のマップ';
  }
  if (body.data !== undefined) {
    row.data = M.sanitizeTree(body.data);
    if (!row.data) return { error: `マップの形が正しくないか、大きすぎます（項目は${M.MAX_NODES}個まで）` };
    if (Buffer.byteLength(JSON.stringify(row.data)) > MAX_BYTES) return { error: 'マップが大きすぎて保存できません' };
  }
  for (const k of ['is_template', 'shared']) if (body[k] !== undefined) row[k] = body[k] === true;
  for (const k of ['meeting_url', 'slides_url']) {
    if (body[k] === undefined) continue;
    const url = M.safeUrl(body[k]);
    if (body[k] && !url) return { error: 'リンクは https:// から始まる形で入れてください' };
    row[k] = url || null;
  }
  if (body.meeting_at !== undefined) {
    const d = body.meeting_at ? new Date(body.meeting_at) : null;
    if (d && isNaN(d)) return { error: '日時が正しくありません' };
    row.meeting_at = d ? d.toISOString() : null;
  }
  return { row };
}
const out = (r, uid) => { const { owner_id: owner, ...rest } = r; return { ...rest, mine: owner === uid }; };

/** 見てよい1件（自分のもの、または公開中）。無ければ null */
async function findVisible(id, uid) {
  const { data, error } = await supabase.from('mindmaps').select(FULL_COLS).eq('id', id).is('deleted_at', null).maybeSingle();
  if (error) throw error;
  return data && (data.owner_id === uid || data.shared === true) ? data : null;
}
async function insert(res, row) {
  const { data, error } = await supabase.from('mindmaps').insert(row).select(FULL_COLS).single();
  if (error) throw error;
  res.status(201).json(out(data, row.owner_id));
}

maps.param('id', (req, res, next, id) => (UUID_RE.test(id) ? next() : res.status(404).json(NOT_FOUND)));

maps.get('/', wrap(async (req, res) => {
  const uid = req.user.id;
  const [mine, shared] = await Promise.all([
    supabase.from('mindmaps').select(MINE_COLS).eq('owner_id', uid).is('deleted_at', null).order('updated_at', { ascending: false }).limit(500),
    supabase.from('mindmaps').select(PREVIEW_COLS).eq('shared', true).neq('owner_id', uid).is('deleted_at', null).order('updated_at', { ascending: false }).limit(200),
  ]);
  if (mine.error || shared.error) throw mine.error || shared.error;
  const ids = [...new Set(shared.data.map(r => r.owner_id))];
  const names = new Map();
  if (ids.length) {
    const { data, error } = await supabase.from('users').select('id, full_name, nickname').in('id', ids);
    if (error) throw error;
    data.forEach(u => names.set(u.id, { full_name: u.full_name, nickname: u.nickname }));
  }
  res.json({
    mine: mine.data.map(r => listOut(r, uid)),
    shared: shared.data.map(r => ({ ...listOut(r, uid), owner: names.get(r.owner_id) || null })),
  });
}));

maps.post('/', wrap(async (req, res) => {
  const { row, error } = readBody(req.body);
  if (error || !row.data) return res.status(400).json({ error: error || 'マップの中身がありません' });
  // 作った直後は必ず本人だけ。公開は PUT で本人が切り替える
  await insert(res, { ...row, title: row.title || row.data.t || '無題のマップ', shared: false, owner_id: req.user.id });
}));

maps.get('/:id', wrap(async (req, res) => {
  const r = await findVisible(req.params.id, req.user.id);
  if (!r) return res.status(404).json(NOT_FOUND);
  res.json(out(r, req.user.id));
}));

maps.put('/:id', wrap(async (req, res) => {
  const rev = req.body && req.body.rev;
  if (!Number.isInteger(rev)) return res.status(400).json({ error: '保存に必要な情報が足りません。画面を読み込み直してください' });
  const { row, error } = readBody(req.body);
  if (error) return res.status(400).json({ error });
  const { data, error: e } = await supabase.from('mindmaps')
    .update({ ...row, rev: rev + 1, updated_at: new Date().toISOString() })
    .eq('id', req.params.id).eq('owner_id', req.user.id).eq('rev', rev).is('deleted_at', null)
    .select('id, rev, updated_at').maybeSingle();
  if (e) throw e;
  if (data) return res.json(data);
  const cur = await findVisible(req.params.id, req.user.id);
  if (!cur || cur.owner_id !== req.user.id) return res.status(404).json(NOT_FOUND);
  res.status(409).json({ error: 'ほかの画面で更新されています', rev: cur.rev });
}));

maps.post('/:id/copy', wrap(async (req, res) => {
  const src = await findVisible(req.params.id, req.user.id);
  if (!src) return res.status(404).json(NOT_FOUND);
  const b = req.body || {};
  const asTemplate = b.is_template === undefined ? src.is_template : b.is_template === true;
  const { row, error } = readBody({ title: typeof b.title === 'string' && b.title.trim() ? b.title : src.title });
  if (error) return res.status(400).json({ error });
  const tree = M.copyTree(src.data, { keepNotes: b.keep_notes !== false });
  // 題名を付け直したときは中心の文字もそろえる（相手の名前がテンプレートに残らないように）
  if (typeof b.title === 'string' && b.title.trim()) tree.t = row.title;
  await insert(res, {
    ...row,
    data: tree,
    is_template: asTemplate,
    // テンプレートは使い回すものなので、会議の日時・リンクは引き継がない
    meeting_at: asTemplate ? null : src.meeting_at,
    meeting_url: asTemplate ? null : src.meeting_url,
    slides_url: src.slides_url,
    shared: false,
    owner_id: req.user.id,
  });
}));

const setDeleted = (value) => wrap(async (req, res) => {
  const { data, error } = await supabase.from('mindmaps').update({ deleted_at: value() })
    .eq('id', req.params.id).eq('owner_id', req.user.id).select('id').maybeSingle();
  if (error) throw error;
  if (!data) return res.status(404).json(NOT_FOUND);
  res.json({ ok: true });
});
maps.delete('/:id', setDeleted(() => new Date().toISOString()));
maps.post('/:id/restore', setDeleted(() => null));

// ---------- 声とAIを動かす、本人のMac ----------
const hashKey = (k) => crypto.createHash('sha256').update(k).digest('hex');
const PHONE_RE = /^https:\/\/[\w-]+(\.[\w-]+)*\.ts\.net(:\d{1,5})?$/;
const macs = () => supabase.from('mindmap_macs');

const router = express.Router();
router.use(requireAuth);
router.get('/mac', wrap(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!isSuperAdminUser(req.user)) return res.json({ ok: false });
  const { data, error } = await macs().select('phone_url').eq('user_id', req.user.id).maybeSingle();
  if (error && !isMissingTable(error)) throw error;
  res.json({ ok: !error, me: req.user.id, mac: process.env.MINDMAP_MAC_URL || 'http://localhost:3479', phone: (data && data.phone_url) || null });
}));
router.post('/mac', requireSuperAdmin, wrap(async (req, res) => {
  const phone = req.body && req.body.phone;
  if (phone && (typeof phone !== 'string' || !PHONE_RE.test(phone))) return res.status(400).json({ error: 'スマホ用の入口の形が正しくありません' });
  const key = crypto.randomBytes(32).toString('base64url');
  const { error } = await macs().upsert({ user_id: req.user.id, key_hash: hashKey(key), phone_url: phone || null, created_at: new Date().toISOString() }, { onConflict: 'user_id' });
  if (error) throw error;
  res.set('Cache-Control', 'no-store').json({ key });
}));
router.delete('/mac', requireSuperAdmin, wrap(async (req, res) => {
  const { error } = await macs().delete().eq('user_id', req.user.id);
  if (error) throw error;
  res.json({ ok: true });
}));
router.use(maps);

const mac = express.Router();
const APP_DIR = path.join(__dirname, '../private/mindmap');
mac.use(wrap(async (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  const ended = () => res.status(401).json({ error: 'Macとのつながりが切れています。HFSのマインドマップを開き直してください' });
  const m = /^Bearer ([\w-]{43})$/.exec(req.get('authorization') || '');
  if (!m) return ended();
  const { data, error } = await macs().select('user_id').eq('key_hash', hashKey(m[1])).maybeSingle();
  if (error) throw error;
  if (!data) return ended();
  // 鍵があっても、いまも最高管理者である本人だけ
  const { data: u, error: e } = await supabase.from('users').select('id, email, role, is_active').eq('id', data.user_id).maybeSingle();
  if (e) throw e;
  if (!u || u.is_active === false || !isSuperAdminUser(u)) return ended();
  req.user = u;
  next();
}));
mac.get('/app/:file', (req, res) => {
  const f = req.params.file;
  if (f === 'core.js') return res.sendFile(path.join(__dirname, '../utils/mindmap.js'));
  if (!/^[\w-]+\.(html|js|css)$/.test(f) || !fs.existsSync(path.join(APP_DIR, f))) return res.status(404).json({ error: '見つかりません' });
  res.sendFile(path.join(APP_DIR, f));
});
mac.use('/maps', maps);

router.mac = mac;
module.exports = router;
