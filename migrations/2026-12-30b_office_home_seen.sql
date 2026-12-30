-- 📲 ホーム画面に追加（ADR 093）：アイコンから最後に開いた日時を、端末の種類（ios / android）ごとに本人の行に持つ
-- 足すだけ。二重に実行しても壊れない。office_profiles は RLS 有効のまま。
ALTER TABLE office_profiles ADD COLUMN IF NOT EXISTS home_seen JSONB NOT NULL DEFAULT '{}';
