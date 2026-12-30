-- HARUKA FILM SYSTEM — Supabase テーブル作成SQL
-- Supabase の SQL Editor で実行してください

-- ==================== users ====================
CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT UNIQUE NOT NULL,
  full_name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'editor',
  job_type TEXT,
  rank TEXT,
  team_id UUID,
  slack_dm_id TEXT,
  chatwork_dm_id TEXT,
  is_active BOOLEAN DEFAULT true,
  left_at TIMESTAMPTZ,
  left_reason TEXT,
  birthday DATE,
  weekday_hours JSONB DEFAULT '[{"from":9,"to":18}]',
  weekend_hours JSONB,
  -- ADR 017: 外部ディレクター案件用の擬似ユーザー
  is_external BOOLEAN NOT NULL DEFAULT false,
  external_company TEXT,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_users_is_external ON users(is_external) WHERE is_external = TRUE;

-- ==================== teams ====================
CREATE TABLE IF NOT EXISTS teams (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  team_code TEXT UNIQUE NOT NULL,
  team_name TEXT NOT NULL,
  team_type TEXT NOT NULL,
  director_id UUID REFERENCES users(id),
  is_active BOOLEAN DEFAULT true,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

-- usersのteam_idにFK追加
ALTER TABLE users ADD CONSTRAINT users_team_id_fkey
  FOREIGN KEY (team_id) REFERENCES teams(id) ON DELETE SET NULL;

-- ==================== clients ====================
CREATE TABLE IF NOT EXISTS clients (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  client_code TEXT,
  note TEXT,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

-- ==================== client_teams (Nクライアント:Nチーム の中間表) ====================
CREATE TABLE IF NOT EXISTS client_teams (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id UUID NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  team_id UUID NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE(client_id, team_id)
);
CREATE INDEX IF NOT EXISTS idx_client_teams_client ON client_teams(client_id);
CREATE INDEX IF NOT EXISTS idx_client_teams_team ON client_teams(team_id);

-- ==================== slack_workspaces ====================
CREATE TABLE IF NOT EXISTS slack_workspaces (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  team_id TEXT NOT NULL,
  bot_token TEXT,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

-- ==================== projects ====================
CREATE TABLE IF NOT EXISTS projects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id UUID REFERENCES clients(id),
  name TEXT NOT NULL,
  status TEXT DEFAULT '提案中',
  producer_id UUID REFERENCES users(id),
  director_id UUID REFERENCES users(id),
  sheet_url TEXT,
  admin_note TEXT,
  start_date DATE,
  end_date DATE,
  chatwork_room_id TEXT,
  is_hidden BOOLEAN DEFAULT false,
  seq_counter INTEGER DEFAULT 0,
  -- project_type 列は migrations/2026-05-06_drop_projects_project_type.sql で DROP 済み。
  -- 案件カテゴリは primary_category_id (creative_categories) で管理する。
  -- ADR 008 Phase 1: クリエイティブ管理シート同期先 URL（migrations/2026-05-09_phase1_creatives_export.sql）
  creatives_export_sheet_url TEXT,
  -- ADR 017: 外部D案件の窓口担当（HARUKA側1名・督促振替/代理操作の主体）
  liaison_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_projects_liaison_user_id ON projects(liaison_user_id) WHERE liaison_user_id IS NOT NULL;

-- ==================== creative_categories (Stage A) ====================
-- カテゴリマスタ。案件・クリエイティブの種別をハードコード分岐ではなく
-- マスタテーブルから動的に解決する。詳細は migrations/2026-05-05_creative_categories.sql
CREATE TABLE IF NOT EXISTS creative_categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  render_kind TEXT NOT NULL CHECK (render_kind IN ('video','image','longpage','iframe','pdf')),
  sort_order INT NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT true,
  color TEXT,
  default_status_template_id UUID,     -- creative_status_templates(id) を後付け FK
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_creative_categories_active_sort
  ON creative_categories(is_active, sort_order);

-- 工程テンプレ
CREATE TABLE IF NOT EXISTS creative_status_templates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  category_id UUID REFERENCES creative_categories(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  is_default BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_creative_status_templates_category
  ON creative_status_templates(category_id);

-- 工程テンプレ項目
CREATE TABLE IF NOT EXISTS creative_status_template_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  template_id UUID REFERENCES creative_status_templates(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  label TEXT NOT NULL,
  sort_order INT NOT NULL,
  is_milestone BOOLEAN NOT NULL DEFAULT false,
  default_days INT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (template_id, code)
);
CREATE INDEX IF NOT EXISTS idx_csti_template_sort
  ON creative_status_template_items(template_id, sort_order);

-- 案件×カテゴリ単価（縦持ち）。Stage A では project_rates / project_director_rates /
-- project_producer_rates と並走（Stage C で旧テーブル DROP 予定）。
CREATE TABLE IF NOT EXISTS project_category_rates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  category_id UUID NOT NULL REFERENCES creative_categories(id) ON DELETE CASCADE,
  unit_price NUMERIC,
  director_unit_price NUMERIC,
  producer_unit_price NUMERIC,
  rank TEXT,
  base_fee INTEGER,
  script_fee INTEGER,
  ai_fee INTEGER,
  other_fee INTEGER,
  other_fee_note TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (project_id, category_id, rank)
);
CREATE INDEX IF NOT EXISTS idx_pcr_project ON project_category_rates(project_id);
CREATE INDEX IF NOT EXISTS idx_pcr_category ON project_category_rates(category_id);

-- projects / creatives へのカラム追加（Stage A）
ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS primary_category_id UUID REFERENCES creative_categories(id);
CREATE INDEX IF NOT EXISTS idx_projects_primary_category
  ON projects(primary_category_id);

ALTER TABLE creatives
  ADD COLUMN IF NOT EXISTS category_id UUID REFERENCES creative_categories(id);
ALTER TABLE creatives
  ADD COLUMN IF NOT EXISTS status_code TEXT;
CREATE INDEX IF NOT EXISTS idx_creatives_category
  ON creatives(category_id);

-- ==================== Wチェック（ADR 024 / バグ報告 aa11784a）====================
-- 静止画(image)専用の「Wチェック」工程。詳細: docs/design/decisions/024-wcheck-status-for-image-creatives.md
--   ・要否は【案件(project)単位】: projects.wcheck_required ?? creative_categories.wcheck_default(image=true)
--   ・ステータス 'Wチェック' / 'Wチェック後修正'、creative_assignments.role='wcheck' は値追加のみ（CHECK制約なし）
ALTER TABLE creative_categories
  ADD COLUMN IF NOT EXISTS wcheck_default BOOLEAN NOT NULL DEFAULT false;
UPDATE creative_categories SET wcheck_default = true WHERE code = 'image';
-- 案件単位の要否フラグ（NULL=カテゴリ既定を継承）。静止画案件は基本「あり」。
ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS wcheck_required BOOLEAN;
UPDATE projects SET wcheck_required = true
WHERE wcheck_required IS NULL
  AND primary_category_id IN (SELECT id FROM creative_categories WHERE code = 'image');
-- クリエイティブ側の依頼メタ（要否は廃止し案件単位へ。列は残置・resolutionから除外）
ALTER TABLE creatives
  ADD COLUMN IF NOT EXISTS wcheck_required     BOOLEAN,
  ADD COLUMN IF NOT EXISTS wcheck_requested_by UUID REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS wcheck_requested_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS wcheck_comment      TEXT;
UPDATE creatives SET wcheck_required = NULL WHERE wcheck_required IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_creative_assignments_wcheck
  ON creative_assignments (creative_id) WHERE role = 'wcheck';

-- ==================== filename_templates (ADR 007 Stage 1) ====================
-- 案件別ファイル名テンプレート。設定タブで管理し、案件側で選択 + override する。
-- 詳細: docs/design/decisions/007-filename-templates.md
--       migrations/2026-05-07_filename_templates.sql
CREATE TABLE IF NOT EXISTS filename_templates (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name          TEXT NOT NULL,
  separator     TEXT NOT NULL DEFAULT '_',
  tokens        JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_default    BOOLEAN NOT NULL DEFAULT false,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS filename_template_id UUID REFERENCES filename_templates(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS filename_token_overrides JSONB NOT NULL DEFAULT '{}'::jsonb;
CREATE INDEX IF NOT EXISTS idx_projects_filename_template_id
  ON projects(filename_template_id);

-- ADR 008 Phase 4: ファイル名連番のカスタマイズと桁数設定
-- migrations/2026-05-09_phase4_filename_serial.sql
ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS next_filename_serial INT NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS serial_digits INT NOT NULL DEFAULT 3;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'projects_serial_digits_range'
  ) THEN
    ALTER TABLE projects
      ADD CONSTRAINT projects_serial_digits_range
      CHECK (serial_digits BETWEEN 1 AND 10);
  END IF;
END$$;

-- ==================== project_cycles ====================
CREATE TABLE IF NOT EXISTS project_cycles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID REFERENCES projects(id) ON DELETE CASCADE,
  year INTEGER NOT NULL,
  month INTEGER NOT NULL,
  planned_video_count INTEGER DEFAULT 0,
  planned_design_count INTEGER DEFAULT 0,
  deadline DATE,
  material_received_date DATE,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

-- ==================== appeal_types ====================
CREATE TABLE IF NOT EXISTS appeal_types (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  sort_order INTEGER DEFAULT 0,
  is_active BOOLEAN DEFAULT true,
  created_at TIMESTAMPTZ DEFAULT now()
);

-- 初期データ
INSERT INTO appeal_types (code, name, sort_order) VALUES
  ('UGC', 'UGC風', 1),
  ('TV', 'TV CM風', 2),
  ('PR', 'PR動画', 3),
  ('EDU', '教育・解説', 4),
  ('SNS', 'SNS縦型', 5)
ON CONFLICT (code) DO NOTHING;

-- ==================== project_appeal_types ====================
CREATE TABLE IF NOT EXISTS project_appeal_types (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID REFERENCES projects(id) ON DELETE CASCADE,
  appeal_type_id UUID REFERENCES appeal_types(id),
  seq_counter INTEGER DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE(project_id, appeal_type_id)
);

-- ==================== creatives ====================
CREATE TABLE IF NOT EXISTS creatives (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID REFERENCES projects(id) ON DELETE CASCADE,
  cycle_id UUID REFERENCES project_cycles(id) ON DELETE SET NULL,
  file_name TEXT NOT NULL,
  creative_type TEXT NOT NULL,
  status TEXT DEFAULT '未着手',
  draft_deadline DATE,
  final_deadline DATE,
  script_url TEXT,
  frameio_url TEXT,
  delivery_url TEXT,
  final_delivery_url TEXT,
  client_review_url TEXT,
  material_folder_url TEXT,
  help_flag BOOLEAN DEFAULT false,
  talent_flag BOOLEAN DEFAULT false,
  note TEXT,
  revision_count INTEGER DEFAULT 0,
  is_payable BOOLEAN DEFAULT false,
  special_payable BOOLEAN DEFAULT false,
  special_payable_reason TEXT,
  special_payable_by UUID REFERENCES users(id),
  special_payable_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

-- creatives_status_check 制約が存在する場合は削除（許可ステータスはアプリ側でガード済み）。
-- 旧スキーマ DB に残る古いステータス集合の CHECK 制約により 'Wチェック' 等への遷移が
-- 「creatives_status_check」違反で失敗していた（バグ報告 27aa344a）。
-- (projects_status_check / invoices_status_check と同じ方針)
ALTER TABLE creatives DROP CONSTRAINT IF EXISTS creatives_status_check;

-- ==================== creative_assignments ====================
CREATE TABLE IF NOT EXISTS creative_assignments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  creative_id UUID REFERENCES creatives(id) ON DELETE CASCADE,
  user_id UUID REFERENCES users(id),
  role TEXT NOT NULL,
  rank_applied TEXT,
  created_at TIMESTAMPTZ DEFAULT now()
);
-- role の許可値（ADR 024 で 'wcheck' を追加）。本番に直接追加されていた旧 CHECK 制約が
-- 'wcheck' を許可せず Wチェック担当者の保存を弾いていたため、明示的に作り直す。
-- 詳細: migrations/2026-06-24_wcheck_role_constraint.sql
ALTER TABLE creative_assignments DROP CONSTRAINT IF EXISTS creative_assignments_role_check;
ALTER TABLE creative_assignments ADD CONSTRAINT creative_assignments_role_check
  CHECK (role IN ('editor','designer','director_as_editor','director','producer','wcheck'));

-- ==================== creative_versions (ADR 008 Phase 0) ====================
-- 修正サイクル（v0=初稿, v1=修正1回目, ..., 最大5回）の履歴を正規化保持。
-- Phase 1 以降の Google Sheets 双方向同期で Rev{n} 列の動的展開ソースになる。
-- 詳細は migrations/2026-05-09_creative_versions_table.sql を参照。
CREATE TABLE IF NOT EXISTS creative_versions (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  creative_id     UUID NOT NULL REFERENCES creatives(id) ON DELETE CASCADE,
  version_number  INT  NOT NULL CHECK (version_number >= 0 AND version_number <= 99),
  preview_url     TEXT,
  editor_comment  TEXT,
  director_comment TEXT,
  client_comment  TEXT,
  editor_comment_updated_at   TIMESTAMPTZ,
  director_comment_updated_at TIMESTAMPTZ,
  client_comment_updated_at   TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(creative_id, version_number)
);
CREATE INDEX IF NOT EXISTS idx_creative_versions_creative_id
  ON creative_versions(creative_id);
CREATE INDEX IF NOT EXISTS idx_creative_versions_creative_id_version
  ON creative_versions(creative_id, version_number);

-- ==================== project_rates ====================
CREATE TABLE IF NOT EXISTS project_rates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID REFERENCES projects(id) ON DELETE CASCADE,
  creative_type TEXT NOT NULL CHECK (creative_type IN ('video', 'design')),
  rank TEXT NOT NULL CHECK (rank IN ('A', 'B', 'C')),
  base_fee INTEGER DEFAULT 0,
  script_fee INTEGER DEFAULT 0,
  ai_fee INTEGER DEFAULT 0,
  other_fee INTEGER DEFAULT 0,
  other_fee_note TEXT,
  updated_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE(project_id, creative_type, rank)
);

-- ==================== project_director_rates ====================
-- 案件別ディレクション費（per-project, per-creative_type）。
-- creatives 1件あたり 1回必ず加算される（編集者と兼務でも満額）。
-- 受取人は projects.director_id。
CREATE TABLE IF NOT EXISTS project_director_rates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  creative_type TEXT NOT NULL CHECK (creative_type IN ('video', 'design')),
  director_fee INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ DEFAULT now(),
  created_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE(project_id, creative_type)
);
CREATE INDEX IF NOT EXISTS idx_pdr_project ON project_director_rates(project_id);

-- ==================== project_producer_rates ====================
-- 案件別プロデュース費（per-project, per-creative_type）。
-- creatives 1件あたり 1回必ず加算される（編集者・ディレクターと兼務でも満額）。
-- 受取人は projects.producer_id。
CREATE TABLE IF NOT EXISTS project_producer_rates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  creative_type TEXT NOT NULL CHECK (creative_type IN ('video', 'design')),
  producer_fee INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ DEFAULT now(),
  created_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE(project_id, creative_type)
);
CREATE INDEX IF NOT EXISTS idx_ppr_project ON project_producer_rates(project_id);

-- ==================== invoices ====================
CREATE TABLE IF NOT EXISTS invoices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_number TEXT UNIQUE NOT NULL,
  issuer_id UUID REFERENCES users(id),
  project_id UUID REFERENCES projects(id),
  cycle_id UUID REFERENCES project_cycles(id),
  total_amount INTEGER DEFAULT 0,
  status TEXT DEFAULT 'draft',
  issued_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

-- ==================== invoice_items ====================
CREATE TABLE IF NOT EXISTS invoice_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id UUID REFERENCES invoices(id) ON DELETE CASCADE,
  creative_id UUID REFERENCES creatives(id),
  total_amount INTEGER DEFAULT 0,
  is_special BOOLEAN DEFAULT false,
  special_reason TEXT,
  created_at TIMESTAMPTZ DEFAULT now()
);

-- ==================== invoice_item_details ====================
CREATE TABLE IF NOT EXISTS invoice_item_details (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_item_id UUID REFERENCES invoice_items(id) ON DELETE CASCADE,
  cost_type TEXT NOT NULL,
  unit_price INTEGER DEFAULT 0,
  amount INTEGER DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT now()
);
-- cost_type に CHECK 制約は付けない。正は invoice_items.cost_type 側で、
-- 種別が増えるたびに制約が追従できず請求書生成が落ちる事故があったため
-- （2026-11-24_invoice_item_details_drop_cost_type_check.sql で旧制約を撤去）。
ALTER TABLE invoice_item_details
  DROP CONSTRAINT IF EXISTS invoice_item_details_cost_type_check;

-- ==================== 追加カラム（後から追加分） ====================

-- creatives にコメントカラム追加
ALTER TABLE creatives ADD COLUMN IF NOT EXISTS director_comment TEXT;
ALTER TABLE creatives ADD COLUMN IF NOT EXISTS client_comment TEXT;
-- 編集者/デザイナーのコメント・返信を分離保存（後修正再提出時に director_comment の上書き防止）
ALTER TABLE creatives ADD COLUMN IF NOT EXISTS editor_comment TEXT;
-- クリエイティブのメモ（クライアント要望、参考リンク、撮影メモ等）
ALTER TABLE creatives ADD COLUMN IF NOT EXISTS memo TEXT;

-- clients にステータス・営業開始日追加
ALTER TABLE clients ADD COLUMN IF NOT EXISTS sales_start_date DATE;
ALTER TABLE clients ADD COLUMN IF NOT EXISTS status TEXT DEFAULT '提案中';
-- HP・SNSリンク
ALTER TABLE clients ADD COLUMN IF NOT EXISTS website_url TEXT;
ALTER TABLE clients ADD COLUMN IF NOT EXISTS twitter_url TEXT;
ALTER TABLE clients ADD COLUMN IF NOT EXISTS instagram_url TEXT;
ALTER TABLE clients ADD COLUMN IF NOT EXISTS facebook_url TEXT;
ALTER TABLE clients ADD COLUMN IF NOT EXISTS youtube_url TEXT;
ALTER TABLE clients ADD COLUMN IF NOT EXISTS tiktok_url TEXT;
ALTER TABLE clients ADD COLUMN IF NOT EXISTS line_url TEXT;
ALTER TABLE clients ADD COLUMN IF NOT EXISTS other_url TEXT;
-- ペルソナ（ターゲット顧客像：年齢層・性別・ライフスタイル・悩み等の自由記述）
ALTER TABLE clients ADD COLUMN IF NOT EXISTS persona TEXT;

-- クリエイティブ進捗の自動通知用：クライアントごとの Slack チャンネル / Chatwork ルーム
ALTER TABLE clients ADD COLUMN IF NOT EXISTS slack_channel_url TEXT;
ALTER TABLE clients ADD COLUMN IF NOT EXISTS chatwork_room_id TEXT;

-- teams にプロデューサー追加
ALTER TABLE teams ADD COLUMN IF NOT EXISTS producer_id UUID REFERENCES users(id);

-- projects に Google Drive フォルダURL追加
ALTER TABLE projects ADD COLUMN IF NOT EXISTS drive_folder_url TEXT;

-- project_rate_extras テーブル（その他単価）
CREATE TABLE IF NOT EXISTS project_rate_extras (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID REFERENCES projects(id) ON DELETE CASCADE,
  creative_type TEXT NOT NULL CHECK (creative_type IN ('video', 'design')),
  name TEXT NOT NULL,
  fee INTEGER DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT now()
);

-- ==================== creative_files ====================
CREATE TABLE IF NOT EXISTS creative_files (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  creative_id UUID REFERENCES creatives(id) ON DELETE CASCADE,
  original_name TEXT,
  generated_name TEXT NOT NULL,
  width INTEGER,
  height INTEGER,
  version INTEGER DEFAULT 1,
  drive_file_id TEXT,
  drive_url TEXT,
  uploaded_by UUID REFERENCES users(id),
  uploaded_at TIMESTAMPTZ DEFAULT now(),
  CONSTRAINT creative_files_creative_id_version_unique UNIQUE (creative_id, version)
);

-- ==================== マスターテーブル群 ====================
-- (creative_file_comments が master_items を参照するため先に定義)

-- ==================== 汎用マスター ====================

-- 区分マスター（商材 / 媒体 / クリエイティブFMT / 訴求軸 / サイズ など）
CREATE TABLE IF NOT EXISTS master_categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  code TEXT UNIQUE NOT NULL,
  sort_order INTEGER DEFAULT 0,
  is_active BOOLEAN DEFAULT true,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

-- 初期区分データ
INSERT INTO master_categories (name, code, sort_order) VALUES
  ('商材',                   'products',        1),
  ('媒体',                   'media',           2),
  ('クリエイティブFMT',      'creative_formats',3),
  ('訴求軸',                 'appeal_axes',     4),
  ('サイズ',                 'sizes',           5)
ON CONFLICT (code) DO NOTHING;

-- 値マスター（汎用）
-- expires_at: NULL = 無期限有効。日時を過ぎたものはプルダウンから除外される
CREATE TABLE IF NOT EXISTS master_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  category_id UUID NOT NULL REFERENCES master_categories(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  note TEXT,
  sort_order INTEGER DEFAULT 0,
  is_active BOOLEAN DEFAULT true,
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE(category_id, code)
);

-- ==================== creative_file_comments ====================
CREATE TABLE IF NOT EXISTS creative_file_comments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  creative_file_id UUID REFERENCES creative_files(id) ON DELETE CASCADE,
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  comment TEXT NOT NULL,
  timecode TEXT,
  is_knowledge BOOLEAN DEFAULT false,
  category_id UUID REFERENCES master_items(id) ON DELETE SET NULL,
  bbox JSONB,
  created_at TIMESTAMPTZ DEFAULT now()
);

-- 返信スレッド構造（migrations/2026-05-08_creative_file_comments_threading.sql）
ALTER TABLE creative_file_comments
  ADD COLUMN IF NOT EXISTS parent_comment_id UUID
  REFERENCES creative_file_comments(id) ON DELETE CASCADE;

-- コメント時間範囲・ペイント・対応済み（migrations/2026-05-20_creative_file_comments_range_and_drawing.sql）
ALTER TABLE creative_file_comments
  ADD COLUMN IF NOT EXISTS timecode_end TEXT;
ALTER TABLE creative_file_comments
  ADD COLUMN IF NOT EXISTS drawing JSONB;
ALTER TABLE creative_file_comments
  ADD COLUMN IF NOT EXISTS resolved BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE creative_file_comments
  ADD COLUMN IF NOT EXISTS resolved_at TIMESTAMPTZ;
ALTER TABLE creative_file_comments
  ADD COLUMN IF NOT EXISTS resolved_by UUID REFERENCES users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_cfc_creative_file_id ON creative_file_comments(creative_file_id);
CREATE INDEX IF NOT EXISTS idx_cfc_is_knowledge ON creative_file_comments(is_knowledge);
CREATE INDEX IF NOT EXISTS idx_cfc_bbox_not_null
  ON creative_file_comments ((bbox IS NOT NULL))
  WHERE bbox IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_cfc_parent_comment_id
  ON creative_file_comments(parent_comment_id)
  WHERE parent_comment_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_cfc_timecode_end_not_null
  ON creative_file_comments ((timecode_end IS NOT NULL))
  WHERE timecode_end IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_cfc_drawing_not_null
  ON creative_file_comments ((drawing IS NOT NULL))
  WHERE drawing IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_cfc_unresolved
  ON creative_file_comments (creative_file_id)
  WHERE resolved = false;

-- ==================== creative_file_likes ====================
-- タイムコード別いいね（routes/haruka.js の /creative-files/:id/likes 系で使用）
CREATE TABLE IF NOT EXISTS creative_file_likes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  creative_file_id UUID NOT NULL REFERENCES creative_files(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  timecode_sec NUMERIC(10, 2) NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE (creative_file_id, user_id, timecode_sec)
);

CREATE INDEX IF NOT EXISTS idx_cfl_creative_file_id ON creative_file_likes(creative_file_id);
CREATE INDEX IF NOT EXISTS idx_cfl_user_id ON creative_file_likes(user_id);

-- ==================== システム設定 ====================
CREATE TABLE IF NOT EXISTS system_settings (
  key TEXT PRIMARY KEY,
  value TEXT,
  updated_at TIMESTAMPTZ DEFAULT now()
);

-- ==================== クライアント・案件レベルマスター ====================

-- クライアント商材マスター
CREATE TABLE IF NOT EXISTS client_products (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id UUID NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  note TEXT,
  sort_order INTEGER DEFAULT 0,
  is_active BOOLEAN DEFAULT true,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE(client_id, code)
);

-- クライアント訴求軸マスター
CREATE TABLE IF NOT EXISTS client_appeal_axes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id UUID NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  note TEXT,
  sort_order INTEGER DEFAULT 0,
  is_active BOOLEAN DEFAULT true,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE(client_id, code)
);

-- 案件商材（sync_products=OFF時に使用）
CREATE TABLE IF NOT EXISTS project_products (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  note TEXT,
  sort_order INTEGER DEFAULT 0,
  is_active BOOLEAN DEFAULT true,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE(project_id, code)
);

-- 案件訴求軸（sync_appeal_axes=OFF時に使用）
CREATE TABLE IF NOT EXISTS project_appeal_axes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  note TEXT,
  sort_order INTEGER DEFAULT 0,
  is_active BOOLEAN DEFAULT true,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE(project_id, code)
);

-- projectsテーブルにsyncスイッチ追加
ALTER TABLE projects ADD COLUMN IF NOT EXISTS sync_products BOOLEAN DEFAULT true;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS sync_appeal_axes BOOLEAN DEFAULT true;

-- 案件ごとの Slack チャンネル URL（チャンネルURL貼付け方式・通知送信用）
-- projects レベルで設定があれば clients.slack_channel_url より優先される
ALTER TABLE projects ADD COLUMN IF NOT EXISTS slack_channel_url TEXT;
-- 既存の projects.chatwork_room_id を通知送信時のオーバーライドとしても利用する
ALTER TABLE projects ADD COLUMN IF NOT EXISTS chatwork_room_id TEXT;

-- projects_status_check 制約が存在する場合は削除（アプリ側でバリデーション済み）
ALTER TABLE projects DROP CONSTRAINT IF EXISTS projects_status_check;

-- クリエイティブ バージョン履歴
-- ADR 011 (2026-05-09): ラウンド比較型UIの履歴データソース。
-- 「修正済→再チェック」遷移時にサーバー側で自動 INSERT される。
CREATE TABLE IF NOT EXISTS creative_version_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  creative_id UUID NOT NULL REFERENCES creatives(id) ON DELETE CASCADE,
  version_num INTEGER NOT NULL,
  director_comment TEXT,
  client_comment TEXT,
  created_at TIMESTAMPTZ DEFAULT now()
);

-- ADR 011: 4列追加（編集者の提出時メモ・ラウンド種別・ファイル紐付け・記録者）
ALTER TABLE creative_version_history
  ADD COLUMN IF NOT EXISTS editor_comment TEXT;
ALTER TABLE creative_version_history
  ADD COLUMN IF NOT EXISTS round_stage TEXT;  -- 'd_check' | 'p_check' | 'cl_check'
ALTER TABLE creative_version_history
  ADD COLUMN IF NOT EXISTS creative_file_id UUID
  REFERENCES creative_files(id) ON DELETE SET NULL;
ALTER TABLE creative_version_history
  ADD COLUMN IF NOT EXISTS recorded_by UUID
  REFERENCES users(id);
CREATE INDEX IF NOT EXISTS idx_cvh_creative_round
  ON creative_version_history(creative_id, version_num);

-- ADR 011 補足 (2026-05-09): 編集者提出時刻 / ディレクター指摘時刻を分離保存。
-- ラウンド比較UI From/To 行右端で別々の発言時刻を表示するため。
ALTER TABLE creative_version_history
  ADD COLUMN IF NOT EXISTS editor_submitted_at TIMESTAMPTZ;
ALTER TABLE creative_version_history
  ADD COLUMN IF NOT EXISTS director_commented_at TIMESTAMPTZ;

-- 管理者によるステータス強制変更の監査ログ
-- 「誰が・いつ・どの状態 → どの状態に・なぜ・付随削除した下書き明細」を残す
CREATE TABLE IF NOT EXISTS creative_status_audit (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  creative_id UUID NOT NULL REFERENCES creatives(id) ON DELETE CASCADE,
  from_status TEXT,
  to_status  TEXT,
  reason     TEXT NOT NULL,
  changed_by UUID REFERENCES users(id),
  changed_at TIMESTAMPTZ DEFAULT now(),
  deleted_invoice_item_ids JSONB
);
CREATE INDEX IF NOT EXISTS idx_creative_status_audit_creative ON creative_status_audit(creative_id, changed_at DESC);

-- projects にレギュレーションシートURL追加
ALTER TABLE projects ADD COLUMN IF NOT EXISTS regulation_url TEXT;

-- クライアント報酬設定（案件ごと）
CREATE TABLE IF NOT EXISTS project_client_fees (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  video_unit_price INTEGER DEFAULT 0,   -- 動画1本あたり単価
  design_unit_price INTEGER DEFAULT 0,  -- デザイン1本あたり単価
  fixed_budget INTEGER,                 -- 案件固定予算（NULLなら本数×単価で計算）
  use_fixed_budget BOOLEAN DEFAULT false, -- trueなら固定予算優先
  note TEXT,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE(project_id)
);
-- ==================== 認証用カラム追加（Supabase認証移行） ====================
-- パスワード認証・Google OAuth をSupabaseで完結させる
ALTER TABLE users ADD COLUMN IF NOT EXISTS password_hash TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS google_id TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_url TEXT;

-- ==================== invitations ====================
-- 招待トークン（Supabase永続化。RailwayのSQLiteは再デプロイでリセットされるため移行）
CREATE TABLE IF NOT EXISTS invitations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  token TEXT UNIQUE NOT NULL,
  email TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'editor',
  invited_by_email TEXT,
  used BOOLEAN DEFAULT false,
  used_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ DEFAULT now()
);

-- invoices テーブルに承認フロー用カラム追加
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS year INTEGER;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS month INTEGER;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS recipient_id UUID REFERENCES users(id);
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS submitted_at TIMESTAMPTZ;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS approved_by UUID REFERENCES users(id);
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS rejected_at TIMESTAMPTZ;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS rejection_reason TEXT;

-- ==================== チェックリスト ====================

-- 基本チェックリストマスター（全案件共通）
CREATE TABLE IF NOT EXISTS checklist_masters (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title TEXT NOT NULL,
  description TEXT,
  sort_order INTEGER DEFAULT 0,
  is_active BOOLEAN DEFAULT true,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

-- 案件ごとのチェックリスト項目
CREATE TABLE IF NOT EXISTS project_checklist_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT,
  sort_order INTEGER DEFAULT 0,
  is_active BOOLEAN DEFAULT true,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

-- クリエイティブファイルのチェック結果
CREATE TABLE IF NOT EXISTS creative_checklist_results (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  creative_file_id UUID NOT NULL REFERENCES creative_files(id) ON DELETE CASCADE,
  item_id UUID NOT NULL,
  item_type TEXT NOT NULL CHECK (item_type IN ('global', 'project')),
  is_checked BOOLEAN DEFAULT false,
  checked_by UUID REFERENCES users(id),
  checked_at TIMESTAMPTZ,
  note TEXT,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE(creative_file_id, item_id, item_type)
);

CREATE INDEX IF NOT EXISTS idx_ccr_file ON creative_checklist_results(creative_file_id);

-- ==================== Premiere Pro UXP 連携 ====================
-- creative_files に Premiere Pro プロジェクトID（documentID）を紐づけ
ALTER TABLE creative_files ADD COLUMN IF NOT EXISTS premiere_project_id TEXT;

-- ==================== 動画ストリーミング高速化 ====================
-- mime_type / file_size: Drive メタ情報をキャッシュし、Range配信ごとの drive.files.get 呼び出しを削減
-- faststart_*: -c copy -movflags +faststart で再エンコード無しに moov を先頭へ移動した版（画質完全維持）
ALTER TABLE creative_files ADD COLUMN IF NOT EXISTS mime_type              TEXT;
ALTER TABLE creative_files ADD COLUMN IF NOT EXISTS file_size              BIGINT;
ALTER TABLE creative_files ADD COLUMN IF NOT EXISTS faststart_drive_file_id TEXT;
ALTER TABLE creative_files ADD COLUMN IF NOT EXISTS faststart_drive_url     TEXT;
ALTER TABLE creative_files ADD COLUMN IF NOT EXISTS faststart_file_size     BIGINT;
ALTER TABLE creative_files ADD COLUMN IF NOT EXISTS faststart_status        TEXT;
ALTER TABLE creative_files ADD COLUMN IF NOT EXISTS faststart_processed_at  TIMESTAMPTZ;
-- drive_file_id 経由のキャッシュ参照を高速化
CREATE INDEX IF NOT EXISTS idx_creative_files_drive_file_id ON creative_files(drive_file_id);

-- ====================================================================================
-- ワークスペース（マルチチーム対応）
-- 各チームが独自のインフラ（Railway/Supabase/Drive）でデプロイし、
-- workspace_number で識別する。データは完全に分離される。
-- ====================================================================================

-- ==================== workspaces ====================
CREATE TABLE IF NOT EXISTS workspaces (
  id               UUID    PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_number INTEGER UNIQUE NOT NULL,        -- 1, 2, 3 ... 人間が読む番号
  name             TEXT    NOT NULL,               -- "HARUKA FILM"
  slug             TEXT    UNIQUE NOT NULL,        -- "haruka-film"（URLや識別子用）
  owner_email      TEXT,                           -- 契約者・管理者メール
  is_active        BOOLEAN DEFAULT true,
  created_at       TIMESTAMPTZ DEFAULT now(),
  updated_at       TIMESTAMPTZ DEFAULT now()
);

-- ==================== workspace_configs ====================
-- ワークスペースごとの機能フラグ・UIカスタマイズ
CREATE TABLE IF NOT EXISTS workspace_configs (
  workspace_id          UUID    PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  -- 機能フラグ
  enable_invoices       BOOLEAN DEFAULT true,   -- 請求機能
  enable_checklist      BOOLEAN DEFAULT true,   -- チェックリスト
  enable_premiere       BOOLEAN DEFAULT false,  -- Premiere連携
  enable_cl_check       BOOLEAN DEFAULT true,   -- CLチェックフロー
  enable_knowledge      BOOLEAN DEFAULT true,   -- ナレッジ
  -- UIカスタマイズ
  primary_color         TEXT    DEFAULT '#3ECFCA',
  logo_text             TEXT    DEFAULT 'HARUKA FILM',
  logo_sub_text         TEXT    DEFAULT '光を当てる、あなたのストーリーに',
  -- 請求設定
  default_billing_type  TEXT    DEFAULT 'per_video', -- per_video / fixed
  updated_at            TIMESTAMPTZ DEFAULT now()
);

-- ==================== client_configs ====================
-- クライアントごとの個別カスタマイズフラグ
CREATE TABLE IF NOT EXISTS client_configs (
  client_id                  UUID    PRIMARY KEY REFERENCES clients(id) ON DELETE CASCADE,
  enable_cl_check            BOOLEAN DEFAULT true,    -- CL確認フローあり/なし
  billing_type               TEXT    DEFAULT 'per_video',
  sync_products_default      BOOLEAN DEFAULT true,    -- 商材を案件に自動同期
  sync_appeal_axes_default   BOOLEAN DEFAULT true,    -- 訴求軸を案件に自動同期
  note                       TEXT,                    -- 運用メモ
  updated_at                 TIMESTAMPTZ DEFAULT now()
);

-- 誕生日の年（および年齢）を非表示にしたいユーザー向けのフラグ
-- false（デフォルト）: 通常通り年月日を表示し、年齢も表示してOK
-- true: 月日のみ表示。年齢計算・表示は行わない
ALTER TABLE users ADD COLUMN IF NOT EXISTS hide_birth_year BOOLEAN DEFAULT false;

-- ==================== workspace_id カラム追加 ====================
ALTER TABLE users             ADD COLUMN IF NOT EXISTS workspace_id UUID REFERENCES workspaces(id) ON DELETE SET NULL;
ALTER TABLE clients           ADD COLUMN IF NOT EXISTS workspace_id UUID REFERENCES workspaces(id) ON DELETE SET NULL;
ALTER TABLE teams             ADD COLUMN IF NOT EXISTS workspace_id UUID REFERENCES workspaces(id) ON DELETE SET NULL;
ALTER TABLE master_categories ADD COLUMN IF NOT EXISTS workspace_id UUID REFERENCES workspaces(id) ON DELETE SET NULL;

-- ==================== 初期データ：HARUKA FILM をワークスペース#1として登録 ====================
INSERT INTO workspaces (workspace_number, name, slug, owner_email)
VALUES (1, 'HARUKA FILM', 'haruka-film', 'hiikun.ascs@gmail.com')
ON CONFLICT (workspace_number) DO NOTHING;

INSERT INTO workspace_configs (workspace_id)
SELECT id FROM workspaces WHERE workspace_number = 1
ON CONFLICT (workspace_id) DO NOTHING;

-- ==================== 既存データをワークスペース#1に移行 ====================
UPDATE users
SET workspace_id = (SELECT id FROM workspaces WHERE workspace_number = 1)
WHERE workspace_id IS NULL;

UPDATE clients
SET workspace_id = (SELECT id FROM workspaces WHERE workspace_number = 1)
WHERE workspace_id IS NULL;

UPDATE teams
SET workspace_id = (SELECT id FROM workspaces WHERE workspace_number = 1)
WHERE workspace_id IS NULL;

UPDATE master_categories
SET workspace_id = (SELECT id FROM workspaces WHERE workspace_number = 1)
WHERE workspace_id IS NULL;

-- client_configs を既存クライアント全件に生成
INSERT INTO client_configs (client_id)
SELECT id FROM clients
ON CONFLICT (client_id) DO NOTHING;

-- ==================== パフォーマンス用インデックス ====================
CREATE INDEX IF NOT EXISTS idx_creatives_project_id         ON creatives(project_id);
CREATE INDEX IF NOT EXISTS idx_creatives_cycle_id           ON creatives(cycle_id);
CREATE INDEX IF NOT EXISTS idx_creatives_final_deadline     ON creatives(final_deadline);
CREATE INDEX IF NOT EXISTS idx_creatives_status             ON creatives(status);
-- 一覧 API 高速化（status フィルタ + final_deadline ソート の複合）
CREATE INDEX IF NOT EXISTS idx_creatives_status_deadline    ON creatives (status, final_deadline NULLS LAST);
-- 案件ページからの絞り込み（project_id + status）
CREATE INDEX IF NOT EXISTS idx_creatives_project_status     ON creatives (project_id, status);
CREATE INDEX IF NOT EXISTS idx_creative_assignments_user_id     ON creative_assignments(user_id);
CREATE INDEX IF NOT EXISTS idx_creative_assignments_creative_id ON creative_assignments(creative_id);
CREATE INDEX IF NOT EXISTS idx_invoices_issuer_year_month   ON invoices(issuer_id, year, month);
CREATE INDEX IF NOT EXISTS idx_invoice_items_invoice_id     ON invoice_items(invoice_id);
CREATE INDEX IF NOT EXISTS idx_creative_files_creative_id   ON creative_files(creative_id, uploaded_at DESC);
-- 2026-06-11_perf_indexes.sql: 頻出クエリの未インデックス列
-- 案件一覧（GET /api/projects・経理一覧）の created_at DESC ソート
CREATE INDEX IF NOT EXISTS idx_projects_created_at          ON projects (created_at DESC);
-- クライアント単位の案件参照（納品実績・削除前チェック等）。FK 未索引だった
CREATE INDEX IF NOT EXISTS idx_projects_client_id           ON projects (client_id);
-- GET /api/projects/:id/cycles（project_id 絞り込み + year/month 降順ソート）
CREATE INDEX IF NOT EXISTS idx_project_cycles_project_year_month ON project_cycles (project_id, year DESC, month DESC);
-- クリエイター実績サマリーの created_at 月範囲フィルタ
CREATE INDEX IF NOT EXISTS idx_creatives_created_at         ON creatives (created_at);
-- ユーザー一覧 / クライアント一覧の created_at ソート
CREATE INDEX IF NOT EXISTS idx_users_created_at             ON users (created_at);
CREATE INDEX IF NOT EXISTS idx_clients_created_at           ON clients (created_at DESC);
-- 2026-06-11b_perf_indexes_2.sql: 頻出クエリの未インデックスパターン第2弾
-- 稼働中クリエイティブ一覧（status <> '納品' + final_deadline ソート）の部分インデックス
CREATE INDEX IF NOT EXISTS idx_creatives_active_final_deadline ON creatives (final_deadline ASC NULLS LAST) WHERE status <> '納品';
-- creative_type の LIKE 前方一致（tab=video / tab=design・タブ件数カウント）
CREATE INDEX IF NOT EXISTS idx_creatives_creative_type_pattern ON creatives (creative_type text_pattern_ops);
-- 月次売上・原価集計（invoice_type + year + month。IS NULL 検索にも有効）
CREATE INDEX IF NOT EXISTS idx_invoices_type_year_month     ON invoices (invoice_type, year, month);
-- 請求書一覧の created_at DESC ソート
CREATE INDEX IF NOT EXISTS idx_invoices_created_at          ON invoices (created_at DESC);
-- つぶやき mine フィルタ（user_id 起点・論理削除除外）
CREATE INDEX IF NOT EXISTS idx_tweet_comments_user_active   ON tweet_comments (user_id) WHERE deleted_at IS NULL;

-- talent_flag カラム追加（既存DBへのマイグレーション）
ALTER TABLE creatives ADD COLUMN IF NOT EXISTS talent_flag BOOLEAN DEFAULT false;

-- creatives にチームを独立保存（担当者の team_id 派生から脱却）
ALTER TABLE creatives ADD COLUMN IF NOT EXISTS team_id UUID REFERENCES teams(id) ON DELETE SET NULL;

-- 納品完了モード（途中工程をスキップして直接「納品」にした記録）
ALTER TABLE creatives ADD COLUMN IF NOT EXISTS force_delivered        BOOLEAN DEFAULT false;
ALTER TABLE creatives ADD COLUMN IF NOT EXISTS force_delivered_reason TEXT;
ALTER TABLE creatives ADD COLUMN IF NOT EXISTS force_delivered_at     TIMESTAMPTZ;
ALTER TABLE creatives ADD COLUMN IF NOT EXISTS force_delivered_by     UUID REFERENCES users(id);
CREATE INDEX IF NOT EXISTS idx_creatives_team_id ON creatives(team_id);

-- ADR 009: 納品時点のディレクター/プロデューサー スナップショット（D費分配の正）。
-- backfill は migrations/2026-07-03_delivered_director_snapshot.sql を参照。
ALTER TABLE creatives ADD COLUMN IF NOT EXISTS delivered_director_ids UUID[];
ALTER TABLE creatives ADD COLUMN IF NOT EXISTS delivered_producer_ids UUID[];
ALTER TABLE creatives ADD COLUMN IF NOT EXISTS delivered_snapshot_at  TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_creatives_delivered_director_ids
  ON creatives USING GIN (delivered_director_ids);
CREATE INDEX IF NOT EXISTS idx_creatives_delivered_producer_ids
  ON creatives USING GIN (delivered_producer_ids);

-- ADR 026: 納品完了日時。支払い本数カウントは JST でこの月を判定する（管理者補正可）。
-- 既存納品分の backfill は migrations/2026-07-02_creatives_delivered_at.sql を参照。
ALTER TABLE creatives ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_creatives_delivered_at
  ON creatives (delivered_at)
  WHERE delivered_at IS NOT NULL;

-- ==================== ADR 034: 計上タイミング（納品時 / 初稿提出時） ====================
-- 案件ごとの計上タイミング区分。既定 on_delivery = 現行どおり納品完了月（delivered_at）に計上。
-- on_first_draft = 初稿提出（「クライアントチェック中」初到達）月に計上（支払い・売上の両方）。
-- 一式 line（line_payment_installments を持つ line）は ADR 029 の target_month 計上のままで本区分は作用しない。
-- 本番適用・過去分 backfill は migrations/2026-08-29c_billing_timing.sql を参照。
ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS billing_timing TEXT NOT NULL DEFAULT 'on_delivery';
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'projects_billing_timing_check'
  ) THEN
    ALTER TABLE projects
      ADD CONSTRAINT projects_billing_timing_check
      CHECK (billing_timing IN ('on_delivery', 'on_first_draft'));
  END IF;
END $$;
-- 初稿提出日時（「クライアントチェック中」へ初到達した時刻。手戻りでも NULL に戻さない不可逆イベント）
ALTER TABLE creatives ADD COLUMN IF NOT EXISTS first_draft_submitted_at TIMESTAMPTZ;

-- team_id への FK を確実に付与（過去にカラムだけが FK 無しで追加された場合の修復）
-- これが無いと PostgREST は creatives → teams の埋め込み select を解決できず、
-- /api/creatives が 500 を返してフロントが allCreatives.forEach is not a function で落ちる
DO $$
BEGIN
  -- 既存の孤立 team_id を NULL 化（FK 追加時のバリデーション失敗を防ぐ）
  UPDATE public.creatives c
     SET team_id = NULL
   WHERE c.team_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.teams t WHERE t.id = c.team_id);

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'creatives_team_id_fkey' AND conrelid = 'public.creatives'::regclass
  ) THEN
    ALTER TABLE public.creatives
      ADD CONSTRAINT creatives_team_id_fkey
      FOREIGN KEY (team_id) REFERENCES public.teams(id) ON DELETE SET NULL;
  END IF;
END
$$;

-- チェックリストマスターに対象区分を追加（'all'=共通, 'video'=動画のみ, 'design'=デザインのみ）
ALTER TABLE checklist_masters ADD COLUMN IF NOT EXISTS target_type TEXT DEFAULT 'all';

-- レビューコメント・ナレッジカテゴリーを動画/デザイン別に分割
-- （既存の COMMENT_CAT は後方互換のため残す）
INSERT INTO master_categories (name, code, sort_order) VALUES
  ('レビューカテゴリー（動画）',   'COMMENT_CAT_VIDEO',   10),
  ('レビューカテゴリー（デザイン）','COMMENT_CAT_DESIGN',  11)
ON CONFLICT (code) DO NOTHING;

-- ==================== ロール権限（DB駆動） ====================
CREATE TABLE IF NOT EXISTS role_permissions (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  role            TEXT NOT NULL,
  permission_key  TEXT NOT NULL,
  allowed         BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at      TIMESTAMPTZ DEFAULT now(),
  UNIQUE(role, permission_key)
);
CREATE INDEX IF NOT EXISTS idx_role_permissions_role ON role_permissions(role);

-- ==================== ロールマスタ（ADR 003 / Stage 0 Step 1） ====================
-- 詳細: docs/design/decisions/003-roles-as-master-data.md
-- migration: migrations/2026-05-06_roles_master.sql
--
-- users.role TEXT / role_permissions.role TEXT は dual-read 期間として残す。
-- Stage 0 Step 4 で DROP 予定。
CREATE TABLE IF NOT EXISTS roles (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code        TEXT NOT NULL UNIQUE,
  label       TEXT NOT NULL,
  category    TEXT,
  sort_order  INTEGER NOT NULL DEFAULT 0,
  is_creator  BOOLEAN NOT NULL DEFAULT FALSE,
  is_internal BOOLEAN NOT NULL DEFAULT TRUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  archived_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_roles_active_sort ON roles(archived_at, sort_order);
CREATE INDEX IF NOT EXISTS idx_roles_category    ON roles(category);

INSERT INTO roles (code, label, category, sort_order, is_creator, is_internal) VALUES
  ('admin',        '管理者',             'admin',   10, FALSE, TRUE),
  ('secretary',    '秘書',               'staff',   20, FALSE, TRUE),
  ('producer',     'プロデューサー',     'staff',   30, TRUE,  TRUE),
  ('director',     'ディレクター',       'staff',   40, TRUE,  TRUE),
  ('sub_producer', 'サブプロデューサー', 'staff',   50, TRUE,  TRUE),
  ('sub_director', 'サブディレクター',   'staff',   60, TRUE,  TRUE),
  ('editor',       '編集者',             'creator', 70, TRUE,  TRUE),
  ('designer',     'デザイナー',         'creator', 80, TRUE,  TRUE),
  -- ADR 017: 外部ディレクター（GND等の代理店経由案件用・擬似ユーザー専用ロール）
  ('external_director', '外部ディレクター', 'external', 90, FALSE, FALSE)
ON CONFLICT (code) DO NOTHING;

CREATE TABLE IF NOT EXISTS user_roles (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role_id     UUID NOT NULL REFERENCES roles(id),
  scope_type  TEXT,
  scope_id    UUID,
  granted_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, role_id, scope_type, scope_id)
);
CREATE INDEX IF NOT EXISTS idx_user_roles_user  ON user_roles(user_id);
CREATE INDEX IF NOT EXISTS idx_user_roles_role  ON user_roles(role_id);
CREATE INDEX IF NOT EXISTS idx_user_roles_scope ON user_roles(scope_type, scope_id);

-- role_permissions に role_id 列を追加（dual-read 期間: role TEXT も残す）
ALTER TABLE role_permissions ADD COLUMN IF NOT EXISTS role_id UUID REFERENCES roles(id);
CREATE INDEX IF NOT EXISTS idx_role_permissions_role_id ON role_permissions(role_id);

-- 初期シード（既存挙動と完全一致）
INSERT INTO role_permissions (role, permission_key, allowed) VALUES
  -- ダッシュボード
  ('admin','dashboard.sales_summary',true),
  ('admin','dashboard.monthly_forecast',true),
  -- 案件
  ('admin','project.create_edit',true),('secretary','project.create_edit',true),('producer','project.create_edit',true),('producer_director','project.create_edit',true),
  -- 案件・クライアントの新規作成のみ（単価・既存編集は含まない）。director にも開放（migration 2026-08-26_project_create_permission.sql）
  ('admin','project.create',true),('secretary','project.create',true),('producer','project.create',true),('producer_director','project.create',true),('director','project.create',true),
  -- 既存案件の基本情報の修正＋クリエイティブ 0 件の案件の削除（お金の項目は含まない）。director にも開放（migration 2026-12-13_project_edit_basic_permission.sql）
  ('admin','project.edit_basic',true),('secretary','project.edit_basic',true),('producer','project.edit_basic',true),('producer_director','project.edit_basic',true),('director','project.edit_basic',true),
  -- ADR 037: 成果物グループ・単価の編集を director にも開放。承認（確定）は admin のみ（migration 2026-09-03_line_pricing_approval.sql）
  ('admin','project.pricing_edit',true),('secretary','project.pricing_edit',true),('producer','project.pricing_edit',true),('producer_director','project.pricing_edit',true),('director','project.pricing_edit',true),
  ('admin','project.pricing_approve',true),
  ('admin','project.unit_price_view',true),('producer','project.unit_price_view',true),('producer_director','project.unit_price_view',true),
  ('admin','project.fee_view',true),('secretary','project.fee_view',true),
  -- クライアント単価（client_unit_price）の閲覧・編集。
  -- 既定: admin / producer / secretary を許可。producer兼director は producer 行で継承され許可、director単独は対象外。
  -- ※ director単独への漏れを防ぐため producer_director 行・director 行は seed しない（utils/roles.js#roleCodesHavePermission の dual-read 分岐対策）。
  ('admin','project.client_price',true),('producer','project.client_price',true),('secretary','project.client_price',true),
  -- 通知連携先（Slack/Chatwork）の設定。director 以上に開放（migration 2026-08-19_project_notification_edit_permission.sql）
  ('admin','project.notification_edit',true),('secretary','project.notification_edit',true),('producer','project.notification_edit',true),('producer_director','project.notification_edit',true),('director','project.notification_edit',true),
  -- クリエイティブ
  ('admin','creative.all_projects_view',true),('secretary','creative.all_projects_view',true),('producer','creative.all_projects_view',true),('producer_director','creative.all_projects_view',true),
  ('admin','creative.rank_price_column',true),('producer','creative.rank_price_column',true),('producer_director','creative.rank_price_column',true),('director','creative.rank_price_column',true),
  ('admin','creative.csv_import',true),('secretary','creative.csv_import',true),('producer','creative.csv_import',true),('producer_director','creative.csv_import',true),
  -- SOSフラグの他人クリエイティブへの操作権限（編集者/デザイナーは自分の担当のみ可。下位ロールは row レベルで判定）
  ('admin','creative.sos_others',true),('secretary','creative.sos_others',true),('producer','creative.sos_others',true),('producer_director','creative.sos_others',true),('director','creative.sos_others',true),
  -- メンバー
  ('admin','member.list',true),('secretary','member.list',true),('producer','member.list',true),('producer_director','member.list',true),('director','member.list',true),('editor','member.list',true),('designer','member.list',true),
  ('admin','member.edit_password',true),('secretary','member.edit_password',true),
  -- メンバー一覧のメール列の閲覧のみ（編集・PW変更は含まない。migration 2026-11-10_member_view_email_permission.sql）
  ('admin','member.view_email',true),('secretary','member.view_email',true),('producer_director','member.view_email',true),('director','member.view_email',true),
  ('admin','member.deactivate',true),('secretary','member.deactivate',true),
  ('admin','member.delete',true),
  -- チーム
  ('admin','team.manage',true),('secretary','team.manage',true),
  ('admin','team.assign',true),('secretary','team.assign',true),
  -- 請求
  ('admin','invoice.own',true),('secretary','invoice.own',true),('producer','invoice.own',true),('producer_director','invoice.own',true),('director','invoice.own',true),('editor','invoice.own',true),('designer','invoice.own',true),
  ('admin','invoice.all_view',true),('secretary','invoice.all_view',true),
  -- マスター
  ('admin','master.page',true),('secretary','master.page',true),
  ('admin','master.sys_config',true),
  -- システム
  ('admin','system.view_as',true),
  -- 分析・集計（管理者・秘書＋プロデューサー層。migration 2026-08-29_analytics_view_producer.sql）
  ('admin','analytics.view',true),('secretary','analytics.view',true),
  ('producer','analytics.view',true),('producer_director','analytics.view',true),
  -- 分析メニュー: バグ報告件数のみ全ロール開放
  ('admin','analytics.bug_reports.view',true),('secretary','analytics.bug_reports.view',true),
  ('producer','analytics.bug_reports.view',true),('producer_director','analytics.bug_reports.view',true),
  ('director','analytics.bug_reports.view',true),('editor','analytics.bug_reports.view',true),
  ('designer','analytics.bug_reports.view',true),
  -- 分析メニュー: 請求突合チェッカー（経理向け・INV請求と実制作データの乖離検出）。
  -- 請求金額・クライアント別売上を扱うため admin / secretary のみ
  -- （migration 2026-08-29b_analytics_billing_recon_permission.sql）
  ('admin','analytics.billing_recon.view',true),('secretary','analytics.billing_recon.view',true),
  -- 📊 チーム状況（チーム負荷ダッシュボード）。負荷把握は仕事を配る責任者の業務のため
  -- admin + プロデューサー層のみ（メンバー間比較を避ける・migration 2026-08-21_team_load_permission.sql / ADR 033）。
  -- producer_director 行は #1052 以降「兼任者のみ」に適用される合成値 TEXT 行。
  ('admin','team_load.page',true),('producer','team_load.page',true),('producer_director','team_load.page',true)
ON CONFLICT (role, permission_key) DO UPDATE SET allowed = EXCLUDED.allowed;

-- ==================== 請求書明細：自由編集対応（Step 1） ====================
-- invoice_items に明細行として必要な列を追加（既存の creative_id 紐付け行とも共存）
-- 「その他の明細（クリエイティブ非紐付けの自由行）」を許可するため creative_id は nullable。
-- 旧DBに NOT NULL 制約が残っていると自由行の保存が失敗するため明示的に外す（冪等）。
ALTER TABLE invoice_items ALTER COLUMN creative_id DROP NOT NULL;
ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS label TEXT;
ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS quantity NUMERIC DEFAULT 1;
ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS unit TEXT DEFAULT '式';
ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS unit_price INTEGER DEFAULT 0;
ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS sort_order INTEGER DEFAULT 0;

-- 既存データのバックフィル：
-- 1) unit_price が 0 のままの行は total_amount をコピー（quantity=1 前提）
UPDATE invoice_items
   SET unit_price = COALESCE(total_amount, 0)
 WHERE (unit_price IS NULL OR unit_price = 0)
   AND COALESCE(total_amount, 0) > 0;

-- 2) label が NULL の行はクリエイティブ名を埋める（紐付けあり）
UPDATE invoice_items ii
   SET label = COALESCE(c.file_name, '明細') ||
               CASE WHEN c.creative_type IS NOT NULL THEN ' (' || c.creative_type || ')' ELSE '' END
  FROM creatives c
 WHERE ii.creative_id = c.id
   AND ii.label IS NULL;

-- 3) creative 紐付けがない既存行（手動行は今回が初）には汎用ラベル
UPDATE invoice_items
   SET label = '明細'
 WHERE label IS NULL;

-- 4) sort_order を created_at 順で番号付け（同じinvoice内で連番）
WITH numbered AS (
  SELECT id,
         ROW_NUMBER() OVER (PARTITION BY invoice_id ORDER BY created_at, id) - 1 AS rn
    FROM invoice_items
   WHERE sort_order IS NULL OR sort_order = 0
)
UPDATE invoice_items ii
   SET sort_order = numbered.rn
  FROM numbered
 WHERE ii.id = numbered.id;

-- インデックス（invoice_id × sort_order での並び替えを高速化）
CREATE INDEX IF NOT EXISTS idx_invoice_items_invoice_sort
  ON invoice_items(invoice_id, sort_order);

-- ==================== 請求書明細：コスト種別ごとに細分化（Step 1b） ====================
-- 1 invoice_item = 1コスト種別行 へ移行
-- グルーピング表示用に creative_label をキャッシュ
ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS cost_type      TEXT;
ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS creative_label TEXT;

-- 既存行に creative_label をバックフィル（クリエイティブ紐付けあり）
UPDATE invoice_items ii
   SET creative_label = c.file_name
  FROM creatives c
 WHERE ii.creative_id = c.id
   AND ii.creative_label IS NULL
   AND c.file_name IS NOT NULL;

-- 既存の親 invoice_items に対応する invoice_item_details の最初の1件を統合
WITH first_detail AS (
  SELECT DISTINCT ON (iid.invoice_item_id)
         iid.invoice_item_id, iid.cost_type, iid.unit_price, iid.amount
    FROM invoice_item_details iid
    JOIN invoice_items ii ON ii.id = iid.invoice_item_id
   WHERE ii.cost_type IS NULL
     AND COALESCE(iid.amount, 0) > 0
   ORDER BY iid.invoice_item_id, iid.created_at, iid.id
)
UPDATE invoice_items ii
   SET cost_type    = fd.cost_type,
       unit_price   = fd.unit_price,
       total_amount = fd.amount,
       quantity     = COALESCE(ii.quantity, 1),
       unit         = COALESCE(ii.unit, '本'),
       label        = CASE
                        WHEN ii.label IS NULL OR ii.label = ''
                          THEN COALESCE(
                                 CASE fd.cost_type
                                   WHEN 'base_fee'   THEN '編集'
                                   WHEN 'script_fee' THEN '台本作成'
                                   WHEN 'ai_fee'     THEN 'AI生成（ナレーション含む）'
                                   WHEN 'other_fee'  THEN 'その他'
                                   ELSE fd.cost_type
                                 END, '明細')
                        ELSE ii.label
                      END
  FROM first_detail fd
 WHERE ii.id = fd.invoice_item_id;

-- 残りの details を新しい invoice_items 行として展開
INSERT INTO invoice_items (
  invoice_id, creative_id, total_amount, is_special, special_reason,
  label, quantity, unit, unit_price, sort_order, cost_type, creative_label
)
SELECT
  parent.invoice_id,
  parent.creative_id,
  iid.amount,
  parent.is_special,
  parent.special_reason,
  CASE iid.cost_type
    WHEN 'base_fee'   THEN '編集'
    WHEN 'script_fee' THEN '台本作成'
    WHEN 'ai_fee'     THEN 'AI生成（ナレーション含む）'
    WHEN 'other_fee'  THEN 'その他'
    ELSE iid.cost_type
  END,
  1, '本',
  iid.unit_price,
  COALESCE(parent.sort_order, 0)
    + ROW_NUMBER() OVER (PARTITION BY parent.id ORDER BY iid.created_at, iid.id),
  iid.cost_type,
  parent.creative_label
  FROM invoice_item_details iid
  JOIN invoice_items parent ON parent.id = iid.invoice_item_id
 WHERE COALESCE(iid.amount, 0) > 0
   AND parent.cost_type IS NOT NULL
   AND parent.cost_type <> iid.cost_type
   AND NOT EXISTS (
     SELECT 1 FROM invoice_items existing
      WHERE existing.invoice_id  = parent.invoice_id
        AND existing.creative_id IS NOT DISTINCT FROM parent.creative_id
        AND existing.cost_type   = iid.cost_type
        AND existing.id          <> parent.id
   );

-- 影響を受けた請求書の合計を再計算
UPDATE invoices inv
   SET total_amount = sub.sum_amt,
       updated_at   = now()
  FROM (
    SELECT invoice_id, SUM(COALESCE(total_amount, 0)) AS sum_amt
      FROM invoice_items
     GROUP BY invoice_id
  ) sub
 WHERE inv.id = sub.invoice_id
   AND inv.total_amount IS DISTINCT FROM sub.sum_amt;

-- グルーピング表示用インデックス
CREATE INDEX IF NOT EXISTS idx_invoice_items_invoice_creative_sort
  ON invoice_items(invoice_id, creative_id, sort_order);

-- ==================== 請求書明細：単価変更の監査列 ====================
-- 「いくらから いくらに 上げたのか」を後から再現するため、
-- 請求書作成時点での project_rates 由来デフォルト単価と、
-- 変更があった場合の理由を別カラムで保存する。
-- special_reason は creatives.special_payable_reason 由来のフィールドに戻し、
-- 単価変更とは別概念として分離する。
ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS original_unit_price INTEGER;
ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS price_change_reason TEXT;

-- ==================== セキュリティ：全 public テーブルで RLS 有効化 ====================
-- 本アプリは Supabase の service_role キーをサーバー側でのみ使用しており、
-- クライアントから anon キーで Supabase REST API を叩く構成ではない。
-- ただし多重防御として、public スキーマの全テーブルで Row Level Security を
-- 有効化し、ポリシー無し = anon/authenticated 直接アクセスは全拒否とする。
-- service_role はバイパスするので既存アプリ機能には影響しない。
DO $rls_enable$
DECLARE
  t record;
BEGIN
  FOR t IN
    SELECT tablename FROM pg_tables WHERE schemaname = 'public'
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t.tablename);
  END LOOP;
END
$rls_enable$;

-- ==================== invoices.status の CHECK 制約を撤廃 ====================
-- 旧スキーマで draft/issued のみ許可する CHECK 制約があり、submitted への
-- ステータス遷移が「invoices_status_check」違反で失敗していた。
-- アプリ側で遷移ロジックをガードしているため CHECK 制約は不要。
-- (projects_status_check と同じ方針)
ALTER TABLE invoices DROP CONSTRAINT IF EXISTS invoices_status_check;

-- ==================== 全体連絡（アナウンスメント） ====================
-- ダッシュボードに表示される全社員向けの連絡。
-- 投稿者は完了状況（誰がやったか）を一覧で確認できる。
-- 投稿時に system_settings.broadcast_slack_channel_url が設定されていれば
-- そのチャンネルへも自動で同じメッセージを投稿する。
CREATE TABLE IF NOT EXISTS announcements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title TEXT NOT NULL,
  body TEXT,
  posted_by UUID REFERENCES users(id) ON DELETE SET NULL,
  posted_at TIMESTAMPTZ DEFAULT now(),
  deadline_at TIMESTAMPTZ,
  is_active BOOLEAN DEFAULT true,
  slack_pushed_at TIMESTAMPTZ,
  slack_push_result TEXT,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_announcements_active ON announcements(is_active, posted_at DESC);

-- 各メンバーの完了状況。完了ボタンを押した時に1行追加される。
CREATE TABLE IF NOT EXISTS announcement_acks (
  announcement_id UUID NOT NULL REFERENCES announcements(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  done_at TIMESTAMPTZ DEFAULT now(),
  -- 代理完了 (admin/secretary が他メンバーの代わりに完了マークした場合に set)
  proxy_acked_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  proxy_acked_at TIMESTAMPTZ,
  PRIMARY KEY (announcement_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_announcement_acks_user ON announcement_acks(user_id);
CREATE INDEX IF NOT EXISTS idx_announcement_acks_proxy_by
  ON announcement_acks(proxy_acked_by_user_id)
  WHERE proxy_acked_by_user_id IS NOT NULL;

-- ==================== つぶやき機能（社内タイムライン）====================
-- 写真（任意） + 短いコメント + ❤️ いいね のミニ社内 SNS。
-- ダッシュボード上に表示され、90 日で自動的に非表示（ピン留めは永続）。
CREATE TABLE IF NOT EXISTS tweets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL CHECK (char_length(body) <= 280),
  image_data TEXT,
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '90 days'),
  is_pinned BOOLEAN DEFAULT false,
  created_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_tweets_active ON tweets(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_tweets_user ON tweets(user_id);

CREATE TABLE IF NOT EXISTS tweet_likes (
  tweet_id UUID NOT NULL REFERENCES tweets(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ DEFAULT now(),
  PRIMARY KEY (tweet_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_tweet_likes_user ON tweet_likes(user_id);

-- -------- 通知 Phase 1 段階4: つぶやき拡張（B案） --------
-- migrations/2026-05-03_notification_phase4_tweets_rich.sql と同等の定義を schema-sync 用に同期。
-- 既存 tweets を活かし、5種リアクション + コメント + メンション通知を増設する。
ALTER TABLE tweets ADD COLUMN IF NOT EXISTS mentioned_user_ids UUID[] DEFAULT '{}';
ALTER TABLE tweets ADD COLUMN IF NOT EXISTS reaction_count INT NOT NULL DEFAULT 0;
ALTER TABLE tweets ADD COLUMN IF NOT EXISTS comment_count  INT NOT NULL DEFAULT 0;
-- 本文編集機能（PATCH /api/tweets/:id）の編集タイムスタンプ。
-- NULL = 未編集。値が入っていれば UI 側で「（編集済み）」を表示する。
ALTER TABLE tweets ADD COLUMN IF NOT EXISTS edited_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_tweets_mentioned ON tweets USING GIN(mentioned_user_ids);

CREATE TABLE IF NOT EXISTS tweet_reactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tweet_id UUID NOT NULL REFERENCES tweets(id) ON DELETE CASCADE,
  user_id  UUID NOT NULL REFERENCES users(id)  ON DELETE CASCADE,
  reaction_type TEXT NOT NULL CHECK (reaction_type IN ('good','heart','clap','smile','surprised')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tweet_id, user_id, reaction_type)
);
CREATE INDEX IF NOT EXISTS idx_tweet_reactions_tweet ON tweet_reactions(tweet_id);
CREATE INDEX IF NOT EXISTS idx_tweet_reactions_user  ON tweet_reactions(user_id);

CREATE TABLE IF NOT EXISTS tweet_comments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tweet_id UUID NOT NULL REFERENCES tweets(id) ON DELETE CASCADE,
  user_id  UUID NOT NULL REFERENCES users(id)  ON DELETE CASCADE,
  body TEXT NOT NULL CHECK (char_length(body) <= 500),
  mentioned_user_ids UUID[] DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_tweet_comments_tweet ON tweet_comments(tweet_id, created_at);
CREATE INDEX IF NOT EXISTS idx_tweet_comments_mentioned ON tweet_comments USING GIN(mentioned_user_ids);

-- 既存 tweet_likes → tweet_reactions(heart) への冪等コピー
INSERT INTO tweet_reactions (tweet_id, user_id, reaction_type, created_at)
SELECT tweet_id, user_id, 'heart', created_at FROM tweet_likes
ON CONFLICT (tweet_id, user_id, reaction_type) DO NOTHING;

UPDATE tweets t
SET reaction_count = COALESCE(
  (SELECT COUNT(*) FROM tweet_reactions r WHERE r.tweet_id = t.id), 0);
UPDATE tweets t
SET comment_count = COALESCE(
  (SELECT COUNT(*) FROM tweet_comments c WHERE c.tweet_id = t.id AND c.deleted_at IS NULL), 0);

-- リアクション数 / コメント数の自動カウントトリガー
CREATE OR REPLACE FUNCTION update_tweet_reaction_count()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    UPDATE tweets SET reaction_count = reaction_count + 1 WHERE id = NEW.tweet_id;
  ELSIF TG_OP = 'DELETE' THEN
    UPDATE tweets SET reaction_count = GREATEST(reaction_count - 1, 0) WHERE id = OLD.tweet_id;
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS trg_tweet_reactions_count ON tweet_reactions;
CREATE TRIGGER trg_tweet_reactions_count
AFTER INSERT OR DELETE ON tweet_reactions
FOR EACH ROW EXECUTE FUNCTION update_tweet_reaction_count();

CREATE OR REPLACE FUNCTION update_tweet_comment_count()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    UPDATE tweets SET comment_count = comment_count + 1 WHERE id = NEW.tweet_id;
  ELSIF TG_OP = 'UPDATE' AND NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL THEN
    UPDATE tweets SET comment_count = GREATEST(comment_count - 1, 0) WHERE id = NEW.tweet_id;
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS trg_tweet_comments_count ON tweet_comments;
CREATE TRIGGER trg_tweet_comments_count
AFTER INSERT OR UPDATE ON tweet_comments
FOR EACH ROW EXECUTE FUNCTION update_tweet_comment_count();

ALTER TABLE tweet_reactions ENABLE ROW LEVEL SECURITY;
-- ADR 048: 「誰でも SELECT 可」ポリシー (tweet_reactions_select_all) は廃止。anon キーからは読めない。
DROP POLICY IF EXISTS tweet_reactions_select_all ON tweet_reactions;
DROP POLICY IF EXISTS tweet_reactions_insert_own ON tweet_reactions;
CREATE POLICY tweet_reactions_insert_own ON tweet_reactions FOR INSERT WITH CHECK (user_id = auth.uid());
DROP POLICY IF EXISTS tweet_reactions_delete_own ON tweet_reactions;
CREATE POLICY tweet_reactions_delete_own ON tweet_reactions FOR DELETE USING (user_id = auth.uid());

ALTER TABLE tweet_comments ENABLE ROW LEVEL SECURITY;
-- ADR 048: 「誰でも SELECT 可」ポリシー (tweet_comments_select_visible) は廃止。anon キーからは読めない。
DROP POLICY IF EXISTS tweet_comments_select_visible ON tweet_comments;
DROP POLICY IF EXISTS tweet_comments_insert_own ON tweet_comments;
CREATE POLICY tweet_comments_insert_own ON tweet_comments FOR INSERT WITH CHECK (user_id = auth.uid());
DROP POLICY IF EXISTS tweet_comments_update_own ON tweet_comments;
CREATE POLICY tweet_comments_update_own ON tweet_comments FOR UPDATE USING (user_id = auth.uid());

DO $$
BEGIN
  BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE tweets;
  EXCEPTION WHEN duplicate_object THEN NULL; WHEN undefined_object THEN NULL; END;
  BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE tweet_reactions;
  EXCEPTION WHEN duplicate_object THEN NULL; WHEN undefined_object THEN NULL; END;
  BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE tweet_comments;
  EXCEPTION WHEN duplicate_object THEN NULL; WHEN undefined_object THEN NULL; END;
END $$;

-- ==================== users 個人情報カラム（過去の commit 50a1a3e で
--   コードだけ追加され、本番DBへ反映されていなかったカラムを補完） ====================
-- これが無いと PUT /api/members/:id が "column ... does not exist" で失敗し、
-- メンバー編集が「保存しても反映されない」バグになる（feedback batch 002）。
ALTER TABLE users ADD COLUMN IF NOT EXISTS nickname            TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS note                TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS bank_name           TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS bank_code           TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS branch_name         TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS branch_code         TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS account_type        TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS account_number      TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS account_holder_kana TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS phone               TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS postal_code         TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS address             TEXT;

-- ==================== users 休日曜日（feedback batch 002） ====================
-- 「土曜日が基本仕事」など、メンバーごとに休日にあたる曜日を設定できるようにする。
-- weekday_hours / weekend_hours は既存の時間帯設定（残す）。本カラムは「曜日カレンダー
-- 上で休日扱いにする日」のリスト。既定は土日（[0,6] = 日, 土）。
-- 配列は ISO 風 0=日, 1=月, ... 6=土。
ALTER TABLE users ADD COLUMN IF NOT EXISTS holiday_weekdays JSONB DEFAULT '[0,6]'::jsonb;

-- ==================== users カメラマン機材情報（feedback batch 002） ====================
-- 撮影系メンバーが「使用カメラ機種」「三脚」「照明」を登録できる欄。
-- すべて任意 TEXT。空文字 / NULL = 未登録。
ALTER TABLE users ADD COLUMN IF NOT EXISTS camera_model TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS tripod_info  TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS lighting_info TEXT;

-- ==================== 適格請求書発行事業者 登録番号（インボイス制度） ====================
-- (migrations/2026-05-05_invoice_registration_number.sql)
-- 形式: 「T + 半角数字13桁」。NULL 許容（免税事業者・未登録）。
-- アプリ層で /^T\d{13}$/ バリデーション。
ALTER TABLE users   ADD COLUMN IF NOT EXISTS invoice_registration_number TEXT;
ALTER TABLE clients ADD COLUMN IF NOT EXISTS invoice_registration_number TEXT;

-- ==================== users クリエイティブ画面の初期表示タブ ====================
-- (migrations/2026-05-04_users_default_creative_tab.sql)
-- 値: 'all' / 'video' / 'design' / NULL（NULL はロール準拠フォールバック）
-- CHECK 制約は付けない（将来タブが増える想定のため柔軟に）。
ALTER TABLE users ADD COLUMN IF NOT EXISTS default_creative_tab TEXT;

-- ==================== users クリエイティブ画面の初期表示状態（フィルター10種） ====================
-- (migrations/2026-05-05_users_creative_default_filters.sql)
-- メンバーマスターで「ビュー / 表示モード / グルーピング / 期間 / 詳細フィルター（4チェック）/
-- ステータス pill / ボール種別 pill」の初期値を持てるようにする。すべて nullable で、
-- NULL の場合はフロント側のハードコード既定値にフォールバック。
ALTER TABLE users ADD COLUMN IF NOT EXISTS creative_default_view              TEXT;     -- 'all' / 'mine' / 'ball'
ALTER TABLE users ADD COLUMN IF NOT EXISTS creative_default_view_mode         TEXT;     -- 'gantt' / 'list'
ALTER TABLE users ADD COLUMN IF NOT EXISTS creative_default_group_mode        TEXT;     -- 'project' / 'client' / 'assignee' / 'team'
ALTER TABLE users ADD COLUMN IF NOT EXISTS creative_default_range             TEXT;     -- 'week' / '2week' / 'month' / '2month'
ALTER TABLE users ADD COLUMN IF NOT EXISTS creative_default_include_ended     BOOLEAN;
ALTER TABLE users ADD COLUMN IF NOT EXISTS creative_default_include_delivered BOOLEAN;
ALTER TABLE users ADD COLUMN IF NOT EXISTS creative_default_delayed_only      BOOLEAN;
ALTER TABLE users ADD COLUMN IF NOT EXISTS creative_default_sos_only          BOOLEAN;
ALTER TABLE users ADD COLUMN IF NOT EXISTS creative_default_statuses          JSONB;    -- 文字列配列（NULL = 全選択）
ALTER TABLE users ADD COLUMN IF NOT EXISTS creative_default_ball_types        JSONB;    -- 'editor'/'D'/'P'/'client' の配列（NULL = 全選択）

-- ==================== 案件収支（Project Accounting）— Step A ====================
-- 詳細は docs/project_accounting_design_ja.md
-- スタンドアロン migration: migrations/2026-05-02_project_accounting_step_a.sql
-- 既存テーブルは無変更。トリガで invoice_items / invoices から自動連携。

-- invoices.invoice_type は本番DBに既に存在するが定義漏れがあったため明示
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS invoice_type TEXT;

-- 案件収支台帳（1 project : 1 row）
CREATE TABLE IF NOT EXISTS project_finance_books (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL UNIQUE REFERENCES projects(id) ON DELETE CASCADE,
  contract_total INTEGER DEFAULT 0,
  estimated_revenue INTEGER DEFAULT 0,
  estimated_cost INTEGER DEFAULT 0,
  actual_revenue INTEGER DEFAULT 0,
  actual_cost INTEGER DEFAULT 0,
  status TEXT DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  closed_at TIMESTAMPTZ,
  note TEXT,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_project_finance_books_project ON project_finance_books(project_id);

-- 案件タイプ別の入力プロファイル（HP/LP/動画ごとに可変）と正規化メトリクス
CREATE TABLE IF NOT EXISTS project_input_profiles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL UNIQUE REFERENCES projects(id) ON DELETE CASCADE,
  project_type TEXT NOT NULL DEFAULT 'other'
    CHECK (project_type IN ('video', 'hp', 'lp', 'other')),
  input_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  normalized_metrics JSONB NOT NULL DEFAULT '{}'::jsonb,
  raw_request_text TEXT,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_project_input_profiles_type ON project_input_profiles(project_type);

-- 見積（バージョン別）
CREATE TABLE IF NOT EXISTS project_estimates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  version INTEGER NOT NULL DEFAULT 1,
  title TEXT,
  total_amount INTEGER DEFAULT 0,
  status TEXT DEFAULT 'draft'
    CHECK (status IN ('draft', 'sent', 'accepted', 'rejected', 'archived')),
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  note TEXT,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE(project_id, version)
);
CREATE INDEX IF NOT EXISTS idx_project_estimates_project ON project_estimates(project_id, version DESC);

-- 見積明細
CREATE TABLE IF NOT EXISTS project_estimate_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  estimate_id UUID NOT NULL REFERENCES project_estimates(id) ON DELETE CASCADE,
  category TEXT,
  label TEXT NOT NULL,
  quantity NUMERIC(10,2) DEFAULT 1,
  unit TEXT,
  unit_price INTEGER DEFAULT 0,
  amount INTEGER DEFAULT 0,
  sort_order INTEGER DEFAULT 0,
  note TEXT,
  created_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_project_estimate_items_estimate ON project_estimate_items(estimate_id, sort_order);

-- 原価エントリ（invoice_items 自動連携 + 手入力可）
CREATE TABLE IF NOT EXISTS project_cost_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  source TEXT NOT NULL DEFAULT 'manual'
    CHECK (source IN ('manual', 'invoice_item')),
  source_invoice_item_id UUID REFERENCES invoice_items(id) ON DELETE CASCADE,
  source_invoice_id UUID REFERENCES invoices(id) ON DELETE SET NULL,
  cost_type TEXT,
  label TEXT,
  amount INTEGER NOT NULL DEFAULT 0,
  occurred_on DATE,
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  note TEXT,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_project_cost_entries_project ON project_cost_entries(project_id, occurred_on DESC);
CREATE UNIQUE INDEX IF NOT EXISTS uq_project_cost_entries_invoice_item
  ON project_cost_entries(source_invoice_item_id)
  WHERE source_invoice_item_id IS NOT NULL;

-- 売上エントリ（client invoice 自動連携 + 手入力可）
CREATE TABLE IF NOT EXISTS project_revenue_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  source TEXT NOT NULL DEFAULT 'manual'
    CHECK (source IN ('manual', 'client_invoice')),
  source_invoice_id UUID REFERENCES invoices(id) ON DELETE CASCADE,
  revenue_type TEXT,
  label TEXT,
  amount INTEGER NOT NULL DEFAULT 0,
  occurred_on DATE,
  client_id UUID REFERENCES clients(id) ON DELETE SET NULL,
  note TEXT,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_project_revenue_entries_project ON project_revenue_entries(project_id, occurred_on DESC);
CREATE UNIQUE INDEX IF NOT EXISTS uq_project_revenue_entries_invoice
  ON project_revenue_entries(source_invoice_id)
  WHERE source_invoice_id IS NOT NULL;

-- ==================== 案件収支：トリガ関数 ====================

CREATE OR REPLACE FUNCTION sync_cost_entry_from_invoice_item() RETURNS TRIGGER AS $$
DECLARE
  v_project_id   UUID;
  v_invoice_type TEXT;
BEGIN
  IF NEW.invoice_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT i.project_id, i.invoice_type
    INTO v_project_id, v_invoice_type
    FROM invoices i
   WHERE i.id = NEW.invoice_id;

  IF v_invoice_type = 'client' THEN
    DELETE FROM project_cost_entries WHERE source_invoice_item_id = NEW.id;
    RETURN NEW;
  END IF;

  IF v_project_id IS NULL THEN
    RETURN NEW;
  END IF;

  IF EXISTS (SELECT 1 FROM project_cost_entries WHERE source_invoice_item_id = NEW.id) THEN
    UPDATE project_cost_entries
       SET project_id        = v_project_id,
           source_invoice_id = NEW.invoice_id,
           cost_type         = COALESCE(NEW.cost_type, cost_type),
           label             = COALESCE(NEW.label, label),
           amount            = COALESCE(NEW.total_amount, 0),
           updated_at        = now()
     WHERE source_invoice_item_id = NEW.id;
  ELSE
    INSERT INTO project_cost_entries (
      project_id, source, source_invoice_item_id, source_invoice_id,
      cost_type, label, amount
    ) VALUES (
      v_project_id, 'invoice_item', NEW.id, NEW.invoice_id,
      NEW.cost_type, NEW.label, COALESCE(NEW.total_amount, 0)
    );
  END IF;

  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'sync_cost_entry_from_invoice_item failed (invoice_item_id=%): %', NEW.id, SQLERRM;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION delete_cost_entry_from_invoice_item() RETURNS TRIGGER AS $$
BEGIN
  DELETE FROM project_cost_entries WHERE source_invoice_item_id = OLD.id;
  RETURN OLD;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'delete_cost_entry_from_invoice_item failed (invoice_item_id=%): %', OLD.id, SQLERRM;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION sync_revenue_entry_from_invoice() RETURNS TRIGGER AS $$
DECLARE
  v_client_id UUID;
BEGIN
  IF NEW.invoice_type IS DISTINCT FROM 'client' THEN
    DELETE FROM project_revenue_entries WHERE source_invoice_id = NEW.id;
    RETURN NEW;
  END IF;

  IF NEW.project_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT p.client_id INTO v_client_id FROM projects p WHERE p.id = NEW.project_id;

  IF EXISTS (SELECT 1 FROM project_revenue_entries WHERE source_invoice_id = NEW.id) THEN
    UPDATE project_revenue_entries
       SET project_id  = NEW.project_id,
           amount      = COALESCE(NEW.total_amount, 0),
           client_id   = v_client_id,
           updated_at  = now()
     WHERE source_invoice_id = NEW.id;
  ELSE
    INSERT INTO project_revenue_entries (
      project_id, source, source_invoice_id, revenue_type,
      label, amount, occurred_on, client_id
    ) VALUES (
      NEW.project_id, 'client_invoice', NEW.id, 'lump_sum',
      NEW.invoice_number, COALESCE(NEW.total_amount, 0),
      COALESCE(NEW.issued_at::date, CURRENT_DATE), v_client_id
    );
  END IF;

  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'sync_revenue_entry_from_invoice failed (invoice_id=%): %', NEW.id, SQLERRM;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION delete_revenue_entry_from_invoice() RETURNS TRIGGER AS $$
BEGIN
  DELETE FROM project_revenue_entries WHERE source_invoice_id = OLD.id;
  RETURN OLD;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'delete_revenue_entry_from_invoice failed (invoice_id=%): %', OLD.id, SQLERRM;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

-- ==================== 案件収支：トリガ ====================

DROP TRIGGER IF EXISTS tr_invoice_items_to_cost ON invoice_items;
CREATE TRIGGER tr_invoice_items_to_cost
  AFTER INSERT OR UPDATE OF invoice_id, total_amount, cost_type, label
  ON invoice_items
  FOR EACH ROW
  EXECUTE FUNCTION sync_cost_entry_from_invoice_item();

DROP TRIGGER IF EXISTS tr_invoice_items_to_cost_del ON invoice_items;
CREATE TRIGGER tr_invoice_items_to_cost_del
  AFTER DELETE
  ON invoice_items
  FOR EACH ROW
  EXECUTE FUNCTION delete_cost_entry_from_invoice_item();

DROP TRIGGER IF EXISTS tr_invoices_to_revenue ON invoices;
CREATE TRIGGER tr_invoices_to_revenue
  AFTER INSERT OR UPDATE OF project_id, total_amount, invoice_type, issued_at
  ON invoices
  FOR EACH ROW
  EXECUTE FUNCTION sync_revenue_entry_from_invoice();

DROP TRIGGER IF EXISTS tr_invoices_to_revenue_del ON invoices;
CREATE TRIGGER tr_invoices_to_revenue_del
  AFTER DELETE
  ON invoices
  FOR EACH ROW
  EXECUTE FUNCTION delete_revenue_entry_from_invoice();

-- ==================== 案件収支：バックフィル ====================

INSERT INTO project_finance_books (project_id)
SELECT p.id
  FROM projects p
 WHERE NOT EXISTS (
   SELECT 1 FROM project_finance_books fb WHERE fb.project_id = p.id
 );

INSERT INTO project_cost_entries (
  project_id, source, source_invoice_item_id, source_invoice_id,
  cost_type, label, amount
)
SELECT
  i.project_id, 'invoice_item', ii.id, ii.invoice_id,
  ii.cost_type, ii.label, COALESCE(ii.total_amount, 0)
  FROM invoice_items ii
  JOIN invoices i ON i.id = ii.invoice_id
 WHERE i.project_id IS NOT NULL
   AND (i.invoice_type IS NULL OR i.invoice_type <> 'client')
   AND NOT EXISTS (
     SELECT 1 FROM project_cost_entries pce
      WHERE pce.source_invoice_item_id = ii.id
   );

INSERT INTO project_revenue_entries (
  project_id, source, source_invoice_id, revenue_type,
  label, amount, occurred_on, client_id
)
SELECT
  i.project_id, 'client_invoice', i.id, 'lump_sum',
  i.invoice_number, COALESCE(i.total_amount, 0),
  COALESCE(i.issued_at::date, CURRENT_DATE), p.client_id
  FROM invoices i
  LEFT JOIN projects p ON p.id = i.project_id
 WHERE i.invoice_type = 'client'
   AND i.project_id IS NOT NULL
   AND NOT EXISTS (
     SELECT 1 FROM project_revenue_entries pre
      WHERE pre.source_invoice_id = i.id
   );

-- ==================== 案件収支 V2: 契約タイプ ====================
-- 詳細: migrations/2026-05-02_project_accounting_v2_contract_type.sql
-- 加算のみ・既存無影響・ロールバック容易（カラム残置で問題なし）
ALTER TABLE project_finance_books
  ADD COLUMN IF NOT EXISTS contract_type TEXT DEFAULT 'fixed'
  CHECK (contract_type IN ('fixed', 'per_unit', 'mixed'));
ALTER TABLE project_finance_books
  ADD COLUMN IF NOT EXISTS planned_unit_count INTEGER;
CREATE INDEX IF NOT EXISTS idx_project_finance_books_contract_type
  ON project_finance_books(contract_type);

-- ==================== 案件収支 Phase A: 見積書フィールド ====================
-- 詳細: migrations/2026-05-02_project_estimates_invoice_like_fields.sql
ALTER TABLE project_estimates ADD COLUMN IF NOT EXISTS issue_date DATE;
ALTER TABLE project_estimates ADD COLUMN IF NOT EXISTS valid_until DATE;
ALTER TABLE project_estimates ADD COLUMN IF NOT EXISTS recipient_name TEXT;
ALTER TABLE project_estimates ADD COLUMN IF NOT EXISTS honorific TEXT DEFAULT '御中'
  CHECK (honorific IS NULL OR honorific IN ('御中', '様', ''));
ALTER TABLE project_estimates ADD COLUMN IF NOT EXISTS estimate_number TEXT;
CREATE INDEX IF NOT EXISTS idx_project_estimates_estimate_number
  ON project_estimates(estimate_number)
  WHERE estimate_number IS NOT NULL;

-- ==================== 品目名マスター（見積明細のクイック選択用） ====================
-- 詳細: migrations/2026-05-02_item_name_master.sql
CREATE TABLE IF NOT EXISTS item_name_master (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  category TEXT NOT NULL CHECK (category IN ('video', 'design')),
  name TEXT NOT NULL,
  default_unit TEXT,
  default_unit_price INTEGER,
  sort_order INTEGER DEFAULT 0,
  is_active BOOLEAN DEFAULT true,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);
ALTER TABLE item_name_master ADD COLUMN IF NOT EXISTS default_unit_price INTEGER;
CREATE INDEX IF NOT EXISTS idx_item_name_master_active
  ON item_name_master(is_active, category, sort_order);
CREATE UNIQUE INDEX IF NOT EXISTS uq_item_name_master_category_name
  ON item_name_master(category, name);

-- ============================================================
-- クライアント削除監査ログ
-- 詳細: migrations/2026-05-02_client_deletion_logs.sql
-- 親 clients は削除されるため、外部参照は持たず スナップショット で残す。
-- ============================================================
CREATE TABLE IF NOT EXISTS client_deletion_logs (
  id           BIGSERIAL PRIMARY KEY,
  client_id    UUID,
  client_name  TEXT NOT NULL,
  client_short TEXT,
  reason       TEXT NOT NULL,
  deleted_by   UUID,
  deleted_by_name TEXT,
  related_projects_count INT DEFAULT 0,
  deleted_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_client_deletion_logs_deleted_at
  ON client_deletion_logs(deleted_at DESC);

-- ============================================================
-- 案件削除監査ログ
-- 詳細: migrations/2026-05-03_project_deletion_logs.sql
-- 親 projects は削除されるため、外部参照は持たず スナップショット で残す。
-- ============================================================
CREATE TABLE IF NOT EXISTS project_deletion_logs (
  id              BIGSERIAL PRIMARY KEY,
  project_id      UUID,
  project_name    TEXT NOT NULL,
  client_id       UUID,
  client_name     TEXT,
  reason          TEXT NOT NULL,
  deleted_by      UUID,
  deleted_by_name TEXT,
  related_creatives_count INT DEFAULT 0,
  deleted_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_project_deletion_logs_deleted_at
  ON project_deletion_logs(deleted_at DESC);

-- ============================================================
-- クリエイティブ事後修正監査ログ
-- 詳細: migrations/2026-05-05_creative_edit_logs.sql
-- 役割: 案件取り違え等で後から付け替えた場合の「誰が・いつ・何を・どう変えたか・なぜ」を記録
-- ============================================================
CREATE TABLE IF NOT EXISTS creative_edit_logs (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  creative_id     UUID NOT NULL REFERENCES creatives(id) ON DELETE CASCADE,
  edited_by       UUID REFERENCES users(id) ON DELETE SET NULL,
  edited_by_name  TEXT,
  edited_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  field_name      TEXT NOT NULL,
  old_value       TEXT,
  new_value       TEXT,
  reason          TEXT
);
CREATE INDEX IF NOT EXISTS idx_creative_edit_logs_creative
  ON creative_edit_logs(creative_id, edited_at DESC);
CREATE INDEX IF NOT EXISTS idx_creative_edit_logs_edited_at
  ON creative_edit_logs(edited_at DESC);

-- ============================================================
-- 通知機能 Phase 1 段階1 — 通知基盤
-- 詳細: migrations/2026-05-03_notification_phase1.sql
-- 役割: notification_logs / notification_settings / posts / post_reactions / post_comments
--      + creatives.ball_holder_id 列 + RLS + トリガー + Realtime publication 登録
-- ============================================================

-- notification_logs（通知本体）
-- send_mode/scheduled_send_at/delivered_at/cancelled_* は migrations/2026-05-05_notification_scheduled_send.sql で追加。
-- スコープA（人が能動的に出す通知）の予約配信に使用。システム自動通知は send_mode='immediate' のまま。
CREATE TABLE IF NOT EXISTS notification_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  notification_type TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT,
  link_url TEXT,
  meta JSONB DEFAULT '{}'::jsonb,
  is_read BOOLEAN NOT NULL DEFAULT false,
  read_at TIMESTAMPTZ,
  sender_id UUID REFERENCES users(id) ON DELETE SET NULL,
  send_mode TEXT NOT NULL DEFAULT 'immediate' CHECK (send_mode IN ('immediate','scheduled')),
  scheduled_send_at TIMESTAMPTZ NULL,
  delivered_at TIMESTAMPTZ NULL,
  cancelled_at TIMESTAMPTZ NULL,
  cancelled_by UUID NULL REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- 新環境向け: 既存レコードがあれば delivered_at を created_at で埋める（migration と同じバックフィル）
UPDATE notification_logs
   SET delivered_at = created_at
 WHERE delivered_at IS NULL
   AND cancelled_at IS NULL
   AND (send_mode IS NULL OR send_mode = 'immediate');
CREATE INDEX IF NOT EXISTS idx_notification_logs_user_unread
  ON notification_logs(user_id, is_read, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notification_logs_user_created
  ON notification_logs(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notification_logs_type
  ON notification_logs(notification_type);
-- 配信ワーカが「未配信・未キャンセル・予定時刻到来」を引くための部分インデックス
CREATE INDEX IF NOT EXISTS idx_notification_logs_pending_delivery
  ON notification_logs (scheduled_send_at)
  WHERE delivered_at IS NULL AND cancelled_at IS NULL;
-- 受信者向け一覧用（配信済みのみ）
CREATE INDEX IF NOT EXISTS idx_notification_logs_user_delivered
  ON notification_logs (user_id, created_at DESC)
  WHERE delivered_at IS NOT NULL AND cancelled_at IS NULL;
-- 差出人視点「自分の予約一覧」用
CREATE INDEX IF NOT EXISTS idx_notification_logs_sender_pending
  ON notification_logs (sender_id, scheduled_send_at)
  WHERE delivered_at IS NULL AND cancelled_at IS NULL;

-- notification_settings（受信ON/OFF設定。本人がメンバー編集モーダルの「通知」タブで変更・ADR 043）
--   既定 OFF: ball_returned（creative_status と二重）/ creative_registered（admin・秘書に 1 日 10 件超）
--   列の一覧・既定値・UI ラベルは utils/notification-settings.js が正
CREATE TABLE IF NOT EXISTS notification_settings (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  ball_returned_enabled BOOLEAN NOT NULL DEFAULT false,
  global_enabled BOOLEAN NOT NULL DEFAULT true,
  mention_enabled BOOLEAN NOT NULL DEFAULT true,
  post_reaction_enabled BOOLEAN NOT NULL DEFAULT true,
  post_comment_enabled BOOLEAN NOT NULL DEFAULT true,
  sos_enabled BOOLEAN NOT NULL DEFAULT true,
  deadline_enabled BOOLEAN NOT NULL DEFAULT true,
  assignment_enabled BOOLEAN NOT NULL DEFAULT true,
  invoice_enabled BOOLEAN NOT NULL DEFAULT true,
  browser_notification BOOLEAN NOT NULL DEFAULT false,
  creative_registered_enabled BOOLEAN NOT NULL DEFAULT false,
  portfolio_reaction_enabled BOOLEAN NOT NULL DEFAULT true,
  portfolio_comment_enabled BOOLEAN NOT NULL DEFAULT true,
  creative_status_enabled BOOLEAN NOT NULL DEFAULT true,
  creative_comment_enabled BOOLEAN NOT NULL DEFAULT true,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO notification_settings (user_id)
SELECT id FROM users
ON CONFLICT (user_id) DO NOTHING;

-- posts（つぶやき）
CREATE TABLE IF NOT EXISTS posts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL CHECK (char_length(body) <= 1000),
  mentioned_user_ids UUID[] DEFAULT '{}',
  reaction_count INT NOT NULL DEFAULT 0,
  comment_count INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_posts_created
  ON posts(created_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_posts_user
  ON posts(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_posts_mentioned
  ON posts USING GIN(mentioned_user_ids);

-- post_reactions
CREATE TABLE IF NOT EXISTS post_reactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id UUID NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reaction_type TEXT NOT NULL CHECK (reaction_type IN ('good','heart','clap','smile','surprised')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (post_id, user_id, reaction_type)
);
CREATE INDEX IF NOT EXISTS idx_post_reactions_post ON post_reactions(post_id);

-- post_comments
CREATE TABLE IF NOT EXISTS post_comments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id UUID NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL CHECK (char_length(body) <= 500),
  mentioned_user_ids UUID[] DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_post_comments_post
  ON post_comments(post_id, created_at);

-- creatives.ball_holder_id（現ボール保持者キャッシュ）
ALTER TABLE creatives
  ADD COLUMN IF NOT EXISTS ball_holder_id UUID REFERENCES users(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_creatives_ball_holder
  ON creatives(ball_holder_id);

-- RLS
ALTER TABLE notification_logs ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS notification_select_own ON notification_logs;
CREATE POLICY notification_select_own ON notification_logs
  FOR SELECT USING (user_id = auth.uid());
DROP POLICY IF EXISTS notification_update_own ON notification_logs;
CREATE POLICY notification_update_own ON notification_logs
  FOR UPDATE USING (user_id = auth.uid());

ALTER TABLE notification_settings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS notification_settings_select_own ON notification_settings;
CREATE POLICY notification_settings_select_own ON notification_settings
  FOR SELECT USING (user_id = auth.uid());
DROP POLICY IF EXISTS notification_settings_update_own ON notification_settings;
CREATE POLICY notification_settings_update_own ON notification_settings
  FOR UPDATE USING (user_id = auth.uid());

ALTER TABLE posts ENABLE ROW LEVEL SECURITY;
-- ADR 048: 「誰でも SELECT 可」ポリシー (posts_select_all) は廃止。anon キーからは読めない。
DROP POLICY IF EXISTS posts_select_all ON posts;
DROP POLICY IF EXISTS posts_insert_own ON posts;
CREATE POLICY posts_insert_own ON posts
  FOR INSERT WITH CHECK (user_id = auth.uid());
DROP POLICY IF EXISTS posts_update_own ON posts;
CREATE POLICY posts_update_own ON posts
  FOR UPDATE USING (user_id = auth.uid());

ALTER TABLE post_reactions ENABLE ROW LEVEL SECURITY;
-- ADR 048: 「誰でも SELECT 可」ポリシー (post_reactions_select_all) は廃止。anon キーからは読めない。
DROP POLICY IF EXISTS post_reactions_select_all ON post_reactions;
DROP POLICY IF EXISTS post_reactions_insert_own ON post_reactions;
CREATE POLICY post_reactions_insert_own ON post_reactions
  FOR INSERT WITH CHECK (user_id = auth.uid());
DROP POLICY IF EXISTS post_reactions_delete_own ON post_reactions;
CREATE POLICY post_reactions_delete_own ON post_reactions
  FOR DELETE USING (user_id = auth.uid());

ALTER TABLE post_comments ENABLE ROW LEVEL SECURITY;
-- ADR 048: 「誰でも SELECT 可」ポリシー (post_comments_select_all) は廃止。anon キーからは読めない。
DROP POLICY IF EXISTS post_comments_select_all ON post_comments;
DROP POLICY IF EXISTS post_comments_insert_own ON post_comments;
CREATE POLICY post_comments_insert_own ON post_comments
  FOR INSERT WITH CHECK (user_id = auth.uid());
DROP POLICY IF EXISTS post_comments_update_own ON post_comments;
CREATE POLICY post_comments_update_own ON post_comments
  FOR UPDATE USING (user_id = auth.uid());

-- トリガー: ball_holder_id 変化で自動通知発火
CREATE OR REPLACE FUNCTION notify_ball_returned()
RETURNS TRIGGER AS $$
DECLARE
  v_enabled BOOLEAN;
BEGIN
  -- ADR 043: 受信者の notification_settings.ball_returned_enabled を尊重（設定行が無ければ既定 OFF）。
  -- 配信済み（send_mode='immediate', delivered_at=now()）で INSERT しないと受信箱に出ない。
  IF NEW.ball_holder_id IS DISTINCT FROM OLD.ball_holder_id
     AND NEW.ball_holder_id IS NOT NULL THEN
    SELECT ball_returned_enabled INTO v_enabled
      FROM notification_settings
     WHERE user_id = NEW.ball_holder_id;
    IF COALESCE(v_enabled, false) THEN
      INSERT INTO notification_logs (
        user_id, notification_type, title, body, link_url, meta, sender_id, send_mode, delivered_at
      ) VALUES (
        NEW.ball_holder_id,
        'ball_returned',
        'ボールが返ってきました',
        COALESCE(NEW.file_name, 'クリエイティブ') || 'のボールが返ってきました',
        '/creatives/' || NEW.id,
        jsonb_build_object(
          'creative_id', NEW.id,
          'creative_name', NEW.file_name,
          'previous_status', OLD.status,
          'new_status', NEW.status
        ),
        OLD.ball_holder_id,
        'immediate',
        now()
      );
    END IF;
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_creatives_ball_returned ON creatives;
CREATE TRIGGER trg_creatives_ball_returned
AFTER UPDATE OF ball_holder_id ON creatives
FOR EACH ROW EXECUTE FUNCTION notify_ball_returned();

-- トリガー: posts のリアクション数自動カウント
CREATE OR REPLACE FUNCTION update_post_reaction_count()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    UPDATE posts SET reaction_count = reaction_count + 1
    WHERE id = NEW.post_id;
  ELSIF TG_OP = 'DELETE' THEN
    UPDATE posts SET reaction_count = GREATEST(reaction_count - 1, 0)
    WHERE id = OLD.post_id;
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS trg_post_reactions_count ON post_reactions;
CREATE TRIGGER trg_post_reactions_count
AFTER INSERT OR DELETE ON post_reactions
FOR EACH ROW EXECUTE FUNCTION update_post_reaction_count();

-- トリガー: posts のコメント数自動カウント
CREATE OR REPLACE FUNCTION update_post_comment_count()
RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    UPDATE posts SET comment_count = comment_count + 1
    WHERE id = NEW.post_id;
  ELSIF TG_OP = 'UPDATE'
        AND NEW.deleted_at IS NOT NULL
        AND OLD.deleted_at IS NULL THEN
    UPDATE posts SET comment_count = GREATEST(comment_count - 1, 0)
    WHERE id = NEW.post_id;
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS trg_post_comments_count ON post_comments;
CREATE TRIGGER trg_post_comments_count
AFTER INSERT OR UPDATE ON post_comments
FOR EACH ROW EXECUTE FUNCTION update_post_comment_count();

-- Supabase Realtime publication 登録（重複は無視）
DO $$
BEGIN
  BEGIN
    ALTER PUBLICATION supabase_realtime ADD TABLE notification_logs;
  EXCEPTION
    WHEN duplicate_object THEN NULL;
    WHEN undefined_object THEN NULL;
  END;
  BEGIN
    ALTER PUBLICATION supabase_realtime ADD TABLE posts;
  EXCEPTION
    WHEN duplicate_object THEN NULL;
    WHEN undefined_object THEN NULL;
  END;
END $$;

-- ==================== project_tags ====================
-- 案件×タグ の多対多。主カテゴリ (projects.primary_category_id) と併用する補助タグ。
-- migration: 2026-05-05_project_categories_and_tags.sql
CREATE TABLE IF NOT EXISTS project_tags (
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  tag        TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (project_id, tag)
);
CREATE INDEX IF NOT EXISTS idx_project_tags_tag        ON project_tags(tag);
CREATE INDEX IF NOT EXISTS idx_project_tags_project_id ON project_tags(project_id);
ALTER TABLE project_tags ENABLE ROW LEVEL SECURITY;

-- ==================== project_estimate_lines (ADR 002 + 004 + 005) ====================
-- 詳細: docs/design/decisions/002-estimate-lines-unify-deliverable-rates.md
--       docs/design/decisions/004-pricing-extensibility.md
--       docs/design/decisions/005-estimate-deliverable-lifecycle.md
-- migration: migrations/2026-05-06_estimate_lines_and_fixed_items.sql
--
-- 見積行と deliverable を一本化する縦持ちテーブル（Stage 1 では新設のみ、
-- 旧 project_rates / project_category_rates / project_director_rates / project_producer_rates /
-- project_sub_directors / project_sub_producers / project_rate_extras / project_client_fees からの
-- データ移行は Stage 2 で別 migration で実施）。
-- Stage 2 (2026-05-06_migrate_rates_to_lines.sql) で旧 rates 系から自動バックフィル済み。
--   - project_rates, project_director_rates, project_producer_rates → lines + line_costs
--   - project_rate_extras → project_fixed_items(item_type='expense')
--   - project_client_fees.{video|design}_unit_price → lines.client_unit_price
--   - project_client_fees.fixed_budget (use_fixed_budget=TRUE) → project_fixed_items(item_type='revenue')
--   - creatives.line_id は (project_id, category_id) + rank で best-effort バックフィル
CREATE TABLE IF NOT EXISTS project_estimate_lines (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id         UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  category_id        UUID REFERENCES creative_categories(id),
  name               TEXT,
  planned_count      INTEGER NOT NULL DEFAULT 0,
  client_unit_price  INTEGER NOT NULL DEFAULT 0,
  sort_order         INTEGER,
  currency           CHAR(3) NOT NULL DEFAULT 'JPY',
  tax_included       BOOLEAN NOT NULL DEFAULT TRUE,
  -- ADR 005: draft|estimated|contracted|in_progress|delivered|cancelled|rejected
  status             TEXT NOT NULL DEFAULT 'draft',
  status_changed_at  TIMESTAMPTZ,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- ADR 037: 単価の承認状態。承認権限を持たない人の作成/変更は pending（値は有効なまま）
  pricing_approval      TEXT NOT NULL DEFAULT 'approved' CHECK (pricing_approval IN ('approved', 'pending')),
  pricing_requested_by  UUID REFERENCES users(id) ON DELETE SET NULL,
  pricing_requested_at  TIMESTAMPTZ,
  pricing_prev_snapshot JSONB,
  pricing_approved_by   UUID REFERENCES users(id) ON DELETE SET NULL,
  pricing_approved_at   TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_pel_project  ON project_estimate_lines(project_id);
CREATE INDEX IF NOT EXISTS idx_pel_pricing_pending ON project_estimate_lines (pricing_requested_at DESC) WHERE pricing_approval = 'pending';
CREATE INDEX IF NOT EXISTS idx_pel_status   ON project_estimate_lines(status);
CREATE INDEX IF NOT EXISTS idx_pel_category ON project_estimate_lines(category_id);
ALTER TABLE project_estimate_lines ENABLE ROW LEVEL SECURITY;

-- ==================== project_estimate_line_costs (ADR 002 + 003 + 004) ====================
-- 1 line × ロール別コストを縦持ちで保持。role_id は roles マスタ参照（ADR 003）。
-- pricing_type: fixed_per_unit | percentage | hourly | fixed_total （ADR 004）
CREATE TABLE IF NOT EXISTS project_estimate_line_costs (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  line_id       UUID NOT NULL REFERENCES project_estimate_lines(id) ON DELETE CASCADE,
  role_id       UUID NOT NULL REFERENCES roles(id),
  user_id       UUID REFERENCES users(id),
  unit_price    INTEGER NOT NULL DEFAULT 0,
  currency      CHAR(3) NOT NULL DEFAULT 'JPY',
  pricing_type  TEXT NOT NULL DEFAULT 'fixed_per_unit',
  percentage    NUMERIC(5,2),
  actual_hours  NUMERIC(8,2),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (line_id, role_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_pelc_line ON project_estimate_line_costs(line_id);
CREATE INDEX IF NOT EXISTS idx_pelc_role ON project_estimate_line_costs(role_id);
CREATE INDEX IF NOT EXISTS idx_pelc_user ON project_estimate_line_costs(user_id);
ALTER TABLE project_estimate_line_costs ENABLE ROW LEVEL SECURITY;

-- ==================== project_fixed_items (ADR 006) ====================
-- 詳細: docs/design/decisions/006-project-fixed-costs.md
-- 案件固定費・追加収入（スタジオ/機材/出張/ロケ地代等、本数非依存）。
CREATE TABLE IF NOT EXISTS project_fixed_items (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id      UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  -- 'expense' | 'revenue'
  item_type       TEXT NOT NULL,
  -- 'studio' | 'equipment' | 'travel' | 'location' | 'other'
  category        TEXT,
  name            TEXT NOT NULL,
  amount          INTEGER NOT NULL DEFAULT 0,
  currency        CHAR(3) NOT NULL DEFAULT 'JPY',
  occurred_on     DATE,
  paid_to         TEXT,
  paid_to_user_id UUID REFERENCES users(id),
  -- 'planned' | 'committed' | 'incurred' | 'cancelled'
  status          TEXT NOT NULL DEFAULT 'planned',
  notes           TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by      UUID REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS idx_pfi_project ON project_fixed_items(project_id);
CREATE INDEX IF NOT EXISTS idx_pfi_status  ON project_fixed_items(status);
ALTER TABLE project_fixed_items ENABLE ROW LEVEL SECURITY;

-- creatives / invoice_items に line_id 列を追加（ADR 002 双方向参照）
ALTER TABLE creatives
  ADD COLUMN IF NOT EXISTS line_id UUID REFERENCES project_estimate_lines(id);
CREATE INDEX IF NOT EXISTS idx_creatives_line_id ON creatives(line_id);

ALTER TABLE invoice_items
  ADD COLUMN IF NOT EXISTS line_id UUID REFERENCES project_estimate_lines(id);
CREATE INDEX IF NOT EXISTS idx_invoice_items_line_id ON invoice_items(line_id);

-- ==================== team_members.leader_rank（ADR 008 Stage 1）====================
-- チームリーダーを役職（users.role）から独立した「業務上の連絡窓口」として持つ。
-- 'leader' は 1 チーム最大 1 人、'sub_leader' は複数可、NULL = 一般メンバー。
ALTER TABLE team_members
  ADD COLUMN IF NOT EXISTS leader_rank text
  CHECK (leader_rank IS NULL OR leader_rank IN ('leader', 'sub_leader'));
CREATE UNIQUE INDEX IF NOT EXISTS uniq_team_members_leader
  ON team_members(team_id) WHERE leader_rank = 'leader';
CREATE INDEX IF NOT EXISTS idx_team_members_team_leader_rank
  ON team_members(team_id, leader_rank) WHERE leader_rank IS NOT NULL;

-- ==================== 案件スケジュール / フェーズ・タスク（ADR 010 Phase 1）====================
-- 詳細: docs/design/decisions/010-project-schedule-tasks.md
-- migration: migrations/2026-05-09_project_schedule_phase1.sql（本番適用済み PR #413）
-- 案件単位の工程・タスク・マイルストーン管理。クリエイティブ単位の進捗管理
-- (creative_status_templates) とは分離する。

CREATE TABLE IF NOT EXISTS project_phase_templates (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  category_id     UUID NOT NULL REFERENCES creative_categories(id) ON DELETE CASCADE,
  name            TEXT NOT NULL,
  description     TEXT,
  is_default      BOOLEAN NOT NULL DEFAULT false,
  is_active       BOOLEAN NOT NULL DEFAULT true,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_project_phase_templates_category
  ON project_phase_templates(category_id) WHERE is_active;
CREATE UNIQUE INDEX IF NOT EXISTS uniq_project_phase_templates_category_name
  ON project_phase_templates(category_id, name);
ALTER TABLE project_phase_templates ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS project_phase_template_items (
  id                              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  template_id                     UUID NOT NULL REFERENCES project_phase_templates(id) ON DELETE CASCADE,
  parent_item_id                  UUID REFERENCES project_phase_template_items(id) ON DELETE CASCADE,
  is_phase_header                 BOOLEAN NOT NULL DEFAULT false,
  title                           TEXT NOT NULL,
  default_offset_days_from_start  INT,
  default_duration_days           INT,
  default_assignee_type           TEXT NOT NULL DEFAULT 'us'
    CHECK (default_assignee_type IN ('us','client','meeting','milestone')),
  is_milestone                    BOOLEAN NOT NULL DEFAULT false,
  default_priority                TEXT NOT NULL DEFAULT 'normal'
    CHECK (default_priority IN ('low','normal','high')),
  default_note                    TEXT,
  sort_order                      INT NOT NULL DEFAULT 0,
  created_at                      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_project_phase_template_items_template
  ON project_phase_template_items(template_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_project_phase_template_items_parent
  ON project_phase_template_items(parent_item_id) WHERE parent_item_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uniq_project_phase_template_items_sort
  ON project_phase_template_items(template_id, sort_order);
ALTER TABLE project_phase_template_items ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS project_tasks (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id         UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  parent_task_id     UUID REFERENCES project_tasks(id) ON DELETE CASCADE,
  is_phase_header    BOOLEAN NOT NULL DEFAULT false,
  title              TEXT NOT NULL,
  start_date         DATE,
  original_end_date  DATE,        -- 元日程（変更前）
  current_end_date   DATE,        -- 新日程（現在予定）
  assignee_type      TEXT NOT NULL DEFAULT 'us'
    CHECK (assignee_type IN ('us','client','meeting','milestone')),
  assignee_user_id   UUID REFERENCES users(id) ON DELETE SET NULL,
  is_milestone       BOOLEAN NOT NULL DEFAULT false,
  is_done            BOOLEAN NOT NULL DEFAULT false,
  done_at            TIMESTAMPTZ,
  priority           TEXT NOT NULL DEFAULT 'normal'
    CHECK (priority IN ('low','normal','high')),
  note               TEXT,
  sort_order         INT NOT NULL DEFAULT 0,
  template_item_id   UUID REFERENCES project_phase_template_items(id) ON DELETE SET NULL,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_project_tasks_project
  ON project_tasks(project_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_project_tasks_assignee
  ON project_tasks(assignee_user_id)
  WHERE assignee_user_id IS NOT NULL AND NOT is_done;
CREATE INDEX IF NOT EXISTS idx_project_tasks_milestone
  ON project_tasks(current_end_date)
  WHERE is_milestone AND NOT is_done;
CREATE INDEX IF NOT EXISTS idx_project_tasks_parent
  ON project_tasks(parent_task_id) WHERE parent_task_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_project_tasks_assignee_due
  ON project_tasks(assignee_user_id, current_end_date)
  WHERE assignee_user_id IS NOT NULL AND NOT is_done;
ALTER TABLE project_tasks ENABLE ROW LEVEL SECURITY;

-- projects に列追加: 工程表の起点 / 適用中テンプレ
ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS scheduled_start_date DATE;
ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS active_phase_template_id UUID
  REFERENCES project_phase_templates(id) ON DELETE SET NULL;

-- ============================================================
-- ADR 017 Phase 0: メンバー稼働時間プロフィール（基本枠 + GCal 接続）
--   migration: 2026-05-14_member_working_hours_phase0.sql
--   日次テーブル (_daily) は Phase 1 で追加
-- ============================================================

CREATE TABLE IF NOT EXISTS member_working_hours_profile (
  user_id           uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  weekday_slots     jsonb NOT NULL DEFAULT '[]'::jsonb,
  holiday_slots     jsonb NOT NULL DEFAULT '[]'::jsonb,
  gcal_connected    boolean NOT NULL DEFAULT false,
  gcal_account_email text,
  gcal_calendar_id  text DEFAULT 'primary',
  gcal_refresh_token_encrypted text,
  gcal_token_iv     text,
  gcal_token_auth_tag text,
  gcal_last_synced_at timestamptz,
  gcal_last_error   text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE member_working_hours_profile IS 'ADR 017: メンバー稼働時間プロフィール（基本枠 + GCal接続）';

CREATE OR REPLACE FUNCTION trg_member_working_hours_profile_updated_at()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS member_working_hours_profile_updated_at ON member_working_hours_profile;
CREATE TRIGGER member_working_hours_profile_updated_at
  BEFORE UPDATE ON member_working_hours_profile
  FOR EACH ROW EXECUTE FUNCTION trg_member_working_hours_profile_updated_at();

-- ==================== member_working_hours_daily (ADR 017 Phase 1) ====================
-- 日次稼働時間（GCal計算結果 + 手動オーバーライド）
-- migration: migrations/2026-05-14_member_working_hours_daily.sql
-- 🔒 プライバシー: computed_slots / gcal_raw_slots は時間情報のみ。件名等は保存しない。
CREATE TABLE IF NOT EXISTS member_working_hours_daily (
  user_id            uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  date               date NOT NULL,
  computed_slots     jsonb,
  computed_hours     numeric(5,2),
  gcal_raw_slots     jsonb,
  gcal_synced_at     timestamptz,
  manual_override    boolean NOT NULL DEFAULT false,
  manual_slots       jsonb,
  manual_symbol      text,
  manual_hours       numeric(5,2),
  manual_set_at      timestamptz,
  manual_set_by      uuid REFERENCES users(id),
  diverges_from_gcal boolean NOT NULL DEFAULT false,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, date)
);
CREATE INDEX IF NOT EXISTS idx_mwh_daily_date ON member_working_hours_daily(date);
CREATE INDEX IF NOT EXISTS idx_mwh_daily_user_date ON member_working_hours_daily(user_id, date);
COMMENT ON TABLE member_working_hours_daily IS 'ADR 017 Phase 1: 日次稼働時間（GCal計算結果 + 手動オーバーライド）';

CREATE OR REPLACE FUNCTION trg_member_working_hours_daily_updated_at()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS member_working_hours_daily_updated_at ON member_working_hours_daily;
CREATE TRIGGER member_working_hours_daily_updated_at
  BEFORE UPDATE ON member_working_hours_daily
  FOR EACH ROW EXECUTE FUNCTION trg_member_working_hours_daily_updated_at();

-- ADR 017 Phase 1.0 権限キー（availability:*）
INSERT INTO role_permissions (role, permission_key, allowed) VALUES
  ('admin',             'availability:view-org', true),
  ('secretary',         'availability:view-org', true),
  ('producer',          'availability:view-org', true),
  ('producer_director', 'availability:view-org', true),
  ('director',          'availability:view-org', true),
  ('editor',            'availability:view-org', true),
  ('designer',          'availability:view-org', true),
  ('admin',             'availability:sync-own', true),
  ('secretary',         'availability:sync-own', true),
  ('producer',          'availability:sync-own', true),
  ('producer_director', 'availability:sync-own', true),
  ('director',          'availability:sync-own', true),
  ('editor',            'availability:sync-own', true),
  ('designer',          'availability:sync-own', true),
  ('admin',             'availability:edit-others', true),
  ('secretary',         'availability:edit-others', true)
ON CONFLICT (role, permission_key) DO UPDATE SET allowed = EXCLUDED.allowed;

-- ==================== creative_round_replies ====================
-- 「前回」セクション各メッセージへのスレッド形式返信。編集・論理削除可。
-- 親メッセージは (source, source_id) の汎用キーで識別:
--   'version'    → creative_version_history.id
--   'transition' → creative_status_transitions.id (修正依頼など)
--   'live'       → `live-<creative_id>` (制作中ライブ修正依頼、DB 行なし合成 ID)
-- migrations: 2026-05-16_creative_round_replies.sql → 2026-05-16b_creative_round_replies_parent_source.sql
CREATE TABLE IF NOT EXISTS creative_round_replies (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  creative_id    uuid NOT NULL REFERENCES creatives(id) ON DELETE CASCADE,
  source         text NOT NULL CHECK (source IN ('version', 'transition', 'live')),
  source_id      text NOT NULL CHECK (length(source_id) > 0 AND length(source_id) <= 128),
  body           text NOT NULL CHECK (length(body) > 0 AND length(body) <= 4000),
  author_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  deleted_at     timestamptz
);
COMMENT ON TABLE creative_round_replies IS
  'クリエイティブ詳細モーダル「前回」セクション各メッセージへのスレッド返信。親は (source, source_id) で識別: version=creative_version_history.id / transition=creative_status_transitions.id / live=合成 ID。';
CREATE INDEX IF NOT EXISTS idx_crr_parent_created
  ON creative_round_replies(source, source_id, created_at)
  WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_crr_creative_created
  ON creative_round_replies(creative_id, created_at)
  WHERE deleted_at IS NULL;

CREATE OR REPLACE FUNCTION trg_creative_round_replies_updated_at()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS creative_round_replies_updated_at ON creative_round_replies;
CREATE TRIGGER creative_round_replies_updated_at
  BEFORE UPDATE ON creative_round_replies
  FOR EACH ROW EXECUTE FUNCTION trg_creative_round_replies_updated_at();


-- ==================== 作業時間報告（ADR 028） ====================
-- 時給制の支払い・請求（秘書業・案件時給）を日別タイムシートで記録する。
-- backfill 無し・新規テーブルのみ。詳細: migrations/2026-07-02_work_hour_entries.sql
ALTER TABLE users ADD COLUMN IF NOT EXISTS hourly_rate INTEGER;
ALTER TABLE users ADD COLUMN IF NOT EXISTS hourly_note TEXT;
-- メンバーのポートフォリオ（実績）URL [{url, title}]（migrations/2026-10-27_users_portfolio_urls.sql）
ALTER TABLE users ADD COLUMN IF NOT EXISTS portfolio_urls JSONB NOT NULL DEFAULT '[]'::jsonb;

CREATE TABLE IF NOT EXISTS work_hour_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  work_date DATE NOT NULL,
  start_time TIME,
  end_time TIME,
  minutes INTEGER NOT NULL CHECK (minutes >= 0),
  description TEXT,
  project_id UUID REFERENCES projects(id) ON DELETE SET NULL,
  line_id UUID REFERENCES project_estimate_lines(id) ON DELETE SET NULL,
  hourly_rate_applied INTEGER,
  client_hourly_rate_applied INTEGER,
  expense_amount INTEGER DEFAULT 0,
  expense_note TEXT,
  receipt_submitted BOOLEAN DEFAULT false,
  status TEXT DEFAULT 'draft',
  confirmed_by UUID REFERENCES users(id),
  confirmed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now(),
  CONSTRAINT work_hour_entries_status_check CHECK (status IN ('draft', 'confirmed'))
);
CREATE INDEX IF NOT EXISTS idx_whe_user_date ON work_hour_entries (user_id, work_date DESC);
CREATE INDEX IF NOT EXISTS idx_whe_date ON work_hour_entries (work_date);
CREATE INDEX IF NOT EXISTS idx_whe_project ON work_hour_entries (project_id) WHERE project_id IS NOT NULL;

-- ==================== 一式成果物の分割支払（ADR 029） ====================
-- HP/LP等の着手金・納品後払いを月指定で管理。詳細: migrations/2026-07-03_line_payment_installments.sql
CREATE TABLE IF NOT EXISTS line_payment_installments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  line_id UUID NOT NULL REFERENCES project_estimate_lines(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL DEFAULT 1,
  total_count INTEGER NOT NULL DEFAULT 1,
  label TEXT NOT NULL,
  target_month DATE NOT NULL,
  client_amount INTEGER NOT NULL DEFAULT 0,
  payment_amount INTEGER NOT NULL DEFAULT 0,
  payee_user_id UUID REFERENCES users(id),
  note TEXT,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now(),
  CONSTRAINT lpi_seq_check CHECK (seq >= 1 AND total_count >= 1 AND seq <= total_count),
  CONSTRAINT lpi_amount_check CHECK (client_amount >= 0 AND payment_amount >= 0)
);
CREATE INDEX IF NOT EXISTS idx_lpi_line ON line_payment_installments (line_id);
CREATE INDEX IF NOT EXISTS idx_lpi_month ON line_payment_installments (target_month);
CREATE INDEX IF NOT EXISTS idx_lpi_payee ON line_payment_installments (payee_user_id) WHERE payee_user_id IS NOT NULL;

-- ==================== クリエイティブ削除監査ログ ====================
-- 「誰が・いつ・どのCRを消したか」＋復元用スナップショット。詳細: migrations/2026-08-14_creative_deletion_logs.sql
CREATE TABLE IF NOT EXISTS creative_deletion_logs (
  id              BIGSERIAL PRIMARY KEY,
  creative_id     UUID,
  file_name       TEXT NOT NULL,
  project_id      UUID,
  project_name    TEXT,
  client_id       UUID,
  client_name     TEXT,
  status          TEXT,
  snapshot        JSONB,
  files_snapshot  JSONB,
  deleted_by      UUID,
  deleted_by_name TEXT,
  deleted_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_creative_deletion_logs_deleted_at
  ON creative_deletion_logs(deleted_at DESC);
CREATE INDEX IF NOT EXISTS idx_creative_deletion_logs_file_name
  ON creative_deletion_logs(file_name);

-- ==================== 🎯 マイゴール（完全個人の目標・タスク管理 / ADR 032） ====================
-- 本人以外（admin 含む）は一切閲覧・操作不可。プライバシーはアプリ層で100%担保
-- （routes/haruka.js: requireAuth のみ + req.user.id 条件。RLSポリシー・permission key 無し）。
-- 詳細: migrations/2026-08-21_personal_goals.sql / 2026-08-22_personal_goals_term_kpi.sql

CREATE TABLE IF NOT EXISTS personal_goals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id),
  title TEXT NOT NULL,
  purpose TEXT,                -- なぜやるのか（任意）
  emoji TEXT,                  -- 表示用絵文字（任意）
  target_date DATE,            -- 目標日（カウントダウン用）
  term TEXT CHECK (term IN ('short','mid','long')),  -- 期間区分（任意）: 短期/中期/長期
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','achieved','archived')),
  achieved_at TIMESTAMPTZ,
  sort_order INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

-- KPI（何を何回する）: しっかりやる人向けの任意機能。UIでは詳細設定に折りたたみ
CREATE TABLE IF NOT EXISTS personal_goal_kpis (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id),
  goal_id UUID NOT NULL REFERENCES personal_goals(id) ON DELETE CASCADE,
  title TEXT NOT NULL,                       -- 何を（例: 営業DMを送る）
  target_count NUMERIC NOT NULL DEFAULT 1,   -- 何回（目標値）
  current_count NUMERIC NOT NULL DEFAULT 0,  -- 現在の回数
  unit TEXT NOT NULL DEFAULT '回',
  due_date DATE,
  sort_order INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS personal_tasks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id),
  goal_id UUID REFERENCES personal_goals(id) ON DELETE SET NULL,
  kpi_id UUID REFERENCES personal_goal_kpis(id) ON DELETE SET NULL,  -- KPI紐付け（任意）
  major_category TEXT,         -- 大分類（任意）
  mid_category TEXT,           -- 中分類（任意）
  title TEXT NOT NULL,
  detail TEXT,
  memo TEXT,
  link_url TEXT,               -- 資料URL
  due_date DATE,
  priority TEXT CHECK (priority IN ('top','high','mid','low')),  -- 優先度（任意。top=最優先だけ画面に赤表示）
  assignee_user_ids UUID[],    -- 担当メモ（複数名・非共有。相手には見えない自分用メモ・FK無し）
  status TEXT NOT NULL DEFAULT '未着手' CHECK (status IN ('未着手','対応中','相手待ち','予約済み','完了')),
  is_milestone BOOLEAN NOT NULL DEFAULT false,  -- 節目の日（例: 会社設立日）。ステータスの代わりにマイルストーン表示
  completed_at TIMESTAMPTZ,
  sort_order INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_personal_goals_user_id     ON personal_goals(user_id);
CREATE INDEX IF NOT EXISTS idx_personal_goal_kpis_user_id ON personal_goal_kpis(user_id);
CREATE INDEX IF NOT EXISTS idx_personal_goal_kpis_goal_id ON personal_goal_kpis(goal_id);
CREATE INDEX IF NOT EXISTS idx_personal_tasks_user_id     ON personal_tasks(user_id);
CREATE INDEX IF NOT EXISTS idx_personal_tasks_goal_id     ON personal_tasks(goal_id);
CREATE INDEX IF NOT EXISTS idx_personal_tasks_kpi_id      ON personal_tasks(kpi_id);
CREATE INDEX IF NOT EXISTS idx_personal_tasks_user_status ON personal_tasks(user_id, status);
CREATE INDEX IF NOT EXISTS idx_personal_tasks_due_date    ON personal_tasks(due_date);


-- ==================== 🏆 作品ギャラリー: 👏 拍手 / 💬 ひとこと（ADR 042） ====================
-- 詳細: migrations/2026-09-03_portfolio_reactions.sql
-- tweets 系 / posts 系とは統合しない専用テーブル（philosophy 4 項・open-questions Q3）。
-- reaction_type の許可値は utils/reactions.js が正（CHECK は付けない＝tweet_reactions と同じ流儀）。

CREATE TABLE IF NOT EXISTS portfolio_reactions (
  id            UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  creative_id   UUID        NOT NULL REFERENCES creatives(id) ON DELETE CASCADE,
  user_id       UUID        NOT NULL REFERENCES users(id)     ON DELETE CASCADE,
  reaction_type TEXT        NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (creative_id, user_id, reaction_type)
);
CREATE INDEX IF NOT EXISTS idx_portfolio_reactions_creative
  ON portfolio_reactions (creative_id);
CREATE INDEX IF NOT EXISTS idx_portfolio_reactions_user_created
  ON portfolio_reactions (user_id, created_at);

CREATE TABLE IF NOT EXISTS portfolio_comments (
  id          UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  creative_id UUID        NOT NULL REFERENCES creatives(id) ON DELETE CASCADE,
  user_id     UUID        NOT NULL REFERENCES users(id)     ON DELETE CASCADE,
  body        TEXT        NOT NULL CHECK (char_length(body) <= 500),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at  TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_portfolio_comments_creative
  ON portfolio_comments (creative_id, created_at);

ALTER TABLE portfolio_reactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE portfolio_comments  ENABLE ROW LEVEL SECURITY;

-- 通知種別 portfolio_reaction / portfolio_comment の ON/OFF 列
ALTER TABLE notification_settings
  ADD COLUMN IF NOT EXISTS portfolio_reaction_enabled BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS portfolio_comment_enabled  BOOLEAN NOT NULL DEFAULT true;

NOTIFY pgrst, 'reload schema';

-- ============================================================
-- 📝 契約管理（ADR 035）
-- 詳細: migrations/2026-09-07_contracts.sql / docs/design/decisions/035-contract-management.md
-- ============================================================
-- ============================================================
-- 1) 契約主体マスタ（自社情報）
-- ============================================================
CREATE TABLE IF NOT EXISTS billing_parties (
  code                        TEXT PRIMARY KEY,                 -- 'individual_takahashi' | 'haruka_film_inc'
  party_kind                  TEXT NOT NULL DEFAULT 'corporation' CHECK (party_kind IN ('individual','corporation')),
  legal_name                  TEXT NOT NULL,                    -- 正式名称（契約書の甲）
  display_name                TEXT NOT NULL,                    -- 画面表示名
  trade_name                  TEXT,                             -- 屋号（個人事業主のみ）
  representative_title        TEXT,                             -- 代表取締役 / 代表
  representative_name         TEXT,                             -- 髙橋 聖
  postal_code                 TEXT,
  address                     TEXT,                             -- 本店所在地（未確定なら NULL のまま）
  corporate_number            TEXT,                             -- 法人番号（13桁・未確定なら NULL）
  invoice_registration_number TEXT,                             -- 適格請求書発行事業者登録番号（T+13桁・未確定なら NULL）
  court_name                  TEXT,                             -- 合意管轄裁判所（未確定なら NULL）
  contact_email               TEXT,
  effective_from              DATE,
  effective_to                DATE,
  is_active                   BOOLEAN NOT NULL DEFAULT true,
  sort_order                  INT NOT NULL DEFAULT 0,
  created_at                  TIMESTAMPTZ DEFAULT now(),
  updated_at                  TIMESTAMPTZ DEFAULT now()
);

INSERT INTO billing_parties
  (code, party_kind, legal_name, display_name, trade_name, representative_title, representative_name, address, effective_from, sort_order)
VALUES
  ('individual_takahashi', 'individual',  '髙橋 聖',            '個人事業主 髙橋聖',  'HARUKA FILM', '代表',       '髙橋 聖', '兵庫県尼崎市上坂部1丁目8番1－424号', NULL,         10),
  ('haruka_film_inc',      'corporation', '株式会社HARUKA FILM', '株式会社HARUKA FILM', NULL,          '代表取締役', '髙橋 聖', NULL,                                 '2026-09-22', 20)
ON CONFLICT (code) DO NOTHING;

-- ============================================================
-- 2) 文書マスタ
-- ============================================================
CREATE TABLE IF NOT EXISTS contract_documents (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  doc_type    TEXT NOT NULL,   -- basic_agreement | rules_confirmation | client_pledge | succession_notice | amendment_memo | individual_contract | termination_notice
  party_code  TEXT REFERENCES billing_parties(code),   -- NULL = 主体を問わない
  client_id   UUID REFERENCES clients(id) ON DELETE SET NULL,  -- client_pledge のみ
  title       TEXT NOT NULL,
  description TEXT,
  sort_order  INT NOT NULL DEFAULT 0,
  is_active   BOOLEAN NOT NULL DEFAULT true,
  created_by  UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ DEFAULT now(),
  updated_at  TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_contract_documents_type ON contract_documents(doc_type, is_active);

-- ============================================================
-- 3) 文書バージョン（公開後 immutable）
-- ============================================================
CREATE TABLE IF NOT EXISTS contract_document_versions (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id           UUID NOT NULL REFERENCES contract_documents(id) ON DELETE CASCADE,
  version_no            INT  NOT NULL,
  version_label         TEXT,                                   -- 例: 'v2 法人版'
  status                TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','superseded','retired')),
  effective_from        DATE,                                   -- 適用開始日
  body_html             TEXT,                                   -- 画面表示用本文（任意。PDF原本が正）
  pdf_drive_file_id     TEXT,                                   -- PDF原本（Drive）
  pdf_file_name         TEXT,
  pdf_size_bytes        BIGINT,
  pdf_sha256            TEXT,                                   -- PDF原本のハッシュ
  body_sha256           TEXT,                                   -- body_html のハッシュ
  fill_fields           JSONB NOT NULL DEFAULT '[]'::jsonb,     -- 差し込み項目定義 [{key,label,source}]
  change_summary        TEXT,                                   -- 変更概要（再同意依頼文に使う）
  requires_reconsent    BOOLEAN NOT NULL DEFAULT true,          -- true=旧版の有効契約を「再同意が必要」にする
  published_at          TIMESTAMPTZ,
  published_by          UUID REFERENCES users(id) ON DELETE SET NULL,
  supersedes_version_id UUID REFERENCES contract_document_versions(id) ON DELETE SET NULL,
  created_by            UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at            TIMESTAMPTZ DEFAULT now(),
  updated_at            TIMESTAMPTZ DEFAULT now(),
  UNIQUE (document_id, version_no)
);
CREATE INDEX IF NOT EXISTS idx_contract_document_versions_doc ON contract_document_versions(document_id, version_no DESC);

-- 公開後は内容を変更できない（変更は新バージョンとして登録する）
CREATE OR REPLACE FUNCTION contract_version_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'draft' THEN
      RAISE EXCEPTION '公開済みの文書バージョンは削除できません（%）', OLD.id;
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status <> 'draft' THEN
    IF NEW.status = 'draft' THEN
      RAISE EXCEPTION '公開済みの文書バージョンを下書きに戻すことはできません（%）', OLD.id;
    END IF;
    IF NEW.document_id      IS DISTINCT FROM OLD.document_id
    OR NEW.version_no       IS DISTINCT FROM OLD.version_no
    OR NEW.body_html        IS DISTINCT FROM OLD.body_html
    OR NEW.pdf_drive_file_id IS DISTINCT FROM OLD.pdf_drive_file_id
    OR NEW.pdf_sha256       IS DISTINCT FROM OLD.pdf_sha256
    OR NEW.body_sha256      IS DISTINCT FROM OLD.body_sha256
    OR NEW.fill_fields      IS DISTINCT FROM OLD.fill_fields
    OR NEW.effective_from   IS DISTINCT FROM OLD.effective_from
    OR NEW.published_at     IS DISTINCT FROM OLD.published_at
    OR NEW.published_by     IS DISTINCT FROM OLD.published_by THEN
      RAISE EXCEPTION '公開済みの文書バージョンの内容は変更できません。新しいバージョンとして登録してください（%）', OLD.id;
    END IF;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_contract_version_guard ON contract_document_versions;
CREATE TRIGGER trg_contract_version_guard
  BEFORE UPDATE OR DELETE ON contract_document_versions
  FOR EACH ROW EXECUTE FUNCTION contract_version_guard();

-- ============================================================
-- 4) 依頼（URLトークン単位）
-- ============================================================
CREATE TABLE IF NOT EXISTS contract_requests (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id              UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  party_code           TEXT NOT NULL REFERENCES billing_parties(code),
  token                TEXT NOT NULL UNIQUE,                    -- URL用トークン（推測不能・メンバーごと）
  token_expires_at     TIMESTAMPTZ,
  due_date             DATE,                                    -- 回答期限
  status               TEXT NOT NULL DEFAULT 'open',            -- open | submitted | completed | cancelled
  channel              TEXT,                                    -- 送信チャネル: chatwork_direct | chatwork_room | slack_dm | none
  message              TEXT,                                    -- 送信した本文
  sent_at              TIMESTAMPTZ,
  send_result          JSONB,
  first_viewed_at      TIMESTAMPTZ,
  submitted_at         TIMESTAMPTZ,
  completed_at         TIMESTAMPTZ,
  cancelled_at         TIMESTAMPTZ,
  last_reminded_at     TIMESTAMPTZ,
  remind_count         INT NOT NULL DEFAULT 0,
  draft_state          JSONB,                                   -- 途中保存（現在ステップ・チェック状態）
  signer_name          TEXT,                                    -- 送信時に入力した署名者名
  onboarding_record_id UUID,                                    -- オンボーディング連携（FKなし: schema-sync順序を問わない）
  requested_by         UUID REFERENCES users(id) ON DELETE SET NULL,
  requested_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at           TIMESTAMPTZ DEFAULT now(),
  updated_at           TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_contract_requests_user   ON contract_requests(user_id, status);
CREATE INDEX IF NOT EXISTS idx_contract_requests_status ON contract_requests(status, due_date);

-- ============================================================
-- 5) メンバー契約（メンバー × 文書バージョン × 主体）
-- ============================================================
CREATE TABLE IF NOT EXISTS member_contracts (
  id                       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id                  UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  request_id               UUID REFERENCES contract_requests(id) ON DELETE SET NULL,
  document_id              UUID NOT NULL REFERENCES contract_documents(id),
  document_version_id      UUID NOT NULL REFERENCES contract_document_versions(id),
  party_code               TEXT NOT NULL REFERENCES billing_parties(code),
  -- 状態: draft | requested | submitted | revision_requested | active | ending | ended | reconsent_required | cancelled
  status                   TEXT NOT NULL DEFAULT 'requested',
  -- 締結方法: hfs | external_esign | paper | email | chat | other
  execution_method         TEXT NOT NULL DEFAULT 'hfs',
  external_pdf_drive_file_id TEXT,
  external_pdf_url         TEXT,
  external_note            TEXT,
  contract_date            DATE,                                -- 締結日
  start_date               DATE,                                -- 契約開始日
  end_date                 DATE,                                -- 契約終了日（自動更新なら次回満了日）
  auto_renew               BOOLEAN NOT NULL DEFAULT true,
  renew_notice_days        INT NOT NULL DEFAULT 30,             -- 更新拒絶の予告期限（日）
  switch_method            TEXT,                                -- 法人切替: new | succession
  switch_date              DATE,
  predecessor_contract_id  UUID REFERENCES member_contracts(id) ON DELETE SET NULL,
  has_existing_projects    BOOLEAN,
  existing_projects_party  TEXT REFERENCES billing_parties(code),
  billing_party_code       TEXT REFERENCES billing_parties(code),  -- 請求先（通常 party_code と同じ）
  fill_snapshot            JSONB,                               -- 同意時点の差し込み値（確定後は変更しない）
  first_viewed_at          TIMESTAMPTZ,
  viewed_completed_at      TIMESTAMPTZ,                         -- 最終ページまで閲覧
  submitted_at             TIMESTAMPTZ,
  revision_requested_at    TIMESTAMPTZ,
  revision_requested_by    UUID REFERENCES users(id) ON DELETE SET NULL,
  revision_reason          TEXT,
  signed_at                TIMESTAMPTZ,                         -- 本人が同意した日時
  approved_at              TIMESTAMPTZ,
  approved_by              UUID REFERENCES users(id) ON DELETE SET NULL,
  ended_at                 TIMESTAMPTZ,
  ended_by                 UUID REFERENCES users(id) ON DELETE SET NULL,
  end_reason               TEXT,
  expiry_notice_stage      TEXT,                                -- 送付済みの期限通知段階（例 '60','30','renew'）
  last_expiry_notified_at  TIMESTAMPTZ,
  storage_note             TEXT,                                -- 契約書の保存場所（Drive URL 等）
  note                     TEXT,
  created_by               UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at               TIMESTAMPTZ DEFAULT now(),
  updated_at               TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_member_contracts_user     ON member_contracts(user_id, status);
CREATE INDEX IF NOT EXISTS idx_member_contracts_status   ON member_contracts(status, end_date);
CREATE INDEX IF NOT EXISTS idx_member_contracts_request  ON member_contracts(request_id);
CREATE INDEX IF NOT EXISTS idx_member_contracts_version  ON member_contracts(document_version_id);
-- 同じ文書で「有効」な契約はメンバーごとに1件
CREATE UNIQUE INDEX IF NOT EXISTS uq_member_contracts_active
  ON member_contracts(user_id, document_id) WHERE status = 'active';

-- ============================================================
-- 6) 同意・閲覧の証跡（append-only・ハッシュチェーン）
-- ============================================================
CREATE TABLE IF NOT EXISTS contract_consents (
  id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  member_contract_id     UUID NOT NULL REFERENCES member_contracts(id),
  request_id             UUID REFERENCES contract_requests(id) ON DELETE SET NULL,
  user_id                UUID NOT NULL,                         -- FKなし（メンバー削除後も証跡を保持）
  user_email             TEXT,
  document_version_id    UUID NOT NULL REFERENCES contract_document_versions(id),
  party_code             TEXT NOT NULL,
  consent_kind           TEXT NOT NULL CHECK (consent_kind IN ('viewed','agreed','acknowledged')),
  signer_name_typed      TEXT,                                  -- 本人が入力した署名者名
  signer_name_registered TEXT,                                  -- 当時の users.full_name
  consented_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  ip_address             TEXT,
  user_agent             TEXT,
  pdf_sha256             TEXT,                                  -- 同意時点の PDF ハッシュ
  body_sha256            TEXT,
  fill_snapshot          JSONB,                                 -- 同意時点の差し込み値
  snapshot_drive_file_id TEXT,                                  -- 同意時点の控え（PDF/HTML）を Drive に置いた場合
  prev_record_hash       TEXT,                                  -- 直前レコードの record_hash（チェーン）
  record_hash            TEXT NOT NULL,                         -- 主要列 + prev_record_hash の SHA-256
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_contract_consents_contract ON contract_consents(member_contract_id, consented_at);
CREATE INDEX IF NOT EXISTS idx_contract_consents_user     ON contract_consents(user_id, consented_at DESC);

-- ============================================================
-- 7) 操作履歴（append-only）
-- ============================================================
CREATE TABLE IF NOT EXISTS contract_events (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  member_contract_id UUID REFERENCES member_contracts(id),
  request_id         UUID REFERENCES contract_requests(id) ON DELETE SET NULL,
  user_id            UUID,                                      -- 対象メンバー（FKなし）
  actor_user_id      UUID,                                      -- 操作者（FKなし）
  actor_name         TEXT,
  actor_role         TEXT,
  action             TEXT NOT NULL,   -- requested | sent | reminded | viewed | view_completed | draft_saved | submitted | approved | revision_requested | reconsent_requested | ended | cancelled | external_registered | bank_revealed | version_published | pdf_downloaded …
  from_status        TEXT,
  to_status          TEXT,
  detail             JSONB,
  ip_address         TEXT,
  user_agent         TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_contract_events_contract ON contract_events(member_contract_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_contract_events_user     ON contract_events(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_contract_events_created  ON contract_events(created_at DESC);

-- 証跡は書き換え不可（管理者APIからも上書きできない。DB管理者権限での直接操作のみ）
CREATE OR REPLACE FUNCTION contract_deny_modification() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% は追記専用の監査テーブルです（% は許可されていません）', TG_TABLE_NAME, TG_OP;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_contract_consents_immutable ON contract_consents;
CREATE TRIGGER trg_contract_consents_immutable
  BEFORE UPDATE OR DELETE ON contract_consents
  FOR EACH ROW EXECUTE FUNCTION contract_deny_modification();

DROP TRIGGER IF EXISTS trg_contract_events_immutable ON contract_events;
CREATE TRIGGER trg_contract_events_immutable
  BEFORE UPDATE OR DELETE ON contract_events
  FOR EACH ROW EXECUTE FUNCTION contract_deny_modification();

-- ============================================================
-- 8) users 列追加（本人が「契約・登録手続き」ステップ1〜2で入力）
-- ============================================================
ALTER TABLE users ADD COLUMN IF NOT EXISTS business_type        TEXT;         -- individual | sole_proprietor | corporation
ALTER TABLE users ADD COLUMN IF NOT EXISTS trade_name           TEXT;         -- 屋号 / 法人名
ALTER TABLE users ADD COLUMN IF NOT EXISTS representative_name  TEXT;         -- 法人の代表者名
ALTER TABLE users ADD COLUMN IF NOT EXISTS name_kana            TEXT;         -- 氏名カナ
ALTER TABLE users ADD COLUMN IF NOT EXISTS invoice_name         TEXT;         -- 請求書に使う氏名または事業者名
ALTER TABLE users ADD COLUMN IF NOT EXISTS profile_confirmed_at TIMESTAMPTZ;  -- 本人情報を最後に確認した日時

COMMENT ON COLUMN users.business_type IS 'ADR035: 事業者区分 individual=個人 / sole_proprietor=個人事業主 / corporation=法人';
COMMENT ON COLUMN users.trade_name    IS 'ADR035: 屋号または法人名（請求名義の補助）';
COMMENT ON COLUMN users.invoice_name  IS 'ADR035: 請求書に使用する氏名または事業者名';

-- ============================================================
-- 9) projects 列追加（案件の契約主体。自動確定しない＝NULL は未設定）
-- ============================================================
ALTER TABLE projects ADD COLUMN IF NOT EXISTS contracting_party      TEXT REFERENCES billing_parties(code);
ALTER TABLE projects ADD COLUMN IF NOT EXISTS party_switch_agreed_at TIMESTAMPTZ;
COMMENT ON COLUMN projects.contracting_party IS 'ADR035: 案件の契約主体（individual_takahashi / haruka_film_inc）。NULL=未設定。2026-09-21以前の案件は個人契約のまま扱い、法人切替は party_switch_agreed_at の合意記録で行う';

-- ============================================================
-- 10) 権限キー
-- ============================================================
INSERT INTO role_permissions (role, permission_key, allowed) VALUES
  ('admin',             'contract.page',        true),
  ('admin',             'contract.view',        true),
  ('admin',             'contract.bank_reveal', true),
  ('producer',          'contract.view',        true),
  ('producer_director', 'contract.view',        true)
ON CONFLICT (role, permission_key) DO NOTHING;

-- ============================================================
-- 11) 初期文書（版はまだ作らない。管理画面から PDF をアップロードして公開する）
-- ============================================================
INSERT INTO contract_documents (doc_type, party_code, title, description, sort_order)
SELECT 'basic_agreement', 'individual_takahashi', '業務委託基本契約書（個人事業主 髙橋聖）', '2026-09-21以前に締結した現行の基本契約書。既存メンバーの旧契約登録用。', 10
WHERE NOT EXISTS (SELECT 1 FROM contract_documents WHERE doc_type = 'basic_agreement' AND party_code = 'individual_takahashi');

INSERT INTO contract_documents (doc_type, party_code, title, description, sort_order)
SELECT 'basic_agreement', 'haruka_film_inc', '業務委託基本契約書（株式会社HARUKA FILM）', '法人版の基本契約書。', 20
WHERE NOT EXISTS (SELECT 1 FROM contract_documents WHERE doc_type = 'basic_agreement' AND party_code = 'haruka_film_inc');

INSERT INTO contract_documents (doc_type, party_code, title, description, sort_order)
SELECT 'rules_confirmation', NULL, '業務ルール確認書', '納品方法・連絡方法・セキュリティ・生成AI・請求書の出し方など運用ルール。', 30
WHERE NOT EXISTS (SELECT 1 FROM contract_documents WHERE doc_type = 'rules_confirmation');

-- PostgREST のスキーマキャッシュをリロード
NOTIFY pgrst, 'reload schema';

-- ============================================================
-- HTTP セッションストア（ADR 040 / migrations/2026-09-15_http_sessions.sql）
-- express-session の保存先。Railway Volume 上の SQLite（sessions.db）から移行し、
-- Volume を外してゼロダウンタイムデプロイにするための表。service_role のみ読み書き。
-- ============================================================
CREATE TABLE IF NOT EXISTS http_sessions (
  sid        text PRIMARY KEY,
  sess       jsonb NOT NULL,
  expired_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_http_sessions_expired_at ON http_sessions (expired_at);
COMMENT ON TABLE http_sessions IS
  'express-session のセッションストア（ADR 040）。Railway Volume の sessions.db から移行。service_role のみ読み書き';
ALTER TABLE http_sessions ENABLE ROW LEVEL SECURITY;

-- PostgREST のスキーマキャッシュをリロード
NOTIFY pgrst, 'reload schema';

-- ============================================================
-- 🎬 新着納品ショーケース（ADR 042 追補 2026-09-17 / migrations/2026-09-17_project_showcase_hidden.sql）
-- ホームで直近 7 日の納品作品をスライドショーとして流す機能。機密案件は案件単位で除外できる。
-- ============================================================
ALTER TABLE projects ADD COLUMN IF NOT EXISTS showcase_hidden BOOLEAN NOT NULL DEFAULT false;
COMMENT ON COLUMN projects.showcase_hidden IS 'true ならホームの🎬新着納品ショーケースに出さない（機密案件向け・ADR 042 追補）';

-- ==================== project_join_requests (ADR 051) ====================
-- migrations/2026-10-13_project_join_requests.sql と同内容
-- 案件の登録権限が無いメンバー（編集者・デザイナー等）が、案件の P・D・管理者のうち
-- 宛先を選んで「この案件に参加したい」と理由つきで申請する。承認者は承認と同時に
-- 成果物グループの支払先メンバー（project_estimate_line_costs）として登録できる。
--
-- 冪等（IF NOT EXISTS）。新テーブルは同じファイルで RLS を有効化する（ADR 048）。

CREATE TABLE IF NOT EXISTS project_join_requests (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id      UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  requester_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- 申請者が選んだ通知先（案件の P・D・管理者のうちから 1 人以上）
  recipient_ids   UUID[] NOT NULL,
  -- 申請理由（必須）
  message         TEXT NOT NULL CHECK (char_length(btrim(message)) > 0),
  status          TEXT NOT NULL DEFAULT 'pending'
                    CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
  decided_by      UUID REFERENCES users(id) ON DELETE SET NULL,
  decided_at      TIMESTAMPTZ,
  -- 承認・却下時に承認者が添えるひとこと（任意）
  decision_note   TEXT,
  -- 承認と同時に登録した支払先行（登録しなかった承認は NULL）
  created_line_cost_id UUID REFERENCES project_estimate_line_costs(id) ON DELETE SET NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (cardinality(recipient_ids) > 0)
);

-- 同じ人が同じ案件に申請中を 2 件持たない
CREATE UNIQUE INDEX IF NOT EXISTS uq_project_join_requests_pending
  ON project_join_requests(project_id, requester_id) WHERE status = 'pending';
-- 「自分宛の申請中」一覧
CREATE INDEX IF NOT EXISTS idx_project_join_requests_recipients_pending
  ON project_join_requests USING GIN (recipient_ids) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_project_join_requests_requester
  ON project_join_requests(requester_id, created_at DESC);

ALTER TABLE project_join_requests ENABLE ROW LEVEL SECURITY;

-- ==================== 請求書エディタ（ADR 046・税抜＋源泉方式） ====================
-- migrations/2026-10-27_invoice_editor_tax_exclusive.sql と同内容（COMMENT は migration 側のみ）
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS tax_mode TEXT NOT NULL DEFAULT 'inclusive';
ALTER TABLE invoices DROP CONSTRAINT IF EXISTS invoices_tax_mode_check;
ALTER TABLE invoices ADD CONSTRAINT invoices_tax_mode_check CHECK (tax_mode IN ('inclusive', 'exclusive'));
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS subtotal_amount     INTEGER;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS tax_amount          INTEGER;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS withholding_enabled BOOLEAN;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS withholding_amount  INTEGER;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS payout_amount       INTEGER;
ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS manual_reason TEXT;
CREATE INDEX IF NOT EXISTS idx_invoice_items_creative_cost
  ON invoice_items (creative_id, cost_type)
  WHERE creative_id IS NOT NULL;

-- ==================== GMOあおぞらネット銀行 API 総合振込（ADR 054 Stage A） ====================
-- migrations/2026-10-29_aozora_bank_transfer.sql と同内容（COMMENT ON は migration 側のみ）
CREATE TABLE IF NOT EXISTS bank_api_connections (
  id                       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider                 TEXT NOT NULL DEFAULT 'gmo_aozora' CHECK (provider IN ('gmo_aozora')),
  environment              TEXT NOT NULL CHECK (environment IN ('staging', 'production')),
  account_id               TEXT NOT NULL,
  account_label            TEXT,
  scopes                   TEXT,
  access_token_enc         TEXT,
  access_token_iv          TEXT,
  access_token_tag         TEXT,
  refresh_token_enc        TEXT,
  refresh_token_iv         TEXT,
  refresh_token_tag        TEXT,
  access_token_expires_at  TIMESTAMPTZ,
  connected_by             UUID REFERENCES users(id) ON DELETE SET NULL,
  connected_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at               TIMESTAMPTZ,
  last_used_at             TIMESTAMPTZ,
  updated_at               TIMESTAMPTZ DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_bank_api_connections_active
  ON bank_api_connections(provider, environment) WHERE revoked_at IS NULL;
ALTER TABLE bank_api_connections ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS payout_transfer_batches (
  id                        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  connection_id             UUID REFERENCES bank_api_connections(id) ON DELETE SET NULL,
  year                      INT NOT NULL,
  month                     INT NOT NULL CHECK (month BETWEEN 1 AND 12),
  idempotency_key           UUID NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  transfer_designated_date  DATE NOT NULL,
  transfer_data_name        TEXT,
  total_count               INT NOT NULL DEFAULT 0,
  total_amount              BIGINT NOT NULL DEFAULT 0,
  fee_precheck              JSONB,
  request_summary           JSONB,
  apply_no                  TEXT,
  result_code               TEXT CHECK (result_code IN ('1', '2', '8')),
  status                    TEXT NOT NULL DEFAULT 'requested'
                            CHECK (status IN ('requested', 'awaiting_approval', 'approved', 'processing',
                                              'completed', 'expired', 'cancelled', 'failed')),
  requested_by              UUID REFERENCES users(id) ON DELETE SET NULL,
  requested_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  approved_at               TIMESTAMPTZ,
  completed_at              TIMESTAMPTZ,
  last_polled_at            TIMESTAMPTZ,
  last_error                TEXT,
  created_at                TIMESTAMPTZ DEFAULT now(),
  updated_at                TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_payout_transfer_batches_year_month ON payout_transfer_batches(year, month);
CREATE INDEX IF NOT EXISTS idx_payout_transfer_batches_status     ON payout_transfer_batches(status);
ALTER TABLE payout_transfer_batches ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS payout_transfer_items (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id            UUID NOT NULL REFERENCES payout_transfer_batches(id) ON DELETE CASCADE,
  payout_record_id    UUID REFERENCES payout_records(id) ON DELETE SET NULL,
  user_id             UUID REFERENCES users(id) ON DELETE SET NULL,
  item_id             INT NOT NULL CHECK (item_id >= 1),
  bank_code           TEXT NOT NULL,
  branch_code         TEXT NOT NULL,
  account_type_code   TEXT NOT NULL,
  account_number      TEXT NOT NULL,
  beneficiary_name    TEXT NOT NULL,
  amount              BIGINT NOT NULL CHECK (amount >= 0),
  invoice_id          UUID REFERENCES invoices(id) ON DELETE SET NULL,
  amount_source       TEXT NOT NULL DEFAULT 'invoice' CHECK (amount_source IN ('invoice', 'pdf')),
  gross_amount        BIGINT,
  tax_amount          BIGINT,
  withholding_amount  BIGINT,
  status              TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'completed', 'returned', 'failed')),
  error_detail        JSONB,
  created_at          TIMESTAMPTZ DEFAULT now(),
  updated_at          TIMESTAMPTZ DEFAULT now(),
  UNIQUE (batch_id, item_id)
);
CREATE INDEX IF NOT EXISTS idx_payout_transfer_items_batch  ON payout_transfer_items(batch_id);
CREATE INDEX IF NOT EXISTS idx_payout_transfer_items_user   ON payout_transfer_items(user_id);
CREATE INDEX IF NOT EXISTS idx_payout_transfer_items_record ON payout_transfer_items(payout_record_id);
ALTER TABLE payout_transfer_items ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS bank_api_audit_logs (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id  UUID REFERENCES users(id) ON DELETE SET NULL,
  action         TEXT NOT NULL CHECK (action IN ('connect', 'disconnect', 'token_refresh', 'precheck',
                                                 'request', 'poll', 'cancel', 'complete', 'error')),
  connection_id  UUID REFERENCES bank_api_connections(id) ON DELETE SET NULL,
  batch_id       UUID REFERENCES payout_transfer_batches(id) ON DELETE SET NULL,
  detail         JSONB,
  ip_address     TEXT,
  user_agent     TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_bank_api_audit_logs_created ON bank_api_audit_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_bank_api_audit_logs_batch   ON bank_api_audit_logs(batch_id);
ALTER TABLE bank_api_audit_logs ENABLE ROW LEVEL SECURITY;

ALTER TABLE users ADD COLUMN IF NOT EXISTS bank_info_updated_at TIMESTAMPTZ;

CREATE OR REPLACE FUNCTION users_touch_bank_info_updated_at() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.bank_code           IS DISTINCT FROM OLD.bank_code
  OR NEW.branch_code         IS DISTINCT FROM OLD.branch_code
  OR NEW.account_type        IS DISTINCT FROM OLD.account_type
  OR NEW.account_number      IS DISTINCT FROM OLD.account_number
  OR NEW.account_holder_kana IS DISTINCT FROM OLD.account_holder_kana
  OR NEW.bank_name           IS DISTINCT FROM OLD.bank_name
  OR NEW.branch_name         IS DISTINCT FROM OLD.branch_name THEN
    NEW.bank_info_updated_at := now();
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_users_touch_bank_info_updated_at ON users;
CREATE TRIGGER trg_users_touch_bank_info_updated_at
  BEFORE UPDATE ON users
  FOR EACH ROW EXECUTE FUNCTION users_touch_bank_info_updated_at();

ALTER TABLE payout_records ADD COLUMN IF NOT EXISTS paid_via TEXT;
ALTER TABLE payout_records DROP CONSTRAINT IF EXISTS payout_records_paid_via_check;
ALTER TABLE payout_records ADD CONSTRAINT payout_records_paid_via_check CHECK (paid_via IN ('manual', 'aozora_api'));
ALTER TABLE payout_records ADD COLUMN IF NOT EXISTS transfer_item_id UUID REFERENCES payout_transfer_items(id) ON DELETE SET NULL;

INSERT INTO role_permissions (role, permission_key, allowed) VALUES
  ('admin',             'payout.transfer', true),
  ('secretary',         'payout.transfer', false),
  ('producer',          'payout.transfer', false),
  ('producer_director', 'payout.transfer', false),
  ('director',          'payout.transfer', false),
  ('editor',            'payout.transfer', false),
  ('designer',          'payout.transfer', false),
  ('external_director', 'payout.transfer', false)
ON CONFLICT (role, permission_key) DO UPDATE SET allowed = EXCLUDED.allowed;

-- ============================================================
-- ADR 048: public スキーマの全テーブルで RLS を有効化（migrations/2026-10-07_enable_rls_all_public_tables.sql）
-- 本ファイル途中（「セキュリティ：全 public テーブルで RLS 有効化」）にも同じループがあるが、
-- それより後に CREATE TABLE したテーブルには効かないため、ファイル末尾でもう一度総なめする。
-- 再構築時はこのファイルを一括実行するので COMMIT は挟まない（本番の稼働中適用は migration 側の
-- COMMIT 入り版を使う）。anon/authenticated 向けポリシーは作らない = 全拒否。service_role は影響なし。
-- ============================================================
DO $rls_enable_all$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT c.relname
    FROM pg_class c
    JOIN pg_namespace ns ON ns.oid = c.relnamespace
    WHERE ns.nspname = 'public'
      AND c.relkind IN ('r', 'p')
      AND NOT c.relrowsecurity
    ORDER BY c.relname
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', r.relname);
  END LOOP;
END
$rls_enable_all$;

-- ADR 048: Supabase Auth 前提で置かれていた「誰でも SELECT 可」ポリシーを念のため再度撤去
DROP POLICY IF EXISTS posts_select_all              ON posts;
DROP POLICY IF EXISTS post_reactions_select_all     ON post_reactions;
DROP POLICY IF EXISTS post_comments_select_all      ON post_comments;
DROP POLICY IF EXISTS tweet_reactions_select_all    ON tweet_reactions;
DROP POLICY IF EXISTS tweet_comments_select_visible ON tweet_comments;

-- ============================================================
-- ADR 055 追補: 納品カウント（積み上げ台帳）の投稿記録（migrations/2026-10-31_delivery_ledger_posts.sql）
-- ============================================================
CREATE TABLE IF NOT EXISTS delivery_ledger_posts (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id      UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  ym              TEXT NOT NULL,                                   -- 'YYYY-MM'（JST の当月）
  platform        TEXT NOT NULL CHECK (platform IN ('slack', 'chatwork')),
  channel_ref     TEXT NOT NULL,                                   -- Slack: channel_id ／ Chatwork: room_id
  message_id      TEXT,                                            -- Slack: ts ／ Chatwork: message_id（API が返さなければ NULL）
  kind            TEXT NOT NULL CHECK (kind IN ('single', 'bulk')),-- single=1 件の納品完了 ／ bulk=一括納品（月次消込）
  creative_ids    UUID[] NOT NULL DEFAULT '{}',                    -- 今回納品した creative（single は 1 件）
  seq             INTEGER,                                         -- single: 当月の何件目か
  added           INTEGER,                                         -- bulk: 今回の件数
  month_total     INTEGER NOT NULL,                                -- 投稿時点の当月件数
  project_total   INTEGER NOT NULL,                                -- 投稿時点の案件累計
  tag             TEXT NOT NULL,                                   -- 本文末尾の [HFS-LEDGER] 行そのまま
  posted_by       UUID REFERENCES users(id) ON DELETE SET NULL,    -- 納品操作をした人（一括は実行者）
  posted_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_delivery_ledger_posts_project_ym
  ON delivery_ledger_posts(project_id, ym, posted_at);
CREATE INDEX IF NOT EXISTS idx_delivery_ledger_posts_ym
  ON delivery_ledger_posts(ym);

ALTER TABLE delivery_ledger_posts ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE delivery_ledger_posts IS
  'ADR055: 納品完了メッセージに載せた当月納品カウント（積み上げ台帳）の投稿記録。月初の自動突合で Slack/Chatwork から読み直す手がかり';
COMMENT ON COLUMN delivery_ledger_posts.message_id IS 'Slack は ts、Chatwork は message_id。NULL は投稿 API が ID を返さなかった（または投稿失敗）';

-- ==================== sales_* (ADR 056 営業・名刺管理) ====================
-- migrations/2026-11-14_sales_crm.sql と同内容

-- ============================================================
-- 1. 連絡先（名刺 1 枚 = 1 行）。営業の進み具合（stage）もここに持つ
-- ============================================================
CREATE TABLE IF NOT EXISTS sales_contacts (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  -- 担当（最初に登録した人）。編集できるのは担当と管理者
  owner_user_id    UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  -- 名刺の内容
  name             TEXT NOT NULL CHECK (char_length(btrim(name)) > 0),
  name_kana        TEXT,
  company          TEXT,
  department       TEXT,
  job_title        TEXT,
  email            TEXT,
  phone            TEXT,
  postal_code      TEXT,
  address          TEXT,
  website          TEXT,
  -- どのような事業をされているか（名刺から読み取り／手入力）
  business_summary TEXT,
  -- 出会いの記録
  met_on           DATE,
  met_place        TEXT,
  met_event        TEXT,
  -- 営業の進み具合
  stage            TEXT NOT NULL DEFAULT 'met'
                     CHECK (stage IN ('met', 'approach', 'negotiating', 'proposal', 'won', 'lost', 'hold')),
  stage_changed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- 全員に見える共有メモ（個人用メモは sales_contact_private_notes）
  shared_note      TEXT,
  next_action      TEXT,
  next_action_on   DATE,
  -- 見込み金額（円・税抜・任意）
  expected_amount  INTEGER CHECK (expected_amount IS NULL OR expected_amount >= 0),
  -- 受注後に紐づけるクライアント（任意）
  client_id        UUID REFERENCES clients(id) ON DELETE SET NULL,
  -- 「今後のご案内は不要」と言われた相手。true の間はメールを送れない
  do_not_email     BOOLEAN NOT NULL DEFAULT false,
  has_card_image   BOOLEAN NOT NULL DEFAULT false,
  archived_at      TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_sales_contacts_stage
  ON sales_contacts(stage, updated_at DESC) WHERE archived_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_sales_contacts_owner
  ON sales_contacts(owner_user_id, updated_at DESC);
-- 同じ相手の二重登録に気づくため（メールアドレスの小文字一致で探す）
CREATE INDEX IF NOT EXISTS idx_sales_contacts_email_lower
  ON sales_contacts(lower(email)) WHERE email IS NOT NULL;

ALTER TABLE sales_contacts ENABLE ROW LEVEL SECURITY;

-- ============================================================
-- 2. 名刺画像（一覧に載せないよう別テーブル。base64 の data URL）
-- ============================================================
CREATE TABLE IF NOT EXISTS sales_contact_cards (
  contact_id  UUID PRIMARY KEY REFERENCES sales_contacts(id) ON DELETE CASCADE,
  image_data  TEXT NOT NULL,
  -- AI が読み取った生の結果（読み間違いの検証用）
  ai_result   JSONB,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE sales_contact_cards ENABLE ROW LEVEL SECURITY;

-- ============================================================
-- 3. 個人用メモ（書いた本人にしか見えない。管理者にも見せない）
-- ============================================================
CREATE TABLE IF NOT EXISTS sales_contact_private_notes (
  contact_id  UUID NOT NULL REFERENCES sales_contacts(id) ON DELETE CASCADE,
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body        TEXT NOT NULL DEFAULT '',
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (contact_id, user_id)
);

ALTER TABLE sales_contact_private_notes ENABLE ROW LEVEL SECURITY;

-- ============================================================
-- 4. プロモ動画ライブラリ（YouTube / Vimeo などの URL を登録）
-- ============================================================
CREATE TABLE IF NOT EXISTS sales_promo_videos (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title       TEXT NOT NULL CHECK (char_length(btrim(title)) > 0),
  url         TEXT NOT NULL,
  -- 'youtube' | 'vimeo' | 'link'（埋め込めない URL はリンクとして出す）
  provider    TEXT NOT NULL DEFAULT 'link' CHECK (provider IN ('youtube', 'vimeo', 'link')),
  -- 埋め込み用の動画 ID（provider が youtube / vimeo のとき）
  embed_id    TEXT,
  description TEXT,
  sort_order  INTEGER NOT NULL DEFAULT 0,
  is_active   BOOLEAN NOT NULL DEFAULT true,
  created_by  UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE sales_promo_videos ENABLE ROW LEVEL SECURITY;

-- ============================================================
-- 5. 紹介ページ（動画を何本かまとめた、ログイン不要の URL）
-- ============================================================
CREATE TABLE IF NOT EXISTS sales_promo_pages (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  -- URL に載せる推測できない文字列（/pv/<token>）
  token           TEXT NOT NULL UNIQUE,
  contact_id      UUID REFERENCES sales_contacts(id) ON DELETE SET NULL,
  created_by      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title           TEXT NOT NULL DEFAULT 'HARUKA FILM 作品のご紹介',
  -- ページ冒頭のあいさつ（任意）
  greeting        TEXT,
  -- 表示する動画（並び順どおり）
  video_ids       UUID[] NOT NULL CHECK (cardinality(video_ids) > 0),
  -- 開封の記録
  view_count      INTEGER NOT NULL DEFAULT 0,
  first_viewed_at TIMESTAMPTZ,
  last_viewed_at  TIMESTAMPTZ,
  -- 公開を止めた日時（NULL = 公開中）
  revoked_at      TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_sales_promo_pages_contact
  ON sales_promo_pages(contact_id, created_at DESC);

ALTER TABLE sales_promo_pages ENABLE ROW LEVEL SECURITY;

-- ============================================================
-- 6. メール（下書き → 送信済み）。1 通 = 宛先 1 件
-- ============================================================
CREATE TABLE IF NOT EXISTS sales_mails (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  contact_id       UUID NOT NULL REFERENCES sales_contacts(id) ON DELETE CASCADE,
  -- 差出人（この人の Gmail から送る）。送信できるのはこの本人か、本人が認めた代理だけ
  sender_user_id   UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- 下書きを作った人（代理が作った場合は差出人と別人）
  created_by       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  to_email         TEXT NOT NULL,
  subject          TEXT NOT NULL DEFAULT '',
  body             TEXT NOT NULL DEFAULT '',
  promo_page_id    UUID REFERENCES sales_promo_pages(id) ON DELETE SET NULL,
  ai_generated     BOOLEAN NOT NULL DEFAULT false,
  status           TEXT NOT NULL DEFAULT 'draft'
                     CHECK (status IN ('draft', 'sending', 'sent', 'failed')),
  -- 実際に送信ボタンを押した人（代理送信なら差出人と別人）
  sent_by          UUID REFERENCES users(id) ON DELETE SET NULL,
  sent_at          TIMESTAMPTZ,
  gmail_message_id TEXT,
  error_message    TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_sales_mails_contact
  ON sales_mails(contact_id, created_at DESC);
-- 「この差出人が今日何通送ったか」（1 日の送信上限の判定）
CREATE INDEX IF NOT EXISTS idx_sales_mails_sender_sent
  ON sales_mails(sender_user_id, sent_at DESC) WHERE status = 'sent';

ALTER TABLE sales_mails ENABLE ROW LEVEL SECURITY;

-- ============================================================
-- 7. 代理送信の許可（owner が delegate に「自分の名前で送ってよい」と認める）
-- ============================================================
CREATE TABLE IF NOT EXISTS sales_mail_delegates (
  owner_user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  delegate_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_user_id, delegate_user_id),
  CHECK (owner_user_id <> delegate_user_id)
);

CREATE INDEX IF NOT EXISTS idx_sales_mail_delegates_delegate
  ON sales_mail_delegates(delegate_user_id);

ALTER TABLE sales_mail_delegates ENABLE ROW LEVEL SECURITY;

-- ============================================================
-- 8. AI の利用記録（名刺読み取り・メール下書き）。月の上限額の判定に使う
-- ============================================================
CREATE TABLE IF NOT EXISTS sales_ai_usage (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       UUID REFERENCES users(id) ON DELETE SET NULL,
  kind          TEXT NOT NULL CHECK (kind IN ('card_scan', 'mail_draft')),
  model         TEXT,
  input_tokens  INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  -- 概算の費用（円）
  cost_jpy      NUMERIC(10, 4) NOT NULL DEFAULT 0,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_sales_ai_usage_created
  ON sales_ai_usage(created_at DESC);

ALTER TABLE sales_ai_usage ENABLE ROW LEVEL SECURITY;

-- ==================== 立替経費の日付・支払先・領収書（ADR 046 追補 2026-11-23） ====================
-- migrations/2026-11-23_invoice_items_expense_receipt.sql と同内容（COMMENT ON は migration 側のみ）
ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS expense_date           DATE;
ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS expense_payee          TEXT;
ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS receipt_status         TEXT;
ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS receipt_missing_reason TEXT;
ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS receipt_file_id        TEXT;
ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS receipt_file_name      TEXT;
ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS receipt_mime_type      TEXT;
ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS receipt_uploaded_at    TIMESTAMPTZ;
ALTER TABLE invoice_items DROP CONSTRAINT IF EXISTS invoice_items_receipt_status_check;
ALTER TABLE invoice_items ADD CONSTRAINT invoice_items_receipt_status_check
  CHECK (receipt_status IS NULL OR receipt_status IN ('attached', 'missing'));
-- ===== 🌐 みんなのポートフォリオ（外部作品）ADR 045（migrations/2026-11-24_portfolio_external_works.sql）=====

CREATE TABLE IF NOT EXISTS portfolio_external_works (
  id                   UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id        UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_by           UUID        REFERENCES users(id) ON DELETE SET NULL,
  source_type          TEXT        NOT NULL CHECK (source_type IN ('youtube', 'drive', 'upload', 'link')),
  source_url           TEXT,
  youtube_id           TEXT,
  drive_file_id        TEXT,
  mime_type            TEXT,
  media_kind           TEXT        NOT NULL DEFAULT 'video' CHECK (media_kind IN ('video', 'image', 'web')),
  title                TEXT        NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
  description          TEXT        CHECK (description IS NULL OR char_length(description) <= 500),
  client_name          TEXT        CHECK (client_name IS NULL OR char_length(client_name) <= 100),
  portfolio_genre_code TEXT,
  portfolio_style_code TEXT,
  aspect_w             INTEGER     CHECK (aspect_w IS NULL OR aspect_w > 0),
  aspect_h             INTEGER     CHECK (aspect_h IS NULL OR aspect_h > 0),
  produced_at          DATE,
  thumb_url            TEXT,
  ai_meta              JSONB,
  ai_model             TEXT,
  ai_cost_jpy          NUMERIC(10,3),
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at           TIMESTAMPTZ
);

-- 一覧 API は「持ち主 × 未削除」で引き、produced_at の新しい順に並べる
CREATE INDEX IF NOT EXISTS idx_portfolio_external_works_owner
  ON portfolio_external_works (owner_user_id, produced_at DESC NULLS LAST, created_at DESC)
  WHERE deleted_at IS NULL;
-- 「👥 全員」表示（持ち主で絞らない）は未削除の全件を produced_at → created_at の新しい順で引く
CREATE INDEX IF NOT EXISTS idx_portfolio_external_works_recent
  ON portfolio_external_works (produced_at DESC NULLS LAST, created_at DESC)
  WHERE deleted_at IS NULL;
-- 月次予算ガード（ADR 039 D2）が「今月の AI 費用」を合算する
CREATE INDEX IF NOT EXISTS idx_portfolio_external_works_ai_cost
  ON portfolio_external_works (created_at)
  WHERE ai_cost_jpy IS NOT NULL;

-- ADR 048: 新テーブルは同じ migration で RLS を有効にする（service_role 専用・ポリシー無し）
ALTER TABLE portfolio_external_works ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE  portfolio_external_works IS '🌐 みんなのポートフォリオ（外部作品）。HFS の案件外の作品を作品ギャラリーに並べる（creatives とは分離）';
COMMENT ON COLUMN portfolio_external_works.source_type IS 'youtube / drive（共有URL）/ upload（HFS Drive へ直送）/ link（その他URL）';
COMMENT ON COLUMN portfolio_external_works.media_kind  IS 'video / image / web（🎬 動画 / 🎨 静止画 タブの振り分け）';
COMMENT ON COLUMN portfolio_external_works.thumb_url   IS 'youtube / link のサムネURL。drive / upload は NULL（サーバー代理配信）';
COMMENT ON COLUMN portfolio_external_works.ai_cost_jpy IS 'AI 提案（Gemini）の概算費用（円）。MONTHLY_ANALYSIS_BUDGET_JPY の集計対象';


-- ==================== 請求書エディタの保存・CR の追加・提出を 1 トランザクションで（ADR 046 追補 2026-11-24） ====================
-- migrations/2026-11-24_invoice_editor_atomic_submit.sql と同内容（BEGIN/COMMIT・バックフィル・NOTIFY・確認 SELECT は migration 側のみ）
-- ==================== 1. 請求済み記録 ====================
CREATE TABLE IF NOT EXISTS invoice_billing_claims (
  issuer_id       UUID NOT NULL,
  creative_id     UUID NOT NULL,
  cost_type       TEXT NOT NULL,
  invoice_id      UUID NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  invoice_item_id UUID REFERENCES invoice_items(id) ON DELETE CASCADE,
  claimed_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT invoice_billing_claims_pkey PRIMARY KEY (issuer_id, creative_id, cost_type)
);
CREATE INDEX IF NOT EXISTS idx_invoice_billing_claims_invoice ON invoice_billing_claims (invoice_id);
CREATE INDEX IF NOT EXISTS idx_invoice_billing_claims_item    ON invoice_billing_claims (invoice_item_id);

ALTER TABLE invoice_billing_claims ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE invoice_billing_claims FROM anon, authenticated;
GRANT SELECT, INSERT, DELETE ON TABLE invoice_billing_claims TO service_role;

COMMENT ON TABLE invoice_billing_claims IS
  'ADR046追補: 新方式（exclusive）で提出済み・承認済みの請求書に入っている (発行者, CR, 役割)。主キーで二重請求を物理的に防ぐ。差戻・ロック解除・下書き戻し・削除で解放';

-- ==================== 2. 解放トリガー（差し戻し・ロック解除・下書きへ戻す） ====================
CREATE OR REPLACE FUNCTION invoice_billing_claims_release()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $fn$
BEGIN
  DELETE FROM invoice_billing_claims WHERE invoice_id = NEW.id;
  RETURN NEW;
END;
$fn$;

DROP TRIGGER IF EXISTS tr_invoice_billing_claims_release ON invoices;
CREATE TRIGGER tr_invoice_billing_claims_release
  AFTER UPDATE OF status ON invoices
  FOR EACH ROW
  WHEN (NEW.status IN ('draft', 'rejected'))
  EXECUTE FUNCTION invoice_billing_claims_release();

-- ==================== 3. 下書きの保存・CR の追加（PUT /invoice-editor/:id・POST /invoice-editor/:id/items） ====================
-- p_invoice        : {withholding_enabled?, subtotal_amount, tax_amount, total_amount, withholding_amount, payout_amount, notes?}
--                    withholding_enabled / notes はキーが無ければ変えない
-- p_delete_ids     : 消す明細 id（この請求書の行だけ消える）
-- p_updates        : [{id, unit_price?, quantity?, label?, price_change_reason?, manual_reason?, expense_date?, expense_payee?,
--                      sort_order?, total_amount?}]
--                    キーがある列だけ変える。行の種類で変えられる列を DB でも絞る:
--                      CR の行（creative_id あり）… 単価・理由・並び順・金額（数量は常に 1）
--                      作業時間・一式の行 … 並び順だけ（単価・数量・品目・金額は変えない）
--                      立替経費の行（cost_type='expense'）… 品目・単価・日付・支払先・並び順・金額（数量は 1）
--                      過払いの調整の行（cost_type='adjustment'）… 品目・単価・理由・並び順・金額（数量は 1）
--                      HFS外の行 … 品目・単価・数量・理由・並び順・金額
--                    1 件でも見つからなければ例外（ERRCODE P0002・HINT ITEM_NOT_FOUND）で全部取り消す。アプリは 409「再読み込みしてください」にする
-- p_inserts        : [{client_key, creative_id?, creative_label?, cost_type?, label, unit?, unit_price, quantity,
--                      manual_reason?, original_unit_price?, price_change_reason?, sort_order, total_amount,
--                      expense_date?, expense_payee?, receipt_status?, receipt_missing_reason?}]
--                    HFS外・立替経費・過払いの調整の行（PUT）と、HFS の CR の行（POST …/items）。CR の行・立替経費・調整の行の数量は 1
-- p_receipt_writes : [{id, guard_file_id, receipt_status?, receipt_missing_reason?, clear_file?}]
--                    立替経費の行の領収書の状態・理由。行の receipt_file_id が guard_file_id と同じときだけ書く
--                    （古いタブの自動保存が、別の画面で付けた写真を消さないように）。clear_file=true なら写真の記録も外す
-- 戻り値 : {ok:true, updated_at, id_map:{client_key:id}, receipt_applied:[id], receipt_conflicts:[id], deleted_receipt_file_ids:[file_id]}
--          {ok:false, code:'NOT_FOUND'|'NOT_EXCLUSIVE'|'NOT_EDITABLE'|'CONFLICT', status?, updated_at?}
DROP FUNCTION IF EXISTS invoice_editor_save_draft(UUID, TIMESTAMPTZ, JSONB, UUID[], JSONB, JSONB);
CREATE OR REPLACE FUNCTION invoice_editor_save_draft(
  p_invoice_id          UUID,
  p_expected_updated_at TIMESTAMPTZ,
  p_invoice             JSONB,
  p_delete_ids          UUID[],
  p_updates             JSONB,
  p_inserts             JSONB,
  p_receipt_writes      JSONB
) RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $fn$
DECLARE
  v_inv        invoices%ROWTYPE;
  v_n          INTEGER;
  v_expected   INTEGER;
  v_rec        RECORD;
  v_w          JSONB;
  v_new_id     UUID;
  v_id_map     JSONB := '{}'::jsonb;
  v_applied    JSONB := '[]'::jsonb;
  v_conflicts  JSONB := '[]'::jsonb;
  v_trash      JSONB := '[]'::jsonb;
  v_is_cr      BOOLEAN;
  v_qty1       BOOLEAN;
  v_updated    TIMESTAMPTZ;
BEGIN
  SELECT * INTO v_inv FROM invoices WHERE id = p_invoice_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NOT_FOUND');
  END IF;
  IF v_inv.tax_mode IS DISTINCT FROM 'exclusive' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NOT_EXCLUSIVE');
  END IF;
  IF v_inv.status IS NULL OR v_inv.status NOT IN ('draft', 'rejected') THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NOT_EDITABLE', 'status', v_inv.status);
  END IF;
  IF p_expected_updated_at IS NULL OR v_inv.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RETURN jsonb_build_object('ok', false, 'code', 'CONFLICT', 'updated_at', v_inv.updated_at);
  END IF;

  -- 明細の削除（この請求書の行だけ）。消した行に付いていた領収書ファイルを返す（アプリが Drive のゴミ箱へ送る）
  IF p_delete_ids IS NOT NULL AND cardinality(p_delete_ids) > 0 THEN
    WITH d AS (
      DELETE FROM invoice_items WHERE invoice_id = p_invoice_id AND id = ANY (p_delete_ids)
      RETURNING receipt_file_id
    )
    SELECT COALESCE(jsonb_agg(receipt_file_id) FILTER (WHERE receipt_file_id IS NOT NULL), '[]'::jsonb)
      INTO v_trash FROM d;
  END IF;

  -- 明細の更新（この請求書の行だけ・1 件でも見つからなければ全部取り消す）
  IF p_updates IS NOT NULL AND jsonb_typeof(p_updates) = 'array' AND jsonb_array_length(p_updates) > 0 THEN
    -- 同じ id が 2 回来たら行数が合わないので、id の種類数で数える（どちらの値が勝つかはアプリが重複を送らない前提）
    SELECT count(DISTINCT (e->>'id')) INTO v_expected FROM jsonb_array_elements(p_updates) AS e;
    UPDATE invoice_items ii SET
      unit_price = CASE
        WHEN ii.creative_id IS NULL AND ii.cost_type IN ('hourly_fee', 'hourly_expense', 'installment_fee') THEN ii.unit_price
        WHEN u.v ? 'unit_price' THEN (u.v->>'unit_price')::INTEGER
        ELSE ii.unit_price END,
      quantity = CASE
        WHEN ii.creative_id IS NOT NULL THEN 1
        WHEN ii.cost_type IN ('hourly_fee', 'hourly_expense', 'installment_fee') THEN ii.quantity
        WHEN ii.cost_type IN ('expense', 'adjustment') THEN 1
        WHEN u.v ? 'quantity' THEN (u.v->>'quantity')::NUMERIC
        ELSE ii.quantity END,
      label = CASE
        WHEN ii.creative_id IS NULL AND COALESCE(ii.cost_type, '') NOT IN ('hourly_fee', 'hourly_expense', 'installment_fee')
             AND u.v ? 'label' THEN COALESCE(u.v->>'label', '')
        ELSE ii.label END,
      price_change_reason = CASE WHEN ii.creative_id IS NOT NULL AND u.v ? 'price_change_reason'
        THEN u.v->>'price_change_reason' ELSE ii.price_change_reason END,
      manual_reason = CASE
        WHEN ii.creative_id IS NULL AND COALESCE(ii.cost_type, '') NOT IN ('hourly_fee', 'hourly_expense', 'installment_fee', 'expense')
             AND u.v ? 'manual_reason' THEN u.v->>'manual_reason'
        ELSE ii.manual_reason END,
      expense_date = CASE WHEN ii.creative_id IS NULL AND ii.cost_type = 'expense' AND u.v ? 'expense_date'
        THEN (u.v->>'expense_date')::DATE ELSE ii.expense_date END,
      expense_payee = CASE WHEN ii.creative_id IS NULL AND ii.cost_type = 'expense' AND u.v ? 'expense_payee'
        THEN u.v->>'expense_payee' ELSE ii.expense_payee END,
      sort_order = CASE WHEN u.v ? 'sort_order' THEN (u.v->>'sort_order')::INTEGER ELSE ii.sort_order END,
      total_amount = CASE
        -- 作業時間・一式の行の金額はサーバー計算の固定額（単価そのまま・アプリの lineAmount と同じ）。送られてきた値は使わない
        WHEN ii.creative_id IS NULL AND ii.cost_type IN ('hourly_fee', 'hourly_expense', 'installment_fee') THEN COALESCE(ii.unit_price, 0)
        WHEN u.v ? 'total_amount' THEN (u.v->>'total_amount')::INTEGER
        ELSE ii.total_amount END
    FROM jsonb_array_elements(p_updates) AS u(v)
    WHERE ii.id = (u.v->>'id')::UUID AND ii.invoice_id = p_invoice_id;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    IF v_n <> v_expected THEN
      RAISE EXCEPTION 'invoice_editor_save_draft: item not found (% of %)', v_n, v_expected
        USING ERRCODE = 'P0002', HINT = 'ITEM_NOT_FOUND';
    END IF;
  END IF;

  -- 立替経費の領収書の状態・理由（画面が見ていた写真と DB が同じ行だけ。食い違えば書かずに返す）
  IF p_receipt_writes IS NOT NULL AND jsonb_typeof(p_receipt_writes) = 'array' THEN
    FOR v_w IN SELECT value FROM jsonb_array_elements(p_receipt_writes)
    LOOP
      UPDATE invoice_items ii SET
        receipt_status = CASE WHEN v_w ? 'receipt_status' THEN v_w->>'receipt_status' ELSE ii.receipt_status END,
        receipt_missing_reason = CASE WHEN v_w ? 'receipt_missing_reason' THEN v_w->>'receipt_missing_reason' ELSE ii.receipt_missing_reason END,
        receipt_file_id     = CASE WHEN COALESCE((v_w->>'clear_file')::BOOLEAN, false) THEN NULL ELSE ii.receipt_file_id END,
        receipt_file_name   = CASE WHEN COALESCE((v_w->>'clear_file')::BOOLEAN, false) THEN NULL ELSE ii.receipt_file_name END,
        receipt_mime_type   = CASE WHEN COALESCE((v_w->>'clear_file')::BOOLEAN, false) THEN NULL ELSE ii.receipt_mime_type END,
        receipt_uploaded_at = CASE WHEN COALESCE((v_w->>'clear_file')::BOOLEAN, false) THEN NULL ELSE ii.receipt_uploaded_at END
      WHERE ii.id = (v_w->>'id')::UUID AND ii.invoice_id = p_invoice_id
        AND ii.creative_id IS NULL AND ii.cost_type = 'expense'
        AND ii.receipt_file_id IS NOT DISTINCT FROM NULLIF(v_w->>'guard_file_id', '');
      GET DIAGNOSTICS v_n = ROW_COUNT;
      IF v_n > 0 THEN
        v_applied := v_applied || jsonb_build_array(v_w->>'id');
        IF COALESCE((v_w->>'clear_file')::BOOLEAN, false) AND NULLIF(v_w->>'guard_file_id', '') IS NOT NULL THEN
          v_trash := v_trash || jsonb_build_array(v_w->>'guard_file_id');
        END IF;
      ELSE
        v_conflicts := v_conflicts || jsonb_build_array(v_w->>'id');
      END IF;
    END LOOP;
  END IF;

  -- 行の追加（HFS外・立替経費・過払いの調整・HFS の CR）
  IF p_inserts IS NOT NULL AND jsonb_typeof(p_inserts) = 'array' THEN
    FOR v_rec IN
      SELECT * FROM jsonb_to_recordset(p_inserts) AS x(
        client_key TEXT, creative_id UUID, creative_label TEXT, cost_type TEXT, label TEXT, unit TEXT,
        unit_price INTEGER, quantity NUMERIC, manual_reason TEXT, original_unit_price INTEGER, price_change_reason TEXT,
        sort_order INTEGER, total_amount INTEGER,
        expense_date DATE, expense_payee TEXT, receipt_status TEXT, receipt_missing_reason TEXT)
    LOOP
      v_is_cr := v_rec.creative_id IS NOT NULL;
      v_qty1  := v_is_cr OR COALESCE(v_rec.cost_type, '') IN ('expense', 'adjustment');
      INSERT INTO invoice_items (
        invoice_id, creative_id, creative_label, cost_type, label, unit, unit_price, quantity,
        manual_reason, original_unit_price, price_change_reason, is_special, special_reason, sort_order, total_amount,
        expense_date, expense_payee, receipt_status, receipt_missing_reason
      ) VALUES (
        p_invoice_id, v_rec.creative_id, v_rec.creative_label, v_rec.cost_type, COALESCE(v_rec.label, ''),
        COALESCE(v_rec.unit, CASE WHEN v_is_cr THEN '本' ELSE '式' END),
        v_rec.unit_price,
        CASE WHEN v_qty1 THEN 1 ELSE COALESCE(v_rec.quantity, 1) END,
        CASE WHEN v_is_cr OR v_rec.cost_type = 'expense' THEN NULL ELSE v_rec.manual_reason END,
        CASE WHEN v_is_cr THEN v_rec.original_unit_price ELSE NULL END,
        CASE WHEN v_is_cr THEN v_rec.price_change_reason ELSE NULL END,
        false, NULL, COALESCE(v_rec.sort_order, 0), COALESCE(v_rec.total_amount, 0),
        CASE WHEN NOT v_is_cr AND v_rec.cost_type = 'expense' THEN v_rec.expense_date ELSE NULL END,
        CASE WHEN NOT v_is_cr AND v_rec.cost_type = 'expense' THEN v_rec.expense_payee ELSE NULL END,
        CASE WHEN NOT v_is_cr AND v_rec.cost_type = 'expense' THEN v_rec.receipt_status ELSE NULL END,
        CASE WHEN NOT v_is_cr AND v_rec.cost_type = 'expense' THEN v_rec.receipt_missing_reason ELSE NULL END
      ) RETURNING id INTO v_new_id;
      IF v_rec.client_key IS NOT NULL AND v_rec.client_key <> '' THEN
        v_id_map := v_id_map || jsonb_build_object(v_rec.client_key, v_new_id);
      END IF;
    END LOOP;
  END IF;

  -- 請求書の合計（アプリが保存後の明細から計算した値）と更新時刻
  UPDATE invoices SET
    withholding_enabled = CASE WHEN p_invoice ? 'withholding_enabled'
      THEN (p_invoice->>'withholding_enabled')::BOOLEAN ELSE withholding_enabled END,
    subtotal_amount     = (p_invoice->>'subtotal_amount')::INTEGER,
    tax_amount          = (p_invoice->>'tax_amount')::INTEGER,
    total_amount        = (p_invoice->>'total_amount')::INTEGER,
    withholding_amount  = (p_invoice->>'withholding_amount')::INTEGER,
    payout_amount       = (p_invoice->>'payout_amount')::INTEGER,
    notes               = CASE WHEN p_invoice ? 'notes' THEN p_invoice->>'notes' ELSE notes END,
    updated_at          = clock_timestamp()
  WHERE id = p_invoice_id
  RETURNING updated_at INTO v_updated;

  RETURN jsonb_build_object('ok', true, 'updated_at', v_updated, 'id_map', v_id_map,
    'receipt_applied', v_applied, 'receipt_conflicts', v_conflicts, 'deleted_receipt_file_ids', v_trash);
END;
$fn$;

-- ==================== 4. 提出（POST /invoice-editor/:id/submit） ====================
-- アプリ（routes/haruka.js）が「本人の分・納品済み・参考単価・理由・領収書・合計一致」を検証した明細の指紋を渡し、
-- この関数がロックの中で「その明細のまま」「二重請求なし」を確かめてから確定する。
-- p_items       : 検証に使った明細の指紋 [{id, creative_id, cost_type, unit_price, quantity, label, price_change_reason, manual_reason}]（請求書の全行）
--                 領収書の列は入れない（ロックの外で変わるのはアップロード関数の「添付あり」だけで、判定を厳しくする方向には働かない。
--                 自動保存は updated_at を進めるので、楽観ロックで止まる）
-- p_ref_updates : 提出時点で再計算した参考単価 [{id, original_unit_price}]
-- p_totals      : {subtotal, tax, total, withholding, payout}
-- 戻り値 : {ok:true, invoice:{…}} /
--          {ok:false, code:'NOT_FOUND'|'NO_ISSUER'|'NOT_EXCLUSIVE'|'NOT_EDITABLE'|'CONFLICT'|'STALE_ITEMS'|'DUPLICATE', problems?}
CREATE OR REPLACE FUNCTION invoice_editor_submit(
  p_invoice_id          UUID,
  p_expected_updated_at TIMESTAMPTZ,
  p_items               JSONB,
  p_ref_updates         JSONB,
  p_totals              JSONB
) RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $fn$
DECLARE
  v_issuer   UUID;
  v_inv      invoices%ROWTYPE;
  v_diff     INTEGER;
  v_problems JSONB;
  v_now      TIMESTAMPTZ;
BEGIN
  SELECT issuer_id INTO v_issuer FROM invoices WHERE id = p_invoice_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NOT_FOUND');
  END IF;
  IF v_issuer IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NO_ISSUER');
  END IF;

  -- 同じ発行者の提出を 1 本ずつに並べる（ロック順: advisory → 請求書行。保存・領収書は請求書行からなので循環しない）
  PERFORM pg_advisory_xact_lock(hashtextextended('invoice_billing:' || v_issuer::TEXT, 0));

  SELECT * INTO v_inv FROM invoices WHERE id = p_invoice_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NOT_FOUND');
  END IF;
  IF v_inv.issuer_id IS DISTINCT FROM v_issuer THEN
    RETURN jsonb_build_object('ok', false, 'code', 'CONFLICT', 'updated_at', v_inv.updated_at);
  END IF;
  IF v_inv.tax_mode IS DISTINCT FROM 'exclusive' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NOT_EXCLUSIVE');
  END IF;
  IF v_inv.status IS NULL OR v_inv.status NOT IN ('draft', 'rejected') THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NOT_EDITABLE', 'status', v_inv.status);
  END IF;
  IF p_expected_updated_at IS NULL OR v_inv.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RETURN jsonb_build_object('ok', false, 'code', 'CONFLICT', 'updated_at', v_inv.updated_at);
  END IF;

  -- 明細がアプリの検証時と同じか（行の増減・単価・数量・CR・役割・品目・理由のどれかが違えば止める）
  WITH cur AS (
    SELECT id, creative_id, cost_type, unit_price, quantity, label, price_change_reason, manual_reason
    FROM invoice_items WHERE invoice_id = p_invoice_id
  ), sent AS (
    SELECT id, creative_id, cost_type, unit_price, quantity, label, price_change_reason, manual_reason
    FROM jsonb_to_recordset(COALESCE(p_items, '[]'::jsonb))
      AS x(id UUID, creative_id UUID, cost_type TEXT, unit_price INTEGER, quantity NUMERIC,
           label TEXT, price_change_reason TEXT, manual_reason TEXT)
  )
  SELECT count(*) INTO v_diff FROM (
    (SELECT * FROM cur EXCEPT ALL SELECT * FROM sent)
    UNION ALL
    (SELECT * FROM sent EXCEPT ALL SELECT * FROM cur)
  ) d;
  IF v_diff > 0 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'STALE_ITEMS');
  END IF;

  -- 二重請求: この請求書の中での重複
  SELECT jsonb_agg(jsonb_build_object('item_id', ii.id, 'creative_id', ii.creative_id, 'cost_type', ii.cost_type,
                                      'code', 'DUPLICATE_IN_INVOICE'))
    INTO v_problems
  FROM invoice_items ii
  WHERE ii.invoice_id = p_invoice_id AND ii.creative_id IS NOT NULL AND ii.cost_type IS NOT NULL
    AND (ii.creative_id, ii.cost_type) IN (
      SELECT creative_id, cost_type FROM invoice_items
      WHERE invoice_id = p_invoice_id AND creative_id IS NOT NULL AND cost_type IS NOT NULL
      GROUP BY creative_id, cost_type HAVING count(*) > 1);
  IF v_problems IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'DUPLICATE', 'problems', v_problems);
  END IF;

  -- 二重請求: 本人の他の請求書（新方式の請求済み記録 ＋ 旧方式も含む提出済み・承認済みの明細）
  SELECT jsonb_agg(jsonb_build_object('item_id', m.id, 'creative_id', m.creative_id, 'cost_type', m.cost_type,
                                      'code', 'DUPLICATE'))
    INTO v_problems
  FROM invoice_items m
  WHERE m.invoice_id = p_invoice_id AND m.creative_id IS NOT NULL AND m.cost_type IS NOT NULL
    AND (
      EXISTS (SELECT 1 FROM invoice_billing_claims c
              WHERE c.issuer_id = v_issuer AND c.creative_id = m.creative_id AND c.cost_type = m.cost_type
                AND c.invoice_id <> p_invoice_id)
      OR EXISTS (SELECT 1 FROM invoice_items o JOIN invoices i ON i.id = o.invoice_id
                 WHERE o.creative_id = m.creative_id AND o.cost_type = m.cost_type
                   AND i.issuer_id = v_issuer AND i.status IN ('submitted', 'approved') AND i.id <> p_invoice_id)
    );
  IF v_problems IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'DUPLICATE', 'problems', v_problems);
  END IF;

  -- 参考単価を提出時点の値で控え直す
  IF p_ref_updates IS NOT NULL AND jsonb_typeof(p_ref_updates) = 'array' AND jsonb_array_length(p_ref_updates) > 0 THEN
    UPDATE invoice_items ii SET original_unit_price = (u.v->>'original_unit_price')::INTEGER
    FROM jsonb_array_elements(p_ref_updates) AS u(v)
    WHERE ii.id = (u.v->>'id')::UUID AND ii.invoice_id = p_invoice_id AND ii.creative_id IS NOT NULL;
  END IF;

  -- 請求済み記録（主キーで物理的に一意。万一ここで重複すれば unique_violation で全体が取り消される）
  DELETE FROM invoice_billing_claims WHERE invoice_id = p_invoice_id;
  INSERT INTO invoice_billing_claims (issuer_id, creative_id, cost_type, invoice_id, invoice_item_id)
  SELECT v_issuer, ii.creative_id, ii.cost_type, p_invoice_id, ii.id
  FROM invoice_items ii
  WHERE ii.invoice_id = p_invoice_id AND ii.creative_id IS NOT NULL AND ii.cost_type IS NOT NULL;

  -- 提出確定（金額列はアプリが検証済みの明細から再計算した値）
  v_now := clock_timestamp();
  UPDATE invoices SET
    status             = 'submitted',
    submitted_at       = v_now,
    updated_at         = v_now,
    subtotal_amount    = (p_totals->>'subtotal')::INTEGER,
    tax_amount         = (p_totals->>'tax')::INTEGER,
    total_amount       = (p_totals->>'total')::INTEGER,
    withholding_amount = (p_totals->>'withholding')::INTEGER,
    payout_amount      = (p_totals->>'payout')::INTEGER
  WHERE id = p_invoice_id
  RETURNING * INTO v_inv;

  RETURN jsonb_build_object('ok', true, 'invoice', to_jsonb(v_inv));
END;
$fn$;

-- 関数は service_role（アプリ）だけが呼べる
REVOKE ALL ON FUNCTION invoice_editor_save_draft(UUID, TIMESTAMPTZ, JSONB, UUID[], JSONB, JSONB, JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION invoice_editor_save_draft(UUID, TIMESTAMPTZ, JSONB, UUID[], JSONB, JSONB, JSONB) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION invoice_editor_save_draft(UUID, TIMESTAMPTZ, JSONB, UUID[], JSONB, JSONB, JSONB) TO service_role;
REVOKE ALL ON FUNCTION invoice_editor_submit(UUID, TIMESTAMPTZ, JSONB, JSONB, JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION invoice_editor_submit(UUID, TIMESTAMPTZ, JSONB, JSONB, JSONB) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION invoice_editor_submit(UUID, TIMESTAMPTZ, JSONB, JSONB, JSONB) TO service_role;
REVOKE ALL ON FUNCTION invoice_billing_claims_release() FROM PUBLIC;
REVOKE ALL ON FUNCTION invoice_billing_claims_release() FROM anon, authenticated;

COMMENT ON FUNCTION invoice_editor_save_draft(UUID, TIMESTAMPTZ, JSONB, UUID[], JSONB, JSONB, JSONB) IS
  'ADR046追補: 請求書エディタの下書き保存・CR の追加。請求書行を FOR UPDATE で押さえ、状態・楽観ロックを確かめてから明細と合計を 1 トランザクションで書く';
COMMENT ON FUNCTION invoice_editor_submit(UUID, TIMESTAMPTZ, JSONB, JSONB, JSONB) IS
  'ADR046追補: 請求書エディタの提出。発行者の advisory lock ＋ 請求書行の FOR UPDATE の中で、明細の指紋・二重請求を確かめて請求済み記録と提出を確定する';

-- ==================== 下書きから明細を外す・請求書を消すを 1 トランザクションで（ADR 046 追補 2026-11-24（4）） ====================
-- migrations/2026-11-24b_invoice_remove_items_and_delete_fn.sql と同じ。ロック順は invoice_editor_submit と同じ（advisory → invoices FOR UPDATE → invoice_items）
-- ==================== 1. 下書きから明細を外し、合計を書き直す ====================
-- p_requests          : 請求書ごとの依頼 [{invoice_id, delete_ids:[id], remaining:[指紋], expected:{tax_mode, withholding_enabled}, totals:{…}}]
--                         delete_ids … 外す明細 id（その請求書の行だけ消える。もう無い id は無視）
--                         remaining  … 外したあとに残るはずの明細の指紋 [{id, creative_id, cost_type, unit_price, quantity, total_amount}]（残り全行）
--                         expected   … アプリが合計を計算したときの請求書の値
--                         totals     … 残りの明細から計算した合計
--                                        新方式（exclusive）… {subtotal_amount, tax_amount, total_amount, withholding_amount, payout_amount}
--                                        旧方式（inclusive）… {total_amount}
-- p_editable_statuses : 外してよい状態（draft / rejected の部分集合。admin-status は {draft}、納品の取り消しは {draft,rejected}）
-- p_all_or_nothing    : true なら、1 件でも NOT_EDITABLE / STALE があれば何も書かずに {ok:false} を返す
-- 戻り値 : {ok:true,  results:[{invoice_id, result:'OK'|'NOT_FOUND'|'NOT_EDITABLE'|'STALE', status?, deleted_ids?}]}
--          {ok:false, code:'NOT_EDITABLE'|'STALE', results:[…]}（p_all_or_nothing のときだけ・何も書いていない）
DROP FUNCTION IF EXISTS invoice_remove_items_recalc(UUID, TEXT[], UUID[], JSONB, JSONB, JSONB);
CREATE OR REPLACE FUNCTION invoice_remove_items_recalc(
  p_requests          JSONB,
  p_editable_statuses TEXT[],
  p_all_or_nothing    BOOLEAN
) RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $fn$
DECLARE
  v_ids      UUID[];
  v_issuer   UUID;
  v_req      JSONB;
  v_inv      invoices%ROWTYPE;
  v_inv_id   UUID;
  v_del      UUID[];
  v_diff     INTEGER;
  v_code     TEXT;
  v_results  JSONB := '[]'::jsonb;
  v_ok_reqs  JSONB := '[]'::jsonb;
  v_bad      TEXT := NULL;
  v_deleted  JSONB;
  v_t        JSONB;
BEGIN
  IF p_editable_statuses IS NULL OR cardinality(p_editable_statuses) = 0
     OR EXISTS (SELECT 1 FROM unnest(p_editable_statuses) s WHERE s IS NULL OR s NOT IN ('draft', 'rejected')) THEN
    RAISE EXCEPTION 'invoice_remove_items_recalc: editable statuses must be draft/rejected (%)', p_editable_statuses
      USING ERRCODE = '22023';
  END IF;
  IF p_requests IS NULL OR jsonb_typeof(p_requests) <> 'array' THEN
    RAISE EXCEPTION 'invoice_remove_items_recalc: p_requests must be an array' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_requests) r
             WHERE NOT (r ? 'invoice_id') OR NOT (r ? 'totals') OR NOT ((r->'totals') ? 'total_amount')) THEN
    RAISE EXCEPTION 'invoice_remove_items_recalc: each request needs invoice_id and totals.total_amount' USING ERRCODE = '22023';
  END IF;
  SELECT array_agg(DISTINCT (r->>'invoice_id')::UUID) INTO v_ids FROM jsonb_array_elements(p_requests) r;
  IF v_ids IS NULL THEN
    RETURN jsonb_build_object('ok', true, 'results', '[]'::jsonb);
  END IF;
  IF cardinality(v_ids) <> jsonb_array_length(p_requests) THEN
    RAISE EXCEPTION 'invoice_remove_items_recalc: duplicate invoice_id in p_requests' USING ERRCODE = '22023';
  END IF;

  -- 提出（invoice_editor_submit）と同じ順でロックする: 発行者の advisory（発行者 id 順）→ 請求書行（id 順）→ 明細（id 順）
  FOR v_issuer IN
    SELECT DISTINCT issuer_id FROM invoices WHERE id = ANY (v_ids) AND issuer_id IS NOT NULL ORDER BY issuer_id
  LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('invoice_billing:' || v_issuer::TEXT, 0));
  END LOOP;
  PERFORM 1 FROM invoices WHERE id = ANY (v_ids) ORDER BY id FOR UPDATE;
  PERFORM 1 FROM invoice_items WHERE invoice_id = ANY (v_ids) ORDER BY id FOR UPDATE;

  -- 1 周目: 確かめるだけ（まだ何も書かない）
  FOR v_req IN
    SELECT r FROM jsonb_array_elements(p_requests) r ORDER BY (r->>'invoice_id')::UUID
  LOOP
    v_inv_id := (v_req->>'invoice_id')::UUID;
    v_del := COALESCE(ARRAY(SELECT jsonb_array_elements_text(COALESCE(v_req->'delete_ids', '[]'::jsonb))::UUID), ARRAY[]::UUID[]);
    SELECT * INTO v_inv FROM invoices WHERE id = v_inv_id;
    IF NOT FOUND THEN
      v_code := 'NOT_FOUND';
    ELSIF v_inv.status IS NULL OR NOT (v_inv.status = ANY (p_editable_statuses)) THEN
      v_code := 'NOT_EDITABLE';
    ELSIF v_inv.tax_mode IS DISTINCT FROM (v_req->'expected'->>'tax_mode')
       OR v_inv.withholding_enabled IS DISTINCT FROM (v_req->'expected'->>'withholding_enabled')::BOOLEAN THEN
      v_code := 'STALE';
    ELSIF v_inv.tax_mode = 'exclusive'
       AND NOT ((v_req->'totals') ?& ARRAY['subtotal_amount', 'tax_amount', 'total_amount', 'withholding_amount', 'payout_amount']) THEN
      -- 新方式は小計〜差引の 5 列がそろっていないと NULL を書いてしまう（立替経費・源泉の集計が狂う）
      RAISE EXCEPTION 'invoice_remove_items_recalc: exclusive invoice % needs all 5 totals', v_inv_id USING ERRCODE = '22023';
    ELSE
      -- 外したあとに残る明細が、アプリが合計を計算した明細と同じか（行の増減・単価・数量・金額・CR・役割）
      WITH cur AS (
        SELECT id, creative_id, cost_type, unit_price, quantity, total_amount
        FROM invoice_items
        WHERE invoice_id = v_inv_id AND NOT (id = ANY (v_del))
      ), sent AS (
        SELECT id, creative_id, cost_type, unit_price, quantity, total_amount
        FROM jsonb_to_recordset(COALESCE(v_req->'remaining', '[]'::jsonb))
          AS x(id UUID, creative_id UUID, cost_type TEXT, unit_price INTEGER, quantity NUMERIC, total_amount INTEGER)
      )
      SELECT count(*) INTO v_diff FROM (
        (SELECT * FROM cur EXCEPT ALL SELECT * FROM sent)
        UNION ALL
        (SELECT * FROM sent EXCEPT ALL SELECT * FROM cur)
      ) d;
      v_code := CASE WHEN v_diff > 0 THEN 'STALE' ELSE 'OK' END;
    END IF;

    IF v_code = 'OK' THEN
      v_ok_reqs := v_ok_reqs || jsonb_build_array(v_req);
    ELSE
      v_results := v_results || jsonb_build_array(jsonb_build_object(
        'invoice_id', v_inv_id, 'result', v_code, 'status', CASE WHEN v_code = 'NOT_FOUND' THEN NULL ELSE v_inv.status END));
      IF v_code = 'NOT_EDITABLE' THEN v_bad := 'NOT_EDITABLE';
      ELSIF v_code = 'STALE' AND v_bad IS NULL THEN v_bad := 'STALE';
      END IF;
    END IF;
  END LOOP;

  IF COALESCE(p_all_or_nothing, false) AND v_bad IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', v_bad, 'results', v_results);
  END IF;

  -- 2 周目: 確かめた請求書だけ、明細を消して合計を書く
  FOR v_req IN SELECT value FROM jsonb_array_elements(v_ok_reqs)
  LOOP
    v_inv_id := (v_req->>'invoice_id')::UUID;
    v_del := COALESCE(ARRAY(SELECT jsonb_array_elements_text(COALESCE(v_req->'delete_ids', '[]'::jsonb))::UUID), ARRAY[]::UUID[]);
    v_t := v_req->'totals';
    v_deleted := '[]'::jsonb;
    IF cardinality(v_del) > 0 THEN
      -- 内訳は外部キー ON DELETE CASCADE でも消えるが、明示して消す
      DELETE FROM invoice_item_details
      WHERE invoice_item_id IN (SELECT id FROM invoice_items WHERE invoice_id = v_inv_id AND id = ANY (v_del));
      WITH d AS (
        DELETE FROM invoice_items WHERE invoice_id = v_inv_id AND id = ANY (v_del)
        RETURNING id
      )
      SELECT COALESCE(jsonb_agg(id), '[]'::jsonb) INTO v_deleted FROM d;
    END IF;
    SELECT * INTO v_inv FROM invoices WHERE id = v_inv_id;
    IF v_inv.tax_mode = 'exclusive' THEN
      UPDATE invoices SET
        subtotal_amount    = (v_t->>'subtotal_amount')::INTEGER,
        tax_amount         = (v_t->>'tax_amount')::INTEGER,
        total_amount       = (v_t->>'total_amount')::INTEGER,
        withholding_amount = (v_t->>'withholding_amount')::INTEGER,
        payout_amount      = (v_t->>'payout_amount')::INTEGER,
        updated_at         = clock_timestamp()
      WHERE id = v_inv_id;
    ELSE
      UPDATE invoices SET
        total_amount = (v_t->>'total_amount')::INTEGER,
        updated_at   = clock_timestamp()
      WHERE id = v_inv_id;
    END IF;
    v_results := v_results || jsonb_build_array(jsonb_build_object(
      'invoice_id', v_inv_id, 'result', 'OK', 'status', v_inv.status, 'deleted_ids', v_deleted));
  END LOOP;

  RETURN jsonb_build_object('ok', true, 'results', v_results);
END;
$fn$;

-- ==================== 2. 下書き・差し戻し中の請求書を明細ごと消す ====================
-- p_invoice_id        : 請求書
-- p_editable_statuses : 消してよい状態（draft / rejected の部分集合）
-- p_expected_issuer   : アプリが権限を確かめたときの発行者（違えば CONFLICT）。NULL なら発行者なしの請求書だけ
-- 戻り値 : {ok:true, receipt_file_ids:[file_id]}
--          {ok:false, code:'NOT_FOUND'|'NOT_EDITABLE'|'CONFLICT', status?}
CREATE OR REPLACE FUNCTION invoice_delete_editable(
  p_invoice_id        UUID,
  p_editable_statuses TEXT[],
  p_expected_issuer   UUID
) RETURNS JSONB
LANGUAGE plpgsql
SET search_path = public
AS $fn$
DECLARE
  v_issuer   UUID;
  v_inv      invoices%ROWTYPE;
  v_files    JSONB := '[]'::jsonb;
BEGIN
  IF p_editable_statuses IS NULL OR cardinality(p_editable_statuses) = 0
     OR EXISTS (SELECT 1 FROM unnest(p_editable_statuses) s WHERE s IS NULL OR s NOT IN ('draft', 'rejected')) THEN
    RAISE EXCEPTION 'invoice_delete_editable: editable statuses must be draft/rejected (%)', p_editable_statuses
      USING ERRCODE = '22023';
  END IF;

  SELECT issuer_id INTO v_issuer FROM invoices WHERE id = p_invoice_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NOT_FOUND');
  END IF;
  IF v_issuer IS DISTINCT FROM p_expected_issuer THEN
    RETURN jsonb_build_object('ok', false, 'code', 'CONFLICT');
  END IF;

  IF v_issuer IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('invoice_billing:' || v_issuer::TEXT, 0));
  END IF;

  SELECT * INTO v_inv FROM invoices WHERE id = p_invoice_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NOT_FOUND');
  END IF;
  IF v_inv.issuer_id IS DISTINCT FROM v_issuer THEN
    RETURN jsonb_build_object('ok', false, 'code', 'CONFLICT');
  END IF;
  IF v_inv.status IS NULL OR NOT (v_inv.status = ANY (p_editable_statuses)) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NOT_EDITABLE', 'status', v_inv.status);
  END IF;

  PERFORM 1 FROM invoice_items WHERE invoice_id = p_invoice_id ORDER BY id FOR UPDATE;

  SELECT COALESCE(jsonb_agg(receipt_file_id) FILTER (WHERE receipt_file_id IS NOT NULL), '[]'::jsonb)
    INTO v_files FROM invoice_items WHERE invoice_id = p_invoice_id;

  DELETE FROM invoice_item_details
  WHERE invoice_item_id IN (SELECT id FROM invoice_items WHERE invoice_id = p_invoice_id);
  DELETE FROM invoice_items WHERE invoice_id = p_invoice_id;
  DELETE FROM invoices WHERE id = p_invoice_id;

  RETURN jsonb_build_object('ok', true, 'receipt_file_ids', v_files);
END;
$fn$;

-- 関数は service_role（アプリ）だけが呼べる
REVOKE ALL ON FUNCTION invoice_remove_items_recalc(JSONB, TEXT[], BOOLEAN) FROM PUBLIC;
REVOKE ALL ON FUNCTION invoice_remove_items_recalc(JSONB, TEXT[], BOOLEAN) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION invoice_remove_items_recalc(JSONB, TEXT[], BOOLEAN) TO service_role;
REVOKE ALL ON FUNCTION invoice_delete_editable(UUID, TEXT[], UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION invoice_delete_editable(UUID, TEXT[], UUID) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION invoice_delete_editable(UUID, TEXT[], UUID) TO service_role;

COMMENT ON FUNCTION invoice_remove_items_recalc(JSONB, TEXT[], BOOLEAN) IS
  'ADR046追補: 下書き・差し戻し中の請求書（複数可）から明細を外し合計を書き直す。発行者の advisory lock → invoices FOR UPDATE → invoice_items の順でロックし、状態・残り明細の指紋を確かめてから 1 トランザクションで書く';
COMMENT ON FUNCTION invoice_delete_editable(UUID, TEXT[], UUID) IS
  'ADR046追補: 下書き・差し戻し中の請求書を明細ごと消す。invoice_editor_submit と同じ順でロックし、状態を確かめてから消す。領収書ファイル id を返す';


-- ==================== ADR 048 追補（2026-11-27）: 関数の search_path 固定と SECURITY DEFINER 関数の EXECUTE 整理 ====================
-- 正は migrations/2026-11-27_function_search_path_and_revoke_definer.sql（同内容）。
-- 新しく関数を作るときは SET search_path = public, pg_temp を付け、アプリ専用なら EXECUTE を service_role だけに絞る。
-- ============================== STEP 1 ==============================
DO $$
DECLARE
  sig  text;
  fn   regprocedure;
  n    integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '5s', true);
  FOREACH sig IN ARRAY ARRAY[
    'public.contract_deny_modification()',
    'public.contract_version_guard()',
    'public.delete_cost_entry_from_invoice_item()',
    'public.delete_revenue_entry_from_invoice()',
    'public.notify_ball_returned()',
    'public.set_creative_cost_overrides_updated_at()',
    'public.sync_cost_entry_from_invoice_item()',
    'public.sync_revenue_entry_from_invoice()',
    'public.touch_filename_templates_updated_at()',
    'public.trg_creative_round_replies_updated_at()',
    'public.trg_member_working_hours_daily_updated_at()',
    'public.trg_member_working_hours_profile_updated_at()',
    'public.trg_set_user_oauth_tokens_updated_at()',
    'public.trg_set_vfot_updated_at()',
    'public.trg_set_vous_updated_at()',
    'public.update_post_comment_count()',
    'public.update_post_reaction_count()',
    'public.update_tweet_comment_count()',
    'public.update_tweet_reaction_count()',
    'public.validate_filename_template_tokens(jsonb)'
  ]
  LOOP
    fn := to_regprocedure(sig);
    IF fn IS NULL THEN
      RAISE NOTICE 'スキップ（関数が無い）: %', sig;
      CONTINUE;
    END IF;
    EXECUTE format('ALTER FUNCTION %s SET search_path = public, pg_temp', fn);
    n := n + 1;
  END LOOP;
  RAISE NOTICE 'STEP 1: search_path を固定した関数 % 本', n;
END
$$;

-- ============================== STEP 2 ==============================
DO $$
DECLARE
  r          record;
  fname      text;
  in_policy  text;
  n_path     integer := 0;
  n_revoke   integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '5s', true);
  FOREACH fname IN ARRAY ARRAY[
    'get_my_role',
    'get_my_job_type',
    'is_active_user',
    'is_admin_or_producer',
    'is_director_or_above'
  ]
  LOOP
    FOR r IN
      SELECT p.oid::regprocedure AS fn, p.prosrc, p.prosecdef
        FROM pg_proc p
        JOIN pg_namespace ns ON ns.oid = p.pronamespace
       WHERE ns.nspname = 'public' AND p.proname = fname
    LOOP
      -- (a) search_path 固定（auth. を付けずに uid() を呼んでいる本体は固定すると解決できなくなるので触らない）
      IF r.prosrc ~* '(^|[^.a-z0-9_"])uid\s*\(' THEN
        RAISE NOTICE 'スキップ（本体が auth. なしで uid() を呼んでいる）search_path: %', r.fn;
      ELSE
        EXECUTE format('ALTER FUNCTION %s SET search_path = public, pg_temp', r.fn);
        n_path := n_path + 1;
      END IF;

      -- (b) Realtime 対象テーブルのポリシーから呼ばれていれば anon / authenticated の EXECUTE は残す
      SELECT string_agg(DISTINCT pol.tablename || '.' || pol.policyname, ', ')
        INTO in_policy
        FROM pg_policies pol
        JOIN pg_publication_tables pt
          ON pt.schemaname = pol.schemaname AND pt.tablename = pol.tablename
       WHERE pt.pubname = 'supabase_realtime'
         AND (COALESCE(pol.qual, '') ~* ('\m' || fname || '\s*\(')
           OR COALESCE(pol.with_check, '') ~* ('\m' || fname || '\s*\('));

      IF in_policy IS NOT NULL THEN
        RAISE NOTICE 'スキップ（Realtime 対象のポリシー % が呼んでいる）REVOKE: %', in_policy, r.fn;
      ELSE
        EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', r.fn);
        EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM anon, authenticated', r.fn);
        EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', r.fn);
        n_revoke := n_revoke + 1;
      END IF;

      IF NOT r.prosecdef THEN
        RAISE NOTICE '参考: % は SECURITY DEFINER ではない', r.fn;
      END IF;
    END LOOP;
  END LOOP;
  RAISE NOTICE 'STEP 2: search_path 固定 % 本 / EXECUTE を外した関数 % 本', n_path, n_revoke;
END
$$;


-- ==================== 🧾 クライアント向け書類（ADR 068） ====================
CREATE TABLE IF NOT EXISTS client_document_issuers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  detail_text TEXT NOT NULL DEFAULT '',
  registration_number TEXT,
  bank_text TEXT NOT NULL DEFAULT '',
  default_note TEXT NOT NULL DEFAULT '',
  is_default BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS client_documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kind TEXT NOT NULL DEFAULT 'invoice' CHECK (kind IN ('invoice', 'estimate', 'receipt')),
  number TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'issued', 'paid')),
  client_id UUID REFERENCES clients(id) ON DELETE SET NULL,
  client_name TEXT NOT NULL,
  honorific TEXT NOT NULL DEFAULT '御中',
  subject TEXT NOT NULL DEFAULT '',
  issue_date DATE NOT NULL,
  due_date DATE,
  issuer JSONB NOT NULL DEFAULT '{}'::jsonb,
  items JSONB NOT NULL DEFAULT '[]'::jsonb,
  subtotal BIGINT NOT NULL DEFAULT 0,
  tax BIGINT NOT NULL DEFAULT 0,
  withholding BIGINT NOT NULL DEFAULT 0,
  total BIGINT NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'hfs' CHECK (source IN ('hfs', 'invoy')),
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  issued_at TIMESTAMPTZ,
  paid_at TIMESTAMPTZ,
  archived_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (kind, number)
);
CREATE INDEX IF NOT EXISTS idx_client_documents_issue_date ON client_documents (kind, issue_date DESC);

-- 請求の統計で、同じ会社の別の名前をまとめる対応表（ADR 068 追補）
CREATE TABLE IF NOT EXISTS client_document_client_names (
  name TEXT PRIMARY KEY,
  group_name TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE client_document_client_names ENABLE ROW LEVEL SECURITY;
ALTER TABLE client_document_issuers ENABLE ROW LEVEL SECURITY;
ALTER TABLE client_documents ENABLE ROW LEVEL SECURITY;

INSERT INTO role_permissions (role, permission_key, allowed) VALUES
  ('admin',             'client_document.manage', true),
  ('secretary',         'client_document.manage', false),
  ('producer',          'client_document.manage', false),
  ('producer_director', 'client_document.manage', false),
  ('director',          'client_document.manage', false),
  ('editor',            'client_document.manage', false),
  ('designer',          'client_document.manage', false),
  ('external_director', 'client_document.manage', false)
ON CONFLICT (role, permission_key) DO NOTHING;

UPDATE role_permissions rp SET role_id = r.id
FROM roles r
WHERE rp.permission_key = 'client_document.manage' AND rp.role_id IS NULL AND r.code = rp.role;

-- 🧠 マインドマップ（会議・面談で話すことの下書きとテンプレート。ADR 070）
-- 新しい表を1つ足すだけ。いまあるデータには触らない。何度流しても同じ結果になる。

CREATE TABLE IF NOT EXISTS mindmaps (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  data JSONB NOT NULL,
  is_template BOOLEAN NOT NULL DEFAULT false,
  shared BOOLEAN NOT NULL DEFAULT false,
  meeting_at TIMESTAMPTZ,
  meeting_url TEXT,
  slides_url TEXT,
  rev INTEGER NOT NULL DEFAULT 1,
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_mindmaps_owner ON mindmaps (owner_id, updated_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_mindmaps_shared ON mindmaps (updated_at DESC) WHERE shared AND deleted_at IS NULL;

ALTER TABLE mindmaps ADD COLUMN IF NOT EXISTS link_hash TEXT;
ALTER TABLE mindmaps ADD COLUMN IF NOT EXISTS link_until TIMESTAMPTZ;
CREATE UNIQUE INDEX IF NOT EXISTS idx_mindmaps_link ON mindmaps (link_hash) WHERE link_hash IS NOT NULL;

COMMENT ON COLUMN mindmaps.link_hash IS '会議用マップとつなぐ鍵の SHA-256。鍵そのものは保存しない';
COMMENT ON COLUMN mindmaps.link_until IS '鍵の期限。過ぎたら使えない';

ALTER TABLE mindmaps ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE mindmaps IS 'マインドマップ（ADR 070）。本人だけが読み書き。shared=true のときだけ、ログインした人が見る・写すことができる';

CREATE TABLE IF NOT EXISTS mindmap_macs (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  key_hash TEXT NOT NULL UNIQUE,
  phone_url TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE mindmap_macs ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE mindmap_macs IS 'マインドマップの声・AIを動かす本人のMac。1人1台。最高管理者だけ';
COMMENT ON COLUMN mindmap_macs.key_hash IS '鍵の SHA-256。鍵そのものは保存しない';
COMMENT ON COLUMN mindmap_macs.phone_url IS 'スマホから、そのMacへつなぐ入口（本人の機器だけの網の中）';

-- 🚁 ドローンの飛行日誌（機体・飛行記録・日常点検・点検整備・飛行申請。ADR 076）
-- 新しい表を2つ足すだけ。いまあるデータには触らない。何度流しても同じ結果になる。

CREATE TABLE IF NOT EXISTS drone_aircraft (
  id UUID PRIMARY KEY,
  owner_id UUID NOT NULL REFERENCES users(id),
  data JSONB NOT NULL,
  shared BOOLEAN NOT NULL DEFAULT false,
  rev INTEGER NOT NULL DEFAULT 1,
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_drone_aircraft_owner ON drone_aircraft (owner_id) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS drone_log_entries (
  id UUID PRIMARY KEY,
  aircraft_id UUID NOT NULL REFERENCES drone_aircraft(id),
  created_by UUID NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL CHECK (kind IN ('flight', 'daily', 'maintenance', 'permit')),
  happened_at TIMESTAMPTZ NOT NULL,
  data JSONB NOT NULL,
  rev INTEGER NOT NULL DEFAULT 1,
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_drone_log_entries_aircraft ON drone_log_entries (aircraft_id, happened_at DESC) WHERE deleted_at IS NULL;

ALTER TABLE drone_aircraft ENABLE ROW LEVEL SECURITY;
ALTER TABLE drone_log_entries ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE drone_aircraft IS 'ドローンの機体（ADR 076）。持ち主だけが見る。shared=true のときだけ、ログインした人が見る・記録を足すことができる';
COMMENT ON TABLE drone_log_entries IS '飛行日誌の1件（ADR 076）。国の様式1〜3＋飛行申請。id は端末で作る（電波の無い場所からの送り直しで二重にしないため）';

-- ============================================================
-- ADR 060 Stage 2（migrations/2026-11-30_payout_prep_transfer_kana_external_payees.sql）
-- ============================================================
-- ============================================================
-- 1) users: 振込用カナ名義
-- ============================================================
ALTER TABLE users ADD COLUMN IF NOT EXISTS transfer_holder_kana TEXT;
COMMENT ON COLUMN users.transfer_holder_kana IS
  'ADR060: 振込用の受取人名（カナ）。屋号つき口座の「屋号カナ＋氏名カナ」など。あれば GMO 一括振込 CSV で account_holder_kana より優先。管理者が入力';

-- ============================================================
-- 2) external_payees: 外部の支払先
-- ============================================================
CREATE TABLE IF NOT EXISTS external_payees (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name                 TEXT NOT NULL,                          -- 表示名（会社名・屋号・氏名）
  payee_kind           TEXT NOT NULL DEFAULT 'business' CHECK (payee_kind IN ('individual', 'business')),
  contact              TEXT,                                   -- 連絡先（メール等・任意）
  note                 TEXT,
  -- 口座（任意。メンバー口座と同じ列名・同じ形式。全桁は API で返さない）
  bank_name            TEXT,
  bank_code            TEXT,
  branch_name          TEXT,
  branch_code          TEXT,
  account_type         TEXT,
  account_number       TEXT,
  account_holder_kana  TEXT,
  bank_info_updated_at TIMESTAMPTZ,
  is_active            BOOLEAN NOT NULL DEFAULT true,
  created_by           UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);
COMMENT ON TABLE external_payees IS 'ADR060: HFS に請求書の無い外部の支払先（外注の個人・事業者）。管理者のみ。口座は任意';
ALTER TABLE external_payees ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION external_payees_touch_bank_info_updated_at() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.account_number IS NOT NULL THEN NEW.bank_info_updated_at := now(); END IF;
  ELSIF NEW.bank_code           IS DISTINCT FROM OLD.bank_code
     OR NEW.branch_code         IS DISTINCT FROM OLD.branch_code
     OR NEW.account_type        IS DISTINCT FROM OLD.account_type
     OR NEW.account_number      IS DISTINCT FROM OLD.account_number
     OR NEW.account_holder_kana IS DISTINCT FROM OLD.account_holder_kana
     OR NEW.bank_name           IS DISTINCT FROM OLD.bank_name
     OR NEW.branch_name         IS DISTINCT FROM OLD.branch_name THEN
    NEW.bank_info_updated_at := now();
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_external_payees_touch_bank_info_updated_at ON external_payees;
CREATE TRIGGER trg_external_payees_touch_bank_info_updated_at
  BEFORE INSERT OR UPDATE ON external_payees
  FOR EACH ROW EXECUTE FUNCTION external_payees_touch_bank_info_updated_at();

-- ============================================================
-- 3) external_payments: 外部の支払先への支払予定（その月の分）
-- ============================================================
CREATE TABLE IF NOT EXISTS external_payments (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  payee_id        UUID NOT NULL REFERENCES external_payees(id) ON DELETE RESTRICT,
  year            INT NOT NULL,
  month           INT NOT NULL CHECK (month BETWEEN 1 AND 12),   -- どの月の支払いとして並べるか
  title           TEXT NOT NULL,                                  -- 内容（例: 撮影補助 11/12）
  amount          INTEGER NOT NULL CHECK (amount > 0),            -- 振込額（円）
  due_date        DATE,                                           -- 支払期限
  invoice_status  TEXT NOT NULL DEFAULT 'none' CHECK (invoice_status IN ('none', 'received', 'not_needed')),
  status          TEXT NOT NULL DEFAULT 'unpaid' CHECK (status IN ('unpaid', 'paid', 'cancelled')),
  paid_at         TIMESTAMPTZ,                                    -- 着金日（0:00 JST）
  memo            TEXT,                                           -- 受付番号など
  created_by      UUID REFERENCES users(id) ON DELETE SET NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
COMMENT ON TABLE external_payments IS 'ADR060: 外部の支払先への支払予定（相手・金額・期限・請求書の有無・支払済みか）。月末の支払い準備の一覧に並ぶ';
CREATE INDEX IF NOT EXISTS idx_external_payments_year_month ON external_payments(year, month);
CREATE INDEX IF NOT EXISTS idx_external_payments_payee ON external_payments(payee_id);
CREATE INDEX IF NOT EXISTS idx_external_payments_unpaid ON external_payments(status) WHERE status = 'unpaid';
ALTER TABLE external_payments ENABLE ROW LEVEL SECURITY;

