# HARUKA FILM SYSTEM - メイン（統合・リリース用）

> ## ⚠️ 重要 — 2026-05-12 フォルダ統合あり（必ず最初に読む）
>
> ローカル開発フォルダを `HARUKA-FILM-SYSTEM/` 親フォルダ配下に統合しました。
>
> **新パス（現行）**
> - 本体: `/Users/takahashi_satoru/Documents/40.プログラミング/HARUKA-FILM-SYSTEM/_main`
> - feature worktree: `HARUKA-FILM-SYSTEM/{projects,clients,creatives,teams,invoices,pc,master,tweets-page,tweets-rich,name-display,material-square,material-square-v2,vertex-global,upload-limits,kv-thumb-fix,preview-bigger}`
> - 別repo: `HARUKA-FILM-SYSTEM/premiere`（旧 `haruka-premiere`、Premiere UXP）
>
> **旧パス（消滅）**: `haruka_film_system/`, `haruka-projects/`, `haruka-clients/`, `haruka-creatives/`, `haruka-teams/`, `haruka-invoices/`, `haruka-pc/`, `haruka-master/`, `haruka-tweets-page/`, `haruka-tweets-rich/`, `haruka-name-display/`, `haruka-material-square*/`, `haruka-vertex-global/`, `haruka-upload-limits/`, `haruka-kv-thumb-fix/`, `haruka-preview-bigger/`, `haruka-premiere/`
>
> **agent/Claude Code セッションでの確認手順（毎ターン）**
> 1. 現在の `cwd` を確認。`/haruka_film_system` / `/haruka-{機能}` を含むなら **そのセッションは旧パス前提で動いている**
> 2. その場合: 作業を**いったん停止**し、ユーザーに「セッションを閉じて新パスで開き直してください」と報告
> 3. 新パスで開き直されたら、本CLAUDE.mdが再読込されるのでそのまま継続OK
>
> **指示文中の旧パス**: ユーザーが `haruka-projects/` 等と書いた場合、自動的に `HARUKA-FILM-SYSTEM/projects/` と読み替えてよい（旧パスは存在しないので衝突しない）

## このフォルダの役割
- **branch**: `main`
- **用途**: 指示・相談・マージ専用
- コードの直接編集はここでは行わない

## 並行開発の構成
| フォルダ | branch | 担当機能 | 責任範囲 |
|---|---|---|---|
| `HARUKA-FILM-SYSTEM/_main/` | main | 統合・リリース（このフォルダ） | マージ・リリース |
| `HARUKA-FILM-SYSTEM/projects/` | feature/projects | 案件画面 | 案件ロジック全般（DB含む） |
| `HARUKA-FILM-SYSTEM/clients/` | feature/clients | クライアント画面 | クライアントロジック |
| `HARUKA-FILM-SYSTEM/teams/` | feature/teams | チーム・メンバー画面 | チーム・メンバー |
| `HARUKA-FILM-SYSTEM/creatives/` | feature/creatives | クリエイティブ画面 | クリエイティブ |
| `HARUKA-FILM-SYSTEM/invoices/` | feature/invoices | 請求画面 | 請求 |
| `HARUKA-FILM-SYSTEM/pc/` | feature/pc | PC版共有ロジック | 共有JS/HTML/サーバー |
| `HARUKA-FILM-SYSTEM/mobile/` | feature/mobile または claude/mobile-* | スマホ版UI | `@media` CSS + スマホ専用HTML |
（パスは `/Users/takahashi_satoru/Documents/40.プログラミング/` 配下）

## 開発の進め方ルール（必ず守ること）

### ⭐ 設計判断は docs/design/ に集約（必要時だけ読む）
スレッドごとに設計判断がバラつく問題を防ぐため、ドメイン設計の議論・判断は [docs/design/](docs/design/) を単一の正としている。

**読むべきタイミング（それ以外は読まない）**
- スキーマ変更・新テーブル・新概念を扱うとき
- 「どこに列を足すか」「どのテーブルが正か」迷ったとき
- 設計の方針を聞かれたとき・複数案で迷ったとき

**読まなくて良いケース**: バグ修正、UI微調整、文言変更、既存機能の軽い拡張

**ADR インデックス（pinpoint で該当ファイルだけ読む）**
| 触る領域・キーワード | 読むファイル |
|---|---|
| 商品 / 訴求軸 / appeal_axes / products / ファイル名生成 | [decisions/001](docs/design/decisions/001-creative-first-product-appeal.md) |
| 見積明細 / 単価 / rates / 粗利 / deliverable / project_*_rates | [decisions/002](docs/design/decisions/002-estimate-lines-unify-deliverable-rates.md) |
| ロール / users.role / 権限 / roles マスタ | [decisions/003](docs/design/decisions/003-roles-as-master-data.md) |
| ⭐ **VIEW AS / 権限制御 / 出し分け / currentUser.role / req.user.role / requirePermission / hasPermission / effectiveRole / X-View-As** — 権限・ロール・UI出し分けに**少しでも触れる実装**は本ADRのチェックリストを**必ず通してから PR を出す**（再発バグ抑止のため例外なし） | [decisions/015](docs/design/decisions/015-view-as-development-checklist.md)（**必読・必須**） |
| 通貨 / 課金タイプ / 時間単価 / %歩合 | [decisions/004](docs/design/decisions/004-pricing-extensibility.md) |
| 見積ステータス / 契約状態 / 却下 / 進行管理 | [decisions/005](docs/design/decisions/005-estimate-deliverable-lifecycle.md) |
| 案件固定費 / スタジオ / 機材 / 経費 / project_client_fees | [decisions/006](docs/design/decisions/006-project-fixed-costs.md) |
| ファイル名テンプレート / filename_templates / トークン / 案件別命名規約 | [decisions/007](docs/design/decisions/007-filename-templates.md) |
| 案件スケジュール / フェーズ / タスク / ガント / LP / HP / マイルストーン / 工程表 | [decisions/010](docs/design/decisions/010-project-schedule-tasks.md) |
| カテゴリ別フィールド可視性 / creative_category_fields / カスタム項目 / 詳細モーダル | [decisions/012](docs/design/decisions/012-creative-category-field-visibility.md) |
| 📝 契約管理 / 業務委託契約 / 同意 / 署名 / 依頼URL / 契約主体 / billing_parties / 法人化 / member_contracts / contract_* | [decisions/035](docs/design/decisions/035-contract-management.md) |
| 🧾 請求書エディタ / 税抜＋源泉 / tax_mode / 参考単価 / 二重請求・過剰請求の防止 / 請求書作成モーダル / preview-items | [decisions/046](docs/design/decisions/046-invoice-editor.md)（PDF の Drive 保存は [decisions/047](docs/design/decisions/047-invoice-pdf-auto-drive.md)） |
| 🏠 ホーム / ダッシュボード / ロール別表示 / dash-* / renderAdminDash / 一つ上の視座 / ホーム表示のカスタマイズ / 残りの Stage | [decisions/057](docs/design/decisions/057-role-based-dashboard-remaining.md)（実現済みの各カードは 040 / 036 / 041 / 042） |
| 🏅 マイ実績 / my-stats / 本人専用データ / isCreativeOfUser / 自分のクリエイティブ判定 / 順位・比較を出さない | [decisions/036](docs/design/decisions/036-my-stats-self-only.md)（本人専用の前例は [decisions/032](docs/design/decisions/032-personal-goals.md)） |
| 👏 作品への拍手 / 💬 ひとこと / portfolio_reactions / portfolio_comments / リアクション定義の共通化（utils/reactions.js） / 通知の宛先（制作担当） / 24h 抑制 | [decisions/042](docs/design/decisions/042-portfolio-reactions.md) |
| 🎬 新着納品ショーケース / showcase / スライドショー / まとめてナイス！ / showcase_hidden / 既読はlocalStorage / 作品ページ先頭 `#pf-showcase` / ホーム1行導線 / ナビ「🏆 作品」未見バッジ | [decisions/042](docs/design/decisions/042-portfolio-reactions.md)（追補 2026-09-17・2026-09-20・2026-09-23） |
| 🧾 請求書 PDF の Drive 自動保存 / pdfkit / invoice-pdf / member_invoice_folders への同名上書き / 振込管理スキャンとの整合 | [decisions/047](docs/design/decisions/047-invoice-pdf-auto-drive.md) |
| 🙋 案件への参加申請 / project_join_requests / 宛先選択（P・D・管理者）/ 承認で支払先登録 | [decisions/051](docs/design/decisions/051-project-join-request.md) |
| 🎞 思い出アルバム / 合宿・イベントの写真・動画 / memories / Drive 直送 / アルバム・投稿者フォルダ | [decisions/052](docs/design/decisions/052-memories-album-drive.md) |
| 🤝 営業・名刺管理 / 名刺 / 商談 / かんばん / sales_contacts / 営業メール（本人の Gmail・代理送信）/ gmail.send / プロモ動画の紹介ページ `/pv/<token>` / ENABLE_SALES_AI | [decisions/056](docs/design/decisions/056-sales-crm-business-cards.md) |
| 📇 名刺アプリからの受け皿 / 別システムの名刺アプリ（正本）から届く人の情報 / `/intake/meishi/v1` / 署名（HMAC）/ meishi_people / MEISHI_INTAKE_SECRET | [decisions/064](docs/design/decisions/064-meishi-app-intake.md) |
| 🏦 あおぞら銀行 API / 総合振込 / bulk-transfer / 振込依頼の承認 / payout.transfer / 再認証 / 口座変更ガード / 源泉徴収台帳 / 支払調書 / withholding | [decisions/054](docs/design/decisions/054-aozora-bank-api-transfer.md) |
| 🏦 月末の支払い準備 / 未払い一覧 / GMO 一括振込 CSV / WEBアップロード / 1 人 1 ファイル ZIP / 口座の不備 / 着金日で支払い記録 / 記録と連絡を分ける / payout-prep / 銀行の記録との照合・二重払いの防止 / 振込用カナ名義 / 外部の支払先 | [decisions/060](docs/design/decisions/060-payout-prep-manual-upload.md) |
| 🧾 クライアントへの請求書 / client_documents / 請求元・振込先 / 納品から明細 / 履歴の引き継ぎ / client_document.manage | [decisions/068](docs/design/decisions/068-client-documents.md) |
| 🧠 マインドマップ / 会議・面談の準備 / mindmaps / テンプレート / 本人だけ・公開 / `/mindmap/` | [decisions/070](docs/design/decisions/070-mindmap.md) |
| 💬 通知を本人の名前で Chatwork へ / 「◯◯さんからの連絡です」 / Chatworkにつなぐ / `scope_key=notify` / `/api/haruka/chatwork-name` | [decisions/087](docs/design/decisions/087-chatwork-notify-as-actor.md)（会議の呼び出しは 075。許可は用途ごとに別） |
| 🔌 退職・やめた人の接続解除 / 新しい「つなぐ」機能（本人の許可・鍵・お知らせの宛先）を足すとき / `utils/member-offboard.js` の `CONNECTIONS` | [decisions/089](docs/design/decisions/089-offboard-disconnect.md) |
| 🧭 ヘッダーのメニュー / ナビの大項目・中項目・小項目 / 新しい画面をメニューに足す / `nav-cat` / ドロワー | [decisions/080](docs/design/decisions/080-header-nav-groups.md) |
| 🚁 ドローン / 飛行日誌 / 日常点検 / 点検整備 / 飛行申請・許可 / `/drone-log/` | [decisions/076](docs/design/decisions/076-drone-flight-log.md) |
| 🌐 みんなのポートフォリオ / 外部作品 / portfolio_external_works / URL 貼り付け（YouTube・Drive 共有・リンク）/ 直送アップロード / AI 提案（ENABLE_PORTFOLIO_AI_SUGGEST）/ inspect | [decisions/045](docs/design/decisions/045-portfolio-external-works.md) |
| 共通の設計原則・新ADR を書くときの指針 | [philosophy.md](docs/design/philosophy.md) |
| ball_holder / user.role / feed統合 / マスタ統廃合 | [open-questions.md](docs/design/open-questions.md) |
| 用語の正準形を確認したい | [glossary.md](docs/design/glossary.md) |
| ADR Status遷移 / migration 連携 / レビュー期限 | [lifecycle.md](docs/design/lifecycle.md) |
| ADR の書き方・運用ルール | [README.md](docs/design/README.md) |

**運用**
- 設計議論をしたら `docs/design/` に追記。memory・CLAUDE.md には書かない
- 矛盾を見つけたら実装を止めてユーザーに報告
- 新規判断は `decisions/NNN-<topic>.md` を ADR 形式（Status / Context / Decision / Consequences / Alternatives）で作成

### 原則
- ユーザーから開発依頼が来たら、**機能単位に分解してサブエージェントに並行で振る**
- 各エージェントは対応する worktree フォルダで作業させる
- 複数機能にまたがる場合は **複数エージェントを同時起動**（`run_in_background: true`）
- 全エージェント完了後、**PRを作成してレビュー → squash merge**（main直pushは禁止）

### ⭐ ユーザー実行が必要な SQL は **必ずチャット本文に全文貼る**（強制）
migration を含む PR を作る／本番適用が必要な SQL を提示するときは、**「PR本文を見て」「migrations/xxx.sql を見て」では絶対にダメ**。チャット本文に \`\`\`sql ... \`\`\` で全文をコードブロック表示すること。
- 対象: `migrations/**`、`pending-migrations/**`、PR 本文、ユーザー手作業を伴う SQL すべて
- 理由: ユーザーが Supabase 管理画面で実行する際、チャットからコピペで貼れる状態でないと事故が起きる。PR をクリックして本文を辿るのは負担
- 例外なし。短い ALTER だけでも貼る。長くてもチャット幅を理由に省略しない
- サブエージェント（projects-worker / clients-worker / teams-worker / creatives-worker / invoices-worker）も例外なく従う

### ⭐ UI/レイアウト/比較は **必ず ASCII 絵コンテで提示**（強制）
画面追加・配置変更・並び順・複数案比較の説明は、**文章だけでは絶対にダメ**。`AskUserQuestion` の選択肢や提案テキストの中に ASCII の枠線で完成形を描くこと。
- 対象: モーダル追加、セクション追加、タブ操作、配置変更、複数案の見せ方比較
- 例:
  ```
  ┌─ クリエイティブ詳細 ───────────────┐
  │ 💰 単価編集（管理者のみ）          │
  │  クライアント請求額  [12,000] 円   │
  │  ディレクター 山田太郎 [4,000] 円  │
  │  [単価を保存]                     │
  └────────────────────────────────────┘
  ```
- ロジックの説明は文章で OK。UI は必ず絵コンテ
- サブエージェントへの実装委託指示にも絵コンテを必ず含める

### ⭐ 相手の呼び方は **ニックネーム → なければ名字**（HARUKA FILM チームの基本ルール・強制）
メンバーに呼びかけるとき（Chatwork・Slack の返信文、通知・リマインドの文面、画面のあいさつ文など）は次の順で呼ぶ。
1. `users.nickname` があれば **ニックネーム＋さん**（例: 山田　花子・ニックネーム「はなっち」 → 「はなっちさん」）
2. ニックネームが無ければ **名字＋さん**（`users.full_name` を全角/半角スペースで区切った先頭。例: 「山田さん」）
3. 名字が取り出せない（スペースの無い氏名など）ときだけ `full_name` ＋さん
- フルネームで呼びかけない。名字で呼ぶのはニックネームが無いときだけ
- **例外: 外部の人（クライアント・取引先など、HARUKA FILM のメンバー以外）がいる場では、ニックネームを使わず名字＋さんで呼ぶ**（外部の人も入っているチャットルーム、クライアントへ送る・転送される文面など）
- 対象: Claude が下書きする返信文、システムが自動で送る文面（`utils/*-messages.js`・`utils/*-notify.js`・`workers/*` など）すべて
- 一覧・表など「誰のことか特定する表示」はこのルールの対象外（従来どおり `ニックネーム（氏名）` 表記などで構わない）

### タスク振り分けの基準
| 依頼内容 | 担当branch |
|---|---|
| 案件・レギュレーション関連 | feature/projects |
| クライアント関連 | feature/clients |
| チーム・メンバー・Slack関連 | feature/teams |
| クリエイティブ・バージョン管理 | feature/creatives |
| 請求・インボイス関連 | feature/invoices |
| スマホUI（レスポンシブ） | feature/mobile |
| PC版共有ロジック・サーバー | feature/pc |

## 主要既存機能の地図（実装前の必読チェック）

新機能依頼が来たら、設計書を読む**前に**この表で「同名/類似機能の既存実装」を確認する。
重複・競合があれば「設計書通りの新規実装」「既存拡張」「設計書修正」のどれで進めるかをまずユーザーに提示する。

| 領域 | 主要テーブル | バックエンド | フロント | 補足 |
|---|---|---|---|---|
| 社内SNS（つぶやき） | `tweets` / `tweet_likes` / `tweet_reactions` / `tweet_comments` / `tweet_comment_reactions` | `routes/haruka.js` の `/api/tweets/*` | `public/haruka.html` の **独立タブ `#page-tweets`** + `loadTweetsPage()` + 投稿モーダル `modal-tweet-compose` | リベシティ風タイムライン（PR #209）。ダッシュボード内 `dash-tweets` は廃止。**@メンション**の解決は `utils/mention-resolve.js`（前方一致・最長一致。`/js/mention-resolve.js` で配信しフロントの「@」補完・本文ハイライトと同一ロジック）。候補は `GET /api/tweets/mention-candidates`。リアクションの種類は `utils/reactions.js` が正（基本 5 種＋「＋」で開く拡張パレット、ADR 044） |
| 全体連絡（旧版） | `announcements` / `announcement_acks` | `routes/haruka.js` | `public/haruka.html` の `modal-announcement-status` | 既読確認つきの全体周知。新通知系（`notification_logs`）と並走 |
| 通知（Phase 1） | `notification_logs` / `notification_settings` | `routes/notifications.js` + `utils/notification.js` | `public/js/notification-bell.js` / `notification-panel.js` / `notification-realtime.js` / `notification-card.js` | リベシティ風 5エンドポイント。Realtime購読あり |
| 通知（旧設計の遺物） | `posts` / `post_reactions` / `post_comments` | なし | なし | migration `2026-05-03_notification_phase1.sql` で作成されたが**未使用**。Phase 1 段階4 で `tweets` 拡張に方針変更したため塩漬け |
| クリエイティブ | `creatives` / `creative_assignments` / `creative_versions` (ADR 008 Phase 0 で新設) / `creative_deletion_logs` | `routes/haruka.js` の `/api/creatives/*` | `public/haruka.html` クリエイティブタブ | `ball_holder_id` がボール保持者キャッシュ。`creative_versions` は修正サイクル履歴の正規化テーブル（v0=初稿）。Phase 1 で routes/utils 連携予定。`creative_deletion_logs` は削除監査ログ（誰が・いつ・何を削除＋全列スナップショットで復元可能。DELETE /creatives が削除前に必ず INSERT）。**📨 アップロードに続けてチェック依頼まで送る**（2026-12-20）: 詳細モーダルでアップロードが始まると `#cd-autosubmit-panel` に「終わったら ◯◯さんへ送りますか？」を文面の下書きつきで出し、「はい」なら完了時に `saveCreativeDetail(行き先, { director_user_ids / producer_user_ids })` まで自動（`public/js/cd-auto-submit.js`）。出すのは「次へ」ボタンが見えていて行き先が Dチェック / Pチェック・案件のメイン D / P が決まっているときだけ（Wチェック・クライアント再提出は対象外）。判定と下書きは `utils/upload-submit.js`（`/js/upload-submit.js`・jest）。AI は使わない。**ファイルのアップロード・取り消し・Premiere の紐づけは、そのクリエイティブを触ってよい人だけ**（2026-12-20・`requireCreativeFileWrite` / `checkCreativeFileWrite`＝編集と同じ `judgeCreativeEdit`。画面は `perm.can_edit` が false のとき、アップロード欄の中身を理由の一文 `#cd-upload-denied` に差し替える） |
| 案件 | `projects` / `project_deletion_logs` | `routes/haruka.js` | `public/haruka.html` 案件タブ | 旧単価モーダル (`modal-rates` / director-rates / producer-rates / client-fee) は Stage 4d (PR #TBD) で削除済。単価編集はすべて案件編集モーダルの「成果物グループ」「固定費・追加収入」セクションへ |
| 案件カテゴリ (Stage A) | `creative_categories` / `creative_status_templates` / `creative_status_template_items` / `project_category_rates` / `creative_category_fields` / `creative_custom_field_values` | `routes/haruka.js` の `/api/categories/*` `/api/status-templates` `/api/categories/:id/fields` `/api/creatives/:id/custom-fields` | `public/haruka.html` の **設定タブ「🏷️ カテゴリ管理」** + 案件モーダルの category select + クリエイティブ詳細モーダルのフィールド可視性 (`applyCreativeDetailFieldVisibility`) | カテゴリ追加だけで UI/DB が拡張される設計（PR #TBD・Stage A）。詳細モーダルのフィールドはカテゴリ別に可視性/ラベル/カスタム項目を管理（ADR 012）。Stage B/C で旧 `project_type` / `RATE_CREATIVE_TYPES` 削除予定 |
| 案件 line / 単価 (Stage 1+) | `project_estimate_lines` / `project_estimate_line_costs` / `project_fixed_items` | `routes/haruka.js` の `/api/projects/:id/lines` (Stage 4a) / `/api/projects/:id/lines/:line_id/costs` (Stage 4b) / `/api/projects/:id/fixed-items` (Stage 4c) / `utils/pricing.js` | `public/haruka.html` 案件編集モーダル「成果物グループ」セクション（line_costs アコーディオン含む・Stage 4a/4b）+「固定費・追加収入」セクション（Stage 4c） | ADR 002+003+004+005+006。lines は見積行 兼 deliverable。`status IN ('contracted','in_progress','delivered')` のみ集計対象。line_costs は role_id 必須（roles マスタ）、pricing_type で 4 課金方式（fixed_per_unit/percentage/hourly/fixed_total）。**Stage 4d (PR #TBD) で旧単価モーダルと旧 rates / director-rates / producer-rates / client-fee の write endpoint を削除済**。旧テーブル本体 (`project_rates` / `project_director_rates` / `project_producer_rates` / `project_client_fees` / `project_rate_extras`) の DROP は Stage 6 で実施。invoices flow (`/invoices/preview-items`, `/invoices/generate`) のみ Stage 6 まで旧テーブルを read 参照する |
| クライアント・商材 | `clients` / `products` / `appeal_axes` (削除予定) | `routes/haruka.js` | `public/haruka.html` クライアントタブ | **Stage C で products / appeal_axes / project_products / project_appeal_axes 系を完全削除予定**。Stage A では商材/訴求軸タブ・マスター画面の HTML を非表示化済み |
| メンバー | `users` / `user_stats` / `teams` / `team_members` | `routes/haruka.js` | `public/haruka.html` メンバータブ | `users.role` で admin/secretary/producer/producer_director/director/editor/designer。**🌐 ポートフォリオ URL** は `users.portfolio_urls`（JSONB `[{url,title, page_label?/industry?/purpose?/role?/tools?/company_ok?/scope?/note?}]`・20 件まで・詳細項目の定義は `DETAIL_FIELDS`）をメンバー編集「基本情報」の「項目名｜URL」行入力（`mpfRowsRender` / `mpfRowsRead`・チャット文面を貼ると `mpfRowsOnPaste` で行に分割）で入力し、メンバー欄の「🌐 ポートフォリオ N」→ `modal-member-portfolio` で表示。解析・検証は `utils/member-portfolio-urls.js`（`/js/member-portfolio-urls.js` で配信・jestテストあり）。🏆 作品ページへの合流はしない（それは ADR 045 の外部作品） |
| 請求 | `invoices` / `client_invoices` | `routes/haruka.js` の `/api/invoices/*` `/api/client-invoice/*` | `public/haruka.html` 請求タブ | `migrations/2026-04-28_invoice_items_step1.sql` 進行中。**ADR 047: メンバー請求書は提出時（submit）に `utils/invoice-pdf.js`（pdfkit＋`assets/fonts/NotoSansJP`）で PDF 化し、本人の Drive 請求書フォルダ（`member_invoice_folders`）へ同名上書きで自動保存（下書きは置かない＝振込管理スキャンの合算対象にしない）。差戻・削除時はゴミ箱送り。スキャンは PDF が無くなったフォルダの pdf_files を空に戻す。手動は `POST /invoices/:id/drive-pdf`（カードの「📁 Driveへ保存」）。無効化 `INVOICE_PDF_DRIVE_SYNC=off`。DB 列なし**。**ADR 046（請求書エディタ）: `invoices.tax_mode` で旧方式=内税 inclusive / 新方式=税抜＋源泉 exclusive（2026年10月分から・`system_settings.invoice_exclusive_from`）。新方式の API は `/api/haruka/invoice-editor/*`（candidates / drafts / :id GET・PUT＝自動保存・updated_at 楽観ロック / :id/submit＝サーバー再計算＋過剰請求チェック→409）、計算・判定は `utils/invoice-editor.js`（jest）。保存（PUT）・CR の追加（POST :id/items）・提出は DB 関数 `invoice_editor_save_draft` / `invoice_editor_submit`（請求書行ロック＋明細の指紋照合・請求済み記録 `invoice_billing_claims` の主キーで二重請求を物理的に拒否・関数が無ければ 503）を `utils/invoice-editor-atomic.js` 経由で呼ぶ（ADR 046 追補 2026-11-24（3））。exclusive の請求書は旧 PATCH の明細編集・旧 submit を 409 でエディタへ回す**。**立替経費（実費）の行（`cost_type` が `expense`＝エディタの「＋ 立替経費」/ `hourly_expense`＝作業時間報告）は消費税・源泉の対象外で、差引お振込額にだけ足す（ADR 046 追補 2026-11-05）。列は足さず `total_amount` は報酬の税込のまま、立替経費の額は `expenseOfInvoice`（`payout_amount −（total_amount − withholding_amount）`）で求める**。**立替経費（`expense`）の行の日付・支払先・領収書（ADR 046 追補 2026-11-23）: `invoice_items.expense_date` / `expense_payee` / `receipt_status`（`attached`/`missing`）/ `receipt_missing_reason` / `receipt_file_*`。提出時に必須（`expenseReceiptIssues`）・下書きは通す。写真は本人の請求書月フォルダの「領収書」サブフォルダ（`POST /invoice-editor/:id/items/:itemId/receipt`・中身で種類判定・10MB・差し替え／削除はゴミ箱）、見るのは `GET /invoices/:id/items/:itemId/receipt`（本人＋admin/秘書・プロキシ・公開リンクなし）。純関数は `utils/invoice-receipt.js`。列が無い環境は従来の列で動く**。**提出後に直すためのロック解除（ADR 046 追補 2026-11-22）: 管理者は提出済みの請求書に「🔓 修正のためロックを外す」/「↩︎ 不備で差し戻す」（どちらも `POST /invoices/:id/reject`・body `kind`・理由必須・本人へベル＋`privateOnly` 通知）。種別は列を足さず `rejection_reason` の先頭の固定文言で見分ける（`utils/invoice-unlock.js`・`/js/invoice-unlock.js`・jest）。本人は提出済み（`submitted` のみ・承認済みは不可）の請求書の「✏️ 提出後に直したい」→ `POST /invoices/:id/unlock-request` で**その場で自分で戻せる**（理由必須・`rejected`＋固定文言で保存・PDF はゴミ箱へ・振込済み／依頼中の月は 409・管理者のマイチャットへはお知らせだけ＝追補 2026-11-30。歯止めは管理者の「承認」）。リンクは `?page=invoices&invoice=<id>`（`&invoice_unlock=<id>` は過去の通知用に残す）**。**エディタの D費 / P費 の行には、同じ CR に同じ役割でほかの人も登録されているとき注意書きを出す（`GET /invoice-editor/:id` の `items[].co_assignees`＝表示名の配列・判定と文面は `utils/invoice-editor.js` の `coAssigneeIds` / `coAssigneeNote`・知らせるだけで止めない・受取人指定の役割には出さない＝追補 2026-11-30（2））** |
| 🧾 クライアントへの請求（請求書の作成・PDF・入金の管理） | `client_documents` / `client_document_issuers` / `client_document_client_names`（統計で同じ会社の名前をまとめる）（permission `client_document.manage` ＋ `requireSuperAdmin`＝最高管理者だけ。ほかの admin にも見せない） | `routes/client-documents.js`（`/api/haruka/client-documents/*`・harukaRouter より前に mount）+ `utils/client-documents.js`（計算・検査・採番の純関数・`/js/client-documents-calc.js` で配信・jest あり）+ `utils/client-document-pdf.js` + 「📊 統計」の `utils/client-document-stats.js`（集計・仕事の種類分け・CSV の純関数・`/js/client-document-stats.js` で配信・jest あり）/ `utils/client-document-stats-pdf.js` | `public/haruka.html` の `#page-client-docs`（入口は請求ページの管理者欄「🧾 クライアントへの請求」）+ `public/js/client-documents.js` / `public/css/client-documents.css` | ADR 068。`invoices` とは別。自動では送らない・売上へ自動で載せない。発行後は変更不可（複製で作り直す）。`source='invoy'` は引き継いだ履歴で変更不可・入金の集計に入れない（統計の請求額には入れる） |
| 自動エラー通知 | - | `routes/haruka.js` の `/api/error-report` | `public/js/auto-error-report.js` | 500/uncaught/window.onerror を Slack 投稿（PR #197）|
| 費用台帳同期 | `project_estimate_lines` / `project_estimate_line_costs` / `clients.billing_org` / `system_settings.cost_ledger_sheet_url` | `routes/haruka.js` の `/api/cost-ledger/*` + `utils/cost-ledger-sync.js` | `public/haruka.html` 管理画面（page-master）「📊 費用台帳同期」`renderCostLedgerSyncPage()` | ADR 024。スプレッドシート先頭シートと双方向同期（1行=案件×区分・ランクA/B/Cは支払単価の価格列・非表示ID列つき）。ランク行が無ければ反映時に自動作成。エクスポート=DB→シート / インポート=差分プレビュー→反映。admin/secretary 限定（ADR 024 は2026-06-28に友好フォーマットへ改訂）。**ディレクション費列は 2026-08-06 に旧 `project_director_rates` から `project_estimate_line_costs`(role=director) へ切替**（旧テーブルはシステム側で誰も読んでおらず、シートに入れても成果報酬に反映されない分断があった）|
| 作業時間報告（タイムシート） | `work_hour_entries` / `users.hourly_rate` / `users.hourly_note` | `routes/haruka.js` の `/api/work-hours*`（一覧+月次集計 / 行CRUD / confirm-month / unconfirm-month / projects） | `public/haruka.html` 独立タブ `#page-work-hours` + `loadWorkHoursPage()`（ヘッダーナビ「⏱ 作業時間」・全ロール表示） | ADR 028 Stage 2。時給×時間＋立替経費を月次で `/analytics/creator-summary`（時間制列）と `/invoices/preview-items` / `/invoices/generate`（is_hourly 明細）に合算。単価は行作成時スナップショット。admin/秘書/プロデューサー（実効ロール）が月次確認→本人編集ロック |
| 🎯 マイゴール（完全個人の目標・タスク管理） | `personal_goals` / `personal_tasks` | `routes/haruka.js` の `/api/haruka/personal-goals*` `/api/haruka/personal-tasks*`（requireAuth のみ・permission key 無し） | `public/haruka.html` 独立タブ `#page-my-goals` + `loadMyGoalsPage()`（ヘッダーナビ「🎯 マイゴール」・全ロール表示）+ `utils/personal-goals.js`（進捗/ストリーク純関数を `/js/personal-goals.js` で配信） | ADR 032。**完全個人領域: 本人（req.user.id）以外は admin も一切閲覧・操作不可（件数も見せない）**。全クエリ `.eq('user_id', req.user.id)` 必須・admin バイパス禁止。RLS ポリシー無し（アプリ層で100%担保）。進捗率・今週完了数・ストリークはクライアント算出（JST固定） |
| 🏅 マイ実績（ホームに自分の納品数・納期遵守・👍を本人だけに表示） | 新テーブル無し（`creatives.delivered_at` / `first_draft_submitted_at` / `final_deadline` / `delivered_director_ids` / `delivered_producer_ids` / `creative_file_likes`） | `routes/haruka.js` の `GET /api/haruka/my-stats`（requireAuth のみ・permission key 無し）+ `utils/my-stats.js`（`isCreativeOfUser` / `snapshotDirectorId` / `snapshotProducerId` / `computeMyStats` / `buildMilestones` の純関数・jestテストあり） | `public/haruka.html` ホーム `#dash-my-stats` + `renderMyStatsCard()`（`renderEditorDash` / `renderDirectorDash` から呼ぶ。`renderAdminDash` には出さない） | ADR 036。**本人専用: 全クエリ `req.user.id` 固定・admin バイパス無し・VIEW AS でも本人のまま**。順位・メンバー間比較は今後も出さない（ADR 033 と整合）。「自分の分」判定は `/invoices/preview-items` と共通の `isCreativeOfUser`（担当 or 納品時スナップショット D/P）。月判定は JST 固定（`TZ=UTC` / `Asia/Tokyo` 両方で jest 通過） |
| チーム状況（負荷ダッシュボード） | `role_permissions`（新テーブル無し・permission `team_load.page`） | `routes/haruka.js` の `GET /api/haruka/team-load` + `utils/team-load.js`（集計純関数・jestテストあり） | `public/haruka.html` 独立タブ `#page-team-load` + `loadTeamLoadPage()`（ヘッダーナビ「📊 チーム状況」・admin+プロデューサー層のみ表示） | ADR 033。メンバー別の進行中CR数/持ちボール数/今週期限数/期限超過数をサーバー一括集計。ボール判定は `getBallHolder()` の `user_ids[]`（複数ホルダー対応・`ball_holder_id` キャッシュ列は不使用）。メンバー間比較を避けるため閲覧は admin+P層限定 |
| 📝 契約管理（業務委託契約の依頼・同意・版管理・期限監視） | `billing_parties` / `contract_documents` / `contract_document_versions` / `contract_requests` / `member_contracts` / `contract_consents`（append-only）/ `contract_events`（append-only）＋ `users.business_type` 等 ＋ `projects.contracting_party`（permission `contract.page` admin / `contract.view` producer・PD / `contract.bank_reveal` admin） | `routes/contracts.js`（`/api/haruka/contracts/*`）+ `utils/contract-state.js` / `contract-hash.js` / `contract-messages.js` / `mask.js` + `workers/contract-reminder.js` | `public/haruka.html` 独立タブ `#page-contract`（本人用「📝 契約・登録手続き」ウィザード・全ロール）と `#page-contract-admin`（「📝 契約管理」）+ `public/js/contract-wizard.js` / `contract-admin.js` / `public/css/contract.css` | ADR 035。契約主体＝個人事業主 髙橋聖 / 株式会社HARUKA FILM を `billing_parties` で分離。依頼URL `/haruka.html?contract_req=<token>`。同意記録・操作履歴は DB トリガーで書き換え不可。文書は公開後 immutable・改訂は新版＋再同意。承認で onboarding の `hf_contract` を自動チェック。既存契約は「外部締結」として登録 |
| 💸 振込管理（月次振込の消し込み・あおぞら総合振込） | `payout_records`（user×年月・permission `payout.page`・ADR 054 で `paid_via` / `transfer_item_id` 追加）＋ ADR 054 の `bank_api_connections` / `payout_transfer_batches` / `payout_transfer_items` / `bank_api_audit_logs` / `users.bank_info_updated_at`（permission `payout.transfer`・admin のみ） | `routes/haruka.js` の `/api/haruka/admin/payouts*` + `utils/payout.js`（定型文/金額抽出/差分判定の純関数・jestテストあり）。**ADR 054**: `routes/bank-transfer.js`（`/api/haruka/admin/bank/{connection,connect,callback,disconnect}`・`/admin/payouts/transfer/{preview,request,batches,batches/:id/poll,batches/:id/cancel}`・`requirePermission('payout.transfer')`＋`requireSuperAdmin`・依頼直前は 401 `reauth_required` → `/auth/google/reauth` か `POST /auth/reauth-password`）+ `utils/aozora-api.js` / `utils/zengin-format.js` + `workers/bank-transfer-poller.js`（結果照会→完了で `paid_via='aozora_api'` に消し込み） | `public/haruka.html` 独立タブ `#page-payout` + `loadPayoutPage()`（ヘッダーナビ「💸 振込管理」・admin のみ表示）。**ADR 054 Stage C**: 接続バー `#po-bank-bar`（`poBankLoad` / `poBankConnect` / `poBankDisconnect`）・一覧の選択列＋「請求書」列（`poTrEligibility` / `poTrBankStatusHtml`）・依頼バー `#po-transfer-bar`・確認モーダル `modal-po-transfer`（`poTransferOpen` → `poTransferPreview`（連番 `_poTrPreviewSeq` で古い応答を捨てる・日付/選択変更で token 破棄）→ `poTransferRequest`（body は `{preview_token, transfer_designated_date}`・401 で `sessionStorage` に選択を退避して `/auth/google/reauth?next=` へ、Google 不可なら `modal-po-reauth-pw`）・ボタン文言は `GET /auth/reauth/status` の `ok` で「依頼する」／「Google で再認証して依頼する」）・受付後 `modal-po-transfer-done`（`pending` は「送信確認中」）・依頼履歴 `#po-batches`（`poBatchesLoad` / `poBatchPoll` / `poBatchCancel` / `poBatchRetry`（`requesting` 行の再送）・明細は `GET .../batches/:id` を開いたとき取得）・戻り `?page=payout` ＋ `bank=connected` / `bank_error=<code>` / `reauth=ok` / `reauth_error=…` | Drive請求書フォルダ（請求書/YYYY年/MM月/氏名…）を開くたび再スキャンし新PDFを検出。PDF→Gドキュメント変換で請求額を自動抽出（失敗時は手入力）。行ごとに「振込完了→送信」で Chatwork 定型文＋任意メモを本人へ通知し緑で消し込み。「差分チェック」で本人 per-unit 実データ（resolveCreativeRoleCost）と請求額を突合。通知は個別チャット優先（`users.chatwork_direct_room_id`・「🔗 ChatworkDM同期」で自動紐付け）→全体チャット+[To:]フォールバック。**ADR 054（あおぞら総合振込）**: 画面は `payout_record_id` の配列と振込指定日だけを送り、金額・口座はサーバーが請求書と `users` から組み立てる（振込額は画面で編集不可）。受付＝送金ではなく本人が銀行アプリで承認して確定。口座変更から 7 日は対象外（⚠ 表示）。`ENABLE_AOZORA_TRANSFER` OFF／403／404 のときは UI 全体を出さない。`paid_via='aozora_api'` の行は「🏦 振込済み(API)」で取消リンクなし。**ADR 060（月末の支払い準備）**: ヘッダーの「🏦 月末の支払い準備」→ `modal-payout-prep`（`public/js/payout-prep.js`）。API は `routes/payout-prep.js`（`/api/haruka/admin/payout-prep/{unpaid,csv,csv-zip,mark-paid,notify-queue,notify}`・`payout.page`＋`requireSuperAdmin`）＋ `utils/payout-prep.js`（純関数・jest）＋ `utils/payout-prep-source.js`。承認済みで未払いの分を人ごとに合算 → GMO 一括振込 CSV（Shift_JIS・CRLF・ヘッダーなし）→ 着金日で `payout_records` に paid・`paid_via='manual'`・受付番号・`ledger_snapshot` を付ける（連絡は送らない）→ 着金日が来たら「振り込みました」を 1 人 1 通。Stage 3: 振込用カナ名義 `users.transfer_holder_kana`（あれば受取人名に優先・`PUT /users/:id/transfer-kana`）と、請求書の無い外部の支払先 `external_payees` / 支払予定 `external_payments`（モーダルの ④・未払いは ① に並び CSV・記録に入る・記録は `external_payments` 側。列・テーブルが無い環境でも落ちない） |
| 🧾 源泉徴収台帳（支払日ベースの月次集計・納付用／支払調書用スプレッドシート出力・月初リマインド） | **テーブル無し**（`payout_transfer_items`（ADR 054 Stage A・completed）＋ `payout_records`（paid・`paid_via` manual/NULL）を `invoices`（同 issuer_id/year/month・submitted/approved）に結合） | `routes/withholding.js`（`/api/haruka/admin/withholding/{summary,ledger,yearly,export-sheet}`・`payout.page` ＋ `requireSuperAdmin`）+ `utils/withholding-ledger.js`（行の組み立て・集計・シート行・リマインド文面の純関数・jest）+ `utils/withholding-ledger-source.js`（Supabase 読み出し・Stage A 未適用でも落ちない）+ `sheets.js#createSheetWithTabs` + `workers/withholding-monthly-reminder.js`（毎月1日 10時 JST 以降に前月分を管理者マイチャットへ・`system_settings.withholding_reminder_last_month`） | `public/haruka.html` 振込管理ヘッダーの「🧾 源泉徴収」→ `modal-withholding` + `public/js/withholding.js`（`openWithholdingModal()`・ディープリンク `?page=payout&withholding=YYYY-MM`） | ADR 054 §5 Stage D。exclusive 請求書は 4 列（税抜/消費税/源泉/差引）、inclusive は税込のみ源泉 0、請求書なしは PDF 抽出額を税込として「要確認」。月境界・支払日は JST 固定。マイナンバーは持たない。納期の特例の適用可否は税理士確認 |
| 🏆 作品ギャラリー（ポートフォリオ） | `creatives.portfolio_note` / `portfolio_favorites` / `clients.portfolio_genre_code` / `creatives.portfolio_genre_code`・`portfolio_style_code` / `master_categories(code='portfolio_genres')` | `routes/haruka.js` の `/api/haruka/portfolio*`（一覧 / media-meta / thumbnail / download / download-zip / favorites / genre-options）+ `/creatives/:id/portfolio-note`・`portfolio-genre` + `utils/portfolio-aspect.js`・`utils/portfolio-genre.js`（純関数・jestテストあり） | `public/haruka.html` 独立タブ `#page-portfolio` + `loadPortfolioPage()`（ヘッダーナビ「🏆 作品」・全ロール表示）+ ライトボックス `#portfolio-lightbox` | 納品済みCRを案件グループ×向きレーン（縦/正方/横）で並べるギャラリー。⭐マイベストは本人のみ操作可。**系統フィルタ（ADR 035）は業種軸＝クライアント継承（`clients.portfolio_genre_code`）＋作品ごとの上書き、表現軸＝`creative_type`と向きから自動導出＋作風の上書き**。チップの件数はクロスファセット集計。系統の選択は localStorage に保存しない（その場で切り替えるもの） |
| 👏 作品への拍手 / 💬 ひとこと（作品ギャラリーの承認フィードバック） | `portfolio_reactions` / `portfolio_comments` / `notification_settings.portfolio_reaction_enabled`・`portfolio_comment_enabled` | `routes/haruka.js` の `POST /api/haruka/portfolio/:creativeId/reactions`（トグル）・`GET/POST /portfolio/:creativeId/comments`・`DELETE /portfolio/:creativeId/comments/:id`（本人 or admin）+ 一覧 `GET /portfolio` が `reactions` / `my_reactions` / `comment_count` を一括で載せる + `utils/portfolio-reactions.js`（宛先・抑制・文面の純関数・jestテストあり）+ `utils/reactions.js`（5 種の定義。つぶやきと共通・`/js/reactions.js` で配信。作品用の言い回し `PORTFOLIO_REACTIONS`＝ナイス！/好き/参考になる/ほっこり/すごい…！ もここ） | `public/haruka.html` 作品カード下部 `.pf-react`（`pfReactRowHtml` / `pfToggleReaction` / `pfToggleComments`。主ボタン「👏 ナイス！」はワンクリック、他 4 種は「＋」から言葉つきで選ぶ）+ ライトボックス右カラム（5 種常時表示＋「🔗 共有」= 💭 つぶやきで紹介 / 🔗 リンクをコピー / 📤 他のアプリ）+ `public/js/notification-card.js`（👏 / 💬 アイコン・`?portfolio=<creative_id>` ディープリンク → `pfOpenByCreativeId`）+ つぶやき本文の作品リンクは `_twLinkifyPlain` で「🏆 作品を見る」チップ化 | ADR 042。**tweets 系 / posts 系と統合しない専用テーブル**（philosophy 4 項・Q3）。自分の作品にも押せるが通知は本人に飛ばさない。通知種別 `portfolio_reaction` / `portfolio_comment` の宛先＝`creative_assignments` の editor/designer/director_as_editor/director ＋ `delivered_director_ids`（producer / wcheck は対象外）。同一 (actor, creative, 種別) は 24h に 1 回。順位・ランキング化はしない（ADR 033 と整合） |
| 🙋 案件への参加申請（権限のないメンバーが P・D・管理者を宛先に選んで理由つきで申請 → 承認で支払先メンバーに登録） | `project_join_requests`（status: pending/approved/rejected/cancelled・申請中は (project, requester) で 1 件） | `routes/haruka.js` の `GET /projects/:id/join-request-candidates`・`POST /projects/:id/join-requests`・`GET /project-join-requests?scope=inbox\|mine`・`GET /project-join-requests/:id`・`POST /project-join-requests/:id/{approve,reject,cancel}` + `utils/project-join-request.js`（宛先候補・検証・文面の純関数・jestテストあり）。承認時の支払先登録は `createLineCostForProject()`（`POST /projects/:id/lines/:line_id/costs` と共用＝ADR 037 の単価承認もそのまま効く） | `public/haruka.html` 案件タブ上部 `#join-request-inbox`（自分宛ての申請中）+ 案件行 `joinRequestRowButtonsHtml()`（「🙋 参加申請」/「⏳ 参加申請中」/「📨 参加申請 N」）+ `modal-join-request`（申請）/ `modal-join-review`（確認・承認・見送り・取り下げ）+ ディープリンク `?join_request=<id>` → `openJoinRequestById()` | ADR 051。申請できるのは `project.create_edit` も `project.pricing_edit` も持たない人（実効ロール）。宛先候補は案件の P・D ＋ 管理者のみ（サーバーで検証）。承認できるのは宛先 or 管理者で、かつ支払先登録の権限を持つ人。通知はベル（種別 `project_join_request`・受信設定で止めない）＋ `notifyMember(..., { privateOnly: true })` |
| 🎬 新着納品ショーケース（直近 7 日の納品作品を「🏆 作品」ページ先頭のカード＋全画面スライドショーで見せ、その場で 👏。ホームは 1 行導線・ナビに未見バッジ） | `projects.showcase_hidden`（機密案件の除外・既定 false）。既読・畳み状態は DB に持たず localStorage（`hfs_showcase_seen` / `hfs_showcase_collapsed`） | `routes/haruka.js` の `GET /api/haruka/showcase?days=7`（requireAuth・作品ページと同じ認可。`fetchPortfolioFilesByCreative` / `resolvePortfolioAspect` / `fetchPortfolioSocialMap` を作品一覧と共用）+ `POST /portfolio/reactions/bulk`（まとめてナイス！・通知は宛先 1 人 1 通）+ `utils/showcase.js`（JST 日付境界・4 本以上のまとめ判定 `bundleDeliveries` の純関数・jestテストあり） | `public/haruka.html` 作品ページ先頭 `#pf-showcase` + `renderShowcaseCard()`（`loadPortfolioPage()` から全ロール同じ位置）+ ホーム `#dash-showcase` の 1 行導線 `renderShowcaseLine()`（`loadDashboard()` から。置き場だけ `effectiveRole()` で移す）+ ナビ「🏆 作品」の未見バッジ `.nav-unread-badge[data-for="portfolio"]`（`setShowcaseUnreadBadge` / `refreshShowcaseUnread`・つぶやきと同じ更新タイミング）+ 取得は `scFetchItems()` に 1 本化（60 秒キャッシュ）+ 全画面スライドショー `#showcase-overlay`（`scOpenSlideshow` / `scRenderSlide`）。リアクション行は作品ページの `pfReactRowHtml` / `pfToggleReaction` を ctx `'sc'` / `'sccard'` で再利用（`pfItemsFor(ctx)`）。💬 ひとことも同じ部品（`pfCommentsHtml` / `pfSubmitComment` / `pfDeleteComment`・ctx `'sc'`）でスライドショーのパネル内に常設（2026-09-23・入力中は自動送り停止）。案件編集モーダルの「🎬 ショーケースに出さない」 | ADR 042 追補（2026-09-17・置き場の移設 2026-09-20）。祝う場なので修正回数・遅延・単価・ランクは返さない・出さない。ページを開いた瞬間に自動再生しない。別メニュー新設は不採用（作品の置き場が 3 つになる・ナビ過密）。同一案件 × 同一納品日（JST）4 本以上は 1 スライドにまとめる。つぶやきへの自動投稿はしない（#1182 の 🔗 つぶやきで紹介 と重複するため）。新着ゼロの週はカードを出さない |
| 🎞 思い出アルバム（合宿・イベントの写真・動画をみんなで入れて見る） | **テーブル無し**（Drive が正。`appProperties.hfs_kind` / `hfs_uploader_id` / `hfs_taken_at` / `hfs_taken_at_fixed`＝カメラの時計ずれの補正、アルバムのフォルダに `hfs_movie_yt` / `hfs_movie_title` / `hfs_movie_by`＝🎬 まとめ動画） | `routes/memories.js`（`/api/haruka/memories/*`・server.js で harukaRouter より前に mount。まとめ動画は `PUT` / `DELETE /albums/:albumId/movie`・`GET /movie-credit-candidates`＝いずれも admin、`GET /albums` が `movie` を載せる）+ `utils/memories.js`（種別判定・撮影日時・並び替え・まとめ動画の `albumMovieOf` / `movieAppProperties` の純関数・jestテストあり） | `public/haruka.html` 独立タブ `#page-memories`（ヘッダーナビ「🎞 思い出」・全ロール）+ `public/js/memories.js`（まとめ動画のカード `renderMovie` / その場再生 `openMovie` / 管理者の設定欄 `openMovieEditor`）/ `public/css/memories.css` + ディープリンク `?page=memories` | ADR 052。保存先 `<Drive ルート>/🎞 思い出アルバム/<アルバム>/<投稿者>/<元のファイル名>`。アップロードはクリエイティブと同じ Drive 直送コア `driveUploadToSession()`。アルバム作成は admin、削除は本人か admin（ゴミ箱送り）。**🎬 まとめ動画（追補 2026-12-08）: アルバムごとに YouTube の動画を 1 本、一番上に置ける（置く・外すは admin・DB なし・動画はコピーしない）。撮影日時は「補正済み → EXIF → lastModified → 作成日時」の順** |
| 🤝 営業・名刺管理（名刺を全員で共有・進み具合のかんばん・本人の Gmail から営業メール・プロモ動画の紹介ページ） | `sales_contacts`（名刺＋stage）/ `sales_contact_cards`（名刺画像・一覧に載せない）/ `sales_contact_private_notes`（本人だけ）/ `sales_promo_videos` / `sales_promo_pages` / `sales_mails` / `sales_mail_delegates` / `sales_ai_usage`、Gmail トークンは `user_oauth_tokens`（`scope_key='gmail.send'`） | `routes/sales.js`（`/api/haruka/sales/*`・harukaRouter より前に mount）+ `routes/promo-public.js`（`/pv/<token>`・ログイン不要・セッションより前に mount）+ `utils/sales.js`（送信可否 `checkSendable`・本文組み立て・URL 解析の純関数・jest あり）+ `lib/gmail-send.js` + `lib/sales-ai.js` + `routes/oauth.js`（`?purpose=gmail`） | `public/haruka.html` 独立タブ `#page-sales`（ヘッダーナビ「🤝 営業」・全ロール）+ `public/js/sales.js` / `public/css/sales.css` + ディープリンク `?page=sales` | ADR 056。見るのは全員・直すのは担当と admin・個人用メモは本人だけ（admin にも見せない）。メールは差出人本人か代理だけ（`req.user.id` 判定・admin 不可・VIEW AS 中は送信不可）、送信 API は確認した宛先の一致と `draft→sending` の条件付き更新で二重送信を防ぐ。AI は `ENABLE_SALES_AI=true` ＋ `SALES_AI_MONTHLY_BUDGET_JPY`（既定 500 円） |
| 📇 名刺アプリからの受け皿（別システムの「名刺アプリ」が正本。HFS は届いた人の情報の写しを置くだけ・画面はまだ無い） | `meishi_people`（人 1 人 1 行・`payload` JSONB に内容まるごと＋一覧用の列）/ `meishi_card_images`（名刺の画像・一覧に載せない）/ `meishi_intake_log`（受け取りの記録・番号と結果だけ） | `routes/meishi-intake.js`（`POST /intake/meishi/v1`・ログイン不要・**セッションと JSON 読み取りより前に mount**・本文は生のまま読む）+ `utils/meishi-intake.js`（署名の確かめ `verifySignature`・送る側の見本 `sign`・中身の検査 `sanitizePerson` / `sanitizeCardImage`・行の組み立ての純関数・jest あり）+ `utils/rate-limit.js` の `createFailureLimiter`（署名を通る前の失敗だけ数える） | なし（次の段） | ADR 064。合言葉 `MEISHI_INTAKE_SECRET`（32 文字以上）が無いあいだは休眠（404）。知らせは `ping` / `person.upsert` / `person.delete` / `card_image.upsert`。**新しい知らせだけ反映**（`source_updated_at`）・消された人は中身を空にして番号だけ残す・画像は `card_id`＋`seq`＋`image_id` で見分ける・同じ人の知らせは送る側が 1 通ずつ順番に送る約束。`sales_contacts`（ADR 056）とは混ぜない。HFS では直さない。だれに見せるかは未決（表示の段で ADR 015 を通す） |
| 🚁 ドローン二等 学科トレーニング（ドローン部の学習アプリ。ログインした人だけ・記録は本人だけ） | `drone_gakka_progress`（user_id 1人1行・state JSONB） | `routes/drone-gakka.js`（`GET/PUT /api/haruka/drone-gakka/progress`・本人の記録だけ）+ server.js の `/drone-gakka/`（`requireAuth` ＋ `private/drone-gakka/` の静的配信） | `private/drone-gakka/index.html` / `data.json`（別フォルダ `drone-gakka-app` の `python3 app/build.py` → `app/dist/hfs/` をコピー）+ ナビ「自分・学び ▾ → ドローンの学習」 | ADR 061。端末の記録とサーバーの記録はアプリ側で合わせる（回数の多い方・新しい方）。テーブル未作成・通信不可なら端末だけで動く。講習動画（限定公開）のリンクを含むので public/ に置かない。教則のページ画像は公開版（GitHub Pages）から読む |
| 🚁 飛行日誌・飛行申請（国の様式1〜3＝飛行記録・日常点検・点検整備＋許可の期限。電波が無くても書ける・様式で表示／PDF） | `drone_aircraft`（機体・`data` JSONB・`shared`・`rev`）/ `drone_log_entries`（1件1行・`kind` flight/daily/maintenance/permit・id は端末で作る） | `routes/drone-log.js`（`/api/haruka/drone-log/*`・requireAuth のみ・**機体の持ち主だけ（admin も不可）。`shared` の機体だけ、見る・記録を足すが可**）+ `utils/drone-log.js`（検査・飛行時間の計算の純関数・jest あり・`/drone-log/core.js` で配信） | `private/drone-log/`（`/drone-log/`・ログインした人だけ）+ ナビ「自分・学び ▾ → 飛行日誌・飛行申請」（ADR 080） | ADR 076。機体の登録記号・許可番号は DB だけに置き、コードに書かない |
| 🏢 バーチャルオフィス（3D・キャラ選択・在室・全体／個別チャット・スマホへのお知らせ・置き手紙・なかよし度・会議に呼ぶ・近くで吹き出しで話す・部屋のロックとノック・この指とまれ・声のかけられ方・作品スクリーンとおてがみポスト・クエストボード・機能のスイッチ・会議の呼び出しを本人の名前で Chatwork へ・肩をたたく・机に毎日ひとつ届く・ホームの「オフィスの窓」・ホームから「ちょっと聞く」・会議の予約・呼ばれたらタブと端末で知らせる・スマホのホーム画面に追加・季節のかざり） | `office_daily`（1人1日1行・開けた日だけ）/ `office_quests` / `office_quest_helpers` / `system_settings.office_closed_features`（閉じている機能）/ `office_letters` / `office_bonds` / `office_bond_log` / `office_rooms`（通話URL。コードに書かない）/ `office_messages`（recipient_id NULL=全体）/ `office_reads` / `office_profiles` / `office_push_subscriptions` / `office_push_keys` | `routes/office.js`（`/api/haruka/office/*`・harukaRouter より前に mount）+ `routes/office-play.js`（置き手紙・なかよし度・会議）+ `routes/office-talk.js` / `utils/office-talk.js`（近くで話す・ロック。表は無くメモリ）+ `routes/office-quest.js` / `utils/office-quest.js`（クエストボード）+ `routes/office-chatwork.js` / `utils/office-chatwork.js` / `lib/chatwork-oauth.js`（会議の呼び出しの送り先。許可は `user_oauth_tokens` の provider=`chatwork`）+ `routes/office-tap.js`（肩をたたく。表は無くメモリ・ADR 077。場所つきの招待 `/office/?at=横_奥行き` は画面側の `js/invite.js` だけ・ADR 078）+ `routes/office-daily.js` / `utils/office-daily.js`（毎日の小物とHFP。小物の番号は画面側の `js/daily.js` とそろえる・ADR 079）+ `utils/office-features.js`（**新しい機能を足すときは `FEATURES` に 1 行足し、サーバーは `gate()`、画面は `Q.has()` で囲む**）+ `utils/office.js` / `utils/office-play.js`（純関数・jest）+ `utils/office-push.js`（Web Push）+ server.js の `/office/`（`requireAuth` ＋ `private/office/`） | `private/office/`（別フォルダ `haruka-virtual-office` の `tools/make-public.py --hfs` で書き出す・直接直さない。はじめての人への使い方ガイドは `js/guide.js`、話すほど育つ「みんなの木」は `js/tree.js`＝HARUKA TALK の `/api/tree` を読む、納品された作品が流れるスクリーンは `js/post.js`＝`GET /showcase?office=1`・「そっと納品する」は `office_profiles.quiet_post`）+ ナビ「🏢 オフィス」の未読バッジとホームの `#dash-office-letters`・`#dash-office-daily`（`refreshOfficeUnread()`）+ `public/service-worker.js` の `push` / `notificationclick` | ADR 095・094（🎍 季節のかざり＝日付と出し入れは画面 `js/season.js`・形と時期の表は `js/seasons.js`。1年で10種類）・093（📲 ホーム画面に追加＝画面 `js/home.js`・`public/office-manifest.json`・追加ずみの記録 `office_profiles.home_seen`・`GET/POST /office/home`）・092（呼ばれたらタブの題名・アイコンと端末で知らせる＝画面 `js/alert.js`・裏の `/sync` は `alerts` だけ・`/hide`・急ぎの種類は `office-push.js` の `RING`）・091（📸 写真をとる＝画面 `js/snap.js`・投稿は `POST /tweets`・吹き出しは写さない）・090（ビデオ通話に誘う＝小さな地図 `js/map.js`・個室は人数で選びサーバーが空きを割り当てる `SIZES`）・086（会議の予約＝`routes/office-book.js`・`utils/office-book.js`・`office_bookings`・画面 `js/book.js`。1分ごとに知らせとひらくのを行う）・085（ちょっと聞く＝ホームの `#dash-office-ask`・`POST /office/ask`・答えは `office_quest_helpers.answer`）・082（チャットのリアクションと画像＝`routes/office-message.js`・`office_message_reactions` / `office_message_images`・`office_messages.img`＝「横x縦」。画像は当人だけに `GET /office/messages/:id/image` で出す）・081（お知らせははじめから受け取る・種類ごとの設定＝`office_profiles.notify_off`・`utils/office-notify.js`。新しいお知らせは `KINDS` に足す）・065・066・067・068・069（ロックを通話にも効かせる＝`utils/office-lock.js`・`OFFICE_LOCK_SECRET`）・073（声のかけられ方＝会議もOK／チャットだけOK／そっといる／作業中／離席中・途中から人を呼ぶ・いない人へ Chatwork・村人3体・おてがみポスト）・074（クエストボード＝達成数・順位は出さない／機能のスイッチ＝最高管理者だけ・APIも止める・データは消さない）・075（会議の呼び出し＝本人の名前で個別 → 全体チャット → 今までどおり。手紙とクエストは全体チャットへ出さない）・071（作品スクリーン＝順位・遅れ・修正回数は出さない・設定を読めないときは名前を全部ふせる）。個別チャットとなかよし度は当人どうしだけ（admin も不可・順位は作らない）。在室と会議の呼びかけはサーバーのメモリだけ |
| 🧠 マインドマップ（会議・面談で話すことの準備。テンプレート・チェック・手元メモ・会議とスライドのリンク） | `mindmaps`（1マップ1行・`data` JSONB の木・`is_template` / `shared` / `rev`） | `routes/mindmap.js`（`/api/haruka/mindmaps/*`・requireAuth のみ・**本人だけ（admin も不可）。`shared` のものだけ見る・写すが可**） + `/mac`・`/api/mindmap-mac`（声・AIを動かす本人のMacとの鍵。`mindmap_macs`・**最高管理者だけ**・HARUKA TALK の「マップ」もここを通る） + `utils/mindmap.js`（検査・配置・文章との変換・はじめのテンプレートの純関数・jest あり・`/mindmap/core.js` で配信） | `private/mindmap/`（`/mindmap/`・ログインした人だけ。声・相談・整理は `mac.js` が最高管理者にだけ読み込む）+ `tools/mindmap-mac/`（本人のMacの道具）+ ナビ「🧠 マインドマップ」 | ADR 070。準備の窓の呼び出し: `/mindmap/?new=1&template=interview&who=…&at=…&url=…&slides=…`。予約からの自動作成は未実装 |
| 🔐 パスキー（顔認証・指紋でログイン） | `user_passkeys`（1人最大10個・公開鍵のみ・RLS） | `routes/passkeys.js`（`GET/POST/DELETE /api/haruka/passkeys`・本人のものだけ）+ server.js の `POST /auth/passkey/login/options|verify` + `utils/passkey.js` | `public/js/passkey.js`（ブラウザ側）/ `public/js/passkey-settings.js`（登録画面・スマホのおすすめバー）/ login.html のボタン / ヘッダー 🔐 | ADR 062。rpID はホスト名（Google ログインの許可リストと同じ）。ホストが違うと鍵は使えない。本人確認必須・`is_active` のみ |
| 🌐 みんなのポートフォリオ（HFS の案件外の作品を作品ページに追加。URL 貼り付け／ファイル直送 → AI 提案 → 微修正して登録） | `portfolio_external_works`（owner_user_id / source_type=youtube・drive・upload・link / media_kind / 系統 2 軸 / thumb_url / ai_cost_jpy / deleted_at） | `routes/haruka.js` の `POST /api/haruka/portfolio/external-works/inspect`（種類判定＋oEmbed / Drive メタ / OGP＋AI 提案）・`upload-session/init`（Drive resumable 直送）・`POST /portfolio/external-works`（登録。body は `inspect_token`＋人が直せる項目だけ。出どころ・AI 費用は inspect 時にサーバーが覚えた値＝`createInspectTokenStore`）・`PATCH` / `DELETE /:id`（本人 or admin）・`GET /:id/thumbnail`（drive / upload の代理配信）・`GET /portfolio/external-works/my-urls`（メンバー欄の自分の URL を候補チップに）+ `utils/safe-outbound-url.js`（OGP・サムネ取得の SSRF 対策・jest）+ 一覧 `GET /portfolio` が `external:true` の item として合流（`fetchExternalPortfolioItems` / `extToPortfolioItem`）+ `utils/portfolio-external.js`（URL 判定・正規化・AI 提案の検証の純関数・jestテストあり）+ `lib/portfolio-external-ai.js`（Gemini。`ENABLE_PORTFOLIO_AI_SUGGEST` と月次予算でガード。`gemini.analyzeMedia` の `promptText` 上書きを共用） | `public/haruka.html` 作品ページのツールバー「＋ 作品を追加」`pfExtOpen()` + モーダル `#pf-ext-modal`（① 貼る・上げる → ② 読み取り → ③ 確認して登録。`pfExtInspectUrl` / `pfExtOnFiles`（`driveUploadToSession` 流用）/ `pfExtSubmit` / `pfExtDelete`）+ カード（`pf-ext-chip`）・グループ見出し（`pf-group-ext`）・ライトボックス（YouTube は iframe 埋め込み、リンクは `pf-lb-linkcard`、右カラムは外部作品専用） | ADR 045。**creatives に相乗りしない**（案件・請求・集計に漏らさない）。外部作品には 👏 / 💬 / ⭐ を付けない（creative_id 前提のため。次段階）。AI に送るのはサムネ 1 枚＋テキストのみ。予算は素材広場と合算（`guards.checkMonthlyBudget`）。inspect は 1 人 1 時間 40 回まで。Drive 外部共有が読めないときは SA メールへの共有を具体的に案内。**メンバー欄の 🌐 ポートフォリオ URL（`users.portfolio_urls`・#1244）とは合流させない**（人の実績メモ vs 作品そのもの。役割分担・安全ガード・営業の紹介ページ連携（次段階）は ADR 045 追補 2026-11-24） |

**運用ルール**
- 「○○機能を追加して」と言われた瞬間、まず上表とコードベースを `grep` で確認する
- 設計書（`docs/notification/*.md` 等）を全文読み込むのは、既存重複が無いと確認できてから
- 上表に新領域を追加した PR を作るときは、この表も同 PR で更新する

---

## スマホチャット（mobile）の実装範囲（厳密）

### ✅ 触ってOK
- `@media (max-width:768px)` 配下のCSS
- スマホ専用ドロワー内のHTML（`.nav-drawer-*`）
- スマホ専用ページ（`login.html`, `invite.html`等のモバイル用CSSブロック）
- PWA関連（`manifest.json`, `service-worker.js`, `apple-touch-*`メタタグ）

### ❌ 触らない（＝PCチャット・機能chat管轄）
- 共有JS関数（`render*`, `load*`, API呼び出し等）
- 共有HTML構造（ページ本体、モーダル本体）
- サーバー（`server.js`, `routes/`, `auth.js`等）
- DB（`supabase_schema.sql`, migration）
- 依存関係（`package.json`）

### 範囲外の要望が来たら（mobileチャットの手順）
1. **実装しない**
2. **GitHub Issue を作成**（タイトル・本文・ラベル・影響範囲を明記）
3. 担当チャットを指定（scope ラベルで示唆）
4. ユーザーに「Issue #N を〇〇チャットに渡してください」と伝える

## GitHub ラベル体系

| ラベル | 意味 | 担当 |
|---|---|---|
| `scope:mobile-only` | @media CSS + スマホ専用HTMLのみ | mobileチャット |
| `scope:shared-ui` | 共有JS/HTML | PCチャット |
| `scope:backend` | サーバー/DB | PCチャット or 機能chat |
| `scope:feature-projects` | 案件機能 | projectsチャット |
| `scope:feature-clients` | クライアント機能 | clientsチャット |
| `scope:feature-teams` | チーム機能 | teamsチャット |
| `scope:feature-creatives` | クリエイティブ機能 | creativesチャット |
| `scope:feature-invoices` | 請求機能 | invoicesチャット |
| `type:bug` | バグ修正 | 発見者→担当 |
| `type:feature` | 新機能 | ユーザー判断 |
| `type:improvement` | 既存改善 | ユーザー判断 |
| `type:refactor` | リファクタ | 担当chat |
| `needs-spec` | 仕様未確定（議論が必要） | ユーザー |
| `needs-review` | レビュー待ち | 関係chat |
| `blocked` | 他Issueに依存 | - |

## ブランチ命名規約
```
claude/mobile-<短い説明>    = mobileチャット作業用
claude/pc-<短い説明>        = PCチャット作業用
claude/shared-<短い説明>    = 両方に影響（両chatレビュー必須）
claude/feat-<機能>-<説明>  = 機能別chat作業用（例: claude/feat-projects-regulation）
```

## PR ルール
- **mainへの直pushは禁止**（ブランチ保護設定を推奨）
- すべて PR 経由でマージ
- **Squash and merge** を標準とする（履歴がキレイになる）
- PR テンプレート（`.github/pull_request_template.md`）に従って記述
- **影響範囲（mobile/PC/両方）を必ず記載**
- 両方に影響する PR は関連chatのレビューを受ける

### PR タイトルの先頭に `#番号` を付ける（必須）
- `gh pr create` 直後に返ってきた PR 番号を使い、**必ず** `gh pr edit <N> --title "#<N> <元タイトル>"` でタイトル先頭に番号を追記する
- 例: `#345 feat(projects): ファイル名テンプレのカスタムトークン key を自動採番化（UX改善）`
- 理由: Railway のデプロイ一覧 / Slack 等でタイトルが長いと末尾の `(#N)` が truncate されて PR 特定不能になる。先頭にあれば必ず見える
- squash merge 時に GitHub が末尾にも `(#N)` を再付与するが、重複は許容（先頭が見えることが優先）
- サブエージェント（projects-worker / clients-worker / teams-worker / creatives-worker / invoices-worker など）も例外なく従うこと
- **CI セーフティネット**: `.github/workflows/pr-title-prefix.yml` が `pull_request: opened/reopened/edited` で発火し、先頭に `#<PR番号>` が無ければ自動で付与する（取りこぼし防止）。ただしこれは保険であり、エージェントは自力で `gh pr edit --title` するのが原則

### 自動マージ（auto-merge ラベル）
- PR に `auto-merge` ラベルを付与すると、CI 通過後に **自動で squash merge + ブランチ削除** されます（`.github/workflows/auto-merge.yml`）
- 仕組み: GitHub の Auto-merge 機能（`gh pr merge --squash --auto --delete-branch`）を有効化するだけで、即マージではない（CI が通るまで待つ）
- ブランチ保護でCI通過必須にしている場合、CIが通った瞬間にマージされる
- 解除したいときは `auto-merge` ラベルを外す、または `gh pr merge <PR> --disable-auto` で解除

### Verup情報 — ユーザー向け改訂履歴の自動掲載
- PR本文の `## 🆙 Verup情報` セクションを記入すると、マージ時に自動で一覧に載る（テンプレに含まれている）
- **載せる／載せないの線引き（2026-09-17 さとるさん決定）**: 「必要な情報だけ見せる」が方針。書くことが無ければ出さなくてよい。**PR を出す前に必ず下の基準で判定し、書く／セクション削除 のどちらかを明示的に選ぶ**（書き忘れは NG。無いときは削除か `skip-verup` ラベル）
  - **書く（必須）** — 次のどれかに当てはまる PR
    1. **誰かが困っていたことが解決した**: 不具合報告（Bug-Report-Id 付き）・Slack／つぶやきでの困りごと・「〇〇できない」への対応。報告者が分かれば `報告者:` を入れる
    2. **みんなに有益な新機能・改善**: 新しいボタン・画面・表示・通知が増えた、操作が楽になった、見え方が変わった
    3. **知らないと迷う・損する変更**: 仕様・運用ルール・入力方法・権限の出し分けが変わった（例: Google 以外のメールが登録できなくなった）
  - **書かない（セクション削除 or `skip-verup`）** — 使う人の画面・操作が何も変わらない PR
    - リファクタ／内部整理／依存更新／CI・ワークフロー／ログ・監視・エラー通知の改善／体感差の小さい性能改善
    - migration 単体 PR、`docs/design/` の ADR、ガイド文言だけの修正
    - **分割 PR の前段**（migration → API → UI の Stage 1・2）。機能が使えるようになる**最後の PR に 1 件だけ**書く（分割の都合で 3 件並べない）
  - **迷ったら**: 「これを知らないメンバーが、明日困るか／得するか」で判断。Yes なら書く
  - **書き方**: 使う人の言葉で「何ができるようになったか」「何が直ったか」を 1〜2 行。技術用語（テーブル名・ライブラリ名・API 名）は書かない。`便利なシーン` は「こういう時に」が思い浮かぶなら入れる
- `main` にマージされた瞬間に `.github/workflows/version-log-from-merged-pr.yml` が走り、Supabase の `version_logs` に INSERT される。**ヘッダーの🆙アイコン → Verup情報 一覧** で誰でも見える状態になる
- 必須フィールド: `画面 / 機能 / 修正`（空欄だと自動登録されない）
- 任意: `変更前 / 変更後 / 便利なシーン / 種別 / 重要度 / 対象ロール / タグ / バージョン / 報告者`
- **`報告者:` 欄の運用**: 指示の冒頭などに「報告者：◯◯」と**明示された時だけ**記入する。指定が無ければ空欄でよい（≠ハル本人と推測して埋めない）。値は `users.nickname` か `users.full_name`（スペース有無どちらも可）と完全一致する文字列のみ — 略称・愛称・苗字だけは silent に null になる。後追いで紐付けたい場合は Verup情報モーダルの「編集」から admin が手動でセット可能
- **掲載しない PR** はセクションごと丸ごと削除するか、`skip-verup` ラベルを付与する（`gh pr create --body` で独自本文を渡すとテンプレは使われない＝セクションが自然に落ちるので、「書く」判定の PR は本文に自分で入れること）
- **書き方の指針**: ユーザー目線で書く。「リファクタしました」ではなく「クリック1回で〇〇できるようになった」のように、何が便利になったかを書く
- サブエージェント（projects-worker / clients-worker / teams-worker / creatives-worker / invoices-worker 等）も例外なく Verup情報セクションを記入すること

### ガイド（マニュアル）の同期更新 — public/guide-*.html（必須）
新メンバー向けガイド集（`public/guide.html` ＋ `public/guide-*.html`）は**システムの操作手順を説明する公式マニュアル**。バグ報告 9949215e の恒久対応として、以下を全チャット・全サブエージェント共通ルールとする:
- **ユーザーが操作する UI フロー（画面遷移・ボタン名・ステータス名・タブ名・権限による出し分け）を変更する PR は、該当ガイドページも同 PR で更新する**
- 対応関係の見つけ方: `grep -l "<変えたボタン名やステータス名>" public/guide-*.html` で該当ガイドを特定
- ガイドに書いていない新機能を追加した場合: 大きな機能（新タブ・新フロー）ならガイドページ追加 or 既存ガイドにセクション追記。微修正はガイド更新不要
- ガイドのトーン＆マナーの正は `public/guide-member-register.html`（です・ます調／flow-row図解／wanpoint／trouble欄）。**コードで確認できない手順を書くのは禁止**
- 内部リファクタ・パフォーマンス改善・DB のみの変更はガイド更新不要

### DB migration を含む PR（必読）
- `migrations/**` または `supabase_schema.sql` を変更する PR は、CI が **`needs-db-migration` ラベルを自動付与** します（`.github/workflows/migration-reminder.yml`）
- このラベルが付いている PR は、**本番Supabaseで適用 → `db-migration-applied` ラベルを手動付与** して初めて `migration-applied` チェックが pass します
- `auto-merge` を併用しても、`db-migration-applied` が無い限り auto-merge は止まります（安全装置）
- 適用手順・全体像: [`docs/db-migration-workflow.md`](docs/db-migration-workflow.md)
- **新しいテーブルを作る migration には、同じファイルで必ず `ALTER TABLE <table> ENABLE ROW LEVEL SECURITY;` を書く**（ADR 048）。アプリは service_role キーだけで DB にアクセスするので anon 向けポリシーは不要。RLS を書き忘れると Supabase Security Advisor の `rls_disabled_in_public` が再発し、anon キー保持者（＝全メンバー）がそのテーブルを PostgREST から直接読み書きできてしまう

## マージ手順（旧・参考）
```bash
# 全エージェント完了後、PR経由でマージするのが原則
# 緊急時のローカルマージ手順（非推奨）:
git merge feature/creatives
git merge feature/projects
git merge feature/teams
```

## 新しい機能単位を追加するとき
```bash
git worktree add ../haruka-{機能名} -b feature/{機能名}
```
→ 新フォルダに CLAUDE.md を作成して担当機能を明記する

## リリース・デプロイ
- Railway が `main` ブランチを自動デプロイ
- PR マージ = 本番デプロイ（数分後に反映）
- 本番反映前に確認したい場合は Railway PR Preview を有効化
