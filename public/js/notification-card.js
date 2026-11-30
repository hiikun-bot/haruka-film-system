// ======================================================// notification-card.js — Phase 1 段階2 通知カード描画
//
// 設計参照: docs/notification/notification_UI_SPEC.md 第4章「通知カードのバリエーション」
//
// このモジュールが提供するもの:
//   ・renderNotificationCard(n)       通知1件をHTML文字列にして返す
//   ・renderNotificationList(list)    通知配列をパネル本体に流し込む
//   ・formatRelativeTime(iso)         相対時刻表記（2分前 / 1時間前 / 05/02 12:03）
//   ・attachCardClickHandlers(root)   カードクリック→既読化→遷移 を仕掛ける
//   ・markCardAsRead(cardEl)          DOM上のカードを既読見た目に変える
//   ・prependNewCard(notification)    Realtime新着をパネル先頭に差し込む（スポットライト付き）
//
// 依存: 同じディレクトリの notification-bell.js（バッジ更新用イベントを発火）
// ============================================================= */

// 種別ごとのアイコン絵文字（UI_SPEC 第4章の表）
const ICON_BY_TYPE = {
  ball_returned:   '⚪',    // 白丸（ボール）
  global:          '📢', // 📢 拡声器
  mention:         '@',
  post_reaction:   '❤️', // ❤️
  post_comment:    '💬', // 💬
  sos:             '🆘', // 🆘
  deadline:        '⏰',       // ⏰
  assignment:      '📋', // 📋
  invoice:         '📄', // 📄
  // クリエイティブのステータス遷移通知（クライアントチェック中など）
  creative_status: '🎬',
  // クリエイティブ新規登録通知（admin / secretary 向け）
  creative_registered: '🎬',
  // 単価の承認待ち / 承認 / 差し戻し（ADR 037）
  pricing_approval: '💴',
  // 🏆 作品ギャラリー: 自分の作品に 👏 拍手 / 💬 ひとことが付いた（制作担当向け・ADR 042）
  portfolio_reaction:  '👏',
  portfolio_comment:   '💬',
  // クリエイティブへのコメント・返信（つぶやきの post_comment から分離・ADR 043）
  creative_comment:    '💬',
  // 案件への参加申請 / 承認・見送りの結果（ADR 051）
  project_join_request: '🙋',
  // 納品完了の取り消し（担当 D/P・管理者・PD が戻したとき。制作担当・下書き請求書の持ち主・管理者向け）
  delivery_reverted: '↩️',
  // 月末の請求の知らせ（ADR 059）: 請求書の提出（メンバー）/ 月の途中の点検（担当 D・P）
  invoice_submit_reminder: '🧾',
  midmonth_check: '📋',
};

// HTMLエスケープ — ユーザー入力を安全に埋め込むための関数
// （innerHTML に値を入れる時、スクリプトタグ等を文字列として表示させる）
function escapeHtml(str) {
  if (str == null) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// 相対時刻表記（UI_SPEC 第4章「時刻表記ルール」）
//   1分未満       「たった今」
//   1分〜59分    「N分前」
//   1時間〜23時間「N時間前」
//   1日〜6日     「N日前」
//   7日以上      「MM/DD HH:mm」
export function formatRelativeTime(iso) {
  if (!iso) return '';
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return '';
  const diffMs = Date.now() - t;
  const diffSec = Math.floor(diffMs / 1000);
  if (diffSec < 60)      return 'たった今';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60)      return `${diffMin}分前`;
  const diffH = Math.floor(diffMin / 60);
  if (diffH < 24)        return `${diffH}時間前`;
  const diffD = Math.floor(diffH / 24);
  if (diffD < 7)         return `${diffD}日前`;
  // 7日以上は MM/DD HH:mm
  const d = new Date(t);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${mm}/${dd} ${hh}:${mi}`;
}

// 1件をHTML文字列で返す
//
// 集約カード（aggregated=true）:
//   ・data-aggregated-ids にカンマ区切りで含まれる元 notification_logs.id を持つ
//   ・クリック時は PATCH /api/notifications/bulk-read で一括既読化
export function renderNotificationCard(n) {
  const isUnread = !n.is_read;
  const iconChar = ICON_BY_TYPE[n.notification_type] || '🔔'; // 🔔 fallback
  const typeClass = ICON_BY_TYPE[n.notification_type]
    ? `type-${n.notification_type}`
    : 'type-default';
  const senderLabel = n.sender_name && String(n.sender_name).trim()
    ? n.sender_name
    : 'システム通知';
  const timeLabel = formatRelativeTime(n.created_at);
  const aggregated = !!n.aggregated;
  const aggregatedIds = Array.isArray(n.aggregated_ids) ? n.aggregated_ids : [];
  const aggregatedAttr = aggregated && aggregatedIds.length
    ? ` data-aggregated-ids="${escapeHtml(aggregatedIds.join(','))}"`
    : '';
  const countBadge = aggregated && n.aggregated_count > 1
    ? `<span class="notification-card-aggregated-count" aria-label="集約された通知件数">×${escapeHtml(String(n.aggregated_count))}</span>`
    : '';

  return `
    <article
      class="notification-card ${isUnread ? 'unread' : 'read'}${aggregated ? ' aggregated' : ''}"
      data-notification-id="${escapeHtml(n.id)}"
      data-link-url="${escapeHtml(n.link_url || '')}"
      data-notification-type="${escapeHtml(n.notification_type || '')}"${aggregatedAttr}
      tabindex="0"
      role="button"
      aria-label="${escapeHtml(n.title || '通知')}（${isUnread ? '未読' : '既読'}）">
      <div class="notification-card-icon ${typeClass}" aria-hidden="true">${iconChar}${countBadge}</div>
      <div class="notification-card-main">
        <div class="notification-card-row">
          <div class="notification-card-title">${escapeHtml(n.title || '')}</div>
          <div class="notification-card-time">${escapeHtml(timeLabel)}</div>
        </div>
        ${n.body ? `<div class="notification-card-body">${escapeHtml(n.body)}</div>` : ''}
        <div class="notification-card-sender">${escapeHtml(senderLabel)}</div>
      </div>
    </article>
  `;
}

// 配列まるごとをパネル本体に注入
export function renderNotificationList(notifications, options = {}) {
  const root = document.getElementById('notification-panel-body');
  if (!root) return;
  if (!Array.isArray(notifications) || notifications.length === 0) {
    root.innerHTML = `
      <div class="notification-empty">
        <div class="notification-empty-icon" aria-hidden="true">🔔</div>
        <div>新しい通知はありません</div>
      </div>
    `;
    return;
  }
  root.innerHTML = notifications.map(renderNotificationCard).join('');
  attachCardClickHandlers(root, options);
}

// クリック→既読化→遷移ロジックを仕掛ける
//   options.onCardActivated(notification) を渡せば独自処理に差し替え可
export function attachCardClickHandlers(root, options = {}) {
  if (!root) return;
  root.querySelectorAll('.notification-card').forEach(card => {
    if (card.dataset.handlersAttached === '1') return;
    card.dataset.handlersAttached = '1';
    const activate = () => activateCard(card, options);
    card.addEventListener('click', activate);
    card.addEventListener('keydown', e => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        activate();
      }
    });
  });
}

// ---------------------------------------------------------------
// 通知クリック → 画面が開くまでの進捗フィードバック（#449 の作り直し）
//   ・既読化 API → openCreativeDetail() などの fetch + DOM 構築で 1〜2 秒かかり、
//     「押せてない？」と連打されるのを防ぐ。
//   ・画面最上部に細い流れるバー＋押したカードを半透明＋スピナー。
//   ・すぐ終わる遷移（タブ切替だけ等）ではチラつかないよう SHOW_DELAY_MS 経ってから出す。
//   ・成功・失敗・例外どれでも activateCard の finally で必ず片付ける。
//   ・ページ遷移（location.href）時だけは次ページ表示までバーを残すが、
//     遷移が起きなかった場合に備えて NAVIGATE_FALLBACK_MS で自動的に消す。
// ---------------------------------------------------------------
const PROGRESS_BAR_ID = 'notification-activation-progress';
const SHOW_DELAY_MS = 150;
const NAVIGATE_FALLBACK_MS = 8000;
const NAVIGATING = Symbol('navigating');

let progressShowTimer = null;
let progressFallbackTimer = null;

function ensureProgressBarEl() {
  let el = document.getElementById(PROGRESS_BAR_ID);
  if (!el) {
    el = document.createElement('div');
    el.id = PROGRESS_BAR_ID;
    el.className = 'notification-activation-progress';
    el.setAttribute('role', 'progressbar');
    el.setAttribute('aria-label', '読み込み中');
    document.body.appendChild(el);
  }
  return el;
}

export function showActivationProgress(cardEl) {
  clearTimeout(progressShowTimer);
  clearTimeout(progressFallbackTimer);
  progressShowTimer = setTimeout(() => {
    progressShowTimer = null;
    ensureProgressBarEl().classList.add('active');
    if (cardEl && cardEl.isConnected) cardEl.classList.add('is-activating');
  }, SHOW_DELAY_MS);
}

export function hideActivationProgress(cardEl) {
  clearTimeout(progressShowTimer);
  clearTimeout(progressFallbackTimer);
  progressShowTimer = null;
  progressFallbackTimer = null;
  const bar = document.getElementById(PROGRESS_BAR_ID);
  if (bar) bar.classList.remove('active');
  if (cardEl) cardEl.classList.remove('is-activating');
}

// bfcache（戻るボタン）で前のページが復元されたときにバーが残らないように
if (typeof window !== 'undefined') {
  // （初回表示の pageshow でも消すと、読み込み直後のクリックの表示予約まで取り消してしまうので persisted のときだけ）
  window.addEventListener('pageshow', e => { if (e.persisted) hideActivationProgress(null); });
  // 同じページ内のハッシュ移動だけで終わった（実際にはページが切り替わらない）場合
  window.addEventListener('hashchange', () => hideActivationProgress(null));
}

async function activateCard(cardEl, options = {}) {
  // 二重起動ガード — 連打しても通信・遷移が増えない
  if (cardEl.dataset.activating === '1') return;
  cardEl.dataset.activating = '1';
  showActivationProgress(cardEl);
  let result;
  try {
    // runCardActivation は async なので、開く関数が返した Promise（openCreativeDetail 等）が
    // 解決＝モーダルが開ききるまでここで待つ。失敗（reject）は下の catch で拾う。
    result = await runCardActivation(cardEl, options);
  } catch (e) {
    console.warn('[notification-card] activateCard 失敗', e);
  } finally {
    cardEl.dataset.activating = '';
    if (result === NAVIGATING) {
      // 次ページに切り替わる瞬間に DOM ごと消えるので残しておく。遷移しなかった時の保険だけ掛ける
      clearTimeout(progressFallbackTimer);
      progressFallbackTimer = setTimeout(() => hideActivationProgress(cardEl), NAVIGATE_FALLBACK_MS);
    } else {
      hideActivationProgress(cardEl);
    }
  }
}

// 戻り値: NAVIGATING = location.href で別ページへ遷移中 / Promise = 画面を開いている最中 / その他 = 完了
async function runCardActivation(cardEl, options = {}) {
  const id = cardEl.dataset.notificationId;
  const linkUrl = cardEl.dataset.linkUrl || '';
  const wasUnread = cardEl.classList.contains('unread');
  const aggregatedIdsRaw = cardEl.dataset.aggregatedIds || '';
  const aggregatedIds = aggregatedIdsRaw
    ? aggregatedIdsRaw.split(',').filter(Boolean)
    : [];

  // 既読化（未読時のみ）
  if (wasUnread) {
    try {
      let ok = false;
      let readCount = 1;
      if (aggregatedIds.length > 0) {
        // 集約カード: 含まれる全 ID をまとめて既読化
        const res = await fetch('/api/notifications/bulk-read', {
          method: 'PATCH',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ids: aggregatedIds }),
        });
        ok = res.ok;
        if (ok) {
          try {
            const json = await res.json();
            if (json && typeof json.updated_count === 'number') {
              readCount = json.updated_count || aggregatedIds.length;
            } else {
              readCount = aggregatedIds.length;
            }
          } catch { readCount = aggregatedIds.length; }
        }
      } else if (id) {
        const res = await fetch(`/api/notifications/${encodeURIComponent(id)}/read`, {
          method: 'PATCH',
          credentials: 'same-origin',
        });
        ok = res.ok;
      }
      if (ok) {
        markCardAsRead(cardEl);
        // バッジ更新を伝える（集約カードでは一括分の delta を渡す）
        document.dispatchEvent(new CustomEvent('notification:read', {
          detail: { id, count: readCount, aggregatedIds },
        }));
      }
    } catch (e) {
      console.warn('[notification-card] 既読化失敗', e);
    }
  }

  if (typeof options.onCardActivated === 'function') {
    return options.onCardActivated({ id, linkUrl, cardEl });
  }

  // デフォルト遷移ロジック:
  //   ・/creatives/<id> 形式は既存の openCreativeDetail() を呼んでモーダル展開
  //   ・それ以外の社内パスは普通に location.href で遷移
  //   ・グローバル通知は通知詳細モーダル（未実装）。とりあえずアラート相当の処理を後で差し替え
  if (!linkUrl) {
    // レガシー or link_url 未設定の通知: 既読化のみ完了して終了。
    // 既に既読化は済んでいるので、せめてパネルを閉じることで「クリックしても何も起きない」
    // という体感をなくす（PR #TBD: 全体連絡督促系の link_url 修正と合わせて）
    document.dispatchEvent(new CustomEvent('notification:requestPanelClose'));
    return;
  }

  const creativeMatch = /^\/creatives\/([^/?#]+)/.exec(linkUrl);
  if (creativeMatch && typeof window.openCreativeDetail === 'function') {
    // パネルを閉じてからモーダルを開くと自然
    document.dispatchEvent(new CustomEvent('notification:requestPanelClose'));
    try {
      return window.openCreativeDetail(creativeMatch[1]);
    } catch (e) {
      console.warn('[notification-card] openCreativeDetail 失敗', e);
    }
    return;
  }

  // 提出遅れの日次まとめ（ADR 049）: /haruka.html?delayed=1 → リロード無しで進行ボードを「遅延のみ」で開く。
  if (/^\/haruka\.html\?delayed=/.test(linkUrl) && typeof window.openDelayedCreativesView === 'function') {
    document.dispatchEvent(new CustomEvent('notification:requestPanelClose'));
    try {
      if (window.openDelayedCreativesView()) return;
    } catch (e) {
      console.warn('[notification-card] openDelayedCreativesView 失敗', e);
    }
  }

  // つぶやき通知: /haruka.html?tweet=<id> 形式。
  // haruka.html 内なら openTweetsPage(id) でタブ切替＋該当カードへスクロール（ADR 041・リロード不要）。
  // 旧環境（openTweetsPage 未定義）は showPage('tweets') でタブだけ切り替える。
  // どちらも無い（ログイン画面等）の場合は通常遷移にフォールバック。
  if (/^\/haruka\.html\?tweet=/.test(linkUrl)) {
    document.dispatchEvent(new CustomEvent('notification:requestPanelClose'));
    const m = /[?&]tweet=([^&#]+)/.exec(linkUrl);
    const tweetId = m ? decodeURIComponent(m[1]) : null;
    if (typeof window.openTweetsPage === 'function') {
      try {
        return window.openTweetsPage(tweetId);
      } catch (e) {
        console.warn('[notification-card] openTweetsPage 失敗', e);
      }
    } else if (typeof window.showPage === 'function') {
      try {
        return window.showPage('tweets');
      } catch (e) {
        console.warn('[notification-card] showPage(tweets) 失敗', e);
      }
    }
    window.location.href = linkUrl;
    return NAVIGATING;
  }

  // 案件への参加申請（ADR 051）: /haruka.html?join_request=<id> → リロード無しで申請モーダルを開く。
  // 無ければ通常遷移（applyDeepLinkOnLoad が ?join_request= を処理する）。
  const joinReqMatch = /^\/haruka\.html\?join_request=([^&#]+)/.exec(linkUrl);
  if (joinReqMatch) {
    document.dispatchEvent(new CustomEvent('notification:requestPanelClose'));
    if (typeof window.openJoinRequestById === 'function') {
      try {
        return window.openJoinRequestById(decodeURIComponent(joinReqMatch[1]));
      } catch (e) {
        console.warn('[notification-card] openJoinRequestById 失敗', e);
      }
    }
    window.location.href = linkUrl;
    return NAVIGATING;
  }

  // 単価の承認待ち / 承認 / 差し戻し（ADR 037）: /haruka.html?project=<id>&tab=estimate 形式。
  // haruka.html 内なら openProjectPricing() で案件編集モーダルの「💰 見積・費用」タブを開く（リロード不要）。
  // 無ければ通常遷移（applyDeepLinkOnLoad が ?project= を処理する）。
  const projectMatch = /^\/haruka\.html\?project=([^&#]+)/.exec(linkUrl);
  if (projectMatch) {
    document.dispatchEvent(new CustomEvent('notification:requestPanelClose'));
    if (typeof window.openProjectPricing === 'function') {
      try {
        return window.openProjectPricing(decodeURIComponent(projectMatch[1]));
      } catch (e) {
        console.warn('[notification-card] openProjectPricing 失敗', e);
      }
    }
    window.location.href = linkUrl;
    return NAVIGATING;
  }

  // 作品ギャラリー通知: /haruka.html?portfolio=<creative_id> 形式。
  // haruka.html 内なら pfOpenByCreativeId() で作品タブに切り替えて該当作品を開く（リロード不要）。
  // 無ければ通常遷移（applyDeepLinkOnLoad が ?portfolio= を処理する）。
  const portfolioMatch = /^\/haruka\.html\?portfolio=([^&#]+)/.exec(linkUrl);
  if (portfolioMatch) {
    document.dispatchEvent(new CustomEvent('notification:requestPanelClose'));
    if (typeof window.pfOpenByCreativeId === 'function') {
      try {
        return window.pfOpenByCreativeId(decodeURIComponent(portfolioMatch[1]));
      } catch (e) {
        console.warn('[notification-card] pfOpenByCreativeId 失敗', e);
      }
    }
    window.location.href = linkUrl;
    return NAVIGATING;
  }

  // /announcements/* 等の社内URLはそのまま遷移（クエリ ?creative= でディープリンクを保つ既存仕組みあり）
  if (linkUrl.startsWith('/')) {
    window.location.href = linkUrl;
    return NAVIGATING;
  } else {
    window.open(linkUrl, '_blank', 'noopener');
  }
}

// 既読の見た目に変える（DOM操作のみ。サーバー通信は activateCard 側で済ませる前提）
export function markCardAsRead(cardEl) {
  if (!cardEl) return;
  cardEl.classList.remove('unread');
  cardEl.classList.add('read');
  const aria = cardEl.getAttribute('aria-label') || '';
  cardEl.setAttribute('aria-label', aria.replace('未読', '既読'));
}

// パネル先頭に新着カードを差し込み、スポットライトを1秒で消す
export function prependNewCard(notification, options = {}) {
  const root = document.getElementById('notification-panel-body');
  if (!root) return;
  // 「新しい通知はありません」表示が出ていたら掃除
  const empty = root.querySelector('.notification-empty');
  if (empty) empty.remove();

  const wrap = document.createElement('div');
  wrap.innerHTML = renderNotificationCard(notification).trim();
  const cardEl = wrap.firstElementChild;
  if (!cardEl) return;
  cardEl.classList.add('new');
  root.prepend(cardEl);
  attachCardClickHandlers(root, options);

  // スポットライト 1秒で消す（CSSアニメーションが終わったタイミングで .new を外す）
  setTimeout(() => {
    cardEl.classList.remove('new');
  }, 1100);
}

// 全カードを既読の見た目に変える（read-all 押下時の即時UI反映用）
export function markAllCardsAsRead() {
  document.querySelectorAll('.notification-card.unread').forEach(markCardAsRead);
}
