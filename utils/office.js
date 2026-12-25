// utils/office.js
// =====================================================
// 🏝 ハルカ島オフィス（ADR 065）の純関数。DB 非依存・ローカル TZ 非依存。
//   - 週 1 回の上映会の時刻（JST 固定）
//   - 上映の順番と「いま何本目か」（全員の画面が時計だけで同じ作品にそろう）
//   - 花壇の花（作品への 💬 ひとこと）の組み立て
//   - いま島にいる人（メモリ上だけ・DB に残さない）
// UMD: Node は require('../utils/office')、ブラウザは /js/office-utils.js → window.OfficeUtils
// =====================================================
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.OfficeUtils = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const JST_MS = 9 * 60 * 60 * 1000;
  const DAY_MS = 24 * 60 * 60 * 1000;
  const WEEK_MS = 7 * DAY_MS;
  // 上映会の曜日と時刻（JST）。変えるのはここだけ（weekday: 0=日 … 5=金）
  const SCREENING = { weekday: 5, hour: 17, minute: 0 };
  const WORK_MS = 45 * 1000;      // 1 作品あたりの上映時間

  const KINDS = ['きつね', 'くま', 'うさぎ', 'ねこ', 'ペンギン', 'かえる', 'いぬ'];
  const FURS = ['#f0954a', '#a9744f', '#f7e9e4', '#8d93a5', '#3d5a80', '#79c267', '#e3bd86', '#f2a9bd'];
  const KIND_FUR = { きつね: FURS[0], くま: FURS[1], うさぎ: FURS[2], ねこ: FURS[3], ペンギン: FURS[4], かえる: FURS[5], いぬ: FURS[6] };
  const WEARS = ['#1b9a94', '#e8557f', '#ffc93c', '#5b6fd6', '#fffdf6', '#ee7b45'];
  const HATS = ['なし', 'ベレー帽', 'ヘッドホン', '麦わら帽子'];
  const CHEERS = ['clap', 'heart', 'surprised'];   // utils/reactions.js の type（作品へのリアクションとして残す）
  const WORLD = { w: 1500, h: 1120 };

  /** 直前（いまの週）と次の上映会の開始時刻。now ちょうどは「直前」に入る */
  function screeningTimes(now = new Date()) {
    const t = now.getTime();
    const jst = new Date(t + JST_MS);
    const midnight = Date.UTC(jst.getUTCFullYear(), jst.getUTCMonth(), jst.getUTCDate()) - JST_MS;
    let start = midnight + (SCREENING.weekday - jst.getUTCDay()) * DAY_MS
      + (SCREENING.hour * 60 + SCREENING.minute) * 60 * 1000;
    if (start > t) start -= WEEK_MS;
    return { last: new Date(start).toISOString(), next: new Date(start + WEEK_MS).toISOString() };
  }

  /**
   * GET /showcase の items → 上映の順番（古い納品から）。開始の前 7 日に納品された分だけ。
   * まとめ（bundle）は、つくった人の顔ぶれごとに 1 本だけ流す（同じ人の 30 本で埋めない・誰も落とさない）。
   */
  function buildLineup(items, startIso) {
    const end = Date.parse(startIso);
    const inWeek = c => { const d = Date.parse(c.delivered_at); return d < end && d >= end - WEEK_MS; };
    const out = [];
    for (const it of (items || [])) {
      const list = (it.type === 'bundle' ? it.creatives : [it.creative]).filter(c => c && inWeek(c));
      const byTeam = new Map();
      for (const c of list) {
        const key = it.type === 'bundle' ? (c.creators || []).map(u => u.id).sort().join() : c.creative_id;
        if (byTeam.has(key)) byTeam.get(key).more += 1;
        else byTeam.set(key, { ...c, more: 0 });
      }
      out.push(...byTeam.values());
    }
    return out.sort((a, b) => Date.parse(a.delivered_at) - Date.parse(b.delivered_at)
      || String(a.creative_id).localeCompare(String(b.creative_id)));
  }

  /** 開始からの経過 → { index, offsetMs }。始まる前・終わった後は null */
  function lineupAt(count, startMs, nowMs) {
    const e = nowMs - startMs;
    if (!(e >= 0) || e >= count * WORK_MS) return null;
    return { index: Math.floor(e / WORK_MS), offsetMs: e % WORK_MS };
  }

  /** 呼びかけ: ニックネーム → なければ名字 → 取り出せなければ氏名（＋さん） */
  function callName(u) {
    const nick = String(u?.nickname || '').trim();
    const full = String(u?.full_name || '').trim();
    const base = nick || full.split(/[\s　]+/)[0] || 'だれか';
    return /(さん|ちゃん|くん|君|様)$/.test(base) ? base : base + 'さん';
  }

  /** 本人が選んでいないときの姿。id から決めるので、だれの画面でも同じになる */
  function defaultLook(id) {
    let h = 7;
    for (const ch of String(id || '')) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    const kind = KINDS[h % KINDS.length];
    return { kind, fur: KIND_FUR[kind], wear: WEARS[(h >>> 5) % WEARS.length], hat: HATS[(h >>> 9) % HATS.length] };
  }
  /** ほかの人の画面に配る前に、決まった選択肢の中の値だけにそろえる */
  function cleanLook(look, id) {
    const d = defaultLook(id);
    const pick = (v, list, def) => (list.includes(v) ? v : def);
    const l = look && typeof look === 'object' ? look : {};
    return { kind: pick(l.kind, KINDS, d.kind), fur: pick(l.fur, FURS, d.fur), wear: pick(l.wear, WEARS, d.wear), hat: pick(l.hat, HATS, d.hat) };
  }

  const person = u => ({ id: u.id, full_name: u.full_name || '', nickname: u.nickname || '' });

  /**
   * 花壇の花。portfolio_comments（creatives・projects・担当つき）→ 表示用。
   *   - 機密案件（showcase_hidden）は出さない。false と確かめられたものだけ通す
   *   - つくった本人のひとことは「贈られたことば」ではないので数えない
   * @param {Map<string,object>} userById 納品時ディレクターの名前
   */
  function buildFlowers(rows, userById, makerRoles) {
    const out = [];
    for (const r of (rows || [])) {
      const c = r.creatives;
      if (!c || c.projects?.showcase_hidden !== false) continue;
      const to = new Map();
      for (const a of (c.creative_assignments || [])) {
        if (makerRoles.includes(a.role) && a.users?.id) to.set(a.users.id, person(a.users));
      }
      for (const id of (c.delivered_director_ids || [])) {
        const u = userById.get(id);
        if (u) to.set(id, person(u));
      }
      if (!to.size || to.has(r.user_id)) continue;
      out.push({
        id: r.id, creative_id: c.id, body: r.body, created_at: r.created_at,
        work: c.projects.name || c.file_name || '作品',
        from: r.users ? person(r.users) : null, to: [...to.values()],
      });
    }
    return out;
  }

  /** いま島にいる人。最後の連絡から ttl を過ぎた人は消える */
  function createPresence({ ttlMs = 25 * 1000, cheerMs = 10 * 1000, max = 300 } = {}) {
    const map = new Map();
    const num = (v, hi, def) => (Number.isFinite(v) ? Math.max(0, Math.min(hi, Math.round(v))) : def);
    return {
      touch(user, body, now = Date.now()) {
        const b = body && typeof body === 'object' ? body : {};
        const prev = map.get(user.id);
        if (!prev && map.size >= max) return;
        const cheer = CHEERS.includes(b.cheer) ? { type: b.cheer, at: now } : prev?.cheer || null;
        map.set(user.id, {
          ...person(user), at: now, cheer, watching: b.watching === true,
          x: num(b.x, WORLD.w, 620), y: num(b.y, WORLD.h, 720), look: cleanLook(b.look, user.id),
        });
      },
      leave(id) { map.delete(id); },
      list(exceptId, now = Date.now()) {
        const out = [];
        for (const [id, p] of map) {
          if (now - p.at > ttlMs) { map.delete(id); continue; }
          if (id === exceptId) continue;
          const { at, ...rest } = p;
          out.push({ ...rest, cheer: p.cheer && now - p.cheer.at < cheerMs ? p.cheer : null });
        }
        return out;
      },
    };
  }

  return {
    SCREENING, WORK_MS, KINDS, FURS, KIND_FUR, WEARS, HATS, CHEERS, WORLD,
    screeningTimes, buildLineup, lineupAt, callName, defaultLook, cleanLook, buildFlowers, createPresence,
  };
});
