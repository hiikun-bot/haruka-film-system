// utils/office-quest.js — クエストボードの純関数（ADR 074）
const KINDS = { help: '困ってます', join: '募集中' };
const KEEP_DAYS = 30;                  // 貼ってからこれだけたつと、板から自動で片づく（行は残る）
const DONE_DAYS = 7;                   // 「できた！」は、この間だけ飾る
const MAX_OPEN = 5;                    // 1 人が同時に貼れる数
const PING_MS = 60 * 60 * 1000;        // 「手をあげました」の Chatwork は、同じ人へ 1 時間に 1 回まで
const tidy = (v) => v.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '').trim();

function cleanQuest(b) {
  if (!b || typeof b.title !== 'string' || !Object.hasOwn(KINDS, String(b.kind)) || (b.body != null && typeof b.body !== 'string')) return null;
  const title = tidy(b.title).replace(/\s*\n\s*/g, ' '); const body = tidy(b.body || '');
  return title && title.length <= 40 && body.length <= 300 ? { kind: b.kind, title, body } : null;
}
/** 板に出す形。まだのもの（新しい順）→ できたもの（新しい順） */
function toBoard(rows, helpers) {
  const by = new Map(); for (const h of helpers) by.set(h.quest_id, [...(by.get(h.quest_id) || []), h.user_id]);
  return rows.map((q) => ({ id: q.id, author: q.author_id, kind: q.kind, title: q.title, body: q.body, at: q.created_at, done: q.done_at, helpers: by.get(q.id) || [] }))
    .sort((a, b) => !!a.done - !!b.done || Date.parse(b.done || b.at) - Date.parse(a.done || a.at) || b.id - a.id);
}
/** 1 行に 1 文。クエストの中身は書かない */
const handText = (to, from, url) => `${to}\n${from}が、バーチャルオフィスのクエストに手をあげてくれました！\n\nオフィスで、声をかけてみてください😊\n${url}`;
module.exports = { KINDS, KEEP_DAYS, DONE_DAYS, MAX_OPEN, PING_MS, cleanQuest, toBoard, handText };
