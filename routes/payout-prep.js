// routes/payout-prep.js
// =============================================================
// 🏦 月末の支払い準備 API（ADR 058）
//   あおぞら銀行 API（ADR 054）が使えるようになるまでの「CSV を銀行画面に手でアップロードする」経路。
//
// mount: server.js で app.use('/api/haruka/admin/payout-prep', require('./routes/payout-prep'))
//        を app.use('/api/haruka', harukaRouter) より前に置く。
//
// 権限（ADR 015）: requireAuth ＋ requirePermission('payout.page')（実効ロール・VIEW AS 追従）
//                 ＋ requireSuperAdmin（実ユーザーが SUPER_ADMIN_EMAILS の admin。X-View-As で昇格しない）。
//   口座番号の全桁は CSV の中身にだけ出す。JSON は下 4 桁。
//
//   GET  /unpaid?lookback=6      承認済みの請求書のうち、まだ払っていない分（人ごとに合算）
//   POST /csv                    { selections, lookback } → GMOあおぞら 一括振込 CSV（Shift_JIS・CRLF・ヘッダーなし）
//                                 ※ 選択は POST の本文で送る（URL に個人・口座の情報を載せない）
//   POST /csv-zip                { selections, lookback } → 1 人 1 ファイルの CSV を ZIP にまとめたもの
//   POST /mark-paid              { selections, lookback, paid_date, memo, expected_count, expected_total }
//                                 → payout_records に status=paid・paid_at=着金日・paid_via=manual・memo・ledger_snapshot を付ける。本人への連絡は送らない
//   GET  /notify-queue           支払い済みにしたが「振り込みました」を送っていない人
//   POST /notify                 { user_ids } → 着金日が来ている人にだけ 1 人 1 通で送る
//
// 金額・口座は毎回サーバーが請求書と users から組み立てる（画面から金額を受け取らない・ADR 054 §1-5 と同じ）。
// ログに口座番号・金額の明細を出さない。
// =============================================================

const express = require('express');
const supabase = require('../supabase');
const { requireAuth, requirePermission, requireSuperAdmin } = require('../auth');
const prep = require('../utils/payout-prep');
const source = require('../utils/payout-prep-source');

const router = express.Router();
const guard = [requireAuth, requirePermission('payout.page'), requireSuperAdmin];

const MAX_SELECTIONS = 300;

function parseSelections(body) {
  const raw = body && Array.isArray(body.selections) ? body.selections : null;
  if (!raw || !raw.length) return { error: '払う人を 1 人以上選んでください' };
  if (raw.length > MAX_SELECTIONS) return { error: '一度に選べる人数を超えています' };
  const out = [];
  for (const s of raw) {
    const userId = typeof s?.user_id === 'string' ? s.user_id.trim() : '';
    if (!userId) return { error: 'selections の形式が正しくありません' };
    const months = Array.isArray(s.months) ? s.months.map(String).filter(m => /^\d{4}-\d{2}$/.test(m)) : [];
    out.push({ user_id: userId, months });
  }
  return { selections: out };
}

function isMissingColumn(err) {
  const msg = String(err?.message || '');
  return err?.code === '42703' || err?.code === 'PGRST204' || /column .* does not exist/i.test(msg) || /could not find the .* column/i.test(msg);
}

// GET /unpaid
router.get('/unpaid', ...guard, async (req, res) => {
  try {
    const r = await source.loadUnpaid({ lookbackMonths: req.query.lookback });
    res.set('Cache-Control', 'no-store');
    res.json({ today: r.today, rows: r.rows.map(prep.publicRow), summary: r.summary });
  } catch (e) {
    console.error('[payout-prep/unpaid]', e.message);
    res.status(500).json({ error: `未払い一覧の取得に失敗しました: ${e.message}` });
  }
});

// POST /csv
router.post('/csv', ...guard, async (req, res) => {
  const parsed = parseSelections(req.body);
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  try {
    const r = await source.loadUnpaid({ lookbackMonths: req.body?.lookback });
    const sel = prep.applySelection(r.rows, parsed.selections);
    if (sel.problems.length) return res.status(409).json({ error: '選んだ内容をそのまま CSV にできません。一覧を読み込み直してください', problems: sel.problems });
    const csv = prep.buildGmoCsv(sel.rows);
    console.log(`[payout-prep/csv] by user=${req.user?.id} count=${csv.count}`);
    res.set({
      'Content-Type': 'text/csv; charset=Shift_JIS',
      'Content-Disposition': `attachment; filename="gmo_ikkatsu_${r.today.replace(/-/g, '')}.csv"`,
      'Cache-Control': 'no-store',
      'X-Payout-Count': String(csv.count),
      'X-Payout-Total': String(csv.total),
    });
    res.send(csv.buffer);
  } catch (e) {
    console.error('[payout-prep/csv]', e.message);
    res.status(500).json({ error: `CSV の作成に失敗しました: ${e.message}` });
  }
});

// POST /csv-zip（1 人 1 ファイルの CSV を ZIP 1 つにまとめる。中身の形式は /csv と同じ）
router.post('/csv-zip', ...guard, async (req, res) => {
  const parsed = parseSelections(req.body);
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  try {
    const r = await source.loadUnpaid({ lookbackMonths: req.body?.lookback });
    const sel = prep.applySelection(r.rows, parsed.selections);
    if (sel.problems.length) return res.status(409).json({ error: '選んだ内容をそのまま CSV にできません。一覧を読み込み直してください', problems: sel.problems });
    const stamp = r.today.replace(/-/g, '');
    const files = prep.buildGmoCsvFiles(sel.rows);
    const zip = await zipBuffers(files);
    const total = files.reduce((s, f) => s + f.amount, 0);
    console.log(`[payout-prep/csv-zip] by user=${req.user?.id} count=${files.length}`);
    res.set({
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="gmo_ikkatsu_${stamp}_each.zip"`,
      'Cache-Control': 'no-store',
      'X-Payout-Count': String(files.length),
      'X-Payout-Total': String(total),
    });
    res.send(zip);
  } catch (e) {
    console.error('[payout-prep/csv-zip]', e.message);
    res.status(500).json({ error: `CSV（ZIP）の作成に失敗しました: ${e.message}` });
  }
});

/** 小さなファイル群をメモリ上で ZIP にする（数十人ぶん・数 KB。途中で失敗したら JSON のエラーを返せるよう、送る前に作り切る） */
function zipBuffers(files) {
  const archiver = require('archiver');
  return new Promise((resolve, reject) => {
    const archive = archiver('zip', { zlib: { level: 6 } });
    const chunks = [];
    archive.on('data', (c) => chunks.push(c));
    archive.on('warning', reject);
    archive.on('error', reject);
    archive.on('end', () => resolve(Buffer.concat(chunks)));
    for (const f of files) archive.append(f.buffer, { name: f.name });
    archive.finalize();
  });
}

/** ADR 054 の追加列（ledger_snapshot / paid_via）が無い環境（migration 未適用）でも記録自体は付ける */
const OPTIONAL_RECORD_COLUMNS = ['ledger_snapshot', 'paid_via'];
async function runWithSnapshotFallback(build, payload) {
  let r = await build(payload);
  if (r.error && isMissingColumn(r.error) && OPTIONAL_RECORD_COLUMNS.some(c => c in payload)) {
    const rest = { ...payload };
    for (const c of OPTIONAL_RECORD_COLUMNS) delete rest[c];
    console.warn('[payout-prep] ledger_snapshot / paid_via 列が無いため、その列なしで記録します');
    r = await build(rest);
  }
  return r;
}

async function markMonthPaid({ row, month, paidDate, memo, recByKey }) {
  const existing = recByKey.get(prep.recordKey(row.user_id, month.year, month.month)) || null;
  const { patch, insert } = prep.buildPaidPatch({ userId: row.user_id, month, paidDate, memo, existingMemo: existing?.memo });
  const update = (id) => runWithSnapshotFallback(
    (p) => supabase.from('payout_records').update(p).eq('id', id).neq('status', 'paid').select('id'), patch);

  if (existing) {
    const { data, error } = await update(existing.id);
    if (error) return { ok: false, error: error.message };
    return (data || []).length ? { ok: true, id: existing.id } : { ok: false, skipped: true };
  }
  const ins = await runWithSnapshotFallback((p) => supabase.from('payout_records').insert(p).select('id'), insert);
  if (!ins.error) return { ok: true, id: ins.data?.[0]?.id || null };
  if (String(ins.error.code) !== '23505') return { ok: false, error: ins.error.message };
  // 同時に別の操作（Drive スキャンなど）が行を作った → その行を未払いのときだけ更新する
  const { data: cur, error: cErr } = await supabase.from('payout_records').select('id, memo')
    .eq('user_id', row.user_id).eq('year', month.year).eq('month', month.month).maybeSingle();
  if (cErr || !cur) return { ok: false, error: cErr?.message || '振込記録を作れませんでした' };
  const { data, error } = await update(cur.id);
  if (error) return { ok: false, error: error.message };
  return (data || []).length ? { ok: true, id: cur.id } : { ok: false, skipped: true };
}

// POST /mark-paid
router.post('/mark-paid', ...guard, async (req, res) => {
  const parsed = parseSelections(req.body);
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  try {
    const today = source.todayJst();
    const date = prep.validatePaidDate(req.body?.paid_date, today);
    if (!date.ok) return res.status(400).json({ error: date.error });
    const memo = prep.cleanMemo(req.body?.memo);

    const r = await source.loadUnpaid({ lookbackMonths: req.body?.lookback });
    const sel = prep.applySelection(r.rows, parsed.selections);
    if (sel.problems.length) return res.status(409).json({ error: '選んだ内容が最新の状態と合いません。一覧を読み込み直してください', problems: sel.problems });
    const total = sel.rows.reduce((s, x) => s + x.amount, 0);
    // 画面で確認した件数・合計と、サーバーが今組み立てた内容が同じときだけ記録する（確認後に請求書が変わっていたら止める）
    if (Number(req.body?.expected_count) !== sel.rows.length || Number(req.body?.expected_total) !== total) {
      return res.status(409).json({ error: '確認した件数・合計と現在の内容が違います。一覧を読み込み直して、もう一度確かめてください', count: sel.rows.length, total });
    }

    const recByKey = new Map((r.payoutRecords || []).map(x => [prep.recordKey(x.user_id, x.year, x.month), x]));
    const marked = [];
    const skipped = [];
    const errors = [];
    for (const row of sel.rows) {
      const done = [];
      for (const month of row.months) {
        const out = await markMonthPaid({ row, month, paidDate: date.value, memo, recByKey });
        if (out.ok) done.push(month.key);
        else if (out.skipped) skipped.push({ user_id: row.user_id, display_name: row.display_name, month: month.key });
        else errors.push({ user_id: row.user_id, display_name: row.display_name, month: month.key, error: out.error });
      }
      if (done.length) marked.push({ user_id: row.user_id, display_name: row.display_name, months: done });
    }
    console.log(`[payout-prep/mark-paid] by user=${req.user?.id} paid_date=${date.value} people=${marked.length} skipped=${skipped.length} errors=${errors.length}`);
    res.json({
      ok: errors.length === 0,
      paid_date: date.value,
      is_future: date.is_future,
      holiday_checked: date.holiday_checked,
      marked, skipped, errors,
    });
  } catch (e) {
    console.error('[payout-prep/mark-paid]', e.message);
    res.status(500).json({ error: `支払いの記録に失敗しました: ${e.message}` });
  }
});

// GET /notify-queue
router.get('/notify-queue', ...guard, async (req, res) => {
  try {
    const r = await source.loadNotifyQueue();
    res.set('Cache-Control', 'no-store');
    res.json({ today: r.today, queue: r.queue });
  } catch (e) {
    console.error('[payout-prep/notify-queue]', e.message);
    res.status(500).json({ error: `連絡待ちの取得に失敗しました: ${e.message}` });
  }
});

// POST /notify { user_ids }
router.post('/notify', ...guard, async (req, res) => {
  const ids = Array.isArray(req.body?.user_ids) ? [...new Set(req.body.user_ids.map(String))] : [];
  if (!ids.length) return res.status(400).json({ error: '連絡する人を 1 人以上選んでください' });
  if (ids.length > MAX_SELECTIONS) return res.status(400).json({ error: '一度に選べる人数を超えています' });
  try {
    const { notifyMember } = require('../utils/member-notify');
    const r = await source.loadNotifyQueue();
    const userById = new Map(r.users.map(u => [u.id, u]));
    const queueByUser = new Map(r.queue.map(q => [String(q.user_id), q]));
    const sent = [];
    const failed = [];
    for (const uid of ids) {
      const q = queueByUser.get(uid);
      if (!q) { failed.push({ user_id: uid, reason: '連絡待ちの記録がありません（すでに送信済みの可能性があります）' }); continue; }
      if (!q.sendable) { failed.push({ user_id: uid, display_name: q.display_name, reason: `着金日（${q.next_landing_date}）がまだ来ていないため送っていません` }); continue; }
      const recIds = q.records.map(x => x.id);
      // 先に「送信済み」を確保してから送る（二度押し・同時操作で 2 通届かないように）。送れなかったら戻す
      const nowIso = new Date().toISOString();
      const { data: claimed, error: cErr } = await supabase.from('payout_records')
        .update({ message_sent_at: nowIso, message_body: q.text, updated_at: nowIso })
        .in('id', recIds).is('message_sent_at', null).select('id');
      if (cErr) { failed.push({ user_id: uid, display_name: q.display_name, reason: cErr.message }); continue; }
      const claimedIds = (claimed || []).map(x => x.id);
      const release = async () => {
        if (!claimedIds.length) return;
        await supabase.from('payout_records').update({ message_sent_at: null, message_body: null }).in('id', claimedIds).eq('message_sent_at', nowIso);
      };
      if (claimedIds.length !== recIds.length) {
        await release();
        failed.push({ user_id: uid, display_name: q.display_name, reason: '別の操作で送信済みになっていました。一覧を読み込み直してください' });
        continue;
      }
      let out;
      try { out = await notifyMember(userById.get(q.user_id), { chatwork: q.text, slack: q.text }); }
      catch (e) { out = { ok: false, reason: e.message }; }
      if (!out.ok) {
        await release();
        failed.push({ user_id: uid, display_name: q.display_name, reason: out.reason || '送信できませんでした' });
        continue;
      }
      if (out.body && out.body !== q.text) {
        await supabase.from('payout_records').update({ message_body: out.body }).in('id', claimedIds);
      }
      sent.push({ user_id: uid, display_name: q.display_name, channel: out.channel || null });
    }
    console.log(`[payout-prep/notify] by user=${req.user?.id} sent=${sent.length} failed=${failed.length}`);
    res.json({ ok: failed.length === 0, sent, failed });
  } catch (e) {
    console.error('[payout-prep/notify]', e.message);
    res.status(500).json({ error: `連絡の送信に失敗しました: ${e.message}` });
  }
});

module.exports = router;
