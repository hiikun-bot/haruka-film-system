/* はじめて入った人には、まず「30秒の練習」（歩く・すわる・手を振る）だけ。くわしい使い方は、見たい人だけが続けて見る（ADR 084）。
   使い方ガイド：HFS の中（/office/）だけ。光ったボタンを本人が押すと次へ進む。見終わったか（人ごと）は、この端末に覚える */
(() => {
  const Q = window.officeChat, O = window.__office; if (!Q || !O) return;
  const $ = s => document.querySelector(s), box = $('#guide'), card = $('#gd-card'), ring = $('#gd-ring'), shown = s => { const e = $(s); return !!e && e.getClientRects().length > 0; };
  const TOTAL = 6; let i = -1, from, lost = 0, top = null, timer;
  // at: 光らせる場所 / keep: 枠でかくさない場所 / done: できたか / back: 場所が見えなくなったときに戻る段 / wait: 戻るまでの時間 / next: 押して進むボタン
  // spot: 3D の中の光らせる場所 / alt: もうひとつのボタン [文, 動き]
  let chair = null, waved = 0;
  const STEPS = [
    { n: 0, t: 'ようこそ！', p: 'バーチャルオフィスの使い方を、押しながら覚えましょう。2分ほどで終わります！', next: 'はじめる' },
    { n: 1, t: '歩いてみよう', p: '床を押してみてください。自分のキャラが、そこまで歩きます。椅子を押すと、すわれます。', start: () => { from = O.pos(); }, done: () => Math.hypot(O.pos()[0] - from[0], O.pos()[1] - from[1]) > .6 },
    { n: 2, t: '仲間に会いに行こう', p: '「仲間と部屋」を押してみましょう。', at: '#who-btn', done: () => shown('#list') },
    { n: 2, t: '仲間をひとり選ぼう', p: '選ぶと、その仲間のところまで歩いて話しかけます。', at: '#rows', done: () => !!O.talking(), back: 2, wait: 15000 },
    { n: 2, t: '話しかけられました！', p: '読み終わったら「またね」を押しましょう。', at: '#bye', keep: '#talk', done: () => !O.talking() },
    { id: 'chat', n: 3, t: '本物のメンバーと話そう', p: '「チャット」を押してみましょう。', at: '#chat-btn', done: () => shown('#chat') },
    { n: 3, t: 'ふたりだけで話そう', p: '聞きにくいことは「個別」へ。ふたりだけの場所で、ほかの人には見えません。', at: '#ch-dm', done: () => shown('#ch-people'), back: 5 },
    { n: 3, t: '相手を選ぼう', p: 'メンバーをひとり選んでみましょう。選んだだけでは、何も送られません。', at: '#ch-people', done: () => shown('#ch-tools'), back: 5 },
    { n: 4, on: 'letter', t: '席に置き手紙', p: '相手がいないときも大丈夫。「席に置き手紙」を押してみましょう。', at: '#ct-letter', done: () => $('#dl-write').open, back: 5 },
    { n: 4, on: 'letter', t: 'おみやげも置けます', p: 'コーヒーやお花に、ひとことをそえて置けます。いまは「やめる」で閉じましょう。', at: '#dl-write [data-close]', done: () => !$('#dl-write').open },
    { n: 4, t: 'お知らせを受け取ろう', p: 'メッセージが来たときに、この端末へ知らせます。届く種類は「お知らせの設定」で、いつでも選べます。', at: '#ch-push', next: '次へ', back: 5 },
    { n: 5, t: 'チャットを閉じよう', p: '「閉じる」を押してください。', at: '#ch-x', done: () => !shown('#chat') },
    { id: 'call', n: 5, t: 'ビデオ通話に誘おう', p: '「ビデオ通話に誘う」を押してみましょう。', at: '#call', done: () => $('#dl-call').open },
    { n: 5, t: '集まる場所を決めるだけ', p: '誘う人と部屋を選ぶと、相手にお知らせが出ます。いまは「やめる」で閉じましょう。', at: '#dl-call [data-close]', done: () => !$('#dl-call').open },
    { id: 'suite', n: 6, t: '鍵つきの部屋もあります', p: 'ひとりで集中したいときや、少人数で相談したいときに使えます。「仲間と部屋」を押してみましょう。', at: '#who-btn', done: () => shown('#list') },
    { n: 6, t: '「鍵つきの部屋」を選ぼう', p: '押すと、12室の空き具合が出ます。', at: `#rooms button[data-i="${ZONES.findIndex(z => z.id === 'suite')}"]`, done: () => $('#dl-suite').open, back: 'suite', wait: 15000 },
    { id: 'suite-end', n: 6, t: '人数に合わせて選べます', p: '1人部屋は、入ると自動で鍵がかかり、出ると開きます。2人・4人・6人部屋は、ビデオ通話に誘うときに選べます。中で「🔓 ロック」を押すと鍵がかかります。いまは「閉じる」を押しましょう。', at: '#dl-suite [data-close]', done: () => !$('#dl-suite').open },
    { id: 'end', n: 0, t: 'これで準備はばっちり！', p: '困ったら、いつでも気軽に「質問」してくださいね。このガイドは、画面の「？」からもう一度見られます。', next: 'オフィスを楽しむ' },
    // ここから下は、案内係に聞いたときだけ出る
    { id: 'quest', on: 'quest', t: 'クエストボードへ行こう', p: 'まず「仲間と部屋」を押してみましょう。', at: '#who-btn', done: () => shown('#list') },
    { t: '「クエストボード」を選ぼう', p: '押すと、掲示板の前まで歩いていきます。オフィスの中の板を押しても行けます。', at: '#rooms', done: () => $('#dl-quest').open || (!shown('#list') && !!window.officeQuest), back: 'quest', wait: 15000 },
    { t: '依頼書を貼ってみよう', p: '着いたら「＋ クエストを貼る」を押してみましょう。押しただけでは、まだ貼られません。', at: '#qb-new', done: () => $('#dl-quest-new').open, back: 'quest', wait: 15000 },
    { t: 'ひとことで大丈夫', p: '「困ってます」か「募集中」を選んで、ひとこと書けば貼れます。いまは「やめる」で閉じましょう。', at: '#dl-quest-new [data-close]', done: () => !$('#dl-quest-new').open },
    { id: 'quest-end', t: 'ボードを閉じよう', p: '気になる依頼書には、ボタンひとつで手をあげられます。「閉じる」を押してください。', at: '#dl-quest [data-close]', done: () => !$('#dl-quest').open },
    { id: 'flag', t: '声のかけられ方を選べます', p: '自分のキャラの横のボタンを押してみましょう。', at: '#flag-btn', done: () => shown('#flags') },
    { id: 'flag-end', t: '気分に合わせて選ぼう', p: '静かにすごしたいときは「そっといる」、集中したいときは「作業中」。会議には呼ばれず、話しかけられても画面は開きません。どれかを押してください。あとから何度でも変えられます。', at: '#flags', done: () => !shown('#flags') },
    { id: 'fin', t: 'できました！', p: 'ほかにも知りたいことがあったら、いつでも案内係に声をかけてくださいね。', next: 'もどる' },
    // はじめて入った人だけに出る、30秒の練習
    { id: 'first', t: 'ようこそ！まずは歩いてみよう', p: '床を押してみてください。黄色い丸のところまで歩きます。', start: () => { from = O.pos(); }, done: () => O.still() && Math.hypot(O.pos()[0] - from[0], O.pos()[1] - from[1]) > .6 },
    { t: 'つぎは、すわってみよう', p: '光っている椅子を押すと、ちょこんとすわります。ほかの椅子でも大丈夫です。', start: () => { chair = O.nearChair(); }, spot: () => { if (!O.still()) return null; const b = O.chairBox(chair); if (!b) chair = O.nearChair(); return b; }, alt: ['近くの椅子まで行く', () => { chair = O.nearChair(); if (chair) O.sitNear(chair); }], done: () => O.seated() },
    { id: 'first-end', t: '最後に、手を振ってみよう', p: '「手を振る」を押してみてください。近くに人がいたら、その人のほうを向きます。', at: '#acts [data-a=wave]', start: () => { waved = 0; }, done: () => { if (!waved && O.state().emote === 'wave') waved = Date.now(); return waved && Date.now() - waved > 1800; } },
    { id: 'first-fin', low: true, t: 'できました！', p: 'もう自由に歩けます。話さなくても、いるだけで大丈夫ですよ。', next: 'オフィスを楽しむ', alt: ['ほかの使い方も見る（2分）', () => { end(); start(); }] },
  ];
  // 案内係から選べる、短いガイド [はじめの段, おわりの段]
  const TOPICS = { first: { name: '🐾 30秒の練習', span: ['first', 'first-end'], fin: 'first-fin' }, chat: { name: '💬 チャット・置き手紙', span: ['chat', 11] }, call: { name: '📞 ビデオ通話に誘う', span: ['call', 13] }, suite: { name: '🔑 鍵つきの部屋', span: ['suite', 'suite-end'] }, quest: { name: '📜 クエストボード', on: 'quest', span: ['quest', 'quest-end'] }, flag: { name: '🎧 声のかけられ方', span: ['flag', 'flag-end'] } }; let span = null, last = 'fin'; const ENDS = ['end', 'fin', 'first-fin'];

  const key = () => 'hvo-guide-' + Q.me(), seen = () => { try { return localStorage.getItem(key()); } catch { return '1'; } }, remember = () => { try { localStorage.setItem(key(), '1'); } catch { /* 覚えられなければ、次も出る */ } };
  const modal = () => [...document.querySelectorAll('dialog')].find(d => d.open) ?? null, busy = () => O.picking() || $('#dl-enter').open || !$('#ring').hidden;
  const aside = () => !!modal() || shown('#chat') || shown('#list') || !!O.talking();
  const raise = () => { if (!box.showPopover) return; if (box.matches(':popover-open')) box.hidePopover(); box.showPopover(); }; // 開いた小窓より手前に出し直す

  function place() {
    const s = STEPS[i], q = s.spot?.(), e = q ? { getBoundingClientRect: () => q } : s.at && shown(s.at) ? $(s.at) : null, W = innerWidth, H = innerHeight, w = card.offsetWidth, h = card.offsetHeight, g = 16, clamp = (v, m) => Math.max(10, Math.min(v, m - 10));
    ring.hidden = !e; let x = (W - w) / 2, y = s.at || s.done || s.low ? H - h - 90 : (H - h) / 2;
    if (e) {
      const r = e.getBoundingClientRect(), k = (s.keep ? $(s.keep) : e).getBoundingClientRect(), cx = clamp(r.left + r.width / 2 - w / 2, W - w), cy = clamp(r.top + r.height / 2 - h / 2, H - h);
      Object.assign(ring.style, { left: r.left - 6 + 'px', top: r.top - 6 + 'px', width: r.width + 12 + 'px', height: r.height + 12 + 'px' });
      const fit = [[cx, k.bottom + g], [cx, k.top - h - g], [k.left - w - g, cy], [k.right + g, cy]].find(([a, b]) => a >= 8 && b >= 8 && a + w <= W - 8 && b + h <= H - 8); if (fit) [x, y] = fit; else y = H - h - 14;
    }
    card.style.left = x + 'px'; card.style.top = y + 'px';
  }
  function go(n) {
    i = n; lost = 0; const s = STEPS[i]; s.start?.(); $('#gd-t').textContent = s.t; $('#gd-p').textContent = s.p; $('#gd-n').textContent = span ? (n <= span[1] ? `${n - span[0] + 1} / ${span[1] - span[0] + 1}` : '') : s.n ? `${s.n} / ${TOTAL}` : '';
    $('#gd-next').hidden = !s.next; $('#gd-next').textContent = s.next ?? ''; $('#gd-skip').hidden = !s.alt && (!!s.next || !!span); $('#gd-skip').textContent = s.alt?.[0] ?? 'とばす'; $('#gd-x').hidden = ENDS.includes(s.id); if (s.at && !modal()) $(s.at)?.scrollIntoView?.({ block: 'nearest' }); place();
  }
  const next = () => { if (ENDS.includes(STEPS[i].id)) return end(); let n = i + 1; while (STEPS[n]?.on && !Q.has(STEPS[n].on)) n++; go(span && n > span[1] ? at(last) : n); }; // 閉じている機能の段は、とばす
  function end() { remember(); clearInterval(timer); timer = null; i = -1; if (box.showPopover && box.matches(':popover-open')) box.hidePopover(); box.hidden = true; }
  // 「とばす」：次のまとまりへ（置き手紙は個別チャットの中なので、チャットと一緒にとばす）
  const tidy = () => { if (O.talking()) $('#bye').click(); if (shown('#list')) $('#list-x').click(); Q.close(); }, at = id => STEPS.findIndex(s => s.id === id);
  function skip() { if (STEPS[i].alt) return STEPS[i].alt[1](); tidy(); go({ 1: 2, 2: at('chat'), 3: at('call'), 4: at('call'), 5: at('suite'), 6: at('end') }[STEPS[i].n]); }
  function tick() {
    if (busy() || (last === 'first-fin' && aside())) { box.hidden = true; return; } // 会議に呼ばれたときは、ガイドをしまって待つ。練習中に別の画面をひらいたときも、じゃまをしない
    const d = modal(); if (box.hidden || d !== top) { box.hidden = false; top = d; raise(); } box.classList.toggle('in-modal', !!d);
    const s = STEPS[i]; if (s.done?.()) return next();
    if (s.at && !shown(s.at) && s.back != null) { lost += 150; if (lost > (s.wait ?? 1200)) return go(typeof s.back === 'string' ? at(s.back) : s.back); } else lost = 0;
    place();
  }
  function start(topic) { if (timer || !Q.me()) return; const t = TOPICS[topic]; span = t ? t.span.map(x => typeof x === 'string' ? at(x) : x) : null; last = t?.fin ?? 'fin'; tidy(); top = null; box.hidden = false; raise(); go(span ? span[0] : 0); timer = setInterval(tick, 150); }
  $('#gd-next').onclick = next; $('#gd-skip').onclick = skip; $('#gd-x').onclick = end; $('#guide-btn').hidden = false; $('#guide-btn').onclick = () => start();
  addEventListener('resize', () => timer && place());
  const first = setInterval(() => { if (!Q.me()) return; if (seen() || timer) return clearInterval(first); if (busy() || modal() || shown('#chat')) return; clearInterval(first); start('first'); }, 700);
  window.officeGuide = { pending: () => !!timer || !seen(), start, step: () => i, STEPS, TOPICS };
})();
