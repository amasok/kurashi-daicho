CREATE TABLE passkeys (
  -- 認証器の ID
  id TEXT NOT NULL PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  -- COSE の形のまま
  public_key TEXT NOT NULL,
  -- 数えない認証器 (端末の間で同期するものなど) では 0 のまま
  sign_count INTEGER NOT NULL CHECK (sign_count >= 0),
  label TEXT NOT NULL,
  -- PRF の出力で包んだ AK。PRF が使えないパスキーは NULL で、ログインだけに使う
  wrap TEXT,
  created_at INTEGER NOT NULL
) STRICT, WITHOUT ROWID;

CREATE INDEX passkeys_account ON passkeys (account_id);

-- セッションを始めたパスキー。パスキーを消すと、セッションも消える
ALTER TABLE sessions ADD COLUMN passkey_id TEXT REFERENCES passkeys (id) ON DELETE CASCADE
  CHECK (passkey_id IS NULL OR state <> 'registration');

CREATE INDEX sessions_passkey ON sessions (passkey_id) WHERE passkey_id IS NOT NULL;

-- 用途の CHECK は後から変えられないので、作り直す。中身は 5 分で切れる値だけなので、写さない。
-- 列は変えず、前からある用途もそのまま受け付けるので、1 つ前のコードも動く
DROP TABLE challenges;

CREATE TABLE challenges (
  value TEXT NOT NULL PRIMARY KEY,
  purpose TEXT NOT NULL
    CHECK (purpose IN ('unlock', 'device-status', 'passkey-registration', 'passkey-login')),
  -- セッションの ID。device-status と passkey-login はセッションなしで使う
  session_id TEXT,
  expires_at INTEGER NOT NULL,
  CHECK ((purpose IN ('unlock', 'passkey-registration')) = (session_id IS NOT NULL))
) STRICT, WITHOUT ROWID;

-- まだ送れていない知らせのメール。鍵の変更と同じ batch で書き、送れたら消す
CREATE TABLE notices (
  id TEXT NOT NULL PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  -- 値はコードの型で決める
  kind TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  -- これを過ぎたら、送り直すのをやめる
  expires_at INTEGER NOT NULL
) STRICT, WITHOUT ROWID;
