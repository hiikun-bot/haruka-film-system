-- ADR 066: 案件の作成者本人による編集・削除（バグ報告 3e48fcea・ふうこさん）
--
-- 背景:
--   project.create（新規作成だけの権限・director 既定）で案件を作った人は、
--   保存した直後から自分の案件を直せない・消せない（P・D の入れ忘れ、二重登録の取り消しができない）。
--
-- 変更:
--   projects.created_by（作った人）を追加する。アプリは POST /projects で req.user.id を入れ、
--   PUT / DELETE /projects/:id は「project.create_edit（削除は project.delete）を持つ」か
--   「project.create を持ち、かつ自分が作った案件」なら通す。
--   削除は作成者の場合、クリエイティブが 0 件の案件だけ。
--
-- 既存の案件は作成者が分からないため NULL のまま（従来どおり create_edit / delete 保持者だけが直せる）。
-- 列が無い環境でもアプリは従来の動きで落ちない（insert はフォールバック、判定は 403 のまま）。

ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS created_by UUID REFERENCES users(id) ON DELETE SET NULL;

COMMENT ON COLUMN projects.created_by IS '案件を作成したユーザー（ADR 066）。作成者本人は自分の案件を編集・削除できる。NULL=列追加前の案件';
