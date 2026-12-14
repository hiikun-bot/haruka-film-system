// tests/helpers/wave-fake-supabase.js
// 読み取り API の特性テスト用の、メモリ上の偽 supabase（PostgREST の小さな模型）。
//
// できること
//   - from(表).select(列) ＋ eq / neq / in / is / not(列,'is',null) / order / limit / maybeSingle / single / await
//   - select の列指定どおりに列を切り出す（'*'・別名・JSON の矢印 `別名:列->キー`・埋め込み `別名:表!ヒント(列…)`）。
//     埋め込みは下の FKS（外部キーの対応表）から、本物と同じく「1 件」か「配列」かを決める。
//     外部キーが 2 本あるのにヒントが無い埋め込み・関係の無い表の埋め込みは、本物と同じくエラーを返す
//   - 問い合わせの記録（どの表に・どの列を・どんな条件で）
//   - 「波」の記録: 同じタイミングで発行された問い合わせは 1 つの波にまとめて結果を返す。
//     前の波の結果を待ってから発行された問い合わせは次の波になる。
//     ＝ 波の数が「直列の DB 往復の段数」（本番では 1 段 ≒ 170ms）
//   - 失敗の注入（{ error } を返す / 例外で落とす）
//   - insert / update / delete（最小限）
//
// 使い方（テスト側）
//   jest.mock('../supabase', () => require('./helpers/wave-fake-supabase').client);
//   const fake = require('./helpers/wave-fake-supabase');
//   fake.seed({ creatives: [...], users: [...] });
//   fake.resetLog();  …リクエスト…  fake.stages() / fake.byWave()
'use strict';

// 外部キーの対応表（表 → { 列: 参照先の表 }）。テストで使う範囲だけ。
const DEFAULT_FKS = {
  users: { team_id: 'teams' },
  teams: { director_id: 'users', producer_id: 'users' },
  team_members: { team_id: 'teams', user_id: 'users' },
  clients: {},
  client_teams: { client_id: 'clients', team_id: 'teams' },
  projects: { director_id: 'users', producer_id: 'users', client_id: 'clients', primary_category_id: 'creative_categories' },
  project_cycles: { project_id: 'projects' },
  creative_categories: {},
  creative_status_templates: { category_id: 'creative_categories' },
  creative_status_template_items: { template_id: 'creative_status_templates' },
  creatives: { project_id: 'projects', cycle_id: 'project_cycles', team_id: 'teams', category_id: 'creative_categories' },
  creative_assignments: { creative_id: 'creatives', user_id: 'users' },
  creative_status_transitions: { creative_id: 'creatives', changed_by: 'users' },
  creative_version_history: { creative_id: 'creatives', recorded_by: 'users', creative_file_id: 'creative_files' },
  creative_files: { creative_id: 'creatives' },
  creative_file_comments: { creative_file_id: 'creative_files', user_id: 'users', resolved_by: 'users' },
  creative_file_likes: { creative_file_id: 'creative_files', user_id: 'users' },
  creative_edit_logs: { creative_id: 'creatives', edited_by: 'users' },
  creative_round_replies: { creative_id: 'creatives', author_user_id: 'users' },
  invoices: { issuer_id: 'users' },
  invoice_items: { invoice_id: 'invoices', creative_id: 'creatives' },
  master_items: {},
  roles: {},
  user_roles: { user_id: 'users', role_id: 'roles' },
  role_permissions: { role_id: 'roles' },
};

const state = {
  tables: {},
  fks: DEFAULT_FKS,
  log: [],
  seq: 0,
  waveCount: 0,
  currentWave: null,
  failures: [],
  problems: [],
  idSeq: 0,
};

const clone = (v) => (v === undefined || v === null || typeof v !== 'object' ? v : structuredClone(v));

class FakePgError extends Error {
  constructor(message, code) { super(message); this.code = code; }
}
class InjectedThrow extends Error {}

// ── データ ──
function seed(tables) {
  state.tables = {};
  for (const [name, list] of Object.entries(tables || {})) state.tables[name] = list.map(r => clone(r));
}
function rows(table) { return state.tables[table] || (state.tables[table] = []); }

// ── 記録 ──
function resetLog() { state.log = []; state.seq = 0; state.waveCount = 0; state.currentWave = null; }
function describe(e) {
  const parts = [`${e.table}.${e.op}`];
  if (e.select != null) parts.push(`[${e.select}]`);
  parts.push(...e.filters);
  if (e.order.length) parts.push(`order(${e.order.join(',')})`);
  if (e.limit != null) parts.push(`limit(${e.limit})`);
  if (e.mode !== 'many') parts.push(e.mode);
  return parts.join(' ');
}
function queries() { return state.log.map(e => ({ ...e, text: describe(e) })); }
// 直列の DB 往復の段数（1 つも問い合わせなければ 0）
function stages() { return state.log.length ? Math.max(...state.log.map(e => e.wave)) + 1 : 0; }
// 波ごとの問い合わせ（波の中は同時なので並びに意味はない → 文字列順にそろえる）
function byWave() {
  const out = [];
  for (const e of state.log) (out[e.wave] || (out[e.wave] = [])).push(describe(e));
  return Array.from(out, list => (list || []).slice().sort());
}
// 波を無視した「何を問い合わせたか」の一覧（文字列順）
function queryTexts() { return state.log.map(describe).sort(); }
// 偽 DB が対応していない使い方（未対応のメソッド・解釈できない select など）。テストでは空であることを確かめる
function problems() { return state.problems.slice(); }
function clearProblems() { state.problems = []; }

// ── 失敗の注入 ──
//   failOn({ table, op, selectIncludes, kind, message, code, times })
//     kind: 'error'（既定。{ data:null, error } を返す）/ 'throw'（例外で落とす）
//     selectIncludes: select の列指定にこの文字列を含む問い合わせだけ
//     times: 何回失敗させるか（既定 1。Infinity で毎回）
function failOn(spec) {
  state.failures.push({ op: 'select', kind: 'error', message: 'fake failure', times: 1, ...spec });
}
function clearFailures() { state.failures = []; }
function takeFailure(entry) {
  const i = state.failures.findIndex(f =>
    f.table === entry.table && f.op === entry.op
    && (f.selectIncludes == null || (entry.select || '').includes(f.selectIncludes))
    && (typeof f.where !== 'function' || f.where(entry)));
  if (i < 0) return null;
  const f = state.failures[i];
  f.times -= 1;
  if (f.times <= 0) state.failures.splice(i, 1);
  return f;
}

// ── select の解釈 ──
function splitTop(str) {
  const out = [];
  let depth = 0;
  let cur = '';
  for (const ch of str) {
    if (ch === '(') depth += 1;
    if (ch === ')') depth -= 1;
    if (ch === ',' && depth === 0) { out.push(cur); cur = ''; } else cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out.map(s => s.trim()).filter(Boolean);
}
const IDENT = '[A-Za-z_][A-Za-z0-9_]*';
function parseSelect(str) {
  const src = (str == null || String(str).trim() === '') ? '*' : String(str);
  return splitTop(src).map((item) => {
    if (item === '*') return { star: true };
    const open = item.indexOf('(');
    if (open >= 0) {
      if (!item.endsWith(')')) throw new Error(`fake: select を解釈できません: ${item}`);
      const head = item.slice(0, open).trim();
      let alias = null;
      let rest = head;
      const colon = head.indexOf(':');
      if (colon >= 0) { alias = head.slice(0, colon).trim(); rest = head.slice(colon + 1).trim(); }
      const [name, ...mods] = rest.split('!').map(s => s.trim());
      const hint = mods.find(m => m !== 'inner' && m !== 'left') || null;
      return { embed: true, key: alias || name, name, hint, children: parseSelect(item.slice(open + 1, -1)) };
    }
    let alias = null;
    let expr = item;
    const m = item.match(new RegExp(`^(${IDENT})\\s*:\\s*(${IDENT}.*)$`));
    if (m) { alias = m[1]; expr = m[2].trim(); }
    const arrow = expr.match(new RegExp(`^(${IDENT})\\s*(->>?)\\s*(${IDENT})$`));
    if (arrow) return { key: alias || arrow[3], col: arrow[1], path: arrow[3], asText: arrow[2] === '->>' };
    if (!new RegExp(`^${IDENT}$`).test(expr)) throw new Error(`fake: select を解釈できません: ${item}`);
    return { key: alias || expr, col: expr };
  });
}
const normalizeSelect = (s) => String(s == null ? '*' : s).replace(/\s+/g, ' ').replace(/\(\s+/g, '(').replace(/\s+\)/g, ')').trim();

// 埋め込みの関係を決める（PostgREST と同じ考え方）
function relationOf(table, item) {
  const own = state.fks[table] || {};
  // 1) 列名で指している（director:director_id(...)・projects:project_id(...) など）
  if (own[item.name]) return { kind: 'one', target: own[item.name], localCol: item.name };
  const target = item.name;
  if (!state.fks[target]) {
    throw new FakePgError(`Could not find a relationship between '${table}' and '${target}' in the schema cache`, 'PGRST200');
  }
  // 2) こちらの表が相手を指している（多対一）／ 3) 相手の表がこちらを指している（一対多）
  let mine = Object.keys(own).filter(c => own[c] === target);
  const theirsMap = state.fks[target] || {};
  let theirs = Object.keys(theirsMap).filter(c => theirsMap[c] === table);
  if (item.hint) {
    if (mine.includes(item.hint)) { mine = [item.hint]; theirs = []; }
    else if (theirs.includes(item.hint)) { theirs = [item.hint]; mine = []; }
  }
  const total = mine.length + theirs.length;
  if (total === 0) {
    throw new FakePgError(`Could not find a relationship between '${table}' and '${target}' in the schema cache`, 'PGRST200');
  }
  if (total > 1) {
    throw new FakePgError(`Could not embed because more than one relationship was found for '${table}' and '${target}'`, 'PGRST201');
  }
  return mine.length ? { kind: 'one', target, localCol: mine[0] } : { kind: 'many', target, foreignCol: theirs[0] };
}

function project(table, row, items) {
  const out = {};
  for (const it of items) {
    if (it.star) {
      for (const k of Object.keys(row)) out[k] = clone(row[k]);
      continue;
    }
    if (it.embed) {
      const rel = relationOf(table, it);
      if (rel.kind === 'one') {
        const fk = row[rel.localCol];
        const hit = fk == null ? null : (rows(rel.target).find(r => r.id === fk) || null);
        out[it.key] = hit ? project(rel.target, hit, it.children) : null;
      } else {
        out[it.key] = rows(rel.target).filter(r => r[rel.foreignCol] === row.id).map(r => project(rel.target, r, it.children));
      }
      continue;
    }
    const raw = row[it.col];
    if (it.path) {
      const v = raw && typeof raw === 'object' ? raw[it.path] : null;
      out[it.key] = v === undefined || v === null ? null : (it.asText ? String(v) : clone(v));
    } else {
      out[it.key] = raw === undefined ? null : clone(raw);
    }
  }
  return out;
}

// Postgres の既定の並び（昇順は NULL が最後・降順は NULL が最初）
function sortRows(list, orders) {
  if (!orders.length) return list;
  const cmp = (a, b) => {
    for (const o of orders) {
      const x = a[o.col] ?? null;
      const y = b[o.col] ?? null;
      if (x === y) continue;
      if (x === null) return o.asc ? 1 : -1;
      if (y === null) return o.asc ? -1 : 1;
      const d = x < y ? -1 : (x > y ? 1 : 0);
      if (d !== 0) return o.asc ? d : -d;
    }
    return 0;
  };
  return list.slice().sort(cmp); // Array#sort は安定
}

function shape(q, data) {
  if (q.mode === 'many') return { data, error: null };
  const tooMany = { message: 'JSON object requested, multiple (or no) rows returned', code: 'PGRST116' };
  if (q.mode === 'maybe') return data.length > 1 ? { data: null, error: tooMany } : { data: data[0] || null, error: null };
  return data.length === 1 ? { data: data[0], error: null } : { data: null, error: tooMany };
}

function execute(q) {
  const match = (r) => q.filters.every(f => f(r));
  if (q.op === 'insert') {
    const list = (Array.isArray(q.payload) ? q.payload : [q.payload]).map((p) => {
      state.idSeq += 1;
      return { id: `fake-${state.idSeq}`, ...clone(p) };
    });
    state.tables[q.table] = rows(q.table).concat(list);
    if (!q.returning) return { data: null, error: null };
    return shape(q, list.map(r => project(q.table, r, parseSelect(q.selectStr))));
  }
  if (q.op === 'update') {
    const hit = rows(q.table).filter(match);
    hit.forEach(r => Object.assign(r, clone(q.payload)));
    if (!q.returning) return { data: null, error: null };
    return shape(q, hit.map(r => project(q.table, r, parseSelect(q.selectStr))));
  }
  if (q.op === 'delete') {
    state.tables[q.table] = rows(q.table).filter(r => !match(r));
    return { data: null, error: null };
  }
  let list = sortRows(rows(q.table).filter(match), q.orders);
  if (q.limitN != null) list = list.slice(0, q.limitN);
  const items = parseSelect(q.selectStr);
  return shape(q, list.map(r => project(q.table, r, items)));
}

// 問い合わせを今の波に載せる。波は「次のマクロタスク」でまとめて結果を返すので、
// 結果を受け取ってから発行された問い合わせは必ず次の波になる。
function schedule(q) {
  state.seq += 1;
  const entry = {
    seq: state.seq,
    table: q.table,
    op: q.op,
    select: (q.op === 'select' || q.returning) ? normalizeSelect(q.selectStr) : null,
    filters: q.filterLog.slice(),
    order: q.orders.map(o => `${o.col}.${o.asc ? 'asc' : 'desc'}`),
    limit: q.limitN,
    mode: q.mode,
    wave: null,
  };
  return new Promise((resolve, reject) => {
    if (!state.currentWave) {
      const wave = { index: state.waveCount, run: [] };
      state.waveCount += 1;
      state.currentWave = wave;
      setImmediate(() => {
        if (state.currentWave === wave) state.currentWave = null;
        for (const fn of wave.run) fn();
      });
    }
    entry.wave = state.currentWave.index;
    state.log.push(entry);
    state.currentWave.run.push(() => {
      try {
        const failure = takeFailure(entry);
        if (failure) {
          if (failure.kind === 'throw') throw new InjectedThrow(failure.message);
          resolve({ data: null, error: { message: failure.message, code: failure.code || 'XX000' } });
          return;
        }
        resolve(execute(q));
      } catch (e) {
        if (e instanceof FakePgError) { resolve({ data: null, error: { message: e.message, code: e.code } }); return; }
        if (!(e instanceof InjectedThrow)) state.problems.push(`${describe(entry)}: ${e.message}`);
        reject(e);
      }
    });
  });
}

class Query {
  constructor(table) {
    this.table = table;
    this.op = 'select';
    this.selectStr = '*';
    this.payload = null;
    this.filters = [];
    this.filterLog = [];
    this.orders = [];
    this.limitN = null;
    this.mode = 'many';
    this.returning = false;
  }
  select(cols) {
    this.selectStr = cols == null ? '*' : String(cols);
    if (this.op !== 'select') this.returning = true;
    return this;
  }
  insert(p) { this.op = 'insert'; this.payload = p; return this; }
  update(p) { this.op = 'update'; this.payload = p; return this; }
  delete() { this.op = 'delete'; return this; }
  _filter(name, col, val, fn) {
    this.filters.push(fn);
    this.filterLog.push(`${name}(${col}=${JSON.stringify(val)})`);
    return this;
  }
  eq(c, v) { return this._filter('eq', c, v, r => r[c] === v); }
  neq(c, v) { return this._filter('neq', c, v, r => r[c] !== v); }
  in(c, vs) {
    const list = Array.isArray(vs) ? vs.slice() : [];
    return this._filter('in', c, list, r => list.includes(r[c]));
  }
  is(c, v) { return this._filter('is', c, v, r => (r[c] ?? null) === v); }
  not(c, op, v) {
    if (op === 'is' && v === null) return this._filter('not.is', c, null, r => (r[c] ?? null) !== null);
    state.problems.push(`${this.table}: not(${c}, ${op}) は偽 DB が未対応`);
    return this;
  }
  order(c, opts = {}) { this.orders.push({ col: c, asc: opts.ascending !== false }); return this; }
  limit(n) { this.limitN = n; return this; }
  maybeSingle() { this.mode = 'maybe'; return this; }
  single() { this.mode = 'single'; return this; }
  then(resolve, reject) { return schedule(this).then(resolve, reject); }
}

// 未対応のメソッドを呼ばれたら記録する（黙って無視して「通ったように見える」のを防ぐ）
function builder(table) {
  const q = new Query(table);
  const proxy = new Proxy(q, {
    get(target, prop, receiver) {
      if (prop in target || typeof prop === 'symbol') {
        const v = Reflect.get(target, prop, receiver);
        return typeof v === 'function' ? (...args) => { const r = v.apply(target, args); return r === target ? proxy : r; } : v;
      }
      return (...args) => {
        state.problems.push(`${table}: ${String(prop)}(${args.map(a => JSON.stringify(a)).join(', ')}) は偽 DB が未対応`);
        return proxy;
      };
    },
  });
  return proxy;
}

const client = {
  from: (table) => builder(table),
  rpc: async () => ({ data: null, error: null }),
  storage: { from: () => ({}) },
};

module.exports = {
  client,
  seed, rows,
  resetLog, queries, stages, byWave, queryTexts,
  failOn, clearFailures,
  problems, clearProblems,
  parseSelect, // 単体で確かめる用
};
