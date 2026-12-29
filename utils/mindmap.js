// 🧠 マインドマップの木の検査・テンプレート・文章との変換・配置（純関数・ADR 070）。
// サーバーとブラウザ（/mindmap/core.js）で同じものを使う。
//
// ノードの形: { id, t: 文字, note?: 手元メモ, link?: URL, done?: true, fold?: true, hl?: マーカーの色 y/p/b, c: [子ノード] }
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MindmapCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const MAX_NODES = 1500;
  const MAX_DEPTH = 40;
  const MAX_TEXT = 500;
  const MAX_NOTE = 5000;
  const MAX_TITLE = 200;
  const ID_RE = /^[\w-]{1,40}$/;

  const newId = () => Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 6);
  const str = (v, max) => (typeof v === 'string' ? v : '').slice(0, max);
  const node = (t, c) => ({ id: newId(), t, c: c || [] });

  /** http / https の URL だけ通す（javascript: などを画面のリンクにしない）。それ以外は '' */
  function safeUrl(v) {
    const s = String(v == null ? '' : v).trim();
    if (!s || s.length > 2000) return '';
    try { const u = new URL(s); return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : ''; } catch (_) { return ''; }
  }

  /** 送られてきた木を検査し、決まった項目だけの木を返す。形がおかしい・大きすぎるときは null */
  function sanitizeTree(input) {
    const seen = new Set();
    let count = 0;
    const walk = (n, depth) => {
      if (!n || typeof n !== 'object' || Array.isArray(n) || depth > MAX_DEPTH || ++count > MAX_NODES) return null;
      let id = typeof n.id === 'string' && ID_RE.test(n.id) ? n.id : newId();
      while (seen.has(id)) id = newId();
      seen.add(id);
      const out = { id, t: str(n.t, MAX_TEXT), c: [] };
      const note = str(n.note, MAX_NOTE);
      const link = safeUrl(n.link);
      if (note.trim()) out.note = note;
      if (link) out.link = link;
      if (n.done === true) out.done = true;
      if (n.fold === true) out.fold = true;
      if (['y', 'p', 'b'].includes(n.hl)) out.hl = n.hl;
      for (const c of Array.isArray(n.c) ? n.c : []) {
        const x = walk(c, depth + 1);
        if (!x) return null;
        out.c.push(x);
      }
      return out;
    };
    return walk(input, 0);
  }

  const clone = (n) => JSON.parse(JSON.stringify(n));
  function each(n, fn, parent, depth) {
    fn(n, parent || null, depth || 0);
    n.c.forEach(c => each(c, fn, n, (depth || 0) + 1));
  }

  /** 写しを作る。id は振り直し、チェックは外す。keepNotes=false なら手元メモも外す */
  function copyTree(tree, opt) {
    const out = clone(tree);
    each(out, n => { n.id = newId(); delete n.done; if (opt && opt.keepNotes === false) delete n.note; });
    return out;
  }

  /** 話した数 / 全体（中心は数えない） */
  function progress(tree) {
    let done = 0, total = 0;
    each(tree, (n, p) => { if (p) { total++; if (n.done) done++; } });
    return { done, total };
  }

  /** 文章（行頭の空白・「・」「-」・見出し # で段を表す）→ 木。1行も無ければ null */
  function fromOutline(text, title) {
    const rows = [];
    let heading = -1;
    for (const raw of String(text || '').replace(/\r\n?/g, '\n').split('\n')) {
      if (!raw.trim()) continue;
      const h = raw.match(/^\s*(#{1,6})\s+(.*)$/);
      if (h) { heading = h[1].length - 1; rows.push({ d: heading, t: h[2].trim() }); continue; }
      const lead = raw.match(/^[\s　│├└─┬┌]*/)[0].replace(/\t/g, '  ').replace(/　/g, '  ');
      const t = raw.replace(/^[\s　│├└─┬┌]*/, '').replace(/^(?:[-*+]\s+|[・●○■□◆]\s*)/, '').trim();
      if (!t) continue;
      rows.push({ d: heading + 1 + Math.min(lead.length, 99) / 100, t, mark: /^\s*[-*+・●○■□◆]/.test(raw) });
    }
    if (!rows.length) return null;
    // 1行目だけ印が無く、残りが箇条書きなら、1行目を中心にする（toOutline の形）
    let top = str(title, MAX_TEXT);
    if (!top && rows.length > 1 && !rows[0].mark && rows.slice(1).every(r => r.mark)) top = rows.shift().t.slice(0, MAX_TEXT);
    const rootNode = node(top);
    const stack = [{ d: -1, n: rootNode }];
    for (const r of rows) {
      while (stack.length > 1 && stack[stack.length - 1].d >= r.d) stack.pop();
      const n = node(r.t.slice(0, MAX_TEXT));
      stack[stack.length - 1].n.c.push(n);
      stack.push({ d: r.d, n });
    }
    // 題名が無く、いちばん上が1つだけなら、それを中心にする
    if (!rootNode.t && rootNode.c.length === 1) return rootNode.c[0];
    if (!rootNode.t) rootNode.t = 'マインドマップ';
    return rootNode;
  }

  /** 木 → 文章。手元メモは人に見せないものなので入れない */
  function toOutline(tree) {
    const lines = [];
    each(tree, (n, p, d) => {
      const t = n.t.replace(/\s*\n\s*/g, ' ');
      if (!p) lines.push(t);
      else lines.push('  '.repeat(d - 1) + '・' + t + (n.link ? ' ' + n.link : ''));
    });
    return lines.join('\n');
  }

  /**
   * 右へ広がる木の配置。sizes[id] = {w,h}。中心の左端・縦の真ん中が (0,0)。
   * 戻り値 { pos: {id: {x,y,w,h}}（左上）, box: {x0,y0,x1,y1} }
   */
  function layout(tree, sizes, opt) {
    const gx = (opt && opt.gapX) || 44;
    const gy = (opt && opt.gapY) || 12;
    const pos = {};
    const kids = n => (n.fold ? [] : n.c);
    const size = n => sizes[n.id] || { w: 80, h: 32 };
    const heights = new Map();
    const gapOf = depth => (depth === 0 ? gy * 2 : gy);
    const measure = (n, depth) => {
      const k = kids(n);
      const inner = k.reduce((s, c) => s + measure(c, depth + 1), 0) + Math.max(0, k.length - 1) * gapOf(depth);
      heights.set(n.id, { inner, all: Math.max(size(n).h, inner) });
      return heights.get(n.id).all;
    };
    measure(tree, 0);
    const box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
    const place = (n, x, cy, depth) => {
      const s = size(n);
      const p = pos[n.id] = { x, y: cy - s.h / 2, w: s.w, h: s.h };
      box.x0 = Math.min(box.x0, p.x); box.y0 = Math.min(box.y0, p.y);
      box.x1 = Math.max(box.x1, p.x + s.w); box.y1 = Math.max(box.y1, p.y + s.h);
      let y = cy - heights.get(n.id).inner / 2;
      for (const c of kids(n)) {
        const h = heights.get(c.id).all;
        place(c, x + s.w + gx, y + h / 2, depth + 1);
        y += h + gapOf(depth);
      }
    };
    place(tree, 0, 0, 0);
    return { pos, box };
  }

  // ---- はじめから入っているテンプレート。[題名, [子…]] または 文字だけ ----
  // リポジトリは公開なので、金額・社名・個人の事情は書かない
  const BUILTIN = [
    {
      key: 'member-1on1', name: 'メンバーとの面談', desc: '近況・困りごと・これからやりたいことを聞く', kind: '面談',
      tree: [
        ['はじめに（3分）', ['時間をとってくれたお礼', '今日のゴールをすり合わせる', '話した内容の扱いを伝える']],
        ['最近どう？（10分）', ['うれしかったこと・手応えがあった仕事', '大変だったこと', '仕事の量はちょうどいいか']],
        ['困りごと（10分）', ['作業で時間がかかっているところ', '連絡・修正のやりとりで困ること', 'チームに変えてほしいこと']],
        ['これから（10分）', ['伸ばしたいスキル', 'やってみたい案件・役割', '稼働できる時間の変化']],
        ['次の一手（5分）', ['お互いにやることを1つずつ決める', '次に話す日を決める']],
      ],
    },
    {
      key: 'interview', name: '採用面接', desc: '経験・働き方・合うかどうかを、もれなく聞く', kind: '面接',
      tree: [
        ['はじめに（5分）', ['応募のお礼と自己紹介', '今日の流れと時間を伝える', '録音してよいか確認する']],
        ['これまでの経験（15分）', ['いちばん自信のある作品と、担当した範囲', '使えるソフト・得意な分野', '1本を仕上げるまでの進め方', '修正が多かったとき、どう進めたか']],
        ['働き方（10分）', ['週に使える時間・連絡がつきやすい時間帯', '納期が重なったときの相談のしかた', '始められる時期']],
        ['応募した理由（5分）', ['HARUKA FILMを選んだきっかけ', 'ここでやってみたいこと']],
        ['こちらから伝える（10分）', ['チームの体制と仕事の流れ', 'はじめにお願いする仕事のイメージ', '報酬の決まり方と支払いの流れ']],
        ['質問タイム・次の流れ（5分）', ['聞いておきたいことはあるか', '結果を知らせる日と連絡方法']],
      ],
    },
    {
      key: 'first-meeting', name: 'はじめての商談', desc: '相手を知って、一緒にできることを探す', kind: '打ち合わせ',
      tree: [
        ['ご挨拶・関係づくり', ['お会いできたお礼', '相手の役割と、これまでの経歴', '今日のゴールをすり合わせる']],
        ['相手を知る', ['事業の中身と強み', '主なお客さま', 'いまの困りごと（集客・発信・採用）', '今回いちばん期待していること']],
        ['HARUKA FILMの紹介', ['動画・SNS運用・LP・広告クリエイティブ', '企画から撮影・編集・運用までチームで対応', '近い実績を画面で見せる']],
        ['一緒にできそうなこと', ['まず小さく始めるなら何か', '進め方とスケジュール感', '決める人・決まる時期']],
        ['次の一手（最後の5分）', ['次回の日程', '送る資料の約束', 'お互いの宿題を確認']],
      ],
    },
    {
      key: 'regular', name: '定例の打ち合わせ', desc: '進み具合・決めること・宿題をそろえる', kind: '定例',
      tree: [
        ['前回からの進み具合', ['前回の宿題', '終わったこと', '遅れていること']],
        ['今日決めること', []],
        ['確認・質問', []],
        ['共有すること', []],
        ['宿題と次回', ['だれが・何を・いつまでに', '次回の日程']],
      ],
    },
  ];
  const build = x => (Array.isArray(x) ? node(x[0], x[1].map(build)) : node(x));
  const builtinList = () => BUILTIN.map(({ key, name, desc, kind, tree }) => ({ key, name, desc, kind, branches: tree.map(b => b[0]) }));
  function builtinTree(key) {
    const b = BUILTIN.find(x => x.key === key);
    return b ? node(b.name, b.tree.map(build)) : null;
  }

  /** 会議の題名（中心の文字）。例: 「1/8 15:00 山田さん 採用面接」。at は ISO 時刻 */
  function meetingTitle({ at, who, name }) {
    let when = '';
    const d = at ? new Date(at) : null;
    if (d && !isNaN(d)) {
      const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(d).map(x => [x.type, x.value]));
      when = `${p.month}/${p.day} ${p.hour}:${p.minute}`;
    }
    const w = String(who || '').trim();
    const person = w && !/(さん|様|さま|氏|くん|ちゃん|先生|御中)$/.test(w) ? w + 'さん' : w;
    return [when, person, String(name || '').trim()].filter(Boolean).join(' ').slice(0, MAX_TITLE) || 'マインドマップ';
  }

  return { MAX_NODES, MAX_TEXT, MAX_NOTE, MAX_TITLE, newId, node, safeUrl, sanitizeTree, clone, each, copyTree, progress, fromOutline, toOutline, layout, builtinList, builtinTree, meetingTitle };
});
