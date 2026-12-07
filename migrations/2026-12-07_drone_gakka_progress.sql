-- 2026-12-07_drone_gakka_progress.sql
-- 🚁 ドローン二等 学科トレーニング（/drone-gakka/）の「人ごとの学習記録」。
-- 設計: docs/design/decisions/061-drone-gakka-progress.md
--
-- 目的:
--   学習アプリの記録（解いた問題・正誤・模擬試験の結果）は端末の中（localStorage）だけにあり、
--   スマホとパソコンで別々・アプリを入れ直すと消える。HFS にログインした人ごとにサーバーへ保存し、
--   どの端末で開いても同じ記録・同じ苦手分析が出るようにする。
--
-- テーブル:
--   drone_gakka_progress … 人ごとの学習記録
--   drone_gakka_videos   … 講習動画の一覧（限定公開の ID はここだけに持つ）
--
-- drone_gakka_progress の列:
--   user_id    … 本人（users.id）。1人1行
--   state      … アプリの記録をそのまま JSON で（{progress:{問題ID:{n,ok,last,at}}, lastmock, results}）。
--                 中身の形はアプリ側（drone-gakka-app/app/src/app.js）が決める。サーバーは大きさだけ見る
--   updated_at … 最後に保存した時刻
--
-- RLS（ADR 048）: 新テーブルなので同じ migration で有効化。読み書きは service_role だけ（ポリシーなし）。
-- 冪等性: IF NOT EXISTS。二重実行しても壊れない。既存データへの影響なし（新規テーブルのみ）。

BEGIN;

CREATE TABLE IF NOT EXISTS drone_gakka_progress (
  user_id    UUID        PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  state      JSONB       NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE drone_gakka_progress ENABLE ROW LEVEL SECURITY;

-- 講習動画（YouTube 限定公開）の一覧。リポジトリが公開なので、動画の ID はコードにもデータファイルにも置かず、
-- このテーブルだけに持つ。/drone-gakka/data.json を配るとき（ログインした人だけ）にサーバーが足す。
-- 中身（55 話ぶんの INSERT）はリポジトリに入れず、管理者が SQL エディタで流す。
CREATE TABLE IF NOT EXISTS drone_gakka_videos (
  episode      INTEGER     PRIMARY KEY CHECK (episode > 0),
  youtube_id   TEXT        NOT NULL CHECK (youtube_id ~ '^[A-Za-z0-9_-]{6,20}$'),
  title        TEXT        NOT NULL DEFAULT '',
  duration_sec INTEGER     NOT NULL DEFAULT 0 CHECK (duration_sec >= 0),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE drone_gakka_videos ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE drone_gakka_videos IS 'ドローン学科の講習動画（限定公開）の一覧（ADR 061）。読み書きは service_role のみ';
COMMENT ON TABLE drone_gakka_progress IS 'ドローン二等 学科トレーニングの人ごとの学習記録（ADR 061）。読み書きは service_role のみ';

COMMIT;
