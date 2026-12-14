// utils/image-disk-cache.js（配信用の画像を一時ディレクトリに置くキャッシュ）のテスト。
// 置き場所はテストごとに作る一時ディレクトリ。実際にファイルを読み書きする。
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createImageDiskCache, etagOf, etagMatches, whenIdle } = require('../utils/image-disk-cache');

const quiet = { warn: jest.fn(), log: jest.fn() };
let root;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'hfs-imgcache-test-'));
  quiet.warn.mockClear();
  quiet.log.mockClear();
  delete process.env.IMAGE_DISK_CACHE;
  delete process.env.IMAGE_DISK_CACHE_DIR;
});
afterEach(() => {
  delete process.env.IMAGE_DISK_CACHE;
  delete process.env.IMAGE_DISK_CACHE_DIR;
  fs.rmSync(root, { recursive: true, force: true });
});

const make = (o = {}) => createImageDiskCache({ name: 't', dir: path.join(root, 'c'), logger: quiet, ...o });
const bytes = (n, fill = 7) => Buffer.alloc(n, fill);
// 置き場所の印（.haruka-img-cache）は数えない
const filesIn = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f !== '.haruka-img-cache') : []);
// 捨てたファイルの unlink は待たずに投げているので、少し待ってから数える
// 進行中の書き込み・削除・掃除が終わるまで待つ（固定時間は待たない）
const settle = () => whenIdle();

describe('置く・返す', () => {
  test('置いた画像を、同じ id・variant で返す（mime と ETag つき）', async () => {
    const c = make();
    const buf = bytes(100);
    expect(await c.get('f1', 480)).toBeNull();
    expect(await c.put('f1', 480, buf, { mime: 'image/jpeg' })).toBe(true);
    const hit = await c.get('f1', 480);
    expect(hit.buf.equals(buf)).toBe(true);
    expect(hit.mime).toBe('image/jpeg');
    expect(hit.etag).toBe(etagOf(buf));
    expect(await c.get('f1', 120)).toBeNull();   // サイズ違いは別物
    expect(await c.get('f2', 480)).toBeNull();
    expect(c.info()).toMatchObject({ entries: 1, bytes: 100, hits: 1, puts: 1 });
  });

  test('ファイル名に id をそのまま使わない（../ を含む id でも置き場所の外に書かない）', async () => {
    const c = make();
    expect(await c.put('../../evil', '../x', bytes(10), { mime: 'image/png' })).toBe(true);
    expect((await c.get('../../evil', '../x')).buf.length).toBe(10);
    expect(fs.readdirSync(root)).toEqual(['c']);
    const names = filesIn(path.join(root, 'c'));
    expect(names).toHaveLength(1);
    expect(names[0]).toMatch(/^[0-9a-f]{40}-[0-9a-z]+\.img$/);
  });

  test('同じキーに置き直すと新しい方を返し、古いファイルは残さない', async () => {
    const c = make();
    await c.put('f1', 1, bytes(10, 1));
    await c.put('f1', 1, bytes(20, 2));
    const hit = await c.get('f1', 1);
    expect(hit.buf.equals(bytes(20, 2))).toBe(true);
    expect(c.info()).toMatchObject({ entries: 1, bytes: 20 });
    await settle();
    expect(filesIn(path.join(root, 'c'))).toHaveLength(1);
  });

  test('空・Buffer 以外・1 件の上限を超えるものは入れない', async () => {
    const c = make({ maxEntryBytes: 50 });
    expect(await c.put('a', 1, Buffer.alloc(0))).toBe(false);
    expect(await c.put('a', 1, 'not a buffer')).toBe(false);
    expect(await c.put('a', 1, bytes(51))).toBe(false);
    expect(await c.put('a', 1, bytes(50))).toBe(true);
    expect(c.info().entries).toBe(1);
  });
});

describe('期限と上限', () => {
  test('期限を過ぎたものは返さず、捨てる', async () => {
    let t = 1000;
    const c = make({ ttlMs: 500, now: () => t });
    await c.put('f1', 1, bytes(10));
    t = 1499;
    expect(await c.get('f1', 1)).not.toBeNull();
    t = 1500;
    expect(await c.get('f1', 1)).toBeNull();
    expect(c.info().entries).toBe(0);
  });

  test('put ごとに期限を変えられる', async () => {
    let t = 0;
    const c = make({ ttlMs: 1000, now: () => t });
    await c.put('short', 1, bytes(10), { ttlMs: 10 });
    await c.put('long', 1, bytes(10));
    t = 500;
    expect(await c.get('short', 1)).toBeNull();
    expect(await c.get('long', 1)).not.toBeNull();
  });

  test('全体の上限を超えたら、長く使われていないものから捨てる', async () => {
    const c = make({ maxBytes: 250, maxEntryBytes: 100 });
    await c.put('a', 1, bytes(100));
    await c.put('b', 1, bytes(100));
    expect(await c.get('a', 1)).not.toBeNull();     // a を使う → b のほうが古くなる
    await c.put('c', 1, bytes(100));                // 300 > 250 → b を捨てる
    expect(await c.get('b', 1)).toBeNull();
    expect(await c.get('a', 1)).not.toBeNull();
    expect(await c.get('c', 1)).not.toBeNull();
    expect(c.info()).toMatchObject({ entries: 2, bytes: 200, evictions: 1 });
    await settle();
    expect(filesIn(path.join(root, 'c'))).toHaveLength(2);
  });
});

describe('捨てる', () => {
  test('deleteId は、その id の全サイズを捨てる（ほかの id は残す）', async () => {
    const c = make();
    await c.put('f1', 120, bytes(10));
    await c.put('f1', 480, bytes(20));
    await c.put('f2', 120, bytes(30));
    c.deleteId('f1');
    expect(await c.get('f1', 120)).toBeNull();
    expect(await c.get('f1', 480)).toBeNull();
    expect(await c.get('f2', 120)).not.toBeNull();
    expect(c.info()).toMatchObject({ entries: 1, bytes: 30 });
    await settle();
    expect(filesIn(path.join(root, 'c'))).toHaveLength(1);
  });

  test('取得の途中で deleteId された id は、begin の控えを渡した put で入らない', async () => {
    const c = make();
    const ticket = c.begin('f1');           // Drive へ取りに行く前
    c.deleteId('f1');                       // その間に元のファイルが消された
    expect(await c.put('f1', 1, bytes(10), { begin: ticket })).toBe(false);
    expect(await c.get('f1', 1)).toBeNull();
    // 消したあとに始めた取得は入る
    const later = c.begin('f1');
    expect(await c.put('f1', 1, bytes(10), { begin: later })).toBe(true);
    // ほかの id の deleteId には巻き込まれない
    const t2 = c.begin('f2');
    c.deleteId('f3');
    expect(await c.put('f2', 1, bytes(10), { begin: t2 })).toBe(true);
  });

  test('書き込みの途中で deleteId された分も残らない', async () => {
    const c = make();
    await c.put('warm', 1, bytes(5));       // 置き場所を先に用意しておく
    const p = c.put('f1', 1, bytes(10));
    c.deleteId('f1');                       // 書き込みが終わる前
    expect(await p).toBe(false);
    expect(await c.get('f1', 1)).toBeNull();
    await settle();
    expect(filesIn(path.join(root, 'c'))).toHaveLength(1);
  });

  test('読み出しの途中で deleteId されたら返さない', async () => {
    const c = make();
    await c.put('f1', 1, bytes(10));
    const p = c.get('f1', 1);
    c.deleteId('f1');
    expect(await p).toBeNull();
  });

  test('clear は全部捨て、取得中の分も入れない', async () => {
    const c = make();
    await c.put('a', 1, bytes(10));
    const ticket = c.begin('b');
    c.clear();
    expect(await c.get('a', 1)).toBeNull();
    expect(await c.put('b', 1, bytes(10), { begin: ticket })).toBe(false);
    expect(c.info()).toMatchObject({ entries: 0, bytes: 0 });
  });

  test('同じキーを並んで置こうとしたら、先の 1 本だけが書く', async () => {
    const c = make();
    const [a, b] = await Promise.all([c.put('f1', 1, bytes(10, 1)), c.put('f1', 1, bytes(10, 2))]);
    expect([a, b]).toEqual([true, false]);
    expect((await c.get('f1', 1)).buf.equals(bytes(10, 1))).toBe(true);
  });
});

describe('壊れても配信を止めない', () => {
  test('ファイルが外から消されていたら null を返し、索引からも外す（失敗には数えない）', async () => {
    const c = make();
    await c.put('f1', 1, bytes(10));
    for (const f of filesIn(path.join(root, 'c'))) fs.unlinkSync(path.join(root, 'c', f));
    expect(await c.get('f1', 1)).toBeNull();
    expect(c.info()).toMatchObject({ entries: 0, errors: 0, enabled: true });
  });

  test('中身の長さが索引と違うファイルは返さない', async () => {
    const c = make();
    await c.put('f1', 1, bytes(10));
    const f = filesIn(path.join(root, 'c'))[0];
    fs.writeFileSync(path.join(root, 'c', f), bytes(3));
    expect(await c.get('f1', 1)).toBeNull();
    expect(c.info().entries).toBe(0);
  });

  test('置き場所ごと消されたら、次の put で作り直す', async () => {
    const c = make();
    await c.put('f1', 1, bytes(10));
    fs.rmSync(path.join(root, 'c'), { recursive: true, force: true });
    expect(await c.put('f2', 1, bytes(10))).toBe(false);   // 書けない → 索引を空にして作り直しへ
    expect(c.info().entries).toBe(0);
    expect(await c.put('f2', 1, bytes(10))).toBe(true);
    expect(await c.get('f2', 1)).not.toBeNull();
  });

  test('置き場所が作れないときは例外を投げず、失敗が続いたら使うのをやめる', async () => {
    const blocker = path.join(root, 'file');
    fs.writeFileSync(blocker, 'x');                 // ファイルの下にディレクトリは作れない
    const c = createImageDiskCache({ name: 't', dir: path.join(blocker, 'c'), logger: quiet });
    for (let i = 0; i < 6; i += 1) expect(await c.put(`f${i}`, 1, bytes(10))).toBe(false);
    expect(c.info().enabled).toBe(false);
    expect(quiet.warn).toHaveBeenCalledTimes(1);
    expect(await c.get('f0', 1)).toBeNull();
    expect(await c.put('again', 1, bytes(10))).toBe(false);
  });
});

describe('設定', () => {
  test('IMAGE_DISK_CACHE=off なら何も置かない', async () => {
    process.env.IMAGE_DISK_CACHE = 'off';
    const c = make();
    expect(await c.put('f1', 1, bytes(10))).toBe(false);
    expect(await c.get('f1', 1)).toBeNull();
    expect(fs.existsSync(path.join(root, 'c'))).toBe(false);
    expect(c.info().enabled).toBe(false);
  });

  test('enabled:false でも同じ', async () => {
    const c = make({ enabled: false });
    expect(await c.put('f1', 1, bytes(10))).toBe(false);
    expect(await c.get('f1', 1)).toBeNull();
  });

  test('置き場所を指定しなければ IMAGE_DISK_CACHE_DIR/haruka-img-cache の下に「名前-プロセス番号」で作る', async () => {
    process.env.IMAGE_DISK_CACHE_DIR = path.join(root, 'base');
    const c = createImageDiskCache({ name: 'thumbs', logger: quiet });
    await c.put('f1', 1, bytes(10));
    expect(fs.readdirSync(path.join(root, 'base'))).toEqual(['haruka-img-cache']);
    expect(fs.readdirSync(path.join(root, 'base', 'haruka-img-cache'))).toEqual([`thumbs-${process.pid}`]);
    expect(fs.existsSync(path.join(root, 'base', 'haruka-img-cache', `thumbs-${process.pid}`, '.haruka-img-cache'))).toBe(true);
    expect(c.info().dir).toBe(path.join(root, 'base', 'haruka-img-cache', `thumbs-${process.pid}`));
  });

  test('同じ場所に残っていた前のプロセスのファイルは、最初に消す', async () => {
    const dir = path.join(root, 'c');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'leftover.img'), 'old');
    const c = make();
    await c.put('f1', 1, bytes(10));
    expect(filesIn(dir)).toHaveLength(1);
    expect(filesIn(dir)[0]).not.toBe('leftover.img');
  });

  test('48 時間より古い、別のプロセスのディレクトリを片付ける（新しいもの・関係のないものは残す）', async () => {
    process.env.IMAGE_DISK_CACHE_DIR = path.join(root, 'base');
    const base = path.join(root, 'base', 'haruka-img-cache');
    const stale = path.join(base, 'thumbs-99991');
    const fresh = path.join(base, 'thumbs-99992');
    const unrelated = path.join(base, 'something-else');          // 「名前-プロセス番号」の形ではない
    const outside = path.join(root, 'base', 'other-12345');       // 専用ディレクトリの外
    const noMarker = path.join(base, 'thumbs-99993');             // 形は合うが、このキャッシュの印が無い
    const alive = path.join(base, `thumbs-${process.ppid}`);      // まだ動いているプロセスのもの
    for (const d of [stale, fresh, unrelated, outside, noMarker, alive]) fs.mkdirSync(d, { recursive: true });
    for (const d of [stale, fresh, alive]) fs.writeFileSync(path.join(d, '.haruka-img-cache'), 'thumbs\n');
    fs.writeFileSync(path.join(stale, 'a.img'), 'x');
    const old = new Date(Date.now() - 72 * 60 * 60 * 1000);
    for (const d of [stale, unrelated, outside, noMarker, alive]) fs.utimesSync(d, old, old);
    const c = createImageDiskCache({ name: 'thumbs', logger: quiet });
    await c.put('f1', 1, bytes(10));
    await whenIdle();
    expect(fs.existsSync(stale)).toBe(false);
    expect(fs.existsSync(fresh)).toBe(true);
    expect(fs.existsSync(unrelated)).toBe(true);
    expect(fs.existsSync(outside)).toBe(true);
    expect(fs.existsSync(noMarker)).toBe(true);
    expect(fs.existsSync(alive)).toBe(true);
  });
});

describe('ETag', () => {
  test('中身が同じなら同じ ETag、違えば違う', () => {
    expect(etagOf(bytes(10, 1))).toBe(etagOf(bytes(10, 1)));
    expect(etagOf(bytes(10, 1))).not.toBe(etagOf(bytes(10, 2)));
    expect(etagOf(bytes(10))).toMatch(/^"[A-Za-z0-9_-]{22}"$/);
  });

  test('If-None-Match との照合（W/ 付き・複数・*）', () => {
    const etag = etagOf(bytes(10));
    const req = (v) => ({ headers: v === undefined ? {} : { 'if-none-match': v } });
    expect(etagMatches(req(etag), etag)).toBe(true);
    expect(etagMatches(req(`W/${etag}`), etag)).toBe(true);
    expect(etagMatches(req(`"other", ${etag}`), etag)).toBe(true);
    expect(etagMatches(req('*'), etag)).toBe(true);
    expect(etagMatches(req('"other"'), etag)).toBe(false);
    expect(etagMatches(req(undefined), etag)).toBe(false);
    expect(etagMatches(req(etag), null)).toBe(false);
  });
});
