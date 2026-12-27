// utils/office-talk.js — 近くで話す（吹き出し）と部屋のロック の純関数（ADR 067）
const NEAR = 7;                      // この距離までの人に、話し声が届く
const REACH = 9;                     // 話している二人の間。離れたら、ふつうの個別チャットにする
const SHOW_MS = 10 * 1000;           // 話し声をサーバーのメモリに置いておく時間
const LOCK_MS = 3 * 60 * 1000;       // 中の人の画面が隠れても、これだけはロックを続ける
const KNOCK_MS = 3 * 60 * 1000;      // ノックの返事を待つ時間。「どうぞ」のあと、入るまで待つ時間も同じ
const AGAIN_MS = 30 * 1000;          // 続けてノックできない時間
const MAX_TALK = 200;
// ロックできる部屋。[x の左, z の奥, x の右, z の手前]（画面の床の敷物に合わせる）
const ROOMS = {
  meet: { name: '作戦会議室', box: [-7.8, -15.4, 7.8, -7.6] },
  edit: { name: '編集スタジオ', box: [-23.4, -14.6, -10.7, -4.8] },
  design: { name: 'デザイン工房', box: [-23.4, -.4, -10.7, 10.4] },
  cafe: { name: 'ひらめきカフェ', box: [-6, -4.6, 6, 5.4] },
  shoot: { name: '撮影スタジオ', box: [10.7, -14.6, 23.4, -4.8] },
  lab: { name: 'AI・システムラボ', box: [10.7, -.4, 23.4, 10.4] },
};
const inRoom = (zone, p) => { const b = Object.hasOwn(ROOMS, String(zone)) && ROOMS[zone].box; return !!b && !!p && p.x >= b[0] && p.x <= b[2] && p.z >= b[1] && p.z <= b[3]; };
const roomOf = (p) => Object.keys(ROOMS).find((z) => inRoom(z, p)) || null;
const far = (a, b) => (a && b ? Math.hypot(a.x - b.x, a.z - b.z) : Infinity);

/**
 * だれに、何が見えるか。people は [id, 位置] の並び（話している二人は除いて返す）。
 * inside は、二人のどちらかがロックした部屋にいるときの「中の人」の Set。ロックなしなら null。
 * 返り値の true は言葉まで、false は「話している」ことだけ。載っていない人には何も渡さない。
 */
function audience(people, from, to, a, b, inside) {
  const out = new Map();
  for (const [id, p] of people) {
    if (id === from || id === to) continue;
    if (inside && inside.has(id)) out.set(id, true);
    else if (Math.min(far(p, a), far(p, b)) <= NEAR) out.set(id, !inside);
  }
  return out;
}

module.exports = { NEAR, REACH, SHOW_MS, LOCK_MS, KNOCK_MS, AGAIN_MS, MAX_TALK, ROOMS, inRoom, roomOf, far, audience };
