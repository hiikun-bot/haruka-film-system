// workers/offboard-sweeper.js — やめた人のつながりの見回り（ADR 089・起動 2 分後と 6 時間ごと）
// 退職ボタンで外しきれなかった分・DB を直接直した分・外した瞬間に鍵の更新が重なって戻った分を拾う。
const { sweepInactiveMembers } = require('../utils/member-offboard');

const TICK_MS = 6 * 60 * 60_000;
const FIRST_RUN_DELAY_MS = 2 * 60_000;
let firstHandle = null;
let intervalHandle = null;

async function tick() {
  try {
    const r = await sweepInactiveMembers();
    if (r.total || r.failed.length) console.log('[offboard-sweeper]', JSON.stringify(r));
    return r;
  } catch (e) {
    console.error('[offboard-sweeper] 見回りに失敗:', e.message);
    return null;
  }
}

function startOffboardSweeper() {
  if (intervalHandle) return;
  firstHandle = setTimeout(tick, FIRST_RUN_DELAY_MS);
  intervalHandle = setInterval(tick, TICK_MS);
  firstHandle.unref?.();
  intervalHandle.unref?.();
}

function stopOffboardSweeper() {
  clearTimeout(firstHandle);
  clearInterval(intervalHandle);
  firstHandle = null;
  intervalHandle = null;
}

module.exports = { startOffboardSweeper, stopOffboardSweeper, tick };
