# ADR 058: 提出済みメンバー請求書の自動点検と一括承認

- Status: Proposed
- Date: 2026-11-30
- Related: ADR 046（請求書エディタ・税抜＋源泉・二重請求の防止・ロック解除）, ADR 054（あおぞら総合振込・`utils/zengin-format.js`）, ADR 015（VIEW AS チェックリスト）, #1306（人をまたいだ二重請求の疑い `utils/invoice-cross-duplicate.js`）

## Context

月末締め・翌月末払いで、管理者は毎月メンバーの請求書を 1 件ずつ開いて承認している。
承認の前に見ている点（検算・源泉・二重請求・単価・領収書・口座）は手元のスクリプトや目視に頼っており、
件数が増えると「問題のない少額の請求書」の承認に時間を取られ、本当に見るべき請求書に集中できない。
また、過去の月の請求書が「提出済み」のまま残ると、振込済みかどうか・源泉徴収台帳の対象かが分かりにくくなる。

## Decision

1. **点検は純関数** `utils/invoice-review.js`（`reviewInvoice` / `reviewInvoices`）。DB に触らない。
   結果は `{ level: 'ok'|'warn'|'ng', findings: [{ code, level, message, item_id? }] }`。level は findings の最大。
   - ok … 指摘なし（一括承認の対象にできる）
   - warn … 人の目で確かめる（一括承認には入れない。個別の「承認」はできる）
   - ng … 直してもらう（一括承認はサーバーでも弾く。個別の「承認」は従来どおりできる）

   | 点検 | code | level |
   |---|---|---|
   | 明細なし | `EMPTY` | ng |
   | 新方式: 行の金額 ≠ 単価×数量 | `ITEM_AMOUNT_MISMATCH` | ng |
   | 新方式: 小計・消費税・税込・源泉・差引お振込額が明細から再計算した値と違う | `TOTAL_MISMATCH` | ng |
   | 新方式: 過払いの調整で報酬（税抜）がマイナス | `NEGATIVE_SUBTOTAL` | ng |
   | 旧方式: 明細合計 ≠ 請求額 | `LEGACY_TOTAL_MISMATCH` | warn |
   | 新方式で源泉「なし」（法人＝`business_type='corporation'` は除く） | `WITHHOLDING_OFF` | warn |
   | 新方式の月なのに旧方式で作られている | `LEGACY_TAX_MODE` | warn |
   | 同じ CR × 同じ役割が請求書内で重複 | `DUPLICATE_IN_INVOICE` | ng |
   | 同じ CR × 同じ役割が同じ発行者の別の請求書（提出済み・承認済み）にもある | `DUPLICATE_BILLED` | ng |
   | 同上、ただし相手が差し戻し・ロック解除中 | `DUPLICATE_RETURNED` | warn |
   | 人をまたいだ二重請求の疑い（#1306 の `findCrossMemberDuplicates` を流用） | `CROSS_MEMBER_DUPLICATE` | warn |
   | 過払いの調整の行 | `ADJUSTMENT_LINE` | warn |
   | HFS 外（手入力）の行 | `MANUAL_LINE` | warn |
   | 0 円の行 | `ZERO_AMOUNT` | warn |
   | 単価が参考単価（`original_unit_price`）より高い／低い | `PRICE_OVER_REFERENCE` / `PRICE_UNDER_REFERENCE` | warn |
   | 立替経費の行に領収書がない（列が無い環境では見ない） | `RECEIPT_MISSING` | warn |
   | 発行者が見つからない | `ISSUER_MISSING` | ng |
   | 口座情報が `buildBeneficiary`（`utils/zengin-format.js`）で NG | `BANK_INFO_NG` | ng |

   口座の NG 理由は文面に入力値（口座番号など）を出さない。PR #1349 の `utils/invoice-bank-warnings.js` には依存せず `buildBeneficiary` を直接使う。

2. **読み出し** は `utils/invoice-review-source.js`。クエリ数は件数によらず一定（N+1 なし）:
   提出済み請求書＋明細＋発行者を埋め込みで 1 回（1000 行ページング）／関連する CR の行を CR ID 150 件ずつ `invoices!inner` 埋め込みで状態を絞って取得／名前 1 回／承認待ちの年月 1 回。
   base64 列（`avatar_url` 等）は読まない。口座の列はサーバーの判定にだけ使い、画面には返さない。

3. **API（管理者のみ・`requireLevel('admin')`＝実効ロール。VIEW AS 中は 403）**
   - `GET /api/haruka/admin/invoices/review?year=&month=` … 提出済み（承認待ち）のメンバー請求書を点検結果つきで返す。`months`（月ごとの件数）・`stale`（過去月の残り）・`default_max_amount`（3 万円）も返す。
   - `POST /api/haruka/admin/invoices/bulk-approve` … body `{ invoices: [{ id, total_amount, updated_at? }] }`（最大 200 件）。サーバーで点検をやり直し、1 件ずつ「いま submitted」「金額（と送られていれば updated_at）が一覧のときと同じ」「点検が ok」を満たすものだけ承認する。結果は件ごと（1 件の失敗でほかを止めない）。
     **warn も一括では承認しない**（一覧を開いたあとに warn に変わったものを含む）。

4. **承認処理の共通化** `utils/invoice-approve.js` の `approveSubmittedInvoice`。個別の `POST /invoices/:id/approve` と一括承認が同じ条件付き更新（`status='submitted'` を条件に status / approved_at / approved_by / updated_at を書く）を使う。一括承認ではさらに `total_amount` 一致を更新条件に入れる。承認には従来どおり通知などの副作用は無い。

5. **画面**（請求書管理・管理者ビュー）: 一覧の上に「✅ 承認待ちの点検」パネル（`#inv-review-panel` / `loadInvoiceReviewPanel()` / `invRvRender()`）。
   バッジ（✓ 問題なし／⚠ 要確認／✕ 要修正）と理由、ok の行だけチェックできる、「税込◯円以下で ✓ 問題なしのものを選ぶ」（既定 3 万円・変更値は localStorage に覚える）、「選んだ請求書を承認」。
   金額の比較はご請求金額（税込＋立替経費）。月で絞り込み、過去月に承認待ちがあれば「◯年◯月分以前に承認待ちが◯件あります」を一番上に出す。
   「過去月」は JST のいまの月の前月（＝いま処理している対象月）より前。
   出し分けは `isTopAdmin()`（実効ロール）。VIEW AS 切替時は `setPreviewRole` から `invRvRender()` を呼んで消す。

## Consequences

- 少額で指摘のない請求書はまとめて承認でき、管理者は ⚠・✕ の請求書に集中できる。
- 点検は承認を「止める」ものではない（個別の承認は ng でもできる）。止めるのは一括承認だけ。
- DB 列・テーブル・migration は増やさない。点検結果は保存せず、開くたびに計算する。
- 二重請求の新方式の物理的な防止は ADR 046 の `invoice_billing_claims` が正。本 ADR の点検は旧方式や差し戻し中の請求書を含めた「見える化」。

## Alternatives

- 点検結果を DB に保存する … 請求書の変更のたびに古くなるため不採用。毎回計算する。
- warn も一括承認に入れる … 参考単価との差・手入力の行は人が理由を見て判断すべきなので不採用。
- ng のとき個別の承認も止める … 口座の不足などは振込の段階で直す運用もあるため、今回は止めない（必要なら追補）。
