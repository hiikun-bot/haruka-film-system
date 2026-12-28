-- 既存案件の「基本情報の修正」＋「クリエイティブ 0 件の案件の削除」権限（project.edit_basic）を新設し、director に開放
--
-- 目的:
--   - director は #1093 で案件の「新規追加のみ」（project.create）ができるようになったが、
--     追加した後に P/D の入れ忘れや二重登録に気づいても、自分では直せず消せなかった
--     （バグ報告「案件について編集できるようにして欲しい」）
--   - project.create_edit を director に開くと、請求タイミング・成果物グループの支払単価・D費・
--     分割請求・固定費目・商材/訴求軸/チェックリスト/工程表まで開いてしまうため、
--     お金に関わらない「基本情報の修正」だけを切り出した限定キーを新設する
--     （#1054 project.notification_edit / #1093 project.create と同じ切り出しパターン）
--
-- 新 permission_key: project.edit_basic
--   - PUT /api/haruka/projects/:id を requireAnyPermission('project.create_edit','project.edit_basic') に変更。
--     create_edit を持たない場合は billing_timing（請求タイミング）と is_hidden（非表示）を受け取っても反映しない
--   - DELETE /api/haruka/projects/:id を requireAnyPermission('project.delete','project.edit_basic') に変更。
--     project.delete を持たない場合は、クリエイティブが 0 件の案件だけ削除できる（請求書つきは従来どおり誰でも不可）
--   - フロント: 案件行の「編集」ボタンを canEditProjectBasic() で表示。create_edit が無いときは
--     商材・訴求軸・チェックリスト・工程表タブを隠し、請求タイミングを触れなくする
--
-- ADR 003（roles-as-master-data）/ ADR 015（VIEW AS チェックリスト）準拠。
-- この SQL を流すまでは誰の権限も増えない（キーが無ければ false 扱い）。

INSERT INTO role_permissions (role, permission_key, allowed) VALUES
  ('admin',             'project.edit_basic', true),
  ('secretary',         'project.edit_basic', true),
  ('producer',          'project.edit_basic', true),
  ('producer_director', 'project.edit_basic', true),
  ('director',          'project.edit_basic', true),
  ('editor',            'project.edit_basic', false),
  ('designer',          'project.edit_basic', false),
  ('external_director', 'project.edit_basic', false)
ON CONFLICT (role, permission_key) DO UPDATE SET allowed = EXCLUDED.allowed;

-- role_id の dual-write（ADR 003）: roles マスタに存在するロールへ role_id を補完
UPDATE role_permissions rp
SET role_id = r.id
FROM roles r
WHERE rp.permission_key = 'project.edit_basic'
  AND rp.role_id IS NULL
  AND r.code = rp.role;
