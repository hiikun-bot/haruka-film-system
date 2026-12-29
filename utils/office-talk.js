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
  meet: { name: '作戦会議室', box: [-13, -23.4, 13, -7.6] },
  edit: { name: '編集スタジオ', box: [-27.4, -22.6, -14.7, -4.8] },
  design: { name: 'デザイン工房', box: [-27.4, -.4, -14.7, 10.4] },
  cafe: { name: 'ひらめきカフェ', box: [-6, -4.6, 6, 5.4] },
  shoot: { name: '撮影スタジオ', box: [14.7, -22.6, 27.4, -4.8] },
  lab: { name: 'AI・システムラボ', box: [14.7, -.4, 27.4, 10.4] },
  // 鍵つきの部屋（個室棟）。cap=定員。画面の SUITES（haruka-virtual-office の js/office.js）と同じにする
  solo1: { name: '1人部屋A', cap: 1, box: [28.3, -23.8, 35.3, -19.7] },
  solo2: { name: '1人部屋B', cap: 1, box: [28.3, -19.3, 35.3, -15.2] },
  solo3: { name: '1人部屋C', cap: 1, box: [28.3, -14.8, 35.3, -10.7] },
  solo4: { name: '1人部屋D', cap: 1, box: [28.3, -10.3, 35.3, -6.2] },
  duo1: { name: '2人部屋A', cap: 2, box: [39.7, -23.8, 46.7, -19.2] },
  duo2: { name: '2人部屋B', cap: 2, box: [39.7, -18.8, 46.7, -14.2] },
  duo3: { name: '2人部屋C', cap: 2, box: [39.7, 6.2, 46.7, 10.8] },
  duo4: { name: '2人部屋D', cap: 2, box: [39.7, 11.2, 46.7, 15.8] },
  quad1: { name: '4人部屋A', cap: 4, box: [28.3, -1.8, 35.3, 6.8] },
  quad2: { name: '4人部屋B', cap: 4, box: [28.3, 7.2, 35.3, 15.8] },
  six1: { name: '6人部屋A', cap: 6, box: [39.7, -13.8, 46.7, -4.2] },
  six2: { name: '6人部屋B', cap: 6, box: [39.7, -3.8, 46.7, 5.8] },
};
const inRoom = (zone, p) => { const b = Object.hasOwn(ROOMS, String(zone)) && ROOMS[zone].box; return !!b && !!p && p.x >= b[0] && p.x <= b[2] && p.z >= b[1] && p.z <= b[3]; };
const roomOf = (p) => Object.keys(ROOMS).find((z) => inRoom(z, p)) || null;
const far = (a, b) => (a && b ? Math.hypot(a.x - b.x, a.z - b.z) : Infinity);
/** 二人が近くで話せるか：そばにいるか、同じ部屋の中（作戦会議室は、向かいの席まで 13 ある） */
const canTalk = (a, b) => far(a, b) <= REACH || (!!roomOf(a) && roomOf(a) === roomOf(b));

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

module.exports = { NEAR, REACH, SHOW_MS, LOCK_MS, KNOCK_MS, AGAIN_MS, MAX_TALK, ROOMS, inRoom, roomOf, far, canTalk, audience };
