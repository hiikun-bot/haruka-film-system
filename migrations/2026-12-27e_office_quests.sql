-- 🗺 クエストボード（ADR 074）：困っていること・募集していることを貼り、だれかが手をあげる
-- 足すだけ。二重に実行しても壊れない。
CREATE TABLE IF NOT EXISTS office_quests (
  id         BIGINT      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  author_id  UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind       TEXT        NOT NULL CHECK (kind IN ('help', 'join')),
  title      TEXT        NOT NULL CHECK (char_length(title) BETWEEN 1 AND 40),
  body       TEXT        NOT NULL DEFAULT '' CHECK (char_length(body) <= 300),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  done_at    TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS office_quests_open_idx ON office_quests (created_at) WHERE done_at IS NULL;
CREATE INDEX IF NOT EXISTS office_quests_done_idx ON office_quests (done_at) WHERE done_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS office_quests_author_idx ON office_quests (author_id);
ALTER TABLE office_quests ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS office_quest_helpers (
  quest_id   BIGINT      NOT NULL REFERENCES office_quests(id) ON DELETE CASCADE,
  user_id    UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (quest_id, user_id)
);
CREATE INDEX IF NOT EXISTS office_quest_helpers_user_idx ON office_quest_helpers (user_id);
ALTER TABLE office_quest_helpers ENABLE ROW LEVEL SECURITY;
