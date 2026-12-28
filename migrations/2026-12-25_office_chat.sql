-- 2026-12-25_office_chat.sql
-- 🏢 バーチャルオフィス（/office/）の全体チャット・個別チャット・スマホへのお知らせ。
-- 設計: docs/design/decisions/065-office-chat.md
--
--   office_profiles … 人ごとのキャラと、入室のお知らせを最後に出した日（日本時間）
--   office_messages … チャット。recipient_id が NULL なら全体、入っていれば 1 対 1
--   office_reads    … どこまで読んだか。peer は 'all' か相手の users.id
--   office_push_subscriptions … お知らせを許可した端末
--   office_push_keys … お知らせの署名に使う鍵（1 行だけ・サーバーが自動で作る）
--
-- RLS（ADR 048）: すべて有効化。読み書きは service_role だけ（ポリシーなし）。
-- 二重に実行しても壊れない。既存のテーブルは変えない。

BEGIN;

CREATE TABLE IF NOT EXISTS office_profiles (
  user_id      UUID        PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  char_id      TEXT        NOT NULL DEFAULT '26',
  char_code    TEXT        NOT NULL DEFAULT '',
  announced_on DATE,
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE office_profiles ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS office_messages (
  id           BIGINT      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  sender_id    UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  recipient_id UUID        REFERENCES users(id) ON DELETE CASCADE,
  body         TEXT        NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (recipient_id IS NULL OR recipient_id <> sender_id)
);
CREATE INDEX IF NOT EXISTS office_messages_all_idx ON office_messages (id DESC) WHERE recipient_id IS NULL;
CREATE INDEX IF NOT EXISTS office_messages_to_idx ON office_messages (recipient_id, id DESC) WHERE recipient_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS office_messages_from_idx ON office_messages (sender_id, id DESC);
ALTER TABLE office_messages ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS office_reads (
  user_id UUID   NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  peer    TEXT   NOT NULL,
  last_id BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, peer)
);
ALTER TABLE office_reads ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS office_push_subscriptions (
  endpoint   TEXT        PRIMARY KEY,
  user_id    UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  p256dh     TEXT        NOT NULL,
  auth       TEXT        NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS office_push_subscriptions_user_idx ON office_push_subscriptions (user_id);
ALTER TABLE office_push_subscriptions ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS office_push_keys (
  id          INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  public_key  TEXT    NOT NULL,
  private_key TEXT    NOT NULL
);
ALTER TABLE office_push_keys ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE office_messages IS 'バーチャルオフィスのチャット（ADR 065）。recipient_id NULL=全体。読み書きは service_role のみ';

COMMIT;
