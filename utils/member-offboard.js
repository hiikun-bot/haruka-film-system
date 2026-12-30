// utils/member-offboard.js — やめたメンバーの「つながり」を全部外す（ADR 089）
// =============================================================
// 退職にした時（routes/haruka.js の /members/:id/deactivate・メンバー編集での在籍オフ）と、
// 取りこぼし対策の見回り（workers/offboard-sweeper.js）から呼ぶ。
//
// ★ 新しい「つなぐ」機能（本人の許可・鍵・お知らせの宛先）を足したら、必ず CONNECTIONS に 1 行足すこと。
//   会社のつながり（銀行 API・Slack ワークスペースなど）は、つないだ人がやめても会社のものなので入れない。
// 復帰しても自動では戻らない（本人がつなぎ直す）。ログイン中の画面は auth.js の deserializeUser が止める。
// =============================================================
const supabase = require('../supabase');

const CONNECTIONS = [
  // Chatwork（通知・会議の呼び出し）と Google（ドライブ・Gmail）の許可。scope_key ごとの行を全部消す
  { name: 'oauth', table: 'user_oauth_tokens', columns: ['user_id'] },
  { name: 'passkey', table: 'user_passkeys', columns: ['user_id'] },
  { name: 'push', table: 'office_push_subscriptions', columns: ['user_id'] },
  // 営業メールの代理送信。頼んだ側・頼まれた側の両方
  { name: 'mail_delegate', table: 'sales_mail_delegates', columns: ['owner_user_id', 'delegate_user_id'] },
  { name: 'mindmap_mac', table: 'mindmap_macs', columns: ['user_id'] },
  // Google カレンダー。行には勤務時間も入っているので、消さずに許可の列だけ空にする（切断ボタンと同じ）
  {
    name: 'calendar', table: 'member_working_hours_profile', columns: ['user_id'], onlyIf: ['gcal_connected', true],
    clear: { gcal_connected: false, gcal_account_email: null, gcal_refresh_token_encrypted: null, gcal_token_iv: null, gcal_token_auth_tag: null, gcal_last_error: null },
  },
];

const isMissing = (e) => !!e && (['42P01', '42703', 'PGRST204', 'PGRST205'].includes(e.code) || /does not exist|Could not find the/.test(e.message || ''));

/**
 * 1 か所が失敗しても残りは続ける。
 * @param {string|string[]} userIds
 * @returns {Promise<{ removed: Record<string, number>, total: number, failed: string[] }>} failed はつながりの名前（空なら全部外れた）
 */
async function disconnectMembers(userIds) {
  const ids = [...new Set((Array.isArray(userIds) ? userIds : [userIds]).filter(Boolean).map(String))];
  const removed = {};
  const failed = [];
  if (!ids.length) return { removed, total: 0, failed };
  await Promise.all(CONNECTIONS.flatMap((c) => c.columns.map(async (column) => {
    try {
      let q = supabase.from(c.table);
      q = c.clear ? q.update({ ...c.clear, updated_at: new Date().toISOString() }) : q.delete();
      q = q.in(column, ids);
      if (c.onlyIf) q = q.eq(...c.onlyIf);
      const { data, error } = await q.select(column);
      if (error) {
        if (isMissing(error)) return; // その機能の表がまだ無い環境
        throw new Error(error.message);
      }
      if (data && data.length) removed[c.name] = (removed[c.name] || 0) + data.length;
    } catch (e) {
      console.error(`[member-offboard] ${c.name} を外せませんでした:`, e.message);
      if (!failed.includes(c.name)) failed.push(c.name);
    }
  })));
  return { removed, total: Object.values(removed).reduce((s, n) => s + n, 0), failed };
}

/** やめた人（is_active=false）に残っているつながりを、まとめて外す */
async function sweepInactiveMembers() {
  const { data, error } = await supabase.from('users').select('id').eq('is_active', false);
  if (error) throw new Error(error.message);
  return disconnectMembers((data || []).map((u) => u.id));
}

module.exports = { CONNECTIONS, disconnectMembers, sweepInactiveMembers };
