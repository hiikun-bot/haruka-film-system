// mindmaps / users だけのメモリ上の偽 DB（supabase の書き方のうち routes/mindmap.js が使うものだけ）。名前はすべて架空
const crypto = require('crypto');
const db = { mindmaps: [], users: [], error: null };
function from(table) {
  const st = { op: 'select', f: [], cols: '*' };
  const pick = r => (st.cols === '*' ? { ...r } : Object.fromEntries(st.cols.split(',').map(c => c.trim()).map(c => [c, r[c]])));
  const run = () => {
    if (db.error) return { data: null, error: db.error };
    if (st.op === 'insert') {
      const now = new Date().toISOString();
      const row = JSON.parse(JSON.stringify({ id: crypto.randomUUID(), is_template: false, shared: false, meeting_at: null, meeting_url: null, slides_url: null, rev: 1, deleted_at: null, source_key: null, source_version: null, auto_rev: null, auto_title: null, created_at: now, updated_at: now, ...st.payload }));
      if (row.source_key && db[table].some(r => r.owner_id === row.owner_id && r.source_key === row.source_key)) return { data: null, error: { code: '23505' } };
      db[table].push(row); return { data: [pick(row)], error: null };
    }
    const hit = db[table].filter(r => st.f.every(f => f(r)));
    if (st.op === 'update') hit.forEach(r => Object.assign(r, JSON.parse(JSON.stringify(st.payload))));
    if (st.order) hit.sort((a, b) => (a[st.order] < b[st.order] ? 1 : -1));
    return { data: JSON.parse(JSON.stringify(hit.map(pick))), error: null };
  };
  const one = () => { const r = run(); return { data: r.error ? null : r.data[0] || null, error: r.error }; };
  const q = {
    select(c) { st.cols = c || '*'; return q; },
    insert(p) { st.op = 'insert'; st.payload = p; return q; },
    update(p) { st.op = 'update'; st.payload = p; return q; },
    eq(k, v) { st.f.push(r => r[k] === v); return q; },
    neq(k, v) { st.f.push(r => r[k] !== v); return q; },
    is(k, v) { st.f.push(r => (r[k] ?? null) === v); return q; },
    in(k, v) { st.f.push(r => v.includes(r[k])); return q; },
    order(k) { st.order = k; return q; },
    limit() { return q; },
    single: async () => one(),
    maybeSingle: async () => one(),
    then(ok, ng) { return Promise.resolve(run()).then(ok, ng); },
  };
  return q;
}
module.exports = { db, from };
