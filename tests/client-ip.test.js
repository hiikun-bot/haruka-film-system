// 接続元 IP は trust proxy 済みの req.ip だけを使う（X-Forwarded-For の先頭は書き換えられる）。
// server.js の getClientIP も同じ実装なので、ソースに X-Forwarded-For 先頭読みが戻っていないかも見る。
const fs = require('fs');
const path = require('path');
const { getClientIP, normalizeIP } = require('../utils/client-ip');

describe('getClientIP', () => {
  test('X-Forwarded-For の先頭ではなく req.ip を返す', () => {
    const req = { headers: { 'x-forwarded-for': '203.0.113.5, 198.51.100.7' }, ip: '198.51.100.7' };
    expect(getClientIP(req)).toBe('198.51.100.7');
  });
  test('::ffff: 付きの IPv4 を正規化する', () => {
    expect(getClientIP({ headers: {}, ip: '::ffff:198.51.100.7' })).toBe('198.51.100.7');
    expect(normalizeIP('::ffff:10.0.0.1')).toBe('10.0.0.1');
  });
  test('req.ip が無ければ接続元アドレス', () => {
    expect(getClientIP({ headers: {}, connection: { remoteAddress: '::ffff:192.0.2.1' } })).toBe('192.0.2.1');
  });
  test('req が無ければ空文字', () => {
    expect(getClientIP(null)).toBe('');
  });
});

describe('server.js の IP 判定', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  test('X-Forwarded-For の先頭を IP として読む書き方が残っていない', () => {
    expect(src).not.toMatch(/x-forwarded-for'\]\s*\)?\s*\?*\.?split\(','\)\[0\]/);
    expect(src).not.toMatch(/String\(fwd\)\.split\(','\)\[0\]/);
  });
  test('getClientIP は req.ip を使う', () => {
    const m = src.match(/function getClientIP\(req\) \{([\s\S]*?)\n\}/);
    expect(m).not.toBeNull();
    expect(m[1]).toMatch(/req\.ip/);
    expect(m[1]).not.toMatch(/x-forwarded-for/i);
  });
});
