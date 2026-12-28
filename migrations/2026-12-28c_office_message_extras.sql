-- 💬 オフィスのチャット：リアクションと画像（ADR 082）
-- 足すだけ。二重に実行しても壊れない。
ALTER TABLE office_messages ADD COLUMN IF NOT EXISTS img TEXT;   -- 画像があるときだけ「横x縦」。画像そのものは下の表

CREATE TABLE IF NOT EXISTS office_message_images (
  message_id BIGINT PRIMARY KEY REFERENCES office_messages(id) ON DELETE CASCADE,
  image_data TEXT   NOT NULL
);
ALTER TABLE office_message_images ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS office_message_reactions (
  message_id BIGINT      NOT NULL REFERENCES office_messages(id) ON DELETE CASCADE,
  user_id    UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type       TEXT        NOT NULL CHECK (type ~ '^[a-z][a-z0-9_]{0,31}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (message_id, user_id, type)
);
CREATE INDEX IF NOT EXISTS office_message_reactions_user_idx ON office_message_reactions (user_id);
ALTER TABLE office_message_reactions ENABLE ROW LEVEL SECURITY;
