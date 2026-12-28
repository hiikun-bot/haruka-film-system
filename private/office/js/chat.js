/* チャットと在室とお知らせ：HFS の中（/office/）で開いたときだけ動く。保存先は HFS（/api/haruka/office） */
(() => {
  if (!window.HFS_OFFICE || !window.__office) return;
  const $ = s => document.querySelector(s), O = window.__office, box = $('#chat'), log = $('#ch-log'), input = $('#ch-in');
  let me, people = new Map(), unread = {}, on = new Set(), last, peer = null, key = '', entered = '', busy = false, shown = [], seq = 0, bg = 0, off = [], boss = false, stale = false; // peer: null=相手の一覧 / 'all' / 相手の id
  const api = async (path, body) => {
    const r = await fetch('/api/haruka/office' + path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : undefined);
    const d = await r.json().catch(() => ({})); if (!r.ok) throw Object.assign(new Error(d.error || '通信に失敗しました'), { status: r.status }); return d;
  };
  const san = n => /(さん|ちゃん|くん)$/.test(n) ? n : n + 'さん', nameOf = id => people.get(id)?.name ?? 'メンバー';
  const el = (t, c, s) => { const e = document.createElement(t); if (c) e.className = c; if (s != null) e.textContent = s; return e; };
  const when = s => { const o = { timeZone: 'Asia/Tokyo' }, d = new Date(s), day = x => x.toLocaleDateString('ja-JP', { ...o, month: 'numeric', day: 'numeric' }), h = d.toLocaleTimeString('ja-JP', { ...o, hour: '2-digit', minute: '2-digit' }); return day(d) === day(new Date()) ? h : `${day(d)} ${h}`; };

  function badges() {
    const all = unread.all || 0, dm = Object.entries(unread).reduce((a, [k, v]) => k === 'all' ? a : a + v, 0), put = (e, n) => { e.hidden = !n; e.textContent = n > 99 ? '99+' : n; };
    put($('#chat-n'), all + dm); put($('#ch-all em'), all); put($('#ch-dm em'), dm);
  }
  function drawPeople() {
    const sorted = [...people.values()].filter(p => p.id !== me).sort((a, b) => (unread[b.id] || 0) - (unread[a.id] || 0) || on.has(b.id) - on.has(a.id) || a.name.localeCompare(b.name, 'ja'));
    $('#ch-people').replaceChildren(...sorted.map(p => {
      const li = el('li'), b = el('button'), i = el('img'); i.alt = ''; i.src = `img/${/^\d\d$/.test(p.char) ? p.char : '26'}.png`; if (!p.char) i.style.visibility = 'hidden';
      b.append(i, el('b', '', san(p.name))); if (on.has(p.id)) b.append(el('small', '', 'オフィスにいます')); if (unread[p.id]) b.append(el('em', '', unread[p.id])); b.onclick = () => open(p.id); li.append(b); return li;
    }));
  }
  const line = m => { const d = el('div', 'msg' + (m.sender_id === me ? ' mine' : '')); d.append(el('small', '', (m.sender_id === me ? '' : san(nameOf(m.sender_id)) + '　') + when(m.created_at) + ({ ask: '　質問', thanks: '　お礼' }[m.kind] ?? '')), el('p', '', m.body)); return d; };
  function read() {
    const id = shown.at(-1)?.id; if (!peer || !id || box.hidden || document.hidden || !unread[peer]) return;
    delete unread[peer]; badges(); api('/read', { peer, id }).catch(() => { /* 次に開いたときに付け直す */ });
  }
  function drawLog(more) {
    const top = more ? [el('button', 'more', '前のメッセージを見る')] : []; if (more) top[0].onclick = () => load(shown[0].id);
    log.replaceChildren(...top, ...(shown.length ? shown.map(line) : [el('p', '', peer === 'all' ? 'まだメッセージはありません。最初のひとことをどうぞ！' : `${san(nameOf(peer))}に、最初のメッセージを送ってみましょう！`)]));
  }
  async function load(before) {
    const n = ++seq, h = log.scrollHeight;
    try {
      const d = await api(`/messages?peer=${peer}${before ? `&before=${before}` : ''}`); if (n !== seq) return;
      const newer = before ? shown : shown.filter(m => !d.messages.some(x => x.id === m.id)); shown = [...d.messages, ...newer].sort((a, b) => a.id - b.id);
      drawLog(d.more); log.scrollTop = before ? log.scrollHeight - h : log.scrollHeight; read();
    } catch (e) { if (n === seq) log.replaceChildren(el('p', '', e.message)); }
  }
  function open(p) {
    if (!me) { O.toast('チャットを準備しています'); return; }
    const list = p === null; if (!list && p !== 'all' && !people.has(p)) p = 'all';
    $('#list-x').click(); box.hidden = false; $('#chat-btn').setAttribute('aria-expanded', true); if (p !== peer) input.value = ''; peer = p; shown = []; seq++;
    $('#ch-all').setAttribute('aria-pressed', p === 'all'); $('#ch-dm').setAttribute('aria-pressed', p !== 'all');
    $('#ch-title').textContent = list ? 'だれと話す？' : p === 'all' ? '全体チャット' : san(nameOf(p));
    $('#ch-note').textContent = list ? '相手を選んでください。' : p === 'all' ? 'メンバー全員が読めます。' : 'ふたりだけのチャットです。ほかの人の画面には出ません。';
    $('#ch-people').hidden = !list; log.hidden = $('#ch-form').hidden = list; input.placeholder = p === 'all' ? 'みんなに話しかける' : 'メッセージを書く';
    if (list) drawPeople(); else { log.replaceChildren(el('p', '', '読み込んでいます')); load(); if (matchMedia('(pointer:fine)').matches) input.focus(); } grow(); pushUi(); window.officePlay?.peer(p);
  }
  const close = () => { box.hidden = true; $('#chat-btn').setAttribute('aria-expanded', false); };
  $('#chat-btn').onclick = () => { if (!box.hidden) return close(); const dm = Object.keys(unread).filter(k => k !== 'all'); open(dm.length === 1 && !unread.all ? dm[0] : dm.length && !unread.all ? null : 'all'); };
  $('#ch-x').onclick = close; $('#ch-all').onclick = () => open('all'); $('#ch-dm').onclick = () => open(null);
  $('#who-btn').addEventListener('click', () => { if (!$('#list').hidden) close(); });
  addEventListener('keydown', e => { if (e.key === 'Escape' && !e.isComposing) close(); });
  const grow = () => { input.style.height = 'auto'; input.style.height = Math.min(130, input.scrollHeight + 4) + 'px'; }; input.oninput = grow;
  // PC は Enter で送る（変換の確定では送らない・Shift+Enter は改行）。スマホは「送る」ボタン
  input.onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229 && matchMedia('(pointer:fine)').matches) { e.preventDefault(); $('#ch-form').requestSubmit(); } };
  $('#ch-form').onsubmit = async e => {
    e.preventDefault(); const body = input.value.trim(), to = peer; if (!body || busy || !to) return; busy = $('#ch-send').disabled = true;
    try { const { message } = await api('/messages', { to: to === 'all' ? null : to, body, kind: window.officePlay?.kind() }); if (peer === to) { input.value = ''; grow(); } take([message]); if (peer === to) log.scrollTop = log.scrollHeight; window.officePlay?.sent(to); }
    catch (x) { O.toast(x.message); } finally { busy = $('#ch-send').disabled = false; }
  };

  const seen = new Set();
  function take(rows) {
    for (const m of rows) {
      if (seen.has(m.id)) continue; seen.add(m.id); const mine = m.sender_id === me, p = !m.recipient_id ? 'all' : mine ? m.recipient_id : m.sender_id, here = !box.hidden && peer === p, bar = m.recipient_id && !here && !!window.officeTalk?.take(p, m);
      if (!m.recipient_id) O.say(mine ? null : m.sender_id, m.body); if (!mine && bar) api('/read', { peer: p, id: m.id }).catch(() => { /* 次に開いたときに付け直す */ }); else if (!mine) unread[p] = (unread[p] || 0) + 1;
      if (here && !shown.some(x => x.id === m.id)) { const end = log.scrollHeight - log.scrollTop - log.clientHeight < 80; if (!shown.length) log.replaceChildren(); shown.push(m); log.append(line(m)); if (end) log.scrollTop = log.scrollHeight; read(); }
      else if (!here && !mine && !bar && !O.hush()) O.toast(m.recipient_id ? `${san(nameOf(m.sender_id))}からメッセージが届きました` : `${san(nameOf(m.sender_id))}が全体チャットに書きました`);
    }
    badges(); if (!box.hidden && peer === null) drawPeople();
  }
  /* 入り方：はじめて入る前に1回だけ聞く。選ぶまでは /enter を送らない（＝だれにも知らせない）。Esc で閉じたら「そっと入る」にする */
  const ed = $('#dl-enter'); let asked = false;
  const how = () => { try { return !!localStorage.getItem('hvo-enter'); } catch { return asked; } };
  function choose(quiet) {
    asked = true; try { localStorage.setItem('hvo-enter', '1'); } catch { /* 覚えられなければ、次も聞く */ }
    if (quiet !== (flag === 'quiet')) { flag = quiet ? 'quiet' : 'open'; try { localStorage.setItem('hvo-flag', flag); } catch { /* 覚えられなくても動く */ } O.setHush(quiet); drawFlag(); }
    ed.close(); O.toast(quiet ? '🌙 そっと入りました。だれにも知らせていません' : 'オフィスに入りました！'); sync().catch(() => { /* 次の回に入る */ });
  }
  $('#en-tell').onclick = () => choose(false); $('#en-quiet').onclick = () => choose(true); ed.addEventListener('cancel', e => { e.preventDefault(); choose(true); });
  let synced = false;
  async function sync() {
    if (document.hidden && entered) { if (Date.now() - bg > 25000) { bg = Date.now(); await api('/sync', { ...O.state(), st: flag, after: last, bg: true }).then(d => window.officeTap?.sync(d)); } return; } // 別のタブを見ているあいだも、席に残る
    if (document.hidden || O.picking()) return; if (!entered && !asked && !how()) { if (!ed.open) ed.showModal(); return; } bg = 0;
    const s = { ...O.state(), st: flag }, sentAt = Date.now(); const look = s.char + s.code; if (entered !== look) { await api('/enter', s); entered = look; } // キャラを変えたときも、その場で覚えておく（お知らせは1日1回のまま）
    const d = await api('/sync', { ...s, after: last }); last = Math.max(last, d.last); const was = [...on].sort().join(); on = new Set(d.online.map(x => x.id));
    O.setGuests(d.online.filter(x => people.has(x.id)).map(x => ({ ...x, name: nameOf(x.id), lv: window.officePlay?.level(x.id) }))); if (d.closed && d.closed.join() !== off.join()) stale = true; window.officeTalk?.sync(d, sentAt); synced = true; take(d.messages); window.officePlay?.calls(d.calls ?? []); window.officeTap?.sync(d); if (!box.hidden && peer === null && was !== [...on].sort().join()) drawPeople();
  }
  /* 声のかけられ方：会議もOK／チャットだけOK／作業中。作業中は席にすわり、話しかけられても画面は開かず、お知らせも出さない（未読の数だけ増える） */
  const FLAGS = { open: ['📞', '会議もOK', 'チャットも、会議のおさそいも受け取ります'], chat: ['💬', 'チャットだけOK', '会議には呼ばれません。気軽なチャットは受け取ります'], quiet: ['🌙', 'そっといる', '来たことをスマホへ知らせません。会議には呼ばれず、話しかけられても画面は開きません'], work: ['🎧', '作業中', '会議には呼ばれません。話しかけられても画面は開かず、あとで読めます'], rest: ['💤', '離席中', 'キャラがその場で、すやすや眠ります。会議には呼ばれません。動くと、目をさまします'] };
  const fb = $('#flag-btn'), fl = $('#flags'), kept = () => { try { const k = localStorage.getItem('hvo-flag'); return ['chat', 'quiet'].includes(k) ? k : 'open'; } catch { return 'open'; } }; let flag = kept(); O.setHush(flag === 'quiet');
  const showFlags = v => { fl.hidden = !v; document.body.classList.toggle('flagging', v); fb.setAttribute('aria-expanded', v); };
  function drawFlag() { fb.replaceChildren(FLAGS[flag][0], el('span', '', ' ' + FLAGS[flag][1])); fb.setAttribute('aria-label', `いまは「${FLAGS[flag][1]}」。押すと変えられます`); for (const b of fl.children) b.setAttribute('aria-pressed', b.dataset.k === flag); }
  function setFlag(k) { // 「作業中」は、つけっぱなしを防ぐため、次に開いたときには残さない
    showFlags(false); if (k === flag) return; const was = flag; flag = k; if (k !== 'work' && k !== 'rest') try { localStorage.setItem('hvo-flag', k); } catch { /* 覚えられなくても動く */ }
    O.setHush(k === 'quiet' || k === 'rest'); if (k === 'work' || k === 'quiet' || k === 'rest') window.officeTalk?.close(); if (k === 'work' || was === 'work') O.setWorking(k === 'work'); O.setNap(k === 'rest'); $('#wake').hidden = k !== 'rest'; drawFlag(); O.toast(`「${FLAGS[k][1]}」にしました`); sync().catch(() => { /* 次の回に伝わる */ });
  }
  const wake = () => { if (flag === 'rest') { setFlag(kept()); O.toast('☀️ おかえりなさい！ 目をさましました'); } }; $('#wake').onclick = wake; $('#ch-form').addEventListener('submit', wake); // 眠る前の「作業中」には、もどさない
  fl.append(...Object.entries(FLAGS).map(([k, [i, t, d]]) => { const b = el('button', '', `${i} ${t}`); b.type = 'button'; b.dataset.k = k; b.append(el('small', '', d)); b.onclick = () => setFlag(k); return b; }));
  fb.hidden = false; fb.onclick = () => showFlags(fl.hidden); addEventListener('keydown', e => { if (e.key === 'Escape') showFlags(false); }); $('#view').addEventListener('pointerdown', () => showFlags(false)); drawFlag();
  // 機能がひらいた・閉じたときは、手があいたところで読み込み直す（話している途中・書いている途中には、しない）
  setInterval(() => { if (!stale || document.hidden || O.picking() || O.talking() || flag === 'work' || flag === 'rest' || document.querySelector('dialog[open]') || ['#chat', '#tb', '#ring', '#kn', '#list', '#guide', '#tr-up'].some(s => !$(s).hidden)) return; stale = false; O.toast('オフィスの機能が変わりました。読み込み直します'); setTimeout(O.restart, 1800); }, 1000);
  let fails = 0; const loop = async () => { try { await sync(); fails = 0; } catch (e) { fails++; if (e.status === 401) { O.setGuests([]); O.toast('ログインが切れました。開き直してください'); return; } if (fails === 3) O.toast('通信が切れています。つなぎ直しています'); } setTimeout(loop, !fails && window.officeTalk?.busy() ? 1200 : Math.min(30000, 3000 * 2 ** Math.min(fails, 4))); };
  addEventListener('pagehide', () => { if (entered) navigator.sendBeacon('/api/haruka/office/leave', new Blob(['{}'], { type: 'application/json' })); });
  document.addEventListener('visibilitychange', read);

  /* ---- お知らせ：この端末で受け取る／やめる ---- */
  const can = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window, ios = /iPhone|iPad/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const reg = () => navigator.serviceWorker.register('/service-worker.js').then(() => navigator.serviceWorker.ready);
  const bytes = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
  async function pushUi() {
    const t = $('#ch-push-t'), b = $('#ch-push-b'); b.hidden = false;
    if (!can) { b.hidden = true; t.textContent = ios ? 'iPhoneでお知らせを受け取るには、Safariの共有ボタンから「ホーム画面に追加」して、そのアイコンから開いてください。' : 'このブラウザは、お知らせに対応していません。'; return; }
    if (Notification.permission === 'denied') { b.hidden = true; t.textContent = 'お知らせが止められています。端末の設定で、このサイトの通知を許可してください。'; return; }
    const s = await (await navigator.serviceWorker.getRegistration('/'))?.pushManager.getSubscription(); b.dataset.on = s ? 1 : '';
    t.textContent = s ? 'この端末にお知らせが届きます。' : 'だれかが来たときや、メッセージが届いたときに知らせます。'; b.textContent = s ? 'お知らせを止める' : 'お知らせを受け取る';
  }
  $('#ch-push-b').onclick = async () => {
    const b = $('#ch-push-b'); b.disabled = true;
    try {
      if (b.dataset.on) { const s = await (await reg()).pushManager.getSubscription(); if (s) { await api('/push/off', { endpoint: s.endpoint }); await s.unsubscribe(); } O.toast('お知らせを止めました'); }
      else if (await Notification.requestPermission() === 'granted') { const s = await (await reg()).pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(key) }); try { await api('/push', s.toJSON()); } catch (e) { await s.unsubscribe(); throw e; } O.toast('この端末にお知らせが届くようになりました'); }
    } catch (e) { O.toast(e.status ? e.message : 'お知らせを設定できませんでした'); } finally { b.disabled = false; pushUi(); }
  };
  if ('serviceWorker' in navigator) navigator.serviceWorker.addEventListener('message', e => { if (e.data?.type === 'office-chat' && e.data.peer) open(e.data.peer); });

  window.officeChat = { wake: () => wake(), entered: () => synced, // みんなの居場所と、鍵のかかった部屋が分かってから true
     has: k => !off.includes(k), boss: () => boss, open, close, api, san, nameOf, sync, mark: id => seen.add(id), read: (p, id) => { if (!unread[p]) return; delete unread[p]; badges(); api('/read', { peer: p, id }).catch(() => { /* 次に開いたときに付け直す */ }); }, write: s => { input.value = s; grow(); input.focus(); }, me: () => me, people: () => [...people.values()], isOn: id => on.has(id) };
  /* 選ぶ画面：だれがどのキャラか（開くたびに新しくする）と、「ひーくんにお願い」 */
  let helper = null; const roster = d => O.setUsers(d.members.filter(m => m.char).map(m => ({ name: m.name, char: m.char, code: m.code, me: m.id === d.me })));
  O.onPick = () => { $('#p-ask').hidden = !helper; if (helper) $('#p-ask').textContent = `💬 ${san(helper.name)}にお願いする`; if (me) api('/state').then(roster).catch(() => { /* 前の一覧のまま使える */ }); };
  const askDlg = $('#dl-wish'); $('#p-ask').onclick = () => { $('#wi-t').textContent = `${san(helper.name)}に、キャラをお願いする`; $('#wi-err').textContent = ''; if (!$('#wi-in').value && !$('#make').hidden) $('#wi-in').value = $('#m-animal').value; askDlg.showModal(); $('#wi-in').focus(); };
  askDlg.querySelector('[data-close]').onclick = () => askDlg.close();
  askDlg.querySelector('form').onsubmit = async e => { e.preventDefault(); const s = $('#wi-in').value.trim(), go = $('#wi-go'); if (!s || go.disabled) return; go.disabled = true; try { await api('/messages', { to: helper.id, body: `🎨 キャラのお願い\n${s}` }); $('#wi-in').value = ''; askDlg.close(); O.toast(`${san(helper.name)}に届けました。できるまでは、好きなキャラで入ってください`); } catch (x) { $('#wi-err').textContent = x.message; } go.disabled = false; };
  api('/state').then(d => {
    off = d.closed ?? []; boss = !!d.boss; me = d.me; last = d.last; unread = d.unread; key = d.push_key; people = new Map(d.members.map(m => [m.id, m])); $('#chat-btn').hidden = false; badges(); window.officePlay?.init(d); window.officeTalk?.init(d.talk); roster(d); helper = d.helper; O.keep({ id: me, ...people.get(me) }); loop();
    const q = new URLSearchParams(location.search).get('chat'); if (q) { history.replaceState(null, '', location.pathname); open(q); }
    // 前に許可した端末は、ログインした人に付け直しておく（人が入れかわったとき、別の人あてのお知らせを出さない）
    if (can && Notification.permission === 'granted') navigator.serviceWorker.getRegistration('/').then(r => r?.pushManager.getSubscription()).then(s => s && api('/push', s.toJSON())).catch(() => {});
  }).catch(e => { O.keep({ id: 'offline' }); if (e.status !== 503) O.toast('チャットを読み込めませんでした。開き直してください'); });
})();
