-- 📅 会議の予約（ADR 086）：日時・部屋・呼ぶ人を決めておく
-- 足すだけ。二重に実行しても壊れない。
CREATE TABLE IF NOT EXISTS office_bookings (
  id             BIGINT      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  host_id        UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  zone           TEXT        NOT NULL CHECK (char_length(zone) BETWEEN 1 AND 20),
  note           TEXT        NOT NULL DEFAULT '' CHECK (char_length(note) <= 60),
  starts_at      TIMESTAMPTZ NOT NULL,
  ends_at        TIMESTAMPTZ NOT NULL,
  invitees       UUID[]      NOT NULL CHECK (cardinality(invitees) BETWEEN 1 AND 20),
  declined       UUID[]      NOT NULL DEFAULT '{}',
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  told_at        TIMESTAMPTZ,            -- 予約したことを知らせた時刻（夜のあいだは空のまま、朝 8 時に送る）
  reminded_at    TIMESTAMPTZ,            -- 10 分前の知らせ
  started_at     TIMESTAMPTZ,            -- 時間になって、会議をひらいた時刻
  cancelled_at   TIMESTAMPTZ,
  cancel_told_at TIMESTAMPTZ,            -- とりやめを知らせた時刻
  CHECK (ends_at > starts_at)
);
CREATE INDEX IF NOT EXISTS office_bookings_ends_idx ON office_bookings (ends_at);
CREATE INDEX IF NOT EXISTS office_bookings_host_idx ON office_bookings (host_id);
ALTER TABLE office_bookings ENABLE ROW LEVEL SECURITY;
