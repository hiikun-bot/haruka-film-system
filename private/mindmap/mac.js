/* 声・AI（話して作る・AIに相談・整理する）を、使える人の画面にだけ足す（ADR 070 の追記）。
   聞き取りとAIは、本人のMacで動く道具（tools/mindmap-mac）がする。ここは、その道具への道をつなぐだけ。
   同じ画面を2つの場所で使う: ① HFSの /mindmap/ ② ハルカトークの「マップ」（Macの道具が、HFSの画面をそのまま出す） */
(function () {
  'use strict';
  const phone = matchMedia('(pointer:coarse)').matches;
  const NOLINK = phone ? 'Macにつながりません。Macが起きているか、スマホのTailscaleが入になっているかを見てください'
    : 'Macの声の道具につながりません。ブラウザに「ローカル ネットワーク」の許可を聞かれたら、許可してください';
  if (new URLSearchParams(location.search).get('talk') === '1') document.body.classList.add('talk');
  let base = '', linked = null, me = {};

  /** はじめて使うときに、このMacの道具へ鍵を渡す（ハルカトークの「マップ」でも、HFSのマップを使えるように） */
  async function pair() {
    const s = await (await fetch(base + '/voice/state')).json();
    if (phone || (s.user && (s.user !== me.me || !s.phone || s.phone === me.phone))) return;
    const r = await fetch('/api/haruka/mindmaps/mac', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone: s.phone }) });
    if (r.ok) await fetch(base + '/voice/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: (await r.json()).key, user: me.me }) });
  }
  const link = () => (me.here ? Promise.resolve() : linked ||= pair().catch(e => { linked = null; throw e; }));
  window.MindmapMac = {
    NOLINK,
    /** Macの道具へ頼む。つながらないときは TypeError（fetch と同じ） */
    async fetch(path, opt) { if (!me.here && !base) throw new TypeError('no mac'); await link(); return fetch(base + path, opt); },
  };

  async function begin() {
    const r = await fetch('/api/haruka/mindmaps/mac'); me = r.ok ? await r.json() : {};
    if (!me.ok) return;
    base = me.here ? '' : phone ? me.phone : me.mac;
    document.body.classList.add('mac-on');
    for (const f of ['tidy', 'ear', 'voice', 'ask', 'talk']) { const s = document.createElement('script'); s.src = f + '.js'; s.async = false; document.body.append(s); }      // 並べた順に動く
  }
  begin().catch(e => console.error(e));
})();
