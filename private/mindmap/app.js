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
    for (const item of items.filter(Boolean)) {
      if (item instanceof Element) { m.append(item); continue; }
      const [label, fn, cls] = item;
      const b = document.createElement('button'); b.textContent = label; if (cls) b.className = cls;
      b.onclick = () => { m.hidden = true; fn(); }; m.append(b);
    }
    m.hidden = false;
    const r = anchor.getBoundingClientRect();
    m.style.top = Math.min(r.bottom + 6, innerHeight - m.offsetHeight - 8) + 'px';
    m.style.left = Math.max(8, Math.min(r.right - m.offsetWidth, innerWidth - m.offsetWidth - 8)) + 'px';
    (m.firstChild.matches('button') ? m.firstChild : m.querySelector('button')).focus();
  }
  document.addEventListener('pointerdown', e => { if (!$('menu').contains(e.target)) $('menu').hidden = true; }, true);

  // 濃い文字色と淡い地色の組。枝の移動後も、現在の大項目から色を引き継ぐ。
  const palette = [ ['#246760','#CBE9E2'], ['#345F7B','#D5E5F0'], ['#725824','#EDE0BD'], ['#824B3B','#EED8CB'], ['#486538','#DCE8CC'], ['#74465F','#EAD5E0'] ];
  const branchColors = new Map();
  const colorStyle = id => { const c = branchColors.get(id) || palette[0]; return `--branch:${c[0]};--branch-pale:${c[1]}`; };
  function setBranchColors() {
    branchColors.clear();
    doc.data.c.forEach((n, i) => M.each(n, x => branchColors.set(x.id, palette[i % palette.length])));
  }
  // 固定分割のベジェ曲線。接線の法線へ幅を取り、急な枝でも厚みを保つ。
  function branchPath(x1, y1, x2, y2, rootWidth, tipWidth) {
    const m = (x1 + x2) / 2, upper = [], lower = [], steps = 20;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps, u = 1 - t;
      const x = u*u*u*x1 + 3*u*u*t*m + 3*u*t*t*m + t*t*t*x2;
      const y = u*u*u*y1 + (3*u*u*t)*y1 + (3*u*t*t)*y2 + t*t*t*y2;
      const dx = 3*u*u*(m-x1) + 3*t*t*(x2-m), dy = 6*u*t*(y2-y1);
      const length = Math.hypot(dx, dy) || 1, half = (rootWidth + (tipWidth-rootWidth)*t) / 2;
      const nx = -dy / length * half, ny = dx / length * half;
      upper.push(`${(x+nx).toFixed(2)},${(y+ny).toFixed(2)}`);
      lower.push(`${(x-nx).toFixed(2)},${(y-ny).toFixed(2)}`);
    }
    return `M${upper.join('L')}L${lower.reverse().join('L')}Z`;
  }
  function previewMap(names) {
    const a = (names || []).slice(0, 6);
    const lines = a.map((_, i) => {
      const y = a.length === 1 ? 75 : 20 + i * (110 / (a.length - 1));
      return `<path d="${branchPath(55,75,116,y,4,1.6)}" fill="${palette[i][0]}"/>`;
    }).join('');
    return `<span class="preview" aria-label="大項目の見本"><svg viewBox="0 0 300 150" preserveAspectRatio="none" aria-hidden="true">${lines}</svg><i class="preview-core"></i><span class="preview-branches">${a.length ? a.map((t,i) => `<span style="color:${palette[i][0]}">${esc(t)}</span>`).join('') : '<span class="preview-blank">まだ枝がありません</span>'}</span></span>`;
  }

  function meetingWhen(iso) {
    const day = d => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo', year:'numeric', month:'2-digit', day:'2-digit' }).format(d);
    const today = day(new Date()), date = day(new Date(iso));
    const delta = Math.round((Date.parse(date) - Date.parse(today)) / 86400000);
    return `${delta === 0 ? '今日' : delta === 1 ? '明日' : delta === 2 ? '明後日' : fmt(iso, { hour:undefined, minute:undefined, weekday:'short' })} ${fmt(iso, { month:undefined, day:undefined })}`;
  }
  // ---------- 一覧 ----------
  let lists = null, tab = 'maps';
  const ownerName = o => (o && (o.nickname || o.full_name)) || 'メンバー';

  async function showHome() {
    doc = null; switched(); $('editor').hidden = true; $('home').hidden = false;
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
    const card = (r, sub, btns) => `<div class="card" data-id="${esc(r.id)}"><button class="open">${previewMap(r.preview)}<span class="card-body"><h3>${esc(r.title)}</h3><span class="card-meta">${sub}</span></span></button><div class="foot">${r.shared && r.mine ? '<span class="tag">公開中</span>' : ''}<span class="grow"></span>${btns}</div></div>`;
    const own = '<button data-do="copy">複製</button><button data-do="del">削除</button>';
    // 終わりの時刻は持っていないので、始まって2時間たったら終わったものとして薄くする
    const past = r => Date.parse(r.meeting_at) + 2 * 3600e3 < Date.now();
    const when = r => (r.meeting_at ? `<span class="meeting-time ${past(r) ? 'past' : 'upcoming'}">${esc(meetingWhen(r.meeting_at))}</span>` : `更新 ${esc(fmt(r.updated_at))}`);
    let h = '';
    if (tab === 'maps') {
      h = lists.mine.filter(r => !r.is_template && hit(r)).map(r => card(r, when(r), own)).join('')
        || `<div class="empty">${q ? 'この言葉のマップはありません' : 'まだマップがありません。「会議・面談の準備をする」から始められます'}</div>`;
    } else if (tab === 'templates') {
      const mine = lists.mine.filter(r => r.is_template && hit(r));
      const base = M.builtinList().filter(b => !q || b.name.toLowerCase().includes(q));
      h = `<div class="group">自分のテンプレート</div>` + (mine.map(r => card(r, when(r), '<button data-do="use">使う</button>' + own)).join('') || '<div class="empty">マップを開いて、メニューの「テンプレートとして保存」を押すと、ここに並びます</div>')
        + `<div class="group">はじめから入っているもの</div>` + base.map(b => `<div class="card" data-key="${esc(b.key)}"><button class="open">${previewMap(M.builtinTree(b.key).c.map(n => n.t))}<span class="card-body"><h3>${esc(b.name)}</h3><span class="card-meta">${esc(b.desc)}</span></span></button><div class="foot"><span class="grow"></span><button data-do="use">使う</button></div></div>`).join('');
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

  async function create(body) { const r = await api('/', { method: 'POST', body }); await open(r.id); }
  $('b-blank').onclick = () => create({ title: '無題のマップ', data: M.node('無題のマップ') }).catch(x => toast(x.message));
  $('b-text').onclick = () => dialog('文章から作る',
    '<p>箇条書きやメモを貼り付けると、字下げのとおりに枝分かれします。Obsidian のノートも、そのまま貼れます。</p><label>題名（中心の文字）<input name="t" maxlength="200"></label><label>文章<textarea name="x" rows="11" required placeholder="・はじめに&#10;  ・お礼&#10;  ・今日のゴール&#10;・聞くこと"></textarea></label>',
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
  // 上部の折り返しや会議リンク・声の帯の有無に、メモ欄と拡大ボタンの位置も追従する。
  new ResizeObserver(() => { $('editor').style.setProperty('--bar-height', $('mid').offsetTop + 'px'); }).observe($('mid'));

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
    setView(touch && innerWidth < 769 && doc.meeting_at && !document.body.classList.contains('talk') ? 'list' : 'map');   // 会議室の横の欄では、細くてもマップで開く
    head(); fit(true); focusEd(); switched();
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
    setBranchColors();
    const p = M.progress(doc.data);
    $('e-progress').textContent = `${p.done} / ${p.total}`;
    $('e-progress').style.setProperty('--progress', `${p.total ? p.done / p.total * 100 : 0}%`);
    $('e-progress').setAttribute('aria-label', `${p.total}項目中${p.done}項目をチェック`);
    document.querySelector('[data-act=undo]').disabled = !undo.length;
    document.querySelector('[data-act=redo]').disabled = !redo.length;
    const cnt = picking ? chosen().length : 0;
    for (const a of ['done', 'mark', 'up', 'down', 'del']) document.querySelector(`[data-act=${a}]`).disabled = picking && !cnt;
    $('t-n').textContent = `${cnt}個`;
    if (view === 'list') return drawList();
    const live = new Set();
    const vis = [];
    (function walk(n, parent, d) { vis.push([n, parent, d]); if (!n.fold) n.c.forEach(c => walk(c, n, d + 1)); })(doc.data, null, 0);
    for (const [n, , d] of vis) {
      live.add(n.id);
      let el = els.get(n.id);
      if (!el) { el = document.createElement('div'); el.dataset.id = n.id; els.set(n.id, el); world.append(el); }
      const colors = branchColors.get(n.id) || palette[0];
      if (el._colors !== colors) {
        el.style.setProperty('--branch', colors[0]); el.style.setProperty('--branch-pale', colors[1]); el._colors = colors;
      }
      const isEd = editing && editing.id === n.id;
      const cls = ['n', 'd' + Math.min(d, 2), (n.id === sel || picked().has(n.id)) && 'sel', n.done && 'done', !n.t && 'empty', n.bg && 'fill f-' + n.bg, n.fold && 'folded', isEd && 'editing', n.id === last && 'last'].filter(Boolean).join(' ');
      if (el.className !== cls) el.className = cls;
      const text = n.t || (isEd ? '\u200b' : '（文字なし）');
      const html = `<span class="tx">${n.t ? inked(n) : esc(text)}${/\n$/.test(text) ? '\u200b' : ''}</span>`
        + (n.note || n.link ? `<span class="mk">${n.note ? '<span>メモ</span>' : ''}${n.link ? `<a href="${esc(n.link)}" target="_blank" rel="noopener" title="${esc(n.link)}">リンク</a>` : ''}</span>` : '')
        + (n.c.length && d ? `<button class="fold" tabindex="-1" aria-label="${n.fold ? 'ひらく' : 'たたむ'}">${n.fold ? n.c.length : '−'}</button>` : '')
        + (ro() ? '' : `<button class="plus in${n.c.length && d ? ' far' : ''}" data-add="child" tabindex="-1" title="この中に足す" aria-label="この中に足す">＋</button>${d ? '<button class="plus prev" data-add="above" tabindex="-1" title="この上に足す" aria-label="この上に足す">＋</button><button class="plus next" data-add="sibling" tabindex="-1" title="この下に足す" aria-label="この下に足す">＋</button>' : ''}`);
      if (el._h !== html) { el.innerHTML = html; el._h = html; }
    }
    els.forEach((el, id) => { if (!live.has(id)) { el.remove(); els.delete(id); } });
    const sizes = {};
    els.forEach((el, id) => { sizes[id] = { w: el.offsetWidth, h: el.offsetHeight }; });
    ({ pos, box } = M.layout(doc.data, sizes, { gapX: 50, gapY: 16 }));
    let d = '';
    for (const [n, parent, depth] of vis) {
      const q = pos[n.id];
      els.get(n.id).style.transform = `translate(${q.x}px,${q.y}px)`;
      if (!parent) continue;
      const a = pos[parent.id];
      const x1 = a.x + a.w, y1 = a.y + (depth > 2 ? a.h - .8 : a.h / 2);
      const y2 = q.y + (depth > 1 ? q.h - .8 : q.h / 2);
      const c = branchColors.get(n.id) || palette[0];
      d += `<path style="fill:${c[0]};stroke:none" d="${branchPath(x1,y1,q.x,y2,depth === 1 ? 5 : depth === 2 ? 2.5 : 1.6,depth === 1 ? 2 : 1.6)}"/>`;
    }
    $('lines').innerHTML = d;
    placeEd();
  }
  function placeEd() {
    const q = pos[sel], f = q && find(sel);
    if (!f) return;
    ed.className = 'd' + Math.min(f.d, 2) + (editing ? ' on' : '') + (f.n.done ? ' done' : '');
    ed.style.transform = `translate(${q.x}px,${q.y}px)`;
    ed.style.width = parseFloat(getComputedStyle(els.get(sel)).width) + .05 + 'px';      // 端数を切り捨てると、最後の1文字が次の行へ落ちる
    ed.style.setProperty('--branch', (branchColors.get(sel) || palette[0])[0]);
    ed.style.setProperty('--branch-pale', (branchColors.get(sel) || palette[0])[1]);
    ed.style.height = q.h + 'px';
  }
  // リスト: 文字を押すと直せる。＋で足す。左の印をつかんで並べ替える
  let listEdit = null;   // { id, orig, isNew, back }
  function drawList() {
    const rows = [], on = new Set(picking ? chosen() : []);
    M.each(doc.data, (n, p, d) => {
      if (!p) return;
      const text = listEdit && listEdit.id === n.id
        ? `<textarea class="rt" rows="1" maxlength="${M.MAX_TEXT}" aria-label="項目の文字">${esc(n.t)}</textarea>`
        : `<span class="rt">${n.t ? inked(n) : '（文字なし）'}</span>`;
      rows.push(`<div class="row l${d}${n.done ? ' done' : ''}${on.has(n.id) ? ' on' : ''}${n.bg ? ' fill f-' + n.bg : ''}${n.id === last ? ' last' : ''}" data-id="${esc(n.id)}" data-d="${d}" style="${colorStyle(n.id)};--indent:${Math.min(d - 1, 8)}">${ro() ? '' : '<span class="grip" title="つかんで動かす" aria-hidden="true"></span>'}${picking ? `<button class="pk" aria-pressed="${on.has(n.id)}" aria-label="${esc(n.t || '（文字なし）')}を選ぶ"></button>` : ''}<input type="checkbox" ${n.done ? 'checked' : ''} ${ro() ? 'disabled' : ''} aria-label="${esc(n.t)}">${text}${n.link ? `<a href="${esc(n.link)}" target="_blank" rel="noopener">リンク</a>` : ''}${ro() && !n.note ? '' : `<button data-note>${n.note ? 'メモあり' : 'メモ'}</button>`}${ro() ? '' : `<button data-plus title="${d === 1 ? 'この中に足す' : 'この下に足す'}" aria-label="${d === 1 ? 'この中に足す' : 'この下に足す'}">＋</button>`}</div>`);
    });
    $('list').innerHTML = `<div class="li-in"><div class="li-head"><h2>${esc(doc.data.t)}</h2>${ro() || picking || !doc.data.c.length ? '' : '<button class="btn small line" data-pick>選ぶ</button>'}</div>${rows.join('')}${ro() ? '' : '<button class="btn small line" data-top>＋ 見出しを足す</button>'}</div>`;
    const ta = $('list').querySelector('textarea');
    if (ta) { grow(ta); ta.focus({ preventScroll: true }); ta.setSelectionRange(ta.value.length, ta.value.length); ta.scrollIntoView({ block: 'nearest' }); }
  }
  const grow = ta => { ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 'px'; };
  function listStart(isNew, back) {
    const { n } = find(sel);
    if (!isNew) mark();
    listEdit = { id: sel, orig: n.t, hl: n.hl, hr: n.hr, isNew, back }; drawList();
  }
  function listCommit(cancel) {
    const e = listEdit, f = find(e.id); listEdit = null;
    if (f) {
      settleText(f.n, e, f.n.t.trim(), cancel);
      if (e.isNew && !f.n.t && !f.n.c.length) { f.p.c.splice(f.i, 1); undo.pop(); sel = e.back; changed(); }
      else if (f.n.t !== e.orig || cancel || e.marked) changed();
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
    if (e.target.closest('[data-pick]')) return togglePicking();
    const plus = !ro() && (e.shiftKey || e.metaKey);
    if (picking || plus) {      // 選ぶ中は、行のどこを押しても足す・外す。⇧なら、前に押した行からここまで
      if (!id || !find(id)) return;
      if (!picking) togglePicking();
      const all = [...$('list').querySelectorAll('.row')].map(r => r.dataset.id), from = all.indexOf(pickAt), to = all.indexOf(id);
      if (e.shiftKey && from >= 0) pick([...chosen(), ...all.slice(Math.min(from, to), Math.max(from, to) + 1)]); else toggle(id);
      pickAt = id; return;
    }
    if (e.target.closest('[data-top]')) { sel = doc.data.id; return add('child'); }
    if (!id || !find(id)) return;
    sel = id;
    if (e.target.matches('input')) toggleDone();
    else if (e.target.closest('[data-note]')) openSide();
    else if (e.target.closest('[data-plus]')) add(find(id).d === 1 ? 'child' : 'sibling');
    else if (e.target.closest('.rt') && !ro()) listStart();
  };
  $('list').addEventListener('input', e => { if (listEdit && e.target.matches('textarea')) { M.setText(find(listEdit.id).n, e.target.value); grow(e.target); changed(); } });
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
    if (!find(id)) return;
    const ids = picking && chosen().includes(id) ? chosen(true) : [id], heads = ids.filter(i => find(i).d === 1).length;
    if (heads && heads < ids.length) return toast('見出しと、中の項目は、別々に動かしてください');
    grab = { id, ids, pid: e.pointerId, y: e.clientY };
  });
  function grabMove(e) {
    if (!grab || grab.pid !== e.pointerId || (!grab.on && Math.abs(e.clientY - grab.y) < 5)) return;
    grab.on = true;
    const me = find(grab.id), own = grab.ids.map(i => find(i)), L = $('list'), R = L.getBoundingClientRect();
    if (e.clientY < R.top + 50) L.scrollTop -= 12; else if (e.clientY > R.bottom - 50) L.scrollTop += 12;
    const rows = [...L.querySelectorAll('.row')];
    rows.forEach(r => { r.classList.remove('before', 'after'); r.classList.toggle('drag', own.some(f => f && find(r.dataset.id, f.n))); });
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
    if (!best || grab.ids.includes(best.id)) return;
    const t = find(best.id);
    if (me.d !== 1 && t.d === 1) best.how = 'after';            // 見出しの行の上には置かず、その中のいちばん上へ
    (best.how === 'before' ? best.first : best.last).classList.add(best.how);
    grab.drop = { id: best.id, how: me.d !== 1 && best.how === 'after' && (t.d === 1 || t.n.c.length) ? 'first' : best.how };
  }
  function grabEnd(e) {
    if (!grab || grab.pid !== e.pointerId) return;
    const g = grab; grab = null;
    if (g.drop && e.type === 'pointerup') place(g.ids, g.drop); else if (doc) draw();
  }
  addEventListener('pointermove', grabMove); addEventListener('pointerup', grabEnd); addEventListener('pointercancel', grabEnd);

  function setView(v) {
    commit(); more.clear(); setPicking(false); view = v;
    document.querySelectorAll('[data-view]').forEach(b => b.setAttribute('aria-pressed', b.dataset.view === v));
    const map = v === 'map';
    stage.hidden = $('zoom').hidden = !map; $('list').hidden = map; $('tools').hidden = !map || ro();
    draw();
  }
  document.querySelector('.seg').onclick = e => { const b = e.target.closest('[data-view]'); if (b) { setView(b.dataset.view); if (view === 'map') { fit(true); focusEd(); } } };

  // ---------- 見る位置 ----------
  const applyCam = () => { world.style.transform = `translate(${cam.x}px,${cam.y}px) scale(${cam.k})`; };
  // 道具・メモ欄と交差しない、ステージ内の安全な表示領域。
  function mapViewport() {
    const r = stage.getBoundingClientRect(), pad = innerWidth < 769 ? 16 : 36;
    let right = r.width - pad, bottom = r.height - pad, top = pad;
    for (const id of ['tools', 'zoom', 'side']) {
      const el = $(id); if (el.hidden || !el.getClientRects().length) continue;
      const q = el.getBoundingClientRect();
      if (q.bottom <= r.top || q.top >= r.bottom) continue;
      if (id === 'zoom' && innerWidth < 769) top = Math.max(top, q.bottom-r.top+pad);
      else if (id === 'side' && innerWidth >= 769) right = Math.min(right, q.left-r.left-pad);
      else bottom = Math.min(bottom, q.top-r.top-pad);
    }
    return { x: pad, y: top, w: Math.max(80,right-pad), h: Math.max(80,bottom-top) };
  }
  function fit(first) {
    if (!box || view !== 'map') return;
    const v = mapViewport(), w = box.x1-box.x0, h = box.y1-box.y0;
    let bounds = box;
    let k = Math.min(1.1, v.w/w, v.h/h);
    if (first && k < .62) {
      // 初回は中心と大項目を優先し、スマホでも枝の題名まで見せる。
      const ids = [doc.data.id, ...doc.data.c.map(n => n.id)].filter(id => pos[id]);
      bounds = { x0: Math.min(...ids.map(id => pos[id].x)), y0: Math.min(...ids.map(id => pos[id].y)), x1: Math.max(...ids.map(id => pos[id].x+pos[id].w)), y1: Math.max(...ids.map(id => pos[id].y+pos[id].h)) };
      k = Math.min(1, v.w/(bounds.x1-bounds.x0), v.h/(bounds.y1-bounds.y0));
      // 大きいマップは、読めない大きさまでは縮めず、中心を左に置いて見せる
      if (k < .6) {
        const q = pos[doc.data.id];
        cam.k = .8; cam.x = v.x - q.x*cam.k; cam.y = v.y + v.h/2 - (q.y+q.h/2)*cam.k;
        return applyCam();
      }
    }
    cam.k = Math.max(.15,k);
    cam.x = v.x + (v.w-(bounds.x1-bounds.x0)*cam.k)/2-bounds.x0*cam.k;
    cam.y = v.y + (v.h-(bounds.y1-bounds.y0)*cam.k)/2-bounds.y0*cam.k;
    applyCam();
  }
  // 自動追従：声で枝が増えたら、その枝が画面のまん中に来るように動かす。本人が画面を触った直後は待ち、手が離れてから追いつく
  const FOLLOW_KEY = 'mm:follow', HANDS_OFF = 5000;
  let follow = localStorage.getItem(FOLLOW_KEY) !== '0', last = null, handled = 0, aimTimer = 0, glideTimer = 0;
  const unglide = () => { clearTimeout(glideTimer); world.classList.remove('glide'); };
  for (const k of ['pointerdown', 'wheel']) for (const el of [stage, $('list'), $('zoom')]) el.addEventListener(k, () => { handled = Date.now(); unglide(); }, { capture: true, passive: true });
  /** いちばん新しい枝へ動かす。たたんだ中にあるときは、見えている親へ。動かす枝がなければ false */
  function aim(now) {
    clearTimeout(aimTimer);
    let f = doc && last && find(last); if (!f) return false;
    const wait = now ? 0 : gesture || grab || editing || listEdit ? 500 : handled + HANDS_OFF - Date.now();
    if (wait > 0) { aimTimer = setTimeout(() => { if (follow) aim(); }, wait); return true; }
    if (view === 'list') { const r = $('list').querySelector(`.row[data-id="${last}"]`); if (r) r.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion:reduce)').matches ? 'auto' : 'smooth' }); return true; }
    while (f.p && !pos[f.n.id]) f = find(f.p.id);
    const q = pos[f.n.id], v = mapViewport();
    if (!q || !stage.clientWidth || !stage.clientHeight) return true;      // 会議室の欄が閉じている間。開いたときに home() で合わせる
    cam.k = Math.max(cam.k, 0.75);
    cam.x = v.x + v.w / 2 - (q.x + q.w / 2) * cam.k; cam.y = v.y + v.h / 2 - (q.y + q.h / 2) * cam.k;
    unglide(); world.classList.add('glide'); glideTimer = setTimeout(unglide, 500); applyCam();
    return true;
  }
  function zoomAt(k, cx, cy) {
    k = Math.max(0.15, Math.min(2.5, k));
    cam.x = cx - (cx - cam.x) * k / cam.k; cam.y = cy - (cy - cam.y) * k / cam.k; cam.k = k; applyCam();
  }
  function reveal() {
    const q = pos[sel]; if (!q || view !== 'map') return;
    const v = mapViewport();
    const x0 = cam.x+q.x*cam.k, y0 = cam.y+q.y*cam.k, x1 = x0+q.w*cam.k, y1 = y0+q.h*cam.k;
    if (x1 > v.x+v.w) cam.x -= x1-v.x-v.w; if (x0 < v.x) cam.x += v.x-x0;
    if (y1 > v.y+v.h) cam.y -= y1-v.y-v.h; if (y0 < v.y) cam.y += v.y-y0;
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

  // ---------- まとめて選ぶ ----------
  // more は選んでいる項目の集まり（2つ以上のときだけ）。sel が別の項目へ移ったら、自動で無効になる
  const more = new Set(), NONE = new Set(); let moreSel = null;
  const picked = () => (more.size > 1 && moreSel === sel ? more : NONE);
  function pick(ids) {
    const list = [...ids].filter(id => { const f = find(id); return f && f.p; });
    more.clear(); if (list.length) { if (!list.includes(sel)) sel = list[0]; if (list.length > 1) { list.forEach(id => more.add(id)); moreSel = sel; } }
    histKey = ''; ed.value = ''; draw(); side();
  }
  /** 選んでいる項目を上から順に。top=true なら、選んだ項目の中にある項目は除く（親と一緒に動く・消えるため） */
  function chosen(top) {
    const s = picked(); if (!s.size) return find(sel).p ? [sel] : [];
    const out = []; (function w(n) { for (const c of n.c) { const hit = s.has(c.id); if (hit) out.push(c.id); if (!hit || !top) w(c); } })(doc.data); return out;
  }

  // スマホの「選ぶ」：押すと足す・外す、なぞると囲む、2本指で画面を動かす、選んだ項目の長押しでまとめて移す
  let picking = false, pickAt = null;
  function setPicking(v) {
    picking = v; $('editor').classList.toggle('picking', v);
    $('t-pick').hidden = (!touch && !v) || ro(); $('t-pick').querySelector('.tool-label').textContent = v ? '完了' : '選ぶ'; $('t-n').hidden = !v;
    pickAt = null; if (view === 'list') $('tools').hidden = !v;
    if (v) $('side').hidden = true;
  }
  function togglePicking() {
    setPicking(!picking); more.clear(); if (view === 'list') sel = doc.data.id; draw(); $('tools').scrollLeft = 0;
    if (picking) toast(view === 'list' ? '押して選ぶ・左の点々でまとめて動かす' : '押して選ぶ・なぞって囲む・2本指で動かす');
  }
  /** 1つを足す・外す */
  function toggle(id) {
    const s = new Set(chosen()); if (!find(id) || !find(id).p) return;
    if (!s.has(id)) s.add(id);
    else if (s.size > 1) { s.delete(id); if (sel === id) sel = [...s][0]; }
    else if (picking) { more.clear(); sel = doc.data.id; return draw(); }      // 0個に戻す
    pick(s);
  }

  /** 選んでいる項目を文章にする */
  const outline = () => (picked().size ? M.toOutline({ t: '', c: chosen(true).map(id => find(id).n) }).replace(/^\n/, '') : M.toOutline(find(sel).n));
  /** メニューの中の「マーカー ● ● ●」。引いてある色をもう一度押すと消える */
  function markRow(tail) {
    const row = document.createElement('div'), name = document.createElement('span'), all = chosen().map(i => find(i).n);
    row.className = 'marks'; name.textContent = 'マーカー' + (tail || ''); row.append(name);
    const one = all.length && all[0].hl && all.every(n => n.hl === all[0].hl) ? all[0].hl : '';
    swatches(row, one, all.some(n => n.hl || n.hr), k => { $('menu').hidden = true; setMark(k); focusEd(); });
    return row;
  }
  /** メニューの中の「背景 ■ ■ …」 */
  function fillRow(tail) {
    const row = document.createElement('div'), name = document.createElement('span'), all = chosen().map(i => find(i).n);
    row.className = 'marks fills'; name.textContent = '背景' + (tail || ''); row.append(name);
    const one = all.length && all[0].bg && all.every(n => n.bg === all[0].bg) ? all[0].bg : '';
    swatches(row, one, all.some(n => n.bg), k => { $('menu').hidden = true; setFill(k); focusEd(); }, false, true);
    return row;
  }
  function setFill(k) {
    const ns = chosen().map(id => find(id).n); if (ro() || !ns.length) return;
    mark(); ns.forEach(n => { if (k) n.bg = k; else delete n.bg; }); changed(); draw();
  }
  function setMark(k) {
    const ns = chosen().map(id => find(id).n); if (ro() || !ns.length) return;
    mark(); ns.forEach(n => { delete n.hr; if (k) n.hl = k; else delete n.hl; }); changed(); draw();
  }
  /** 右クリックのメニュー。まとめて選んだ項目の上なら、全部に効くものだけを出す */
  function nodeMenu(id, x, y) {
    if (!find(id)) return;
    if (!picked().has(id)) select(id);
    const many = picked().size, { n, p } = find(sel), w = !ro(), all = chosen().map(i => find(i).n), tail = many ? `（${many}個）` : '';
    const then = fn => () => { fn(); focusEd(); };
    menu({ getBoundingClientRect: () => ({ bottom: y - 4, right: x }) }, [
      w && !many && ['中に足す', () => add('child')],
      w && !many && p && ['上に足す', () => add('above')],
      w && !many && p && ['下に足す', () => add('sibling')],
      w && !many && ['文字を直す', () => startEdit()],
      !many && (w || n.note || n.link) && ['メモ・リンク', openSide],
      w && all.length && [(all.every(i => i.done) ? 'チェックを外す' : 'チェック') + tail, then(toggleDone)],
      w && all.length && markRow(tail),
      w && all.length === 1 && !many && n.t && ['一部だけに引く', startPart],
      w && all.length && fillRow(tail),
      ['コピー' + tail, then(() => navigator.clipboard.writeText(outline()).then(() => toast('文章としてコピーしました'), () => toast('コピーできませんでした')))],
      w && all.length && ['消す' + tail, then(remove), 'bad'],
    ]);
    const m = $('menu'); m.style.left = Math.max(8, Math.min(x, innerWidth - m.offsetWidth - 8)) + 'px';
  }

  // ---------- 文字の一部のマーカー ----------
  // 文字を直しているときに、なぞって選ぶと、そばに色が出る（#hlbar）
  let part = null;               // { id, s, e, box }
  /** 色のボタン（黄・ピンク・青、引いてあれば「消す」も） */
  const INKS = [['y', '黄'], ['p', 'ピンク'], ['b', '青']], FILLS = [['y', '黄'], ['o', 'オレンジ'], ['p', 'ピンク'], ['v', '紫'], ['b', '青'], ['g', '緑']];
  function swatches(row, on, any, fn, now, fill) {
    const what = fill ? '背景' : 'マーカー';
    for (const [k, label] of [...(fill ? FILLS : INKS), any && ['', '']].filter(Boolean)) {
      const b = document.createElement('button'), same = k && on === k;
      b.type = 'button'; b.className = !k ? 'none' : fill ? 'f-' + k : k; b.title = !k ? `${what}を消す` : same ? `${label}の${what}を消す` : fill ? `背景を${label}にする` : `${label}のマーカーを引く`;
      b.setAttribute('aria-label', b.title); if (k) b.setAttribute('aria-pressed', !!same);
      const go = () => fn(same ? '' : k);
      if (now) { b.onpointerdown = e => { e.preventDefault(); if (!e.button) go(); }; b.onclick = e => { if (!e.detail) go(); }; }   // 押した瞬間に引く（入力欄の選択が外れる前に）
      else b.onclick = go;
      row.append(b);
    }
  }
  function partBar() {
    const el = document.activeElement, e = editing || listEdit, f = e && find(e.id), bar = $('hlbar');
    const box = el === ed ? editing && ed : listEdit && el && el.matches('#list textarea') ? el : null;
    if (!box || !f || !f.p || ro() || box.selectionStart === box.selectionEnd) { part = null; bar.hidden = true; return; }
    const s = box.selectionStart, end = box.selectionEnd, inside = M.marksOf(f.n).filter(r => r[0] < end && r[1] > s);
    part = { id: e.id, s, e: end, box };
    bar.innerHTML = ''; swatches(bar, inside.length === 1 && inside[0][0] <= s && inside[0][1] >= end ? inside[0][2] : '', inside.length > 0, setPart, true);
    bar.hidden = false;
    const r = box.getBoundingClientRect(), h = bar.offsetHeight, w = bar.offsetWidth, up = r.top - h - 10, down = r.bottom + 10;
    bar.style.top = Math.max(8, touch ? (down + h < innerHeight - 8 ? down : up) : up > 70 ? up : down) + 'px';
    bar.style.left = Math.max(8, Math.min(r.left, innerWidth - w - 8)) + 'px';
  }
  function setPart(k) {
    const p = part, e = editing || listEdit, f = p && e && e.id === p.id && find(p.id); if (!f) return;
    M.paint(f.n, p.s, p.e, k); e.marked = true; changed(); part = null; $('hlbar').hidden = true;
    if (listEdit) return commit();                                    // リストは、直す欄を閉じると色が見える
    p.box.setSelectionRange(p.e, p.e); draw();                        // マップは、直しながら続けて引ける
  }
  function startPart() {
    commit(); if (view === 'list') listStart(); else startEdit();
    toast('引きたい文字をなぞって選ぶと、色が出ます');
  }
  document.addEventListener('selectionchange', () => { if (doc) partBar(); });
  for (const t of ['select', 'keyup', 'pointerup', 'focusout']) document.addEventListener(t, () => { if (doc) setTimeout(partBar, 0); });
  /** 項目の文字を、マーカーの色を付けた HTML にする */
  const inked = n => (n.hl ? `<span class="hl ${n.hl}">${esc(n.t)}</span>` : M.segments(n).map(([t, k]) => (k ? `<span class="hl pt ${k}">${esc(t)}</span>` : esc(t))).join(''));

  // ---------- 選ぶ・文字を直す ----------
  // 選んでいる間も透明な入力欄（#ed）に焦点を置いておく。日本語入力の1文字目から、そのまま受け取れる
  function focusEd() { if (document.body.classList.contains('talk') && !document.hasFocus()) return; if (doc && view === 'map' && !touch && !$('dlg').open) ed.focus({ preventScroll: true }); }
  function select(id, noFocus) {
    commit();
    if (!find(id)) id = doc.data.id;
    more.clear(); sel = id; histKey = ''; ed.value = ''; draw(); reveal(); side();
    if (!noFocus) focusEd();
  }
  function startEdit(typed, isNew, back) {
    if (ro() || editing) return;
    more.clear();
    const { n } = find(sel);
    if (!isNew) mark();
    editing = { id: sel, orig: n.t, hl: n.hl, hr: n.hr, isNew, back };
    if (!typed) { ed.value = n.t; ed.focus({ preventScroll: true }); ed.setSelectionRange(ed.value.length, ed.value.length); }
    draw();
  }
  /** 直した文字を決める。やめたときは、文字もマーカーも元に戻す（マーカーだけ引いたときは残す） */
  function settleText(n, e, t, cancel) {
    if (!cancel || (e.marked && t === e.orig)) return M.setText(n, t);
    n.t = e.orig; delete n.hl; delete n.hr; e.marked = false;
    if (e.hl) n.hl = e.hl; else if (e.hr) n.hr = e.hr;
  }
  function commit(cancel) {
    if (listEdit) return listCommit(cancel);
    if (!editing) return;
    const e = editing, f = find(e.id); editing = null;
    const typed = ed.value.trim();
    ed.value = '';
    if (!f) return draw();
    const old = f.n.t; settleText(f.n, e, typed, cancel); const { t } = f.n;
    if (e.isNew && !t && !f.n.c.length) { f.p.c.splice(f.i, 1); undo.pop(); sel = e.back; changed(); }
    else {
      if (!e.isNew && t === e.orig && !e.marked) undo.pop();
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
    M.setText(find(editing.id).n, ed.value); changed(); draw(); reveal();
  });
  ed.addEventListener('blur', () => { setTimeout(() => { if (editing && document.activeElement !== ed && document.hasFocus()) commit(); }, 0); });
  ed.addEventListener('copy', e => { if (!editing) { e.preventDefault(); e.clipboardData.setData('text/plain', outline()); toast('文章としてコピーしました'); } });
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
    more.clear();
    const f = find(sel), back = sel, n = M.node('');
    mark();
    if (where === 'child' || !f.p) { delete f.n.fold; f.n.c.push(n); } else f.p.c.splice(where === 'above' ? f.i : f.i + 1, 0, n);
    sel = n.id;
    if (view === 'list') return listStart(true, back);
    startEdit(false, true, back); reveal();
  }
  function remove() {
    const ids = chosen(true); if (ro() || !ids.length) return;
    const f = find(ids[0]), all = picked().size;
    mark(); ids.forEach(id => { const x = find(id); x.p.c.splice(x.i, 1); }); more.clear();
    sel = picking ? doc.data.id : (f.p.c[f.i] || f.p.c[f.i - 1] || f.p).id; changed(); draw(); if (!picking) reveal(); side();
    if (all || f.n.c.length) toast(all ? `選んだ${all}個を消しました` : '下の項目もまとめて消しました', '元に戻す', () => step(undo, redo));
  }
  function move(dir) {
    const ids = chosen(true); if (ro() || !ids.length) return;
    const { p } = find(ids[0]); if (ids.some(id => find(id).p !== p)) return toast('同じ枝の中の項目だけ、まとめて上下に動かせます');
    if (dir > 0) ids.reverse();
    if (!p.c[find(ids[0]).i + dir]) return;
    mark(); ids.forEach(id => { const f = find(id); p.c.splice(f.i, 1); p.c.splice(f.i + dir, 0, f.n); }); changed(); draw(); reveal();
  }
  /** 項目（1つの id か、id の並び）を、drop.id の 前 / 後 / 中のいちばん下 / 中のいちばん上 へ移す */
  function place(what, drop) {
    const fs = [].concat(what).map(id => find(id)); if (ro() || !fs.length || fs.some(f => !f || !f.p || find(drop.id, f.n))) return draw();
    const before = JSON.stringify(doc.data), ns = fs.map(f => f.n);
    mark(); ns.forEach(n => { const x = find(n.id); x.p.c.splice(x.i, 1); });
    const t = find(drop.id);
    if (drop.how === 'into' || drop.how === 'first') { delete t.n.fold; t.n.c[drop.how === 'first' ? 'unshift' : 'push'](...ns); }
    else t.p.c.splice(t.i + (drop.how === 'after' ? 1 : 0), 0, ...ns);
    if (JSON.stringify(doc.data) === before) undo.pop(); else changed();
    draw(); focusEd();
  }
  function toggleDone() {
    const ns = chosen().map(id => find(id).n); if (ro() || !ns.length) return;
    const off = ns.every(n => n.done);
    mark(); ns.forEach(n => { if (off) delete n.done; else n.done = true; }); changed(); draw();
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
    pick: togglePicking,
    child: () => add('child'), sibling: () => add('sibling'), edit: () => startEdit(), note: () => openSide(), done: toggleDone,
    mark: () => (chosen().length ? menu(document.querySelector('[data-act=mark]'), [markRow(picked().size ? `（${picked().size}個）` : ''), !picked().size && !picking && find(sel).n.t && ['一部だけに引く', startPart], fillRow(picked().size ? `（${picked().size}個）` : '')]) : toast('色を付ける項目を選んでください')),
    up: () => move(-1), down: () => move(1), del: remove, undo: () => step(undo, redo), redo: () => step(redo, undo),
  };
  // 押したときに入力欄の焦点を奪わない（文字を打っている途中でも続けて使える）
  $('tools').addEventListener('mousedown', e => e.preventDefault());
  $('tools').onclick = e => {
    const a = e.target.closest('[data-act]')?.dataset.act; if (!a) return;
    if (a === 'mark' && part) return toast('文字のそばに出ている色を押してください');
    if (a !== 'edit') commit();
    acts[a](); if (a !== 'note' && a !== 'mark') focusEd();
  };

  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') $('menu').hidden = true;
    if (!doc || $('dlg').open) return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') { e.preventDefault(); save(); return; }
    if (view === 'list' && picking && !e.target.closest('input,textarea')) {
      const k = e.key.toLowerCase(), fn = k === 'escape' ? togglePicking : k === 'delete' || k === 'backspace' ? remove : (e.metaKey || e.ctrlKey) && k === 'z' ? (e.shiftKey ? acts.redo : acts.undo) : null;
      if (fn) { e.preventDefault(); fn(); } return;
    }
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
    if (e.key === 'Escape' && picked().size) go(() => pick([]));
    else if (e.key === 'Enter') go(() => add('sibling'));
    else if (e.key === 'Tab' && !e.shiftKey) go(() => add('child'));
    else if (e.key === 'F2' || e.key === ' ') go(() => startEdit());
    else if (e.key === 'Delete' || e.key === 'Backspace') go(remove);
    else if (/^Arrow/.test(e.key)) go(() => nav(e.key));
  });

  // ---------- マウス・指 ----------
  const ptrs = new Map(); let gesture = null, hold;
  stage.addEventListener('pointerdown', e => {
    if (e.target === ed || e.target.closest('a')) return;
    if (e.button > 2) return;
    const mouse = e.pointerType === 'mouse', pan = mouse && (e.button > 0 || e.ctrlKey);      // 右ボタン・まん中のボタンは、画面を動かす
    if (!pan && e.target.closest('.plus')) { e.preventDefault(); return; }   // 足すのは click で（スマホのキーボードを出すため）
    const el = e.target.closest('.n');
    if (mouse || !el) e.preventDefault();
    ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (ptrs.size === 2) {
      const [a, b] = [...ptrs.values()]; clearTimeout(hold);
      if (gesture && gesture.type !== 'pan') { $('pick').hidden = $('ghost').hidden = true; clearDrop(); draw(); }      // 途中の囲み・移動は取りやめる
      gesture = { type: 'pinch', d: Math.hypot(a.x - b.x, a.y - b.y), k: cam.k, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 }; return;
    }
    if (pan) { commit(); focusEd(); gesture = { type: 'pan', menu: el && e.button !== 1 && el.dataset.id, x: e.clientX, y: e.clientY, cx: cam.x, cy: cam.y }; return; }
    if (e.target.closest('.fold')) { gesture = null; toggleFold(el.dataset.id); return; }
    const plus = mouse && (e.shiftKey || e.metaKey);
    if (el && plus) {      // ⇧・⌘ を押しながらで、1つずつ足す・外す
      gesture = null; commit(); toggle(el.dataset.id); focusEd(); return;
    }
    if ((!el && mouse) || (picking && !mouse)) {    // 何もない所からのドラッグは、囲んで選ぶ
      commit(); focusEd(); const R = stage.getBoundingClientRect();
      gesture = { type: 'box', x: e.clientX, y: e.clientY, wx: (e.clientX - R.left - cam.x) / cam.k, wy: (e.clientY - R.top - cam.y) / cam.k, base: plus || picking ? chosen() : [], ids: [], tap: picking && el && el.dataset.id };
      clearTimeout(hold);
      if (gesture.tap && gesture.base.includes(gesture.tap)) {
        const g = gesture; hold = setTimeout(() => { if (gesture !== g || g.on || !doc || !find(g.tap)) return; Object.assign(g, { type: 'node', keep: true, id: g.tap }); chosen(true).forEach(id => els.get(id)?.classList.add('drag')); navigator.vibrate?.(15); }, 350);
      }
      return;
    }
    const keep = el && mouse && picked().has(el.dataset.id);      // まとめて選んだ項目の1つをつかんだら、全部を動かす
    if (keep) { commit(); focusEd(); } else if (el) select(el.dataset.id); else { commit(); focusEd(); }
    gesture = { type: el && mouse ? 'node' : 'pan', keep, id: el && el.dataset.id, x: e.clientX, y: e.clientY, cx: cam.x, cy: cam.y };
    // 指では、少し長く押すと項目をつかめる（すぐ動かすと、画面が動く）
    clearTimeout(hold);
    if (el && e.pointerType !== 'mouse' && !ro()) {
      const g = gesture;
      hold = setTimeout(() => { const f = gesture === g && !g.on && doc && find(g.id); if (f && f.p) { g.type = 'node'; els.get(g.id)?.classList.add('drag'); navigator.vibrate?.(15); } }, 350);
    }
  });
  stage.addEventListener('contextmenu', e => { if (touch || (e.target !== ed && !e.target.closest('a'))) e.preventDefault(); });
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
      const r = stage.getBoundingClientRect(), mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      cam.x += mx - gesture.mx; cam.y += my - gesture.my; gesture.mx = mx; gesture.my = my;      // 2本指のままずらすと、画面も動く
      zoomAt(gesture.k * Math.hypot(a.x - b.x, a.y - b.y) / gesture.d, mx - r.left, my - r.top); return;
    }
    const dx = e.clientX - gesture.x, dy = e.clientY - gesture.y;
    if (!gesture.on && Math.hypot(dx, dy) < 6) return;
    gesture.on = true;
    if (gesture.type === 'pan') { stage.classList.add('pan'); cam.x = gesture.cx + dx; cam.y = gesture.cy + dy; applyCam(); return; }
    if (gesture.type === 'box') return boxMove(e);
    const f = find(gesture.id); if (ro() || !f || !f.p) return;
    const ids = gesture.ids = gesture.keep ? chosen(true) : [gesture.id], fs = ids.map(id => find(id));
    fs.forEach(x => M.each(x.n, n => els.get(n.id)?.classList.add('drag')));
    clearDrop();
    const R = stage.getBoundingClientRect(), x = e.clientX - R.left, y = e.clientY - R.top;
    if (x < 16) cam.x += 12; else if (x > R.width - 16) cam.x -= 12;
    if (y < 16) cam.y += 12; else if (y > R.height - 16) cam.y -= 12;
    applyCam();
    gesture.drop = dropAt(fs, (x - cam.x) / cam.k, (y - cam.y) / cam.k);
    if (gesture.drop) els.get(gesture.drop.id).classList.add(gesture.drop.how);
    const g = $('ghost'); g.hidden = false; g.style.transform = `translate(${x + 14}px,${y + 14}px)`;
    g.textContent = (ids.length > 1 ? `${ids.length}個の項目` : (f.n.t || '（文字なし）').slice(0, 24)) + (gesture.drop ? { before: ' → 上に入れる', after: ' → 下に入れる', into: ' → 中に入れる' }[gesture.drop.how] : '');
  });
  /** 囲んだ四角に少しでも入った項目を選ぶ（中心は選ばない） */
  function boxMove(e) {
    const g = gesture, R = stage.getBoundingClientRect(), x = e.clientX - R.left, y = e.clientY - R.top;
    if (x < 16) cam.x += 12; else if (x > R.width - 16) cam.x -= 12;
    if (y < 16) cam.y += 12; else if (y > R.height - 16) cam.y -= 12;
    applyCam();
    const wx = (x - cam.x) / cam.k, wy = (y - cam.y) / cam.k, x0 = Math.min(wx, g.wx), x1 = Math.max(wx, g.wx), y0 = Math.min(wy, g.wy), y1 = Math.max(wy, g.wy);
    g.ids = Object.keys(pos).filter(id => { const q = pos[id]; return id !== doc.data.id && q.x < x1 && q.x + q.w > x0 && q.y < y1 && q.y + q.h > y0; });
    const s = new Set([...g.base, ...g.ids]); els.forEach((el, id) => el.classList.toggle('sel', s.has(id)));
    const b = $('pick'); b.hidden = false; b.style.transform = `translate(${x0 * cam.k + cam.x}px,${y0 * cam.k + cam.y}px)`; b.style.width = (x1 - x0) * cam.k + 'px'; b.style.height = (y1 - y0) * cam.k + 'px';
  }
  /** 落とす場所。項目の上でなくても、近くの項目の上・下・中を選ぶ */
  function dropAt(fs, x, y) {
    let best = null;
    for (const id in pos) {
      if (fs.some(f => find(id, f.n))) continue;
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
    if (doc && g && g.type === 'box') {
      $('pick').hidden = true;
      if (e.type === 'pointercancel') draw(); else if (g.tap && !g.on) toggle(g.tap); else if (g.on || picked().size) pick([...g.base, ...g.ids]);
      return;
    }
    if (doc && g && g.menu && !g.on && e.type === 'pointerup') return nodeMenu(g.menu, e.clientX, e.clientY);      // 動かさずに離したら、メニュー
    if (doc && g && g.type === 'node' && !g.on) els.forEach(x => x.classList.remove('drag'));
    if (doc && g && g.keep && !g.on && !picking && e.type === 'pointerup') return select(g.id);
    if (!doc || !g || g.type !== 'node' || !g.on) return;
    clearDrop(); els.forEach(x => x.classList.remove('drag')); $('ghost').hidden = true;
    if (g.drop && e.type !== 'pointercancel') place(g.ids, g.drop); else draw();
  }
  addEventListener('pointerup', endPtr); addEventListener('pointercancel', endPtr);
  stage.addEventListener('dblclick', e => { if (!picking && e.target.closest('.n') && !e.target.closest('.fold,.plus,a')) startEdit(); });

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
      window.MindmapTalk && ['話した内容を見る', () => window.MindmapTalk.open()],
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
  const keys = () => dialog('キー操作', '<dl class="keys">' + [['Tab', '子を足す'], ['Enter', '下に足す（入力中は決定）'], ['そのまま入力', '文字を書き換える'], ['F2・空白・ダブルクリック', '続きから直す'], ['⇧Enter', '入力中に改行'], ['Delete', '消す'], ['矢印', '選ぶ項目を移る'], ['⌥↑・⌥↓', '順番を入れ替える'], ['⌘Enter', 'チェックを付ける'], ['⌘Z・⇧⌘Z', '戻す・やり直す'], ['⌘C・⌘V', '文章としてコピー・枝として貼り付け'], ['項目の＋', '右は中に、上は前に、下は次に足す'], ['ドラッグ', '順番を変える・別の枝へ移す（スマホは長押ししてから）'], ['何もない所をドラッグ', '囲んで、まとめて選ぶ'], ['⇧・⌘を押しながらクリック', '1つずつ、選ぶ項目を足す・外す'], ['スマホの「選ぶ」', '押して足す・外す、なぞって囲む、長押しでまとめて移す'], ['リストの「選ぶ」', '押して足す・外す（⇧で間をまとめて）、左の点々でまとめて動かす'], ['右クリック', 'その項目のメニューを出す'], ['右ボタンでドラッグ', '画面を動かす'], ['2本指・⌘＋スクロール', '動かす・拡大縮小']].map(([a, b]) => `<dt>${a}</dt><dd>${b}</dd>`).join('') + '</dl>');

  // ---------- 声・AI（mac.js から読み込む voice.js など）とのつなぎ目 ----------
  let onSwitch = () => {}, shown = null;
  const switched = () => { const id = doc && doc.id; if (id !== shown) { shown = id; onSwitch(); } };
  window.MindmapApp = {
    doc: () => doc, sel: () => (doc && !picking && find(sel) ? sel : null), readOnly: ro, toast, find: id => (doc && id ? find(id) : null), mark, changed, draw: () => { draw(); side(); },
    busy: () => !!(editing || listEdit || gesture || grab || $('dlg').open),
    create: () => create({ title: '無題のマップ', data: M.node('無題のマップ') }),
    title: t => { doc.data.t = t; if (doc.title === '無題のマップ') doc.title = t; head(); },
    onSwitch: fn => { onSwitch = fn; }, commit: () => commit(), fit: () => fit(), reveal: () => { if (doc && view === 'map') reveal(); }, menu, dialog,
    open: id => open(id, true), flush: async () => { if (doc) { commit(); await save(); } }, ready: null,
    setData: d => { mark(); doc.data = d; if (!find(sel)) sel = d.id; changed(); draw(); side(); },
    follow: v => { if (v !== undefined) { follow = v; localStorage.setItem(FOLLOW_KEY, v ? '1' : '0'); clearTimeout(aimTimer); if (v) aim(true); } return follow; },
    /** 追従が入なら新しい枝へ、切なら全体へ合わせる */
    home: () => { if (!(follow && aim(true))) fit(); },
    /** 枝を光らせる。voice は声で足したとき（「いま追加」の印を付け、追従が入のときだけ動かす） */
    glow: (ids, voice) => {
      if (voice) { last = ids[ids.length - 1]; draw(); }
      if (view === 'list') ids.forEach(id => { const r = $('list').querySelector(`.row[data-id="${id}"]`); if (r) { r.dataset.fresh = ''; if (!voice) r.scrollIntoView({ block: 'nearest' }); } });
      else ids.forEach(id => { const el = els.get(id); if (el) { el.dataset.fresh = ''; setTimeout(() => { delete el.dataset.fresh; }, 4000); } });
      if (voice) { if (follow) aim(); return; }
      if (view === 'list') return;
      const W = stage.clientWidth, H = stage.clientHeight, w = box.x1 - box.x0, h = box.y1 - box.y0;
      if (Math.min((W - 80) / w, (H - 130) / h) >= 0.6) return fit();
      const s = sel, x = ids.filter(id => pos[id]).pop();
      if (x) { cam.k = Math.max(cam.k, 0.7); sel = x; reveal(); sel = s; placeEd(); }
    },
  };

  // ---------- 入口 ----------
  async function route() {
    const q = new URLSearchParams(location.search);
    if (q.get('id')) return open(q.get('id'), true);
    await showHome();
    // ほかの画面から準備の窓を直接ひらく: ?new=1&template=interview&who=…&at=2027-01-08T15:00&url=…&slides=…
    if (q.get('new')) { history.replaceState(null, '', './'); meetingDialog({ pick: q.get('template'), who: q.get('who') || '', at: q.get('at') || '', meeting_url: q.get('url') || '', slides_url: q.get('slides') || '' }); }
  }
  addEventListener('popstate', async () => { if (doc) { commit(); if (!blocked) await save(); } route(); });
  window.MindmapApp.ready = route();
})();
