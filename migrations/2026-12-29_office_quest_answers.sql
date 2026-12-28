-- 🙋 ちょっと聞く（ADR 085）：クエストに手をあげた人が、答えを文章で書けるようにする（空＝まだ書いていない）
-- 足すだけ。二重に実行しても壊れない。office_quest_helpers は RLS 有効のまま。
ALTER TABLE office_quest_helpers ADD COLUMN IF NOT EXISTS answer TEXT NOT NULL DEFAULT '' CHECK (char_length(answer) <= 500);
ALTER TABLE office_quest_helpers ADD COLUMN IF NOT EXISTS answered_at TIMESTAMPTZ;
