// office_* テーブルだけの、メモリ上の見本 DB（supabase-js の使っている書き方だけをまねる）
const { randomUUID } = require('crypto');
module.exports = function fakeDb(users) {
  const T = { users, office_profiles: [], office_messages: [], office_message_images: [], office_message_reactions: [], office_reads: [], office_push_subscriptions: [], office_push_keys: [], office_letters: [], office_bonds: [], office_bond_log: [], office_rooms: [], office_quests: [], office_quest_helpers: [], office_bookings: [], office_daily: [], system_settings: [], user_oauth_tokens: [] };
  const KEY = { office_profiles: ['user_id'], office_reads: ['user_id', 'peer'], office_push_subscriptions: ['endpoint'], office_push_keys: ['id'], office_rooms: ['zone'], office_quest_helpers: ['quest_id', 'user_id'], office_daily: ['user_id', 'day'], office_message_images: ['message_id'], office_message_reactions: ['message_id', 'user_id', 'type'], system_settings: ['key'], user_oauth_tokens: ['user_id', 'provider', 'scope_key'] };
  let id = 0;
  // 'a.is.null,and(b.eq.1,c.eq.2)' を条件の関数にする
  const cond = (s) => {
    const parts = s.match(/and\([^)]*\)|[^,]+/g).map((p) => {
      if (p.startsWith('and(')) { const c = p.slice(4, -1).split(',').map(cond); return (r) => c.every((f) => f(r)); }
      const [, k, op, v] = p.match(/^(\w+)\.(is|eq|lt)\.(.*)$/);
      return op === 'is' ? (r) => r[k] == null : op === 'eq' ? (r) => r[k] === v : (r) => r[k] != null && r[k] < v;
    });
    return (r) => parts.some((f) => f(r));
  };
  const from = (t) => {
    const f = []; let act = 'select', arg, opt, order, lim, one, desc, cols;
    const pick = (r) => (cols ? Object.fromEntries(cols.map((k) => [k, r[k] ?? null])) : { ...r });
    const run = () => {
      if (act === 'insert' || act === 'upsert') {
        const old = KEY[t] && T[t].find((r) => KEY[t].every((k) => r[k] === arg[k]));
        if (old && act === 'insert') return { data: null, error: { code: '23505', message: 'duplicate' } };
        if (old) { if (!opt?.ignoreDuplicates) Object.assign(old, arg); return { data: [old], error: null }; }
        const row = { ...arg, ...(['office_messages', 'office_letters', 'office_quests', 'office_bookings'].includes(t) ? { id: ++id, created_at: new Date(Date.now()).toISOString() } : {}) }; T[t].push(row);
        return { data: one ? pick(row) : [pick(row)], error: null };
      }
      let rows = T[t].filter((r) => f.every((g) => g(r)));
      if (act === 'update') rows.forEach((r) => Object.assign(r, arg));
      if (act === 'delete') T[t] = T[t].filter((r) => !rows.includes(r));
      if (order) rows = [...rows].sort((a, b) => (a[order] - b[order]) * (desc ? -1 : 1));
      if (lim) rows = rows.slice(0, lim);
      return { data: one ? (rows[0] ? pick(rows[0]) : null) : rows.map(pick), error: null };
    };
    const q = {
      select: (s) => { cols = s ? s.split(',').map((k) => k.trim()) : null; return q; }, insert: (a) => { act = 'insert'; arg = a; return q; }, upsert: (a, o) => { act = 'upsert'; arg = a; opt = o; return q; },
      update: (a) => { act = 'update'; arg = a; return q; }, delete: () => { act = 'delete'; return q; },
      eq: (k, v) => { f.push((r) => r[k] === v); return q; }, is: (k) => { f.push((r) => r[k] == null); return q; }, in: (k, v) => { f.push((r) => v.includes(r[k])); return q; },
      gte: (k, v) => { f.push((r) => r[k] >= v); return q; }, gt: (k, v) => { f.push((r) => r[k] > v); return q; }, lt: (k, v) => { f.push((r) => r[k] < v); return q; }, or: (s) => { f.push(cond(s)); return q; },
      order: (k, o) => { order = k; desc = o?.ascending === false; return q; }, limit: (n) => { lim = n; return q; },
      maybeSingle: () => { one = true; return q; }, single: () => { one = true; return q; }, then: (a, b) => Promise.resolve().then(run).then(a, b),
    };
    return q;
  };
  // 本番の関数 office_bond_add と同じ動き（同じ人へ・同じことは 1 日 1 回）
  const rpc = async (name, { p_user, p_peer, p_kind, p_day, p_points }) => {
    if (name !== 'office_bond_add') return { data: null, error: { message: `${name} は見本にない` } };
    if (T.office_bond_log.some((r) => r.user_id === p_user && r.peer_id === p_peer && r.kind === p_kind && r.day === p_day)) return { data: false, error: null };
    T.office_bond_log.push({ user_id: p_user, peer_id: p_peer, kind: p_kind, day: p_day });
    const [user_a, user_b] = [p_user, p_peer].sort(); const old = T.office_bonds.find((r) => r.user_a === user_a && r.user_b === user_b);
    if (old) old.points += p_points; else T.office_bonds.push({ user_a, user_b, points: p_points });
    return { data: true, error: null };
  };
  return { from, rpc, T };
};
module.exports.sampleUsers = () => [['見本 太郎', 'たろう'], ['見本 花子', ''], ['見本 次郎', 'じろちゃん']].map(([full_name, nickname]) => ({ id: randomUUID(), full_name, nickname, is_active: true }));
