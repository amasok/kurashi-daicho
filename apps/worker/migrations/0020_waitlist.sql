-- 使えるようになるのを待っている人 (docs/stage-2.md の「待機リスト」)。
-- 1 つ前のコードは、この表を知らないまま動く

CREATE TABLE waitlist (
  id TEXT NOT NULL PRIMARY KEY,
  -- accounts と同じ鍵で作る、探すための値。同じアドレスの申し込みも、もう 1 行にする。
  -- まとめると、もう載っているかが、残りの数や書く行の数から分かってしまう
  email_hmac TEXT NOT NULL,
  -- 運営者に見せるための暗号文。追加の認証データは、この行の ID
  email_ciphertext TEXT NOT NULL,
  email_key_version INTEGER NOT NULL CHECK (email_key_version >= 1),
  requested_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
) STRICT, WITHOUT ROWID;
