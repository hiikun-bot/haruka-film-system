/* 話して作る：マイクの声を区切り、文字にして、枝を足す。画面の本体は app.js（window.MindmapApp でつながる） */
(function () {
  'use strict';
  const Mac = window.MindmapMac, App = window.MindmapApp, M = window.MindmapCore, $ = id => document.getElementById(id);
  const { RATE, FRAME, Ear, isEcho, alike } = window.MindmapEar;
  const WAIT = 7000, ENOUGH = 80;       // 会話は、7秒か80文字ぶんたまってから、まとめて枝にする

  const NOLINK = Mac.NOLINK;
  let on = null;                  // { ctx, streams, mode: solo / online / room, me, them }
  let due = 0, dueTimer;
  let talk = null;                // HARUKA TALK の会議から発言が届く形のとき { on, pause }
  let hearing = Promise.resolve(), inEar = 0;
  let fresh = [], before = [], thinking = false, skip = false, fails = 0, gen = 0;
  const mine = new Map();         // 声で足した枝の id → 足したときの文字（本人が直したら、もう触らない）
  let aside = false;              // AIへの相談を入力している間。その声は枝にしない
  let batches = [];               // 取り消し用。1回に足した id のまとまり

  // ---------- 状態の表示 ----------
  function show() {
    document.body.classList.toggle('not-solo', !!talk || !!(on && on.mode !== 'solo'));      // 相手がいるときは、相談の欄を出さない
    if (talk) return showTalk();
    const live = !!on, s = !live ? '' : aside && on.mode === 'solo' ? '相談の入力中（枝にしません）' : tidying ? '聞いています（枝は整理のあと）' : thinking ? '枝を考えています' : inEar ? '文字にしています' : '聞いています';
    $('v-bar').hidden = !live && !fresh.length && !thinking && !inEar;
    $('v-state').textContent = live ? s : (inEar || thinking || fresh.length ? '残りをまとめています' : '');
    $('v-undo').disabled = !batches.length && !fresh.length && !(thinking && !skip);
    $('v-btn').classList.toggle('on', live); $('v-btn').querySelector('span').textContent = live ? '止める' : '話して作る';
    $('v-btn').setAttribute('aria-pressed', live);
  }
  function showTalk() {
    $('v-bar').hidden = false; $('v-btn').hidden = true;
    $('v-state').textContent = thinking && !tidying ? '枝を考えています' : talk.on ? '会議を聞いています' : fresh.length ? '残りをまとめています' : '文字起こしは止まっています';
    $('v-undo').disabled = !batches.length && !fresh.length && !(thinking && !skip);
  }
  const say = t => { $('v-text').textContent = t; };

  // ---------- マイク・相手の声 ----------
  const NOTE = '<p>始める前に、相手に「話した内容をAIでまとめてもいいですか？」と、ひとこと断ってください。</p>';
  const phone = matchMedia('(pointer:coarse)').matches;      // スマホ・タブレット
  function choose() {
    if (phone) return App.menu($('v-btn'), [['ひとりで話す', () => start('solo')], ['対面（このスマホで全員の声）', () => App.dialog('対面の打ち合わせ', NOTE + '<p>スマホを、みんなの声が届く真ん中あたりに置いてください。だれの発言かは区別しません。</p><p class="hint">画面を消したり、ほかのアプリへ移ったりすると止まります。</p>', '始める', () => { start('room'); })]]);
    App.menu($('v-btn'), [
      ['ひとりで話す', () => start('solo')],
      ['オンラインの1to1・会議', () => App.dialog('オンラインの1to1・会議', NOTE + '<p>「始める」を押すと、共有の窓が出ます。</p><ol class="how"><li>「画面全体」を選ぶ</li><li>「システムの音声も共有」を入れる</li><li>「共有」を押す</li></ol><p class="hint">使うのは音だけです。画面は見ませんし、相手にも共有されません。ブラウザの会議なら、その「タブ」を選んで「タブの音声も共有」でも使えます。</p>', '始める', () => { start('online'); })],
      ['対面（マイク1つで全員の声）', () => App.dialog('対面の打ち合わせ', NOTE + '<p>Macを、みんなの声が届く真ん中あたりに置いてください。だれの発言かは区別しません。</p>', '始める', () => { start('room'); })],
    ]);
  }
  const quit = s => s && s.getTracks().forEach(t => { t.onended = null; t.stop(); });
  let starting = false;
  async function start(kind) {
    if (on || starting || !App.doc()) return;
    if (App.readOnly()) return App.toast('見るだけのマップには足せません');
    starting = true;
    const docId = App.doc().id; let screen = null, mic = null, ctx = null;
    try {
      // 話しはじめる前に、聞き取りとAIを起こしておく
      const ready = post('/voice/ready', '', 'text/plain'); ready.catch(e => { if (e.status === 503) { stop(); App.toast(e.message); } });
      if (kind === 'online') {
        try { screen = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { max: 1 }, width: { max: 320 } }, audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, suppressLocalAudioPlayback: false }, systemAudio: 'include', monitorTypeSurfaces: 'include' }); }
        catch (e) { return App.toast(e.name === 'NotAllowedError' ? '相手の声を拾えませんでした。共有をやめたか、Macの設定でChromeの「画面収録とシステムオーディオ録音」が切れています' : '相手の声を拾えませんでした'); }
        if (!screen.getAudioTracks().length) { quit(screen); return App.toast('音声が入っていません。もう一度押して、共有の窓で「音声も共有」を入れてください'); }
      }
      try { mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: kind !== 'room', noiseSuppression: kind !== 'room', autoGainControl: true, channelCount: 1 } }); }
      catch (e) { quit(screen); return App.toast(e.name === 'NotFoundError' ? 'マイクが見つかりません' : 'マイクが使えません。' + (phone ? 'アドレス欄の左の印 →「Webサイトの設定」で、マイクを許可してください' : 'アドレス欄の左の印から、マイクを許可してください')); }
      ctx = phone ? new AudioContext() : new AudioContext({ sampleRate: RATE });      // スマホは元の細かさで受けて、下で16000に落とす
      const code = `registerProcessor('cut',class extends AudioWorkletProcessor{constructor(){super();this.b=new Float32Array(${FRAME});this.n=0;this.s=sampleRate/${RATE};this.a=0;this.w=0}process(i){const c=i[0];const L=c.length;for(let k=0;k<128;k++){let v=0;for(let j=0;j<L;j++)v+=c[j][k]/L;const r=this.s-this.w;if(r>1){this.a+=v;this.w+=1;continue}this.b[this.n++]=(this.a+v*r)/this.s;this.w=1-r;this.a=v*this.w;if(this.n===${FRAME}){this.port.postMessage({b:this.b.slice(),no:Math.floor(currentFrame/this.s/${FRAME})});this.n=0}}return true}})`;
      const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
      try { await ctx.audioWorklet.addModule(url); } finally { URL.revokeObjectURL(url); }
      if (!App.doc() || App.doc().id !== docId) { quit(screen); quit(mic); ctx.close(); return; }
      const wire = (stream, ear) => { const node = new AudioWorkletNode(ctx, 'cut'); node.port.onmessage = e => { if (on && on.ctx === ctx) { ear.feed(e.data.b, e.data.no); if (ear.who !== 'them') meter(); } }; ctx.createMediaStreamSource(new MediaStream(stream.getAudioTracks())).connect(node); return ear; };
      const o = { ctx, streams: [mic, screen].filter(Boolean), mode: kind, zero: Date.now() - ctx.currentTime * 1000 };
      o.me = wire(mic, new Ear(kind === 'online' ? 'me' : '', cut, kind === 'online' ? null : early)); o.them = screen ? wire(screen, new Ear('them', cut)) : null;
      mic.getTracks()[0].onended = () => { stop(); App.toast('マイクが外れたので止めました'); };
      if (screen) screen.getTracks().forEach(t => { t.onended = () => { stop(); App.toast('音の共有が終わったので止めました'); }; });
      await ctx.resume(); if (had !== docId) recall(docId);
      on = o; awake();
      say(kind === 'solo' ? '考えていることを、そのまま話してください' : '会話から、大事なところを枝にします'); show(); if (wide()) { openLog(true); if (kind === 'solo') window.MindmapAsk.show(); }
      if (kind !== 'solo') ready.then(r => { if (r.busy && on === o) App.toast('いまMacが混み合っています。枝が出るのが遅れるかもしれません'); }, () => {});
    } catch (e) { console.error(e); quit(screen); quit(mic); if (ctx) ctx.close(); App.toast('始められませんでした'); } finally { starting = false; }
  }
  // スマホ：話している間は画面を消さない。画面を離れるとマイクが止まるので、こちらから止めて知らせる
  let lock = null;
  async function awake() { if (!phone || !navigator.wakeLock) return; try { const l = await navigator.wakeLock.request('screen'); if (on) lock = l; else l.release(); } catch (_) { /* 使えなくても続ける */ } }
  document.addEventListener('visibilitychange', () => { if (phone && document.hidden && on) { stop(); App.toast('画面を離れたので止めました。続けるときは「話して作る」を押してください'); } });
  const meter = () => { const v = Math.max(on.me.level, on.them ? on.them.level : 0); $('v-level').style.transform = `scaleX(${Math.min(1, v / 0.12).toFixed(2)})`; };
  function stop() {
    if (!on) return;
    const o = on; on = null; if (lock) { lock.release().catch(() => {}); lock = null; }
    o.streams.forEach(quit); o.ctx.close();
    for (const e of [o.them, o.me]) if (e) { e.last = o; e.cut(); }
    $('v-level').style.transform = 'scaleX(0)'; show(); hearing.then(() => think(true));
  }
  const hear = (f, signal) => {
    const words = App.doc() ? [App.doc().data.t, ...App.doc().data.c.map(c => c.t)].filter(t => t && t !== '無題のマップ').slice(0, 8).join('、') : '';
    return post('/voice/hear?words=' + encodeURIComponent(words), wav(f), 'audio/wav', signal);
  };
  /** 少し黙ったところで、先に聞き取りを始める。続きを話したら捨てる */
  function early(s) {
    if (inEar || aside) return { drop() {}, got: null };                     // 前の話を聞き取っている間は、混ませない
    const c = new AbortController(), got = hear(s.f.slice(), c.signal); got.catch(() => {});
    return { got, drop: () => c.abort() };
  }
  function cut(s, ear) {
    const o = on || ear.last; if (!o) { if (s.early) s.early.drop(); return; }
    if (aside && o.mode === 'solo') { if (s.early) s.early.drop(); return; }
    if (ear.who === 'me' && o.them && isEcho(s, ear, o.them)) return;      // スピーカーから回り込んだ相手の声
    const at = new Date(o.zero + s.from * FRAME / RATE * 1000).toISOString();
    const g = gen; inEar++; show();
    hearing = hearing.then(async () => {
      try {
        const { text } = await (s.early && s.early.got ? s.early.got.catch(e => { if (e.status) throw e; return hear(s.f); }) : hear(s.f));
        if (g === gen && text) heard(text, ear.who, at, o.mode);
      } catch (e) { if (g === gen) { say(e.message); if (e.status === 503) stop(); } }
      inEar--; show();
    });
  }
  function wav(frames) {
    const n = frames.length * FRAME, v = new DataView(new ArrayBuffer(44 + n * 2));
    const w = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
    w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, RATE, true); v.setUint32(28, RATE * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
    let o = 44; for (const f of frames) for (const x of f) { v.setInt16(o, Math.max(-1, Math.min(1, x)) * 32767, true); o += 2; }
    return v.buffer;
  }
  async function post(url, body, type, signal) {
    let r; try { r = await Mac.fetch(url, { method: 'POST', headers: { 'Content-Type': type }, body, signal }); } catch (_) { throw new Error(NOLINK); }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(j.error || 'うまくいきませんでした'), { status: r.status });
    return j;
  }

  // ---------- 話した内容の記録 ----------
  let rows = [], talkId = null, talkTimer, had = null;      // had: 前の記録を読めたマップの id。読めないうちは、前の記録を上書きしない      // rows: { at, t, n: 枝の数（null=まだ・これから） }
  const wide = () => innerWidth > 768;
  function drawRows(end) {
    const box = $('v-rows'); box.textContent = '';
    if (!rows.length) box.textContent = '話すと、ここに文字が並びます';
    rows.forEach(r => {
      const d = document.createElement('div'), s = document.createElement('small'); d.className = 'vr';
      s.append(new Date(r.at).toLocaleTimeString('ja-JP', { timeZone: 'Asia/Tokyo', hour: '2-digit', minute: '2-digit' }), ' ', r.n ? `枝 ${r.n}` : r.n === 0 ? '枝にしていません' : busyRows.has(r) ? 'このあと枝にします' : '');
      if (!r.n && !busyRows.has(r) && !App.readOnly()) { const b = document.createElement('button'); b.textContent = '枝にする'; b.onclick = () => { fresh.push({ r, force: true }); busyRows.add(r); drawRows(); think(); }; s.append(b); }
      if (r.w) { const w = document.createElement('span'); w.className = 'who ' + r.w; w.textContent = r.w === 'me' ? '自分 ' : (r.p || '相手') + ' '; d.append(w); }
      d.append(r.t, s); box.append(d);
    });
    if (end) box.scrollTop = box.scrollHeight;
  }
  const busyRows = new Set();
  function saveRows() {
    clearTimeout(talkTimer); const id = talkId; if (!id || had !== id) return; const now = rows, ai = Object.fromEntries(mine);   // 別のマップへ移っても混ざらないように、いまの分を取っておく
    talkTimer = setTimeout(() => { Mac.fetch('/voice/talk/' + id, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rows: now, ai }) }).catch(() => {}); }, 400);
  }
  function openLog(v) { $('v-log').hidden = !v; if (v) drawRows(true); App.draw(); }
  window.MindmapTalk = { open: () => openLog(true) };
  $('v-log-x').onclick = () => openLog(false);
  $('v-log-btn').onclick = () => openLog($('v-log').hidden);
  $('v-log-clear').onclick = () => { if (!rows.length || !confirm('話した内容の文字を消します。元に戻せません。枝は残ります。')) return; rows = rows.filter(r => busyRows.has(r)); drawRows(); saveRows(); };

  // ---------- 文字 → 枝 ----------
  function heard(text, who, at, kind) {
    const mineText = r => r.w === 'me' && Math.abs(new Date(r.at) - new Date(at)) < 15000;
    if (who === 'me' && rows.some(r => r.w === 'them' && Math.abs(new Date(r.at) - new Date(at)) < 15000 && alike(text, r.t) > 0.7)) return;   // 回り込みの取りこぼし
    // 先に「自分」として入ってしまった同じ話は、相手のほうに直す
    const dup = who === 'them' && rows.find(r => mineText(r) && busyRows.has(r) && fresh.some(x => x.r === r) && alike(r.t, text) > 0.7);
    if (dup) { fresh = fresh.filter(x => x.r !== dup); busyRows.delete(dup); rows = rows.filter(r => r !== dup); }
    say((who === 'me' ? '自分：' : who === 'them' ? '相手：' : '') + text);
    const bare = text.replace(/[\s、。！!]/g, '');
    if (kind === 'solo' && (/^(今の|いまの)(は)?(なし|無し|消して|けして|取り消して|取り消し|やめて)$/.test(bare) || /^取り消して$/.test(bare))) return undo();
    const r = { at, t: text, n: null, ...(who ? { w: who } : {}) };
    let i = rows.length; while (i && rows[i - 1].at > at) i--; rows.splice(i, 0, r); busyRows.add(r); drawRows(true); saveRows();
    fresh.push({ r, scene: kind }); think();
  }
  const who = r => (r.w === 'me' ? '自分: ' : r.w === 'them' ? (r.p || '相手') + ': ' : '');
  const settle = (list, n) => { list.forEach(x => { x.r.n = n; busyRows.delete(x.r); }); drawRows(); saveRows(); };

  /** 会話は、少したまるまで待つ。now=true なら待たない */
  function ready(now) {
    clearTimeout(dueTimer);
    if (now || (talk ? !talk.on : !on || on.mode === 'solo') || fresh.some(x => x.force) || fails) { due = 0; return true; }
    due ||= Date.now() + WAIT;
    if (Date.now() >= due || fresh.reduce((s, x) => s + x.r.t.length, 0) >= ENOUGH) { due = 0; return true; }
    dueTimer = setTimeout(() => think(), due - Date.now() + 20); return false;
  }
  async function think(at) {
    if (thinking || !fresh.length || !App.doc() || (talk && talk.pause) || !ready(at === true)) return;
    thinking = true; skip = false; show();
    // 「枝にする」で送り直した話は、ほかの話と混ぜない
    const stopAt = fresh.findIndex(x => x.force), g = gen, now = fresh.splice(0, fresh[0].force ? 1 : Math.min(12, stopAt < 0 ? fresh.length : stopAt));      // 一度に渡すのは12まで
    const num = {}, map = []; let i = 0;
    M.each(App.doc().data, (n, p, d) => { map.push({ n: i, d, t: n.t, ai: p ? mine.get(n.id) === n.t : false }); num[i++] = n.id; });
    const batch = { ids: [], key: 'voice' + (++serial), n: 0, rows: now }; cur = batch;
    now.sort((a, b) => (a.r.at < b.r.at ? -1 : 1));
    const texts = now.map(x => who(x.r) + x.r.t), scene = now[0].scene || (now[0].r.w ? 'online' : 'solo');
    batch.still = scene !== 'solo'; batch.texts = texts;
    try {
      let r; try { r = await Mac.fetch('/voice/think', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ map, before, now: texts, force: !!now[0].force, scene }) }); } catch (_) { throw new Error(NOLINK); }
      if (!r.ok) throw new Error('うまくいきませんでした');
      const rd = r.body.pipeThrough(new TextDecoderStream()).getReader(); let buf = '', ended = false;
      for (;;) {
        const { value, done } = await rd.read(); if (done) break;
        buf += value; const ls = buf.split('\n'); buf = ls.pop();
        const ops = ls.filter(Boolean).map(l => JSON.parse(l));
        while (g === gen && !skip && App.busy()) await new Promise(ok => setTimeout(ok, 200));   // 本人が打っている・動かしている間は待つ
        if (g !== gen || skip) { rd.cancel().catch(() => {}); break; }
        const er = ops.find(o => o.error); if (ops.some(o => o.end)) ended = true;
        apply(ops, num, batch);
        if (er) throw new Error(er.error);
      }
      if (g === gen && !skip && !ended) throw new Error('途中で切れました');
      if (g === gen) { if (!skip) before = before.concat(texts).slice(-10); settle(now, skip ? 0 : batch.n); fails = 0; }
    } catch (e) {
      if (g === gen) {
        // もう枝が出ているなら、同じ話を送り直さない（二重にしない）
        if (skip || batch.n) { settle(now, batch.n); fails = 0; }
        else if (++fails < 3) { fresh = now.concat(fresh); setTimeout(think, 1500 * fails); }
        else { fails = 0; settle(now, 0); App.toast(e.message + '。「話した内容」から、もう一度枝にできます'); }
      }
    }
    if (g === gen) { cur = null; thinking = skip = false; show(); if (!fails) think(); }
  }
  let serial = 0, cur = null;
  const auto = { added: 0, at: 0, heard: 0, touched: 0, runs: 0 };   // 自動の整理のための数え（下の「整理する」）
  function apply(ops, num, batch) {
    const doc = App.doc(), lit = [];
    let count = 0; M.each(doc.data, () => count++);
    const step = () => App.mark(batch.key);       // 同じ話の枝は、「戻す」1回分にまとまる
    for (const o of ops) {
      if (o.title) { if (doc.data.t === '無題のマップ') { step(); App.title(o.title); lit.push(doc.data.id); } }
      else if (o.fix) {
        const f = App.find(num[o.fix]);
        if (f && f.p && mine.get(f.n.id) === f.n.t && f.n.t !== o.t) { step(); MindmapCore.setText(f.n, o.t); mine.set(f.n.id, o.t); batch.n++; lit.push(f.n.id); }
      } else if (o.add) {
        const f = App.find(num[o.under]) || App.find(doc.data.id);      // 親が見つからなければ中心へ
        const same = f.n.c.find(c => c.t === o.add);
        if (same) { num[o.as] = same.id; continue; }
        if (count >= M.MAX_NODES) continue;
        step(); const n = M.node(o.add); delete f.n.fold; f.n.c.push(n); count++;
        num[o.as] = n.id; mine.set(n.id, n.t); batch.n++; auto.added++; lit.push(n.id);
        if (!batch.ids.length) batches.push(batch); batch.ids.push(n.id);
      }
    }
    if (lit.length) { App.changed(); App.draw(); App.glow(lit, true); if (batch.still || !App.follow()) told(lit); show(); }
  }
  /** 追従を切っていても分かるように、どこに足したかを言葉でも出す */
  const told = ids => { const f = App.find(ids[ids.length - 1]); if (f && f.p) say(`足しました：${f.p.t} › ${f.n.t}`); };
  /** 直前に声で足したまとまりを消す。本人が直した枝・本人が中に足した枝は残す */
  function undo() {
    // まだ枝になっていない話があれば、それを取りやめる
    if (fresh.length) { settle([fresh.pop()], 0); say('直前の話を取りやめました'); return show(); }
    let b;
    if (tidying) return say('整理が終わってから、もう一度お試しください');
    if (thinking && !skip) { skip = true; const i = batches.indexOf(cur); b = i < 0 ? null : batches.splice(i, 1)[0]; if (!b) { say('直前の話を取りやめました'); return show(); } }
    else b = batches.pop();
    if (!b) return;
    let gone = 0;
    for (const x of b.ids.slice().reverse()) { const f = App.find(x); if (f && f.p && mine.get(x) === f.n.t && !f.n.c.length && !f.n.note && !f.n.link && !f.n.hl && !f.n.hr && !f.n.bg) { App.mark('undo' + b.key); f.p.c.splice(f.i, 1); mine.delete(x); gone++; } }
    b.n -= gone;
    if (b !== cur) { b.rows.forEach(x => { x.r.n = b.n; }); if (!b.n) before = before.filter(s => !b.texts.includes(s)); drawRows(); saveRows(); }
    if (gone) { App.changed(); App.draw(); }
    say(gone ? `直前の${gone}個を取り消しました` : '取り消せる枝はありませんでした'); show();
  }

  // ---------- 整理する ----------
  let tidying = null;                            // 考えている間の { ctl }
  // 会議中は、枝がたまって話が途切れたら、押さなくても整理する（決まりは tidy.js の due）。やめたい人は、整理のあとの帯で止められる
  const AUTO_KEY = 'mm:auto-tidy', autoOn = () => localStorage.getItem(AUTO_KEY) !== '0';
  ['pointerdown', 'keydown', 'wheel'].forEach(k => document.addEventListener(k, () => { auto.touched = Date.now(); }, { capture: true, passive: true }));
  setInterval(() => {
    if (!talk || talk.pause || !autoOn() || tidying || thinking || inEar || !App.doc() || App.readOnly() || App.busy()) return;
    let total = 0; M.each(App.doc().data, () => total++); const t = Date.now();
    if (window.MindmapTidy.due({ added: auto.added, total: total - 1, quiet: t - auto.heard, since: t - auto.at, touched: t - auto.touched, ended: !talk.on && !fresh.length })) tidy(true);
  }, 1000);
  const bar = (...parts) => { const b = $('t-bar'); b.textContent = ''; b.append(...parts); b.hidden = !parts.length; };
  const btn = (label, fn) => { const b = document.createElement('button'); b.className = 'btn small line'; b.textContent = label; b.onclick = fn; return b; };
  const tag = (name, cls, t) => { const e = document.createElement(name); if (cls) e.className = cls; if (t) e.textContent = t; return e; };
  async function tidy(self) {
    self = self === true;                         // 自動で始めたとき。うまくいかなくても、何も言わずに次の機会を待つ
    if (tidying || !App.doc()) return;
    if (App.readOnly()) return App.toast('見るだけのマップは整理できません');
    App.commit();
    const ids = [], map = [], isMine = n => mine.get(n.id) === n.t;
    M.each(App.doc().data, (n, p, d) => { map.push({ n: ids.length, d, t: n.t, ai: p ? isMine(n) : false }); ids.push(n.id); });
    if (ids.length < 5) return App.toast('枝がもう少し増えてから使えます');
    if (!self && !on && fresh.length) think(true);
    if (thinking || inEar || (!self && fresh.length)) return self ? undefined : App.toast('いま話した分をまとめています。少し待ってから押してください');
    const g = gen, before0 = JSON.stringify(App.doc().data), ctl = new AbortController(), had = auto.added; tidying = { ctl }; auto.at = Date.now();
    thinking = true; $('t-btn').disabled = true;       // 整理の間に話した分は、終わってから枝にする
    bar(tag('span', 'spin'), tag('b', '', self ? 'たまった枝を整理しています' : '並べ方を考えています'), btn('やめる', () => ctl.abort()));
    let res = null, msg = '';
    try {
      const r = await Mac.fetch('/voice/tidy', { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: ctl.signal, body: JSON.stringify({ map, talk: rows.map(x => who(x) + x.t) }) });
      const plan = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(plan.error || 'うまくいきませんでした');
      while (g === gen && App.busy()) await new Promise(ok => setTimeout(ok, 200));
      if (g !== gen) return;
      if (JSON.stringify(App.doc().data) !== before0) msg = '考えている間にマップが変わったので、整理をやめました。もう一度押してください';
      else { res = window.MindmapTidy.rebuild(App.doc().data, ids, plan, isMine, M.newId); if (!res) msg = 'もう整っているので、変えるところはありませんでした'; }
    } catch (e) { msg = e.name === 'AbortError' ? '整理をやめました' : e instanceof TypeError ? NOLINK : e.message; } finally {
      tidying = null; $('t-btn').disabled = false;
      if (g === gen) { thinking = false; bar(); }
    }
    if (g !== gen) return;
    if (!msg || res === null && /もう整っている/.test(msg)) auto.added = Math.max(0, auto.added - had);
    if (msg) { if (!self) App.toast(msg); } else { auto.runs++; done(res, before0, self); }
    show(); think();
  }
  let barTimer = 0;
  function done(res, was, self) {
    const looking = Date.now() - auto.touched < 30000;   // 本人が見ている場所を動かした直後は、勝手に動かさない
    res.fixed.forEach(f => mine.set(f.id, f.to));
    const changed = res.moved || res.merged || res.fixed.length || res.added || JSON.stringify(res.tree) !== was;
    if (changed) App.setData(res.tree);
    saveRows();
    const now = JSON.stringify(App.doc().data);
    const what = [res.moved && `移した枝 ${res.moved}`, res.added && `足した見出し ${res.added}`, res.merged && `まとめた枝 ${res.merged}`, res.fixed.length && `直した文字 ${res.fixed.length}`].filter(Boolean).join('・');
    const parts = [tag('b', '', changed ? (self ? '自動で整理しました' : '整理しました') : '並べ方はそのままです'), tag('span', '', what || (changed ? '順番を直しました' : ''))];
    if (changed) parts.push(btn('整理する前に戻す', () => {
      if (JSON.stringify(App.doc().data) !== now) return App.toast('整理のあとに変更があります。下の「戻す」で、1つずつ戻してください');
      App.setData(JSON.parse(was)); res.fixed.forEach(f => mine.set(f.id, f.from)); saveRows(); bar(); App.fit();
    }));
    if (talk) parts.push(btn(autoOn() ? '自動の整理をやめる' : '会議中は自動で整理する', e => { localStorage.setItem(AUTO_KEY, autoOn() ? '0' : '1'); e.target.remove(); App.toast(autoOn() ? '枝がたまったら、自動で整理します' : '自動の整理をやめました。「整理する」を押したときだけ整理します'); }));
    parts.push(btn('閉じる', () => bar()));
    const list = tag('div', 'hints');
    res.fixed.forEach(f => list.append(tag('div', '', `直した文字：${f.from} → ${f.to}`)));
    res.hints.forEach(h => {
      const d = tag('div', '', `聞き間違いかもしれません：${h.from} → ${h.to}`);
      d.append(btn('直す', () => { const f = App.find(h.id); if (f && f.n.t === h.from) { App.mark(); MindmapCore.setText(f.n, h.to); App.changed(); App.draw(); App.glow([h.id]); } d.remove(); })); list.append(d);
    });
    if (list.childNodes.length) parts.push(list);
    clearTimeout(barTimer);
    if (self && !changed) bar(); else bar(...parts);
    if (self && changed && !res.hints.length) barTimer = setTimeout(() => { if (!tidying) bar(); }, 20000);   // 自動のときの帯は、しばらくしたら消える
    App.draw(); if (!changed) return;
    if (!self) App.fit(); else if (App.follow() && !looking) App.home();      // 自動の整理：追従が切なら、画面は動かさない
  }
  $('t-btn').onclick = () => tidy();

  $('v-btn').onclick = () => (on ? stop() : choose());
  $('v-undo').onclick = undo;
  const followBtn = () => { const v = App.follow(); $('v-follow').setAttribute('aria-checked', v); $('v-follow').querySelector('b').textContent = v ? 'オン' : 'オフ'; };
  $('v-follow').onclick = () => { App.follow(!App.follow()); followBtn(); };
  followBtn();
  $('b-voice').onclick = () => App.create().then(() => start('solo'), e => App.toast(e.message));
  // 別のマップへ移ったら止めて、途中の話を持ち込まない
  async function switched() {
    if (window.MindmapAsk) window.MindmapAsk.switched();
    stop(); gen++; clearTimeout(dueTimer); due = 0; if (tidying) tidying.ctl.abort(); bar(); $('t-btn').hidden = !App.doc() || App.readOnly(); thinking = skip = false; cur = null; fresh = []; auto.added = 0; auto.at = 0; before = []; batches = []; mine.clear(); busyRows.clear(); fails = 0; rows = []; had = null; say(''); show(); $('v-log').hidden = true;
    const id = talkId = App.doc() && App.doc().id; if (!id) return;
    await recall(id);
  }
  /** Macに残っている、前に話した内容を読む。つながらなければ、話しはじめるときにもう一度読む */
  async function recall(id) {
    const r = await Mac.fetch('/voice/talk/' + id).then(r => (r.ok ? r.json() : {})).catch(() => ({}));
    if (talkId !== id || had === id || !r.rows) return;
    had = id;
    for (const [k, v] of Object.entries(r.ai || {})) if (!mine.has(k)) mine.set(k, v);
    const fresh0 = rows.length; rows = r.rows.concat(rows); if (!$('v-log').hidden) drawRows(true);
    if (fresh0) saveRows();
  }
  let swapped = Promise.resolve();
  App.onSwitch(() => { swapped = switched(); });
  // HARUKA TALK から届く発言（talk.js）。もう記録にある発言は、二度は枝にしない
  window.MindmapVoice = {
    /** 相談の入力を始めた・終えた。境目で声を区切り、入力中の分だけを捨てる */
    aside: v => { if (v === aside) return; if (on && on.mode === 'solo') on.me.cut(); aside = v; show(); },
    talking: () => !!on,
    said: () => rows.slice(-60).map(x => who(x) + x.t),
    /** 相談の答えから枝を足す。足した数を返す */
    put: ops => {
      if (tidying) { App.toast('整理が終わってから、もう一度押してください'); return -1; }
      App.commit(); const num = {}, batch = { ids: [], key: 'ask' + (++serial), n: 0, rows: [], texts: [], still: true };
      apply(ops.map((o, i) => { if (!o.id) return o; num['#' + i] = o.id; return { add: o.add, as: o.as, under: '#' + i }; }), num, batch);
      saveRows(); return batch.n;
    },
    auto: () => ({ ...auto, on: autoOn(), tidying: !!tidying }),   // 確認用
    loaded: () => swapped,
    pause: () => { talk ||= { on: false }; talk.pause = true; show(); },
    resume: () => { if (talk) { talk.pause = false; if (talk.on) Mac.fetch('/voice/ready', { method: 'POST' }).catch(() => {}); show(); think(); } },
    live: (v, end) => { talk ||= {}; talk.on = v; show(); think(!v || end); },
    onlyAi: () => { let own = 0; M.each(App.doc().data, (n, p) => { if (p && mine.get(n.id) !== n.t) own++; }); return !own; },
    feed: list => {
      const has = new Map(rows.filter(r => r.i).map(r => [r.i, r])); let last = '';
      for (const c of list) {
        const old = has.get(c.id);
        if (old) { if (old.n === null && !busyRows.has(old)) { busyRows.add(old); fresh.push({ r: old, scene: 'online' }); last = who(old) + old.t; } continue; }      // 前に開いたとき、枝にする前に閉じた分
        const r = { at: new Date(c.at).toISOString(), t: c.text, n: null, w: c.own ? 'me' : 'them', p: c.own ? '' : c.name, i: c.id };
        let k = rows.length; while (k && rows[k - 1].at > r.at) k--; rows.splice(k, 0, r); busyRows.add(r); fresh.push({ r, scene: 'online' }); last = who(r) + r.t;
      }
      if (!last) return;
      auto.heard = Date.now();
      if (!thinking) say(last); drawRows(true); saveRows(); show(); think();
    },
  };
  show();
  if (App.doc()) swapped = switched();      // この部品が届く前に、もうマップが開いていたとき
})();
