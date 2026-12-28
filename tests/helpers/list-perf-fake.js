// tests/helpers/list-perf-fake.js
// 一覧系 API（メンバー・チーム・案件・クリエイティブ一覧・誕生日）の特性テスト用の道具。
//
// 1) メモリ上の偽 supabase（PostgREST の読み取りのごく一部を再現）
//    - select の文字列どおりに列を返す（埋め込み・別名・!inner を含む）。select に書いていない列は返さない
//      → 「base64 の列を DB から引いていないか」「引かなくなっても応答が同じか」を確かめられる
//    - 表に無い列を select / 絞り込みに使うと、PostgREST と同じ形のエラー（42703）を返す
//      → 列が無い環境向けの fallback 経路を確かめられる
//    - 問い合わせを記録する（どの表に・どの列を・どんな条件で）
// 2) 「直列の DB 往復の段数」を数える仕組み
//    - await された問い合わせは、少し待ってから「同時に出ていた分」をまとめて返す（＝ 1 段）
//    - 前の段の結果を受け取ってから出た問い合わせは、次の段になる
//    → 段数 ＝ 直列に待っている往復の回数（本番では 1 段 ≒ 170ms）
// 3) ../auth の代役（ヘッダでログイン中の人・ロールを切り替える）
//
// 使い方:
//   jest.mock('../supabase', () => require('./helpers/list-perf-fake').client);
//   jest.mock('../auth', () => require('./helpers/list-perf-fake').authMock());
//   const fake = require('./helpers/list-perf-fake');
//   beforeEach(() => fake.reset());
'use strict';

const WAVE_MS = 6; // 同時に出た問い合わせをまとめて返すまでの待ち時間

const state = {
  tables: {},     // 表名 -> 行の配列
  columns: {},    // 表名 -> 列名の配列（省略時は行のキーの和集合）
  relations: {},  // 表名 -> { '<埋め込み先>[!ヒント]': { table, kind: 'one'|'many', local, foreign } }
  log: [],        // 実行された問い合わせ（出した順）
  failWhen: null, // (q) => エラーオブジェクト | null（失敗の注入）
  grants: {},     // ロール -> 許可されている permission_key の配列（admin は常に許可）
  permError: null, // 文字列を入れると roleCodesHavePermission が失敗する（権限が読めないときの再現）
};

let pending = [];
let timer = null;
let waveNo = 0;

// ---------- select の解析 ----------
function splitTop(str) {
  const out = [];
  let depth = 0;
  let cur = '';
  for (const ch of str) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) { out.push(cur); cur = ''; continue; }
    cur += ch;
  }
  if (cur) out.push(cur);
  return out.filter(Boolean);
}

const norm = (sel) => String(sel == null ? '*' : sel).replace(/\s+/g, '');

function parseSelect(sel) {
  return splitTop(norm(sel)).map((item) => {
    const open = item.indexOf('(');
    if (open < 0) {
      if (item === '*') return { type: 'star' };
      if (/[:>!]/.test(item)) throw new Error(`list-perf-fake: 未対応の select 項目「${item}」`);
      return { type: 'col', name: item };
    }
    if (!item.endsWith(')')) throw new Error(`list-perf-fake: select の括弧が閉じていません「${item}」`);
    const head = item.slice(0, open);
    const body = item.slice(open + 1, -1);
    const colon = head.indexOf(':');
    const alias = colon >= 0 ? head.slice(0, colon) : null;
    const parts = (colon >= 0 ? head.slice(colon + 1) : head).split('!');
    const hints = parts.slice(1);
    return {
      type: 'embed',
      name: alias || parts[0],
      relKey: [parts[0], ...hints.filter(h => h !== 'inner' && h !== 'left')].join('!'),
      inner: hints.includes('inner'),
      children: parseSelect(body),
    };
  });
}

// ---------- エラー（PostgREST と同じ { code, message } の形で返す） ----------
class FakeDbError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

function columnsOf(table) {
  if (state.columns[table]) return state.columns[table];
  const seen = [];
  for (const r of state.tables[table] || []) {
    for (const k of Object.keys(r)) if (!seen.includes(k)) seen.push(k);
  }
  return seen;
}

const clone = (v) => (v !== null && typeof v === 'object' ? JSON.parse(JSON.stringify(v)) : v);
const cell = (row, col) => (row[col] === undefined ? null : clone(row[col]));

// ---------- 絞り込み ----------
function likeToRegex(pattern, ignoreCase) {
  const body = String(pattern)
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/%/g, '.*')
    .replace(/_/g, '.');
  return new RegExp(`^${body}$`, ignoreCase ? 'is' : 's');
}

function condFn(table, col, op, val) {
  if (!columnsOf(table).includes(col)) throw new FakeDbError('42703', `column ${table}.${col} does not exist`);
  switch (op) {
    case 'eq': return (r) => r[col] != null && String(r[col]) === String(val);
    case 'neq': return (r) => r[col] != null && String(r[col]) !== String(val); // SQL と同じく NULL は落ちる
    case 'in': { const set = (val || []).map(String); return (r) => r[col] != null && set.includes(String(r[col])); }
    case 'like': { const re = likeToRegex(val, false); return (r) => r[col] != null && re.test(String(r[col])); }
    case 'ilike': { const re = likeToRegex(val, true); return (r) => r[col] != null && re.test(String(r[col])); }
    case 'is': if (val === null || val === 'null') return (r) => r[col] == null; break;
    case 'not.is': if (val === null || val === 'null') return (r) => r[col] != null; break;
    default: break;
  }
  throw new Error(`list-perf-fake: 未対応の絞り込み ${op}(${col}, ${val})`);
}

// or('a.ilike.%x%,b.eq.y,id.in.(1,2)') の 1 条件を関数にする
function orFn(table, expr) {
  const fns = splitTop(String(expr)).map((part) => {
    const i = part.indexOf('.');
    const j = part.indexOf('.', i + 1);
    if (i < 0 || j < 0) throw new Error(`list-perf-fake: 未対応の or() 条件「${part}」`);
    const col = part.slice(0, i);
    const op = part.slice(i + 1, j);
    const raw = part.slice(j + 1);
    if (op === 'in') return condFn(table, col, 'in', raw.replace(/^\(|\)$/g, '').split(',').filter(Boolean));
    return condFn(table, col, op, raw);
  });
  return (r) => fns.some(f => f(r));
}

// 記録した絞り込みを「親の行にかけるもの」と「埋め込み先にかけるもの」に分ける
function buildFilters(q) {
  const parent = [];
  const embedded = {}; // 埋め込みの名前（別名 or 表名）-> [(埋め込み先の表名) => 関数]
  const pushEmbedded = (name, make) => { (embedded[name] || (embedded[name] = [])).push(make); };
  for (const [op, a, b] of q.filters) {
    if (op === 'or') {
      if (b) pushEmbedded(b, (t) => orFn(t, a));
      else parent.push(orFn(q.table, a));
      continue;
    }
    const dot = String(a).indexOf('.');
    if (dot >= 0) {
      const name = a.slice(0, dot);
      const col = a.slice(dot + 1);
      pushEmbedded(name, (t) => condFn(t, col, op, b));
    } else {
      parent.push(condFn(q.table, a, op, b));
    }
  }
  return { parent, embedded };
}

// ---------- 射影（select どおりに列を並べる。!inner で相手が無い行は DROP） ----------
const DROP = Symbol('drop');

function project(table, row, nodes, embedded) {
  const cols = columnsOf(table);
  const out = {};
  for (const n of nodes) {
    if (n.type === 'star') { for (const c of cols) out[c] = cell(row, c); continue; }
    if (n.type === 'col') {
      if (!cols.includes(n.name)) throw new FakeDbError('42703', `column ${table}.${n.name} does not exist`);
      out[n.name] = cell(row, n.name);
      continue;
    }
    const rel = (state.relations[table] || {})[n.relKey];
    if (!rel) {
      throw new FakeDbError('PGRST200', `Could not find a relationship between '${table}' and '${n.relKey}' in the schema cache`);
    }
    const filters = (embedded[n.name] || []).map(make => make(rel.table));
    const children = (state.tables[rel.table] || []).filter((c) => (rel.kind === 'one'
      ? row[rel.local] != null && c[rel.foreign || 'id'] === row[rel.local]
      : c[rel.foreign] === row[rel.local || 'id']));
    const kept = [];
    for (const c of children) {
      if (!filters.every(f => f(c))) continue;
      const p = project(rel.table, c, n.children, {});
      if (p !== DROP) kept.push(p);
    }
    if (rel.kind === 'one') {
      if (!kept.length && n.inner) return DROP;
      out[n.name] = kept[0] || null;
    } else {
      if (!kept.length && n.inner) return DROP;
      out[n.name] = kept;
    }
  }
  return out;
}

// ---------- 並び順（Postgres の既定: 昇順は NULL が最後、降順は NULL が最初） ----------
function sortRows(rows, orders) {
  let out = rows.slice();
  for (const [col, opts] of orders.slice().reverse()) {
    const asc = opts.ascending !== false;
    const nullsFirst = opts.nullsFirst === undefined ? !asc : !!opts.nullsFirst;
    out = out
      .map((r, i) => ({ r, i }))
      .sort((x, y) => {
        const a = x.r[col]; const b = y.r[col];
        if (a == null || b == null) {
          if (a == null && b == null) return x.i - y.i;
          return (a == null) === nullsFirst ? -1 : 1;
        }
        if (a < b) return asc ? -1 : 1;
        if (a > b) return asc ? 1 : -1;
        return x.i - y.i;
      })
      .map(x => x.r);
  }
  return out;
}

const NOT_SINGLE = { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' };

function execute(q) {
  try {
    if (state.failWhen) {
      const injected = state.failWhen(q);
      if (injected) return { data: null, error: injected, count: null };
    }
    if (q.op !== 'select') return { data: null, error: null, count: null }; // 書き込みは記録だけ（何もしない）
    if (!(q.table in state.tables)) throw new FakeDbError('42P01', `relation "public.${q.table}" does not exist`);
    const nodes = parseSelect(q.select);
    const { parent, embedded } = buildFilters(q);
    for (const [col] of q.order) {
      if (!columnsOf(q.table).includes(col)) throw new FakeDbError('42703', `column ${q.table}.${col} does not exist`);
    }
    const matched = sortRows(state.tables[q.table].filter(r => parent.every(f => f(r))), q.order);
    let rows = [];
    for (const r of matched) {
      const p = project(q.table, r, nodes, embedded);
      if (p !== DROP) rows.push(p);
    }
    const count = q.count ? rows.length : null;
    if (q.range) rows = rows.slice(q.range[0], q.range[1] + 1);
    if (q.limit != null) rows = rows.slice(0, q.limit);
    if (q.head) return { data: null, error: null, count };
    if (q.mode === 'maybeSingle') {
      if (rows.length > 1) return { data: null, error: { ...NOT_SINGLE }, count };
      return { data: rows[0] || null, error: null, count };
    }
    if (q.mode === 'single') {
      if (rows.length !== 1) return { data: null, error: { ...NOT_SINGLE }, count };
      return { data: rows[0], error: null, count };
    }
    return { data: rows, error: null, count };
  } catch (e) {
    if (e instanceof FakeDbError) return { data: null, error: { code: e.code, message: e.message }, count: null };
    throw e;
  }
}

// ---------- 段（同時に出た問い合わせ）ごとにまとめて返す ----------
function flush() {
  timer = null;
  const batch = pending;
  pending = [];
  waveNo += 1;
  for (const p of batch) {
    p.q.wave = waveNo;
    try {
      const result = execute(p.q);
      // DB から受け取った中身（JSON）も残す: 転送量や「base64 を引いていないか」を確かめる用
      p.q.resultJson = JSON.stringify(result.data === undefined ? null : result.data);
      p.resolve(result);
    } catch (e) { p.reject(e); }
  }
}

function enqueue(q) {
  // supabase-js と同じく、await（then）されたときに初めて実行を始める。
  // 同じビルダーを 2 回 await すると 2 回実行される点も同じ。
  const rec = { ...q, filters: q.filters.slice(), order: q.order.slice(), wave: null };
  state.log.push(rec);
  return new Promise((resolve, reject) => {
    pending.push({ q: rec, resolve, reject });
    if (!timer) timer = setTimeout(flush, WAVE_MS);
  });
}

function builder(table) {
  const q = { table, op: 'select', select: '*', count: null, head: false, filters: [], order: [], range: null, limit: null, mode: 'many' };
  const add = (...f) => { q.filters.push(f); return b; };
  const b = {
    select(cols, opts) {
      if (q.op === 'select') {
        q.select = cols == null ? '*' : cols;
        if (opts) { q.count = opts.count || null; q.head = !!opts.head; }
      }
      return b;
    },
    eq: (c, v) => add('eq', c, v),
    neq: (c, v) => add('neq', c, v),
    in: (c, vs) => add('in', c, vs),
    like: (c, p) => add('like', c, p),
    ilike: (c, p) => add('ilike', c, p),
    is: (c, v) => add('is', c, v),
    not: (c, op, v) => add(`not.${op}`, c, v),
    or: (expr, opts) => add('or', expr, (opts && (opts.foreignTable || opts.referencedTable)) || null),
    order(c, opts) { q.order.push([c, opts || {}]); return b; },
    range(from, to) { q.range = [from, to]; return b; },
    limit(n) { q.limit = n; return b; },
    maybeSingle() { q.mode = 'maybeSingle'; return b; },
    single() { q.mode = 'single'; return b; },
    then(onFulfilled, onRejected) { return enqueue(q).then(onFulfilled, onRejected); },
  };
  // 書き込みは、一覧の読み取りでは呼ばれないはず。呼ばれたら記録に残って気づけるようにする
  for (const w of ['insert', 'update', 'upsert', 'delete']) b[w] = () => { q.op = w; return b; };
  return b;
}

const client = {
  from: (table) => builder(table),
  rpc: async () => ({ data: null, error: null }),
  storage: { from: () => ({}) },
};

// ---------- 記録の読み出し ----------
const fmtVal = (v) => (Array.isArray(v) ? `[${v.join(',')}]` : String(v));

function describe(q) {
  const parts = [q.op === 'select' ? `${q.table} select(${norm(q.select)})` : `${q.table} ${q.op}`];
  if (q.count) parts.push(`count=${q.count}`);
  if (q.head) parts.push('head');
  for (const [op, a, b] of q.filters) {
    if (op === 'or') parts.push(b ? `or@${b}(${a})` : `or(${a})`);
    else parts.push(`${op}(${a},${fmtVal(b)})`);
  }
  for (const [col, opts] of q.order) {
    const nulls = opts.nullsFirst === undefined ? '' : (opts.nullsFirst ? '.nullsfirst' : '.nullslast');
    parts.push(`order(${col}.${opts.ascending === false ? 'desc' : 'asc'}${nulls})`);
  }
  if (q.range) parts.push(`range(${q.range[0]},${q.range[1]})`);
  if (q.limit != null) parts.push(`limit(${q.limit})`);
  if (q.mode !== 'many') parts.push(q.mode);
  return parts.join(' ');
}

/** 問い合わせの一覧（「段| 問い合わせ」の文字列。段ごと・出した順） */
const queries = () => state.log.map(q => `${q.wave}| ${describe(q)}`);
/** 段を外して並べ替えた一覧（同時性・順序だけが変わったことの確認用） */
const queriesSorted = () => state.log.map(describe).sort();
/** 直列の DB 往復の段数 */
const stages = () => new Set(state.log.map(q => q.wave)).size;
/** DB から受け取った JSON の合計バイト数（表を指定するとその表だけ） */
const receivedBytes = (table) => state.log
  .filter(q => !table || q.table === table)
  .reduce((sum, q) => sum + Buffer.byteLength(q.resultJson || ''), 0);
/** DB から受け取った JSON をつなげた文字列（「base64 を引いていない」ことの確認用） */
const receivedText = (table) => state.log.filter(q => !table || q.table === table).map(q => q.resultJson || '').join('\n');
/** 記録だけを消す（同じデータのまま次のリクエストを数えるとき） */
function clearLog() { state.log = []; waveNo = 0; }

function reset() {
  state.tables = {};
  state.columns = {};
  state.relations = {};
  state.failWhen = null;
  state.grants = {};
  state.permError = null;
  clearLog();
}

// ---------- ../auth の代役 ----------
// ヘッダ: x-test-user（ログイン中の人の id）/ x-test-role（その人のロール）
//         x-test-super + x-view-as（最高管理者の VIEW AS。本物と同じく最高管理者のときだけ効く）
//         x-test-cold-roles（ロールのキャッシュ切れを再現: 実効ロールの取得で DB を 1 往復する）
const expandRole = (role) => (role === 'producer_director' ? ['producer', 'director'] : [role]);
const effectiveRoleOf = (req) => {
  const viewAs = String(req.headers['x-view-as'] || '').trim().toLowerCase();
  return (viewAs && req.headers['x-test-super']) ? viewAs : req.user.role;
};
const roleHasPermission = (role, key) => role === 'admin' || (state.grants[role] || []).includes(key);

function authMock() {
  const login = (req, res, next) => {
    const id = req.headers['x-test-user'];
    if (!id) return res.status(401).json({ error: 'ログインが必要です', redirect: '/login.html' });
    req.user = { id, role: req.headers['x-test-role'] || 'editor' };
    next();
  };
  return {
    requireAuth: login,
    requireRole: () => login,
    requireLevel: () => login,
    requirePermission: () => login,
    requireAnyPermission: () => login,
    requireSuperAdmin: login,
    isSuperAdminUser: () => false,
    userHasPermission: async (role, key) => roleHasPermission(role, key),
    getEffectiveRole: (req) => effectiveRoleOf(req),
    getEffectiveRoleCodes: async (req) => {
      if (req.headers['x-test-cold-roles']) {
        // 本物（utils/roles.js#getUserRoleCodes）のキャッシュ切れと同じく、user_roles を 1 往復読む
        await client.from('user_roles').select('role_id').eq('user_id', req.user.id);
      }
      return expandRole(effectiveRoleOf(req));
    },
    invalidatePermissionsCache: () => {},
    invalidateUserCache: () => {},
  };
}

/** ../utils/roles の代役に渡す: ロール集合が権限を持つか（grants を見る） */
const roleCodesHavePermission = async (codes, key) => {
  if (state.permError) throw new Error(state.permError);
  return (codes || []).some(c => roleHasPermission(c, key));
};

// ---------- express に載せて実際に HTTP で叩く ----------
async function startApp(router) {
  const express = require('express');
  const app = express();
  app.use(express.json());
  app.use('/api', router);
  const server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
  return { base: `http://127.0.0.1:${server.address().port}/api`, close: () => server.close() };
}

/**
 * GET して { status, body, sha256 } を返す。
 * sha256 は応答本文（JSON の文字列そのもの）のハッシュ。キーの並び順まで含めて 1 バイトも変わっていないことの確認用。
 */
async function httpGet(url, headers = {}) {
  const res = await fetch(url, { headers });
  const text = await res.text();
  let body;
  try { body = JSON.parse(text); } catch (_) { body = text; }
  return { status: res.status, body, sha256: require('crypto').createHash('sha256').update(text).digest('hex'), text };
}

module.exports = {
  client,
  authMock,
  roleCodesHavePermission,
  startApp,
  httpGet,
  state,
  reset,
  clearLog,
  queries,
  queriesSorted,
  stages,
  receivedBytes,
  receivedText,
  describe,
  // 単体で確かめられるように（tests/helpers の自己点検用）
  _parseSelect: parseSelect,
  _execute: execute,
};
