// tests/helpers/golden.js
// 特性テスト用の「正解データ」ファイル（tests/golden/*.json）と突き合わせる小さな道具。
//
// 速度改善の前後で「返す内容が 1 文字も変わっていない」ことを確かめるために使う。
//   1. 変更前のコードで UPDATE_GOLDEN=1 npx jest <テスト> を回して正解データを作る
//   2. コードを変えたあとは、ふつうに npx jest <テスト> を回す（正解データと 1 文字でも違えば失敗）
// キーの並び順も比べる（JSON.stringify は並び順をそのまま出す）。
// 正解データに無い名前を check したら失敗する（黙って通さない）。
'use strict';

const fs = require('fs');
const path = require('path');

function createGolden(fileName) {
  const full = path.join(__dirname, '..', 'golden', fileName);
  const update = process.env.UPDATE_GOLDEN === '1';
  const stored = fs.existsSync(full) ? JSON.parse(fs.readFileSync(full, 'utf8')) : {};
  const next = {};
  return {
    // value は JSON にできる値。name はファイル内で一意にする
    check(name, value) {
      const actual = JSON.stringify(value, null, 2);
      if (update) { next[name] = JSON.parse(actual); return; }
      if (!Object.prototype.hasOwnProperty.call(stored, name)) {
        throw new Error(`正解データがありません: ${fileName} の「${name}」（変更前のコードで UPDATE_GOLDEN=1 を付けて作る）`);
      }
      expect(actual).toBe(JSON.stringify(stored[name], null, 2));
    },
    // afterAll で呼ぶ。UPDATE_GOLDEN=1 のときだけ書き出す
    save() {
      if (!update) return;
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, JSON.stringify(next, null, 2) + '\n');
    },
  };
}

module.exports = { createGolden };
