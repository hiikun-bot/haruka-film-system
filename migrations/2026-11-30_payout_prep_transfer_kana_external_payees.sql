-- 月末の支払い準備 Stage 2（ADR 060）: 振込用カナ名義 ＋ 外部の支払先・支払予定
--
-- 1) users.transfer_holder_kana
--    屋号つき口座の振込用の受取人名（「屋号カナ＋氏名カナ」）。あれば GMO 一括振込 CSV の受取人名に優先して使う。
--    口座名義（account_holder_kana）は本人が契約ウィザードで入れた値のまま残す（上書きしない）。
-- 2) external_payees（外部の支払先: HFS に請求書の無い外注の個人・事業者）
--    口座は必須にしない。持たせる場合はメンバー口座（users）と同じ保護:
--    RLS 有効・ポリシーなし（service_role のみ）／API は管理者のみ・口座番号は下 4 桁で返す／口座変更日時をトリガーで記録
-- 3) external_payments（その月の支払予定: 相手・金額・期限・請求書の有無・支払済みか）
--
-- 冪等: 何度流しても同じ状態になる。コード側（Stage 3）は列・テーブルが無くても落ちない。
-- ★ 実行手順: このファイル全体を Supabase の SQL Editor に貼って 1 回で実行してよい。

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

-- 確認
SELECT
  (SELECT count(*) FROM information_schema.columns WHERE table_name = 'users' AND column_name = 'transfer_holder_kana') AS users_transfer_holder_kana,
  (SELECT relrowsecurity FROM pg_class WHERE relname = 'external_payees')  AS external_payees_rls,
  (SELECT relrowsecurity FROM pg_class WHERE relname = 'external_payments') AS external_payments_rls;
