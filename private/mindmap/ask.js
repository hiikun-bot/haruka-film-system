/* AIに相談：一人で考えているとき、マップと話した内容を踏まえて、本人のMacの Claude に聞く（tools/mindmap-mac/ask.mjs） */
(function () {
  'use strict';
  const Mac = window.MindmapMac, App = window.MindmapApp, M = window.MindmapCore, V = window.MindmapVoice, $ = id => document.getElementById(id);
  const box = $('a-in'), list = $('a-rows');
  const el = (name, cls, t) => { const e = document.createElement(name); if (cls) e.className = cls; if (t) e.textContent = t; return e; };
  let rows = [], docId = null, turn = 0, busy = null;      // busy: 返事を待っている間の { ctl, q, text, look }

  // ---------- 返事の見た目（使うのは、箇条書き・太字・リンクだけ。HTMLとしては読まない） ----------
  function inline(to, s) {
    for (const p of s.split(/(\*\*[^*]+\*\*|https?:\/\/[^\s<>"「」（）、。]+)/)) {
      if (!p) continue;
      if (/^\*\*[^*]+\*\*$/.test(p)) to.append(el('strong', '', p.slice(2, -2)));
      else if (/^https?:\/\//.test(p)) { let host = p; try { host = new URL(p).hostname.replace(/^www\./, ''); } catch (_) { to.append(p); continue; } const a = el('a', '', host); a.href = p; a.title = p; a.target = '_blank'; a.rel = 'noopener noreferrer'; to.append(a); }
      else to.append(p);
    }
  }
  function body(text) {
    const d = el('div', 'a-a'); let ul = null;
    for (const l of text.split('\n')) {
      const m = l.match(/^\s*[-・*]\s+(.+)$/);
      if (m) { if (!ul) d.append(ul = el('ul')); const li = el('li'); inline(li, m[1]); ul.append(li); continue; }
      ul = null; if (!l.trim()) continue;
      const p = el('p', /^\s*出典[：:]/.test(l) ? 'src' : ''); inline(p, l.trim()); d.append(p);
    }
    return d;
  }
  function branches(ops) {
    const d = el('div', 'a-ops'), depth = {};
    d.append(el('b', '', 'マップに足せる枝'));
    for (const o of ops) { depth[o.as] = o.id ? 0 : (depth[o.under] || 0) + 1; const x = el('div', '', o.add); x.style.paddingLeft = depth[o.as] * 14 + 'px'; d.append(x); }
    const b = el('button', 'btn small line', 'マップに足す');
    b.onclick = () => { const n = V.put(ops); if (n < 0) return; b.disabled = true; b.textContent = n ? `${n}個を足しました` : 'もう入っています'; };
    d.append(b); return d;
  }
  let live = null;                               // 書いている途中の返事の置き場所
  function draw() {
    list.textContent = '';
    if (!rows.length && !busy) list.append(el('p', 'a-none', 'マップと話した内容を読んだうえで答えます。必要ならネットで調べます。'));
    for (const r of rows) { list.append(el('div', 'a-q', r.q), body(r.a)); if (r.ops && r.ops.length && !App.readOnly()) list.append(branches(r.ops)); }
    if (busy) { list.append(el('div', 'a-q', busy.q), live = el('div')); drawLive(); }
    list.scrollTop = list.scrollHeight;
    $('a-go').textContent = busy ? '止める' : '送る'; $('a-clear').hidden = !rows.length || !!busy;
  }
  function drawLive() {
    const end = list.scrollHeight - list.scrollTop - list.clientHeight < 60;      // 上を読み返しているときは動かさない
    const text = busy.text.replace(/(^|\n)={1,3}[^\n]*(\n[\s\S]*)?$/, ''), wait = el('p', 'a-wait');
    wait.append(el('span', 'spin'), busy.look && !text ? `調べています：${busy.look}` : text ? '書いています' : '考えています');
    live.replaceChildren(body(text), wait); if (end) list.scrollTop = list.scrollHeight;
  }

  // ---------- 聞く ----------
  async function send() {
    const q = box.value.trim(); if (!q || busy || !App.doc()) return;
    App.commit();
    const map = [], me = busy = { ctl: new AbortController(), q, text: '', look: '' }, id = App.doc().id, picked = App.sel(); let sel = null;
    M.each(App.doc().data, (n, p, d) => { if (n.id === picked && p) sel = map.length; map.push({ n: map.length, d, t: n.t, id: n.id, ...(n.hl ? { hl: true } : n.hr ? { hw: M.segments(n).filter(x => x[1]).map(x => x[0]) } : {}) }); });
    box.value = ''; grow(); if (V.talking()) box.blur();      // 話している途中なら、送ったらそのまま続きを話せる
    draw(); let msg = '', row = null;
    try {
      let r; try { r = await Mac.fetch('/voice/ask/' + id, { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: me.ctl.signal, body: JSON.stringify({ q, map, sel, talk: V.said() }) }); } catch (e) { if (e.name === 'AbortError') throw e; throw new Error(Mac.NOLINK); }
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'うまくいきませんでした');
      const rd = r.body.pipeThrough(new TextDecoderStream()).getReader(); let buf = '';
      for (;;) {
        const { value, done } = await rd.read(); if (done) break;
        buf += value; const ls = buf.split('\n'); buf = ls.pop();
        for (const o of ls.filter(Boolean).map(l => JSON.parse(l))) {
          if (o.error) throw new Error(o.error);
          if (o.end) row = o.end; else if (o.look !== undefined) { me.look = o.look; me.text = ''; } else me.text += o.text;
        }
        if (busy === me && !row) drawLive();
      }
      if (!row) throw new Error('返事が途中で終わりました。もう一度お試しください');
    } catch (e) { msg = e.name === 'AbortError' ? '相談を止めました' : e.message; }
    if (busy !== me) return;                     // 別のマップへ移った
    busy = null; if (row) rows.push(row); else { App.toast(msg); if (!box.value) { box.value = q; grow(); } }
    draw();
    if (row) { const qs = list.querySelectorAll('.a-q'); list.scrollTop = qs[qs.length - 1].offsetTop - list.offsetTop - 4; }      // 長い返事も、頭から読める
  }

  // ---------- 欄 ----------
  const grow = () => { box.style.height = 'auto'; box.style.height = Math.min(box.scrollHeight + 2, 180) + 'px'; };
  const target = () => { const f = App.find(App.sel()), t = f && f.p && f.n.t; $('a-sel').hidden = !t; $('a-sel').textContent = t ? `選んでいる枝：${t}` : ''; };
  function open(v, quiet) { $('ask').hidden = !v; $('a-btn').setAttribute('aria-expanded', v); if (v) { draw(); target(); grow(); if (!quiet) box.focus(); } else if (document.activeElement === box) box.blur(); App.draw(); if (v) App.reveal(); }
  box.oninput = grow;
  box.onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); send(); } };
  box.onfocus = () => { target(); V.aside(true); };
  // 別のアプリへ移っただけ（声の入力の窓が前に出たときなど）なら、入力中のまま
  box.onblur = () => { if (document.activeElement !== box) V.aside(false); };
  $('a-form').onsubmit = e => { e.preventDefault(); busy ? busy.ctl.abort() : send(); };
  $('a-btn').onclick = () => open($('ask').hidden);
  $('a-x').onclick = () => open(false);
  $('a-clear').onclick = async () => { if (!confirm('このマップの相談の記録を消します。元に戻せません。')) return; const r = await Mac.fetch('/voice/ask/' + docId, { method: 'DELETE' }).catch(() => null); if (!r || !r.ok) return App.toast('消せませんでした'); rows = []; draw(); };
  setInterval(() => { if (!$('ask').hidden) target(); }, 400);
  async function switched() {
    if (busy) { const b = busy; busy = null; b.ctl.abort(); }
    const my = ++turn; rows = []; box.value = ''; const id = docId = App.doc() && App.doc().id; if (!id) return open(false);
    if (!$('ask').hidden) draw();
    const r = await Mac.fetch('/voice/ask/' + id).then(r => r.json()).catch(() => ({}));
    if (my === turn && r.rows) { rows = r.rows.concat(rows); if (!$('ask').hidden) draw(); }
  }
  // show：一人で話しはじめたときに開く。カーソルは入れない（入れると、話した声が枝にならない）
  window.MindmapAsk = { switched, show: () => { if ($('ask').hidden) open(true, true); } };
  if (App.doc()) switched();
})();
