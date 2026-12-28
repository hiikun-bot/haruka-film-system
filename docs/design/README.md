# 設計ドキュメント・ハブ

このディレクトリは **haruka_film_system のドメイン設計思想・意思決定の単一の正** です。

## なぜこのフォルダがあるか

複数のスレッド（Claude Code の会話セッション）や複数の worker chat で並行開発しているため、**設計レベルの判断が場所ごとにバラつく** 問題が頻発していた。

- A スレッドで「商品テーブルは削除予定」と決めた
- B スレッドで「商品テーブルはファイル名生成に必須なので残す」と決めた
- 両方が PR を出して矛盾する

→ これを防ぐため、**設計レベルの決定は必ずこのフォルダに書く**。

## 運用ルール（全 worker chat 必読）

### 1. 実装前に読むもの

機能実装に入る前、以下の順で確認：

1. [philosophy.md](philosophy.md) — 共通の設計原則
2. [decisions/](decisions/) — 確定済みの設計判断（ADR）
3. [open-questions.md](open-questions.md) — 進行中・未決の議題
4. プロジェクトルートの [CLAUDE.md](../../CLAUDE.md) — 主要既存機能の地図

### 2. 設計議論の結果は必ずここに残す

スレッドで設計レベルの判断をしたら、**memory には書かず docs/design/ に追記する**。
- 確定: `decisions/NNN-<topic>.md` を新規作成（ADR 形式）
- 進行中: `open-questions.md` に追記
- 撤回・更新: 該当ファイルを編集（履歴は git に任せる）

memory はあくまで「Claude 個人の作業メモ」、docs は「プロジェクトの公式記録」。

### 3. 矛盾を発見したら止める

実装中に「設計ドキュメントと CLAUDE.md が矛盾」「2つの decision が矛盾」を見つけたら、**実装を止めてユーザーに報告**。勝手に解釈で進めない。

### 4. ADR の書き方

`decisions/NNN-<short-name>.md` の形式：

```markdown
# NNN. <タイトル>

- **Status**: Accepted | Superseded by NNN | Deprecated
- **Date**: YYYY-MM-DD
- **Decided by**: ユーザー / 関連スレッド要約

## Context（なぜこの判断が必要だったか）
## Decision（何を決めたか）
## Consequences（何が解決し／何が残るか）
## Alternatives considered（他に検討した案）
```

NNN は連番（`001`, `002`, ...）。

## インデックス

### 確定済み判断（decisions/）
| ADR | タイトル | tags |
|---|---|---|
| [001](decisions/001-creative-first-product-appeal.md) | 商品・訴求軸は creative-first 設計で残す | products, appeal_axes, creative, filename |
| [002](decisions/002-estimate-lines-unify-deliverable-rates.md) | 見積明細を deliverable と rates の統合単位にする | deliverable, rates, estimate, billing, profit |
| [003](decisions/003-roles-as-master-data.md) | ロールはマスタテーブルで管理する | roles, master-data, permissions, user-roles |
| [004](decisions/004-pricing-extensibility.md) | 単価の拡張性（通貨・課金タイプ）を最初から確保する | pricing, currency, billing, extensibility |
| [005](decisions/005-estimate-deliverable-lifecycle.md) | 見積もりと deliverable のライフサイクル分離 | estimate, lifecycle, status, contract |
| [006](decisions/006-project-fixed-costs.md) | 案件レベルの固定費・固定収入を別表現で持つ | fixed-cost, expense, billing, project |
| [010](decisions/010-project-schedule-tasks.md) | 案件スケジュール / フェーズ・タスク管理（LP・HP 等カテゴリ横断） | projects, schedule, tasks, gantt, lp, hp |
| [016](decisions/016-project-work-type-and-ball-state.md) | 案件業務管理：業務種別（制作/保守）とボール状態モデル | projects, schedule, work-type, ball-state, lp, hp, maintenance |
| [022](decisions/022-estimate-line-rank.md) | 成果物グループ（見積明細）にランクを第一級の列として持たせる | pricing, rank, estimate, payout, editor |
| [035](decisions/035-contract-management.md) | 契約管理：業務委託契約の依頼URL発行・閲覧・同意・版管理・期限監視（法人化対応） | contracts, consent, legal-entity, incorporation, onboarding, audit |
| [040](decisions/040-session-store-supabase-zero-downtime.md) | HTTP セッションストアを Supabase に移し Railway Volume を外す（ゼロダウンタイムデプロイ） | session, auth, railway, volume, deploy, zero-downtime, infra |
| [043](decisions/043-notification-defaults-and-settings.md) | 件数の多い通知（creative_registered / ball_returned）は既定オフ・通知ベルの受信設定は本人がメンバー編集モーダルで変える | notifications, settings, defaults, member-modal, ball_returned |
| [037](decisions/037-director-pricing-with-admin-approval.md) | ディレクターも単価を設定可・承認権限なしの単価変更は有効なまま admin 承認待ち | pricing, estimate, permissions, approval, director |
| [044](decisions/044-tweet-reactions-extended-palette.md) | つぶやきのリアクションは「基本 5 種 ＋『＋』で開く拡張パレット（🤣 🔥 🎉 …約 40 種）」。DB は形式 CHECK のみ・許可値はコード側 | tweets, reactions, emoji, picker, palette, notifications |
| [056](decisions/056-sales-crm-business-cards.md) | 🤝 営業・名刺管理：名刺を全員で共有し進み具合をかんばんで見る。メールは本人の Gmail から確認して送る（本人か代理のみ）。プロモ動画の紹介ページ URL・AI は月次上限 | sales, crm, business-card, pipeline, gmail, promo-page, ai, delegation |
| [060](decisions/060-payout-prep-manual-upload.md) | 🏦 月末の支払い準備：承認済みで未払いの分を人ごとに合算し、GMOあおぞら一括振込 CSV（Shift_JIS・1 ファイル／1 人 1 ファイル ZIP）を作る。口座の不備を先に知らせ、着金日で支払い記録を付け、連絡は着金後に別操作。ADR 054 の口座変換・振込額・台帳スナップショットを流用 | payout, gmo, csv, bulk-transfer, ledger_snapshot, zengin |
| [064](decisions/064-meishi-app-intake.md) | 📇 名刺アプリからの受け皿：人の情報の正本は別システムの名刺アプリ。HFS は署名つきの知らせを受け取って写しを置く（休眠が既定・新しい知らせだけ反映・消された人は番号だけ残す）。`sales_contacts` とは混ぜない。画面は次の段 | meishi, intake, webhook, hmac, external-system, sales |

### 共通参照
- [philosophy.md](philosophy.md) — 共通設計原則
- [glossary.md](glossary.md) — 用語集
- [lifecycle.md](lifecycle.md) — ADR の Status 遷移・migration 連携・レビュー期限ルール
- [open-questions.md](open-questions.md) — 進行中・未決の議題

## ADR の検索

特定の領域に関する ADR を pinpoint で見つけるには frontmatter tags を grep：
```bash
grep -l "tags:.*rates" docs/design/decisions/
grep -l "related_tables:.*creatives" docs/design/decisions/
```
