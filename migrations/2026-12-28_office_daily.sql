-- 🎁 机に毎日ひとつ届く（ADR 079）：1 人 1 日 1 行。開けた日だけ行ができる（休んだ日は何も残らない・減らない）
-- 足すだけ。二重に実行しても壊れない。
CREATE TABLE IF NOT EXISTS office_daily (
  user_id    UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day        DATE        NOT NULL,
  item       TEXT        NOT NULL CHECK (char_length(item) BETWEEN 1 AND 20),
  hfp        INTEGER     NOT NULL CHECK (hfp >= 0),
  opened_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, day)
);
ALTER TABLE office_daily ENABLE ROW LEVEL SECURITY;
