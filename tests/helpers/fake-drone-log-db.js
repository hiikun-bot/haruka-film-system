// drone_aircraft / drone_log_entries / users だけのメモリ上の偽 DB。名前はすべて架空
const db = { drone_aircraft: [], drone_log_entries: [], users: [], error: null };
const copy = v => JSON.parse(JSON.stringify(v));
function from(table) {
  const st = { op: 'select', f: [] };
  const run = () => {
    if (db.error) return { data: null, error: db.error };
    if (st.op === 'insert') {
      if (db[table].some(r => r.id === st.p.id)) return { data: null, error: { code: '23505' } };
      const row = copy({ shared: false, rev: 1, deleted_at: null, ...st.p });
      db[table].push(row); return { data: [copy(row)], error: null };
    }
    let hit = db[table].filter(r => st.f.every(f => f(r)));
    if (st.op === 'update') hit.forEach(r => Object.assign(r, copy(st.p)));
    if (st.order) hit = hit.slice().sort((a, b) => (a.id < b.id ? -1 : 1));
    // 本物と同じく、1回で返すのは1000件まで
    return { data: copy(st.range ? hit.slice(st.range[0], st.range[1] + 1) : hit.slice(0, 1000)), error: null };
  };
  const one = async () => { const r = run(); return { data: r.error ? null : r.data[0] || null, error: r.error }; };
  const q = {
    select: () => q,
    insert(p) { st.op = 'insert'; st.p = p; return q; },
    update(p) { st.op = 'update'; st.p = p; return q; },
    eq(k, v) { st.f.push(r => r[k] === v); return q; },
    neq(k, v) { st.f.push(r => r[k] !== v); return q; },
    is(k, v) { st.f.push(r => (r[k] ?? null) === v); return q; },
    in(k, v) { st.f.push(r => v.includes(r[k])); return q; },
    order(k) { st.order = k; return q; },
    range(a, b) { st.range = [a, b]; return q; },
    single: one, maybeSingle: one,
    then: (ok, ng) => Promise.resolve(run()).then(ok, ng),
  };
  return q;
}
module.exports = { db, from };
