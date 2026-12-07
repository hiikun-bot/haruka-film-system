-- 2026-12-07b_user_passkeys.sql
-- 🔐 パスキー（顔認証・指紋でログイン）の登録情報。
-- 設計: docs/design/decisions/062-passkey-login.md
--
-- 目的:
--   スマホで毎回メール＋パスワードや Google の画面を通らずに、顔認証・指紋だけでログインできるようにする。
--   ログイン後に本人が自分の端末を登録し、次回からログイン画面の「パスキーでログイン」で入る。
--
-- 列:
--   credential_id … 端末が作った鍵の ID（base64url）。ログインのときに端末から送られてきて、これで本人を探す
--   public_key    … 公開鍵（base64url）。署名の確かめに使う。秘密鍵は端末の外に出ないので、ここに漏れて困る情報は無い
--   counter       … 使った回数（端末が増やしていく。巻き戻っていたら複製を疑って断る）
--   transports    … 端末の種類のヒント（internal / hybrid など）
--   backed_up     … iCloud キーチェーン等で同期されている鍵か
--   device_name   … 一覧に出す名前（「iPhone（Safari）」など。本人が変えられる）
--
-- RLS（ADR 048）: 新テーブルなので同じ migration で有効化。読み書きは service_role のみ（ポリシーなし）。
-- 冪等性: IF NOT EXISTS。二重実行しても壊れない。既存データへの影響なし（新規テーブルのみ）。

BEGIN;

CREATE TABLE IF NOT EXISTS user_passkeys (
  id            UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  credential_id TEXT        NOT NULL UNIQUE CHECK (char_length(credential_id) BETWEEN 16 AND 1400),
  public_key    TEXT        NOT NULL,
  counter       BIGINT      NOT NULL DEFAULT 0 CHECK (counter >= 0),
  transports    TEXT[]      NOT NULL DEFAULT '{}',
  backed_up     BOOLEAN     NOT NULL DEFAULT false,
  device_name   TEXT        NOT NULL DEFAULT '' CHECK (char_length(device_name) <= 40),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at  TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS user_passkeys_user_id_idx ON user_passkeys (user_id);

ALTER TABLE user_passkeys ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE user_passkeys IS 'パスキー（顔認証・指紋でログイン）の登録情報（ADR 062）。読み書きは service_role のみ';

COMMIT;
