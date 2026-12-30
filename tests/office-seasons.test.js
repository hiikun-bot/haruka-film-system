/** 季節のかざりの時期が重ならず、ガイドにも全部書いてあるかの見張り */
const fs = require('fs');
const path = require('path');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const list = ['season', 'seasons'].flatMap((f) => [...read(`private/office/js/${f}.js`).matchAll(/id: '(\w+)', from: (\d+), to: (\d+)/g)]).map(([, id, from, to]) => ({ id, from: +from, to: +to }));
const NAMES = { newyear: 'お正月', setsubun: '節分', valentine: 'バレンタイン', hina: 'ひなまつり', sakura: 'お花見', koinobori: 'こどもの日', tanabata: '七夕', matsuri: '夏祭り', halloween: 'ハロウィン', xmas: 'クリスマス' };

test('時期が重ならず、日付の順にならんでいる', () => {
  expect(list).toHaveLength(10);
  list.forEach((s, i) => { expect(s.to).toBeGreaterThanOrEqual(s.from); if (i) expect(s.from).toBeGreaterThan(list[i - 1].to); });
});
test('全部の季節が、ガイドに書いてある', () => {
  const guide = read('public/guide-office.html');
  expect(list.map((s) => s.id).filter((id) => !NAMES[id] || !guide.includes(NAMES[id]))).toEqual([]);
});
test('中身のファイルが、出し入れのファイルより先に読みこまれる', () => {
  const html = read('private/office/index.html');
  expect(html.indexOf('js/seasons.js')).toBeGreaterThan(0);
  expect(html.indexOf('js/seasons.js')).toBeLessThan(html.indexOf('js/season.js'));
});
