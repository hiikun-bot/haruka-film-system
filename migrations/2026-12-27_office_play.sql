-- 2026-12-27_office_play.sql
-- 🏢 バーチャルオフィス：置き手紙・なかよし度・会議に呼ぶ。設計: docs/design/decisions/066-office-play.md
--
--   office_letters  … 相手の席に置く手紙とおみやげ
--   office_bonds    … ふたりのなかよし度（user_a < user_b の 1 行）
--   office_bond_log … いつ何で上がったか。同じ人へ・同じことは 1 日 1 回だけ
--   office_rooms    … 部屋ごとのビデオ通話の参加 URL（リポジトリには書かない）
--   office_messages.kind … ask（質問）/ thanks（お礼）/ NULL（ふつう）
--
-- RLS（ADR 048）: 新しい表はすべて有効化。読み書きは service_role だけ。二重に実行しても壊れない。

BEGIN;

ALTER TABLE office_messages ADD COLUMN IF NOT EXISTS kind TEXT CHECK (kind IN ('ask', 'thanks'));

CREATE TABLE IF NOT EXISTS office_letters (
  id           BIGINT      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  sender_id    UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  recipient_id UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  item         TEXT        NOT NULL,
  body         TEXT        NOT NULL CHECK (char_length(body) BETWEEN 1 AND 200),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  opened_at    TIMESTAMPTZ,
  CHECK (recipient_id <> sender_id)
);
CREATE INDEX IF NOT EXISTS office_letters_unopened_idx ON office_letters (recipient_id, id) WHERE opened_at IS NULL;
CREATE INDEX IF NOT EXISTS office_letters_sender_idx ON office_letters (sender_id, created_at);
ALTER TABLE office_letters ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS office_bonds (
  user_a UUID    NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_b UUID    NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  points INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_a, user_b),
  CHECK (user_a < user_b)
);
CREATE INDEX IF NOT EXISTS office_bonds_b_idx ON office_bonds (user_b);
ALTER TABLE office_bonds ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS office_bond_log (
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  peer_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind    TEXT NOT NULL,
  day     DATE NOT NULL,
  PRIMARY KEY (user_id, peer_id, kind, day)
);
ALTER TABLE office_bond_log ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS office_rooms (
  zone       TEXT        PRIMARY KEY,
  url        TEXT        NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE office_rooms ENABLE ROW LEVEL SECURITY;

-- 「今日はまだ」のときだけ記録して点を足す。同時に来ても 1 回分しか足さない
CREATE OR REPLACE FUNCTION office_bond_add(p_user UUID, p_peer UUID, p_kind TEXT, p_day DATE, p_points INTEGER)
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
BEGIN
  INSERT INTO office_bond_log (user_id, peer_id, kind, day) VALUES (p_user, p_peer, p_kind, p_day) ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO office_bonds AS b (user_a, user_b, points) VALUES (LEAST(p_user, p_peer), GREATEST(p_user, p_peer), p_points)
    ON CONFLICT (user_a, user_b) DO UPDATE SET points = b.points + EXCLUDED.points;
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION office_bond_add(UUID, UUID, TEXT, DATE, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION office_bond_add(UUID, UUID, TEXT, DATE, INTEGER) TO service_role;

COMMIT;
