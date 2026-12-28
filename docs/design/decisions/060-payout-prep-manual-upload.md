# 060. 月末の支払い準備（GMOあおぞら 一括振込 CSV の手アップロード経路）

- **Status**: Accepted（Stage 1・2・3 の PR まで。Stage 3 は Stage 2 の migration 適用後にマージ）
- **Date**: 2026-11-30
- **Decided by**: さとるさん依頼（月末のメンバー支払いの手作業を振込管理の画面でできるように）／ADR 054 の休眠中の代替経路

## Context

管理者は毎月、GMOあおぞらネット銀行の法人口座の「一括振込（WEBアップロード）」でメンバーに報酬を払っている。
ADR 054（あおぞら銀行 API 総合振込）は全 PR マージ済みだが本番は休眠（`ENABLE_AOZORA_TRANSFER` 未設定・銀行 API 審査待ち）で、
それまでの月末作業は次の手作業だった。

1. 承認済みの請求書を見て、振込管理（`payout_records`）でまだ払っていない人・月を拾い、同じ人の複数請求書や過去月の出し忘れを電卓で合算する
2. GMO 指定形式の CSV（`銀行4桁,支店3桁,種別1,口座7桁,受取人カナ(半角),金額,,,`・Shift_JIS・CRLF・ヘッダーなし）を手で作る（1 人 1 ファイルで作ることもある）
3. 取り込みで弾かれて初めて口座の不備（銀行・支店コード NULL など）に気づく
4. 屋号つき口座の受取人名（「屋号カナ＋氏名カナ」）を毎回手で直す（`users.account_holder_kana` が「屋号（漢字）＋氏名カナ」のまま）
5. 請求書の無い外部の支払先（外注・月 1〜2 件）は HFS の外で管理
6. 振込を予約した日に、着金予定日で `payout_records` を paid にし、受付番号をメモし、源泉徴収台帳用の `ledger_snapshot` を付ける
   （2026-11-30 に 11 月作業分 18 件を `paid_at=2026-12-30` で登録済み）。既存の「振込済みにする」は本人へ「振り込みました」を自動送信するため、着金前に押せなかった

## Decision

### 1. 置き場とAPI

- 振込管理（`#page-payout`）ヘッダーの「🏦 月末の支払い準備」→ モーダル `modal-payout-prep`（`public/js/payout-prep.js`）
- API は `routes/payout-prep.js`（`/api/haruka/admin/payout-prep/*`・harukaRouter より前に mount）。
  権限は ADR 054 / 源泉徴収台帳と同じ `requireAuth` ＋ `requirePermission('payout.page')`（実効ロール・VIEW AS 追従）＋ `requireSuperAdmin`（X-View-As で昇格しない）。
  画面のボタンも `hasPermission('payout.page')` で出し分ける（ADR 015）
- 純関数は `utils/payout-prep.js`（jest）、DB 読み出しは `utils/payout-prep-source.js`（まとめて読む・N+1 なし・ID を大量に `.in()` へ渡さない）

| メソッド | パス | 内容 |
|---|---|---|
| GET | `/unpaid?lookback=6` | 承認済みのメンバー請求書 × `payout_records`（paid）→ 未払い分を人ごとに合算。口座の不備・警告つき。口座番号は下 4 桁 |
| POST | `/csv` | 選択（`selections`）→ 全員 1 ファイルの CSV |
| POST | `/csv-zip` | 選択 → 1 人 1 ファイルの CSV を ZIP 1 つに |
| POST | `/mark-paid` | 選択＋着金日＋受付番号＋確認した件数・合計 → `payout_records` に記録（連絡は送らない） |
| GET | `/notify-queue` | 支払い済み・「振り込みました」未送信（直近 40 日）を人ごとに |
| POST | `/notify` | 着金日が来ている人にだけ 1 人 1 通で送る |

選択は POST の本文で送り、URL のクエリに個人・口座の情報を載せない。金額・口座は毎回サーバーが請求書と `users` から組み立て、画面から金額を受け取らない（ADR 054 §1-5 と同じ）。ログに口座番号・金額の明細を出さない。

### 2. 未払い分の決め方

- 対象は `status='approved'` のメンバー請求書（`onlyMemberInvoices`）。`submitted` だけの月は対象外で件数だけ知らせる。承認済みと承認待ちが同じ月に混ざるときは警告（払うとその月は paid になるため）
- 突き合わせの単位は `payout_records` と同じ user × 年 × 月。paid の月は出さない
- 振込額は請求書ごとに ADR 054 の `invoicePayout`（新方式 exclusive は `payout_amount`＝差引・立替経費込み、旧方式 inclusive は `payout_amount` が NULL なので `total_amount`）。同じ月の複数請求書・複数月は 1 人 1 行に合算し、内訳を月ごとに出す（月単位で外せる）
- 対象期間は直近 6 か月（3 / 6 / 12 を選べる・最大 24）
- ADR 054 の総合振込を依頼中・完了の user × 月（`payout_transfer_batches` / `items`）は対象外（二重振込防止）。テーブルが無い環境は無視
- 人をまたいだ二重請求の疑い（#1306 `GET /admin/payouts/cross-duplicates`）は直近 3 か月ぶんの件数だけ知らせる（止めない）。過払いの調整行（#1307）は請求書の合計に入っているのでそのまま反映される

### 3. CSV（GMO 一括振込・WEBアップロード）

- 1 行 = `銀行4桁,支店3桁,種別1,口座7桁,受取人カナ(半角),金額,,,`、Shift_JIS、CRLF、ヘッダーなし
- 口座の変換・検証は ADR 054 の `utils/zengin-format.js` の `buildBeneficiary` / `normalizeBeneficiaryName` をそのまま使う（前ゼロ・半角カナ化・許容文字・30 文字）
- Shift_JIS 化は CSV に出る文字が ASCII と半角カナだけ（すべて 1 バイト）なので自前の変換（依存を増やさない）。それ以外の文字が来たら作らない
- 全員 1 ファイル（`/csv`）と 1 人 1 ファイル（`/csv-zip`・ZIP 1 つ）の両方

### 4. 口座の不備を先に知らせる

- 銀行・支店コード・科目・口座番号・名義の不備は行を赤くし「⛔ CSV に入れられません」。選べず、サーバーも 409 で CSV を作らない
- 口座変更から 7 日以内（ADR 054 §1-4 と同じ基準）は払えるが既定では選ばない（手アップロード経路では止めずに強く知らせる）
- 名義に漢字などが混ざっていて除いた場合（屋号つき口座の典型）は「屋号カナ＋氏名カナでないと銀行が受け付けない」と警告

### 5. 支払い記録（記録と連絡を分ける）

- 実運用は「振込を予約した日に、着金予定日で paid を付ける」。そのため記録（`/mark-paid`）と本人への連絡（`/notify`）を別の操作にした
- `/mark-paid` が付ける値: `status='paid'`・`paid_at`＝着金日の 0:00 JST・`paid_via='manual'`・`memo`＝受付番号（既存メモに追記）・`ledger_snapshot`（ADR 054 の `buildLedgerSnapshot`。複数請求書なら `invoice_id` は先頭 1 件・`invoice_count` に枚数・金額は合算・立替経費は `expense_amount`）。行が無い月は insert（`invoice_amount` も入れる）
- 既に paid の行は上書きしない（`.neq('status','paid')`）。同時に行が作られた（23505）ときは作られた行を未払いのときだけ更新
- 画面で確認した件数・合計とサーバーが今組み立てた内容が違えば 409（確認後に請求書が変わった場合に止める）
- 着金日は土日・祝日（`lib/japanese-holidays`）・12/31〜1/3 を弾く。45 日より先・92 日より前も弾く。祝日表に無い年は土日だけ確かめ、画面で知らせる。画面の既定値は空（今日のまま記録する事故を防ぐ）
- `ledger_snapshot` / `paid_via` 列が無い環境（ADR 054 の migration 未適用）は列を外して記録する
- `/notify` は着金日が今日（JST）以前の人だけ送る。1 人 1 通（複数月は「9月分・10月分をあわせて」）。先に `message_sent_at` を条件付き更新で確保してから送り、失敗したら戻す（二度押しで 2 通届かない）。振込管理の一覧から「送信なし」で消し込んだ人もここで送れる

### 6. ADR 054 から流用したもの（二重の仕組みを作らない）

| 流用したもの | 使い方 |
|---|---|
| `utils/zengin-format.js`（`buildBeneficiary` / `normalizeBeneficiaryName` / `maskAccountNumber` / `accountTypeLabel`） | 受取人の口座の変換・検証・下 4 桁表示 |
| `utils/bank-transfer-plan.js`（`invoicePayout` / `buildLedgerSnapshot` / `displayNameOf` / `BANK_INFO_GUARD_DAYS` / `BLOCKING_BATCH_STATUSES` / `REUSABLE_ITEM_STATUSES`） | 振込額・台帳スナップショット・表示名・口座変更ガード・依頼中の判定 |
| `payout_transfer_batches` / `payout_transfer_items` | 総合振込を依頼中・完了の月を除外 |
| `payout_records.paid_via` / `ledger_snapshot` | 手動振込として記録し、源泉徴収台帳（`utils/withholding-ledger*.js`）がそのまま読める |
| 権限（`payout.page` ＋ `requireSuperAdmin`） | 源泉徴収台帳と同じ |

流用しないもの: 銀行 API の接続・依頼・照会（`aozora-api.js` / `bank-transfer.js` / poller）、`payout.transfer` 権限、再認証。手アップロード経路は銀行の画面での承認が最後の歯止めなので、HFS からは送金しない。
API が有効になったら、同じ未払い一覧から ADR 054 の総合振込に渡す形に寄せる（Stage 4・未着手）。

### 7. 段階

| Stage | 内容 | DB |
|---|---|---|
| 1 | §1〜§5（未払い一覧・CSV・口座の不備・支払い記録・連絡） | なし |
| 2 | migration だけ: `users.transfer_holder_kana`（振込用カナ名義）＋ 外部の支払先 `external_payees` ／ 支払予定 `external_payments`（RLS 必須・冪等） | あり（`needs-db-migration`） |
| 3 | コード: 振込用カナ名義の入力（メンバー編集）と CSV での優先（`beneficiaryOf` は Stage 1 で対応済み・列の select は列が無くても落ちない）・外部の支払先と支払予定の登録と一覧への合流 | Stage 2 適用後 |

Stage 2・3 の詳細は追補として本 ADR に書く。

## Consequences

- 月末の合算・CSV 作成・口座の不備の発見・記録が画面で完結する。着金前に「振り込みました」が誤送信されない
- 振込の実行は引き続き銀行の画面（HFS は送金しない）。CSV の件数・合計は画面と銀行の取り込み結果で目視確認する
- 外部の支払先（請求書の無い人）は Stage 3 まで従来どおり HFS の外
- 祝日表（`lib/japanese-holidays.js`）は 2026・2027 年のみ。2028 年以降は土日・年末年始だけ確かめる（画面で知らせる）

## Alternatives considered

- **既存の「振込済みにする」に「送信なし」を足すだけ**: 1 人ずつの操作のままで合算・CSV・台帳スナップショットが解決しない
- **ADR 054 の総合振込データ（`payout_transfer_batches`）に手アップロード分も記録する**: 銀行 API の受付番号・状態遷移を前提にした表で、手アップロードの「予約済み」を表す状態が無い。`payout_records` に直接記録すれば源泉徴収台帳がそのまま読める
- **Shift_JIS 変換に iconv-lite を直接使う**: CSV に出る文字は 1 バイト文字だけなので自前の変換で足りる（想定外の文字は止める方が安全）
- **1 人 1 ファイルをブラウザで複数ダウンロード**: ブラウザの確認ダイアログが出て取りこぼしやすい → ZIP 1 つ

## 追補 2026-11-30: Stage 2・3（振込用カナ名義・外部の支払先）

### Stage 2（migration のみ）— `migrations/2026-11-30_payout_prep_transfer_kana_external_payees.sql`

- `users.transfer_holder_kana TEXT`: 振込用の受取人名。口座名義（`account_holder_kana`）は本人が契約ウィザードで入れた値のまま残し、上書きしない。
  既存の `users` の口座変更トリガー（ADR 054 の 7 日ガード）には入れない（管理者だけが入れる値のため。入れると設定直後の 7 日間、既定で選ばれなくなる）
- `external_payees`: 外部の支払先（名前・個人/事業者・連絡先・メモ・口座（任意）・`is_active`）。口座列はメンバーと同じ名前・形式。
  保護もメンバー口座と同じ: RLS 有効・ポリシーなし（service_role のみ）／API は管理者のみ・口座番号は下 4 桁で返す（全桁は CSV の中身だけ）／
  口座列が変わったら `bank_info_updated_at` をトリガーで更新（7 日以内は警告）
- `external_payments`: 支払予定（支払先・何月分・内容・金額・支払期限・請求書の有無 `none/received/not_needed`・`unpaid/paid/cancelled`・着金日・受付番号メモ）。
  削除はせず `cancelled` にする（支払先は `ON DELETE RESTRICT`）

### Stage 3（コード）

- 振込用カナ名義: 未払い一覧の口座欄の「✏️ 振込用名義を入れる／直す」→ `PUT /users/:id/transfer-kana`。
  保存前に `normalizeBeneficiaryName` で検証し、使えない文字・カンマ・30 文字超は保存させない（受取人名が黙って変わるのを防ぐ）。保存するのは入力そのもの（全角でもよい）、CSV に出すときに半角化。
  あれば受取人名に優先（`beneficiaryOf`・画面に「振込用名義」バッジ）。列が無い環境は select から外して読み直し、ボタンを出さない（PUT は 503）
- 外部の支払先: モーダルの「④ 外部の支払先」で支払先・支払予定を登録。未払いの支払予定は ① の一覧に「🤝 外部の支払先（請求書なし）」として相手ごとに 1 行で並び、
  支払予定ごとにチェック（既定では選ばない）。CSV（`/csv`・`/csv-zip`）と支払い記録（`/mark-paid`）は `external_payment_ids` も受け取り、メンバーと同じファイル・同じ確認（件数・合計）で扱う。
  記録は `external_payments` を未払いのときだけ `paid`・着金日・受付番号（`payout_records` には書かない＝源泉徴収台帳・「振り込みました」の対象外）
- 口座の無い相手は CSV に入れられない（⛔）。銀行の画面で手で振り込んで「手で払った」（`PATCH /external/payments/:id` `{status:'paid', paid_date}`）で記録する
- 支払期限切れ・請求書未受領は ⚠ で知らせる（止めない）
- テーブルが無い環境は ④ に「DB の準備が済むと使えます」と出し、一覧・CSV はメンバーだけで動く
- 外部の支払先への源泉徴収（個人への報酬で必要な場合）はこの段階では扱わない（金額は振込額として入れる。必要になったら源泉徴収台帳への合流を別途判断）

## 追補 2026-12-28: 銀行の記録との照合（二重払い・誤送金の防止）

**背景**: HFS の二重払い防止は `payout_records`（HFS の記録）だけを見ていた。銀行の画面で直接払った分・記録もれは見抜けず、
月末は人が銀行の一覧と 1 件ずつ見比べていた。さとるさん指示「HARUKA FILM システムから送信するときにチェックをして、二重で払うことや誤った送信をしない仕組みをより強固に」。

**決定**: 銀行の「振込状況照会」の画面をコピーして貼り付け、サーバーが照合する。照合できないときは作らせない・記録させない（安全側に倒す）。

| いつ | 確かめること | 合わないとき |
|---|---|---|
| CSV を作る前（`/csv`・`/csv-zip`） | 同じ相手（口座番号か受取人名が同じ）への予約・振込が無いか | 下の表 |
| 銀行で実行したあと（`/mark-paid`） | 全員が 1 回ずつ・同じ金額・同じ振込日・同じ口座と名義で入っているか | 409。だれも支払い済みにしない |

| 見つかったもの | 扱い |
|---|---|
| 同じ金額（合算の内訳の 1 か月分も）の予約がある／選んだ人どうしの口座が同じ | ⛔ 作れない（理由を書いても通らない） |
| 別の金額の予約がある／62 日以内に同じ金額を払っている／口座番号と名義の片方だけ一致 | ⚠ 払ってよい理由（4 文字以上）を書けば作れる |
| それ以外 | ✅ 前回の支払いを見せる。銀行の記録に無い相手は「はじめて」と知らせる |

- 判定は `utils/payout-bank-check.js`（純関数・jest）。画面用の `POST /bank-check` と同じ関数を、CSV を作る直前にもサーバーが必ず通す
- 読めない行がある・「全 N 件」と読めた件数が違う・件数の表示が無いときは「問題なし」と言わずに止める
- 画面側: 貼り付けから 15 分で貼り直し。同じ人の CSV を 2 回作るときも貼り直し（二重の取り込みを防ぐ）。保存前に相手・金額・下 4 桁・合計を確認
- 受付日時と受付番号は、照合した明細から人ごとに自動でメモに入る
- 貼り付けた文字は保存しない・ログに出さない。結果の口座番号は下 4 桁だけ
- 送金の実行は従来どおり銀行の画面で本人が行う（HFS は送金しない）

**限界**: 会社の GMO あおぞら口座の外（個人の口座・PayPay・現金）で払った分と、貼り付けたあとに入った振込は見えない。
銀行が画面の形を変えると読めなくなり、CSV を作れなくなる（黙って通すより安全と判断）。
ADR 054 の銀行 API を有効にするときは、この照合を API の明細照会で自動化し、総合振込の依頼の前にも通す。
