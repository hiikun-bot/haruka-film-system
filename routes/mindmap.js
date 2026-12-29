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
//   POST   /:id/link      … 会議用マップ（本人のMac）とつなぐ鍵を作る。1枚に1つ・7日で切れる。作り直すと前の鍵は使えない
//   DELETE /:id/link      … つなぐのをやめる（鍵を捨てる）
//
// mount: app.use('/api/mindmap-link', router.link)。ログインの代わりに鍵（Authorization: Bearer）で、その1枚だけを読み書きする。
//   GET /                 … { id, title, data, rev }
//   PUT /                 … { rev, title, data }。変えられるのは題名と中身だけ（公開・会議のリンクは変えられない）
//
// 権限: 面談・面接の内容が入るので、本人だけが見られるのが既定。admin も例外にしない（ADR 032 と同じ考え方）。
//   書き込みは必ず .eq('owner_id', req.user.id)。本人が shared=true にしたものだけ、ログインした人が「見る・写す」をできる。
// =============================================================
const crypto = require('crypto');
const express = require('express');
const supabase = require('../supabase');
const { requireAuth } = require('../auth');
const M = require('../utils/mindmap');

const router = express.Router();
router.use(requireAuth);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_BYTES = 1024 * 1024;
const LIST_COLS = 'id, owner_id, title, is_template, shared, meeting_at, updated_at';
const PREVIEW_COLS = LIST_COLS + ', ' + Array.from({ length: 5 }, (_, i) => `b${i}:data->c->${i}->>t`).join(', ');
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

router.param('id', (req, res, next, id) => (UUID_RE.test(id) ? next() : res.status(404).json(NOT_FOUND)));

router.get('/', wrap(async (req, res) => {
  const uid = req.user.id;
  const [mine, shared] = await Promise.all([
    supabase.from('mindmaps').select(PREVIEW_COLS).eq('owner_id', uid).is('deleted_at', null).order('updated_at', { ascending: false }).limit(500),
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

router.post('/', wrap(async (req, res) => {
  const { row, error } = readBody(req.body);
  if (error || !row.data) return res.status(400).json({ error: error || 'マップの中身がありません' });
  // 作った直後は必ず本人だけ。公開は PUT で本人が切り替える
  await insert(res, { ...row, title: row.title || row.data.t || '無題のマップ', shared: false, owner_id: req.user.id });
}));

router.get('/:id', wrap(async (req, res) => {
  const r = await findVisible(req.params.id, req.user.id);
  if (!r) return res.status(404).json(NOT_FOUND);
  res.json(out(r, req.user.id));
}));

router.put('/:id', wrap(async (req, res) => {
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

// ---------- 会議用マップ（本人のMac）とつなぐ ----------
const LINK_DAYS = 7;
const hashKey = (k) => crypto.createHash('sha256').update(k).digest('hex');
const setLink = (make) => wrap(async (req, res) => {
  const { row, body } = make();
  const { data, error } = await supabase.from('mindmaps').update(row)
    .eq('id', req.params.id).eq('owner_id', req.user.id).is('deleted_at', null).select('id').maybeSingle();
  if (error) throw error;
  if (!data) return res.status(404).json(NOT_FOUND);
  res.set('Cache-Control', 'no-store').json(body);
});
router.post('/:id/link', setLink(() => {
  const key = crypto.randomBytes(32).toString('base64url');
  const until = new Date(Date.now() + LINK_DAYS * 86400000).toISOString();
  return { row: { link_hash: hashKey(key), link_until: until }, body: { key, until } };
}));
router.delete('/:id/link', setLink(() => ({ row: { link_hash: null, link_until: null }, body: { ok: true } })));

const link = express.Router();
const LINK_ENDED = { error: 'つなぐ期限が切れているか、つながりが外れています。もう一度マップを選んでください' };
link.use(wrap(async (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  const m = /^Bearer ([\w-]{43})$/.exec(req.get('authorization') || '');
  if (!m) return res.status(401).json(LINK_ENDED);
  const { data, error } = await supabase.from('mindmaps').select('id, title, data, rev, link_until')
    .eq('link_hash', hashKey(m[1])).is('deleted_at', null).maybeSingle();
  if (error) throw error;
  if (!data || !data.link_until || new Date(data.link_until) <= new Date()) return res.status(401).json(LINK_ENDED);
  req.linkHash = hashKey(m[1]);
  req.linked = data;
  next();
}));
link.get('/', (req, res) => { const { id, title, data, rev } = req.linked; res.json({ id, title, data, rev }); });
link.put('/', wrap(async (req, res) => {
  const b = req.body || {};
  if (!Number.isInteger(b.rev)) return res.status(400).json({ error: '保存に必要な情報が足りません' });
  const { row, error } = readBody({ title: b.title, data: b.data });
  if (error || !row.data) return res.status(400).json({ error: error || 'マップの中身がありません' });
  const { data, error: e } = await supabase.from('mindmaps')
    .update({ ...row, rev: b.rev + 1, updated_at: new Date().toISOString() })
    .eq('id', req.linked.id).eq('link_hash', req.linkHash).eq('rev', b.rev).is('deleted_at', null)
    .select('rev').maybeSingle();
  if (e) throw e;
  if (!data) return res.status(409).json({ error: 'ほかの画面で更新されています' });
  res.json(data);
}));

router.post('/:id/copy', wrap(async (req, res) => {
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
router.delete('/:id', setDeleted(() => new Date().toISOString()));
router.post('/:id/restore', setDeleted(() => null));

router.link = link;
module.exports = router;
