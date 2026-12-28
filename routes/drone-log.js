// routes/drone-log.js
// =============================================================
// 🚁 飛行日誌・飛行申請の API（ADR 076）
//
// mount: server.js で app.use('/api/haruka/drone-log', …) を harukaRouter より前に置く。
//
//   GET    /              … { me, aircraft, entries }（見てよい機体と、その記録すべて）
//   PUT    /aircraft/:id  … 機体の保存 { rev, data, shared }。rev=0 は新規（id は画面が作る）
//   DELETE /aircraft/:id  … 機体の削除（deleted_at を入れるだけ）
//   PUT    /entries/:id   … 記録の保存 { rev, aircraft_id, kind, data }。rev=0 は新規
//   DELETE /entries/:id   … 記録の削除（deleted_at を入れるだけ）
//
// 電波の無い場所で書いたものを後から送り直すので、同じ内容の再送は成功として返し、二重に作らない。
// 中身の違う上書き（rev のずれ）は 409。
//
// 権限: 機体の持ち主だけが見る。shared=true の機体だけ、ログインした人が見る・記録を足すことができる。
//   直す・消すのは、書いた人か機体の持ち主だけ。技能証明の番号も、この2人にだけ返す。admin も例外にしない。
// =============================================================
const express = require('express');
const supabase = require('../supabase');
const { requireAuth } = require('../auth');
const D = require('../utils/drone-log');

const router = express.Router();
router.use(requireAuth);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PAGE = 1000;
const AIR = 'id, owner_id, data, shared, rev, deleted_at';
const ENT = 'id, aircraft_id, created_by, kind, happened_at, data, rev, deleted_at';
const NO_AIR = { error: '機体が見つかりません（削除されたか、共有が終わっています）' };
const NO_ENT = { error: '記録が見つかりません（削除されたか、直せる人ではありません）' };
const STALE = { error: 'ほかの画面で更新されています。読み込み直してから、もう一度直してください' };

const isMissingTable = (e) => !!e && (e.code === '42P01' || e.code === 'PGRST205');
const wrap = (fn) => (req, res) => fn(req, res).catch(e => {
  if (isMissingTable(e)) return res.status(503).json({ error: '飛行日誌の保存場所がまだ準備できていません（管理者がデータベースに追加すると使えます）' });
  console.error('[drone-log]', e && (e.message || e));
  return res.status(500).json({ error: '飛行日誌の処理に失敗しました。少し待ってからもう一度お試しください' });
});
const must = ({ data, error }) => { if (error) throw error; return data; };
const one = async (table, cols, id) => must(await supabase.from(table).select(cols).eq('id', id).maybeSingle());
// JSONB はキーの順番が変わって返るので、並べ直して比べる
const stable = (v) => (Array.isArray(v) ? v.map(stable) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, stable(v[k])])) : v);
const same = (a, b) => JSON.stringify(stable(a)) === JSON.stringify(stable(b));
const canSee = (a, uid) => !!a && !a.deleted_at && (a.owner_id === uid || a.shared === true);

const outAir = (a, uid) => ({ id: a.id, owner_id: a.owner_id, data: a.data, shared: a.shared, rev: a.rev, mine: a.owner_id === uid });
function outEntry(e, air, uid) {
  const editable = e.created_by === uid || air.owner_id === uid;
  const data = { ...e.data };
  if (!editable) delete data.pilot_license;
  return { id: e.id, aircraft_id: e.aircraft_id, created_by: e.created_by, kind: e.kind, happened_at: e.happened_at, data, rev: e.rev, editable };
}

/** 1000件で切れないよう、最後まで読む */
async function readAll(make) {
  const rows = [];
  for (let i = 0; ; i += PAGE) {
    const page = must(await make().order('id').range(i, i + PAGE - 1));
    rows.push(...page);
    if (page.length < PAGE) return rows;
  }
}

router.param('id', (req, res, next, id) => (UUID_RE.test(id) ? next() : res.status(404).json(NO_ENT)));
const badRev = (r) => !Number.isInteger(r) || r < 0;

router.get('/', wrap(async (req, res) => {
  const uid = req.user.id;
  const [mine, shared, me] = await Promise.all([
    readAll(() => supabase.from('drone_aircraft').select(AIR).eq('owner_id', uid).is('deleted_at', null)),
    readAll(() => supabase.from('drone_aircraft').select(AIR).eq('shared', true).neq('owner_id', uid).is('deleted_at', null)),
    supabase.from('users').select('id, full_name').eq('id', uid).maybeSingle().then(must),
  ]);
  const air = new Map([...mine, ...shared].map(a => [a.id, a]));
  const ids = [...air.keys()];
  const entries = [];
  // 機体の数だけ URL が長くなるので、分けて読む
  for (let i = 0; i < ids.length; i += 50) {
    const part = ids.slice(i, i + 50);
    entries.push(...await readAll(() => supabase.from('drone_log_entries').select(ENT).in('aircraft_id', part).is('deleted_at', null)));
  }
  res.json({
    me: { id: uid, name: (me && me.full_name) || '' },
    aircraft: [...air.values()].map(a => outAir(a, uid)),
    entries: entries.map(e => outEntry(e, air.get(e.aircraft_id), uid)),
  });
}));

router.put('/aircraft/:id', wrap(async (req, res) => {
  const uid = req.user.id, { id } = req.params, b = req.body || {};
  if (badRev(b.rev)) return res.status(400).json({ error: '保存に必要な情報が足りません。画面を読み込み直してください' });
  const { data, error } = D.cleanAircraft(b.data);
  if (error) return res.status(400).json({ error });
  const row = { data, shared: b.shared === true };
  if (b.rev === 0) {
    const r = await supabase.from('drone_aircraft').insert({ id, owner_id: uid, ...row }).select(AIR).single();
    if (!r.error) return res.status(201).json(outAir(r.data, uid));
    if (r.error.code !== '23505') throw r.error;
  } else {
    const saved = must(await supabase.from('drone_aircraft').update({ ...row, rev: b.rev + 1, updated_at: new Date().toISOString() })
      .eq('id', id).eq('owner_id', uid).eq('rev', b.rev).is('deleted_at', null).select(AIR).maybeSingle());
    if (saved) return res.json(outAir(saved, uid));
  }
  const cur = await one('drone_aircraft', AIR, id);
  if (!cur || cur.deleted_at || cur.owner_id !== uid) return res.status(404).json(NO_AIR);
  if (cur.shared === row.shared && same(cur.data, data)) return res.json(outAir(cur, uid));
  res.status(409).json(STALE);
}));

router.delete('/aircraft/:id', wrap(async (req, res) => {
  const r = must(await supabase.from('drone_aircraft').update({ deleted_at: new Date().toISOString() })
    .eq('id', req.params.id).eq('owner_id', req.user.id).select('id').maybeSingle());
  if (!r) return res.status(404).json(NO_AIR);
  res.json({ ok: true });
}));

router.put('/entries/:id', wrap(async (req, res) => {
  const uid = req.user.id, { id } = req.params, b = req.body || {};
  if (badRev(b.rev) || !UUID_RE.test(String(b.aircraft_id || ''))) return res.status(400).json({ error: '保存に必要な情報が足りません。画面を読み込み直してください' });
  const air = await one('drone_aircraft', AIR, b.aircraft_id);
  if (!canSee(air, uid)) return res.status(404).json(NO_AIR);
  const { data, happened_at, error } = D.cleanEntry(b.kind, b.data);
  if (error) return res.status(400).json({ error });
  if (b.rev === 0) {
    const r = await supabase.from('drone_log_entries').insert({ id, aircraft_id: air.id, created_by: uid, kind: b.kind, happened_at, data }).select(ENT).single();
    if (!r.error) return res.status(201).json(outEntry(r.data, air, uid));
    if (r.error.code !== '23505') throw r.error;
  }
  const cur = await one('drone_log_entries', ENT, id);
  if (!cur || cur.deleted_at || cur.aircraft_id !== air.id || cur.kind !== b.kind || (cur.created_by !== uid && air.owner_id !== uid)) return res.status(404).json(NO_ENT);
  if (b.rev > 0) {
    const saved = must(await supabase.from('drone_log_entries').update({ data, happened_at, rev: b.rev + 1, updated_at: new Date().toISOString() })
      .eq('id', id).eq('rev', b.rev).is('deleted_at', null).select(ENT).maybeSingle());
    if (saved) return res.json(outEntry(saved, air, uid));
  }
  if (same(cur.data, data)) return res.json(outEntry(cur, air, uid));
  res.status(409).json(STALE);
}));

router.delete('/entries/:id', wrap(async (req, res) => {
  const uid = req.user.id;
  const cur = await one('drone_log_entries', ENT, req.params.id);
  const air = cur && await one('drone_aircraft', AIR, cur.aircraft_id);
  if (!cur || !canSee(air, uid) || (cur.created_by !== uid && air.owner_id !== uid)) return res.status(404).json(NO_ENT);
  must(await supabase.from('drone_log_entries').update({ deleted_at: new Date().toISOString() }).eq('id', cur.id));
  res.json({ ok: true });
}));

module.exports = router;
