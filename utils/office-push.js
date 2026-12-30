// utils/office-push.js — スマホ・PC の画面に直接出すお知らせ（Web Push・ADR 065）
// ブラウザ各社の無料の仕組みを使う（課金なし）。鍵は初回に自動で作り office_push_keys に置く。
const supabase = require('../supabase');
const webpush = require('web-push');
const N = require('./office-notify');

// お知らせの仕組みが求める連絡先。既定は一般名。変えるときは環境変数で
const SUBJECT = process.env.OFFICE_PUSH_SUBJECT || 'mailto:webpush@example.com';
let keys = null;
// すぐ気づいてほしいもの。音と振動をくり返し、パソコンでは押すまで残す（service-worker.js）。遅れて届いても意味がないので、15 分で捨てる（ADR 089）
const RING = ['call', 'knock', 'tap', 'test'];

async function getKeys() {
  if (keys) return keys;
  const read = async () => {
    const { data, error } = await supabase.from('office_push_keys').select('public_key, private_key').eq('id', 1).maybeSingle();
    if (error) throw error;
    return data;
  };
  let row = await read();
  if (!row) {
    const k = webpush.generateVAPIDKeys();
    const { error } = await supabase.from('office_push_keys').insert({ id: 1, public_key: k.publicKey, private_key: k.privateKey });
    if (error && error.code !== '23505') throw error;   // 23505＝同時にほかで作られた。読み直してそちらを使う
    row = await read();
  }
  keys = row;
  return keys;
}

/** userIds のうち、その種類（tag で見分ける）を受け取る人の全端末へ送る。使えなくなった端末は消す。失敗しても呼び出し元は止めない。送れた数を返す。endpoint を渡すと、その端末だけ */
async function pushTo(userIds, payload, { endpoint } = {}) {
  try {
    const kind = N.kindOf(payload.tag); const ring = RING.includes(kind);
    const ids = await N.wanting([...new Set(userIds)], kind);
    if (!ids.length) return 0;
    const k = await getKeys();
    let q = supabase.from('office_push_subscriptions').select('endpoint, p256dh, auth').in('user_id', ids);
    if (endpoint) q = q.eq('endpoint', endpoint);
    const { data, error } = await q;
    if (error) throw error;
    const body = JSON.stringify({ ...payload, ring });
    const done = await Promise.all((data || []).map(async (s) => {
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, body, {
          TTL: ring ? 900 : 3600, urgency: ring ? 'high' : 'normal', timeout: 10000, vapidDetails: { subject: SUBJECT, publicKey: k.public_key, privateKey: k.private_key },
        });
        return 1;
      } catch (e) {
        if (e.statusCode === 404 || e.statusCode === 410) await supabase.from('office_push_subscriptions').delete().eq('endpoint', s.endpoint);
        else console.error('[office-push] 送信失敗', e.statusCode || e.message);
        return 0;
      }
    }));
    return done.reduce((a, b) => a + b, 0);
  } catch (e) {
    console.error('[office-push]', e.message);
    return 0;
  }
}

module.exports = { getKeys, pushTo };
