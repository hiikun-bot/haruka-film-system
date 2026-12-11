# 066. 案件の作成者本人は、自分の作った案件を編集・削除できる

- Status: Accepted
- Date: 2026-12-12
- 関連: [015 VIEW AS 開発チェックリスト](015-view-as-development-checklist.md) / [037 単価の承認](../../../migrations/2026-09-03_line_pricing_approval.sql) / migration `2026-08-26_project_create_permission.sql`

## Context

2026-08-26 に `project.create`（案件・クライアントの新規作成だけ）を director に開放した。
編集（`project.create_edit`）と削除（`project.delete`）は従来どおり admin・秘書・P 層だけ。

その結果、director が案件を作ると、保存した瞬間から自分の案件を直せない・消せない。
バグ報告 3e48fcea（ふうこさん・重要度 高）: 「P・D を入れ忘れたので追加したい」「二重に作った方を消したい」。
直すたびに管理者へ依頼が回り、運用が止まる。

## Decision

- `projects.created_by`（作った人）を持つ。`POST /projects` で `req.user.id` を入れる
- `PUT /projects/:id` は「`project.create_edit` を持つ」か「`project.create` を持ち、かつ `created_by` が自分」なら通す
- `DELETE /projects/:id` は「`project.delete` を持つ」か「`project.create` を持ち、かつ `created_by` が自分」なら通す。
  **作成者として消せるのはクリエイティブが 0 件の案件だけ**（作り直し・入れ間違いの取り消しのため。制作が動いた案件は管理者が消す）。
  請求書が紐づく案件は従来どおり誰も消せない
- 判定は ADR 015 に従い、権限は実効ロール（VIEW AS 反映）、作成者かどうかは実ユーザー（`req.user.id` / `currentUser.id`）で見る
- 画面: 案件一覧の「編集」、編集モーダルの「🗑️ 削除」、単価導線の単価専用モードの判定を `canEditThisProject(p)` / `canDeleteThisProject(p)` に置き換える
- 列追加前の案件は `created_by` が NULL のため対象外（従来どおり）

## Consequences

- director は自分が作った案件の P・D・期間・カテゴリなどを自分で直せる
- 他人の案件は従来どおり直せない（director 全員に `project.create_edit` を開放する案は取らない）
- 単価（成果物グループ）の承認フロー（ADR 037）は変えない。単価の行は従来どおり承認待ちになる
- `POST /projects/:id/sync-sheet` など案件まわりの他の書き込み API は対象外のまま

## Alternatives

- director に `project.create_edit` を開放する（権限設定の切り替えだけ）: 他人の案件もすべて編集できてしまうため不採用
- 作成から一定時間だけ編集できる: 入れ忘れに気づくのが翌日以降のこともあり、線引きが恣意的になるため不採用
- 管理者が代わりに直す: 現状の運用。依頼が集中するため不採用
