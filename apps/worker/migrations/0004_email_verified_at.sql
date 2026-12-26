-- 列を足すだけにする。NULL でよいので、1 つ前のコードの INSERT もそのまま通る

-- メールのコードで入った日時。鍵を開いても引き継ぐ。付け戻しは、切り離した後に入ったものだけに許す。
-- パスキーで入ったものと、1 つ前のコードが作ったものは NULL で、付け戻しを断る
ALTER TABLE sessions ADD COLUMN email_verified_at INTEGER
  CHECK (email_verified_at IS NULL OR passkey_id IS NULL);
