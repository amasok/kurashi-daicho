-- 列を足すだけにする。どちらも NULL でよいので、1 つ前のコードの INSERT もそのまま通る

-- 知らせの宛先。メールアドレスを変えたときに、前のアドレスの暗号文を写す。NULL なら、いまのアドレスに送る。
-- 追加の認証データは持ち主の ID なので、accounts のものをそのまま写せる
ALTER TABLE notices ADD COLUMN email_ciphertext TEXT;
ALTER TABLE notices ADD COLUMN email_key_version INTEGER
  CHECK ((email_key_version IS NULL) = (email_ciphertext IS NULL));
