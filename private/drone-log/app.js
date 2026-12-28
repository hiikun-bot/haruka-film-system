/* 🚁 飛行日誌の画面（ADR 076）。検査と計算は core.js（utils/drone-log.js）と共通 */
(function () {
  'use strict';
  const D = window.DroneLog;
  const API = '/api/haruka/drone-log';
  const $ = id => document.getElementById(id);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const jst = () => new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Tokyo' });
  const today = () => jst().slice(0, 10);
  const now = () => jst().slice(11, 16);
  const jdate = d => (d ? d.replace(/-/g, '/') : '');

  async function api(path, method, body) {
    let res;
    try { res = await fetch(API + path, { method: method || 'GET', headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body) }); } catch (_) { throw Object.assign(new Error('通信できませんでした。電波の状態を確認してください'), { status: 0 }); }
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(res.status === 401 ? 'ログインが切れています。ログインし直してください' : json.error || 'うまくいきませんでした'), { status: res.status });
    return json;
  }
  let toastTimer;
  function toast(msg) { $('toast').textContent = msg; $('toast').hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('toast').hidden = true; }, 3500); }

  // ---------- 状態 ----------
  let me = null, aircraft = [], entries = [], cur = '', tab = 'flight';
  // まだ送れていない記録。この端末の、この人の分だけ
  let outbox = [];
  const read = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) || d; } catch (_) { return d; } };
  function write(k, v) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)); return true; } catch (_) { return false; } }
  const boxKey = () => 'drone_log_out_' + me.id;
  const draftKey = kind => `drone_log_draft_${me.id}_${cur}_${kind}`;
  const air = () => aircraft.find(a => a.id === cur);
  /** 届いている記録に、まだ送れていない記録を重ねたもの（いまの機体の分） */
  function rows() {
    const m = new Map(entries.filter(e => e.aircraft_id === cur).map(e => [e.id, e]));
    outbox.filter(o => o.aircraft_id === cur).forEach(o => m.set(o.id, { ...m.get(o.id), ...o, editable: true, waiting: true }));
    return [...m.values()];
  }
  const newest = kind => rows().filter(e => e.kind === kind).sort((a, b) => (a.happened_at < b.happened_at ? 1 : -1));

  async function load() {
    try {
      const r = await api('/');
      me = r.me; aircraft = r.aircraft; entries = r.entries;
    } catch (e) {
      if (!me) $('empty').innerHTML = `<p class="empty">${esc(e.message)}</p><button class="btn line" id="again">もう一度読み込む</button>`, $('again').onclick = load;
      else toast(e.message);
      return;
    }
    outbox = read(boxKey(), []);
    const last = read('drone_log_cur_' + me.id, '');
    if (!air()) cur = aircraft.some(a => a.id === last) ? last : (aircraft.find(a => a.mine) || aircraft[0] || { id: '' }).id;
    draw(); flush();
  }

  // ---------- 送信（送れないものは端末に残し、つながったら送る） ----------
  let flushing = null;
  /** 送信中に呼ばれたら、終わってからもう一度送る */
  function flush() {
    if (!me) return Promise.resolve();
    const p = (flushing || Promise.resolve()).then(send);
    flushing = p;
    return p;
  }
  async function send() {
    let stale = false;
    for (const o of outbox.filter(x => !x.error)) {
      try {
        const saved = await api('/entries/' + o.id, 'PUT', { rev: o.rev, aircraft_id: o.aircraft_id, kind: o.kind, data: o.data });
        entries = entries.filter(e => e.id !== o.id).concat(saved);
        // 送っている間に書き直されていたら、新しいほうは残して次に送る
        const i = outbox.indexOf(o);
        if (i >= 0) outbox.splice(i, 1);
        else { const n = outbox.find(x => x.id === o.id); if (n) n.rev = saved.rev; }
      } catch (e) {
        if (e.status === 0 || e.status === 401 || e.status === 429 || e.status >= 500) break; // あとで送り直す
        o.error = e.message;
        stale = stale || e.status === 409;
      }
      write(boxKey(), outbox);
    }
    // ほかの画面の更新とぶつかったら最新を読み直す。赤い行を開いて保存し直すと、手元の内容で上書きできる
    if (stale) { const r = await api('/').catch(() => null); if (r) { aircraft = r.aircraft; entries = r.entries; } }
    write(boxKey(), outbox);
    draw();
  }
  addEventListener('online', flush);
  document.addEventListener('visibilitychange', () => { if (!document.hidden && outbox.length) flush(); });
  setInterval(() => { if (outbox.some(o => !o.error)) flush(); }, 30000);

  function saveEntry(kind, id, rev, clean) {
    const i = outbox.findIndex(o => o.id === id);
    const o = { id, rev, aircraft_id: cur, kind, data: clean.data, happened_at: clean.happened_at };
    const next = outbox.slice();
    if (i >= 0) next[i] = o; else next.push(o);
    const stored = write(boxKey(), next);
    outbox = next;
    draw();
    return flush().then(() => {
      const left = outbox.find(x => x.id === id);
      if (!left) return toast('保存しました');
      if (left.error) return toast(left.error);
      toast(stored ? 'まだ送れていません。この端末に残し、つながったら送ります' : '送れず、端末にも残せませんでした。画面を閉じずにお待ちください');
    });
  }

  // ---------- 一覧 ----------
  function draw() {
    if (!me) return;
    const a = air(), wait = outbox.length, bad = outbox.filter(o => o.error);
    $('sync').hidden = !wait;
    if (wait) {
      $('sync').innerHTML = bad.length
        ? `保存できなかった記録が${bad.length}件あります。一覧の赤い行を開いて直してください。`
        : `まだ送れていない記録が${wait}件あります。この端末に残っています。<button id="send">いま送る</button>`;
      if ($('send')) $('send').onclick = () => flush().then(() => toast(outbox.length ? 'まだ送れません。電波とログインの状態を確認してください' : '送りました'));
    }
    $('body').hidden = !a;
    if (!a) {
      $('air').innerHTML = '';
      $('empty').innerHTML = '<p class="empty">はじめに、飛ばすドローンを登録してください。登録記号と製造番号があると、国の様式がそのまま埋まります。</p><button class="btn main" id="first">機体を登録する</button>';
      $('first').onclick = () => aircraftForm();
      return;
    }
    $('empty').innerHTML = '';
    write('drone_log_cur_' + me.id, cur);
    const all = rows(), t = today();
    const permits = all.filter(e => e.kind === 'permit' && e.data.state === D.PERMIT_STATES[2] && e.data.until >= t).sort((x, y) => (x.data.until < y.data.until ? 1 : -1));
    const checked = all.some(e => e.kind === 'daily' && e.data.date === t);
    $('air').innerHTML = `<div class="air-row"><select id="pick" aria-label="機体">${aircraft.map(x => `<option value="${x.id}" ${x.id === cur ? 'selected' : ''}>${esc(x.data.name)}${x.mine ? '' : '（共有）'}</option>`).join('')}</select>
      ${a.mine ? '<button class="btn small" id="a-edit">機体の情報</button>' : ''}<button class="btn small" id="a-new">機体を足す</button></div>
      <dl class="facts"><div><dt>総飛行時間</dt><dd>${D.hm(D.totalMinutes(a, all))}</dd></div><div><dt>今日の点検</dt><dd>${checked ? '記録ずみ' : 'まだ'}</dd></div>
      <div><dt>許可の期限</dt><dd>${permits[0] ? `${jdate(permits[0].data.until)}（あと${D.daysLeft(permits[0].data.until, t)}日）` : '登録なし'}</dd></div></dl>
      ${a.data.note ? `<details class="specs"><summary>機体のスペックとメモ</summary><p>${esc(a.data.note)}</p></details>` : ''}`;
    $('pick').onchange = e => { cur = e.target.value; draw(); };
    if ($('a-edit')) $('a-edit').onclick = () => aircraftForm(a);
    $('a-new').onclick = () => aircraftForm();

    document.querySelectorAll('.tabs button').forEach(b => b.setAttribute('aria-selected', b.dataset.tab === tab));
    const draft = read(draftKey(tab), null);
    $('b-new').textContent = draft ? '書きかけの続きを書く' : { flight: '飛行を記録する', daily: '飛ばす前の点検を始める', maintenance: '点検整備を記録する', permit: '申請・許可を登録する' }[tab];
    $('b-paper').hidden = tab === 'permit';
    const list = tab === 'flight' ? D.withTotals(a, all).reverse() : newest(tab);
    $('list').innerHTML = list.map(e => {
      const d = e.data;
      const flag = e.error ? `<small class="bad">保存できていません：${esc(e.error)}</small>` : e.waiting ? '<small class="wait">まだ送れていません</small>' : '';
      let main, num = '';
      if (tab === 'flight') {
        main = `<b>${esc(d.purpose)}・${esc(d.takeoff_place)}</b><small>${esc(d.pilot)}　${d.takeoff}〜${d.landing}${d.special.length ? '　' + esc(d.special.join('、')) : ''}</small>${d.safety ? `<small class="bad">安全に影響のあった事項：${esc(d.safety)}</small>` : ''}${d.defect ? `<small class="${d.defect_fix ? '' : 'bad'}">不具合${d.defect_fix ? '（処置ずみ）' : ''}：${esc(d.defect)}</small>` : ''}`;
        num = `<b>${d.minutes}分</b><small>累計 ${D.hm(e.total)}</small>`;
      } else if (tab === 'daily') {
        const ng = D.CHECKS.filter(c => !d.checks[c[0]].ok);
        main = `<b>${esc(d.place)}</b><small>${esc(d.inspector)}</small>`;
        num = ng.length ? `<b class="bad">異常 ${ng.length}件</b>` : '<b>すべて正常</b>';
      } else if (tab === 'maintenance') {
        main = `<b>${esc(d.work)}</b><small>${esc(d.reason)}　${esc(d.inspector)}</small>`;
      } else {
        const over = d.state === D.PERMIT_STATES[2] && d.until < today();
        main = `<b>${esc(d.title)}</b><small>${esc(d.number)}${d.from ? `　${jdate(d.from)}〜${jdate(d.until)}` : ''}</small>`;
        num = `<b class="${over ? 'bad' : ''}">${over ? '期限切れ' : esc(d.state)}</b>`;
      }
      return `<button class="row" data-id="${e.id}"><time>${jdate(d.date)}</time><div class="main">${main}${flag}</div><div class="num">${num}</div></button>`;
    }).join('') || `<p class="empty">${{ flight: 'まだ飛行の記録がありません。電源を入れてから切るまでを1件として書きます。', daily: 'まだ点検の記録がありません。飛ばす前に、12の項目を確かめます。', maintenance: 'まだ点検整備の記録がありません。修理や部品の交換、定期点検をしたときに書きます。', permit: 'まだ申請・許可の登録がありません。許可番号と期間を入れると、期限と使える飛び方が分かります。' }[tab]}</p>`;
  }
  document.querySelector('.tabs').onclick = e => { const b = e.target.closest('[data-tab]'); if (b) { tab = b.dataset.tab; draw(); } };
  $('list').onclick = e => { const b = e.target.closest('[data-id]'); if (b) entryForm(tab, rows().find(x => x.id === b.dataset.id)); };
  $('b-new').onclick = () => entryForm(tab);

  // ---------- 入力の窓 ----------
  /** submit が投げたエラーは窓の中に出し、閉じない */
  function dialog(title, html, submit, onDelete, delLabel = '削除') {
    const d = $('dlg');
    d.innerHTML = `<form novalidate><h2>${esc(title)}</h2>${html}<p class="err" role="alert" hidden></p><div class="dlg-btns">${onDelete ? '<button type="button" class="btn small danger" data-del>' + delLabel + '</button>' : ''}<button type="button" class="btn small line" data-x>${submit ? 'やめる' : '閉じる'}</button>${submit ? '<button class="btn small main" data-ok>保存する</button>' : ''}</div></form>`;
    const f = d.querySelector('form'), er = f.querySelector('.err');
    const run = (btn, fn) => async () => {
      btn.disabled = true; er.hidden = true;
      try { await fn(); d.close(); } catch (x) { er.textContent = x.message; er.hidden = false; er.scrollIntoView({ block: 'nearest' }); btn.disabled = false; }
    };
    f.querySelector('[data-x]').onclick = () => d.close();
    f.onsubmit = e => { e.preventDefault(); if (submit) run(f.querySelector('[data-ok]'), submit)(); };
    if (onDelete) f.querySelector('[data-del]').onclick = run(f.querySelector('[data-del]'), onDelete);
    if (!submit) f.querySelectorAll('input,textarea,select').forEach(x => { x.disabled = true; });
    d.onclose = draw;
    d.showModal(); d.scrollTop = 0;
    return f;
  }
  const inp = (name, label, v, o = '') => `<label>${label}<input name="${name}" value="${esc(v)}" ${o}></label>`;
  const area = (name, label, v, o = '') => `<label>${label}<textarea name="${name}" rows="2" maxlength="2000" ${o}>${esc(v)}</textarea></label>`;
  const chips = v => `<div class="chips">${D.SPECIALS.map(s => `<label><input type="checkbox" name="special" value="${esc(s)}" ${(v || []).includes(s) ? 'checked' : ''}>${esc(s)}</label>`).join('')}</div>`;
  const place = (name, label, v) => `<div class="with">${inp(name, label, v, 'maxlength="200" placeholder="例：神奈川県三浦市三崎町城ヶ島"')}<button type="button" class="btn small line" data-here="${name}">現在地</button></div>`;

  function aircraftForm(a) {
    const d = a ? a.data : { type: '回転翼航空機（マルチローター）' };
    const base = d.base_minutes || 0;
    const f = dialog(a ? '機体の情報' : '機体を登録する', `
      ${inp('name', '機体の名前（画面に出る呼び名）', d.name, 'maxlength="200" placeholder="例：Mini 5 Pro"')}
      <div class="two">${inp('maker', '設計製造者', d.maker, 'placeholder="例：DJI"')}${inp('model', '型式（モデル）', d.model)}</div>
      ${inp('type', '種類', d.type)}
      <div class="two">${inp('registration_no', '登録記号（JU…）', d.registration_no, 'autocapitalize="characters"')}${inp('serial_no', '製造番号', d.serial_no)}</div>
      <h3>この日誌を使い始める前の飛行時間</h3>
      <p class="hint">DJI Fly などのアプリに出る、この機体の合計です。分からなければ 0 のままで、あとから直せます。</p>
      <div class="two">${inp('base_h', '時間', Math.floor(base / 60), 'type="number" min="0" inputmode="numeric"')}${inp('base_m', '分', base % 60, 'type="number" min="0" max="59" inputmode="numeric"')}</div>
      <h3>型式認証・機体認証（受けているときだけ）</h3>
      <div class="two">${inp('type_cert_no', '型式認証書番号', d.type_cert_no)}${inp('body_cert_class', '機体認証の区分', d.body_cert_class)}${inp('body_cert_no', '機体認証書番号', d.body_cert_no)}${inp('body_cert_until', '機体認証の期限', d.body_cert_until, 'type="date"')}</div>
      ${area('note', 'スペックとメモ（重さ・飛行時間・カメラなど。日誌の画面で開いて読めます）', d.note)}
      <div class="chips"><label><input type="checkbox" name="shared" ${a && a.shared ? 'checked' : ''}>ほかのメンバーも見る・記録を足せるようにする</label></div>
      <p class="hint">オフのあいだは、あなただけに見えます。オンにすると、ログインしたメンバー全員に見えます（技能証明の番号は見えません）。</p>`,
    async () => {
      const v = Object.fromEntries(new FormData(f));
      v.base_minutes = Number(v.base_h || 0) * 60 + Number(v.base_m || 0);
      const c = D.cleanAircraft(v);
      if (c.error) throw new Error(c.error);
      const id = a ? a.id : newId;
      const saved = await api('/aircraft/' + id, 'PUT', { rev: a ? a.rev : 0, data: c.data, shared: f.elements.shared.checked });
      aircraft = aircraft.filter(x => x.id !== id).concat(saved); cur = id;
      toast('機体を保存しました');
    },
    a && (async () => {
      const n = rows().length;
      if (!confirm(`「${a.data.name}」を削除します。${n ? `この機体の記録${n}件も見えなくなります。` : ''}\n飛行日誌は、機体が登録されている間は残しておく決まりです。削除してよいですか？`)) throw new Error('削除をやめました');
      await api('/aircraft/' + a.id, 'DELETE');
      aircraft = aircraft.filter(x => x.id !== a.id); outbox = outbox.filter(o => o.aircraft_id !== a.id); write(boxKey(), outbox);
      cur = (aircraft[0] || { id: '' }).id; toast('削除しました');
    }));
    const newId = crypto.randomUUID();
  }

  function entryForm(kind, e) {
    const all = rows(), a = air();
    const canEdit = !e || e.editable;
    const draft = e ? null : read(draftKey(kind), null);
    const lastOf = k => newest(k)[0]?.data || {};
    // 新しい記録は、前回と同じになりやすい項目を先に入れておく
    const id = e ? e.id : (draft && draft.id) || crypto.randomUUID();
    let d = e ? e.data : draft && draft.data;
    if (!d) {
      const mine = newest(kind).find(x => x.created_by === me.id)?.data || {};
      d = { date: today() };
      if (kind === 'flight') Object.assign(d, { pilot: mine.pilot || me.name, pilot_license: mine.pilot_license, purpose: mine.purpose || '空撮', special: mine.special, takeoff_place: lastOf('daily').date === today() ? lastOf('daily').place : '' });
      if (kind === 'daily') Object.assign(d, { time: now(), inspector: mine.inspector || me.name });
      if (kind === 'maintenance') Object.assign(d, { inspector: mine.inspector || me.name, total_minutes: D.totalMinutes(a, all) });
      if (kind === 'permit') Object.assign(d, { state: '準備中', pilots: me.name });
    }
    const opt = (list, v) => list.map(x => `<option ${x === v ? 'selected' : ''}>${esc(x)}</option>`).join('');
    const html = {
      flight: () => `
        ${inp('date', '飛行した日', d.date, 'type="date"')}
        <div class="stamp"><div><button type="button" class="btn main" data-now="takeoff">離陸</button>${inp('takeoff', '離陸の時刻', d.takeoff, 'type="time"')}</div>
        <div><button type="button" class="btn main" data-now="landing">着陸</button>${inp('landing', '着陸の時刻', d.landing, 'type="time"')}</div></div>
        <p class="calc" id="calc"></p>
        ${place('takeoff_place', '離陸した場所', d.takeoff_place)}${place('landing_place', '着陸した場所', d.landing_place)}
        <button type="button" class="btn small line" id="same">着陸した場所を、離陸と同じにする</button>
        <div class="two">${inp('pilot', '操縦した人（氏名）', d.pilot)}${canEdit ? inp('pilot_license', '技能証明書番号（あれば）', d.pilot_license) : ''}</div>
        <label>飛行の目的<input name="purpose" list="purposes" value="${esc(d.purpose)}"></label><datalist id="purposes">${D.PURPOSES.map(x => `<option value="${esc(x)}">`).join('')}</datalist>
        ${area('route', '飛んだ経路・内容', d.route, 'placeholder="例：岬の上空を往復、海側を撮影"')}
        <div class="field">特定飛行（当てはまるものすべて）${chips(d.special)}</div>
        <div id="permit"></div>
        <label>使った許可の番号<input name="permit_no" list="permits" value="${esc(d.permit_no)}"></label><datalist id="permits">${all.filter(x => x.kind === 'permit' && x.data.number).map(x => `<option value="${esc(x.data.number)}">`).join('')}</datalist>
        ${area('safety', '飛行の安全に影響のあった事項（なければ空のまま）', d.safety)}
        ${area('defect', '機体の不具合（なければ空のまま）', d.defect)}
        <div id="fix" ${d.defect ? '' : 'hidden'}><div class="two">${inp('defect_date', '不具合が出た日', d.defect_date, 'type="date"')}${inp('defect_fix_date', '処置した日', d.defect_fix_date, 'type="date"')}</div>${area('defect_fix', '処置の内容', d.defect_fix)}${inp('defect_checker', '確認した人', d.defect_checker)}</div>`,
      daily: () => `
        <div class="two">${inp('date', '点検した日', d.date, 'type="date"')}${inp('time', '時刻', d.time, 'type="time"')}</div>
        ${place('place', '点検した場所', d.place)}${inp('inspector', '点検した人（氏名）', d.inspector)}
        <h3>点検の項目</h3>${canEdit ? '<button type="button" class="btn small line" id="rest">残りを「正常」にする</button>' : ''}
        ${D.CHECKS.map(([k, g, l]) => { const c = (d.checks || {})[k] || {}; return `<div class="check"><div class="check-in"><p><small>${esc(g)}</small>${esc(l)}</p><div class="ok-ng"><label><input type="radio" name="c_${k}" value="ok" ${c.ok === true ? 'checked' : ''}> 正常</label><label><input type="radio" name="c_${k}" value="ng" ${c.ok === false ? 'checked' : ''}> 異常</label></div></div><input name="n_${k}" aria-label="${esc(l)}の備考" placeholder="どんな様子か（異常のときは必ず）" value="${esc(c.note)}" ${c.ok === false || c.note ? '' : 'hidden'}></div>`; }).join('')}
        ${area('note', '特記事項（飛行後の点検で気づいたことも、ここに）', d.note)}`,
      maintenance: () => `
        <div class="two">${inp('date', '実施した日', d.date, 'type="date"')}${inp('total_h', 'そのときの総飛行時間（時間:分）', d.total_minutes == null ? '' : D.hm(d.total_minutes), 'placeholder="例：12:30"')}</div>
        ${area('work', '点検・修理・改造・整備の内容（交換した部品の名前も）', d.work)}${area('reason', '実施した理由', d.reason)}
        ${place('place', '実施した場所', d.place)}${inp('inspector', '実施した人（氏名）', d.inspector)}${area('note', '備考（次にやる時期など）', d.note)}`,
      permit: () => `
        ${inp('title', '申請の名前', d.title, 'placeholder="例：全国包括（目視外・夜間・人口集中地区）"')}
        <div class="two">${inp('date', '申請した日（準備中は今日）', d.date, 'type="date"')}<label>状態<select name="state">${opt(D.PERMIT_STATES, d.state)}</select></label></div>
        ${inp('number', '許可・承認の番号', d.number)}
        <div class="two">${inp('from', '期間のはじまり', d.from, 'type="date"')}${inp('until', '期間のおわり', d.until, 'type="date"')}</div>
        ${inp('area', '飛ばせる場所', d.area, 'placeholder="例：日本全国"')}${inp('pilots', '操縦する人', d.pilots)}
        <div class="field">許可に入っている飛び方${chips(d.special)}</div>
        ${inp('url', '許可書の置き場所（Googleドライブなどのリンク）', d.url, 'type="url" placeholder="https://"')}${d.url ? `<p class="hint"><a href="${esc(d.url)}" target="_blank" rel="noopener">許可書を開く</a></p>` : ''}
        ${area('note', 'メモ', d.note)}
        <p class="hint">申請と、飛ばす前の「飛行計画の通報」は、国のシステムで行います。<a href="https://www.ossportal.dips.mlit.go.jp/portal/top/" target="_blank" rel="noopener">DIPS 2.0 を開く</a></p>`,
    }[kind]();
    const collect = () => {
      const fd = new FormData(f), v = Object.fromEntries(fd);
      if (kind === 'flight' || kind === 'permit') v.special = fd.getAll('special');
      if (kind === 'flight' && !v.defect.trim()) for (const k of ['defect_date', 'defect_fix_date', 'defect_fix', 'defect_checker']) v[k] = '';
      if (kind === 'daily') {
        v.checks = {};
        for (const [k] of D.CHECKS) { v.checks[k] = { ok: v['c_' + k] === 'ok' ? true : v['c_' + k] === 'ng' ? false : null, note: v['n_' + k] }; delete v['c_' + k]; delete v['n_' + k]; }
      }
      if (kind === 'maintenance') {
        const m = /^(\d+)[:：]([0-5]?\d)$/.exec(v.total_h.trim());
        v.total_minutes = v.total_h.trim() ? (m ? Number(m[1]) * 60 + Number(m[2]) : NaN) : null;
      }
      return v;
    };
    const f = dialog(`${D.KINDS[kind]}${e ? '' : 'を書く'}`, html, canEdit && (async () => {
      const v = collect();
      if (Number.isNaN(v.total_minutes)) throw new Error('総飛行時間は「12:30」の形で入れてください');
      const c = D.cleanEntry(kind, v);
      if (c.error) throw new Error(c.error);
      if (!e) write(draftKey(kind), null);
      const held = e && e.error && entries.find(x => x.id === id);
      saveEntry(kind, id, held ? held.rev : e ? e.rev : 0, c);
    }), draft ? async () => { write(draftKey(kind), null); } : e && canEdit && (async () => {
      if (!confirm('この記録を削除します。よろしいですか？')) throw new Error('削除をやめました');
      // まだ一度も届いていない記録は、端末の控えを消すだけでよい
      if (entries.some(x => x.id === id)) await api('/entries/' + id, 'DELETE');
      else if (e.waiting) await api('/entries/' + id, 'DELETE').catch(x => { if (x.status !== 404) throw x; });
      entries = entries.filter(x => x.id !== id); outbox = outbox.filter(x => x.id !== id); write(boxKey(), outbox);
      toast('削除しました');
    }), draft ? '書きかけを捨てる' : '削除');
    const el = f.elements;

    /** 計算や注意書きを出し直す。新しい記録は、書いた分をそのたびに端末へ残す */
    function refresh(first) {
      if (kind === 'flight') {
        const m = D.minutes(el.takeoff.value, el.landing.value);
        $('calc').textContent = m == null ? '' : `飛行時間 ${m}分${el.landing.value < el.takeoff.value ? '（日付をまたいだ飛行として計算）' : ''}`;
        $('fix').hidden = !el.defect.value.trim();
        const sp = [...f.querySelectorAll('[name=special]:checked')].map(x => x.value);
        const ok = sp.length && el.date.value ? D.permitsFor(all, el.date.value, sp) : [];
        $('permit').innerHTML = !sp.length || ok.length ? '' : '<p class="warn">選んだ飛び方をすべて含む、この日に使える許可が、「申請と許可」に見つかりません。許可を確かめてください。</p>';
        if (!first && ok.length && !el.permit_no.value) el.permit_no.value = ok[0].data.number;
      }
      if (kind === 'daily') D.CHECKS.forEach(([k]) => { if (el['c_' + k].value === 'ng') el['n_' + k].hidden = false; });
      if (!e && !first) write(draftKey(kind), { id, data: collect() });
    }
    f.oninput = () => refresh();
    f.addEventListener('click', ev => {
      const b = ev.target.closest('button'); if (!b) return;
      if (b.dataset.now) { el[b.dataset.now].value = now(); if (b.dataset.now === 'takeoff' && !e) el.date.value = today(); refresh(); }
      if (b.id === 'same') { el.landing_place.value = el.takeoff_place.value; refresh(); }
      if (b.id === 'rest') { D.CHECKS.forEach(([k]) => { if (!el['c_' + k].value) el['c_' + k].value = 'ok'; }); refresh(); }
      if (b.dataset.here) here(b, el[b.dataset.here], refresh);
    });
    if (!canEdit) f.querySelectorAll('[data-now],[data-here],#same').forEach(x => { x.hidden = true; });
    refresh(true);
  }
  /** 現在地を緯度・経度で入れる（国の要領で、場所は緯度経度でもよい） */
  function here(btn, input, done) {
    if (!navigator.geolocation) return toast('この端末では現在地を使えません');
    btn.disabled = true; btn.textContent = '取得中';
    const end = () => { btn.disabled = false; btn.textContent = '現在地'; };
    navigator.geolocation.getCurrentPosition(p => { input.value = `北緯${p.coords.latitude.toFixed(5)} 東経${p.coords.longitude.toFixed(5)}`; end(); done(); },
      () => { end(); toast('現在地を取れませんでした。場所の名前を入れてください'); }, { enableHighAccuracy: true, timeout: 15000 });
  }

  // ---------- 国の様式（画面で見せる・印刷・PDF） ----------
  $('b-paper').onclick = () => {
    const own = newest(tab).map(e => e.data.date);
    paper(own.length ? own[own.length - 1] : today(), today());
  };
  function paper(from, to) {
    const a = air(), d = a.data, all = rows();
    const hit = e => e.data.date >= from && e.data.date <= to;
    const asc = kind => newest(kind).filter(hit).reverse();
    const head = `<table><tbody><tr><th>登録記号</th><td>${esc(d.registration_no)}</td><th>種類・型式</th><td>${esc([d.type, d.model].filter(Boolean).join('　'))}</td></tr>
      <tr><th>設計製造者・製造番号</th><td>${esc([d.maker, d.serial_no].filter(Boolean).join('　'))}</td><th>型式認証書番号</th><td>${esc(d.type_cert_no || '該当なし')}</td></tr>
      <tr><th>機体認証の区分・番号</th><td colspan="3">${esc([d.body_cert_class, d.body_cert_no].filter(Boolean).join('　') || '該当なし')}</td></tr></tbody></table>`;
    const sheet = (title, body) => `<section class="sheet"><h2>${title}</h2>${head}<div class="scroll">${body}</div></section>`;
    let html;
    if (tab === 'flight') {
      const list = D.withTotals(a, all).filter(hit);
      const defects = list.filter(e => e.data.defect);
      html = sheet('無人航空機の飛行記録', `<table class="wide"><thead><tr><th>飛行年月日</th><th>飛行させた者の氏名<br>（技能証明書番号）</th><th>飛行概要</th><th>離陸場所</th><th>着陸場所</th><th>離陸時刻</th><th>着陸時刻</th><th>飛行時間</th><th>総飛行時間</th><th>飛行の安全に影響のあった事項</th></tr></thead><tbody>
        ${list.map(({ data: x, total }) => `<tr><td>${jdate(x.date)}</td><td>${esc(x.pilot)}${x.pilot_license ? `\n（${esc(x.pilot_license)}）` : ''}</td><td>${esc([x.purpose, x.route, x.special.length ? '特定飛行：' + x.special.join('、') : '', x.permit_no].filter(Boolean).join('\n'))}</td><td>${esc(x.takeoff_place)}</td><td>${esc(x.landing_place)}</td><td>${x.takeoff}</td><td>${x.landing}</td><td>${x.minutes}分</td><td>${D.hm(total)}</td><td>${esc(x.safety || 'なし')}</td></tr>`).join('')}</tbody></table>
        <table class="wide"><thead><tr><th>不具合の発生年月日</th><th>不具合事項</th><th>処置年月日</th><th>処置その他</th><th>確認者</th></tr></thead><tbody>${defects.map(({ data: x }) => `<tr><td>${jdate(x.defect_date || x.date)}</td><td>${esc(x.defect)}</td><td>${jdate(x.defect_fix_date)}</td><td>${esc(x.defect_fix)}</td><td>${esc(x.defect_checker)}</td></tr>`).join('') || '<tr><td colspan="5">なし</td></tr>'}</tbody></table>`);
    } else if (tab === 'daily') {
      html = asc('daily').map(({ data: x }) => sheet('無人航空機の日常点検記録', `<table><tbody><tr><th>実施年月日</th><td>${jdate(x.date)} ${x.time}</td><th>実施場所</th><td>${esc(x.place)}</td><th>実施者</th><td>${esc(x.inspector)}</td></tr></tbody></table>
        <table><thead><tr><th>点検項目</th><th>点検内容</th><th>結果</th><th>備考</th></tr></thead><tbody>${D.CHECKS.map(([k, g, l]) => `<tr><td>${esc(g)}</td><td>${esc(l)}</td><td>${x.checks[k].ok ? '正常' : '異常'}</td><td>${esc(x.checks[k].note)}</td></tr>`).join('')}<tr><th>特記事項</th><td colspan="3">${esc(x.note)}</td></tr></tbody></table>`)).join('') || sheet('無人航空機の日常点検記録', '<p>この期間の記録はありません。</p>');
    } else {
      const shime = '<tr>' + '<td class="shime">〆</td>'.repeat(7) + '</tr>';
      html = sheet('無人航空機の点検整備記録', `<table class="wide"><thead><tr><th>実施年月日</th><th>総飛行時間</th><th>点検、修理、改造及び整備の内容</th><th>実施理由</th><th>実施場所</th><th>実施者</th><th>備考</th></tr></thead><tbody>${shime}
        ${asc('maintenance').map(({ data: x }) => `<tr><td>${jdate(x.date)}</td><td>${x.total_minutes == null ? '' : D.hm(x.total_minutes)}</td><td>${esc(x.work)}</td><td>${esc(x.reason)}</td><td>${esc(x.place)}</td><td>${esc(x.inspector)}</td><td>${esc(x.note)}</td></tr>${shime}`).join('')}</tbody></table>`);
    }
    const wait = outbox.some(o => o.aircraft_id === cur) ? '<p class="warn">まだ送れていない記録も、この中に含まれています。</p>' : '';
    $('paper').innerHTML = `<div class="paper-bar"><label>はじめの日<input type="date" id="p-from" value="${from}"></label><label>おわりの日<input type="date" id="p-to" value="${to}"></label><button class="btn small main" id="p-print">印刷・PDFで保存</button><button class="btn small line" id="p-close">閉じる</button></div>${wait}${html}`;
    $('app').hidden = true; $('paper').hidden = false; scrollTo(0, 0);
    document.title = `${D.KINDS[tab]}_${d.name}_${from}_${to}`;
    const re = () => { if ($('p-from').value && $('p-to').value) paper($('p-from').value, $('p-to').value); };
    $('p-from').onchange = re; $('p-to').onchange = re;
    $('p-print').onclick = () => print();
    $('p-close').onclick = () => { $('paper').hidden = true; $('app').hidden = false; document.title = '飛行日誌｜HARUKA FILM'; };
  }

  load();
})();
