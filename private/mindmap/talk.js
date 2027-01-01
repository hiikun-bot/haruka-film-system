/* HARUKA TALK（会議ツール）から届く発言を、マップへ渡す。?talk=1 で開いたときだけ動く。
   会議室の横の欄（iframe）か、会議室から開いた窓で使う。会議室とのやりとりは postMessage だけ */
(function () {
  'use strict';
  if (new URLSearchParams(location.search).get('talk') !== '1') return;
  const peer = window.opener || (window.parent !== window ? window.parent : null);
  const App = window.MindmapApp, M = window.MindmapCore, V = window.MindmapVoice, $ = id => document.getElementById(id);
  document.getElementById('v-undo').textContent = '取り消す';
  const FROM = /^(https:\/\/talk\.harukafilm\.com|https:\/\/remote-rec-studio\.hiikun-ascs\.workers\.dev|http:\/\/localhost:\d+)$/;
  let meet = null, mapId = null, opening = null; const heard = new Map();      // 発言の id → { id, name, own, text, at }
  const api = async (p, method, body) => { const r = await fetch('/api/haruka/mindmaps' + p, { method: method || 'GET', headers: { 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) }); const j = await r.json(); if (!r.ok) throw new Error(j.error); return j; };
  /** 会議の番号から、短いリンク（/kxm-pqrt-wzn）の文字を作る。計算は remote-rec-studio の tools/deploy/code.mjs と同じ */
  const codeOf = id => { let v = BigInt('0x' + id.slice(0, 11)) >> 1n, s = ''; for (let i = 0; i < 10; i++) { s = 'bcdfghjkmnpqrstvwxyz'[Number(v % 20n)] + s; v /= 20n; } return `${s.slice(0, 3)}-${s.slice(3, 7)}-${s.slice(7)}`; };
  const ofMeet = m => !m.is_template && [meet.id, '/' + codeOf(meet.id)].some(x => String(m.meeting_url || '').includes(x));
  const feed = () => { if (mapId && App.doc() && App.doc().id === mapId) V.feed([...heard.values()].sort((a, b) => a.at - b.at)); };

  /** この会議のマップを開く。準備したもの（会議のリンクが入っているもの）があればそれを、なければ白紙を作る */
  async function begin() {
    const { mine } = await api('/');
    const has = mine.find(ofMeet);
    mapId = has ? has.id : (await api('/', 'POST', { title: meet.title || '会議のマップ', data: M.node(meet.title || '会議のマップ'), meeting_url: meet.url, meeting_at: new Date().toISOString() })).id;
    await go();
  }
  async function go() { V.pause(); await App.open(mapId); await V.loaded(); V.resume(); feed(); }

  /** 準備したマップ・テンプレートに替える。ここまでの発言は、替えた先で枝にし直す */
  async function choose() {
    const { mine } = await api('/'), t = mine.filter(m => m.is_template), prep = mine.filter(m => !m.is_template && m.id !== mapId).slice(0, 20);
    const items = [...t.map(m => [`テンプレート：${m.title}`, () => swap(m, true)]), ...prep.map(m => [m.title, () => swap(m, false)])];
    App.menu($('k-pick'), items);
  }
  async function swap(m, copy) {
    try {
      const old = mapId, before = App.doc(), untouched = before && V.onlyAi();
      V.pause(); await App.flush();
      // テンプレートに替えても、真ん中は会議のタイトルにする
      if (copy) { const t = await api('/' + m.id), name = meet.title || m.title; mapId = (await api('/', 'POST', { title: name, data: { ...M.copyTree(t.data), t: name }, slides_url: t.slides_url, meeting_url: meet.url, meeting_at: new Date().toISOString() })).id; }
      else { const full = await api('/' + m.id); await api('/' + m.id, 'PUT', { rev: full.rev, meeting_url: meet.url }); mapId = m.id; }
      // 前のマップは、この会議から外す。本人が何も書いていなければ、しまう
      const o = await api('/' + old); if (untouched) await api('/' + old, 'DELETE'); else await api('/' + old, 'PUT', { rev: o.rev, meeting_url: '' });
      await go(); App.toast('マップを替えました。ここまでの発言も、枝にし直します');
    } catch (e) { console.error(e); App.toast('マップを替えられませんでした'); V.resume(); }
  }

  const b = document.createElement('button'); b.id = 'k-pick'; b.className = 'btn small line'; b.textContent = '準備したマップを使う'; b.onclick = () => choose().catch(e => App.toast(e.message)); $('t-btn').before(b);
  addEventListener('message', e => {
    if (e.source !== peer || !FROM.test(e.origin) || !e.data || typeof e.data !== 'object') return;
    const d = e.data;
    if (d.talk === 'hello' && !meet && /^[a-f0-9]{32}$/.test(d.id)) {
      meet = { id: d.id, title: String(d.title || '').slice(0, 100), url: `${e.origin}/r/${d.id}` };
      opening = begin().catch(x => { console.error(x); App.toast('マップを開けませんでした'); });
    } else if (d.talk === 'captions' && Array.isArray(d.list)) {
      for (const c of d.list.slice(-6000)) if (c && typeof c.id === 'string' && typeof c.text === 'string' && c.text.trim()) heard.set(c.id, { id: c.id.slice(0, 80), name: String(c.name || '').replace(/[\s:：]+/g, ' ').trim().slice(0, 20) || '参加者', own: !!c.own, text: c.text.slice(0, 600), at: Number(c.at) || Date.now() });
      feed();
    } else if (d.talk === 'state') V.live(!!d.on);
    else if (d.talk === 'shown') requestAnimationFrame(() => { App.draw(); App.home(); });
    else if (d.talk === 'bye') V.live(false, true);
  });
  // 会議室に、準備ができたことを知らせる（中身は入れない）
  App.ready.then(() => { if (peer) peer.postMessage({ talk: 'ready' }, '*'); else App.toast('HARUKA TALK の「マップ」から開いてください'); });
})();
