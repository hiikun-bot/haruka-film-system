/* 🧠 マインドマップの画面（ADR 070）。木の計算は core.js（utils/mindmap.js）と共通 */
(function () {
  'use strict';
  const M = window.MindmapCore;
  const API = '/api/haruka/mindmaps';
  const $ = id => document.getElementById(id);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const touch = matchMedia('(pointer:coarse)').matches;
  const fmt = (iso, o) => new Date(iso).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', ...o });
  // 日時の入力欄は、どの端末でも日本時間として扱う
  const toInput = iso => (iso ? new Date(iso).toLocaleString('sv-SE', { timeZone: 'Asia/Tokyo' }).slice(0, 16).replace(' ', 'T') : '');
  const fromInput = v => (v ? v.slice(0, 16) + ':00+09:00' : null);

  async function api(path, opt = {}) {
    let res;
    try {
      res = await fetch(API + path, { method: opt.method || 'GET', headers: opt.body ? { 'Content-Type': 'application/json' } : {}, body: opt.body ? JSON.stringify(opt.body) : undefined, keepalive: opt.keepalive });
    } catch (_) { throw Object.assign(new Error('通信できませんでした。電波の状態を確認してください'), { status: 0 }); }
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(json.error || 'うまくいきませんでした'), { status: res.status });
    return json;
  }

  // ---------- お知らせ・小さな窓 ----------
  let toastTimer;
  function toast(msg, label, fn) {
    const t = $('toast'); t.textContent = msg; t.hidden = false;
    if (label) { const b = document.createElement('button'); b.textContent = label; b.onclick = () => { t.hidden = true; fn(); }; t.append(b); }
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, label ? 8000 : 3500);
  }
  /** 入力の窓。submit が投げたエラーは窓の中に出し、閉じない */
  function dialog(title, html, okLabel, submit, danger) {
    const d = $('dlg');
    d.innerHTML = `<form><h2>${esc(title)}</h2>${html}<p class="err" role="alert" hidden></p><div class="dlg-btns"><button type="button" class="btn small line" data-x>${submit ? 'やめる' : '閉じる'}</button>${submit ? `<button class="btn small ${danger ? 'danger' : 'main'}">${esc(okLabel)}</button>` : ''}</div></form>`;
    const f = d.querySelector('form');
    d.querySelector('[data-x]').onclick = () => d.close();
    f.onsubmit = async e => {
      e.preventDefault();
      const ok = f.querySelector('.dlg-btns button:last-child'), er = f.querySelector('.err');
      ok.disabled = true; er.hidden = true;
      try { await submit(f.elements); d.close(); } catch (x) { er.textContent = x.message; er.hidden = false; ok.disabled = false; }
    };
    d.onclose = () => { if (doc) focusEd(); };
    if (d.open) d.close();
    d.showModal();
    return f;
  }
  function menu(anchor, items) {
    const m = $('menu'); m.innerHTML = '';
    for (const [label, fn, cls] of items.filter(Boolean)) {
      const b = document.createElement('button'); b.textContent = label; if (cls) b.className = cls;
      b.onclick = () => { m.hidden = true; fn(); }; m.append(b);
    }
    m.hidden = false;
    const r = anchor.getBoundingClientRect();
    m.style.top = Math.min(r.bottom + 6, innerHeight - m.offsetHeight - 8) + 'px';
    m.style.left = Math.max(8, Math.min(r.right - m.offsetWidth, innerWidth - m.offsetWidth - 8)) + 'px';
    m.firstChild.focus();
  }
  document.addEventListener('pointerdown', e => { if (!$('menu').contains(e.target)) $('menu').hidden = true; }, true);

  // ---------- 一覧 ----------
  let lists = null, tab = 'maps';
  const ownerName = o => (o && (o.nickname || o.full_name)) || 'メンバー';

  async function showHome() {
    doc = null; $('editor').hidden = true; $('home').hidden = false;
    document.title = 'マインドマップ｜HARUKA FILM';
    if (!lists) $('cards').innerHTML = '<div class="empty">読み込んでいます</div>';
    try { lists = await api('/'); } catch (e) { $('cards').innerHTML = `<div class="empty">${esc(e.message)}</div>`; return; }
    if (!doc) drawCards();
  }
  function drawCards() {
    document.querySelectorAll('.tabs button').forEach(b => b.setAttribute('aria-selected', b.dataset.tab === tab));
    if (!lists) return;
    const q = $('q').value.trim().toLowerCase();
    const hit = r => !q || r.title.toLowerCase().includes(q);
    const card = (r, sub, btns) => `<div class="card" data-id="${r.id}"><button class="open"><h3>${esc(r.title)}</h3><p>${sub}</p></button><div class="foot">${r.shared && r.mine ? '<span class="tag">公開中</span>' : ''}<span class="grow"></span>${btns}</div></div>`;
    const own = '<button data-do="copy">複製</button><button data-do="del">削除</button>';
    const when = r => (r.meeting_at ? `会議 ${fmt(r.meeting_at)}` : `更新 ${fmt(r.updated_at)}`);
    let h = '';
    if (tab === 'maps') {
      h = lists.mine.filter(r => !r.is_template && hit(r)).map(r => card(r, when(r), own)).join('')
        || `<div class="empty">${q ? 'この言葉のマップはありません' : 'まだマップがありません。「会議・面談の準備をする」から始められます'}</div>`;
    } else if (tab === 'templates') {
      const mine = lists.mine.filter(r => r.is_template && hit(r));
      const base = M.builtinList().filter(b => !q || b.name.toLowerCase().includes(q));
      h = `<div class="group">自分のテンプレート</div>` + (mine.map(r => card(r, when(r), '<button data-do="use">使う</button>' + own)).join('') || '<div class="empty">マップを開いて、メニューの「テンプレートとして保存」を押すと、ここに並びます</div>')
        + `<div class="group">はじめから入っているもの</div>` + base.map(b => `<div class="card" data-key="${b.key}"><button class="open"><h3>${esc(b.name)}</h3><p>${esc(b.desc)}</p></button><div class="foot"><span class="grow"></span><button data-do="use">使う</button></div></div>`).join('');
    } else {
      h = lists.shared.filter(hit).map(r => card(r, `${esc(ownerName(r.owner))}さん・${when(r)}${r.is_template ? '・テンプレート' : ''}`, '<button data-do="copy">自分用に保存</button>')).join('')
        || '<div class="empty">公開されているマップはありません</div>';
    }
    $('cards').innerHTML = h;
  }
  $('cards').onclick = async e => {
    const c = e.target.closest('.card'); if (!c) return;
    const act = e.target.closest('[data-do]')?.dataset.do;
    const { id, key } = c.dataset;
    if (key || act === 'use') return meetingDialog({ pick: key || id });
    if (!act) return open(id);
    try {
      if (act === 'copy') { const r = await api(`/${id}/copy`, { method: 'POST', body: {} }); toast('自分のマップに保存しました', '開く', () => open(r.id)); }
      if (act === 'del') { await api('/' + id, { method: 'DELETE' }); deletedToast(id); }
      showHome();
    } catch (x) { toast(x.message); }
  };
  const deletedToast = id => toast('削除しました', '元に戻す', () => api(`/${id}/restore`, { method: 'POST' }).then(() => { if (!doc) showHome(); }, x => toast(x.message)));
  document.querySelector('.tabs').onclick = e => { const b = e.target.closest('[data-tab]'); if (b) { tab = b.dataset.tab; drawCards(); } };
  $('q').oninput = drawCards;

  async function create(body) { const r = await api('/', { method: 'POST', body }); open(r.id); }
  $('b-blank').onclick = () => create({ title: '無題のマップ', data: M.node('無題のマップ') }).catch(x => toast(x.message));
  $('b-text').onclick = () => dialog('文章から作る',
    '<p>箇条書きやメモを貼り付けると、字下げのとおりに枝分かれします。</p><label>題名（中心の文字）<input name="t" maxlength="200"></label><label>文章<textarea name="x" rows="11" required placeholder="・はじめに&#10;  ・お礼&#10;  ・今日のゴール&#10;・聞くこと"></textarea></label>',
    '作る', async f => {
      const tree = M.fromOutline(f.x.value, f.t.value.trim());
      if (!tree) throw new Error('文章を入れてください');
      await create({ title: tree.t, data: tree });
    });
  $('b-meeting').onclick = () => meetingDialog({});

  async function meetingDialog(o) {
    if (!lists) { try { lists = await api('/'); } catch (x) { return toast(x.message); } }
    const all = [
      ...lists.mine.filter(r => r.is_template).map(r => ({ v: r.id, name: r.title, sub: '自分のテンプレート' })),
      ...M.builtinList().map(b => ({ v: b.key, name: b.name, sub: b.desc, kind: b.kind })),
      ...lists.shared.filter(r => r.is_template).map(r => ({ v: r.id, name: r.title, sub: ownerName(r.owner) + 'さんのテンプレート' })),
    ];
    const pick = all.some(x => x.v === o.pick) ? o.pick : all[0].v;
    dialog('会議・面談の準備', `<fieldset class="picks"><legend>テンプレート</legend>${all.map(x => `<label><input type="radio" name="tpl" value="${esc(x.v)}" ${x.v === pick ? 'checked' : ''}>${esc(x.name)}<small>${esc(x.sub)}</small></label>`).join('')}</fieldset>
      <div class="two"><label>相手の名前<input name="who" maxlength="80" value="${esc(o.who)}"></label><label>日時<input name="at" type="datetime-local" value="${esc(o.at)}"></label></div>
      ${linkFields(o)}`, 'マップを作る', async f => {
      const t = all.find(x => x.v === f.tpl.value);
      const tree = M.builtinTree(t.v) || M.copyTree((await api('/' + t.v)).data);
      const at = fromInput(f.at.value);
      tree.t = M.meetingTitle({ at, who: f.who.value, name: t.kind || t.name });
      await create({ title: tree.t, data: tree, meeting_at: at, meeting_url: f.mu.value.trim(), slides_url: f.su.value.trim() });
    });
  }
  const linkFields = o => `<label>会議のURL（Zoom・ハルカトークなど）<input name="mu" type="url" placeholder="https://" value="${esc(o.meeting_url)}"></label><label>スライド・資料のURL<input name="su" type="url" placeholder="https://" value="${esc(o.slides_url)}"></label>`;

  // ---------- 編集：状態 ----------
  let doc = null, sel = null, view = 'map';
  let editing = null;                    // { id, orig, isNew, back }
  let undo = [], redo = [], histKey = '';
  const els = new Map();
  let pos = {}, box = null;
  const cam = { x: 0, y: 0, k: 1 };
  const stage = $('stage'), world = $('world'), ed = $('ed');
  const ro = () => !doc.mine;

  function find(id, n = doc.data, p = null, d = 0) {
    if (n.id === id) return { n, p, d, i: p ? p.c.indexOf(n) : 0 };
    for (const c of n.c) { const r = find(id, c, n, d + 1); if (r) return r; }
    return null;
  }

  async function open(id, replace) {
    let r;
    try { r = await api('/' + id); } catch (x) { toast(x.message); if (replace) { history.replaceState(null, '', './'); showHome(); } return; }
    if (!replace) history.pushState(null, '', '?id=' + id);
    doc = r; sel = r.data.id; editing = null; undo = []; redo = []; histKey = '';
    dirty = false; blocked = false; clearTimeout(saveTimer);
    els.forEach(e => e.remove()); els.clear();
    $('home').hidden = true; $('editor').hidden = false; $('notice').hidden = true; $('side').hidden = true;
    $('tools').hidden = ro(); $('e-copy').hidden = !ro(); ed.readOnly = ro(); $('e-title').readOnly = ro();
    checkDraft();
    setState(ro() ? '見るだけ' : '保存済み');
    setView(touch && innerWidth < 769 && doc.meeting_at ? 'list' : 'map');
    head(); fit(true); focusEd();
  }
  function head() {
    if (document.activeElement !== $('e-title')) $('e-title').value = doc.title;
    document.title = doc.title + '｜マインドマップ';
    for (const [el, url] of [['e-meeting', doc.meeting_url], ['e-slides', doc.slides_url]]) { $(el).hidden = !url; if (url) $(el).href = url; }
  }

  // ---------- 保存（少し待ってから自動。送れない間はこの端末に残す） ----------
  let dirty = false, saving = null, saveTimer, blocked = false;
  const draftKey = id => 'mm_draft_' + id;
  const setState = (s, bad) => { $('e-state').textContent = s; $('e-state').classList.toggle('bad', !!bad); };
  const snapshot = () => ({ rev: doc.rev, title: doc.title, data: doc.data, meeting_at: doc.meeting_at, meeting_url: doc.meeting_url, slides_url: doc.slides_url });
  function changed() {
    if (ro()) return;
    dirty = true;
    try { localStorage.setItem(draftKey(doc.id), JSON.stringify(snapshot())); } catch (_) { /* 容量切れでもサーバーへの保存は続ける */ }
    if (blocked) return;
    setState('保存しています');
    clearTimeout(saveTimer); saveTimer = setTimeout(save, 900);
  }
  async function save() {
    clearTimeout(saveTimer);
    if (saving) await saving;
    if (!doc || !dirty || blocked) return;
    const d = doc;
    dirty = false;
    saving = api('/' + d.id, { method: 'PUT', body: snapshot() }).then(r => {
      d.rev = r.rev;
      if (doc !== d) return;
      if (dirty) { changed(); return; }
      localStorage.removeItem(draftKey(d.id)); setState('保存済み');
    }, x => {
      if (doc !== d) return;
      dirty = true;
      setState('保存できていません', true);
      if (x.status === 409) { blocked = true; conflict(); }
      else if (x.status === 401) { blocked = true; notice('ログインが切れています。変更はこの端末に残っています。', [['ログインする', () => { location.href = '/login.html?next=' + encodeURIComponent('/mindmap/?id=' + d.id); }]]); }
      else if (x.status >= 400 && x.status < 500 && x.status !== 429) { notice(x.message, []); }
      else saveTimer = setTimeout(save, 5000);
    });
    await saving; saving = null;
  }
  function notice(msg, btns) {
    const n = $('notice'); n.textContent = msg; n.hidden = false;
    for (const [label, fn] of btns) { const b = document.createElement('button'); b.className = 'btn small line'; b.textContent = label; b.onclick = fn; n.append(b); }
  }
  function conflict() {
    const mine = snapshot(), id = doc.id;
    notice('このマップは、ほかの画面で更新されています。この画面の変更はまだ保存されていません。', [
      ['この画面の内容を別のマップとして保存', async () => {
        try {
          const r = await api('/', { method: 'POST', body: { ...mine, title: mine.title.slice(0, 190) + '（別の版）' } });
          localStorage.removeItem(draftKey(id)); dirty = false; await open(r.id);
        } catch (x) { toast(x.message); }
      }],
      ['新しいほうを開く（この画面の変更は捨てる）', () => { localStorage.removeItem(draftKey(id)); dirty = false; open(id, true); }],
    ]);
  }
  const canon = d => JSON.stringify([d.title, M.sanitizeTree(d.data), d.meeting_url || null, d.slides_url || null]);
  /** 前回この端末から送れなかった変更があれば取り込む */
  function checkDraft() {
    if (ro()) return;
    let d; try { d = JSON.parse(localStorage.getItem(draftKey(doc.id))); } catch (_) { d = null; }
    if (!d || !M.sanitizeTree(d.data)) return;
    if (canon(d) === canon(doc)) { localStorage.removeItem(draftKey(doc.id)); return; }
    const same = d.rev === doc.rev;
    const rev = doc.rev;
    Object.assign(doc, d, { data: M.sanitizeTree(d.data), rev });
    sel = doc.data.id;
    if (same) { changed(); toast('前回保存できなかった変更を取り込みました'); } else { dirty = true; blocked = true; conflict(); }
  }
  addEventListener('pagehide', () => { if (doc && dirty && !blocked && !saving) api('/' + doc.id, { method: 'PUT', body: snapshot(), keepalive: true }).catch(() => {}); });
  addEventListener('beforeunload', e => { if (doc && dirty && $('e-state').classList.contains('bad')) e.preventDefault(); });

  // ---------- 元に戻す ----------
  /** 変える直前に呼ぶ。key が同じ間（メモの入力中など）は1回分にまとめる */
  function mark(key) {
    if (key && key === histKey) return;
    histKey = key || '';
    undo.push(JSON.stringify(doc.data)); if (undo.length > 100) undo.shift();
    redo = [];
  }
  function step(from, to) {
    if (!from.length) return;
    to.push(JSON.stringify(doc.data)); doc.data = JSON.parse(from.pop()); histKey = '';
    if (!find(sel)) sel = doc.data.id;
    changed(); draw(); side();
  }

  // ---------- 描く ----------
  function draw() {
    if (!doc) return;
    const p = M.progress(doc.data);
    $('e-progress').textContent = p.done ? `${p.done} / ${p.total}` : '';
    document.querySelector('[data-act=undo]').disabled = !undo.length;
    document.querySelector('[data-act=redo]').disabled = !redo.length;
    if (view === 'list') return drawList();
    const live = new Set();
    const vis = [];
    (function walk(n, parent, d) { vis.push([n, parent, d]); if (!n.fold) n.c.forEach(c => walk(c, n, d + 1)); })(doc.data, null, 0);
    for (const [n, , d] of vis) {
      live.add(n.id);
      let el = els.get(n.id);
      if (!el) { el = document.createElement('div'); el.dataset.id = n.id; els.set(n.id, el); world.append(el); }
      const isEd = editing && editing.id === n.id;
      const cls = ['n', 'd' + Math.min(d, 2), n.id === sel && 'sel', n.done && 'done', !n.t && 'empty', n.fold && 'folded', isEd && 'editing'].filter(Boolean).join(' ');
      if (el.className !== cls) el.className = cls;
      const text = n.t || (isEd ? '\u200b' : '（文字なし）');
      const html = `<span class="tx">${esc(text)}${/\n$/.test(text) ? '\u200b' : ''}</span>`
        + (n.note || n.link ? `<span class="mk">${n.note ? '<span>メモ</span>' : ''}${n.link ? `<a href="${esc(n.link)}" target="_blank" rel="noopener" title="${esc(n.link)}">リンク</a>` : ''}</span>` : '')
        + (n.c.length && d ? `<button class="fold" tabindex="-1" aria-label="${n.fold ? 'ひらく' : 'たたむ'}">${n.fold ? n.c.length : '−'}</button>` : '')
        + (ro() ? '' : `<button class="plus in${n.c.length && d ? ' far' : ''}" data-add="child" tabindex="-1" title="この中に足す" aria-label="この中に足す">＋</button>${d ? '<button class="plus next" data-add="sibling" tabindex="-1" title="この下に足す" aria-label="この下に足す">＋</button>' : ''}`);
      if (el._h !== html) { el.innerHTML = html; el._h = html; }
    }
    els.forEach((el, id) => { if (!live.has(id)) { el.remove(); els.delete(id); } });
    const sizes = {};
    els.forEach((el, id) => { sizes[id] = { w: el.offsetWidth, h: el.offsetHeight }; });
    ({ pos, box } = M.layout(doc.data, sizes, { gapX: 50, gapY: 16 }));
    let d = '';
    for (const [n, parent] of vis) {
      const q = pos[n.id];
      els.get(n.id).style.transform = `translate(${q.x}px,${q.y}px)`;
      if (!parent) continue;
      const a = pos[parent.id], x1 = a.x + a.w, y1 = a.y + a.h / 2, y2 = q.y + q.h / 2, m = (x1 + q.x) / 2;
      d += `M${x1} ${y1}C${m} ${y1} ${m} ${y2} ${q.x} ${y2}`;
    }
    $('lines').innerHTML = `<path d="${d}"/>`;
    placeEd();
  }
  function placeEd() {
    const q = pos[sel], f = q && find(sel);
    if (!f) return;
    ed.className = 'd' + Math.min(f.d, 2) + (editing ? ' on' : '');
    ed.style.transform = `translate(${q.x}px,${q.y}px)`;
    ed.style.width = q.w + 1 + 'px'; ed.style.height = q.h + 'px';
  }
  // リスト: 文字を押すと直せる。＋で足す。左の印をつかんで並べ替える
  let listEdit = null;   // { id, orig, isNew, back }
  function drawList() {
    const rows = [];
    M.each(doc.data, (n, p, d) => {
      if (!p) return;
      const text = listEdit && listEdit.id === n.id
        ? `<textarea class="rt" rows="1" maxlength="${M.MAX_TEXT}" aria-label="項目の文字">${esc(n.t)}</textarea>`
        : `<span class="rt">${esc(n.t || '（文字なし）')}</span>`;
      rows.push(`<div class="row l${d}${n.done ? ' done' : ''}" data-id="${n.id}" data-d="${d}" style="margin-left:${Math.min(d - 1, 8) * 26}px">${ro() ? '' : '<span class="grip" title="つかんで動かす" aria-hidden="true"></span>'}<input type="checkbox" ${n.done ? 'checked' : ''} ${ro() ? 'disabled' : ''} aria-label="${esc(n.t)}">${text}${n.link ? `<a href="${esc(n.link)}" target="_blank" rel="noopener">リンク</a>` : ''}${ro() && !n.note ? '' : `<button data-note>${n.note ? 'メモあり' : 'メモ'}</button>`}${ro() ? '' : `<button data-plus title="${d === 1 ? 'この中に足す' : 'この下に足す'}" aria-label="${d === 1 ? 'この中に足す' : 'この下に足す'}">＋</button>`}</div>`);
    });
    $('list').innerHTML = `<div class="li-in"><h2>${esc(doc.data.t)}</h2>${rows.join('')}${ro() ? '' : '<button class="btn small line" data-top>＋ 見出しを足す</button>'}</div>`;
    const ta = $('list').querySelector('textarea');
    if (ta) { grow(ta); ta.focus({ preventScroll: true }); ta.setSelectionRange(ta.value.length, ta.value.length); ta.scrollIntoView({ block: 'nearest' }); }
  }
  const grow = ta => { ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 'px'; };
  function listStart(isNew, back) {
    const { n } = find(sel);
    if (!isNew) mark();
    listEdit = { id: sel, orig: n.t, isNew, back }; drawList();
  }
  function listCommit(cancel) {
    const e = listEdit, f = find(e.id); listEdit = null;
    if (f) {
      f.n.t = cancel ? e.orig : f.n.t.trim();
      if (e.isNew && !f.n.t && !f.n.c.length) { f.p.c.splice(f.i, 1); undo.pop(); sel = e.back; changed(); }
      else if (f.n.t !== e.orig || cancel) changed();
      else if (!e.isNew) undo.pop();
    }
    draw(); side();
  }
  // 文字を打っている途中で別の場所を押しても、押したことが消えないように、焦点は移さない
  $('list').addEventListener('mousedown', e => { if (!e.target.closest('textarea,a')) e.preventDefault(); });
  $('list').onclick = e => {
    if (e.target.closest('textarea,a')) return;
    const id = e.target.closest('.row')?.dataset.id;
    commit();
    if (e.target.closest('[data-top]')) { sel = doc.data.id; return add('child'); }
    if (!id || !find(id)) return;
    sel = id;
    if (e.target.matches('input')) toggleDone();
    else if (e.target.closest('[data-note]')) openSide();
    else if (e.target.closest('[data-plus]')) add(find(id).d === 1 ? 'child' : 'sibling');
    else if (e.target.closest('.rt') && !ro()) listStart();
  };
  $('list').addEventListener('input', e => { if (listEdit && e.target.matches('textarea')) { find(listEdit.id).n.t = e.target.value; grow(e.target); changed(); } });
  $('list').addEventListener('keydown', e => {
    if (!listEdit || !e.target.matches('textarea') || e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Escape') { e.preventDefault(); commit(true); }
    if (e.key === 'Enter' && !e.shiftKey) {   // 続けて打てるように、書き終えたら次の項目を足す
      e.preventDefault(); const id = listEdit.id; commit();
      if (find(id) && find(id).n.t) { sel = id; add(find(id).d === 1 ? 'child' : 'sibling'); }
    }
  });
  $('list').addEventListener('focusout', () => { setTimeout(() => { if (listEdit && !$('list').contains(document.activeElement) && document.hasFocus()) commit(); }, 0); });

  // リストの並べ替え
  let grab = null;
  $('list').addEventListener('pointerdown', e => {
    const g = e.target.closest('.grip'); if (!g || e.button) return;
    e.preventDefault(); const id = g.closest('.row').dataset.id; commit();
    if (find(id)) grab = { id, pid: e.pointerId, y: e.clientY };
  });
  function grabMove(e) {
    if (!grab || grab.pid !== e.pointerId || (!grab.on && Math.abs(e.clientY - grab.y) < 5)) return;
    grab.on = true;
    const me = find(grab.id), L = $('list'), R = L.getBoundingClientRect();
    if (e.clientY < R.top + 50) L.scrollTop -= 12; else if (e.clientY > R.bottom - 50) L.scrollTop += 12;
    const rows = [...L.querySelectorAll('.row')];
    rows.forEach(r => { r.classList.remove('before', 'after'); r.classList.toggle('drag', !!find(r.dataset.id, me.n)); });
    grab.drop = null;
    // 見出しは見出しどうしで、それ以外は、いちばん近い行の上か下へ
    const blocks = me.d === 1
      ? doc.data.c.map(c => { const own = rows.filter(r => find(r.dataset.id, c)); return { id: c.id, first: own[0], last: own[own.length - 1] }; })
      : rows.filter(r => !r.classList.contains('drag')).map(r => ({ id: r.dataset.id, first: r, last: r }));
    let best = null;
    for (const b of blocks) {
      const y0 = b.first.getBoundingClientRect().top, y1 = b.last.getBoundingClientRect().bottom, m = (y0 + y1) / 2;
      const far = Math.max(y0 - e.clientY, e.clientY - y1, 0);
      if (!best || far < best.far) best = { ...b, far, how: e.clientY < m ? 'before' : 'after' };
    }
    if (!best || best.id === grab.id) return;
    const t = find(best.id);
    if (me.d !== 1 && t.d === 1) best.how = 'after';            // 見出しの行の上には置かず、その中のいちばん上へ
    (best.how === 'before' ? best.first : best.last).classList.add(best.how);
    grab.drop = { id: best.id, how: me.d !== 1 && best.how === 'after' && (t.d === 1 || t.n.c.length) ? 'first' : best.how };
  }
  function grabEnd(e) {
    if (!grab || grab.pid !== e.pointerId) return;
    const g = grab; grab = null;
    if (g.drop && e.type === 'pointerup') place(g.id, g.drop); else if (doc) draw();
  }
  addEventListener('pointermove', grabMove); addEventListener('pointerup', grabEnd); addEventListener('pointercancel', grabEnd);

  function setView(v) {
    commit(); view = v;
    document.querySelectorAll('[data-view]').forEach(b => b.setAttribute('aria-pressed', b.dataset.view === v));
    const map = v === 'map';
    stage.hidden = $('zoom').hidden = !map; $('list').hidden = map; $('tools').hidden = !map || ro();
    draw();
  }
  document.querySelector('.seg').onclick = e => { const b = e.target.closest('[data-view]'); if (b) { setView(b.dataset.view); if (view === 'map') { fit(true); focusEd(); } } };

  // ---------- 見る位置 ----------
  const applyCam = () => { world.style.transform = `translate(${cam.x}px,${cam.y}px) scale(${cam.k})`; };
  function fit(first) {
    if (!box || view !== 'map') return;
    const W = stage.clientWidth, H = stage.clientHeight, pad = 40, foot = ro() ? 0 : 50;
    const w = box.x1 - box.x0, h = box.y1 - box.y0;
    let k = Math.min(1.1, (W - pad * 2) / w, (H - pad * 2 - foot) / h);
    // 開いた直後は、読めない大きさまでは縮めず、中心を左に置いて見せる
    if (first && k < 0.62) { cam.k = 0.8; cam.x = pad; cam.y = (H - foot) / 2; } else {
      cam.k = k = Math.max(0.15, k);
      cam.x = (W - w * k) / 2 - box.x0 * k; cam.y = (H - foot - h * k) / 2 - box.y0 * k;
    }
    applyCam();
  }
  function zoomAt(k, cx, cy) {
    k = Math.max(0.15, Math.min(2.5, k));
    cam.x = cx - (cx - cam.x) * k / cam.k; cam.y = cy - (cy - cam.y) * k / cam.k; cam.k = k; applyCam();
  }
  function reveal() {
    const q = pos[sel]; if (!q) return;
    const W = stage.clientWidth - ($('side').hidden || innerWidth < 769 ? 0 : 320), H = stage.clientHeight, m = 24, foot = innerWidth < 769 ? 120 : 76;
    const x0 = cam.x + q.x * cam.k, y0 = cam.y + q.y * cam.k, x1 = x0 + q.w * cam.k, y1 = y0 + q.h * cam.k;
    if (x1 > W - m) cam.x -= x1 - (W - m); if (x0 < m) cam.x += m - x0;
    if (y1 > H - foot) cam.y -= y1 - (H - foot); if (y0 < m) cam.y += m - y0;
    applyCam();
  }
  // 入力欄に文字を打つとブラウザが勝手にずらすことがあるので、戻す
  stage.addEventListener('scroll', () => { stage.scrollLeft = 0; stage.scrollTop = 0; });
  stage.addEventListener('wheel', e => {
    e.preventDefault();
    const r = stage.getBoundingClientRect();
    if (e.ctrlKey || e.metaKey) zoomAt(cam.k * Math.exp(-e.deltaY * (e.ctrlKey && !e.metaKey ? 0.01 : 0.002)), e.clientX - r.left, e.clientY - r.top);
    else { const u = e.deltaMode ? 20 : 1; cam.x -= (e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX) * u; cam.y -= (e.shiftKey && !e.deltaX ? 0 : e.deltaY) * u; applyCam(); }
  }, { passive: false });
  $('zoom').onclick = e => { const z = e.target.dataset.z; if (!z) return; if (z === 'fit') fit(); else zoomAt(cam.k * (z === 'in' ? 1.25 : 0.8), stage.clientWidth / 2, stage.clientHeight / 2); focusEd(); };
  addEventListener('resize', () => { if (doc && view === 'map') reveal(); });

  // ---------- 選ぶ・文字を直す ----------
  // 選んでいる間も透明な入力欄（#ed）に焦点を置いておく。日本語入力の1文字目から、そのまま受け取れる
  function focusEd() { if (doc && view === 'map' && !touch && !$('dlg').open) ed.focus({ preventScroll: true }); }
  function select(id, noFocus) {
    commit();
    if (!find(id)) id = doc.data.id;
    sel = id; histKey = ''; ed.value = ''; draw(); reveal(); side();
    if (!noFocus) focusEd();
  }
  function startEdit(typed, isNew, back) {
    if (ro() || editing) return;
    const { n } = find(sel);
    if (!isNew) mark();
    editing = { id: sel, orig: n.t, isNew, back };
    if (!typed) { ed.value = n.t; ed.focus({ preventScroll: true }); ed.setSelectionRange(ed.value.length, ed.value.length); }
    draw();
  }
  function commit(cancel) {
    if (listEdit) return listCommit(cancel);
    if (!editing) return;
    const e = editing, f = find(e.id); editing = null;
    const t = cancel ? e.orig : ed.value.trim();
    ed.value = '';
    if (!f) return draw();
    const old = f.n.t; f.n.t = t;
    if (e.isNew && !t && !f.n.c.length) { f.p.c.splice(f.i, 1); undo.pop(); sel = e.back; changed(); }
    else {
      if (!e.isNew && t === e.orig) undo.pop();
      if (!f.p && t && t !== e.orig && doc.title === e.orig) { doc.title = t.replace(/\s*\n\s*/g, ' ').slice(0, 200); head(); }
      if (t !== e.orig || old !== t) changed();
    }
    draw(); side();
  }
  ed.addEventListener('compositionstart', () => { if (!editing) startEdit(true); });
  ed.addEventListener('input', e => {
    if (ro()) return;
    if (!editing) {
      startEdit(true);
      if (!e.isComposing && !ed.value.trim()) { ed.value = find(sel).n.t; }   // 空白キーは「続きから直す」
    }
    find(editing.id).n.t = ed.value; changed(); draw(); reveal();
  });
  ed.addEventListener('blur', () => { setTimeout(() => { if (editing && document.activeElement !== ed && document.hasFocus()) commit(); }, 0); });
  ed.addEventListener('copy', e => { if (!editing) { e.preventDefault(); e.clipboardData.setData('text/plain', M.toOutline(find(sel).n)); toast('文章としてコピーしました'); } });
  ed.addEventListener('paste', e => {
    if (editing || ro()) return;
    e.preventDefault();
    const t = M.fromOutline(e.clipboardData.getData('text/plain'), 'x'); if (!t) return;
    let count = 0; M.each(doc.data, () => count++); M.each(t, () => count++);
    if (count > M.MAX_NODES) return toast(`項目は${M.MAX_NODES}個までです`);
    mark(); const { n } = find(sel); n.fold = false; n.c.push(...t.c); changed(); draw();
  });

  // ---------- 木を変える ----------
  function add(where) {
    if (ro()) return;
    commit();
    let count = 0; M.each(doc.data, () => count++);
    if (count >= M.MAX_NODES) return toast(`項目は${M.MAX_NODES}個までです`);
    const f = find(sel), back = sel, n = M.node('');
    mark();
    if (where === 'child' || !f.p) { delete f.n.fold; f.n.c.push(n); } else f.p.c.splice(f.i + 1, 0, n);
    sel = n.id;
    if (view === 'list') return listStart(true, back);
    startEdit(false, true, back); reveal();
  }
  function remove() {
    const f = find(sel); if (ro() || !f.p) return;
    mark(); f.p.c.splice(f.i, 1);
    sel = (f.p.c[f.i] || f.p.c[f.i - 1] || f.p).id; changed(); draw(); reveal(); side();
    if (f.n.c.length) toast('下の項目もまとめて消しました', '元に戻す', () => step(undo, redo));
  }
  function move(dir) {
    const f = find(sel); if (ro() || !f.p || !f.p.c[f.i + dir]) return;
    mark(); f.p.c.splice(f.i, 1); f.p.c.splice(f.i + dir, 0, f.n); changed(); draw(); reveal();
  }
  /** 項目 id を、drop.id の 前 / 後 / 中のいちばん下 / 中のいちばん上 へ移す */
  function place(id, drop) {
    const f = find(id); if (ro() || !f || !f.p || find(drop.id, f.n)) return draw();
    const before = JSON.stringify(doc.data);
    mark(); f.p.c.splice(f.i, 1);
    const t = find(drop.id);
    if (drop.how === 'into' || drop.how === 'first') { delete t.n.fold; t.n.c[drop.how === 'first' ? 'unshift' : 'push'](f.n); }
    else t.p.c.splice(t.i + (drop.how === 'after' ? 1 : 0), 0, f.n);
    if (JSON.stringify(doc.data) === before) undo.pop(); else changed();
    draw(); focusEd();
  }
  function toggleDone() {
    const f = find(sel); if (ro() || !f.p) return;
    mark(); if (f.n.done) delete f.n.done; else f.n.done = true; changed(); draw();
  }
  function toggleFold(id) {
    commit(); const f = find(id); if (!f.p || !f.n.c.length) return;
    if (f.n.fold) delete f.n.fold; else { f.n.fold = true; if (find(sel, f.n)) sel = id; }
    changed(); draw(); side(); focusEd();
  }
  function nav(key) {
    const f = find(sel);
    if (key === 'ArrowLeft') return f.p && select(f.p.id);
    if (key === 'ArrowRight') { if (f.n.fold) toggleFold(sel); return f.n.c.length && select(f.n.c[Math.floor((f.n.c.length - 1) / 2)].id); }
    // 上下は、同じ深さで見えている隣へ
    const same = []; (function w(n, d) { if (d === f.d) same.push(n.id); else if (!n.fold) n.c.forEach(c => w(c, d + 1)); })(doc.data, 0);
    const to = same[same.indexOf(sel) + (key === 'ArrowUp' ? -1 : 1)]; if (to) select(to);
  }
  const acts = {
    child: () => add('child'), sibling: () => add('sibling'), edit: () => startEdit(), note: () => openSide(), done: toggleDone,
    up: () => move(-1), down: () => move(1), del: remove, undo: () => step(undo, redo), redo: () => step(redo, undo),
  };
  // 押したときに入力欄の焦点を奪わない（文字を打っている途中でも続けて使える）
  $('tools').addEventListener('mousedown', e => e.preventDefault());
  $('tools').onclick = e => {
    const a = e.target.closest('[data-act]')?.dataset.act; if (!a) return;
    if (a !== 'edit') commit();
    acts[a](); if (a !== 'note') focusEd();
  };

  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') $('menu').hidden = true;
    if (!doc || $('dlg').open) return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') { e.preventDefault(); save(); return; }
    if (view !== 'map' || (e.target !== ed && e.target !== document.body && e.target !== stage)) return;
    if (e.isComposing || e.keyCode === 229) return;      // 日本語の変換中の Enter などは、変換のもの
    const go = fn => { e.preventDefault(); fn(); };
    const cmd = e.metaKey || e.ctrlKey;
    if (editing) {
      if (e.key === 'Enter' && !e.shiftKey) go(() => { commit(); reveal(); });
      else if (e.key === 'Tab') go(() => { const id = sel; commit(); if (!e.shiftKey && sel === id) add('child'); });
      else if (e.key === 'Escape') go(() => commit(true));
      return;
    }
    if (cmd && e.key === 'Enter') return go(toggleDone);
    if (cmd && e.key.toLowerCase() === 'z') return go(e.shiftKey ? acts.redo : acts.undo);
    if (cmd && e.key.toLowerCase() === 'y') return go(acts.redo);
    if (cmd) return;
    if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) return go(() => move(e.key === 'ArrowUp' ? -1 : 1));
    if (e.key === 'Enter') go(() => add('sibling'));
    else if (e.key === 'Tab' && !e.shiftKey) go(() => add('child'));
    else if (e.key === 'F2' || e.key === ' ') go(() => startEdit());
    else if (e.key === 'Delete' || e.key === 'Backspace') go(remove);
    else if (/^Arrow/.test(e.key)) go(() => nav(e.key));
  });

  // ---------- マウス・指 ----------
  const ptrs = new Map(); let gesture = null, hold;
  stage.addEventListener('pointerdown', e => {
    if (e.target === ed || e.target.closest('a')) return;
    if (e.button > 1) return;
    if (e.target.closest('.plus')) { e.preventDefault(); return; }   // 足すのは click で（スマホのキーボードを出すため）
    const el = e.target.closest('.n');
    if (e.pointerType === 'mouse' || !el) e.preventDefault();
    ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (ptrs.size === 2) {
      const [a, b] = [...ptrs.values()]; gesture = { type: 'pinch', d: Math.hypot(a.x - b.x, a.y - b.y), k: cam.k }; return;
    }
    if (e.target.closest('.fold')) { gesture = null; toggleFold(el.dataset.id); return; }
    if (el) select(el.dataset.id); else { commit(); focusEd(); }
    gesture = { type: el && e.pointerType === 'mouse' && e.button === 0 ? 'node' : 'pan', id: el && el.dataset.id, x: e.clientX, y: e.clientY, cx: cam.x, cy: cam.y };
    // 指では、少し長く押すと項目をつかめる（すぐ動かすと、画面が動く）
    clearTimeout(hold);
    if (el && e.pointerType !== 'mouse' && !ro()) {
      const g = gesture;
      hold = setTimeout(() => { const f = gesture === g && !g.on && doc && find(g.id); if (f && f.p) { g.type = 'node'; els.get(g.id)?.classList.add('drag'); navigator.vibrate?.(15); } }, 350);
    }
  });
  stage.addEventListener('contextmenu', e => { if (touch) e.preventDefault(); });
  stage.addEventListener('click', e => {
    const b = e.target.closest('.plus'); if (!b) return;
    const { id } = b.closest('.n').dataset; commit(); if (!find(id)) return;
    sel = id; add(b.dataset.add);
  });
  addEventListener('pointermove', e => {
    if (!ptrs.has(e.pointerId) || !gesture || !doc) return;
    ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (gesture.type === 'pinch') {
      const [a, b] = [...ptrs.values()]; if (!b) return;
      const r = stage.getBoundingClientRect();
      zoomAt(gesture.k * Math.hypot(a.x - b.x, a.y - b.y) / gesture.d, (a.x + b.x) / 2 - r.left, (a.y + b.y) / 2 - r.top); return;
    }
    const dx = e.clientX - gesture.x, dy = e.clientY - gesture.y;
    if (!gesture.on && Math.hypot(dx, dy) < 6) return;
    gesture.on = true;
    if (gesture.type === 'pan') { stage.classList.add('pan'); cam.x = gesture.cx + dx; cam.y = gesture.cy + dy; applyCam(); return; }
    const f = find(gesture.id); if (ro() || !f || !f.p) return;
    M.each(f.n, n => els.get(n.id)?.classList.add('drag'));
    clearDrop();
    const R = stage.getBoundingClientRect(), x = e.clientX - R.left, y = e.clientY - R.top;
    if (x < 16) cam.x += 12; else if (x > R.width - 16) cam.x -= 12;
    if (y < 16) cam.y += 12; else if (y > R.height - 16) cam.y -= 12;
    applyCam();
    gesture.drop = dropAt(f, (x - cam.x) / cam.k, (y - cam.y) / cam.k);
    if (gesture.drop) els.get(gesture.drop.id).classList.add(gesture.drop.how);
    const g = $('ghost'); g.hidden = false; g.style.transform = `translate(${x + 14}px,${y + 14}px)`;
    g.textContent = (f.n.t || '（文字なし）').slice(0, 24) + (gesture.drop ? { before: ' → 上に入れる', after: ' → 下に入れる', into: ' → 中に入れる' }[gesture.drop.how] : '');
  });
  /** 落とす場所。項目の上でなくても、近くの項目の上・下・中を選ぶ */
  function dropAt(f, x, y) {
    let best = null;
    for (const id in pos) {
      if (find(id, f.n)) continue;
      const q = pos[id], t = find(id);
      const dx = Math.max(q.x - x, x - (q.x + q.w), 0), dy = Math.max(q.y - y, y - (q.y + q.h), 0), far = dx + dy * 1.5;
      if (far > 90 || (best && far >= best.far)) continue;
      const v = (y - q.y) / q.h;
      const how = !t.p || (dx && x > q.x && v > 0 && v < 1) ? 'into' : v < 0.35 ? 'before' : v > 0.65 ? 'after' : 'into';
      best = { id, how, far };
    }
    return best;
  }
  const clearDrop = () => els.forEach(x => x.classList.remove('into', 'before', 'after'));
  function endPtr(e) {
    if (!ptrs.delete(e.pointerId)) return;
    const g = gesture; gesture = null; clearTimeout(hold); stage.classList.remove('pan');
    if (!doc || !g || g.type !== 'node' || !g.on) return;
    clearDrop(); els.forEach(x => x.classList.remove('drag')); $('ghost').hidden = true;
    if (g.drop && e.type !== 'pointercancel') place(g.id, g.drop); else draw();
  }
  addEventListener('pointerup', endPtr); addEventListener('pointercancel', endPtr);
  stage.addEventListener('dblclick', e => { if (e.target.closest('.n') && !e.target.closest('.fold,.plus,a')) startEdit(); });

  // ---------- 手元メモ・リンク ----------
  function openSide() { $('side').hidden = false; side(); if (view === 'map') reveal(); $('s-note').focus(); }
  function side() {
    if ($('side').hidden) return;
    const { n } = find(sel);
    $('s-name').textContent = n.t || '（文字なし）';
    $('s-note').value = n.note || ''; $('s-link').value = n.link || '';
    $('s-note').readOnly = $('s-link').readOnly = ro();
    $('s-open').hidden = !n.link; if (n.link) $('s-open').href = n.link;
  }
  $('s-note').oninput = () => { mark('note' + sel); const { n } = find(sel); const v = $('s-note').value; if (v.trim()) n.note = v; else delete n.note; changed(); draw(); };
  $('s-link').onchange = () => {
    const v = $('s-link').value.trim(), url = M.safeUrl(v);
    if (v && !url) return toast('リンクは https:// から始まる形で入れてください');
    mark(); const { n } = find(sel); if (url) n.link = url; else delete n.link; changed(); draw(); side();
  };
  $('s-close').onclick = () => { $('side').hidden = true; focusEd(); };

  // ---------- 上の帯 ----------
  $('e-title').onchange = () => {
    const v = $('e-title').value.trim() || '無題のマップ', old = doc.title;
    if (doc.data.t === old) { mark(); doc.data.t = v; }
    doc.title = v; $('e-title').value = v; changed(); head(); draw();
  };
  $('e-title').onkeydown = e => { if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) { e.target.blur(); focusEd(); } };
  $('e-back').onclick = async () => {
    commit(); if (!blocked) await save();
    if (dirty) toast('まだ保存できていない変更は、この端末に残っています');
    history.pushState(null, '', './'); showHome();
  };
  $('e-copy').onclick = async () => { try { const r = await api(`/${doc.id}/copy`, { method: 'POST', body: {} }); await open(r.id); toast('自分のマップに保存しました'); } catch (x) { toast(x.message); } };
  /** 保存しきってからサーバーで行う操作。送れていなければ止める */
  async function afterSave(fn) { commit(); await save(); if (dirty) return toast('先に保存が必要です。少し待ってからお試しください'); try { await fn(); } catch (x) { toast(x.message); } }

  $('e-menu').onclick = () => {
    const copyText = ['文章でコピー', () => navigator.clipboard.writeText(M.toOutline(doc.data)).then(() => toast('コピーしました（メモは入りません）'), () => toast('コピーできませんでした'))];
    if (ro()) return menu($('e-menu'), [copyText]);
    menu($('e-menu'), [
      doc.is_template && ['このテンプレートで準備する', () => afterSave(async () => { lists = null; await meetingDialog({ pick: doc.id }); })],
      ['会議の日時・リンク', () => dialog('会議の日時・リンク', `<label>日時<input name="at" type="datetime-local" value="${toInput(doc.meeting_at)}"></label>${linkFields(doc)}`, '決定', async f => {
        const mu = M.safeUrl(f.mu.value), su = M.safeUrl(f.su.value);
        if ((f.mu.value.trim() && !mu) || (f.su.value.trim() && !su)) throw new Error('リンクは https:// から始まる形で入れてください');
        Object.assign(doc, { meeting_at: fromInput(f.at.value), meeting_url: mu || null, slides_url: su || null }); changed(); head();
      })],
      !doc.is_template && ['テンプレートとして保存', () => afterSave(async () => dialog('テンプレートとして保存', `<label>テンプレートの名前<input name="t" maxlength="200" required value="${esc(doc.title.replace(/^\d+\/\d+ \d+:\d+ /, ''))}"></label><label class="check"><input type="checkbox" name="n">手元メモも入れる</label><p class="hint">このマップは残ります。チェックは外れます。</p>`, '保存する', async f => {
        await api(`/${doc.id}/copy`, { method: 'POST', body: { is_template: true, title: f.t.value, keep_notes: f.n.checked } }); toast('テンプレートに保存しました');
      }))],
      ['複製', () => afterSave(async () => { const r = await api(`/${doc.id}/copy`, { method: 'POST', body: { title: doc.title.slice(0, 190) + ' のコピー' } }); await open(r.id); toast('複製しました'); })],
      [doc.shared ? '公開をやめる' : 'みんなに公開する', () => (doc.shared ? setShared(false) : dialog('みんなに公開する', `<p>HARUKA FILM SYSTEM にログインできる人は全員、このマップを見たり、自分用に保存したりできます。書き換えることはできません。</p>${hasNotes() ? '<p class="err">手元メモも見えるようになります。</p>' : ''}`, '公開する', () => setShared(true)))],
      copyText,
      ['チェックをすべて外す', () => { mark(); M.each(doc.data, n => { delete n.done; }); changed(); draw(); }],
      ['キー操作', keys],
      ['削除', () => afterSave(async () => { const { id } = doc; await api('/' + id, { method: 'DELETE' }); history.pushState(null, '', './'); showHome(); deletedToast(id); }), 'bad'],
    ]);
  };
  const hasNotes = () => { let x = false; M.each(doc.data, n => { if (n.note) x = true; }); return x; };
  async function setShared(v) {
    commit(); await save(); if (dirty) throw new Error('先に保存が必要です。少し待ってからお試しください');
    const r = await api('/' + doc.id, { method: 'PUT', body: { rev: doc.rev, shared: v } });
    doc.rev = r.rev; doc.shared = v; toast(v ? '公開しました' : '公開をやめました');
  }
  const keys = () => dialog('キー操作', '<dl class="keys">' + [['Tab', '子を足す'], ['Enter', '下に足す（入力中は決定）'], ['そのまま入力', '文字を書き換える'], ['F2・空白・ダブルクリック', '続きから直す'], ['⇧Enter', '入力中に改行'], ['Delete', '消す'], ['矢印', '選ぶ項目を移る'], ['⌥↑・⌥↓', '順番を入れ替える'], ['⌘Enter', 'チェックを付ける'], ['⌘Z・⇧⌘Z', '戻す・やり直す'], ['⌘C・⌘V', '文章としてコピー・枝として貼り付け'], ['項目の＋', '右は中に、下は次に足す'], ['ドラッグ', '順番を変える・別の枝へ移す（スマホは長押ししてから）'], ['2本指・⌘＋スクロール', '動かす・拡大縮小']].map(([a, b]) => `<dt>${a}</dt><dd>${b}</dd>`).join('') + '</dl>');

  // ---------- 入口 ----------
  async function route() {
    const q = new URLSearchParams(location.search);
    if (q.get('id')) return open(q.get('id'), true);
    await showHome();
    // ほかの画面から準備の窓を直接ひらく: ?new=1&template=interview&who=…&at=2027-01-08T15:00&url=…&slides=…
    if (q.get('new')) { history.replaceState(null, '', './'); meetingDialog({ pick: q.get('template'), who: q.get('who') || '', at: q.get('at') || '', meeting_url: q.get('url') || '', slides_url: q.get('slides') || '' }); }
  }
  addEventListener('popstate', async () => { if (doc) { commit(); if (!blocked) await save(); } route(); });
  route();
})();
