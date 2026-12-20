// public/js/cd-auto-submit.js
// クリエイティブ詳細: 納品ファイルのアップロードに続けて「チェック依頼」まで送るパネル。
//
// 背景（2026-12-20 さとるさん指示）: アップロードが終わるまで画面で待ち、そのあと連絡文を書いて
// 「提出」→ 担当者選び、という手数が毎回かかっていた。アップロードの途中で
// 「終わったら ◯◯さんへ送りますか？」と文面の下書きつきで聞き、「はい」なら終わった瞬間に送る。
//
// 守っていること
//   ・出すかどうかは、画面下の「次へ」ボタンと同じ判定を使う（表示されていて、行き先が Dチェック / Pチェック のときだけ）。
//     以前あった「Dチェックを行いますか？」バーは、Wチェック対象でも Dチェックと出る誤りで廃止された。
//     このパネルは自分で工程を決めないので、同じ誤りは起きない。役割での出し分けも足していない（ADR 015）。
//   ・送る処理は、担当者選びの画面と同じ saveCreativeDetail(行き先, { director_user_ids / producer_user_ids })。
//   ・アップロードが失敗・キャンセルしたら送らない。別のクリエイティブを開いていたら送らない。
//   ・ここで例外が出ても、アップロード本体を止めない（呼び出し口はすべて try/catch）。
//   ・判定と文面の下書きは utils/upload-submit.js（/js/upload-submit.js・jest あり）。
(function () {
  'use strict';

  let st = null; // { creativeId, status, target, kind, mainId, subIds, checked:Set, text, reserved, uploaded, sending, dismissed, changeOpen }

  const U = () => (typeof UploadSubmitUtils !== 'undefined' ? UploadSubmitUtils : null);
  const cur = () => (typeof currentCreativeDetail !== 'undefined' ? currentCreativeDetail : null);
  const h = (s) => (typeof esc === 'function' ? esc(String(s == null ? '' : s)) : String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])));
  const toast = (msg, type) => { try { if (typeof showToast === 'function') showToast(msg, type); } catch (_) {} };
  const panel = () => document.getElementById('cd-autosubmit-panel');

  // 画面下の「次へ」ボタンが出ているときだけ、その行き先を返す
  function nextTarget() {
    const btn = document.getElementById('cd-next-step-btn');
    if (!btn || btn.style.display === 'none') return null;
    return (btn.dataset && btn.dataset.target) || null;
  }

  function planNow(creative) {
    const c = creative || cur();
    if (!c || !U()) return null;
    return U().planFor({ status: c.status, target: nextTarget(), project: c.projects || {} });
  }

  function userOf(id) {
    const proj = (cur() && cur().projects) || {};
    const embedded = [proj.director, proj.producer]
      .concat(Array.isArray(proj.sub_directors) ? proj.sub_directors : [])
      .concat(Array.isArray(proj.sub_producers) ? proj.sub_producers : [])
      .filter(Boolean);
    const hit = embedded.find(u => u.id === id);
    if (hit) return hit;
    const members = (typeof allMembers !== 'undefined' && Array.isArray(allMembers)) ? allMembers : [];
    return members.find(m => m && m.id === id) || null;
  }
  const listName = (u) => (typeof NameDisplay !== 'undefined' ? NameDisplay.full(u) : (u.nickname || u.full_name || ''));
  const callName = (u) => `${typeof NameDisplay !== 'undefined' ? NameDisplay.short(u) : (u.nickname || u.full_name || '')}さん`;

  function recipientIds() {
    return [st.mainId].concat(st.subIds.filter(id => st.checked.has(id)));
  }

  // 前回の修正指示（往復履歴のいちばん新しい「修正依頼」）
  function latestInstruction() {
    const rounds = (typeof _cdRoundsCache !== 'undefined' && Array.isArray(_cdRoundsCache)) ? _cdRoundsCache : [];
    for (let i = rounds.length - 1; i >= 0; i--) {
      if (rounds[i] && rounds[i].kind === 'revise' && rounds[i].comment) return rounds[i].comment;
    }
    return (cur() && cur().director_comment) || '';
  }

  // 相手へ送る連絡が入る欄（初稿=コメント欄 / 修正版=連絡・確認事項）
  const fieldFor = (kind) => document.getElementById(kind === 'revision' ? 'cd-editor-reply' : 'cd-comment-field');

  function reset() {
    st = null;
    const el = panel();
    if (el) { el.style.display = 'none'; el.innerHTML = ''; }
  }

  function render() {
    const el = panel();
    if (!el) return;
    const c = cur();
    if (!st || st.dismissed || !c || c.id !== st.creativeId) { el.style.display = 'none'; el.innerHTML = ''; return; }
    const roleLabel = st.target === 'Pチェック' ? 'プロデューサー' : 'ディレクター';
    const names = recipientIds().map(userOf).filter(Boolean);
    const chip = (u, main) => `<span style="display:inline-flex;align-items:center;gap:4px;background:#fff;border:1px solid var(--border);border-radius:999px;padding:2px 10px;font-size:12px">${main ? '⭐ ' : ''}${h(listName(u))}</span>`;
    const chips = names.map((u, i) => chip(u, i === 0)).join(' ');

    if (st.sending) {
      el.innerHTML = `<div style="font-size:13px;font-weight:600;color:var(--em-dark)">📨 ${h(st.target)} の依頼を送っています…</div>`;
      el.style.display = '';
      return;
    }
    if (st.reserved) {
      el.innerHTML = `
        <div style="font-size:13px;font-weight:600;color:var(--em-dark);margin-bottom:6px">✅ アップロードが終わったら、${h(st.target)} の依頼を送ります</div>
        <div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;font-size:12px;color:var(--text-muted);margin-bottom:8px">送り先：${chips}</div>
        <div style="font-size:12px;color:var(--text-muted);margin-bottom:10px">この画面は開いたままにしてください。ほかのタブやアプリで作業していて大丈夫です。</div>
        <button type="button" class="btn" onclick="cdAutoSubmitUndo()" style="font-size:12px;padding:5px 12px">予約を取り消す</button>`;
      el.style.display = '';
      return;
    }

    const title = st.uploaded
      ? `アップロードが終わりました。${h(st.target)} の依頼を送りますか？`
      : `アップロードが終わったら、${h(st.target)} の依頼を送りますか？`;
    const subs = st.subIds.map(userOf).filter(Boolean);
    const changeLink = subs.length
      ? `<button type="button" onclick="cdAutoSubmitToggleChange()" style="background:none;border:none;color:var(--em-dark);font-size:12px;text-decoration:underline;cursor:pointer;padding:0">${st.changeOpen ? '閉じる' : '変更'}</button>`
      : '';
    const changeBox = (st.changeOpen && subs.length) ? `
        <div style="background:#fff;border:1px solid var(--border);border-radius:8px;padding:8px 12px;margin-bottom:8px;font-size:12px">
          <div style="color:var(--text-muted);margin-bottom:4px">案件の${roleLabel}（⭐ の方には必ず送ります）</div>
          ${subs.map(u => `<label style="display:flex;align-items:center;gap:6px;padding:2px 0;cursor:pointer"><input type="checkbox" ${st.checked.has(u.id) ? 'checked' : ''} onchange="cdAutoSubmitToggleSub('${h(u.id)}', this.checked)">${h(listName(u))}</label>`).join('')}
          <div style="color:var(--text-muted);margin-top:4px">ほかの方へ送りたいときは「いいえ」を選び、アップロードのあと下のボタンから選んでください。</div>
        </div>` : '';
    const projectName = (c.projects && (c.projects.project_name || c.projects.name)) || '';
    el.innerHTML = `
        <div style="font-size:13px;font-weight:600;color:var(--em-dark);margin-bottom:8px">📨 ${title}</div>
        <div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;font-size:12px;color:var(--text-muted);margin-bottom:6px">送り先：${chips} ${changeLink}</div>
        ${changeBox}
        <div style="font-size:11px;color:var(--text-muted);margin-bottom:8px;word-break:break-all">対象：${h([projectName, c.file_name].filter(Boolean).join(' ／ '))}</div>
        <div style="font-size:12px;font-weight:600;color:var(--text-muted);margin-bottom:4px">送る文面（直せます）</div>
        <textarea class="form-input" id="cd-as-text" rows="5" style="resize:vertical;width:100%;box-sizing:border-box;margin-bottom:10px" oninput="cdAutoSubmitOnText(this.value)">${h(st.text)}</textarea>
        <div style="display:flex;gap:10px;flex-wrap:wrap">
          <button type="button" class="btn-primary" onclick="cdAutoSubmitYes()">${st.uploaded ? 'はい、送る' : 'はい、終わったら送る'}</button>
          <button type="button" class="btn" onclick="cdAutoSubmitNo()">いいえ、あとで</button>
        </div>
        <div style="font-size:11px;color:var(--text-muted);margin-top:8px">「いいえ」のときは、今までどおり下のボタンから送れます。</div>`;
    el.style.display = '';
  }

  // 文面を、相手へ送る連絡の欄へ写す（送るとき・あとで自分で送るとき、どちらでも消えないように）
  function copyTextToField() {
    const f = fieldFor(st.kind);
    if (f) f.value = st.text;
  }

  async function send() {
    const c = cur();
    if (!st || st.sending) return;
    if (!c || c.id !== st.creativeId) {
      toast('別のクリエイティブを開いているため、チェック依頼は送っていません。元のクリエイティブを開いて、下のボタンから送ってください', 'warn');
      reset();
      return;
    }
    const err = U().textError(st.kind, st.text);
    if (err) { st.reserved = false; render(); toast(err, 'warn'); return; }
    st.sending = true;
    render();
    try {
      // 待っている間にほかの人が工程や担当を変えていないか、最新を読んで確かめる（読めなければ保存側の検査に任せる）
      try {
        const res = await apiFetch(`${API}/creatives/${st.creativeId}`);
        if (res.ok) {
          const fresh = await res.json();
          const plan = fresh && fresh.id === st.creativeId
            ? U().planFor({ status: fresh.status, target: st.target, project: fresh.projects || {} })
            : null;
          if (!plan || fresh.status !== st.status || plan.mainId !== st.mainId) {
            toast('工程か担当が変わっているため、チェック依頼は送っていません。画面を開き直して確かめてください', 'warn');
            st.sending = false; st.reserved = false; render();
            return;
          }
        }
      } catch (_) { /* 読めないときは続行 */ }

      copyTextToField();
      const ids = recipientIds();
      const names = ids.map(userOf).filter(Boolean).map(callName);
      const target = st.target;
      const extra = target === 'Pチェック' ? { producer_user_ids: ids } : { director_user_ids: ids };
      const ok = await saveCreativeDetail(target, extra);
      if (ok) {
        toast(U().sentMessage(names, target), 'success');
        reset();
      } else {
        // 保存側がエラーを表示している。パネルは残して、もう一度送るか下のボタンを使えるようにする
        st.sending = false; st.reserved = false; render();
      }
    } catch (e) {
      console.warn('[cd-auto-submit] send failed:', e && e.message ? e.message : e);
      toast('チェック依頼を送れませんでした。下のボタンから送ってください', 'error');
      if (st) { st.sending = false; st.reserved = false; render(); }
    }
  }

  // ===== アップロード側から呼ばれる入口（例外を外へ出さない） =====

  // アップロード開始。出してよい場面ならパネルを出す
  window.cdAutoSubmitOnUploadStart = function () {
    try {
      const c = cur();
      const plan = planNow(c);
      if (!plan || !userOf(plan.mainId)) { reset(); return; }
      const f = fieldFor(plan.kind);
      const typed = (f && f.value ? f.value : '').trim();
      st = {
        creativeId: c.id, status: c.status, target: plan.target, kind: plan.kind,
        mainId: plan.mainId, subIds: plan.subIds.filter(id => !!userOf(id)),
        checked: new Set(plan.subIds), // 担当者選びの画面と同じく、最初は案件の D / P 全員
        // すでに連絡欄に書いてあれば、それをそのまま使う
        text: typed || U().buildDraft({ kind: plan.kind, instruction: latestInstruction() }),
        reserved: false, uploaded: false, sending: false, dismissed: false, changeOpen: false, edited: false,
      };
      render();
    } catch (e) { console.warn('[cd-auto-submit] start:', e); try { reset(); } catch (_) {} }
  };

  // アップロード成功（画面の更新まで済んだ）
  window.cdAutoSubmitMarkUploaded = function () {
    try { if (st) st.uploaded = true; } catch (_) {}
  };

  // アップロードの成否が決まった。失敗・キャンセルなら送らない
  window.cdAutoSubmitOnUploadSettled = function () {
    try {
      if (!st) return;
      if (!st.uploaded) {
        if (st.reserved) toast('アップロードできなかったため、チェック依頼は送っていません', 'warn');
        reset();
        return;
      }
      if (st.reserved) { send(); return; }
      render();
    } catch (e) { console.warn('[cd-auto-submit] settled:', e); }
  };

  // クリエイティブ詳細を開いたとき。アップロード中でなければ、前のパネルは片づける
  // （送ったあと・あとで送ると決めたあとに開き直して、古い「送りますか？」が残らないように）。
  // アップロード中なら状態は残す: 同じクリエイティブなら出し直し、別のクリエイティブなら隠す（予約は send 側で止まる）
  window.cdAutoSubmitOnOpen = function () {
    try {
      const inFlight = (typeof _cdUploadInFlight !== 'undefined') && !!_cdUploadInFlight;
      if (!inFlight && !(st && st.sending)) { reset(); return; }
      render();
    } catch (_) {}
  };

  // アップロードを取り消したときなど、パネルを片づける
  window.cdAutoSubmitReset = function () {
    try { if (!(st && st.sending)) reset(); } catch (_) {}
  };

  window.cdAutoSubmitIsSending = function () { return !!(st && st.sending); };

  // ===== パネルの操作 =====
  window.cdAutoSubmitOnText = function (v) { if (st) { st.text = String(v == null ? '' : v); st.edited = true; } };
  window.cdAutoSubmitToggleChange = function () { if (st) { st.changeOpen = !st.changeOpen; render(); } };
  window.cdAutoSubmitToggleSub = function (id, on) {
    if (!st) return;
    if (on) st.checked.add(id); else st.checked.delete(id);
    render();
  };
  window.cdAutoSubmitYes = function () {
    if (!st || st.sending) return;
    const err = U().textError(st.kind, st.text);
    if (err) { toast(err, 'warn'); const t = document.getElementById('cd-as-text'); if (t) t.focus(); return; }
    copyTextToField();
    if (st.uploaded) { send(); return; }
    st.reserved = true;
    render();
  };
  window.cdAutoSubmitNo = function () {
    if (!st) return;
    // 自分で直した文面だけ連絡欄に残す（あとで下のボタンから送るときに使える）。欄に別の内容があれば上書きしない。
    // 手を付けていない自動の下書きは入れない（入れると、閉じるときに「入力中の内容があります」と聞かれてしまう）
    const f = fieldFor(st.kind);
    if (st.edited && f && !f.value.trim() && st.text.trim()) f.value = st.text;
    st.dismissed = true;
    render();
  };
  window.cdAutoSubmitUndo = function () {
    if (!st || st.sending) return;
    st.reserved = false;
    render();
  };
})();
