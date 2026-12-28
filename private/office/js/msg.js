/* チャットのリアクションと画像：HFS の中（/office/）だけ（ADR 082）。返事を書かなくても、押すだけで返せる。
   画像は送る前に小さくする。個別チャットの画像は、当人ふたりだけが見られる（サーバーで確かめる） */
(() => {
  const Q = window.officeChat, O = window.__office; if (!Q || !O) return;
  const $ = s => document.querySelector(s), el = (t, c, s) => { const e = document.createElement(t); if (c) e.className = c; if (s != null) e.textContent = s; return e; };
  let kinds = [], open = null; const told = new Set(), now = new Map(), icon = t => kinds.find(k => k.type === t)?.emoji ?? '', name = id => id === Q.me() ? 'あなた' : Q.san(Q.nameOf(id));
  const ONLY = '🖼 画像を送りました', MAX = 4;

  /* ---- リアクション ---- */
  function row(m) {
    const box = el('div', 're'); box.dataset.id = m.id; const list = m.reacts ?? [];
    for (const r of list) { const b = el('button', '', `${icon(r.type)} ${r.users.length}`), who = r.users.map(name).join('、'); b.type = 'button'; b.dataset.t = r.type; b.setAttribute('aria-pressed', r.users.includes(Q.me())); b.title = who; b.setAttribute('aria-label', `${kinds.find(k => k.type === r.type)?.label ?? ''} ${r.users.length}人（${who}）`); b.onclick = () => press(m, r.type); box.append(b); }
    const add = el('button', 'add', '☺＋'); add.type = 'button'; add.setAttribute('aria-label', 'リアクションをつける'); add.setAttribute('aria-expanded', open === m.id); add.onclick = () => { open = open === m.id ? null : m.id; repaint(); box.isConnected || $(`.re[data-id="${m.id}"] .add`)?.focus(); }; box.append(add);
    if (open === m.id) { const p = el('div', 'pick'); for (const k of kinds) { const b = el('button', '', k.emoji); b.type = 'button'; b.title = k.label; b.setAttribute('aria-label', k.label); b.onclick = () => press(m, k.type); p.append(b); } box.append(p); }
    now.set(m.id, m); return box;
  }
  function repaint(ids = [...now.keys()]) { for (const id of ids) { const old = $(`.re[data-id="${id}"]`); if (old) old.replaceWith(row(now.get(id))); } $('.re .pick')?.scrollIntoView({ block: 'nearest' }); }
  const busy = new Set();
  async function press(m, type) { // 先に画面だけ変え、だめなら元へもどす
    if (busy.has(m.id)) return; busy.add(m.id); const was = m.reacts ?? [], me = Q.me(), had = was.find(r => r.type === type)?.users.includes(me); open = null;
    m.reacts = had ? was.map(r => r.type === type ? { ...r, users: r.users.filter(u => u !== me) } : r).filter(r => r.users.length) : was.some(r => r.type === type) ? was.map(r => r.type === type ? { ...r, users: [...r.users, me] } : r) : [...was, { type, users: [me] }]; repaint([m.id]);
    try { m.reacts = (await Q.api(`/messages/${m.id}/react`, { type })).list; } catch (e) { m.reacts = was; O.toast(e.message); } busy.delete(m.id); repaint([m.id]);
  }
  document.addEventListener('pointerdown', e => { if (open && !e.target.closest('.re')) { open = null; repaint(); } });
  function sync(rows) { // ほかの人が押した分。自分のメッセージに付いたときだけ、ひとこと知らせる
    for (const r of rows ?? []) { const k = `${r.id}:${r.by}:${r.at}`; if (told.has(k)) continue; told.add(k); const m = now.get(r.id); if (m && !busy.has(r.id)) { m.reacts = r.list; repaint([r.id]); } if (r.on && r.by !== Q.me() && r.author === Q.me() && !O.hush()) O.toast(`${icon(r.type)} ${name(r.by)}が、あなたのメッセージに`); }
  }

  /* ---- 本文と画像 ---- */
  function text(p, s) { // URL は押せるようにする（http と https だけ）
    let at = 0; for (const x of s.matchAll(/https?:\/\/[^\s<>"'「」（）、。]+/g)) { p.append(s.slice(at, x.index)); const a = el('a', '', x[0]); a.href = x[0]; a.target = '_blank'; a.rel = 'noopener noreferrer'; p.append(a); at = x.index + x[0].length; } p.append(s.slice(at)); return p;
  }
  function body(m) {
    const out = []; if (m.img) { const [w, h] = m.img.split('x').map(Number), b = el('button', 'pic'), i = el('img'); b.type = 'button'; b.setAttribute('aria-label', '画像を大きく見る'); i.alt = '送られた画像'; i.loading = 'lazy'; i.width = w; i.height = h; b.style.aspectRatio = `${w} / ${Math.min(h, w * 1.6)}`; const src = `/api/haruka/office/messages/${m.id}/image`; let n = 0; i.onerror = () => { if (n++ < 2) setTimeout(() => { i.src = `${src}?r=${n}`; }, 900 * n); else b.replaceChildren('画像を読み込めませんでした'); }; i.src = src; b.onclick = () => { $('#im-big').src = i.src; $('#dl-image').showModal(); }; b.append(i); out.push(b); }
    if (!m.img || m.body !== ONLY) out.push(text(el('p'), m.body)); return out;
  }
  $('#dl-image').onclick = () => $('#dl-image').close();

  /* ---- 送る前の画像：貼り付け・ドラッグ・選ぶ ---- */
  let wait = []; const tray = $('#ch-tray'), file = $('#ch-file'), box = $('#chat');
  function draw() { tray.hidden = !wait.length; tray.replaceChildren(...wait.map((w, n) => { const d = el('div'), i = el('img'), x = el('button', '', '×'); i.src = w.data; i.alt = `送る画像 ${n + 1}`; x.type = 'button'; x.setAttribute('aria-label', `画像 ${n + 1} をやめる`); x.onclick = () => { wait.splice(n, 1); draw(); }; d.append(i, x); return d; })); }
  async function shrink(f) { // 長い辺を 1920 までにして、軽い形式にする
    const url = URL.createObjectURL(f);
    try {
      const i = new Image(); i.src = url; await i.decode(); const k = Math.min(1, 1920 / Math.max(i.naturalWidth, i.naturalHeight)), c = document.createElement('canvas'); c.width = Math.max(1, Math.round(i.naturalWidth * k)); c.height = Math.max(1, Math.round(i.naturalHeight * k));
      const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(i, 0, 0, c.width, c.height); let data = c.toDataURL('image/webp', .86); if (!data.startsWith('data:image/webp')) data = c.toDataURL('image/jpeg', .86); return { data, w: c.width, h: c.height };
    } finally { URL.revokeObjectURL(url); }
  }
  async function add(files) {
    const l = [...files].filter(f => f.type.startsWith('image/')); if (!l.length) return false; if ($('#ch-form').hidden) { O.toast('先に、送る相手を選んでください'); return true; }
    for (const f of l) { if (wait.length >= MAX) { O.toast(`画像は、一度に${MAX}枚までです`); break; } try { wait.push(await shrink(f)); draw(); } catch { O.toast('この画像は読み込めませんでした'); } } $('#ch-in').focus(); return true;
  }
  $('#ch-in').addEventListener('paste', e => { const f = [...e.clipboardData?.files ?? []]; if (f.some(x => x.type.startsWith('image/'))) { e.preventDefault(); add(f); } });
  $('#ch-clip').onclick = () => file.click(); file.onchange = () => { add(file.files); file.value = ''; };
  const drag = e => [...e.dataTransfer?.types ?? []].includes('Files'); box.addEventListener('dragover', e => { if (drag(e)) { e.preventDefault(); box.classList.add('drop'); } }); box.addEventListener('dragleave', e => { if (!box.contains(e.relatedTarget)) box.classList.remove('drop'); }); box.addEventListener('drop', e => { if (!drag(e)) return; e.preventDefault(); box.classList.remove('drop'); add(e.dataTransfer.files); });

  window.officeMsg = { init: d => { kinds = d.reactions ?? []; }, body, row, sync, waiting: () => wait.length, shift: () => { const w = wait.shift(); draw(); return w; }, unshift: w => { wait.unshift(w); draw(); }, clear: () => { wait = []; draw(); }, fresh: () => { now.clear(); open = null; } };
})();
