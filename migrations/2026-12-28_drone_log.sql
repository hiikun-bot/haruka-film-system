-- 🚁 ドローンの飛行日誌（機体・飛行記録・日常点検・点検整備・飛行申請。ADR 076）
-- 新しい表を2つ足すだけ。いまあるデータには触らない。何度流しても同じ結果になる。

CREATE TABLE IF NOT EXISTS drone_aircraft (
  id UUID PRIMARY KEY,
  owner_id UUID NOT NULL REFERENCES users(id),
  data JSONB NOT NULL,
  shared BOOLEAN NOT NULL DEFAULT false,
  rev INTEGER NOT NULL DEFAULT 1,
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_drone_aircraft_owner ON drone_aircraft (owner_id) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS drone_log_entries (
  id UUID PRIMARY KEY,
  aircraft_id UUID NOT NULL REFERENCES drone_aircraft(id),
  created_by UUID NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL CHECK (kind IN ('flight', 'daily', 'maintenance', 'permit')),
  happened_at TIMESTAMPTZ NOT NULL,
  data JSONB NOT NULL,
  rev INTEGER NOT NULL DEFAULT 1,
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_drone_log_entries_aircraft ON drone_log_entries (aircraft_id, happened_at DESC) WHERE deleted_at IS NULL;

ALTER TABLE drone_aircraft ENABLE ROW LEVEL SECURITY;
ALTER TABLE drone_log_entries ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE drone_aircraft IS 'ドローンの機体（ADR 076）。持ち主だけが見る。shared=true のときだけ、ログインした人が見る・記録を足すことができる';
COMMENT ON TABLE drone_log_entries IS '飛行日誌の1件（ADR 076）。国の様式1〜3＋飛行申請。id は端末で作る（電波の無い場所からの送り直しで二重にしないため）';
