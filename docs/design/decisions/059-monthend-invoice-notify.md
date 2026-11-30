---
adr: 059
status: Accepted
date: 2026-11-30
tags: [notifications, invoices, monthend, chatwork, scheduler, work-hours]
related_tables: [system_settings, notification_logs, creatives, invoices, invoice_items, work_hour_entries, line_payment_installments]
supersedes: null
superseded_by: null
related_adrs: [043, 046, 049, 053, 055]
---

# 059. 月末の請求が後手に回らないための自動の知らせ（メンバーへの請求書提出・担当 D/P への月の途中の点検）

- **Status**: Accepted（既定 OFF。管理者がスイッチを入れたものから動く）
- **Date**: 2026-11-30
- **Decided by**: ユーザー（さとるさん）の依頼「月末の請求処理が後手に回らないための自動通知」

## Context

月末の請求は、(1) メンバーが請求書を出し忘れる・下書きのまま止まる、(2) 担当ディレクター／プロデューサーが月の途中で
追加の見積・元請けの制作費管理アプリの登録・月またぎの請求に気づかない、の 2 つで後手に回る。どちらも画面を開いた人にしか
見えず、管理者が月末に一人ずつ声をかけていた。提出遅れの日次通知（ADR 049）と同じ仕組みで、本人だけに先回りして知らせる。

## Decision

### 1. 2 種類の知らせ。A と B は別々に ON/OFF、既定はどちらも OFF

| | A. 請求書の提出 | B. 月の途中の点検 |
|---|---|---|
| 宛先 | その月に請求できるものがあるのに、その月のメンバー請求書を提出していない人（未着手・下書き・差し戻し中） | 当月に動いている案件の担当 D / P（＋作業時間で請求している人） |
| 送る日 | 毎月 20・24・25 日（締め日 25 日） | 毎月 20 日 |
| 中身 | 状態（未着手／下書き◯件／差し戻し中◯件）・締め日・請求書エディタへのリンク・手順ガイドへのリンク・📅 カレンダー登録 | 案件ごとの今月の納品済み件数・制作中件数、作業時間の合計と最終登録日、確かめてほしい 3 点（追加の見積／制作費管理アプリの登録／月またぎの請求） |
| 管理者へ | 締め日（以前の最後の平日）に、未提出の人の一覧（人名と状態だけ）をマイチャットへ 1 通 | なし |

金額・単価はどちらの文面にも書かない（件数・時間数・状態だけ）。

スイッチと日付は `system_settings`（新しいテーブル・列は作らない）:

| key | 意味 | 既定 |
|---|---|---|
| `monthend_notify_invoice_enabled` | A のスイッチ（`true` で ON） | OFF |
| `monthend_notify_midmonth_enabled` | B のスイッチ | OFF |
| `monthend_notify_invoice_days` | A を送る日（`20,24,25`。10〜28 の範囲・締め日より後は捨てる・締め日は必ず含める） | 20,24,25 |
| `monthend_notify_invoice_deadline_day` | 締め日 | 25 |
| `monthend_notify_midmonth_day` | B を送る日 | 20 |
| `monthend_notify_admin_last_run` | 管理者への一覧を送った日（JST・二重送信の防止。ワーカが書く） | — |

ワーカごと止めたいときは env `MONTHEND_NOTIFY_ENABLED=false`。

### 2. A の対象は請求書エディタの候補と同じ基準で決め、画面と通知の定義をずらさない

`GET /invoice-editor/candidates` と同じ取得条件（`IE.candidateOrFilter`・`IE.CANDIDATE_CREATIVE_SELECT` を utils/invoice-editor.js に移して共用）
と判定（`IE.classifyCandidate` が当月計上 `billable`・`IE.issuerCostRoles`＝Wチェック担当は請求の役割にしない・受取人指定 `payeeDesignations`・
提出済み／承認済みの明細にある役割は除く）を、全メンバー分まとめて 1 回で行う（`utils/monthend-notify-source.js`）。これに作業時間の報告
（時給×時間が 1 円以上または立替経費あり）と当月の月額定額・分割支払を足す（エディタの候補の 3 種類と同じ）。

- その月のメンバー請求書が 1 通でも提出済み・承認済みなら送らない。
- 前月までの未請求だけの人には送らない（当月に請求できるものがある人だけ。文面で「前の月までの未請求も同じ請求書に入れられます」と添える）。
- 管理者（振込管理 `payout.page` を持つ人＝請求書を受け取る側）は A の対象外。
- 旧方式（内税）の月は請求書エディタを使わないので対象外。

### 3. 送る日・時刻・二重送信の防止は ADR 049 と同じ型

- `workers/monthend-notifier.js`: 30 分ごとに tick、平日 JST 10〜18 時の最初の tick で 1 日 1 回。`lastRunDay` は成功したときだけ立てる。
- 送る日が土日祝なら直前の平日（`businessDayOnOrBefore`。祝日は `lib/japanese-holidays.js`）。重なったら 1 回。
  締め日そのものは暦どおり（25 日が土曜でも締め日は 25 日）で、最後の知らせと管理者への一覧はその前の平日に送る。
- 同じ人に同じ日 2 通目を送らない: `notification_logs.meta.digest_date`（種別ごと）。確かめられないときは送らない側に倒して次の tick で再試行。
- 管理者への一覧は `system_settings.monthend_notify_admin_last_run`（ADR 055 と同じ持ち方）。
- 日付はすべて JST の `YYYY-MM-DD` 文字列で扱い、曜日・日数差は UTC 正午で計算（TZ 非依存・jest を `TZ=UTC` / `TZ=Asia/Tokyo` で確認）。

### 4. 本人だけの経路で 1 人 1 通

`notifyMember(user, msg, { privateOnly: true })`（ADR 049 追補）。共有ルームには出さない。届かない人は管理者マイチャットへ転送依頼。
通知ベルも 1 件（種別 `invoice_submit_reminder` / `midmonth_check`）。B は D と P を兼ねる人に 1 通（`resolveManagerIds` の集合）。
A と B は目的が違うので、20 日に両方の対象になる人には 2 通届く（種別ごとに 1 通）。

ベルの種別は本人の受信設定で止めない（ADR 043 §3）。`notification_settings` に列を足さず、
`utils/notification-settings.js` の `ALWAYS_ON_TYPES` に台帳として載せる。

### 5. B の「動いている案件」

当月に納品した CR（ステータス「納品」・納品完了日が JST の当月）と、未納品で最終納品日（無ければ初稿締切、どちらも無ければ登録日）が
先月 1 日以降の CR。長く止まっている未納品は ADR 049 の提出遅れの知らせが受け持つ。取引終了クライアントの案件は除く。
受信者は ADR 049 と同じ解決（担当の D / P → 案件の D / P → 誰もいなければチーム代表 D）。作業時間（案件つき）を先月 1 日以降に登録した人にも、
その案件の今月の合計時間と最終登録日を載せる。

### 6. 空撃ち（dry-run）

`GET /api/haruka/admin/monthend-notify/preview?date=YYYY-MM-DD&kind=invoice|midmonth|both`（admin）。スイッチ・送る日に関係なく、
その日に送るとしたら誰に・どの経路で・どんな文面が届くか、その月の送る日の一覧、その日に本番で送るかどうかを返す。
送信・ベル・記録は一切しない。

## Consequences

- 管理者が月末に一人ずつ声をかけなくてよくなる。締め日の朝に未提出者が一覧で分かる。
- 判定は請求書エディタと同じ関数を使うので、「通知は来たのに一覧に何も無い」が起きにくい。エディタの判定を変えたら通知も同時に変わる。
- 全員分を期間で 1 回読むため、DB 読み出しは人数に比例しない（.in() は 150 件ずつ・base64 列は読まない）。
- ガイド（`public/guide-invoice-editor.html` ほか）は「25 日締め」をスイッチ ON まで書き換えない。ON にした PR で通知の説明を足す。
- ⚠ 既存の「🧾 請求書送付についてのご案内」（`utils/invoice-announce.js`・毎月 20 日に全体チャットへ）と `public/guide-invoice.html` は
  **提出期間を毎月 26〜28 日** と案内している。A を締め日 25 日のまま ON にすると食い違うので、ON にする前に
  案内の提出期間（`SUBMIT_DAY_START` / `SUBMIT_DAY_END` とカレンダー登録）とガイドを 25 日締めに揃えるか、
  逆に `monthend_notify_invoice_deadline_day` を 28 にして案内に合わせる（送る日は 10〜28 日で設定できる）。
- 残り: 20 日に A と B が重なる人へのまとめ送信、N 日ごとの間引き、設定画面（いまは `PUT /system-settings` か SQL）。

## Alternatives considered

- **env でスイッチ**: 再デプロイが要り、A と B・日付を変えるたびに手間。system_settings にした。
- **送信済み記録の新テーブル**: ADR 049 と同じ `notification_logs.meta.digest_date` で足りる。作らない。
- **人ごとにエディタの候補 API を呼ぶ**: N+1 になる。全員分を 1 回で読んで振り分ける。
- **締め日も直前の平日に寄せる**: 決まりは「25 日締め」なので締め日は暦どおりにし、知らせだけ前に寄せた。
