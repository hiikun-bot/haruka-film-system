// クリエイティブ詳細（スマホ）の見出し: ステータスとファイル名を写し、✎ → 入力 → 保存で中身がずれないこと。
// ブラウザは使わず、haruka.html から該当の関数だけを取り出し、にせものの画面で動かす。
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'haruka.html'), 'utf8');
const start = html.indexOf('function cdSyncMobileTitle()');
const end = html.indexOf('// ==================== ADR 012', start);

function setup({ ok = true } = {}) {
  const classes = new Set();
  const el = (o = {}) => ({ style: {}, dataset: {}, innerHTML: '', textContent: '', value: '', focus() { this.focused = true; }, ...o });
  const els = {
    'cd-m-status': el(), 'cd-m-name': el(),
    'cd-status-chip': el({ innerHTML: '<span>Dチェック</span>' }),
    'cd-filename': el({ value: '元の名前', dataset: { original: '元の名前', creativeId: 'c1' } }),
    'cd-modal-body': el({ scrollTop: 300, classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c) } }),
  };
  const sent = [];
  const ctx = {
    document: { getElementById: (id) => els[id] || null },
    API: '/api/haruka', currentCreativeDetail: { id: 'c1', file_name: '元の名前' },
    showToast() {}, refreshCreativeInList() {},
    apiFetch: async (url, opt) => { sent.push({ url, body: JSON.parse(opt.body) }); return { ok, status: ok ? 200 : 500, json: async () => ({}) }; },
  };
  vm.createContext(ctx);
  vm.runInContext(html.slice(start, end), ctx);
  return { ctx, els, classes, sent };
}

test('関数を haruka.html から取り出せている', () => {
  expect(start).toBeGreaterThan(0);
  expect(end).toBeGreaterThan(start);
});

test('ステータスとファイル名を見出しへ写す', () => {
  const { ctx, els } = setup();
  ctx.cdSyncMobileTitle();
  expect(els['cd-m-status'].innerHTML).toBe('<span>Dチェック</span>');
  expect(els['cd-m-name'].textContent).toBe('元の名前');
});

test('✎ → 入力 → 保存で、1 回だけ送って見出しも新しい名前になる', async () => {
  const { ctx, els, classes, sent } = setup();
  ctx.cdMobileEditName();
  expect(classes.has('cd-name-editing')).toBe(true);
  expect(els['cd-filename'].focused).toBe(true);
  els['cd-filename'].value = '新しい名前';
  await ctx.onCreativeFileNameBlur(els['cd-filename']);
  expect(sent).toEqual([{ url: '/api/haruka/creatives/c1', body: { file_name: '新しい名前' } }]);
  expect(els['cd-m-name'].textContent).toBe('新しい名前');
  expect(classes.has('cd-name-editing')).toBe(false);
});

test.each([['保存に失敗', '新しい名前', false], ['空にした', '  ', true]])('%s ときは、見出しも元の名前に戻る', async (_l, value, ok) => {
  const { ctx, els } = setup({ ok });
  els['cd-filename'].value = value;
  await ctx.onCreativeFileNameBlur(els['cd-filename']);
  expect(els['cd-filename'].value).toBe('元の名前');
  expect(els['cd-m-name'].textContent).toBe('元の名前');
});
