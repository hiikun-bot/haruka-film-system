-- 🧠 マインドマップを、本人が選んだ1枚だけ、本人のMacの会議用マップにつなぐ鍵（ADR 070 の追記）
-- 列を2つ足すだけ。いまあるデータには触らない。何度流しても同じ結果になる。

ALTER TABLE mindmaps ADD COLUMN IF NOT EXISTS link_hash TEXT;
ALTER TABLE mindmaps ADD COLUMN IF NOT EXISTS link_until TIMESTAMPTZ;
CREATE UNIQUE INDEX IF NOT EXISTS idx_mindmaps_link ON mindmaps (link_hash) WHERE link_hash IS NOT NULL;

COMMENT ON COLUMN mindmaps.link_hash IS '会議用マップとつなぐ鍵の SHA-256。鍵そのものは保存しない';
COMMENT ON COLUMN mindmaps.link_until IS '鍵の期限。過ぎたら使えない';
