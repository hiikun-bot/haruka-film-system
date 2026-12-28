/* だれに渡すかを選ぶ画面：HFS の中（/office/）だけ。画面いっぱいにキャラを並べ、押した相手に渡す。
   なかよし度は自分とその人のものだけ（順位は出さない）。並べ方は、この端末に覚える */
(() => {
  const Q = window.officeChat, O = window.__office; if (!Q || !O) return;
  const $ = s => document.querySelector(s), el = (t, c, s) => { const e = document.createElement(t); if (c) e.className = c; if (s != null) e.textContent = s; return e; };
  const dl = $('#dl-to'), box = $('#to-list'), find = $('#to-find'), SORT = [['on', '🟢 いまいる順'], ['bond', '💛 なかよし順'], ['name', 'あいうえお順']];
  let done = null, by = 'on'; try { by = localStorage.getItem('hvo-to') ?? 'on'; } catch { /* いつもの並びで動く */ }
  const lv = id => window.officePlay?.level(id) ?? 1, aiu = (a, b) => a.name.localeCompare(b.name, 'ja'), here = (a, b) => Q.isOn(b.id) - Q.isOn(a.id), dear = (a, b) => lv(b.id) - lv(a.id);
  const ORDER = { on: (a, b) => here(a, b) || dear(a, b) || aiu(a, b), bond: (a, b) => dear(a, b) || here(a, b) || aiu(a, b), name: aiu };
  const kana = s => s.normalize('NFKC').toLowerCase().replace(/[ァ-ヶ]/g, c => String.fromCharCode(c.charCodeAt(0) - 96)).replace(/\s/g, ''); // ひらがなでも、カタカナの名前が見つかる
  function draw() {
    const bond = Q.has('bond'), k = by === 'bond' && !bond ? 'on' : by, word = kana(find.value), all = Q.people().filter(p => p.id !== Q.me()).sort(ORDER[k]), hit = all.filter(p => kana(p.name).includes(word));
    $('#to-sort').replaceChildren(...SORT.filter(([x]) => x !== 'bond' || bond).map(([x, t]) => { const b = el('button', '', t); b.type = 'button'; b.dataset.k = x; b.setAttribute('aria-pressed', x === k); b.onclick = () => { by = x; try { localStorage.setItem('hvo-to', x); } catch { /* 覚えられなくても動く */ } draw(); box.scrollTop = 0; $(`#to-sort [data-k=${x}]`).focus(); }; return b; }));
    box.replaceChildren(...hit.map(p => {
      const li = el('li'), b = el('button', Q.isOn(p.id) ? 'on' : ''), src = O.faceOf(p), n = lv(p.id); b.type = 'button'; b.dataset.id = p.id;
      if (src) { const i = el('img'); i.alt = ''; i.src = src; i.loading = 'lazy'; b.append(i); } else b.append(el('i', '', '？'));
      b.append(el('b', '', Q.san(p.name)), el('small', '', [Q.isOn(p.id) ? '🟢 いまいます' : '', bond && n > 1 ? `💛 レベル${n}` : ''].filter(Boolean).join('　'))); b.onclick = () => { const f = done; dl.close(); f(p.id); }; li.append(b); return li;
    }));
    $('#to-none').hidden = !!hit.length;
  }
  find.oninput = draw; dl.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target === find && !e.isComposing) { e.preventDefault(); const b = box.querySelectorAll('button'); if (b.length === 1) b[0].click(); } });
  window.officePick = f => { done = f; find.value = ''; draw(); dl.showModal(); box.scrollTop = 0; (matchMedia('(pointer:fine)').matches ? find : $('#to-sort button')).focus(); };
})();
