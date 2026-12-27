-- 🧠 マインドマップ（会議・面談で話すことの下書きとテンプレート。ADR 070）
-- 新しい表を1つ足すだけ。いまあるデータには触らない。何度流しても同じ結果になる。

CREATE TABLE IF NOT EXISTS mindmaps (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  data JSONB NOT NULL,
  is_template BOOLEAN NOT NULL DEFAULT false,
  shared BOOLEAN NOT NULL DEFAULT false,
  meeting_at TIMESTAMPTZ,
  meeting_url TEXT,
  slides_url TEXT,
  rev INTEGER NOT NULL DEFAULT 1,
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_mindmaps_owner ON mindmaps (owner_id, updated_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_mindmaps_shared ON mindmaps (updated_at DESC) WHERE shared AND deleted_at IS NULL;

ALTER TABLE mindmaps ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE mindmaps IS 'マインドマップ（ADR 070）。本人だけが読み書き。shared=true のときだけ、ログインした人が見る・写すことができる';
