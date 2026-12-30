-- 🧠 マインドマップの声・AIを動かす本人のMacとの、つながり（ADR 070 の追記）
-- 表を1つ足すだけ。いまあるデータには触らない。何度流しても同じ結果になる。

CREATE TABLE IF NOT EXISTS mindmap_macs (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  key_hash TEXT NOT NULL UNIQUE,
  phone_url TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE mindmap_macs ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE mindmap_macs IS 'マインドマップの声・AIを動かす本人のMac。1人1台。最高管理者だけ';
COMMENT ON COLUMN mindmap_macs.key_hash IS '鍵の SHA-256。鍵そのものは保存しない';
COMMENT ON COLUMN mindmap_macs.phone_url IS 'スマホから、そのMacへつなぐ入口（本人の機器だけの網の中）';
