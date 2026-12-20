---
adr: 015
status: Accepted
date: 2026-05-10
tags: [view-as, roles, permissions, qa, dev-checklist]
related_tables: [roles, user_roles, role_permissions, permission_keys]
supersedes: null
superseded_by: null
related_adrs: [003]
---

# 015. VIEW AS（ロールプレビュー）を踏まえた開発チェックリスト

- **Status**: Accepted
- **Date**: 2026-05-10
- **Decided by**: ユーザー（hiikun.ascs@gmail.com）

## Context

最高管理者は VIEW AS（ロールプレビュー）機能で、admin / producer / director / editor / designer / secretary などの実効ロールを切り替えて UI を確認できる。
仕組みは以下のとおり：

- フロント: `previewRole` 変数 + `effectiveRole()` ヘルパー、`apiFetch()` が `X-View-As` ヘッダを自動付与
- サーバー: `auth.js#getEffectiveRole(req)` / `getEffectiveRolePrimary(req)` / `getEffectiveRoleCodes(req)` がヘッダを尊重（最高管理者のリクエストのみ）
- 認可: `requirePermission(key)` ミドルウェアが `getEffectiveRoleCodes` ベースで判定

ところが**権限・ロールに関わる新機能を追加するたびに VIEW AS で壊れる不具合が頻発**しており、開発工数のロスが大きい。再発の典型パターンは以下：

| パターン | 影響 |
|---|---|
| フロントで `currentUser.role` を直書き | UI 出し分けが VIEW AS 切替で更新されない |
| サーバーで `req.user.role` を直書き | API レスポンスがプレビュー時に切り替わらない |
| 新規 API に `requirePermission` を付け忘れ | プレビューで見えるが実際の権限制御が効いていない |
| 新しい `permission_key` を `permission_keys` マスタに登録し忘れ | 権限管理画面に出てこず admin が ON/OFF できない |
| 生 `fetch()` を使う | `X-View-As` ヘッダが送られず VIEW AS が無効化される |
| VIEW AS で動作確認しないまま PR | 本番で発覚 |

## Decision

**ロール・権限・認可・UI 出し分けに関わる実装を行うときは、PR 提出前に必ず本ドキュメントのチェックリストをすべて通す。**

例外なし。サブエージェント（projects-worker / clients-worker / teams-worker / creatives-worker / invoices-worker など）も同じく従うこと。

## チェックリスト

### A. フロントエンド（`public/haruka.html` 等）

- [ ] **UI 出し分け条件は `effectiveRole()` または `hasPermission(key)` を使う**
  - `currentUser.role` / `currentUser?.role` の**直書きは禁止**
  - 例外: 「実ユーザー判定が必須」な箇所のみ直書き可（`isSuperAdmin()` の中、自己編集判定 `currentUser.id === xxx` 等）。例外箇所には**理由を1行コメント**で残す
- [ ] **API 呼び出しは `apiFetch()` 経由**
  - 生 `fetch()` だと `X-View-As` ヘッダが付かない
- [ ] **新ボタン / 新メニュー / 新タブを追加したら、各ロールでの可視性を VIEW AS で確認**

### B. サーバーサイド（`routes/**`, `auth.js`, `utils/**`）

- [ ] **権限制御が必要な API ルートには `requirePermission(key)` を必ず付ける**
  - `requireAuth` のみで通している API は「ログインさえしていれば誰でも叩ける」ことを意味する。意図したものか必ず確認
- [ ] **ロール判定が必要な処理は `await getEffectiveRoleCodes(req)` または `await getEffectiveRolePrimary(req)` を使う**
  - `req.user.role` の**直書きは禁止**（VIEW AS が効かない＋ user_roles 多重ロール対応もできない）
- [ ] **新しい `permission_key` を使う場合は `permission_keys` マスタに登録**（migration / seed で）
  - 登録しないと権限管理画面に出てこず、admin が ON/OFF できない
- [ ] **API レスポンスが「ロールごとに見える列を絞る」場合、その絞り込みも実効ロールで判定**

### C. DB / Migration

- [ ] 新 `permission_key` を導入する場合は migration に INSERT を含める
- [ ] 既存 `role_permissions` の seed を変更する場合、`role_id` と `role TEXT` の dual-write 期間を考慮（ADR 003）

### D. 動作確認（PR 提出前）

- [ ] 最高管理者アカウントでログインし、VIEW AS スイッチャーで以下のロールを順に切り替えて動作確認
  - admin / producer_director / producer / director / editor / designer / secretary
  - 該当機能を触らないロールはスキップして良いが、**最低でも 3 ロール以上**は確認
- [ ] 確認結果を **PR 本文の Test plan に記載**（どのロールで何を見たか）
- [ ] サーバー側の API は curl などで `X-View-As: <role>` ヘッダを付けて実効レスポンスが切り替わることを確認（管理者セッション cookie 必須）

### E. サブエージェントへの委譲時

- [ ] worker 系サブエージェント（projects-worker / clients-worker など）に権限関連を依頼する指示テンプレに、本 ADR 015 へのリンクを必ず添付
- [ ] 「VIEW AS で全ロール動作確認すること」を**指示文に明記**

## 良い実装例

```js
// ✅ Good: フロントで effectiveRole() を使う
if (effectiveRole() === 'admin') { ... }

// ✅ Good: hasPermission() で権限ベースに判定
if (hasPermission('projects.edit')) { ... }

// ✅ Good: API 呼び出しは apiFetch
const res = await apiFetch('/api/projects');

// ✅ Good: サーバーで requirePermission
app.post('/api/projects', requirePermission('projects.create'), async (req, res) => { ... });

// ✅ Good: 実効ロールコードで判定
const codes = await getEffectiveRoleCodes(req);
if (codes.includes('admin')) { ... }
```

## 悪い実装例

```js
// ❌ Bad: currentUser.role 直書き（VIEW AS で切り替わらない）
if (currentUser.role === 'admin') { ... }

// ❌ Bad: 生 fetch（X-View-As ヘッダが付かない）
const res = await fetch('/api/projects');

// ❌ Bad: requirePermission 無し（ログインユーザー全員が叩ける）
app.post('/api/projects', requireAuth, async (req, res) => { ... });

// ❌ Bad: req.user.role 直書き（VIEW AS が効かない）
if (req.user.role === 'admin') { ... }
```

## Consequences

- 権限が絡む実装の手戻りが減る（最大の目的）
- VIEW AS 切り替え時の不具合がほぼなくなる
- 副次的に: `currentUser.role` / `req.user.role` の直書きが減ることで、ADR 003 の user_roles 多重ロール対応にも自然と乗っていく
- 副次的に: `permission_keys` 登録漏れが減ることで、admin が権限を後から微調整できる範囲が広がる

トレードオフ:
- PR 提出前の動作確認工数が少し増える（VIEW AS で 3 ロール以上を回す）
- → ただし不具合発覚 → 修正 PR → 再デプロイのコストよりは確実に小さい

## Alternatives

1. **ESLint ルールで `currentUser.role` / `req.user.role` 直書きを警告**
   - 将来追加候補。ただし正当な例外（`isSuperAdmin()` 内など）があるため、まずは手順ルール化を優先
2. **E2E テストで全ロール検証を自動化**
   - 工数大。本ルールが浸透した後の段階で検討
3. **CI で `permission_keys` の登録漏れを検知（grep ベースの簡易チェック）**
   - 検討余地あり。優先度は中

## 参考

- [auth.js#getEffectiveRole](../../../auth.js)
- [utils/roles.js](../../../utils/roles.js)
- [public/haruka.html#effectiveRole](../../../public/haruka.html) （`function effectiveRole()` で grep）
- [ADR 003: ロールはマスタテーブルで管理する](003-roles-as-master-data.md)

## 追補 2026-12-20: VIEW AS で受け付ける役割は roles マスタに合わせる

- 画面の VIEW AS の一覧は roles マスタから作る（`renderRolePreviewPopover`）。一方サーバーは基本の 7 つ（admin / secretary / producer / producer_director / director / editor / designer）しか受け付けず、
  サブディレクター・サブプロデューサー・外部ディレクターを選ぶと「画面は切り替わるのに、API は管理者のまま返す」ずれがあった（PR #1420 の本番確認で判明）。
- 受け付けるかどうかは `utils/roles.js#isValidPreviewRole` に一本化した。基本の 7 つ、または roles マスタにある（廃止していない）役割を受け付ける。
  - 非同期の `getEffectiveRoleCodes` は、基本の 7 つ以外のときマスタを読んでから判定する。
  - 同期の `getEffectiveRole` は読み込み済みのマスタを見る。まだ読んでいなければ実ロールのまま返し、読み込みを始めておく（画面は開いた時点で roles マスタを取りにいくので、ふつうは読み込み済み）。
- 尊重するのは今までどおり最高管理者のリクエストだけ。受け付ける役割が増えても、権限が上がることはない。
- D の確認で回す役割は、該当機能に関係があればこの 3 つも含める。

## 追補 2026-12-20（2）: 権限の確認が抜けていたルートを塞いだ

PR #1420（単価の出し分け）の調査で、B の「権限制御が必要な API ルートには確認を必ず付ける」が抜けているルートが見つかった。ルーター全体に `requireAuth` が掛かっているので、個別の確認が無いルートは「ログインしていれば誰でも」になる。

| ルート | 以前 | いま |
|---|---|---|
| `POST /creatives/:id/special-payable`（特例請求可能フラグ） | 確認なし。承認者は body の `approved_by` をそのまま記録 | `requireRole('admin')`。承認者は `req.user.id` で記録 |
| `GET /item-name-master`（品目マスター） | 既定単価（`default_unit_price`）を全員に返す | `project.client_price`・`master.page`・`project.create_edit` のどれかを持つ人にだけ返す。ほかの人には既定単価だけ外す（キャッシュから取り出したあとで外す） |
| `POST /creatives/:id/upload`・`upload-session/init`・`upload-session/complete`・`DELETE /creatives/:cid/files/:fid` | 確認なし（担当外のクリエイティブにもファイルを足す・取り消すができた） | `requireCreativeFileWrite`（`loadCreativePermContext` → `judgeCreativeEdit`。クリエイティブの編集と同じ判定） |
| `POST /creative-files/:fid/link-premiere`（Premiere の紐づけ） | 確認なし（どのファイルの行でも書き換えられた） | ファイルからクリエイティブを引いて、同じ判定（`checkCreativeFileWrite`） |

- アップロードの判定を編集と同じにしたのは、画面がすでに同じ判定の結果（`perm.can_edit`）を受け取っていて、欄の出し分けとサーバーの判定を 1 つの決まりで説明できるため。窓口担当（`projects.liaison_user_id`）の特別扱いは入れていない。
- 入れる前に本番で確かめた: 一覧に出ている 175 件のクリエイティブで直近 60 日にアップロードされた 319 本は、すべて新しい判定でも通る（担当本人 313・`project.create_edit` を持つ人 6・断られるもの 0）。
- 既定単価を「品目マスターを書き換えられる人」にも返すのは、隠すと編集欄が空のまま保存されて単価が消えるため（書ける人に隠しても守れるものが無い）。
- 新しいルートを足すときは、`router.<method>(path, async (req, res) => …)` のようにミドルウェア無しで書いていないかを見る。読むだけのルートでも、金額・個人の情報・ほかの人の持ち物が返るなら確認が要る。

## 追補 2026-12-20（3）: VIEW AS の切り替えで、クリエイティブの一覧と詳細を取り直す

- クリエイティブの一覧（`allCreatives`）と詳細（`_cdFetchPayload` のキャッシュ・3 分）は、取ったときの役割の中身（`perm`＝編集・担当変更・削除・アップロードの可否、単価の項目）を持っている。
  `setPreviewRole` は一覧を描き直すだけで取り直していなかったので、切り替え前の役割の `perm` が残り、「サーバーは 403 で断るのに、画面にはアップロード欄が出たまま」になった（PR #1423 の本番確認で判明）。
- `setPreviewRole` の最後で、詳細のキャッシュを全部捨て（`_cdInvalidateCache()`）、一覧を取り直す（`loadCreatives()`）ようにした。ふだんの利用者は役割が途中で変わらないので影響は無い（VIEW AS だけの問題）。
- A の補足: サーバーが返した「この人にできること」（`perm` など）を画面で持ち回るときは、`setPreviewRole` で捨てる・取り直す対象に入れる。
