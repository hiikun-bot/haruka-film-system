// 🧠 マインドマップ（ADR 070）: 木の計算と API。本人以外（admin も）に見えないことを確かめる。名前はすべて架空
process.env.SUPER_ADMIN_EMAILS = 'boss@example.com';
jest.mock('../supabase', () => require('./helpers/fake-mindmap-db'));
const express = require('express');
const M = require('../utils/mindmap');
const { db } = require('./helpers/fake-mindmap-db');

const HANA = { id: 'u-hana', role: 'editor' };
const KEN = { id: 'u-ken', role: 'admin' };
let server, base, user;
beforeAll(async () => {
  const app = express();
  app.use(express.json({ limit: '15mb' }));
  app.use((req, res, next) => { req.user = user; req.isAuthenticated = () => !!user; next(); });
  app.use('/api/haruka/mindmaps', require('../routes/mindmap'));
  app.use('/api/mindmap-mac', require('../routes/mindmap').mac);
  await new Promise(r => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}/api/haruka/mindmaps`;
});
afterAll(() => new Promise(r => server.close(r)));
beforeEach(() => { db.mindmaps = []; db.mindmap_macs = []; db.error = null; db.users = [{ id: HANA.id, full_name: '見本　花子', nickname: 'はな' }, { id: KEN.id, full_name: '見本　健', nickname: null }]; user = HANA; });
const call = async (method, path = '', body) => {
  const r = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
};
const tree = () => ({ id: 'root', t: '中心', c: [{ id: 'a', t: '枝', note: 'ひみつ', done: true, c: [{ id: 'b', t: '葉', c: [] }] }] });
const make = async (o = {}) => (await call('POST', '', { title: '面談', data: tree(), ...o })).body;

describe('木の計算', () => {
  test('決まった項目だけを残し、危ないリンクは落とす', () => {
    const t = M.sanitizeTree({ id: 'x', t: 'A', evil: 1, link: 'javascript:alert(1)', c: [{ id: 'x', t: 5, link: 'https://example.com/a', done: 'yes', c: null }] });
    expect(t).toMatchObject({ id: 'x', t: 'A' });
    expect(t).not.toHaveProperty('evil'); expect(t).not.toHaveProperty('link');
    expect(t.c[0]).toMatchObject({ t: '', link: 'https://example.com/a', c: [] });
    expect(t.c[0].id).not.toBe('x');
    expect(t.c[0]).not.toHaveProperty('done');
  });
  test('多すぎる・深すぎる・形が違うものは null', () => {
    expect(M.sanitizeTree({ t: '', c: Array.from({ length: M.MAX_NODES }, () => ({ t: '' })) })).toBeNull();
    let deep = { t: '' }; for (let i = 0; i < 60; i++) deep = { t: '', c: [deep] };
    expect(M.sanitizeTree(deep)).toBeNull();
    for (const x of [null, 'a', [], { t: '', c: [1] }]) expect(M.sanitizeTree(x)).toBeNull();
  });
  test('文章 → 木 → 文章で形が変わらない', () => {
    const text = '面談\n・はじめに\n  ・お礼\n  ・ゴール\n・聞くこと\n  ・困りごと\n    ・連絡';
    const t = M.fromOutline(text);
    expect(t.t).toBe('面談');
    expect(t.c.map(c => c.t)).toEqual(['はじめに', '聞くこと']);
    expect(t.c[1].c[0].c[0].t).toBe('連絡');
    expect(M.toOutline(t)).toBe(text);
  });
  test('見出し・罫線・全角の字下げも読める', () => {
    expect(M.toOutline(M.fromOutline('# 会議\n## 進捗\n- 宿題\n## 次回'))).toBe('会議\n・進捗\n  ・宿題\n・次回');
    expect(M.toOutline(M.fromOutline('├─ 挨拶\n│   ├─ お礼\n└─ 次回', '商談'))).toBe('商談\n・挨拶\n  ・お礼\n・次回');
    expect(M.toOutline(M.fromOutline('A\n　B\n　C\nD', '題'))).toBe('題\n・A\n  ・B\n  ・C\n・D');
    expect(M.fromOutline(' \n\n')).toBeNull();
  });
  test('Obsidian のノート：プロパティと記号を外し、リンクとチェックを引き継ぐ', () => {
    const t = M.fromOutline(['---', 'title: "秋の企画"', 'tags:', '  - 広告', 'date: 2026-12-31', '---', '',
      '## 要約', '- **大事** なこと [[A社 打合せ|前回の打合せ]]', '- 参考 ![[絵コンテ.png]]', '%% 自分用 %%', '---',
      '## やること', '- [x] 送る', '- [ ] [資料](https://example.com/a_(1)) を読む', '> ==引用==', '```'].join('\r\n'));
    expect(M.toOutline(t)).toBe('秋の企画\n・要約\n  ・大事 なこと 前回の打合せ\n  ・参考 絵コンテ.png\n・やること\n  ・送る\n  ・資料 を読む https://example.com/a_(1)\n  ・引用');
    expect(t.c[1].c.map(n => n.done)).toEqual([true, undefined, undefined]);
    expect(M.sanitizeTree(t)).toEqual(t);
  });
  test('プロパティではない --- や、ただの記号は中身を消さない', () => {
    expect(M.toOutline(M.fromOutline('---\n- A\n---\n- B', '題'))).toBe('題\n・A\n・B');
    expect(M.toOutline(M.fromOutline('- 5 * 3\n- a_b_c\n- [未定] の件\n- [x](javascript:alert(1))', '題'))).toBe('題\n・5 * 3\n・a_b_c\n・[未定] の件\n・[x](javascript:alert(1))');
    expect(M.fromOutline('---\ntitle: 空\n---\n')).toBeNull();
  });
  test('文章でコピーに手元メモは入らない', () => expect(M.toOutline(tree())).not.toContain('ひみつ'));
  test('写しは id が変わり、チェックが外れる。元は変わらない', () => {
    const src = tree(); const c = M.copyTree(src);
    expect(c.id).not.toBe('root'); expect(c.c[0].done).toBeUndefined(); expect(c.c[0].note).toBe('ひみつ');
    expect(M.copyTree(src, { keepNotes: false }).c[0].note).toBeUndefined();
    expect(src).toEqual(tree());
  });
  test('マーカーは決まった3色だけを通し、コピーしても残る', () => {
    const src = M.sanitizeTree({ id: 'root', t: '中心', c: ['y', 'p', 'b', 'red', '"><img>', true].map(hl => ({ t: '枝', hl, c: [] })) });
    expect(src.c.map(n => n.hl)).toEqual(['y', 'p', 'b', undefined, undefined, undefined]);
    expect(M.copyTree(src).c.map(n => n.hl).slice(0, 3)).toEqual(['y', 'p', 'b']);
  });
  test('一部のマーカー：引く・重ねる・消す・全体になる', () => {
    const n = { t: '参加費は3000円くらい', c: [] };
    M.paint(n, 4, 9, 'y'); expect(n.hr).toEqual([[4, 9, 'y']]);
    expect(M.segments(n)).toEqual([['参加費は', ''], ['3000円', 'y'], ['くらい', '']]);
    M.paint(n, 0, 6, 'p'); expect(n.hr).toEqual([[0, 6, 'p'], [6, 9, 'y']]);
    M.paint(n, 2, 4, ''); expect(n.hr).toEqual([[0, 2, 'p'], [4, 6, 'p'], [6, 9, 'y']]);
    M.paint(n, 0, 12, 'b'); expect(n).toEqual({ t: '参加費は3000円くらい', hl: 'b', c: [] });
    M.paint(n, 0, 4, ''); expect(n.hl).toBeUndefined(); expect(n.hr).toEqual([[4, 12, 'b']]);
    M.paint(n, 0, 12, ''); expect(n).not.toHaveProperty('hr');
  });
  test('一部のマーカーは、文字を直しても同じ言葉に付いたまま', () => {
    const go = (t, to, a = 4, b = 9) => { const n = { t, hr: [[a, b, 'y']] }; M.setText(n, to); return M.segments(n).filter(x => x[1]).map(x => x[0]).join('|'); };
    expect(go('参加費は3000円くらい', '1人の参加費は3000円くらい')).toBe('3000円');   // 前に足す
    expect(go('参加費は3000円くらい', '参加費は3000円くらいです')).toBe('3000円');     // 後ろに足す
    expect(go('参加費は3000円くらい', '参加費は3500円くらい')).toBe('3500円');         // 中を直す
    expect(go('参加費は3000円くらい', '参加費は約3000円くらい')).toBe('3000円');       // すぐ前に足す
    expect(go('参加費は3000円くらい', '参加費はくらい')).toBe('');                     // 言葉ごと消す
    expect(go('参加費は3000円くらい', '参加費は無料くらい')).toBe('無料');             // 言葉ごと替える
    expect(go('  あいう', 'あいう', 2, 4)).toBe('あい');                               // 前の空白を取る
  });
  test('一部のマーカーのおかしな形は落とす', () => {
    const hr = x => M.sanitizeTree({ t: 'あいうえお', c: [], hr: x }).hr;
    expect(hr([[3, 99, 'y'], [0, 2, 'p'], [1, 3, 'b']])).toEqual([[0, 2, 'p'], [2, 3, 'b'], [3, 5, 'y']]);
    for (const x of [null, 'a', {}, [[0, 1]], [[1, 1, 'y']], [[2, 1, 'y']], [[0, 1, 'red']], [['0', 1, 'y']], [[0.5, 1, 'y']], [[7, 9, 'y']]]) expect(hr(x)).toBeUndefined();
    expect(M.sanitizeTree({ t: 'あ'.repeat(400), c: [], hr: Array.from({ length: 200 }, (_, i) => [i * 2, i * 2 + 1, 'y']) }).hr).toHaveLength(50);
    expect(M.sanitizeTree({ t: 'あい', c: [], hl: 'y', hr: [[0, 1, 'p']] })).not.toHaveProperty('hr');
  });
  test('背景の色は決まった6色だけを通し、コピーしても残る', () => {
    const src = M.sanitizeTree({ t: '中心', c: ['y', 'o', 'p', 'v', 'b', 'g', 'red', 'y onclick', 1].map(bg => ({ t: '枝', bg, hr: [[0, 1, 'y']], c: [] })) });
    expect(src.c.map(n => n.bg)).toEqual(['y', 'o', 'p', 'v', 'b', 'g', undefined, undefined, undefined]);
    expect(M.copyTree(src).c[1]).toMatchObject({ bg: 'o', hr: [[0, 1, 'y']] });
  });
  test('進み具合は中心を数えない', () => expect(M.progress(tree())).toEqual({ done: 1, total: 2 }));
  test('配置：重ならず、たたんだ枝の下は置かない', () => {
    const t = M.builtinTree('interview'); const sizes = {}; M.each(t, n => { sizes[n.id] = { w: 120, h: 34 }; });
    const boxes = Object.values(M.layout(t, sizes).pos);
    boxes.forEach((a, i) => boxes.slice(i + 1).forEach(b => expect(a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h).toBe(false)));
    t.c[0].fold = true;
    expect(M.layout(t, sizes).pos[t.c[0].c[0].id]).toBeUndefined();
  });
  test('会議の題名は日本時間・敬称は二重に付けない', () => {
    expect(M.meetingTitle({ at: '2027-01-08T06:00:00Z', who: '見本', name: '採用面接' })).toBe('1/8 15:00 見本さん 採用面接');
    expect(M.meetingTitle({ at: '2027-01-07T15:30:00Z', who: '見本様', name: '' })).toBe('1/8 00:30 見本様');
  });
  test('はじめから入っているテンプレートは、どれも保存できる形', () => {
    expect(M.builtinList().length).toBeGreaterThan(2);
    M.builtinList().forEach(b => { const t = M.builtinTree(b.key); expect(M.sanitizeTree(t)).toEqual(t); });
  });
});

describe('API', () => {
  test('未ログインは 401', async () => { user = null; expect((await call('GET')).status).toBe(401); });
  test('作る → 開く → 保存 → 一覧。一覧に中身は入らない', async () => {
    const m = await make({ meeting_at: '2027-01-08T15:00:00+09:00', meeting_url: 'https://example.com/m', shared: true });
    expect(m).toMatchObject({ title: '面談', mine: true, shared: false, meeting_at: '2027-01-08T06:00:00.000Z', rev: 1 });
    expect(m).not.toHaveProperty('owner_id');
    const s = await call('PUT', '/' + m.id, { rev: 1, title: '面談2' });
    expect(s.body.rev).toBe(2);
    expect((await call('GET', '/' + m.id)).body).toMatchObject({ title: '面談2', data: { t: '中心' } });
    const l = (await call('GET')).body;
    expect(l.mine).toHaveLength(1); expect(l.mine[0]).not.toHaveProperty('data');
  });
  test('一覧は先頭5つの大項目の文字だけを取得し、メモ・葉・内部の別名を返さない', async () => {
    const data = { id: 'root', t: '中心', note: '中心の秘密', c: Array.from({ length: 7 }, (_, i) => ({ id: 'a' + i, t: '話題' + i, note: '大項目の秘密', link: 'https://example.com/secret', c: [{ id: 'b' + i, t: '葉の秘密', c: [] }] })) };
    await make({ data });
    const source = require('../supabase'), original = source.from, selects = [];
    const spy = jest.spyOn(source, 'from').mockImplementation(table => {
      const q = original(table), select = q.select;
      q.select = cols => { if (table === 'mindmaps') selects.push(cols); return select.call(q, cols); };
      return q;
    });
    try {
      const l = (await call('GET')).body;
      expect(l.mine[0].preview).toEqual(['話題0', '話題1', '話題2', '話題3', '話題4']);
      expect(l.mine[0]).not.toHaveProperty('data');
      expect(l.mine[0]).not.toHaveProperty('b0');
      expect(JSON.stringify(l)).not.toMatch(/秘密|secret|話題5|話題6/);
      expect(selects).toHaveLength(2);
      selects.forEach(cols => {
        expect(cols.split(',').map(c => c.trim())).not.toContain('data');
        for (let i = 0; i < 5; i++) expect(cols).toContain(`b${i}:data->c->${i}->>t`);
      });
    } finally { spy.mockRestore(); }
  });
  test('空のマップの見本は空配列、他人には公開中の見本だけを返す', async () => {
    const hidden = await make({ title: '非公開', data: { id: 'r', t: '中心', c: [{ id: 'a', t: '非公開の枝', c: [] }] } });
    const shared = await make();
    await call('PUT', '/' + shared.id, { rev: 1, shared: true });
    const empty = await make({ data: { id: 'r', t: '白紙', c: [] } });
    expect((await call('GET')).body.mine.find(r => r.id === empty.id).preview).toEqual([]);
    user = KEN;
    const l = (await call('GET')).body;
    expect(l.mine).toEqual([]);
    expect(l.shared).toHaveLength(1);
    expect(l.shared[0]).toMatchObject({ id: shared.id, preview: ['枝'] });
    expect(JSON.stringify(l)).not.toContain(hidden.id);
    expect(JSON.stringify(l)).not.toMatch(/非公開|ひみつ|葉/);
  });
  test('古い画面からの保存は 409 で、上書きしない', async () => {
    const m = await make(); await call('PUT', '/' + m.id, { rev: 1, title: '新しい' });
    expect(await call('PUT', '/' + m.id, { rev: 1, title: '古い' })).toMatchObject({ status: 409, body: { rev: 2 } });
    expect(db.mindmaps[0].title).toBe('新しい');
  });
  test('ほかの人には、admin でも、見えない・変えられない・消せない・写せない', async () => {
    const m = await make(); user = KEN;
    expect((await call('GET')).body).toEqual({ mine: [], shared: [] });
    for (const [me, p, b] of [['GET', ''], ['PUT', '', { rev: 1, title: 'x' }], ['DELETE', ''], ['POST', '/copy', {}], ['POST', '/restore', {}]]) expect((await call(me, `/${m.id}${p}`, b)).status).toBe(404);
    expect(db.mindmaps).toHaveLength(1); expect(db.mindmaps[0]).toMatchObject({ title: '面談', deleted_at: null });
  });
  test('公開すると、見る・写すだけできる。写しは自分だけのもの', async () => {
    const m = await make(); await call('PUT', '/' + m.id, { rev: 1, shared: true }); user = KEN;
    const l = (await call('GET')).body;
    expect(l.shared[0]).toMatchObject({ id: m.id, mine: false, owner: { nickname: 'はな' } });
    expect((await call('GET', '/' + m.id)).body.mine).toBe(false);
    expect((await call('PUT', '/' + m.id, { rev: 2, title: 'x' })).status).toBe(404);
    expect((await call('DELETE', '/' + m.id)).status).toBe(404);
    const c = await call('POST', `/${m.id}/copy`, {});
    expect(c.status).toBe(201); expect(c.body).toMatchObject({ mine: true, shared: false });
    expect(c.body.data.c[0].done).toBeUndefined();
    user = HANA; expect((await call('GET', '/' + c.body.id)).status).toBe(404);
  });
  test('テンプレートにすると、相手の名前・日時・メモが残らない', async () => {
    const m = await make({ title: '1/8 見本さん 面談', meeting_at: '2027-01-08T06:00:00Z', meeting_url: 'https://example.com/m' });
    const c = (await call('POST', `/${m.id}/copy`, { is_template: true, title: '面談の型', keep_notes: false })).body;
    expect(c).toMatchObject({ is_template: true, title: '面談の型', meeting_at: null, meeting_url: null, data: { t: '面談の型' } });
    expect(JSON.stringify(c)).not.toContain('ひみつ');
  });
  test('削除と取り消し', async () => {
    const m = await make();
    expect((await call('DELETE', '/' + m.id)).status).toBe(200);
    expect((await call('GET', '/' + m.id)).status).toBe(404);
    expect((await call('PUT', '/' + m.id, { rev: 1, title: 'x' })).status).toBe(404);
    await call('POST', `/${m.id}/restore`);
    expect((await call('GET', '/' + m.id)).status).toBe(200);
  });
  describe('声とAIを動かす、本人のMac', () => {
    const BOSS = { id: 'u-boss', role: 'admin', email: 'boss@example.com' };
    const mac = async (method, path, key, body) => {
      const r = await fetch(base.replace('/haruka/mindmaps', '/mindmap-mac') + path, { method, headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) }, body: body && JSON.stringify(body) });
      const t = await r.text(); let j = t; try { j = JSON.parse(t); } catch { /* 画面のファイル */ } return { status: r.status, body: j };
    };
    const pair = async (phone) => { user = BOSS; return (await call('POST', '/mac', { phone })).body.key; };
    beforeEach(() => { db.users.push({ ...BOSS, full_name: '見本　太郎', is_active: true }); });
    test('使えるのは最高管理者だけ。ほかの人は admin でも使えない', async () => {
      for (const u of [HANA, KEN]) { user = u; expect((await call('GET', '/mac')).body).toEqual({ ok: false }); expect((await call('POST', '/mac', {})).status).toBe(403); expect((await call('DELETE', '/mac')).status).toBe(403); }
      user = null; expect((await call('GET', '/mac')).status).toBe(401); expect((await call('POST', '/mac', {})).status).toBe(401);
      user = BOSS; expect((await call('GET', '/mac')).body).toMatchObject({ ok: true, me: BOSS.id, phone: null });
      expect((await call('POST', '/mac', { phone: 'https://evil.example.com' })).status).toBe(400);
      const key = await pair('https://my-mac.abc.ts.net:8444');
      expect(key).toMatch(/^[\w-]{43}$/); expect(JSON.stringify(db.mindmap_macs)).not.toContain(key);
      expect((await call('GET', '/mac')).body.phone).toBe('https://my-mac.abc.ts.net:8444');
    });
    test('鍵で使えるのは、本人のマップだけ', async () => {
      const his = await make({ title: 'はなのマップ' }); const key = await pair();
      const m = (await mac('POST', '/maps', key, { title: '会議', data: tree(), meeting_url: 'https://example.com/r/1' })).body;
      expect(m.mine).toBe(true); expect((await mac('GET', '/maps', key)).body.mine).toMatchObject([{ id: m.id, meeting_url: 'https://example.com/r/1' }]);
      expect((await mac('PUT', `/maps/${m.id}`, key, { rev: 1, title: '直した' })).body.rev).toBe(2);
      expect((await mac('GET', `/maps/${his.id}`, key)).status).toBe(404); expect((await mac('PUT', `/maps/${his.id}`, key, { rev: 1, title: 'x' })).status).toBe(404);
      expect((await mac('GET', '/maps/mac', key)).status).toBe(404); expect((await mac('POST', '/mac', key, {})).status).toBe(404);   // 鍵で鍵は作れない
    });
    test('鍵なし・違う鍵・作り直し・外したあと・最高管理者でなくなったら 401', async () => {
      for (const k of [null, 'x', 'A'.repeat(43)]) expect((await mac('GET', '/maps', k)).status).toBe(401);
      const a = await pair(), b = await pair(); expect((await mac('GET', '/maps', a)).status).toBe(401); expect((await mac('GET', '/maps', b)).status).toBe(200);
      const u = db.users.find(x => x.id === BOSS.id);
      u.is_active = false; expect((await mac('GET', '/maps', b)).status).toBe(401); u.is_active = true;
      u.role = 'editor'; expect((await mac('GET', '/maps', b)).status).toBe(401); u.role = 'admin';
      await call('DELETE', '/mac'); expect((await mac('GET', '/maps', b)).status).toBe(401);
    });
    test('画面のファイルは決まった場所のものだけ', async () => {
      const key = await pair();
      expect((await mac('GET', '/app/index.html', key)).body).toContain('mac.js'); expect((await mac('GET', '/app/core.js', key)).body).toContain('MindmapCore');
      for (const f of ['none.js', '..%2F..%2Fserver.js', '%2E%2E%2F%2E%2E%2Fpackage.json', '.env']) expect((await mac('GET', '/app/' + f, key)).status).toBe(404);
      expect((await mac('GET', '/app/index.html', null)).status).toBe(401);
    });
    test('ほかの人が公開したマップの一覧に、会議のリンクは入らない', async () => {
      user = HANA; const m = await make({ meeting_url: 'https://example.com/secret' }); await call('PUT', '/' + m.id, { rev: 1, shared: true });
      user = KEN; const { shared } = (await call('GET')).body; expect(shared).toHaveLength(1); expect(shared[0]).not.toHaveProperty('meeting_url');
    });
  });
  test('おかしな入力は 400、番号でない id は 404', async () => {
    for (const b of [{}, { title: 'x' }, { data: [] }, { data: tree(), slides_url: 'javascript:alert(1)' }, { data: tree(), meeting_at: 'きのう' }]) expect((await call('POST', '', b)).status).toBe(400);
    const m = await make(); expect((await call('PUT', '/' + m.id, { title: 'x' })).status).toBe(400);
    expect((await call('GET', '/abc')).status).toBe(404);
  });
  test('テーブルがまだ無いときは 503', async () => {
    db.error = { code: 'PGRST205', message: "Could not find the table 'public.mindmaps'" };
    expect((await call('GET')).status).toBe(503);
  });
});
