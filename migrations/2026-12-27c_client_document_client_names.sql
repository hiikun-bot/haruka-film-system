-- 請求の統計で、社名が変わった取引先などを 1 社にまとめる対応表（ADR 068 追補）。何度流しても同じ結果になる。
-- 見るのも直すのも最高管理者だけ（API で止める）。対応の中身はリポジトリに書かない。
CREATE TABLE IF NOT EXISTS client_document_client_names (
  name TEXT PRIMARY KEY,
  group_name TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE client_document_client_names ENABLE ROW LEVEL SECURITY;
