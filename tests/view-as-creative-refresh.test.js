// VIEW AS（役割の切り替え）で、クリエイティブの一覧と詳細を取り直すこと（ADR 015）。
// 一覧の行と詳細の payload は、取ったときの役割の perm（編集・担当変更・削除・アップロードの可否）を持っている。
// 切り替え前のものが残ると「サーバーは断るのに、画面には欄やボタンが出たまま」になる（2026-12-20 本番で確認）。
// ブラウザは使わず、haruka.html から setPreviewRole だけを取り出し、にせものの画面で動かす。
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'haruka.html'), 'utf8');
const start = html.indexOf('function setPreviewRole(role) {');
const end = html.indexOf('\n}\n', start);
const source = html.slice(start, end + 2);

function run(role, { withCreativeFns = true } = {}) {
  const calls = [];
  const el = () => ({ classList: { contains: () => false, toggle() {}, remove() {}, add() {} }, style: {}, textContent: '' });
  const sandbox = {
    document: { getElementById: () => el(), querySelectorAll: () => [], querySelector: () => null },
    roleLabel: (r) => r,
    applyRoleBasedUI: () => calls.push('applyRoleBasedUI'),
    renderCreatives: () => calls.push('renderCreatives'),
  };
  if (withCreativeFns) {
    sandbox._cdInvalidateCache = (...args) => calls.push(`invalidate(${args.length})`);
    sandbox.loadCreatives = () => { calls.push('loadCreatives'); };
  }
  vm.createContext(sandbox);
  vm.runInContext(`var previewRole = null;\n${source}\nsetPreviewRole(${JSON.stringify(role)});`, sandbox);
  return { calls, previewRole: sandbox.previewRole };
}

test('setPreviewRole を haruka.html から取り出せている', () => {
  expect(start).toBeGreaterThan(0);
  expect(source.startsWith('function setPreviewRole(role) {')).toBe(true);
  expect(source.trimEnd().endsWith('}')).toBe(true);
});

test.each([['editor'], ['sub_director'], [null]])('%s に切り替えると、詳細のキャッシュを全部捨ててから一覧を取り直す', (role) => {
  const { calls, previewRole } = run(role);
  expect(previewRole).toBe(role);
  // 引数なし＝全部捨てる（id を渡すとその 1 件だけになる）
  expect(calls).toContain('invalidate(0)');
  expect(calls).toContain('loadCreatives');
  expect(calls.indexOf('invalidate(0)')).toBeLessThan(calls.indexOf('loadCreatives'));
  // 取り直しが終わるまでの間も、新しい役割の出し分けで描き直しておく
  expect(calls.indexOf('renderCreatives')).toBeLessThan(calls.indexOf('loadCreatives'));
});

test('クリエイティブの関数がまだ無い画面でも落ちない', () => {
  const { calls } = run('editor', { withCreativeFns: false });
  expect(calls).toContain('renderCreatives');
});
