// 🧾 クライアント向け書類 API（ADR 068）。mount: /api/haruka/client-documents（harukaRouter より前）
// 見られるのは最高管理者（さとるさん本人）だけ。権限キーを他の人に付けても requireSuperAdmin で止まる。相手への送信はしない。
const express = require('express');
const supabase = require('../supabase');
const { requireAuth, requirePermission, requireSuperAdmin } = require('../auth');
const C = require('../utils/client-documents');
const S = require('../utils/client-document-stats');
const { renderClientStatsPdf } = require('../utils/client-document-stats-pdf');
const { renderClientDocumentPdf, pdfFileName } = require('../utils/client-document-pdf');

const router = express.Router();
router.use(requireAuth, requirePermission('client_document.manage'), requireSuperAdmin);

const LIST_COLS = 'id, kind, number, status, client_id, client_name, subject, issue_date, due_date, total, source, paid_at, archived_at';
const STATS_COLS = 'id, status, client_name, subject, issue_date, issuer, items, subtotal, tax, withholding, total, source';
const UUID = /^[0-9a-f-]{36}$/i;
const fail = (status, message) => Object.assign(new Error(message), { status });
const wrap = (fn) => async (req, res) => {
  try { await fn(req, res); } catch (e) {
    if (!e.status) console.error('[client-documents]', e);
    res.status(e.status || 500).json({ error: e.status ? e.message : '処理に失敗しました。少し待ってもう一度お試しください' });
  }
};
const ok = (r) => { if (r.error) throw r.error; return r.data; };

async function load(id) {
  if (!UUID.test(id)) throw fail(404, '書類が見つかりません');
  const d = ok(await supabase.from('client_documents').select('*').eq('id', id).maybeSingle());
  if (!d) throw fail(404, '書類が見つかりません');
  return d;
}
async function issuerSnapshot(id) {
  if (!UUID.test(String(id || ''))) throw fail(400, '請求元を選んでください');
  const i = ok(await supabase.from('client_document_issuers').select('*').eq('id', id).maybeSingle());
  if (!i) throw fail(400, '請求元が見つかりません');
  return { id: i.id, name: i.name, detail_text: i.detail_text, registration_number: i.registration_number, bank_text: i.bank_text };
}
// 同じ制作が、ほかの請求書（新しい書類・以前のクライアント請求書）に入っていないか
async function billedCreatives(ids, exceptId) {
  const want = new Set(ids); const hit = new Map();
  if (!want.size) return hit;
  for (let from = 0; ; from += 500) {
    const rows = ok(await supabase.from('client_documents').select('id, number, items').eq('kind', 'invoice').eq('source', 'hfs').is('archived_at', null).order('id').range(from, from + 499));
    for (const d of rows) if (d.id !== exceptId) for (const it of d.items || []) for (const c of it.creative_ids || []) if (want.has(c)) hit.set(c, d.number);
    if (rows.length < 500) break;
  }
  const list = [...want];
  for (let i = 0; i < list.length; i += 100) {
    const rows = ok(await supabase.from('invoice_items').select('creative_id, invoices!inner(invoice_number, invoice_type)').in('creative_id', list.slice(i, i + 100)).eq('invoices.invoice_type', 'client'));
    for (const r of rows) hit.set(r.creative_id, r.invoices?.invoice_number || '以前の請求書');
  }
  return hit;
}
async function assertNotBilled(doc, exceptId) {
  if (doc.kind !== 'invoice') return;
  const hit = await billedCreatives(doc.items.flatMap(i => i.creative_ids || []), exceptId);
  if (hit.size) throw fail(409, `すでに請求書（${[...new Set(hit.values())].join('、')}）に入っている制作があります。明細を入れ直してください`);
}
async function insertNumbered(row) {
  for (let i = 0; i < 5; i++) {
    const p = row.issue_date.replace(/-/g, '');
    const used = ok(await supabase.from('client_documents').select('number').eq('kind', row.kind).like('number', `${p}-%`));
    const r = await supabase.from('client_documents').insert({ ...row, number: C.nextNumber(used.map(x => x.number), row.issue_date) }).select('*').single();
    if (!r.error) return r.data;
    if (r.error.code !== '23505') throw r.error; // 同時に作って番号がぶつかったら取り直す
  }
  throw fail(409, '番号を決められませんでした。もう一度お試しください');
}

router.get('/issuers', wrap(async (req, res) => {
  res.json(ok(await supabase.from('client_document_issuers').select('*').order('is_default', { ascending: false }).order('created_at')));
}));
router.put('/issuers/:id', wrap(async (req, res) => {
  const b = req.body || {}; const s = (v, n) => String(v ?? '').trim().slice(0, n);
  const row = { name: s(b.name, 200), detail_text: s(b.detail_text, 1000), registration_number: s(b.registration_number, 20) || null, bank_text: s(b.bank_text, 1000), default_note: s(b.default_note, 5000), updated_at: new Date().toISOString() };
  if (!row.name) throw fail(400, '請求元の名前を入れてください');
  if (row.registration_number && !/^T\d{13}$/.test(row.registration_number)) throw fail(400, '登録番号は「T＋13桁の数字」で入れてください');
  if (req.params.id === 'new') {
    const any = ok(await supabase.from('client_document_issuers').select('id').limit(1));
    return res.json(ok(await supabase.from('client_document_issuers').insert({ ...row, is_default: !any.length }).select('*').single()));
  }
  if (!UUID.test(req.params.id)) throw fail(404, '請求元が見つかりません');
  res.json(ok(await supabase.from('client_document_issuers').update(row).eq('id', req.params.id).select('*').single()));
}));

function yearOf(req) {
  const year = Number(req.query.year);
  if (!Number.isInteger(year) || year < 2000 || year > 2100) throw fail(400, '年を指定してください');
  return year;
}
// その年に発行した請求書（取り消した分は除く）
async function yearDocs(year, cols) {
  const out = [];
  for (let from = 0; ; from += 1000) {
    const rows = ok(await supabase.from('client_documents').select(cols).eq('kind', 'invoice').is('archived_at', null)
      .gte('issue_date', `${year}-01-01`).lte('issue_date', `${year}-12-31`).order('issue_date', { ascending: false }).order('number', { ascending: false }).range(from, from + 999));
    out.push(...rows); if (rows.length < 1000) return out;
  }
}

// ---------- 統計 ----------
// 取引先の名前のまとめ方 { 名前: まとめ先 }。表がまだ無い環境では、まとめずに出す
async function loadNames() {
  const r = await supabase.from('client_document_client_names').select('name, group_name');
  if (r.error && ['42P01', 'PGRST205'].includes(r.error.code)) return {};
  return Object.fromEntries(ok(r).map(x => [x.name, x.group_name]));
}
async function loadStats(year) {
  const [now, prev, names] = await Promise.all([yearDocs(year, STATS_COLS), yearDocs(year - 1, STATS_COLS), loadNames()]);
  return { year, today: C.jstToday(), rows: now.map(S.toRow), prev: prev.map(S.toRow), names };
}
router.get('/stats', wrap(async (req, res) => { res.json(await loadStats(yearOf(req))); }));
router.get('/stats/pdf', wrap(async (req, res) => {
  const d = await loadStats(yearOf(req)); const q = req.query;
  const opt = { party: ['person', 'corp'].includes(q.party) ? q.party : '', tax: q.tax === 'gross' ? 'gross' : 'net', drafts: q.drafts === '1', names: d.names, months: S.monthsOf(d.year, d.today) };
  const buf = await renderClientStatsPdf({ year: d.year, today: d.today, opt, stats: S.aggregate(d.rows, opt) });
  res.set({ 'Content-Type': 'application/pdf', 'Cache-Control': 'private, no-store', 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(`請求の統計_${d.year}年.pdf`)}` });
  res.send(buf);
}));
// name を group_name にまとめる。group_name が空なら元に戻す
router.put('/stats/names', wrap(async (req, res) => {
  const name = S.cleanName(req.body?.name).slice(0, 200); let to = S.cleanName(req.body?.group_name).slice(0, 200);
  if (!name) throw fail(400, '取引先を選んでください');
  const t = () => supabase.from('client_document_client_names');
  if (!to) { ok(await t().delete().eq('name', name)); return res.json(await loadNames()); }
  const names = await loadNames(); to = names[to] || to;
  if (to === name) throw fail(400, '同じ取引先にはまとめられません');
  const updated_at = new Date().toISOString();
  ok(await t().upsert({ name, group_name: to, updated_at }, { onConflict: 'name' }));
  ok(await t().update({ group_name: to, updated_at }).eq('group_name', name)); // name にまとめてあった分も連れていく
  res.json(await loadNames());
}));

router.get('/', wrap(async (req, res) => {
  const out = await yearDocs(yearOf(req), LIST_COLS);
  const today = C.jstToday();
  res.json(out.map(d => ({ ...d, display_status: C.displayStatus(d, today) })));
}));
router.post('/check-billed', wrap(async (req, res) => {
  const ids = (Array.isArray(req.body?.creative_ids) ? req.body.creative_ids : []).map(String).filter(x => UUID.test(x)).slice(0, 2000);
  const hit = await billedCreatives(ids, String(req.body?.document_id || ''));
  res.json(Object.fromEntries(hit));
}));
router.post('/', wrap(async (req, res) => {
  const n = C.normalizeDocument(req.body); if (n.error) throw fail(400, n.error);
  const row = { ...n.value, kind: 'invoice', issuer: await issuerSnapshot(req.body.issuer_id), created_by: req.user.id };
  await assertNotBilled(row, null);
  res.status(201).json(await insertNumbered(row));
}));
router.get('/:id', wrap(async (req, res) => { const d = await load(req.params.id); res.json({ ...d, display_status: C.displayStatus(d) }); }));
router.put('/:id', wrap(async (req, res) => {
  const d = await load(req.params.id);
  if (d.source !== 'hfs' || d.status !== 'draft' || d.archived_at) throw fail(409, '発行した請求書は直せません。複製して作り直してください');
  const n = C.normalizeDocument(req.body); if (n.error) throw fail(400, n.error);
  const row = { ...n.value, kind: d.kind, issuer: await issuerSnapshot(req.body.issuer_id), updated_at: new Date().toISOString() };
  await assertNotBilled(row, d.id);
  const r = ok(await supabase.from('client_documents').update(row).eq('id', d.id).eq('status', 'draft').select('*').maybeSingle());
  if (!r) throw fail(409, 'ほかの画面で発行されました。開き直してください');
  res.json(r);
}));
router.post('/:id/action', wrap(async (req, res) => {
  const d = await load(req.params.id); const a = req.body?.action; const now = new Date().toISOString();
  if (a === 'duplicate') {
    const today = C.jstToday();
    // 納品との紐付けは引き継がない（同じ制作を二重に請求しないため）
    const items = (d.items || []).map(i => ({ ...i, creative_ids: [] })); const t = C.computeTotals(items);
    return res.status(201).json(await insertNumbered({ kind: d.kind, client_id: d.client_id, client_name: d.client_name, honorific: d.honorific, subject: d.subject, note: d.note,
      issuer: d.source === 'hfs' ? d.issuer : {}, items, subtotal: t.subtotal, tax: t.tax, total: t.total, issue_date: today, due_date: C.nextMonthEnd(today), created_by: req.user.id }));
  }
  if (d.source !== 'hfs') throw fail(409, 'INVOYから引き継いだ履歴は変えられません');
  if (d.archived_at) throw fail(409, 'この請求書は取り消し済みです');
  const from = { issue: 'draft', paid: 'issued', unpaid: 'paid' }[a];
  let patch;
  if (a === 'archive') patch = { archived_at: now };
  else if (!from) throw fail(400, '操作が正しくありません');
  else if (d.status !== from) throw fail(409, '状態が変わっています。開き直してください');
  else if (a === 'issue') {
    if (!d.items.length || d.total <= 0) throw fail(400, '明細と金額を入れてから発行してください');
    if (!d.due_date) throw fail(400, '支払期限を入れてから発行してください');
    if (!d.issuer?.name || !d.issuer?.bank_text) throw fail(400, '請求元の名前と振込先を登録してから発行してください');
    await assertNotBilled(d, d.id);
    patch = { status: 'issued', issued_at: now };
  } else patch = a === 'paid' ? { status: 'paid', paid_at: now } : { status: 'issued', paid_at: null };
  let q = supabase.from('client_documents').update({ ...patch, updated_at: now }).eq('id', d.id);
  if (from) q = q.eq('status', from);
  const r = ok(await q.select('*').maybeSingle());
  if (!r) throw fail(409, '状態が変わっています。開き直してください');
  res.json({ ...r, display_status: C.displayStatus(r) });
}));
router.get('/:id/pdf', wrap(async (req, res) => {
  const d = await load(req.params.id); const buf = await renderClientDocumentPdf(d);
  res.set({ 'Content-Type': 'application/pdf', 'Cache-Control': 'private, no-store', 'Content-Disposition': `${req.query.download ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(pdfFileName(d))}` });
  res.send(buf);
}));
module.exports = router;
