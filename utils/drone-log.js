// utils/drone-log.js
// 🚁 飛行日誌の検査と計算（ADR 076）。サーバーと画面（/drone-log/core.js）が同じものを使う。
// 項目は国の「無人航空機の飛行日誌の取扱要領」の様式1〜3にそろえている。日付と時刻はすべて日本時間。
(function (root, make) {
  if (typeof module === 'object' && module.exports) module.exports = make();
  else root.DroneLog = make();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const PURPOSES = ['空撮', '報道取材', '警備', '農林水産業', '測量', '環境調査', '設備メンテナンス', 'インフラ点検・保守', '資材管理', '輸送・宅配', '自然観測', '事故・災害対応等', '趣味', '研究開発', '操縦訓練', 'その他'];
  const SPECIALS = ['空港等周辺', '150m以上', 'DID上空', '夜間', '目視外', '人・物件から30m未満', '催し場所上空', '危険物輸送', '物件投下'];
  // 様式2の点検項目 [キー, 項目, 点検内容]
  const CHECKS = [
    ['body_mount', '機体全般', '機器の取り付け状態（ネジ、コネクタ、ケーブル等）'],
    ['body_look', '機体全般', '外観、損傷、ゆがみ'],
    ['propeller', 'プロペラ', '外観、損傷、ゆがみ'],
    ['frame', 'フレーム', '外観、損傷、ゆがみ'],
    ['link', '通信系統', '機体と操縦装置の通信品質の健全性'],
    ['motor', '推進系統', 'モーター又は発動機の健全性'],
    ['power', '電源系統', '機体及び操縦装置の電源の健全性'],
    ['auto', '自動制御系統', '飛行制御装置の健全性'],
    ['ctrl_look', '操縦装置', '外観'],
    ['ctrl_stick', '操縦装置', 'スティックの健全性'],
    ['ctrl_switch', '操縦装置', 'スイッチの健全性'],
    ['battery', 'バッテリー、燃料', '充電状況、残燃料表示機能の健全性'],
  ];
  const PERMIT_STATES = ['準備中', '申請中', '許可・承認ずみ'];
  const KINDS = { flight: '飛行記録', daily: '日常点検', maintenance: '点検整備', permit: '飛行申請' };

  const str = (v, n = 200) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
  const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
  const isDate = v => /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v;
  const isTime = v => /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
  const safeUrl = v => (/^https:\/\/[^\s<>"']+$/i.test(str(v, 1000)) ? str(v, 1000) : '');
  const jst = (date, time) => new Date(`${date}T${time || '00:00'}:00+09:00`).toISOString();

  /** 離陸から着陸までの分。着陸の時刻のほうが早ければ、日付をまたいだとみなす */
  function minutes(takeoff, landing) {
    if (!isTime(takeoff) || !isTime(landing)) return null;
    const m = t => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
    return (m(landing) - m(takeoff) + 1440) % 1440;
  }

  function cleanAircraft(b) {
    b = isObj(b) ? b : {};
    const d = {};
    for (const k of ['name', 'maker', 'model', 'registration_no', 'serial_no', 'type', 'type_cert_no', 'body_cert_class', 'body_cert_no', 'body_cert_until']) d[k] = str(b[k]);
    d.note = str(b.note, 2000);
    if (!d.name) return { error: '機体の名前を入れてください' };
    if (d.body_cert_until && !isDate(d.body_cert_until)) return { error: '機体認証の期限が正しくありません' };
    const m = b.base_minutes === '' || b.base_minutes == null ? 0 : Number(b.base_minutes);
    if (!Number.isInteger(m) || m < 0 || m > 6000000) return { error: 'これまでの飛行時間は、0以上の分で入れてください' };
    d.base_minutes = m;
    return { data: d };
  }

  /** 1件の記録を検査して保存する形にする。おかしければ { error } */
  function cleanEntry(kind, b) {
    if (!Object.prototype.hasOwnProperty.call(KINDS, kind)) return { error: '記録の種類が正しくありません' };
    b = isObj(b) ? b : {};
    const d = { date: str(b.date) };
    if (!isDate(d.date)) return { error: '日付を入れてください' };
    let time = '';
    if (kind === 'flight') {
      for (const k of ['pilot', 'pilot_license', 'purpose', 'takeoff_place', 'landing_place', 'takeoff', 'landing', 'permit_no']) d[k] = str(b[k]);
      for (const k of ['route', 'safety', 'defect', 'defect_fix']) d[k] = str(b[k], 2000);
      for (const k of ['defect_date', 'defect_fix_date', 'defect_checker']) d[k] = str(b[k]);
      d.special = SPECIALS.filter(s => Array.isArray(b.special) && b.special.includes(s));
      if (!d.pilot) return { error: '操縦した人の名前を入れてください' };
      if (!d.purpose) return { error: '飛行の目的を入れてください' };
      if (!d.takeoff_place || !d.landing_place) return { error: '離陸した場所と着陸した場所を入れてください' };
      if (!isTime(d.takeoff) || !isTime(d.landing)) return { error: '離陸と着陸の時刻を入れてください' };
      for (const k of ['defect_date', 'defect_fix_date']) if (d[k] && !isDate(d[k])) return { error: '不具合の日付が正しくありません' };
      d.minutes = minutes(d.takeoff, d.landing);
      time = d.takeoff;
    } else if (kind === 'daily') {
      for (const k of ['place', 'inspector', 'time']) d[k] = str(b[k]);
      d.note = str(b.note, 2000);
      if (!d.place) return { error: '点検した場所を入れてください' };
      if (!d.inspector) return { error: '点検した人の名前を入れてください' };
      if (d.time && !isTime(d.time)) return { error: '時刻が正しくありません' };
      d.checks = {};
      for (const [key, , label] of CHECKS) {
        const c = isObj(b.checks) && isObj(b.checks[key]) ? b.checks[key] : {};
        if (c.ok !== true && c.ok !== false) return { error: `点検の結果がまだの項目があります（${label}）` };
        d.checks[key] = { ok: c.ok, note: str(c.note, 500) };
        if (!c.ok && !d.checks[key].note) return { error: `「異常」の項目は、備考に様子を書いてください（${label}）` };
      }
      time = d.time;
    } else if (kind === 'maintenance') {
      for (const k of ['place', 'inspector']) d[k] = str(b[k]);
      for (const k of ['work', 'reason', 'note']) d[k] = str(b[k], 2000);
      if (!d.work) return { error: '点検・修理・改造・整備の内容を入れてください' };
      if (!d.reason) return { error: '実施した理由を入れてください' };
      if (!d.place || !d.inspector) return { error: '実施した場所と人を入れてください' };
      const t = b.total_minutes === '' || b.total_minutes == null ? null : Number(b.total_minutes);
      if (t !== null && (!Number.isInteger(t) || t < 0)) return { error: '総飛行時間は、0以上の分で入れてください' };
      d.total_minutes = t;
    } else {
      for (const k of ['title', 'state', 'number', 'from', 'until', 'area', 'pilots']) d[k] = str(b[k]);
      d.note = str(b.note, 2000);
      d.special = SPECIALS.filter(s => Array.isArray(b.special) && b.special.includes(s));
      if (!d.title) return { error: '申請の名前を入れてください' };
      if (!PERMIT_STATES.includes(d.state)) return { error: '申請の状態を選んでください' };
      for (const k of ['from', 'until']) if (d[k] && !isDate(d[k])) return { error: '許可の期間が正しくありません' };
      if (d.from && d.until && d.from > d.until) return { error: '許可の終わりの日が、始まりの日より前になっています' };
      if (d.state === PERMIT_STATES[2] && (!d.number || !d.from || !d.until)) return { error: '許可・承認ずみのときは、許可番号と期間を入れてください' };
      d.url = safeUrl(b.url);
      if (str(b.url) && !d.url) return { error: 'リンクは https:// から始まる形で入れてください' };
    }
    return { data: d, happened_at: jst(d.date, time) };
  }

  const at = e => new Date(e.happened_at).getTime();
  /** 飛行記録を古い順に並べ、1件ごとに「その飛行までの総飛行時間（分）」を足す */
  function withTotals(aircraft, entries) {
    let total = (aircraft.data && aircraft.data.base_minutes) || 0;
    return entries.filter(e => e.kind === 'flight').sort((a, b) => at(a) - at(b) || (a.id < b.id ? -1 : 1))
      .map(e => ({ ...e, total: (total += e.data.minutes || 0) }));
  }
  /** 機体の総飛行時間（分）。date を渡すと、その日の終わりまで */
  function totalMinutes(aircraft, entries, date) {
    const f = withTotals(aircraft, entries).filter(e => !date || e.data.date <= date);
    return f.length ? f[f.length - 1].total : (aircraft.data && aircraft.data.base_minutes) || 0;
  }
  const hm = m => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;

  /** その日に使える許可。飛行の種類をすべて含むものだけ */
  const permitsFor = (entries, date, special) => entries.filter(e => e.kind === 'permit' && e.data.state === PERMIT_STATES[2]
    && e.data.from <= date && date <= e.data.until && special.every(s => e.data.special.includes(s)));
  /** today から until までの日数（当日は0） */
  const daysLeft = (until, today) => Math.round((Date.parse(until) - Date.parse(today)) / 86400000);

  return { PURPOSES, SPECIALS, CHECKS, PERMIT_STATES, KINDS, isDate, isTime, minutes, cleanAircraft, cleanEntry, withTotals, totalMinutes, hm, permitsFor, daysLeft };
});
