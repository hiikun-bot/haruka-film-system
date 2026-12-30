// routes/payout-prep.js
// =============================================================
// 🏦 月末の支払い準備 API（ADR 060）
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
//   POST /mark-paid              { selections, lookback, paid_date, memo, expected_count, expected_total, accept_cautions }
//                                 → payout_records に status=paid・paid_at=着金日・paid_via=manual・memo・ledger_snapshot を付ける。本人への連絡は送らない
//   POST /bank-check             { selections, lookback, bank_text } → 銀行の「振込状況照会」との照合（二重払いの防止）
//   ※ /csv・/csv-zip・/mark-paid は bank_text が必須（サーバーが毎回照合する。画面の結果は信用しない）。
//     bank_text は保存しない・ログに出さない。照合の決まりは utils/payout-bank-check.js（ADR 060 追補 2026-12-28）
//   GET  /notify-queue           支払い済みにしたが「振り込みました」を送っていない人
//   PUT  /users/:id/transfer-kana          振込用カナ名義（ADR 060 Stage 3。列が無ければ 503）
//   POST /external/payees ・ PATCH /external/payees/:id      外部の支払先（口座は任意・全桁は返さない）
//   POST /external/payments ・ PATCH /external/payments/:id  外部の支払予定（取消・戻す・1 件だけ支払済み）
//   ※ /csv・/csv-zip・/mark-paid は external_payment_ids（外部の支払予定の id）も受け取る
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
const bankCheck = require('../utils/payout-bank-check');
const { maskAccountNumber } = require('../utils/zengin-format');

const router = express.Router();
const guard = [requireAuth, requirePermission('payout.page'), requireSuperAdmin];

const MAX_SELECTIONS = 300;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * 本文の選択: selections（メンバー: user_id × 月）と external_payment_ids（外部の支払予定・ADR 060 Stage 3）。
 * どちらか 1 つ以上は必要。
 */
function parseSelections(body) {
  const raw = body && Array.isArray(body.selections) ? body.selections : [];
  const extRaw = body && Array.isArray(body.external_payment_ids) ? body.external_payment_ids : [];
  if (!raw.length && !extRaw.length) return { error: '払う人を 1 人以上選んでください' };
  if (raw.length > MAX_SELECTIONS || extRaw.length > MAX_SELECTIONS) return { error: '一度に選べる人数を超えています' };
  const out = [];
  for (const s of raw) {
    const userId = typeof s?.user_id === 'string' ? s.user_id.trim() : '';
    if (!userId) return { error: 'selections の形式が正しくありません' };
    const months = Array.isArray(s.months) ? s.months.map(String).filter(m => /^\d{4}-\d{2}$/.test(m)) : [];
    out.push({ user_id: userId, months });
  }
  const externalIds = [...new Set(extRaw.map(String))];
  if (externalIds.some(id => !UUID_RE.test(id))) return { error: 'external_payment_ids の形式が正しくありません' };
  return { selections: out, externalIds };
}

/** メンバーと外部の支払先の選択を、最新の状態で組み立て直す */
function resolveSelection(r, parsed) {
  const mem = parsed.selections.length ? prep.applySelection(r.rows, parsed.selections) : { rows: [], problems: [] };
  let ext = { rows: [], problems: [] };
  if (parsed.externalIds.length) {
    if (!r.external || !r.external.available) ext = { rows: [], problems: ['外部の支払先のテーブルがまだ作られていません（DB の migration 未適用）'] };
    else ext = prep.applyExternalSelection(r.external.rows, parsed.externalIds);
  }
  return { rows: [...mem.rows, ...ext.rows], memberRows: mem.rows, externalRows: ext.rows, problems: [...mem.problems, ...ext.problems] };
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
    const ext = r.external || { available: false };
    res.json({
      today: r.today,
      rows: r.rows.map(prep.publicRow),
      summary: r.summary,
      transfer_kana_available: !!r.transferKanaAvailable,
      external: {
        available: !!ext.available,
        rows: (ext.rows || []).map(prep.publicExternalRow),
        payees: (ext.payees || []).map(publicPayee),
        recent: ext.recent || [],
      },
    });
  } catch (e) {
    console.error('[payout-prep/unpaid]', e.message);
    res.status(500).json({ error: `未払い一覧の取得に失敗しました: ${e.message}` });
  }
});

/** 画面で確認した件数・合計と、サーバーが今組み立てた内容が違うときの 409。同じなら null */
function expectedMismatch(body, rows) {
  const total = rows.reduce((s, x) => s + x.amount, 0);
  if (Number(body?.expected_count) === rows.length && Number(body?.expected_total) === total) return null;
  return { status: 409, body: { error: '確認した件数・合計と現在の内容が違います。一覧を読み込み直して、もう一度確かめてください', count: rows.length, total } };
}

/**
 * 銀行の記録（貼り付けた「振込状況照会」）と照合する。作ってはいけないときは { status, body } を返す。
 * 画面で照合ずみでも、CSV を作る直前にサーバーが毎回やり直す。
 */
function transferGate(body, rows, today) {
  const bank = bankCheck.parseBankHistory(body?.bank_text);
  if (!bank.ok) return { status: 400, body: { error: '銀行の記録と照合できないため、振込ファイルは作れません', problems: bank.problems } };
  const check = bankCheck.checkBeforeTransfer({ rows, entries: bank.entries, todayJst: today });
  const blockers = bankCheck.blockersOf(check, bankCheck.parseConfirmations(body?.confirmations));
  if (blockers.length) return { status: 409, body: { error: '二重払いのおそれがあるため、振込ファイルは作れません', problems: blockers, check } };
  return null;
}

// POST /bank-check（照合だけ。何も変えない）
router.post('/bank-check', ...guard, async (req, res) => {
  const parsed = parseSelections(req.body);
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  try {
    const bank = bankCheck.parseBankHistory(req.body?.bank_text);
    if (!bank.ok) return res.status(400).json({ error: '銀行の記録を読み取れませんでした', problems: bank.problems });
    const r = await source.loadUnpaid({ lookbackMonths: req.body?.lookback });
    const sel = resolveSelection(r, parsed);
    if (sel.problems.length) return res.status(409).json({ error: '選んだ内容が最新の状態と合いません。一覧を読み込み直してください', problems: sel.problems });
    const check = bankCheck.checkBeforeTransfer({ rows: sel.rows, entries: bank.entries, todayJst: r.today });
    const accepted = bank.entries.map(e => e.accepted_at).sort();
    res.set('Cache-Control', 'no-store');
    res.json({ ...check, bank_count: bank.total, bank_newest: accepted[accepted.length - 1] || null, bank_oldest: accepted[0] || null, reserved_count: bank.entries.filter(e => e.active && e.reserved).length });
  } catch (e) {
    console.error('[payout-prep/bank-check]', e.message);
    res.status(500).json({ error: `銀行の記録との照合に失敗しました: ${e.message}` });
  }
});

// POST /csv
router.post('/csv', ...guard, async (req, res) => {
  const parsed = parseSelections(req.body);
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  try {
    const r = await source.loadUnpaid({ lookbackMonths: req.body?.lookback });
    const sel = resolveSelection(r, parsed);
    if (sel.problems.length) return res.status(409).json({ error: '選んだ内容をそのまま CSV にできません。一覧を読み込み直してください', problems: sel.problems });
    const blocked = transferGate(req.body, sel.rows, r.today) || expectedMismatch(req.body, sel.rows);
    if (blocked) return res.status(blocked.status).json(blocked.body);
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
    const sel = resolveSelection(r, parsed);
    if (sel.problems.length) return res.status(409).json({ error: '選んだ内容をそのまま CSV にできません。一覧を読み込み直してください', problems: sel.problems });
    const blocked = transferGate(req.body, sel.rows, r.today) || expectedMismatch(req.body, sel.rows);
    if (blocked) return res.status(blocked.status).json(blocked.body);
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

/** 外部の支払予定を支払済みにする（未払いのものだけ・受付番号は既存メモに追記）。件数は 1 相手あたり数件 */
async function markExternalPaid({ paidDate, memo, payments }) {
  const nowIso = new Date().toISOString();
  const doneIds = [];
  let skipped = 0;
  for (const pm of payments) {
    const { data, error } = await supabase.from('external_payments')
      .update({ status: 'paid', paid_at: prep.paidAtIso(paidDate), memo: prep.mergeMemo(pm.memo, memo), updated_at: nowIso })
      .eq('id', pm.id).eq('status', 'unpaid').select('id');
    if (error) return { error: error.message, done: doneIds.length > 0, doneIds };
    if ((data || []).length) doneIds.push(pm.id); else skipped += 1;
  }
  return { done: doneIds.length > 0, doneIds, skipped: skipped > 0 };
}

/** 外部の支払先を API に返す形（口座番号は下 4 桁だけ） */
function publicPayee(p) {
  const { account_number: acct, ...rest } = p || {};
  return { ...rest, account_number_last4: acct ? maskAccountNumber(acct) : null, has_bank: !!(p && (p.bank_code || p.branch_code || acct)) };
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
    const sel = resolveSelection(r, parsed);
    if (sel.problems.length) return res.status(409).json({ error: '選んだ内容が最新の状態と合いません。一覧を読み込み直してください', problems: sel.problems });
    // 確認後に請求書が変わっていたら止める
    const changed = expectedMismatch(req.body, sel.rows);
    if (changed) return res.status(changed.status).json(changed.body);

    // 銀行に「1 回ずつ・同じ金額・同じ振込日」で入っていることを確かめてから記録する（ADR 060 追補 2026-12-28）
    const bank = bankCheck.parseBankHistory(req.body?.bank_text);
    if (!bank.ok) return res.status(400).json({ error: '銀行の記録と照合できないため、支払い済みにできません', problems: bank.problems });
    const after = bankCheck.checkAfterTransfer({ rows: sel.rows, entries: bank.entries, paidDate: date.value });
    if (!after.ok) {
      return res.status(409).json({
        error: '銀行の記録と合わない人がいるため、だれも支払い済みにしていません',
        problems: after.results.filter(x => !x.ok).map(x => `${x.display_name}: ${x.problems.join(' / ')}`),
      });
    }
    // 二重かもしれないものは、人が見て確かめるまで記録しない
    if (after.caution_count && req.body?.accept_cautions !== true) {
      return res.status(409).json({
        error: '確かめてほしい振込があります。まだ、だれも支払い済みにしていません',
        needs_confirm: true,
        problems: after.results.filter(x => x.cautions.length).map(x => `${x.display_name}: ${x.cautions.join(' / ')}`),
      });
    }
    const receiptOf = new Map(after.results.map(x => [x.user_id, x.receipt]));
    const memoOf = (row) => prep.memoWithReceipt(memo, receiptOf.get(row.user_id));

    const recByKey = new Map((r.payoutRecords || []).map(x => [prep.recordKey(x.user_id, x.year, x.month), x]));
    const marked = [];
    const skipped = [];
    const errors = [];
    for (const row of sel.externalRows) {
      const out = await markExternalPaid({ paidDate: date.value, memo: memoOf(row), payments: row.payments });
      if (out.error) errors.push({ user_id: row.user_id, display_name: row.display_name, month: '外部', error: out.error });
      if (out.skipped) skipped.push({ user_id: row.user_id, display_name: row.display_name, month: '外部' });
      if (out.done) marked.push({ user_id: row.user_id, display_name: row.display_name, months: [], external_payment_ids: out.doneIds });
    }
    for (const row of sel.memberRows) {
      const done = [];
      for (const month of row.months) {
        const out = await markMonthPaid({ row, month, paidDate: date.value, memo: memoOf(row), recByKey });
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
      let out; // 金額が入るので共有の部屋には出さない（届かない人は管理者のマイチャットへ転送依頼）
      try { out = await notifyMember(userById.get(q.user_id), { chatwork: q.text, slack: q.text }, { privateOnly: true }); }
      catch (e) { out = { ok: false, reason: e.message }; }
      if (!out.ok) {
        await release();
        failed.push({ user_id: uid, display_name: q.display_name, reason: out.reason || '送信できませんでした' });
        continue;
      }
      if (out.body && out.body !== q.text) {
        await supabase.from('payout_records').update({ message_body: out.body }).in('id', claimedIds);
      }
      sent.push({ user_id: uid, display_name: q.display_name, channel: out.channel || null, forwarded: !!out.forwarded });
    }
    console.log(`[payout-prep/notify] by user=${req.user?.id} sent=${sent.length} failed=${failed.length}`);
    res.json({ ok: failed.length === 0, sent, failed });
  } catch (e) {
    console.error('[payout-prep/notify]', e.message);
    res.status(500).json({ error: `連絡の送信に失敗しました: ${e.message}` });
  }
});

// ---------- 振込用カナ名義（ADR 060 Stage 3）----------
// PUT /users/:id/transfer-kana { transfer_holder_kana }（空で消す）
router.put('/users/:id/transfer-kana', ...guard, async (req, res) => {
  const id = String(req.params.id || '');
  if (!UUID_RE.test(id)) return res.status(400).json({ error: 'メンバーの指定が正しくありません' });
  const v = prep.validateTransferKana(req.body?.transfer_holder_kana);
  if (!v.ok) return res.status(400).json({ error: v.error });
  try {
    const { data, error } = await supabase.from('users')
      .update({ transfer_holder_kana: v.value }).eq('id', id).select('id');
    if (error) {
      if (isMissingColumn(error)) return res.status(503).json({ error: '振込用カナ名義の列がまだ作られていません（DB の migration 未適用）' });
      throw error;
    }
    if (!(data || []).length) return res.status(404).json({ error: 'メンバーが見つかりません' });
    console.log(`[payout-prep/transfer-kana] by user=${req.user?.id} target=${id} set=${v.value ? 1 : 0}`);
    res.json({ ok: true, transfer_holder_kana: v.value, preview: v.preview });
  } catch (e) {
    console.error('[payout-prep/transfer-kana]', e.message);
    res.status(500).json({ error: `振込用カナ名義の保存に失敗しました: ${e.message}` });
  }
});

// ---------- 外部の支払先・支払予定（ADR 060 Stage 3）----------
function externalUnavailable(res, error) {
  if (source.isMissingColumnError(error) || /does not exist|could not find the table|schema cache/i.test(String(error?.message || '')) || ['42P01', 'PGRST205'].includes(String(error?.code || ''))) {
    res.status(503).json({ error: '外部の支払先のテーブルがまだ作られていません（DB の migration 未適用）' });
    return true;
  }
  return false;
}

// POST /external/payees
router.post('/external/payees', ...guard, async (req, res) => {
  const v = prep.validateExternalPayee(req.body);
  if (!v.ok) return res.status(400).json({ error: v.error });
  try {
    const { data, error } = await supabase.from('external_payees')
      .insert({ ...v.value, created_by: req.user?.id || null }).select(source.PAYEE_COLUMNS).single();
    if (error) { if (externalUnavailable(res, error)) return; throw error; }
    console.log(`[payout-prep/external-payee] create by user=${req.user?.id}`);
    res.json({ ok: true, payee: publicPayee(data) });
  } catch (e) {
    console.error('[payout-prep/external-payee]', e.message);
    res.status(500).json({ error: `支払先の登録に失敗しました: ${e.message}` });
  }
});

// PATCH /external/payees/:id（口座を消すときは口座の項目を空で送る）
router.patch('/external/payees/:id', ...guard, async (req, res) => {
  const id = String(req.params.id || '');
  if (!UUID_RE.test(id)) return res.status(400).json({ error: '支払先の指定が正しくありません' });
  const v = prep.validateExternalPayee(req.body, { partial: true });
  if (!v.ok) return res.status(400).json({ error: v.error });
  if (!Object.keys(v.value).length) return res.status(400).json({ error: '変更する項目がありません' });
  try {
    const { data, error } = await supabase.from('external_payees')
      .update({ ...v.value, updated_at: new Date().toISOString() }).eq('id', id).select(source.PAYEE_COLUMNS);
    if (error) { if (externalUnavailable(res, error)) return; throw error; }
    if (!(data || []).length) return res.status(404).json({ error: '支払先が見つかりません' });
    console.log(`[payout-prep/external-payee] update by user=${req.user?.id} target=${id}`);
    res.json({ ok: true, payee: publicPayee(data[0]) });
  } catch (e) {
    console.error('[payout-prep/external-payee]', e.message);
    res.status(500).json({ error: `支払先の更新に失敗しました: ${e.message}` });
  }
});

// POST /external/payments
router.post('/external/payments', ...guard, async (req, res) => {
  const v = prep.validateExternalPayment(req.body);
  if (!v.ok) return res.status(400).json({ error: v.error });
  try {
    const { data, error } = await supabase.from('external_payments')
      .insert({ ...v.value, created_by: req.user?.id || null }).select(source.PAYMENT_COLUMNS).single();
    if (error) {
      if (externalUnavailable(res, error)) return;
      if (String(error.code) === '23503') return res.status(400).json({ error: '支払先が見つかりません' });
      throw error;
    }
    console.log(`[payout-prep/external-payment] create by user=${req.user?.id}`);
    res.json({ ok: true, payment: data });
  } catch (e) {
    console.error('[payout-prep/external-payment]', e.message);
    res.status(500).json({ error: `支払予定の登録に失敗しました: ${e.message}` });
  }
});

// PATCH /external/payments/:id
//   内容の変更（未払いのものだけ）／ { status: 'cancelled' } 取り消し／ { status: 'unpaid' } 支払済み・取消を戻す／
//   { status: 'paid', paid_date, memo } 1 件だけ支払済みにする（CSV を使わず手で振り込んだとき）
router.patch('/external/payments/:id', ...guard, async (req, res) => {
  const id = String(req.params.id || '');
  if (!UUID_RE.test(id)) return res.status(400).json({ error: '支払予定の指定が正しくありません' });
  const body = req.body || {};
  const nowIso = new Date().toISOString();
  let patch;
  let onlyIf = null;
  if ('status' in body) {
    const st = String(body.status);
    if (st === 'paid') {
      const date = prep.validatePaidDate(body.paid_date, source.todayJst());
      if (!date.ok) return res.status(400).json({ error: date.error });
      patch = { status: 'paid', paid_at: prep.paidAtIso(date.value), updated_at: nowIso };
      if (prep.cleanMemo(body.memo)) patch.memo = prep.cleanMemo(body.memo); // 空なら、前のメモを消さない
      onlyIf = 'unpaid';
    } else if (st === 'cancelled') { patch = { status: 'cancelled', updated_at: nowIso }; onlyIf = 'unpaid'; }
    else if (st === 'unpaid') { patch = { status: 'unpaid', paid_at: null, updated_at: nowIso }; }
    else return res.status(400).json({ error: 'status が正しくありません' });
  } else {
    const v = prep.validateExternalPayment(body, { partial: true });
    if (!v.ok) return res.status(400).json({ error: v.error });
    if (!Object.keys(v.value).length) return res.status(400).json({ error: '変更する項目がありません' });
    patch = { ...v.value, updated_at: nowIso };
    onlyIf = 'unpaid';
  }
  try {
    let q = supabase.from('external_payments').update(patch).eq('id', id);
    if (onlyIf) q = q.eq('status', onlyIf);
    const { data, error } = await q.select(source.PAYMENT_COLUMNS);
    if (error) { if (externalUnavailable(res, error)) return; throw error; }
    if (!(data || []).length) return res.status(409).json({ error: '未払いの支払予定ではないため変更できません。一覧を読み込み直してください' });
    console.log(`[payout-prep/external-payment] update by user=${req.user?.id} target=${id} status=${patch.status || '-'}`);
    res.json({ ok: true, payment: data[0] });
  } catch (e) {
    console.error('[payout-prep/external-payment]', e.message);
    res.status(500).json({ error: `支払予定の更新に失敗しました: ${e.message}` });
  }
});

module.exports = router;
