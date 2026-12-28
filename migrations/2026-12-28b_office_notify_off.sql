-- 🔔 お知らせの種類ごとの設定（ADR 081）：受け取らない種類だけを、本人の行に持つ（空＝全部受け取る）
-- 足すだけ。二重に実行しても壊れない。office_profiles は RLS 有効のまま。
ALTER TABLE office_profiles ADD COLUMN IF NOT EXISTS notify_off TEXT[] NOT NULL DEFAULT '{}';
