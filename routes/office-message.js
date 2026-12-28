// routes/office-message.js — 💬 チャットのリアクションと画像（ADR 082）。routes/office.js から組み込む
//   POST /messages/:id/react  … {type} 押すたびに、付ける／はずす
//   GET  /messages/:id/image  … 画像。読めるのは、そのメッセージを読める人だけ（個別は当人ふたり。管理者も不可）
const supabase = require('../supabase');
const U = require('../utils/office');
const IMG = require('../utils/safe-image');
const { REACTIONS } = require('../utils/reactions');

const TYPES = [...REACTIONS.slice(0, 4), { type: 'lol', emoji: '🤣', label: '爆笑' }, { type: 'party', emoji: '🎉', label: 'お祝い' }].map(({ type, emoji, label }) => ({ type, emoji, label }));
const MAX_IMAGE = 3 * 1024 * 1024;       // 画面側で小さくしてから送るので、ふだんは 0.3MB ほど
const ONLY_IMAGE = '🖼 画像を送りました';  // 文字なしで送ったときの本文（お知らせや、近くの吹き出しにも出る）
const SHOW_MS = 10000;                   // いま見ている人の画面へ配る時間。通信が1回とんでも届くように

module.exports = (router, { wrap, ok }) => {
  let fresh = [];                        // さっき変わったリアクション { m, at, by, type, on, list }
  const sees = (me, m) => m.recipient_id === null || m.recipient_id === me || m.sender_id === me;
  async function find(req, res, me) {
    const id = Number(req.params.id);
    const m = Number.isSafeInteger(id) && id > 0 ? ok(await supabase.from('office_messages').select('id, sender_id, recipient_id, img').eq('id', id).maybeSingle()) : null;
    if (m && sees(me, m)) return m;
    res.status(404).json({ error: 'メッセージが見つかりませんでした' }); return null;   // 読めない人にも「無い」と返す
  }
  /** メッセージごとのリアクション { id: [{type, users}] }。並びはいつも同じ */
  async function of(ids) {
    const out = {}; if (!ids.length) return out;
    for (const r of ok(await supabase.from('office_message_reactions').select('message_id, user_id, type').in('message_id', ids))) ((out[r.message_id] ||= {})[r.type] ||= []).push(r.user_id);
    for (const k of Object.keys(out)) out[k] = TYPES.filter((t) => out[k][t.type]).map((t) => ({ type: t.type, users: out[k][t.type] }));
    return out;
  }

  router.post('/messages/:id/react', wrap(async (req, res, me) => {
    const { type } = req.body;
    if (!TYPES.some((t) => t.type === type)) return res.status(400).json({ error: '形が正しくありません' });
    const m = await find(req, res, me); if (!m) return undefined;
    const t = () => supabase.from('office_message_reactions'); const row = { message_id: m.id, user_id: me, type };
    const had = ok(await t().select('type').eq('message_id', m.id).eq('user_id', me).eq('type', type).maybeSingle());
    if (had) ok(await t().delete().eq('message_id', m.id).eq('user_id', me).eq('type', type));
    else { const { error } = await t().insert(row); if (error && error.code !== '23505') throw error; }   // 23505＝同時に2回押した
    const list = (await of([m.id]))[m.id] || []; const now = Date.now();
    fresh = [...fresh.filter((x) => now - x.at < SHOW_MS), { m, at: now, by: me, type, on: !had, list }];
    return res.json({ id: m.id, list });
  }));

  router.get('/messages/:id/image', wrap(async (req, res, me) => {
    const m = await find(req, res, me); if (!m) return undefined;
    const row = m.img ? ok(await supabase.from('office_message_images').select('image_data').eq('message_id', m.id).maybeSingle()) : null;
    const got = row && IMG.parseImageDataUrl(row.image_data);
    if (!got) return res.status(404).json({ error: '画像が見つかりませんでした' });
    IMG.setSafeImageHeaders(res, got.mime); res.set('Cache-Control', 'private, max-age=604800, immutable');
    return res.send(got.buf);
  }));

  return {
    TYPES, ONLY_IMAGE, of,
    /** 送られてきた画像を確かめる。種類は中身で決める。{data, size} か、だめなら null */
    clean(v) {
      const got = typeof v?.data === 'string' && v.data.length < MAX_IMAGE * 1.4 ? IMG.parseImageDataUrl(v.data) : null; const [w, h] = [Number(v?.w), Number(v?.h)];
      if (!got || got.buf.length > MAX_IMAGE || ![w, h].every((n) => Number.isInteger(n) && n > 0 && n <= 8000)) return null;
      return { data: got.dataUrl, size: `${w}x${h}` };
    },
    /** メッセージに画像を付ける。置けなかったら、メッセージごと取り消す（画像の無い「画像」を残さない） */
    async save(id, image) {
      const { error } = await supabase.from('office_message_images').insert({ message_id: id, image_data: image.data });
      if (error) { await supabase.from('office_messages').delete().eq('id', id); throw error; }
    },
    sync(me) { const now = Date.now(); return fresh.filter((x) => now - x.at < SHOW_MS && sees(me, x.m)).map(({ m, at, by, type, on, list }) => ({ id: m.id, author: m.sender_id, at, by, type, on, list })); },
  };
};
module.exports.TYPES = TYPES;
