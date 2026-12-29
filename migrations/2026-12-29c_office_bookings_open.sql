-- ☝️ だれでも参加できる予約（ADR 086 追補）：時間になると「この指とまれ」がひらく
-- 足すだけ。二重に実行しても壊れない。今までの予約は「呼んだ人だけ」のまま。
ALTER TABLE office_bookings ADD COLUMN IF NOT EXISTS open BOOLEAN NOT NULL DEFAULT false;
