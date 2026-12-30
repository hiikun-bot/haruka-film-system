/* 「整理する」の並べ直し（純関数）。AIの案をそのまま信じず、枝がなくならないこと・本人の文字が変わらないことを、ここで守る */
(function (root, f) { if (typeof module === 'object' && module.exports) module.exports = f(); else root.MindmapTidy = f(); })(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const each = (n, fn, p) => { fn(n, p || null); n.c.forEach(c => each(c, fn, n)); };
  /**
   * tree: いまの木。ids[番号] = 枝の id。plan: { rows:[{d,k,t}], merge:[{from,to}], hint:[{n,t}] }
   * mine(node): 声で足したまま、本人が触っていない枝か。newId: id を作る関数
   * 戻り値 { tree, moved, merged, fixed:[{id,from,to}], added, hints:[{id,from,to}] }。直すところがなければ null
   */
  function rebuild(tree, ids, plan, mine, newId) {
    const old = new Map(), parent = new Map(), numOf = new Map(ids.map((id, i) => [id, String(i)]));
    each(tree, (n, p) => { old.set(n.id, n); parent.set(n.id, p && p.id); });
    const copy = n => ({ ...n, c: [] }), made = new Map(), at = new Map();
    const node = k => old.get(ids[k]);
    const top = copy(tree); made.set(tree.id, top);
    const fixed = [], added = [];
    // まとめてよいのは、声で足したままで、メモ・リンク・チェックのない枝だけ
    const merge = new Map();
    for (const { from, to } of plan.merge) {
      const a = node(from), b = node(to);
      if (a && b && a !== b && a !== tree && b !== tree && mine(a) && !a.note && !a.link && !a.done && !a.hl && !a.hr && !a.bg && !merge.has(b.id)) merge.set(a.id, b.id);
    }
    for (const [a, b] of [...merge]) if (merge.has(b)) merge.delete(a);
    // 案の字下げのとおりに組む
    const stack = [{ d: -1, n: top }];
    for (const r of plan.rows) {
      if (r.k === '0') continue;
      let n; const o = node(r.k);
      if (o) {
        if (made.has(o.id) || merge.has(o.id)) continue;
        n = copy(o); made.set(o.id, n);
        if (r.t && r.t !== o.t && mine(o) && !o.hr) { fixed.push({ id: o.id, from: o.t, to: r.t }); n.t = r.t; }
      } else if (/^a\d+$/.test(r.k) && r.t) { n = { id: newId(), t: r.t, c: [] }; added.push(n); } else continue;
      while (stack.length > 1 && stack[stack.length - 1].d >= r.d) stack.pop();
      const p = stack[stack.length - 1].n; p.c.push(n); at.set(n.id, p); stack.push({ d: r.d, n });
    }
    // 案から抜けた枝は、もとの親（なければその上）の下に戻す
    each(tree, n => {
      if (made.has(n.id) || merge.has(n.id)) return;
      let p = parent.get(n.id); while (p && !made.has(merge.get(p) || p)) p = parent.get(p);
      const c = copy(n), to = made.get(merge.get(p) || p) || top; made.set(n.id, c); to.c.push(c); at.set(n.id, to);
    });
    // 中身のない見出しは作らない
    for (let go = true; go;) { go = false; for (const n of added) if (!n.gone && !n.c.length) { const p = at.get(n.id); p.c.splice(p.c.indexOf(n), 1); n.gone = go = true; } }
    let moved = 0;
    for (const [id, n] of made) if (id !== tree.id && at.get(id).id !== (merge.get(parent.get(id)) || parent.get(id))) moved++;
    const seen = new Set(fixed.map(f => f.id));
    const hints = plan.hint.map(h => ({ o: node(h.n), t: h.t })).filter(h => h.o && h.o !== tree && h.t && h.t !== h.o.t && !mine(h.o) && !merge.has(h.o.id) && !seen.has(h.o.id)).map(h => ({ id: h.o.id, from: h.o.t, to: h.t }));
    const shape = n => [n.id, n.t, n.c.map(shape)];
    if (JSON.stringify(shape(top)) === JSON.stringify(shape(tree)) && !hints.length) return null;
    return { tree: top, moved, merged: merge.size, fixed, added: added.filter(n => !n.gone).length, hints };
  }
  /**
   * 会議中に、押さなくても整理してよいときか（途切れたとき・ある程度たまったとき）
   * added: 前の整理のあとに声で足した枝の数。total: 枝の数。quiet: 最後の発言から。since: 前の整理から。touched: 本人が最後に触ってから（ミリ秒）
   */
  const AUTO = { total: 7, added: 8, many: 18, last: 3, quiet: 3500, since: 60000, touched: 4000 };
  function due({ added, total, quiet, since, touched, ended }, T = AUTO) {
    if (total < T.total || since < T.since || touched < T.touched) return false;
    return ended ? added >= T.last : added >= T.many || (added >= T.added && quiet >= T.quiet);   // 話が途切れないときも、たくさんたまったら整理する
  }
  return { due, AUTO, rebuild };
});
