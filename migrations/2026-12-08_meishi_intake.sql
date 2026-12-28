-- 2026-12-08_meishi_intake.sql
-- 📇 名刺アプリからの受け皿（名刺アプリが正本・HFS は受け取って表示する側）。
-- 設計: docs/design/decisions/064-meishi-app-intake.md
--
-- 目的:
--   別システムの「名刺アプリ」で撮って読み取った人の情報（名前・会社・連絡先・会った記録・名刺の画像）を、
--   HFS が受け取って置いておく場所を作る。HFS 側では直さない（直すのは名刺アプリ。HFS は写しを持つだけ）。
--   この migration は置き場だけ。画面にはまだ出ない。
--
-- 表:
--   meishi_people       … 人 1 人 = 1 行。id は名刺アプリの人の番号をそのまま使う（HFS では採番しない）。
--                         payload に受け取った内容をまるごと持ち、一覧・検索に使う分だけ列に取り出しておく。
--                         名刺アプリで消された人は、行を残して中身を空にし deleted_at を入れる
--                         （行ごと消すと、遅れて届いた古い知らせでその人がよみがえるため）。
--   meishi_card_images  … 名刺の画像（data URL）。重いので人の表と分ける。一覧の取得には載せない。
--                         source_image_id は名刺アプリの画像の番号。撮り直すと番号が変わるので、前の画像と見分けられる。
--   meishi_intake_log   … 受け取った知らせの記録（1 通ごとの番号 delivery_id）。同じ知らせの二重受け取りを見分ける。
--                         人の名前や連絡先は入れない（番号と結果だけ）。
--
-- sales_contacts（営業・名刺管理 ADR 056）とは別の表にしている。あちらは HFS の中で人が直す台帳、
-- こちらは外から届いた写し。混ぜると「どちらが正しいか」が分からなくなる。
--
-- RLS（ADR 048）: 新テーブルなので同じ migration で有効化。読み書きは service_role のみ（ポリシーなし）。
-- 冪等性: IF NOT EXISTS。二重実行しても壊れない。既存データへの影響なし（新規テーブルのみ）。

BEGIN;

CREATE TABLE IF NOT EXISTS meishi_people (
  id                UUID        PRIMARY KEY,
  source_owner_id   UUID        NOT NULL,
  name              TEXT,
  name_kana         TEXT,
  name_roman        TEXT,
  company           TEXT,
  job_title         TEXT,
  primary_email     TEXT,
  primary_phone     TEXT,
  last_met_on       DATE,
  last_event_name   TEXT,
  card_count        INTEGER     NOT NULL DEFAULT 0 CHECK (card_count >= 0),
  payload           JSONB       NOT NULL DEFAULT '{}'::jsonb,
  payload_version   INTEGER     NOT NULL DEFAULT 1,
  source_updated_at TIMESTAMPTZ NOT NULL,
  received_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at        TIMESTAMPTZ
);

-- 一覧（消されていない人を、新しく会った順・新しく届いた順に）
CREATE INDEX IF NOT EXISTS meishi_people_active_idx
  ON meishi_people (last_met_on DESC NULLS LAST, received_at DESC)
  WHERE deleted_at IS NULL;
-- 名刺アプリのどの利用者の分か、で絞る
CREATE INDEX IF NOT EXISTS meishi_people_owner_idx ON meishi_people (source_owner_id);

CREATE TABLE IF NOT EXISTS meishi_card_images (
  card_id         UUID        NOT NULL,
  seq             SMALLINT    NOT NULL CHECK (seq BETWEEN 1 AND 20),
  person_id       UUID        NOT NULL REFERENCES meishi_people(id) ON DELETE CASCADE,
  image_data      TEXT        NOT NULL,
  width           INTEGER,
  height          INTEGER,
  source_image_id UUID        NOT NULL,
  received_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (card_id, seq)
);

CREATE INDEX IF NOT EXISTS meishi_card_images_person_idx ON meishi_card_images (person_id);

CREATE TABLE IF NOT EXISTS meishi_intake_log (
  id          BIGINT      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  delivery_id UUID        NOT NULL UNIQUE,
  kind        TEXT        NOT NULL,
  person_id   UUID,
  result      TEXT        NOT NULL CHECK (result IN ('applied', 'stale')),
  received_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS meishi_intake_log_received_idx ON meishi_intake_log (received_at);

ALTER TABLE meishi_people      ENABLE ROW LEVEL SECURITY;
ALTER TABLE meishi_card_images ENABLE ROW LEVEL SECURITY;
ALTER TABLE meishi_intake_log  ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE meishi_people      IS '名刺アプリから届いた人の写し（ADR 064）。正本は名刺アプリ。HFS では直さない。読み書きは service_role のみ';
COMMENT ON TABLE meishi_card_images IS '名刺アプリから届いた名刺の画像（ADR 064）。一覧の取得に載せない。読み書きは service_role のみ';
COMMENT ON TABLE meishi_intake_log  IS '名刺アプリから受け取った知らせの記録（ADR 064）。番号と結果だけ。読み書きは service_role のみ';

COMMIT;
