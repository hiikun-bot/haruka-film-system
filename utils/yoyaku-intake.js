// 📅→🧠 予約サービス（別システム haruka-yoyaku）から届いた予約を、マインドマップにする純関数（ADR 072）。
// DB もネットワークも出てこない（routes/yoyaku-intake.js が使う）。署名の計算は名刺アプリの受け皿（ADR 064）と共通。
'use strict';

const M = require('./mindmap');

const ID_RE = /^[\w-]{1,80}$/;
const MAX_MESSAGE_LINES = 40;
// eslint-disable-next-line no-control-regex
const clean = (v, max) => (typeof v === 'string' ? v : '').replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '').trim().slice(0, max);
const oneLine = (v, max) => clean(v, max).replace(/\s*\n\s*/g, ' ');
const time = v => (Number.isSafeInteger(v) && v > 0 && v < 4102444800000 ? v : 0);

/** 届いた本文を検査して、決まった項目だけにする。おかしければ null */
function parseBooking(raw) {
  let b;
  try { b = JSON.parse(String(raw)); } catch (_) { return null; }
  if (!b || typeof b !== 'object' || !ID_RE.test(b.id) || !['confirmed', 'cancelled'].includes(b.status) || !time(b.version)) return null;
  const base = { key: 'yoyaku:' + b.id, status: b.status, version: b.version };
  if (b.status === 'cancelled') return base;
  const name = oneLine(b.name, 100);
  if (!name || !time(b.start)) return null;
  const h = b.history && typeof b.history === 'object' ? b.history : {};
  return {
    ...base, name, start: b.start,
    page: oneLine(b.page, 100), company: oneLine(b.company, 100), message: clean(b.message, 4000), group: oneLine(b.group, 20),
    place: oneLine(b.place, 300), url: M.safeUrl(b.url), guests: Number.isInteger(b.guests) && b.guests > 0 ? Math.min(b.guests, 99) : 0,
    history: { count: Number.isInteger(h.count) && h.count > 0 ? h.count : 0, last: time(h.last), summary: clean(h.summary, M.MAX_NOTE) },
  };
}

/** 予約の内容から、はじめから入っているテンプレートのどれを使うかを決める */
function pickTemplate(b) {
  const text = `${b.page}\n${b.message}`;
  if (/面接|採用面談|選考|応募(しました|させて|したい|いたし)/.test(text)) return 'interview';
  if (/定例/.test(text)) return 'regular';
  if (b.group === 'team') return 'member-1on1';
  return b.history.count ? 'regular' : 'first-meeting';
}

const norm = s => String(s || '').normalize('NFKC').replace(/\s+/g, '');
/** 本人が保存したテンプレートのうち、名前にその種類（例「採用面接」）が入っているもの。新しい順に渡す */
const ownTemplate = (list, key) => {
  const name = norm(M.builtinList().find(t => t.key === key).name);
  return list.find(t => norm(t.title).includes(name)) || null;
};

const titleOf = (b, key) => M.meetingTitle({ at: new Date(b.start).toISOString(), who: b.name, name: M.builtinList().find(t => t.key === key).kind });

/** 予約の内容の枝。相手が書いた言葉はそのまま載せる。参加のリンクはマップの会議URLに入れるので、ここには書かない */
function bookingBranch(b) {
  const c = [];
  const add = (t, more) => { const n = { ...M.node(String(t).slice(0, M.MAX_TEXT)), ...more }; c.push(n); return n; };
  if (b.company) add('会社：' + b.company);
  if (b.message) {
    const m = add('メッセージ');
    for (const line of b.message.split('\n').map(s => s.trim()).filter(Boolean).slice(0, MAX_MESSAGE_LINES)) {
      const link = M.safeUrl((line.match(/https?:\/\/[^\s<>"'（）「」、。]+/) || [])[0]);
      m.c.push({ ...M.node(line.slice(0, M.MAX_TEXT)), ...(link ? { link } : {}) });
    }
  }
  if (b.guests) add(`ほかの参加者：${b.guests}人`);
  if (b.place) add('場所：' + b.place);
  if (b.history.count) {
    const last = b.history.last ? new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', year: 'numeric', month: 'numeric', day: 'numeric' }).format(b.history.last) : '';
    add(`これまで${b.history.count}回お話ししています${last ? `（前回 ${last}）` : ''}`, b.history.summary ? { note: '前回の議事録\n' + b.history.summary } : {});
  }
  if (b.page) add('予約ページ：' + b.page);
  return { ...M.node('予約の内容'), c };
}

/** 新しいマップの中身。own は使うテンプレートの木（無ければ、はじめから入っているもの） */
function buildMap(b, key, own) {
  const tree = own ? M.copyTree(own) : M.builtinTree(key);
  tree.t = titleOf(b, key);
  tree.c.unshift(bookingBranch(b));
  return { title: tree.t, data: M.sanitizeTree(tree) };
}

module.exports = { parseBooking, pickTemplate, ownTemplate, buildMap };
