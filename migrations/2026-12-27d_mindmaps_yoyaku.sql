-- 📅→🧠 予約サービスから自動で作ったマインドマップの目印（ADR 072）
-- 列と索引を足すだけ。いまあるデータには触らない。何度流しても同じ結果になる。

ALTER TABLE mindmaps
  ADD COLUMN IF NOT EXISTS source_key TEXT,
  ADD COLUMN IF NOT EXISTS source_version BIGINT,
  ADD COLUMN IF NOT EXISTS auto_rev INTEGER,
  ADD COLUMN IF NOT EXISTS auto_title TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS uq_mindmaps_source ON mindmaps (owner_id, source_key);

COMMENT ON COLUMN mindmaps.source_key IS 'どの予約から作ったか（yoyaku:<予約の番号>）。手で作ったものは NULL';
COMMENT ON COLUMN mindmaps.auto_rev IS '自動で最後に書いたときの rev。rev と同じなら、本人はまだ触っていない';
