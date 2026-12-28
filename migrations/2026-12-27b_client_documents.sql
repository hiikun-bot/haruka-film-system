-- 🧾 クライアント向け書類（請求書・見積書・領収書）を HFS で作る（ADR 068）
-- メンバー請求書の invoices とは別のテーブル。売上（project_revenue_entries）へは自動で載せない。
-- 権限キー client_document.manage は admin だけ true。何度流しても同じ結果になる。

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
