// utils/monthend-notify-source.js — 月末の請求の知らせ（ADR 059）の読み出し（Supabase）
// =============================================================
// 判定・文面は utils/monthend-notify.js（純関数）。ここは DB から材料を集めるだけ。書き込みはしない。
// supabase は引数で受け取る（jest ではフェイクを渡す）。
//
// N+1 にしない: 全メンバー分を「期間で 1 回」読んでから人ごとに振り分ける。
//   .in() に渡す ID は 150 件ずつに分ける（URL 長対策・PR #919）。base64 列は select しない（PR #940）。
// =============================================================

const IE = require('./invoice-editor');
const M = require('./monthend-notify');
const { payeeDesignations } = require('./pricing');

const PAGE_SIZE = 1000;
const IN_CHUNK = 150;
const STATUS_DELIVERED = '納品';
// 管理者（請求書を受け取る側）を A の対象から外すための目印。振込管理は管理者だけが開ける
const ADMIN_PERMISSION_KEY = 'payout.page';
const USER_COLUMNS = 'id, full_name, nickname, is_active, chatwork_dm_id, chatwork_direct_room_id, slack_dm_id, rank';

function chunk(arr, n = IN_CHUNK) {
  const out = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
}

function pad2(n) { return String(n).padStart(2, '0'); }

/** 'YYYY-MM' の [1 日, 翌月 1 日)（DATE 列の文字列比較用） */
function monthDateRange(year, month) {
  const end = month === 12 ? `${year + 1}-01-01` : `${year}-${pad2(month + 1)}-01`;
  return { start: `${year}-${pad2(month)}-01`, end };
}

/** range で全件読む。build は呼ぶたびに新しいクエリを返す関数 */
async function fetchAll(build) {
  const rows = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await build().range(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(error.message);
    rows.push(...(data || []));
    if (!data || data.length < PAGE_SIZE) break;
  }
  return rows;
}

/** system_settings → 設定（既定は A も B も OFF） */
async function loadConfig(supabase) {
  const { data, error } = await supabase.from('system_settings').select('key, value').in('key', M.CONFIG_KEYS);
  if (error) throw new Error(error.message);
  const map = {};
  for (const r of (data || [])) map[r.key] = r.value;
  return M.parseConfig(map);
}

async function readSetting(supabase, key) {
  const { data } = await supabase.from('system_settings').select('value').eq('key', key).maybeSingle();
  return data ? data.value : null;
}

/** 有効なメンバー（通知に使う列＋ランク） */
async function loadActiveUsers(supabase) {
  const rows = await fetchAll(() => supabase.from('users').select(USER_COLUMNS).order('id'));
  return new Map(rows.filter(u => u && u.is_active !== false).map(u => [u.id, u]));
}

/** 管理者（振込管理を開ける人）の user_id。ロールは user_roles 集合で判定（role の直書きをしない） */
async function loadAdminUserIds(users) {
  const { getUsersRolesMap, roleCodesHavePermission } = require('./roles');
  const out = new Set();
  const list = [...users.values()];
  if (!list.length) return out;
  const rolesMap = await getUsersRolesMap(list.map(u => u.id));
  for (const u of list) {
    const codes = (rolesMap.get(u.id) || []).map(r => (typeof r === 'string' ? r : r && r.code)).filter(Boolean);
    if (codes.length && await roleCodesHavePermission(codes, ADMIN_PERMISSION_KEY)) out.add(u.id);
  }
  return out;
}

/**
 * A（請求書の提出）の材料を集めて対象者を返す。
 * 請求書エディタの候補（GET /invoice-editor/candidates）と同じ取得条件・判定（IE.candidateOrFilter / classifyCandidate /
 * issuerCostRoles＋受取人指定 / 提出済み・承認済みの明細で二重請求を除く）を、全メンバー分まとめて 1 回で行う。
 * @param {object} supabase
 * @param {{ year: number, month: number, deps: { loadInvoiceEstimateLines: Function } }} p
 * @returns {Promise<{ mode: 'exclusive'|'inclusive', exclusiveFrom: string, targets: object[], users: Map }>}
 */
async function loadInvoiceTargets(supabase, { year, month, deps }) {
  const targetYm = IE.ymOf(year, month);
  const exclusiveFrom = IE.parseExclusiveFrom(await readSetting(supabase, 'invoice_exclusive_from').catch(() => null));
  if (!IE.isExclusiveYm(targetYm, exclusiveFrom)) {
    // 旧方式（内税）の月は請求書エディタを使わないので、この知らせの対象外
    return { mode: 'inclusive', exclusiveFrom, targets: [], users: new Map() };
  }
  const orFilter = IE.candidateOrFilter(year, month, exclusiveFrom);
  const { start, end } = monthDateRange(year, month);

  const [creativesAll, users, invoicesR, workEntries, installments] = await Promise.all([
    fetchAll(() => supabase.from('creatives').select(IE.CANDIDATE_CREATIVE_SELECT).or(orFilter).order('id')),
    loadActiveUsers(supabase),
    supabase.from('invoices').select('id, issuer_id, status, invoice_type').eq('year', year).eq('month', month),
    fetchAll(() => supabase.from('work_hour_entries')
      .select('id, user_id, project_id, minutes, hourly_rate_applied, expense_amount')
      .gte('work_date', start).lt('work_date', end).order('id')),
    loadInstallments(supabase, start, end),
  ]);
  if (invoicesR.error) throw new Error(invoicesR.error.message);

  // 請求できる（当月計上・前月までの未請求）CR だけを後段の材料にする
  const creatives = creativesAll.filter(c => {
    const kind = IE.classifyCandidate(c, c.projects, targetYm, { notBeforeYm: exclusiveFrom });
    return kind === 'billable' || kind === 'previous';
  });

  const creativeIds = creatives.map(c => c.id);
  const projectIds = [...new Set(creatives.map(c => c.project_id).filter(Boolean))];
  const [billedKeys, lines, adminIds] = await Promise.all([
    loadBilledKeys(supabase, creativeIds),
    loadLines(projectIds, deps),
    loadAdminUserIds(users),
  ]);

  // 受取人指定（D費 / P費）。請求書エディタの ieResolvePricing と同じランクで見る
  const designationsFor = (c, uid) => {
    const user = users.get(uid);
    const rankApplied = IE.issuerRankApplied(c, uid) ?? ((user && user.rank) || null);
    return payeeDesignations({ creative: c, userId: uid, rankApplied, linesByProject: lines.linesByProject, lineCostsByLine: lines.lineCostsByLine });
  };

  const targets = M.selectInvoiceTargets({
    creatives,
    targetYm,
    exclusiveFrom,
    billedKeys,
    designationsFor,
    invoices: invoicesR.data || [],
    hourlyUserIds: M.hourlyBillableUserIds(workEntries),
    installmentUserIds: M.installmentUserIds(installments),
    usersById: users,
    excludeUserIds: adminIds,
  });
  return { mode: 'exclusive', exclusiveFrom, targets, users };
}

/** 当月の月額定額・分割支払。テーブルが無い環境（migration 未適用）では空 */
async function loadInstallments(supabase, start, end) {
  const { data, error } = await supabase.from('line_payment_installments')
    .select('id, payee_user_id, payment_amount')
    .gte('target_month', start).lt('target_month', end);
  if (error) {
    console.warn('[monthend-notify] 月額定額・分割支払の読み出しに失敗（無いものとして続行）:', error.message);
    return [];
  }
  return data || [];
}

/** 提出済み・承認済みの請求書にある（発行者, CR, 費目）。チャンクごとに 1 クエリ */
async function loadBilledKeys(supabase, creativeIds) {
  const keys = new Set();
  const results = await Promise.all(chunk([...new Set(creativeIds)]).map(ids =>
    supabase.from('invoice_items')
      .select('creative_id, cost_type, inv:invoices!inner(id, status, issuer_id)')
      .in('creative_id', ids)
      .in('inv.status', IE.BILLED_STATUSES)));
  for (const r of results) {
    if (r.error) throw new Error(r.error.message);
    for (const row of (r.data || [])) {
      const issuer = row.inv && row.inv.issuer_id;
      if (issuer && row.creative_id && row.cost_type) keys.add(M.issuerBilledKey(issuer, row.creative_id, row.cost_type));
    }
  }
  return keys;
}

/** 案件の成果物グループと単価行（請求書エディタと同じ loadInvoiceEstimateLines を使う） */
async function loadLines(projectIds, deps) {
  const linesByProject = new Map();
  const lineCostsByLine = {};
  if (!projectIds.length) return { linesByProject, lineCostsByLine };
  if (!deps || typeof deps.loadInvoiceEstimateLines !== 'function') {
    throw new Error('loadInvoiceEstimateLines が登録されていません（routes/haruka.js の読み込み前）');
  }
  const parts = await Promise.all(chunk(projectIds).map(ids => deps.loadInvoiceEstimateLines(ids, 'monthend-notify')));
  for (const p of parts) {
    for (const [pid, ls] of p.linesByProject) linesByProject.set(pid, ls);
    Object.assign(lineCostsByLine, p.lineCostsByLine);
  }
  return { linesByProject, lineCostsByLine };
}

/** チーム代表ディレクターの逆引き（workers/overdue-notifier.js loadTeamContext と同じ） */
async function loadTeamContext(supabase) {
  const { data: teams, error } = await supabase.from('teams').select('id, director_id, team_members(user_id)');
  if (error) throw new Error(error.message);
  const directorIdByTeamId = new Map();
  const directorIdByUserId = new Map();
  for (const t of teams || []) {
    if (!t.director_id) continue;
    directorIdByTeamId.set(t.id, t.director_id);
    for (const tm of t.team_members || []) {
      if (tm.user_id && !directorIdByUserId.has(tm.user_id)) directorIdByUserId.set(tm.user_id, t.director_id);
    }
  }
  return { directorIdByTeamId, directorIdByUserId };
}

const MIDMONTH_CREATIVE_SELECT = `id, status, delivered_at, final_deadline, draft_deadline, created_at, force_delivered, project_id,
  projects(id, name, director_id, producer_id, clients(id, name, status)),
  creative_assignments(role, user_id, users(id, team_id))`;

/**
 * B（月の途中の点検）の材料を集めて、受信者ごとの担当案件を返す。
 * @returns {Promise<{ entries: Map<string, object>, users: Map }>}
 */
async function loadMidmonthTargets(supabase, { year, month }) {
  const targetYm = IE.ymOf(year, month);
  const prev = M.prevYm(targetYm);
  const since = `${prev}-01`;
  const { startIso, endIso } = IE.jstMonthRangeIso(year, month);
  const { end } = monthDateRange(year, month);

  const [delivered, inProgress, ctx, workEntries, users] = await Promise.all([
    fetchAll(() => supabase.from('creatives').select(MIDMONTH_CREATIVE_SELECT)
      .eq('status', STATUS_DELIVERED).gte('delivered_at', startIso).lt('delivered_at', endIso).order('id')),
    fetchAll(() => supabase.from('creatives').select(MIDMONTH_CREATIVE_SELECT)
      .neq('status', STATUS_DELIVERED).or(`final_deadline.gte.${since},final_deadline.is.null`).order('id')),
    loadTeamContext(supabase),
    fetchAll(() => supabase.from('work_hour_entries')
      .select('id, user_id, project_id, work_date, minutes, project:projects(id, name, clients(name))')
      .not('project_id', 'is', null)
      .gte('work_date', since).lt('work_date', end).order('id')),
    loadActiveUsers(supabase),
  ]);
  const entries = M.selectMidmonthTargets({
    creatives: [...delivered, ...inProgress],
    ctx,
    targetYm,
    workEntries,
    activeSinceYmd: since,
  });
  for (const uid of [...entries.keys()]) if (!users.has(uid)) entries.delete(uid); // 退会・無効の人には送らない
  return { entries, users };
}

module.exports = {
  loadConfig, readSetting, loadActiveUsers, loadAdminUserIds,
  loadInvoiceTargets, loadMidmonthTargets,
  __test: { chunk, monthDateRange, loadBilledKeys, loadInstallments, loadTeamContext, ADMIN_PERMISSION_KEY },
};
