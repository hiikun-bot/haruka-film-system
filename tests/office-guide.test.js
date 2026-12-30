/** オフィスのガイド（public/guide-office.html）を最新に保つための見張り。部屋や機能を足したのに、ガイドに書いていないと落ちる */
const fs = require('fs');
const path = require('path');
jest.mock('../supabase', () => ({}));
const { ROOMS } = require('../utils/office-talk');
const { PUBLIC } = require('../utils/office-play');
const { FEATURES } = require('../utils/office-features');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const html = read('public/guide-office.html');
const text = html.replace(/<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, '');

// 機能のスイッチごとに、ガイドに必ず出てくる言葉。機能を足したら、ガイドに書いてから、ここにも足す
const WORDS = { quest: 'クエストボード', letter: '置き手紙', screen: '作品スクリーン', tree: 'みんなの木', finger: 'みんなを誘う', snap: '写真をとる', lock: 'ロックをかける', bond: 'なかよし度', care: '応援係', tap: '肩をたたく', invite: '場所つきのURL', daily: '机に毎日ひとつ届く', window: 'オフィスの窓', season: '季節のかざり', book: '会議の予約', ask: 'ちょっと聞く', ping: 'Chatwork' };

test('歩いて行ける部屋・鍵つきの部屋が、全部ガイドに書いてある', () => {
  const src = read('private/office/js/office.js');
  const zones = new Function(`${src.slice(src.indexOf('const ZONES'), src.indexOf('/* 鍵つきの部屋'))};return ZONES;`)();
  const names = new Set([...zones.map((z) => z.name), ...Object.values(PUBLIC), ...Object.values(ROOMS).map((r) => (r.cap ? `${r.cap}人部屋` : r.name))]);
  expect([...names].filter((n) => !text.includes(n))).toEqual([]);
  expect(text).toContain(`${Object.values(ROOMS).filter((r) => r.cap).length}室`);
});
test('機能のスイッチにある機能が、全部ガイドに書いてある', () => {
  expect(Object.keys(FEATURES).sort()).toEqual(Object.keys(WORDS).sort());
  expect(Object.values(WORDS).filter((w) => !text.includes(w))).toEqual([]);
});
test('もくじの行き先と写真が、全部ある', () => {
  for (const [, id] of html.matchAll(/href="#([^"]+)"/g)) expect(html).toContain(`id="${id}"`);
  for (const [, f] of html.matchAll(/src="(\/guide-assets\/[^"]+)"/g)) expect([f, fs.existsSync(path.join(__dirname, '../public', f))]).toEqual([f, true]);
});
