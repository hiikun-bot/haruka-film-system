/* 場所つきの招待（ADR 078）：「ここにいるよ」のURLをコピーして、Chatwork などに貼る。開いた人は、その場所のとなりに着く
   URL に入れるのは場所（/office/?at=横_奥行き）だけ。だれが作ったかは入れない。ログインした人だけが入れるのは、今までと同じ */
(() => {
  const O = window.__office, Q = window.officeChat, $ = s => document.querySelector(s); if (!O || !Q) return;
  const draw = () => { const on = Q.has('invite') && !!Q.me(), t = `📍 いまの場所（${O.placeName()}）に招待する`; for (const b of document.querySelectorAll('.inv')) { b.hidden = !on; if (on && b.textContent !== t) b.textContent = t; } }; setInterval(draw, 700);
  /* 誘い文句：押すたびに変わる（直前と同じものは出さない） */
  const WORDS = [
    p => `🎉 みんな、集まれ〜！\nいまバーチャルオフィスの「${p}」にいます！`,
    p => `いまバーチャルオフィスの「${p}」にいます☕\nよかったら来ませんかー？`,
    p => `「${p}」あいてますよ〜！\nバーチャルオフィスで、ちょっとおしゃべりしませんか😊`,
    p => `📣 バーチャルオフィスの「${p}」に集合〜！\nのぞくだけでも大歓迎です！`,
    p => `いま「${p}」で、だれか来ないかな〜と待ってます👀\nバーチャルオフィス、よかったら遊びに来てください！`,
    p => `ひと休みしませんか？🍩\nバーチャルオフィスの「${p}」にいるので、気軽にどうぞ〜！`,
  ];
  let last = -1; const words = p => { let n; do n = Math.floor(Math.random() * WORDS.length); while (n === last); last = n; return WORDS[n](p); };
  for (const b of document.querySelectorAll('.inv')) b.onclick = async () => {
    const s = O.state(), n = v => Math.round(v * 10) / 10, text = `${words(O.placeName())}\n\nここから、となりに来られます👇`, url = `${location.origin}/office/?at=${n(s.x)}_${n(s.z)}`;
    if (matchMedia('(pointer:coarse)').matches && navigator.share) { try { await navigator.share({ text: `${text}\n${url}` }); return; } catch (e) { if (e.name === 'AbortError') return; } }
    try { await navigator.clipboard.writeText(`${text}\n${url}`); O.toast('📍 招待の文をコピーしました。Chatworkなどに貼って送ってください'); } catch { prompt('このURLを送ってください', url); }
  };
  /* 開いた人：キャラを選びおわり、入り方も決まってから、その場所へ。キャラを作って画面が開き直しても、忘れない */
  const box = { get: () => { try { return sessionStorage.getItem('hvo-at'); } catch { return null; } }, set: v => { try { v ? sessionStorage.setItem('hvo-at', v) : sessionStorage.removeItem('hvo-at'); } catch { /* 覚えられなくても動く */ } } };
  let at = new URLSearchParams(location.search).get('at'); if (at) { history.replaceState(null, '', location.pathname); box.set(at); } else at = box.get();
  const m = /^(-?\d{1,2}(?:\.\d)?)_(-?\d{1,2}(?:\.\d)?)$/.exec(at ?? ''); if (!m) { box.set(''); return; }
  let calm = 0; const wait = setInterval(() => {
    calm = Q.me() && Q.entered() && !O.picking() && !document.querySelector('dialog[open]') ? calm + 1 : 0; if (calm < 3) return; clearInterval(wait); box.set(''); if (!Q.has('invite')) return;
    const r = O.arrive(+m[1], +m[2]); if (r === 'door') return;
    let n = 0; const look = setInterval(() => { // 相手の姿が届くまで、少し待つ
      const near = O.nearby(6).map(id => Q.san(Q.nameOf(id))); if (!near.length && ++n < 10) return; clearInterval(look);
      O.toast(near.length ? `📍 ${near.slice(0, 2).join('と')}のところに着きました` : `📍 ${O.placeName()}に着きました。招待した人は、もう別の場所にいるかもしれません。「仲間と部屋」でさがせます`);
    }, 500);
  }, 400);
})();
