-- 🏢 納品ポスト：「そっと納品する」（ADR 071）
--   office_profiles.quiet_post … true の人は、オフィスのスクリーンで作品に名前を出さない
-- 足すだけ。RLS は office_profiles で有効化ずみ。二重に実行しても壊れない。
ALTER TABLE office_profiles ADD COLUMN IF NOT EXISTS quiet_post BOOLEAN NOT NULL DEFAULT false;
