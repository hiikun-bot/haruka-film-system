// tests/helpers/recording-supabase.js
// 速度改善（問い合わせの並列化）の結合テストで使う、記録つきの偽 supabase（読み取り専用）。
//
// できること:
//   1. 問い合わせを 1 本ずつ記録する（テーブル・select・条件・並び・範囲）。
//      変更の前後で「問い合わせの中身は同じで、順序・同時性だけが違う」ことを確かめるために使う。
//   2. 「直列の段数」を数える。
//      各問い合わせの段 = それを発行した時点で完了していた問い合わせの最大の段 + 1。
//      同時に発行したものは同じ段、前の結果を待ってから発行したものは次の段になる。
//      本番は DB 1 往復 ≒ 170ms なので、段数 × 170ms がおおよその応答時間（＝段数を減らすのが改善）。
//   3. 結果は表ごとのメモリ上の行から返す。select に書いた列・埋め込みだけを返し
//      （書いていない列は返さない＝ select から外した列を読んでいたら気づける）、
//      eq / in / not / contains / order / range / limit / count:'exact' を PostgREST に近い形で再現する。
//      埋め込み（a:b!inner(...) と .eq('a.col', v) の絞り込み）は、行に載せておいた入れ子のデータから作る。
//
// 使い方:
//   const mockDb = require('./helpers/recording-supabase').createRecordingSupabase();
//   jest.mock('../supabase', () => mockDb.client);
//   mockDb.tables = { users: [...], ... };  mockDb.reset();  …HTTP で叩く…
//   mockDb.stageCount() / mockDb.byStage() / mockDb.signatures()
'use strict';

const FILTERS = new Set(['eq', 'neq', 'in', 'is', 'gt', 'gte', 'lt', 'lte', 'contains', 'not']);
const MODIFIERS = new Set(['order', 'range', 'limit']);
// 記録はするが再現していないもの（使われたら「偽 DB の不備」としてテストを落とす）
const UNSUPPORTED_FILTERS = ['or', 'like', 'ilike', 'overlaps', 'filter', 'match', 'textSearch'];
const WRITES = ['insert', 'update', 'upsert', 'delete'];

function clone(v) {
  return v === undefined ? undefined : structuredClone(v);
}

// 深さ 0 のカンマで分ける（埋め込みの括弧の中のカンマでは分けない）
function splitTopLevel(str) {
  const out = [];
  let depth = 0;
  let cur = '';
  for (const ch of String(str)) {
    if (ch === '(') depth += 1;
    if (ch === ')') depth -= 1;
    if (ch === ',' && depth === 0) { out.push(cur); cur = ''; } else cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out.map(s => s.trim()).filter(Boolean);
}

// select 文字列 → [{ key, col }] / [{ key, rel, inner, children }]
function parseSelect(sel) {
  return splitTopLevel(sel).map((item) => {
    const emb = item.match(/^(?:(\w+):)?(\w+)(!inner|!left)?\s*\(([\s\S]*)\)$/);
    if (emb) {
      const [, alias, rel, mod, inner] = emb;
      return { key: alias || rel, rel, inner: mod === '!inner', children: parseSelect(inner) };
    }
    const col = item.match(/^(?:(\w+):)?(\w+|\*)$/);
    if (!col) throw new Error(`select を読めません: ${item}`);
    return { key: col[1] || col[2], col: col[2] };
  });
}

// PostgREST の in リスト '("a","b")' → ['a', 'b']
function parsePgList(v) {
  const m = String(v).match(/^\(([\s\S]*)\)$/);
  if (!m) throw new Error(`in リストを読めません: ${v}`);
  return m[1].split(',').map(s => s.trim().replace(/^"|"$/g, ''));
}

function predicate(method, field, args) {
  const cmp = (fn) => (r) => r[field] !== null && r[field] !== undefined && fn(r[field], args[0]);
  switch (method) {
    case 'eq': return r => r[field] === args[0];
    case 'neq': return r => r[field] !== args[0];
    case 'in': return r => args[0].includes(r[field]);
    case 'is': return r => (r[field] ?? null) === args[0];
    case 'gt': return cmp((a, b) => a > b);
    case 'gte': return cmp((a, b) => a >= b);
    case 'lt': return cmp((a, b) => a < b);
    case 'lte': return cmp((a, b) => a <= b);
    case 'contains': return r => Array.isArray(r[field]) && args[0].every(v => r[field].includes(v));
    case 'not': {
      const [op, val] = args;
      if (op === 'in') { const list = parsePgList(val); return r => !list.includes(r[field]); }
      if (op === 'is') return r => (r[field] ?? null) !== val;
      throw new Error(`未対応の not(${op})`);
    }
    default: throw new Error(`未対応の条件: ${method}`);
  }
}

// 行を select の形に切り出す。!inner の埋め込みが 0 件なら null（親の行ごと落とす）
function project(row, tree, embedFilters) {
  const out = {};
  for (const node of tree) {
    if (node.children) {
      // 埋め込みの元データ: 別名のキーが行にあればそれ（FK 列を指す別名 director:director_id(...) など）、無ければ表名のキー
      const src = Object.prototype.hasOwnProperty.call(row, node.key) ? row[node.key] : row[node.rel];
      const filters = (embedFilters && embedFilters[node.key]) || [];
      if (Array.isArray(src)) {
        const kids = src.filter(k => filters.every(f => f(k))).map(k => project(k, node.children, null)).filter(Boolean);
        if (node.inner && kids.length === 0) return null;
        out[node.key] = kids;
      } else if (src && typeof src === 'object') {
        const ok = filters.every(f => f(src));
        if (!ok && node.inner) return null;
        out[node.key] = ok ? project(src, node.children, null) : null;
      } else {
        if (node.inner) return null;
        out[node.key] = null;
      }
    } else if (node.col === '*') {
      for (const k of Object.keys(row)) out[k] = clone(row[k]);
    } else {
      out[node.key] = row[node.col] === undefined ? null : clone(row[node.col]);
    }
  }
  return out;
}

function createRecordingSupabase() {
  const db = {
    tables: {},
    log: [],
    mockErrors: [],   // 偽 DB 自身の不備（未対応の書き方など）。テストの afterEach で空を確かめる
    _doneStage: 0,
    _fail: null,
  };

  db.reset = () => { db.log = []; db._doneStage = 0; };
  // fn(q) が { message, code? } を返した問い合わせは DB エラーにする（q.table / q.has(method, col) で見分ける）
  db.failWhen = (fn) => { db._fail = fn; };
  db.stageCount = () => db.log.reduce((m, q) => Math.max(m, q.stage), 0);
  db.signatures = () => db.log.map(q => q.signature).sort();
  db.byStage = () => {
    const out = [];
    for (const q of db.log) (out[q.stage - 1] || (out[q.stage - 1] = [])).push(q.signature);
    return out.map(list => (list || []).sort());
  };

  function compute(q) {
    if (q.op !== 'select') throw new Error(`未対応の操作: ${q.op}（この偽 DB は読み取り専用）`);
    const failure = db._fail && db._fail(q);
    if (failure) return { data: null, error: { message: failure.message || 'boom', code: failure.code || 'XX000' }, count: null };

    const tree = parseSelect(q.select);
    const top = [];
    const embedded = {};
    for (const [method, ...args] of q.steps) {
      if (MODIFIERS.has(method)) continue;
      if (!FILTERS.has(method)) throw new Error(`未対応の条件: ${method}`);
      const col = args[0];
      if (String(col).includes('.')) {
        const [emb, field] = String(col).split('.');
        (embedded[emb] || (embedded[emb] = [])).push(predicate(method, field, args.slice(1)));
      } else {
        top.push(predicate(method, col, args.slice(1)));
      }
    }
    let rows = (db.tables[q.table] || []).filter(r => top.every(f => f(r)));
    // 並び替えは切り出す前の行で行う（select に無い列でも並べられる）
    const orders = q.steps.filter(s => s[0] === 'order');
    if (orders.length) {
      rows = [...rows].sort((a, b) => {
        for (const [, col, opts] of orders) {
          const asc = !opts || opts.ascending !== false;
          const x = a[col]; const y = b[col];
          if (x === y) continue;
          if (x === null || x === undefined) return 1;
          if (y === null || y === undefined) return -1;
          return (x < y ? -1 : 1) * (asc ? 1 : -1);
        }
        return 0;
      });
    }
    let out = rows.map(r => project(r, tree, embedded)).filter(Boolean);
    const total = out.length;
    for (const [method, a, b] of q.steps) {
      if (method === 'range') out = out.slice(a, b + 1);
      if (method === 'limit') out = out.slice(0, a);
    }
    // PostgREST の max rows（打ち切り）の再現。db.maxRows を入れたテストだけ効く
    if (db.maxRows && out.length > db.maxRows) out = out.slice(0, db.maxRows);
    const count = q.count === 'exact' ? total : null;
    if (q.single) {
      if (out.length === 1) return { data: out[0], error: null, count };
      if (out.length === 0 && q.single === 'maybeSingle') return { data: null, error: null, count };
      return { data: null, error: { message: 'JSON object requested, multiple (or no) rows returned', code: 'PGRST116' }, count: null };
    }
    return { data: out, error: null, count };
  }

  function execute(q) {
    const sel = String(q.select).replace(/\s+/g, '');
    const steps = q.steps.map(([m, ...a]) => `${m}(${a.map(x => JSON.stringify(x)).join(',')})`).join(' ');
    q.signature = `${q.table}: select(${sel}${q.count ? `;count=${q.count}` : ''})${steps ? ' ' + steps : ''}${q.single ? ' ' + q.single : ''}`;
    q.stage = db._doneStage + 1;
    db.log.push(q);
    return new Promise((resolve) => {
      setImmediate(() => {
        let result;
        try {
          result = compute(q);
        } catch (e) {
          db.mockErrors.push(e);
          result = { data: null, error: { message: `偽 DB の不備: ${e.message}` }, count: null };
        }
        db._doneStage = Math.max(db._doneStage, q.stage);
        resolve(result);
      });
    });
  }

  function builder(table) {
    const q = {
      table, op: 'select', select: '*', count: null, steps: [], single: null, stage: 0, signature: '',
      has(method, col) { return this.steps.some(s => s[0] === method && (col === undefined || s[1] === col)); },
    };
    const api = {
      select(cols = '*', opts) { q.select = cols; if (opts && opts.count) q.count = opts.count; return api; },
      order(col, opts) { q.steps.push(['order', col, opts || {}]); return api; },
      range(a, b) { q.steps.push(['range', a, b]); return api; },
      limit(n) { q.steps.push(['limit', n]); return api; },
      single() { q.single = 'single'; return api; },
      maybeSingle() { q.single = 'maybeSingle'; return api; },
      then(onFulfilled, onRejected) { return execute(q).then(onFulfilled, onRejected); },
    };
    for (const m of [...FILTERS, ...UNSUPPORTED_FILTERS]) api[m] = (...args) => { q.steps.push([m, ...args]); return api; };
    for (const m of WRITES) api[m] = () => { q.op = m; return api; };
    return api;
  }

  db.client = {
    from: (table) => builder(table),
    rpc: async () => ({ data: null, error: null }),
    storage: { from: () => ({}) },
  };
  return db;
}

module.exports = { createRecordingSupabase, parseSelect };
