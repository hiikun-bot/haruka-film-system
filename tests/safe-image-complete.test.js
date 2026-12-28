'use strict';
// utils/safe-image.js の looksCompleteImage（画像が最後まで揃っているか）
const { looksCompleteImage, sniffImageMime } = require('../utils/safe-image');

const pad = (n) => Buffer.alloc(n, 5);

const JPEG = Buffer.concat([Buffer.from([0xFF, 0xD8, 0xFF, 0xE0]), pad(40), Buffer.from([0xFF, 0xD9])]);
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
  pad(30),
  Buffer.from([0, 0, 0, 0, 0x49, 0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82]),
]);
const GIF = Buffer.concat([Buffer.from('GIF89a', 'ascii'), pad(30), Buffer.from([0x3B])]);
function webp(totalLen) {
  const b = Buffer.concat([Buffer.from('RIFF', 'ascii'), Buffer.alloc(4), Buffer.from('WEBP', 'ascii'), pad(totalLen - 12)]);
  b.writeUInt32LE(totalLen - 8, 4);
  return b;
}

describe('looksCompleteImage', () => {
  test.each([
    ['JPEG', JPEG],
    ['PNG', PNG],
    ['GIF', GIF],
    ['WebP', webp(48)],
  ])('%s: 最後まで揃っていれば true、途中で切れていれば false', (_, buf) => {
    expect(sniffImageMime(buf)).not.toBeNull();
    expect(looksCompleteImage(buf)).toBe(true);
    expect(looksCompleteImage(buf.subarray(0, buf.length - 3))).toBe(false);
  });

  test('WebP: 先頭に書いてある長さより短いものは false', () => {
    const full = webp(64);
    const cut = Buffer.from(full.subarray(0, 40));
    expect(looksCompleteImage(cut)).toBe(false);
  });

  test('画像でないもの・短すぎるもの・Buffer でないものは false', () => {
    expect(looksCompleteImage(pad(100))).toBe(false);
    expect(looksCompleteImage(JPEG.subarray(0, 10))).toBe(false);
    expect(looksCompleteImage('not a buffer')).toBe(false);
    expect(looksCompleteImage(null)).toBe(false);
  });
});
