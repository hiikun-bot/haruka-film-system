// supabase-js（PostgREST）の代役。メモリ上の表に対して、読み出し（select・埋め込み・フィルタ・並び・range）を
// 本物に近い形で実行し、次の 2 つを記録する。一覧 API の特性テスト（直す前後で応答と問い合わせが同じか）と、
// 問い合わせを並べた効果（直列の段数）の確認に使う。
//
//   log   … どの表に・どの列を・どんな条件で問い合わせたか（投げた順）
//   depth … 直列の往復の段数
//
// 段数の数え方:
//   どの問い合わせも同じ時間（latencyMs）かかるものとし、問い合わせを投げた時点で
//   「それまでに返ってきた問い合わせの段の最大」+1 をその問い合わせの段とする。
//   同時に投げた問い合わせは同じ段、前の結果を待ってから投げた問い合わせは次の段になる。
//   リクエストの中の最大値が「直列の往復の段数」（本番では 1 段 ≒ DB への 1 往復 ≒ 170ms）。
//
// 本物と同じく、問い合わせは await（then）されたときに初めて実行される。組み立てただけの問い合わせは記録しない。
// 書き込み（insert / update / delete / upsert）は記録だけして何もしない（読み出しの一覧 API のテスト用のため）。
'use strict';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DROP = Symbol('drop');

// ---------- select の解釈（`a, b, rel!hint(c, d), alias:rel!inner(e)`） ----------
function cleanSelect(columns) {
  return String(columns == null ? '*' : columns).replace(/\s+/g, '');
}

function parseSelect(str) {
  let i = 0;
  const parseList = () => {
    const nodes = [];
    while (i < str.length && str[i] !== ')') {
      if (str[i] === ',') { i += 1; continue; }
      let j = i;
      while (j < str.length && !',()'.includes(str[j])) j += 1;
      const token = str.slice(i, j);
      i = j;
      if (str[i] === '(') {
        i += 1;
        const children = parseList();
        i += 1; // ')'
        let alias = null; let rest = token;
        const ci = rest.indexOf(':');
        if (ci >= 0) { alias = rest.slice(0, ci); rest = rest.slice(ci + 1); }
        const parts = rest.split('!');
        nodes.push({
          kind: 'embed', name: parts[0], key: alias || parts[0],
          inner: parts.includes('inner'),
          hint: parts.slice(1).find((p) => p !== 'inner' && p !== 'left') || null,
          children,
        });
      } else if (token) {
        nodes.push({ kind: 'col', name: token });
      }
    }
    return nodes;
  };
  return parseList();
}

// ---------- 値の比較 ----------
const isDateLike = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}(T|\s|$)/.test(v);

function compare(a, b) {
  if (isDateLike(a) && isDateLike(b)) return Date.parse(a) - Date.parse(b);
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (typeof a === 'boolean' && typeof b === 'boolean') return Number(a) - Number(b);
  const sa = String(a); const sb = String(b);
  return sa < sb ? -1 : (sa > sb ? 1 : 0);
}

// SQL と同じく NULL との比較は成り立たない（false）
function looseEq(rowVal, v) {
  if (rowVal == null || v == null) return false;
  if (typeof rowVal !== 'string' && typeof v === 'string') return String(rowVal) === v;
  return rowVal === v;
}

function likeToRegExp(pattern, flags) {
  let re = '';
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === '\\' && i + 1 < pattern.length) { i += 1; re += pattern[i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
    else if (ch === '%') re += '[\\s\\S]*';
    else if (ch === '_') re += '[\\s\\S]';
    else re += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`, flags);
}

function isValue(raw) {
  if (raw === null || raw === 'null') return null;
  if (raw === true || raw === 'true') return true;
  if (raw === false || raw === 'false') return false;
  return raw;
}

// 1 つの条件（列・演算子・値）→ 行を受けて真偽を返す関数
function predicate(op, value) {
  switch (op) {
    case 'eq': return (v) => looseEq(v, value);
    case 'neq': return (v) => v != null && !looseEq(v, value);
    case 'gt': return (v) => v != null && compare(v, value) > 0;
    case 'gte': return (v) => v != null && compare(v, value) >= 0;
    case 'lt': return (v) => v != null && compare(v, value) < 0;
    case 'lte': return (v) => v != null && compare(v, value) <= 0;
    case 'like': { const re = likeToRegExp(String(value), ''); return (v) => typeof v === 'string' && re.test(v); }
    case 'ilike': { const re = likeToRegExp(String(value), 'i'); return (v) => typeof v === 'string' && re.test(v); }
    case 'in': return (v) => v != null && value.includes(v);
    case 'is': { const want = isValue(value); return (v) => (want === null ? v == null : v === want); }
    case 'cs': {
      const want = Array.isArray(value) ? value : String(value).replace(/^\{|\}$/g, '').split(',').filter(Boolean);
      return (v) => Array.isArray(v) && want.every((w) => v.includes(w));
    }
    default: throw new Error(`未対応の演算子: ${op}`);
  }
}

// or('a.eq.1,b.gt.2') の分解。{ } と ( ) の中のカンマでは切らない
function parseOr(str) {
  const terms = [];
  let depth = 0; let cur = '';
  for (const ch of String(str)) {
    if (ch === '{' || ch === '(') depth += 1;
    if (ch === '}' || ch === ')') depth -= 1;
    if (ch === ',' && depth === 0) { terms.push(cur); cur = ''; } else cur += ch;
  }
  if (cur) terms.push(cur);
  return terms.map((t) => {
    const i = t.indexOf('.'); const j = t.indexOf('.', i + 1);
    return { column: t.slice(0, i), op: t.slice(i + 1, j), value: t.slice(j + 1) };
  });
}

function showValue(v) {
  if (Array.isArray(v)) return `#${v.length}`;
  return v === null ? 'null' : String(v);
}

// ---------- 問い合わせの組み立て ----------
function makeBuilder(fake, table) {
  const q = { table, op: 'select', select: '*', filters: [], order: [], limit: null, range: null, single: null, unsupported: [] };
  let b; // 下で作る Proxy（メソッドチェーンの戻り値）
  // 条件の列名は「埋め込み名.列」のこともある。行から値を読むときは最後の列名だけを使う
  const bare = (column) => column.slice(column.lastIndexOf('.') + 1);
  const addFilter = (op, column, value, negate = false) => {
    const test = predicate(op, value);
    q.filters.push({
      column, op, value, negate,
      label: `${negate ? 'not.' : ''}${op}(${column},${showValue(value)})`,
      // not は SQL と同じく、NULL の行では成り立たない（not.is.null だけは「NULL でない」）
      test: negate
        ? (row) => (op === 'is' ? !test(row[bare(column)]) : (row[bare(column)] != null && !test(row[bare(column)])))
        : (row) => test(row[bare(column)]),
    });
    return b;
  };
  const api = {
    select: (cols) => { q.select = cleanSelect(cols); return b; },
    insert: (p) => { q.op = 'insert'; q.payload = p; return b; },
    update: (p) => { q.op = 'update'; q.payload = p; return b; },
    upsert: (p) => { q.op = 'upsert'; q.payload = p; return b; },
    delete: () => { q.op = 'delete'; return b; },
    eq: (c, v) => addFilter('eq', c, v),
    neq: (c, v) => addFilter('neq', c, v),
    gt: (c, v) => addFilter('gt', c, v),
    gte: (c, v) => addFilter('gte', c, v),
    lt: (c, v) => addFilter('lt', c, v),
    lte: (c, v) => addFilter('lte', c, v),
    like: (c, v) => addFilter('like', c, v),
    ilike: (c, v) => addFilter('ilike', c, v),
    in: (c, vs) => addFilter('in', c, Array.from(vs || [])),
    is: (c, v) => addFilter('is', c, v),
    contains: (c, v) => addFilter('cs', c, v),
    not: (c, op, v) => addFilter(op, c, v, true),
    or: (str) => {
      const terms = parseOr(str).map((t) => ({ ...t, test: predicate(t.op, t.value) }));
      q.filters.push({
        column: null, op: 'or', value: str, negate: false, label: `or(${str})`,
        test: (row) => terms.some((t) => t.test(row[t.column])),
      });
      return b;
    },
    order: (column, { ascending = true, nullsFirst } = {}) => { q.order.push({ column, ascending, nullsFirst }); return b; },
    limit: (n) => { q.limit = n; return b; },
    range: (from, to) => { q.range = [from, to]; return b; },
    single: () => { q.single = 'single'; return b; },
    maybeSingle: () => { q.single = 'maybeSingle'; return b; },
    // 本物と同じく、await されたときに実行する
    then: (onFulfilled, onRejected) => execute(fake, q).then(onFulfilled, onRejected),
  };
  b = new Proxy(api, {
    get(target, prop) {
      if (prop in target) return target[prop];
      if (typeof prop === 'symbol' || prop === 'catch' || prop === 'finally') return undefined;
      // 代役が知らない操作は黙って通さず、実行時にエラーとして返す（テストで気づけるように）
      return () => { q.unsupported.push(String(prop)); return b; };
    },
  });
  return b;
}

// ---------- 実行 ----------
function describeQuery(q) {
  return {
    table: q.table,
    op: q.op,
    select: q.select,
    filters: q.filters.map((f) => f.label),
    args: q.filters.map((f) => ({ column: f.column, op: f.op, value: f.value, negate: f.negate })),
    order: q.order.map((o) => `${o.column}.${o.ascending ? 'asc' : 'desc'}${o.nullsFirst === undefined ? '' : (o.nullsFirst ? '.nullsfirst' : '.nullslast')}`),
    limit: q.limit,
    range: q.range,
    single: q.single,
    depth: null,
  };
}

async function execute(fake, q) {
  const entry = describeQuery(q);
  entry.depth = fake._done + 1;
  fake.log.push(entry);
  fake._inflight += 1;
  await sleep(fake.latencyMs);
  let result;
  try {
    result = run(fake, q, entry);
  } catch (e) {
    result = { data: null, error: { message: `postgrest-fake: ${e.message}`, code: 'FAKE' } };
  }
  fake._done = Math.max(fake._done, entry.depth);
  fake._inflight -= 1;
  return result;
}

function relationOf(fake, table, node) {
  const rels = fake.relations[table] || {};
  const rel = (node.hint && rels[`${node.name}!${node.hint}`]) || rels[node.name];
  if (!rel) throw new Error(`'${table}' と '${node.name}' の関係が代役に登録されていません`);
  return rel;
}

function cloneValue(v) {
  if (v === undefined) return null; // DB の列は必ずあり、値が無ければ NULL
  return (v && typeof v === 'object') ? JSON.parse(JSON.stringify(v)) : v;
}

function missingColumnError(fake, table, column) {
  if (!(fake.missingColumns[table] || []).includes(column)) return null;
  return { message: `column ${table}.${column} does not exist`, code: '42703' };
}

// select に出てくる列（埋め込み先も）に「まだ無い列」が含まれていればエラーを返す
function findMissingColumn(fake, table, nodes) {
  for (const n of nodes) {
    if (n.kind === 'col') {
      const err = missingColumnError(fake, table, n.name);
      if (err) return err;
    } else {
      const rel = relationOf(fake, table, n);
      if (fake.missingTables.has(rel.table)) return { message: `Could not find the table 'public.${rel.table}' in the schema cache`, code: 'PGRST205' };
      const err = findMissingColumn(fake, rel.table, n.children);
      if (err) return err;
    }
  }
  return null;
}

function project(fake, table, row, nodes, embedFilters) {
  const out = {};
  for (const n of nodes) {
    if (n.kind === 'col') {
      if (n.name === '*') Object.assign(out, cloneValue(row));
      else out[n.name] = cloneValue(row[n.name]);
      continue;
    }
    const rel = relationOf(fake, table, n);
    const tests = (embedFilters && embedFilters.get(n.key)) || [];
    const local = row[rel.local];
    const children = (local == null ? [] : (fake.tables[rel.table] || []))
      .filter((r) => r[rel.foreign] === local && tests.every((f) => f.test(r)))
      .map((r) => project(fake, rel.table, r, n.children, null))
      .filter((r) => r !== DROP);
    if (rel.type === 'one') {
      if (n.inner && !children.length) return DROP;
      out[n.key] = children[0] || null;
    } else {
      if (n.inner && !children.length) return DROP;
      out[n.key] = children;
    }
  }
  return out;
}

function sortPairs(pairs, orders) {
  if (!orders.length) return pairs;
  return pairs.map((p, i) => ({ p, i })).sort((x, y) => {
    for (const o of orders) {
      const a = x.p.row[o.column]; const b = y.p.row[o.column];
      const an = a == null; const bn = b == null;
      if (an && bn) continue;
      if (an || bn) {
        // PostgreSQL の既定: 昇順は NULL が後ろ、降順は NULL が前
        const nullsFirst = o.nullsFirst === undefined ? !o.ascending : o.nullsFirst;
        return (an ? -1 : 1) * (nullsFirst ? 1 : -1);
      }
      const c = compare(a, b);
      if (c !== 0) return o.ascending ? c : -c;
    }
    return x.i - y.i;
  }).map((x) => x.p);
}

function run(fake, q, entry) {
  if (q.unsupported.length) throw new Error(`未対応の操作: ${q.unsupported.join(', ')}`);
  if (typeof fake.failWhen === 'function') {
    const injected = fake.failWhen(entry);
    if (injected) return { data: null, error: { code: 'XX000', ...injected } };
  }
  if (q.op !== 'select') return { data: null, error: null };
  if (fake.missingTables.has(q.table)) {
    return { data: null, error: { message: `Could not find the table 'public.${q.table}' in the schema cache`, code: 'PGRST205' } };
  }
  const nodes = parseSelect(q.select);
  const missing = findMissingColumn(fake, q.table, nodes);
  if (missing) return { data: null, error: missing };

  // 条件を「この表の列」と「埋め込み先の列（rel.col）」に分ける
  const own = [];
  const embedFilters = new Map();
  for (const f of q.filters) {
    if (!f.column || !f.column.includes('.')) {
      if (f.column) {
        const err = missingColumnError(fake, q.table, f.column);
        if (err) return { data: null, error: err };
      }
      own.push(f);
      continue;
    }
    const key = f.column.slice(0, f.column.indexOf('.'));
    const node = nodes.find((n) => n.kind === 'embed' && n.key === key);
    if (!node) throw new Error(`条件 ${f.label} の埋め込み '${key}' が select にありません`);
    const rel = relationOf(fake, q.table, node);
    const err = missingColumnError(fake, rel.table, f.column.slice(f.column.lastIndexOf('.') + 1));
    if (err) return { data: null, error: err };
    if (!embedFilters.has(key)) embedFilters.set(key, []);
    embedFilters.get(key).push(f);
  }

  let pairs = (fake.tables[q.table] || [])
    .filter((row) => own.every((f) => f.test(row)))
    .map((row) => ({ row, out: project(fake, q.table, row, nodes, embedFilters) }))
    .filter((p) => p.out !== DROP);
  pairs = sortPairs(pairs, q.order);
  if (q.range) pairs = pairs.slice(q.range[0], q.range[1] + 1);
  if (q.limit != null) pairs = pairs.slice(0, q.limit);
  const data = pairs.map((p) => p.out);

  if (q.single === 'maybeSingle') {
    if (data.length > 1) return { data: null, error: { message: 'JSON object requested, multiple (or no) rows returned', code: 'PGRST116' } };
    return { data: data[0] || null, error: null };
  }
  if (q.single === 'single') {
    if (data.length !== 1) return { data: null, error: { message: 'JSON object requested, multiple (or no) rows returned', code: 'PGRST116' } };
    return { data: data[0], error: null };
  }
  return { data, error: null };
}

// 問い合わせ 1 本を 1 行の文字列にする（変更前後で同じ問い合わせを出しているかを比べる用）。
// .in() の値は件数だけ（#100 など）。中身まで確かめたいときは entry.args を見る。
function signature(entry) {
  const parts = [`${entry.table} ${entry.op}(${entry.select})`];
  if (entry.filters.length) parts.push(entry.filters.join(' '));
  if (entry.order.length) parts.push(`order=${entry.order.join(',')}`);
  if (entry.range) parts.push(`range=${entry.range[0]}-${entry.range[1]}`);
  if (entry.limit != null) parts.push(`limit=${entry.limit}`);
  if (entry.single) parts.push(entry.single);
  return parts.join(' | ');
}

/**
 * @param {object} opts
 * @param {object} opts.relations  { 表: { 埋め込み名（ヒントつきは 'users!user_id'）: { table, type: 'one'|'many', local, foreign } } }
 * @param {number} [opts.latencyMs] 問い合わせ 1 本にかける時間（段数を数えるための待ち。既定 1ms）
 */
function createFakeSupabase({ relations = {}, latencyMs = 1 } = {}) {
  const fake = {
    tables: {},
    relations,
    latencyMs,
    missingTables: new Set(),   // まだ無い表（migration 未適用の再現）
    missingColumns: {},         // まだ無い列 { 表: ['列'] }
    failWhen: null,             // (entry) => ({ message }) | null … 問い合わせを失敗させる
    log: [],
    _done: 0,
    _inflight: 0,
  };
  // 記録を空にする（リクエストごとに呼ぶ）
  fake.reset = () => { fake.log = []; fake._done = 0; };
  // 直列の往復の段数（記録の中の最大の段）
  fake.depth = () => fake.log.reduce((m, e) => Math.max(m, e.depth || 0), 0);
  // 出した問い合わせ（1 行の文字列）。sorted で並べ替え（同時に投げる順は実装の都合で変わるため）
  fake.signatures = ({ sorted = true } = {}) => {
    const list = fake.log.map(signature);
    return sorted ? list.sort() : list;
  };
  // 応答を返したあとも走っている問い合わせ（先に投げておいた分）が終わるまで待つ
  fake.idle = async () => { do { await sleep(fake.latencyMs + 1); } while (fake._inflight > 0); };
  fake.client = {
    from: (table) => makeBuilder(fake, table),
    rpc: async () => ({ data: null, error: null }),
    storage: { from: () => ({}) },
  };
  return fake;
}

// 応答をそのままファイルに書き出す（コードを直す前と後で、応答を丸ごと突き合わせたいとき用。ふだんは何もしない）。
//   HFS_TEST_DUMP_DIR=<直す前の出力先> npx jest tests/xxx.test.js → コードを直す → 出力先を変えてもう一度 → diff -r
function dumpResponse(name, text) {
  const dir = process.env.HFS_TEST_DUMP_DIR;
  if (!dir) return;
  const fs = require('fs');
  const path = require('path');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${String(name).replace(/[^\p{L}\p{N}._-]+/gu, '_').slice(0, 180)}.txt`), text);
}

// Date（現在時刻）だけを固定し、タイマー類は本物のまま動かすための jest.useFakeTimers の指定。
//   HTTP サーバー・fetch・代役の待ち（setTimeout）は本物の時計で動かす必要がある。
const FAKE_DATE_ONLY = [
  'hrtime', 'nextTick', 'performance', 'queueMicrotask',
  'requestAnimationFrame', 'cancelAnimationFrame', 'requestIdleCallback', 'cancelIdleCallback',
  'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout',
];

module.exports = { createFakeSupabase, signature, dumpResponse, FAKE_DATE_ONLY };
