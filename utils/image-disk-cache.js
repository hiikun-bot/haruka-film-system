'use strict';
// utils/image-disk-cache.js
// =====================================================
// 配信用の画像（サムネなど）を一時ディレクトリに置いておく小さなキャッシュ。
//
// なぜ必要か:
//   作品サムネ・思い出アルバムのサムネ・つぶやきの画像は、表示のたびに
//   「DB を 1 往復 → Drive のメタ → 画像の取得」をやり直していた（1 枚あたり 1 秒強）。
//   一度取った画像をサーバーに置いておけば、2 回目からは DB にも Drive にも行かずに返せる。
//
// 置き場所をメモリではなくディスク（os.tmpdir()）にしている理由:
//   - Node のメモリを増やさない（Railway はメモリの使用量で課金される）
//   - lib/portfolio-poster.js のポスターと同じ置き方（デプロイで消えるが取り直せる）
//
// 仕様:
//   - キーは「id（ファイル 1 つ）× variant（サイズなど）」。ファイル名はキーのハッシュにするので、
//     URL から来た id をそのままパスに使わない（パストラバーサル対策）。
//   - 索引（どのキーがどのファイルか）はメモリに持つ。プロセスが変われば空から始まる。
//   - 上限: 全体が maxBytes を超えたら、長く使われていないものから捨てる（LRU）。
//           1 件が maxEntryBytes を超えるものは入れない。期限 ttlMs を過ぎたものは返さない。
//   - deleteId(id) で、その id の全 variant をすぐ捨てる（元のファイルを消した・差し替えたときに呼ぶ）。
//     取得の途中で deleteId された分は、取得を始める前の begin(id) の控えを put に渡すことで入れない
//     （消したはずの画像が、並んで走っていた取得の結果で戻るのを防ぐ）。
//   - ファイルの読み書きに失敗しても配信は止めない（get は null、put は false を返すだけ）。
//     失敗が続いたら、このプロセスではキャッシュを使うのをやめる。
//   - 止めたいときは環境変数 IMAGE_DISK_CACHE=off。置き場所は IMAGE_DISK_CACHE_DIR で変えられる
//     （その下に haruka-img-cache/<名前>-<プロセス番号>/ を作る）。
//   - 置いた画像を「返してよいか」（元のファイルがまだあるか・見せてよい相手か）は、呼び出し側が決める。
//     ここは画像のバイト列を置いておくだけで、期限 ttlMs は「置いておく時間」でしかない。
// =====================================================

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const STALE_DIR_MS = 48 * 60 * 60 * 1000;      // 別のプロセスが置いたままのディレクトリを消す目安
const INVALIDATION_KEEP_MS = 10 * 60 * 1000;   // deleteId の記録を覚えておく時間（並んで走る取得より十分長く）
const INVALIDATION_PRUNE_AT = 1000;            // 記録がこの件数を超えたら古いものを捨てる
const MAX_CONSECUTIVE_ERRORS = 5;              // 読み書きの失敗がこれだけ続いたら使うのをやめる
const FATAL_CODES = new Set(['ENOSPC', 'EROFS', 'EACCES', 'EPERM', 'EDQUOT']);

// 置き場所の親。IMAGE_DISK_CACHE_DIR を指定しても、必ずその下に専用の haruka-img-cache を作って使う
// （古いディレクトリの掃除が、指定された場所にある関係のないものへ及ばないように）
const BASE_NAME = 'haruka-img-cache';
const OWN_DIR_RE = /^[a-zA-Z0-9_-]+-(\d+)$/;   // 「名前-プロセス番号」
const MARKER_FILE = '.haruka-img-cache';        // このキャッシュが作った置き場所である印（掃除はこの印があるものだけ）
function baseDir() {
  return path.join(process.env.IMAGE_DISK_CACHE_DIR || os.tmpdir(), BASE_NAME);
}

// 進行中の書き込み・削除・掃除。テストが「終わるまで待つ」ために覚えておく（本番の動きには関係しない）
const pendingOps = new Set();
function track(p) {
  pendingOps.add(p);
  const done = () => { pendingOps.delete(p); };
  p.then(done, done);
  return p;
}

/** 進行中の書き込み・削除・掃除がすべて終わるのを待つ（テスト用。全キャッシュ共通） */
async function whenIdle() {
  while (pendingOps.size) await Promise.allSettled([...pendingOps]);
}

/** そのプロセス番号のプロセスが動いているか。分からないときは「動いている」（＝消さない側）に倒す */
function processAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return true;
  try {
    process.kill(pid, 0);   // シグナル 0 は「送れるか」を確かめるだけで、相手には何も届かない
    return true;
  } catch (e) {
    return !(e && e.code === 'ESRCH');
  }
}

/** バイト列から ETag を作る（中身が同じなら同じ値） */
function etagOf(buf) {
  return `"${crypto.createHash('sha1').update(buf).digest('base64url').slice(0, 22)}"`;
}

/** リクエストの If-None-Match が etag と一致するか（W/ 付き・複数指定・* に対応） */
function etagMatches(req, etag) {
  const header = req && req.headers && req.headers['if-none-match'];
  if (!header || !etag) return false;
  const strip = (s) => String(s).trim().replace(/^W\//, '');
  if (String(header).trim() === '*') return true;
  const want = strip(etag);
  return String(header).split(',').some((t) => strip(t) === want);
}

/**
 * @param {object} opts
 * @param {string} opts.name            キャッシュの名前（ディレクトリ名に使う。英数字・_・- のみ）
 * @param {number} [opts.maxBytes]      全体の上限（既定 32MB）
 * @param {number} [opts.maxEntryBytes] 1 件の上限（既定 512KB。超えるものは入れない）
 * @param {number} [opts.ttlMs]         置いておく時間（既定 6 時間）
 * @param {string} [opts.dir]           置き場所（このキャッシュ専用。中身は最初に消す）
 * @param {boolean} [opts.enabled]      false で常に素通し
 * @param {Function} [opts.now]         現在時刻（テスト用）
 * @param {{warn:Function,log:Function}} [opts.logger]
 */
function createImageDiskCache(opts = {}) {
  const name = String(opts.name || 'default').replace(/[^a-zA-Z0-9_-]/g, '') || 'default';
  const maxBytes = Number(opts.maxBytes) > 0 ? Number(opts.maxBytes) : 32 * 1024 * 1024;
  const maxEntryBytes = Number(opts.maxEntryBytes) > 0 ? Number(opts.maxEntryBytes) : 512 * 1024;
  const defaultTtlMs = Number(opts.ttlMs) > 0 ? Number(opts.ttlMs) : 6 * 60 * 60 * 1000;
  const sharedBase = !opts.dir;
  const dir = opts.dir || path.join(baseDir(), `${name}-${process.pid}`);
  const logger = opts.logger || console;
  const now = typeof opts.now === 'function' ? opts.now : Date.now;
  let enabled = opts.enabled !== false && String(process.env.IMAGE_DISK_CACHE || '').trim().toLowerCase() !== 'off';

  const index = new Map();        // fullKey -> entry（挿入順 = 使われた順。先頭が最も長く使われていないもの）
  const byId = new Map();         // id -> Set<fullKey>
  const invalidated = new Map();  // id -> { epoch, at }（deleteId の記録）
  const writing = new Set();      // 書き込み中の fullKey
  let totalBytes = 0;
  let epoch = 0;                  // deleteId / clear のたびに増える通し番号
  let clearedEpoch = 0;
  let prunedEpoch = 0;            // 忘れた deleteId の記録のうち、いちばん新しい通し番号
  let fileSeq = 0;
  let dirReady = null;            // 置き場所を用意する Promise
  let consecutiveErrors = 0;
  let announced = false;
  const stats = { hits: 0, misses: 0, puts: 0, evictions: 0, errors: 0 };

  const keyOf = (id, variant) => `${String(id)}\u0000${variant == null ? '' : String(variant)}`;
  const unlinkQuiet = (file) => { track(fs.promises.unlink(file).catch(() => {})); };
  const newFilePath = (fullKey) => {
    const hash = crypto.createHash('sha256').update(fullKey).digest('hex').slice(0, 40);
    fileSeq += 1;
    return path.join(dir, `${hash}-${fileSeq.toString(36)}.img`);
  };

  function resetIndex() {
    index.clear();
    byId.clear();
    totalBytes = 0;
  }

  function removeEntry(fullKey) {
    const e = index.get(fullKey);
    if (!e) return;
    index.delete(fullKey);
    totalBytes -= e.size;
    const set = byId.get(e.id);
    if (set) {
      set.delete(fullKey);
      if (!set.size) byId.delete(e.id);
    }
    unlinkQuiet(e.file);
  }

  function disable(reason) {
    if (!enabled) return;
    enabled = false;
    resetIndex();
    try {
      logger.warn(`[image-disk-cache] ${name}: 置き場所が使えないため、このプロセスではキャッシュを止めます（配信は続きます）: ${reason}`);
    } catch (_) { /* ログに失敗しても何もしない */ }
    track(fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {}));
  }

  function noteError(where, e) {
    stats.errors += 1;
    consecutiveErrors += 1;
    const code = e && e.code;
    if (FATAL_CODES.has(code) || consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) {
      disable(`${where}: ${(e && e.message) || code || 'unknown'}`);
    }
  }

  // 別のプロセス（前回の起動・ローカルでの再起動）が置いたままの古いディレクトリを消す。失敗しても何もしない。
  // 消すのは、次の全部に当てはまるものだけ（関係のないもの・まだ使われているものを消さない）:
  //   名前が「名前-プロセス番号」の形 / そのプロセスがもう動いていない /
  //   48 時間より前から触られていない / 中にこのキャッシュの印（MARKER_FILE）がある
  function sweepStaleSiblings() {
    track((async () => {
      const base = path.dirname(dir);
      const entries = await fs.promises.readdir(base, { withFileTypes: true });
      const cutoff = Date.now() - STALE_DIR_MS;
      for (const ent of entries) {
        const m = ent.isDirectory() ? OWN_DIR_RE.exec(ent.name) : null;
        if (!m) continue;
        const p = path.join(base, ent.name);
        if (p === dir || processAlive(Number(m[1]))) continue;
        try {
          const st = await fs.promises.stat(p);
          if (st.mtimeMs >= cutoff) continue;
          await fs.promises.access(path.join(p, MARKER_FILE));   // 印が無ければここで抜ける
          await fs.promises.rm(p, { recursive: true, force: true });
        } catch (_) { /* 印が無い・消せない ものはそのままにする */ }
      }
    })().catch(() => {}));
  }

  function ensureDir() {
    if (!dirReady) {
      const p = (async () => {
        // 同じ場所に前のプロセスのファイルが残っていても索引に無いので使えない。消してから作る
        await fs.promises.rm(dir, { recursive: true, force: true });
        await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
        await fs.promises.writeFile(path.join(dir, MARKER_FILE), `${name}\n${process.pid}\n`, { mode: 0o600 });
        if (sharedBase) sweepStaleSiblings();
        if (!announced) {
          announced = true;
          try { logger.log(`[image-disk-cache] ${name}: ${dir}（上限 ${Math.round(maxBytes / 1024 / 1024)}MB）`); } catch (_) { /* noop */ }
        }
      })();
      dirReady = p;
      p.catch(() => { if (dirReady === p) dirReady = null; });
    }
    return dirReady;
  }

  function invalidatedSince(id, ticket) {
    // 忘れた記録（prunedEpoch）は、どの id のものか分からないので「捨てられた」とみなす（入れない側に倒す）
    if (clearedEpoch > ticket || prunedEpoch > ticket) return true;
    const rec = invalidated.get(id);
    return !!rec && rec.epoch > ticket;
  }

  function pruneInvalidated() {
    const cutoff = now() - INVALIDATION_KEEP_MS;
    for (const [id, rec] of invalidated) {
      if (rec.at >= cutoff) continue;
      invalidated.delete(id);
      if (rec.epoch > prunedEpoch) prunedEpoch = rec.epoch;
    }
  }

  /**
   * 取得を始める前に呼ぶ。返した控えを put の begin に渡すと、
   * その間に deleteId / clear された id の画像は入れない。
   */
  function begin() {
    return epoch;
  }

  /** 置いてある画像を返す。無い・期限切れ・読めないときは null */
  async function get(id, variant) {
    if (!enabled) return null;
    const fullKey = keyOf(id, variant);
    const e = index.get(fullKey);
    if (!e) { stats.misses += 1; return null; }
    if (e.expiresAt <= now()) {
      removeEntry(fullKey);
      stats.misses += 1;
      return null;
    }
    let buf;
    try {
      buf = await fs.promises.readFile(e.file);
    } catch (err) {
      if (index.get(fullKey) === e) removeEntry(fullKey);
      // ファイルが無いだけ（別のプロセスの掃除など）は失敗に数えない
      if (!err || err.code !== 'ENOENT') noteError('get', err);
      stats.misses += 1;
      return null;
    }
    // 読んでいる間に捨てられた・入れ替わった（deleteId など）ものは返さない
    if (index.get(fullKey) !== e) { stats.misses += 1; return null; }
    if (buf.length !== e.size) {
      removeEntry(fullKey);
      stats.misses += 1;
      return null;
    }
    index.delete(fullKey);
    index.set(fullKey, e);          // 使われたものを後ろへ（LRU）
    consecutiveErrors = 0;
    stats.hits += 1;
    return { buf, mime: e.mime, etag: e.etag };
  }

  /**
   * 画像を置く。入れたら true、入れなかったら false（例外は投げない）。
   * @param {string} id
   * @param {string|number} variant
   * @param {Buffer} buf
   * @param {{mime?: string, ttlMs?: number, begin?: number}} [o]
   */
  function put(id, variant, buf, o = {}) {
    return track(putInner(id, variant, buf, o));
  }

  async function putInner(id, variant, buf, o) {
    if (!enabled) return false;
    if (!Buffer.isBuffer(buf) || buf.length === 0 || buf.length > maxEntryBytes || buf.length > maxBytes) return false;
    const sid = String(id);
    const fullKey = keyOf(sid, variant);
    const since = o.begin != null ? Number(o.begin) : epoch;
    if (invalidatedSince(sid, since)) return false;
    if (writing.has(fullKey)) return false;      // 同じ画像を並んで書かない（先の 1 本に任せる）
    writing.add(fullKey);
    let file = null;
    try {
      await ensureDir();
      if (!enabled) return false;
      file = newFilePath(fullKey);
      await fs.promises.writeFile(file, buf, { mode: 0o600 });
      // 書いている間に deleteId / clear された・使うのをやめた ときは入れない
      if (!enabled || invalidatedSince(sid, since)) {
        unlinkQuiet(file);
        return false;
      }
      removeEntry(fullKey);                      // 同じキーの古い分があれば入れ替える
      const ttl = Number(o.ttlMs) > 0 ? Number(o.ttlMs) : defaultTtlMs;
      const entry = { id: sid, file, size: buf.length, mime: o.mime || null, etag: etagOf(buf), expiresAt: now() + ttl };
      index.set(fullKey, entry);
      let set = byId.get(sid);
      if (!set) { set = new Set(); byId.set(sid, set); }
      set.add(fullKey);
      totalBytes += entry.size;
      while (totalBytes > maxBytes) {
        const oldest = index.keys().next().value;
        if (oldest === undefined || oldest === fullKey) break;
        removeEntry(oldest);
        stats.evictions += 1;
      }
      consecutiveErrors = 0;
      stats.puts += 1;
      return true;
    } catch (e) {
      if (file) unlinkQuiet(file);
      if (e && e.code === 'ENOENT') {
        // 置き場所ごと消された（別のプロセスの掃除など）。索引も空にして、次の put で作り直す
        resetIndex();
        dirReady = null;
      }
      noteError('put', e);
      return false;
    } finally {
      writing.delete(fullKey);
    }
  }

  /** id の画像（全 variant）を捨てる。取得中の分も入らないようにする */
  function deleteId(id) {
    const sid = String(id);
    epoch += 1;
    invalidated.set(sid, { epoch, at: now() });
    if (invalidated.size > INVALIDATION_PRUNE_AT) pruneInvalidated();
    const set = byId.get(sid);
    if (set) {
      for (const fullKey of [...set]) removeEntry(fullKey);
    }
  }

  /** 全部捨てる */
  function clear() {
    epoch += 1;
    clearedEpoch = epoch;
    for (const fullKey of [...index.keys()]) removeEntry(fullKey);
  }

  function info() {
    return { name, dir, enabled, entries: index.size, bytes: totalBytes, maxBytes, maxEntryBytes, ttlMs: defaultTtlMs, ...stats };
  }

  return { begin, get, put, deleteId, clear, info };
}

module.exports = { createImageDiskCache, etagOf, etagMatches, whenIdle };
