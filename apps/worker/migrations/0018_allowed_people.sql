-- 運営者が画面から足した、登録してよい人 (docs/stage-2.md の「許可リスト」)。
-- 1 つ前のコードは、この表を知らないまま動く。秘密の値の許可リストだけを見る

CREATE TABLE allowed_people (
  id TEXT NOT NULL PRIMARY KEY,
  -- accounts と同じ鍵で作る、探すための値
  email_hmac TEXT NOT NULL,
  -- 画面の一覧に出すための暗号文。追加の認証データは、この行の ID
  email_ciphertext TEXT NOT NULL,
  email_key_version INTEGER NOT NULL CHECK (email_key_version >= 1),
  added_at INTEGER NOT NULL
) STRICT, WITHOUT ROWID;

CREATE UNIQUE INDEX allowed_people_email_hmac ON allowed_people (email_hmac);
