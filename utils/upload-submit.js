// utils/upload-submit.js
// 納品ファイルのアップロードに続けて「チェック依頼」まで送る機能の純関数。
//
//   ・どの場面で出してよいか（planFor）… 行き先が Dチェック / Pチェック で、送り先（案件の D / P）が決まっているときだけ。
//     Wチェック（送り先を毎回選ぶ）とクライアント確認（URL の確認がある）は対象外＝今までどおり下のボタンから。
//   ・相手へ送る文面の下書き（buildDraft）… AI は使わず、決まった型で作る。
//     修正版のときは、前回の修正指示から「箇条書きの行」だけを拾って並べる（あいさつ文などを誤って拾わない）。
//
// DB 非依存。UMD 形式:
//   - Node (jest): require('../utils/upload-submit')
//   - ブラウザ: server.js が /js/upload-submit.js で配信 → window.UploadSubmitUtils
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.UploadSubmitUtils = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const STATUS_FIRST = '制作中（初稿提出前）';
  // いまの工程 → 出してよい行き先
  const ALLOWED = {
    [STATUS_FIRST]: 'Dチェック',
    'Dチェック後修正': 'Dチェック',
    'Pチェック後修正': 'Pチェック',
  };

  const TEXT_MAX = 2000;
  const POINTS_MAX = 8;
  const POINT_LEN_MAX = 60;

  function uniqIds(list) {
    const out = [];
    for (const v of Array.isArray(list) ? list : []) {
      if (v && !out.includes(v)) out.push(v);
    }
    return out;
  }

  /**
   * この場面で「アップロードに続けて送る」を出してよいか。
   * @param {{status?:string, target?:string, project?:object}} p  target は画面下の「次へ」ボタンの行き先
   * @returns {null | {target:string, kind:'first'|'revision', mainId:string, subIds:string[]}}
   */
  function planFor(p) {
    const status = String((p && p.status) || '');
    const target = String((p && p.target) || '');
    const project = (p && p.project) || {};
    if (!ALLOWED[status] || ALLOWED[status] !== target) return null;
    const isP = target === 'Pチェック';
    const mainId = (isP ? project.producer_id : project.director_id) || null;
    if (!mainId) return null; // 送り先が決まっていない案件は、今までどおり担当者を選んでもらう
    const subIds = uniqIds(isP ? project.sub_producer_ids : project.sub_director_ids).filter(id => id !== mainId);
    return { target, kind: status === STATUS_FIRST ? 'first' : 'revision', mainId, subIds };
  }

  const TIMECODE_RE = /^[0-9０-９]{1,2}[:：][0-9０-９]{2}/;
  // 時間だけの行（00:07:04:00 / 0:12 / 0:12〜0:20）。指摘の中身は次の行に書かれている
  const TIMECODE_ONLY_RE = /^[0-9０-９]{1,2}(?:[:：][0-9０-９]{2}){1,3}(?:\s*[-~〜～–—]\s*[0-9０-９]{1,2}(?:[:：][0-9０-９]{2}){1,3})?\s*[:：]?$/;
  // 行頭の箇条書きの印。「1.5倍速」のような小数を番号と読まないよう、番号の直後が数字のものは除く
  const MARKER_RE = /^(?:[・･\-*•●○■□◆◇▶▷✔✓☑]|[0-9０-９]{1,2}[.．)）、:：](?![0-9０-９])|[(（][0-9０-９]{1,2}[)）]|[①-⑳])\s*/;

  function clip(s, max) {
    const chars = Array.from(String(s));
    return chars.length > max ? chars.slice(0, max - 1).join('') + '…' : chars.join('');
  }

  /**
   * 修正指示の文章から「指摘 1 件ずつ」を拾う。
   * 拾うのは箇条書きの行（・ - 1. ① など）と、時間で始まる行（0:12 …）だけ。
   * 時間だけの行は、すぐ下の行とあわせて 1 件にする（「00:07:04:00」の次の行に中身がある書き方）。
   * ふつうの文章の行は拾わない（あいさつや補足に「修正しました」を付けてしまわないため）。
   * @returns {string[]}
   */
  function extractPoints(text) {
    const lines = String(text || '').split(/\r?\n/).map(s => s.trim());
    const out = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line) continue;
      let body = null;
      if (TIMECODE_RE.test(line)) {
        body = line;
        // 時間だけの行は、すぐ下の行（指摘の中身）をつなげて 1 件にする（動画の時間つきコメントはこの書き方）。
        // 空行をはさんだ先・次の時間の行はつなげない。つなげた行は、もう 1 件として数えない
        const next = lines[i + 1];
        if (TIMECODE_ONLY_RE.test(line) && next && !TIMECODE_RE.test(next)) {
          const detail = next.replace(MARKER_RE, '').trim();
          if (detail) { body = `${line.replace(/\s*[:：]$/, '')} ${detail}`; i++; }
        }
      } else if (MARKER_RE.test(line)) body = line.replace(MARKER_RE, '').trim();
      if (!body) continue;
      out.push(clip(body.replace(/\s+/g, ' '), POINT_LEN_MAX));
    }
    return out;
  }

  /**
   * 相手へ送る文面の下書き。1 行に 1 文。
   * @param {{kind:'first'|'revision', instruction?:string}} p  instruction は前回の修正指示
   */
  function buildDraft(p) {
    const kind = p && p.kind;
    if (kind !== 'revision') {
      return ['初稿をアップしました。', 'ご確認お願いします！'].join('\n');
    }
    const points = extractPoints(p && p.instruction);
    const lines = ['修正版をアップしました。'];
    if (points.length) {
      lines.push(`ご指摘の${points.length}点を直しています。`);
      points.slice(0, POINTS_MAX).forEach(pt => lines.push(`・${pt} → 修正しました`));
      if (points.length > POINTS_MAX) lines.push(`…ほか${points.length - POINTS_MAX}点`);
    } else {
      lines.push('ご指摘いただいた点を直しています。');
    }
    lines.push('ご確認お願いします！');
    return lines.join('\n');
  }

  /** 送る前の確かめ。問題があれば利用者に見せる文、無ければ null */
  function textError(kind, text) {
    const t = String(text || '').trim();
    if (kind === 'revision' && !t) return '修正した内容を、相手に伝わるように書いてください';
    if (Array.from(t).length > TEXT_MAX) return `文面は ${TEXT_MAX} 文字までにしてください`;
    return null;
  }

  /** 送ったあとのお知らせ。names は「◯◯さん」の配列 */
  function sentMessage(names, target) {
    const list = (Array.isArray(names) ? names : []).filter(Boolean);
    const who = list.length > 2 ? `${list.slice(0, 2).join('・')} ほか${list.length - 2}人` : list.join('・');
    return `${who || '担当の方'}へ ${target} の依頼を送りました`;
  }

  return {
    STATUS_FIRST, ALLOWED, TEXT_MAX, POINTS_MAX,
    planFor, extractPoints, buildDraft, textError, sentMessage,
  };
});
