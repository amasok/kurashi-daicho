-- バイト列は `=` なしの base64url、日時は UNIX エポックからのミリ秒で置く。
-- 期限のある表には expires_at を付け、1 日 1 回まとめて消す (src/app/index.ts の scheduled)。

CREATE TABLE accounts (
  id TEXT NOT NULL PRIMARY KEY,
  email_hmac TEXT NOT NULL,
  email_ciphertext TEXT NOT NULL,
  email_key_version INTEGER NOT NULL,
  auth_key_hash TEXT NOT NULL,
  registration_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  disabled_at INTEGER
) STRICT, WITHOUT ROWID;

CREATE UNIQUE INDEX accounts_email_hmac ON accounts (email_hmac);

CREATE TABLE recovery_keys (
  account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  version INTEGER NOT NULL CHECK (version >= 1),
  -- 古い版は、番号だけを残して包みを消す
  wrap TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (account_id, version)
) STRICT, WITHOUT ROWID;

CREATE TABLE devices (
  id TEXT NOT NULL PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  public_key TEXT NOT NULL,
  label TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER NOT NULL,
  removed_at INTEGER
) STRICT, WITHOUT ROWID;

CREATE INDEX devices_account ON devices (account_id);

CREATE TABLE sessions (
  token_hash TEXT NOT NULL PRIMARY KEY,
  -- トークンとは無関係の乱数。端末の署名の対象に入れる
  id TEXT NOT NULL,
  state TEXT NOT NULL,
  account_id TEXT REFERENCES accounts (id) ON DELETE CASCADE,
  email_hmac TEXT,
  device_id TEXT REFERENCES devices (id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  CHECK (
    CASE state
      WHEN 'registration' THEN email_hmac IS NOT NULL AND account_id IS NULL AND device_id IS NULL
      WHEN 'key-pending' THEN email_hmac IS NULL AND account_id IS NOT NULL AND device_id IS NULL
      WHEN 'open' THEN email_hmac IS NULL AND account_id IS NOT NULL
      ELSE 0
    END
  )
) STRICT, WITHOUT ROWID;

CREATE INDEX sessions_device ON sessions (device_id) WHERE device_id IS NOT NULL;

CREATE TABLE email_codes (
  -- 申し込んだブラウザの Cookie。1 つのブラウザの申し込みは 1 つだけ
  cookie_hash TEXT NOT NULL PRIMARY KEY,
  request_id TEXT NOT NULL,
  email_hmac TEXT NOT NULL,
  -- 送らなかった申し込みには、どのコードとも一致しない乱数を入れる
  code_hmac TEXT NOT NULL,
  sent INTEGER NOT NULL CHECK (sent IN (0, 1)),
  failures INTEGER NOT NULL DEFAULT 0,
  used INTEGER NOT NULL DEFAULT 0 CHECK (used IN (0, 1)),
  expires_at INTEGER NOT NULL
) STRICT, WITHOUT ROWID;

CREATE TABLE email_sends (
  -- アドレスの HMAC、全体の 'all'、送らなかった分の 'denied'
  scope TEXT NOT NULL,
  period TEXT NOT NULL,
  sent INTEGER NOT NULL DEFAULT 0,
  failures INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (scope, period)
) STRICT, WITHOUT ROWID;

CREATE TABLE challenges (
  value TEXT NOT NULL PRIMARY KEY,
  purpose TEXT NOT NULL CHECK (purpose IN ('unlock', 'device-status')),
  -- セッションの ID。device-status はセッションなしで使う
  session_id TEXT,
  expires_at INTEGER NOT NULL,
  CHECK ((purpose = 'unlock') = (session_id IS NOT NULL))
) STRICT, WITHOUT ROWID;

CREATE TABLE vaults (
  id TEXT NOT NULL PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('personal')),
  key_version INTEGER NOT NULL CHECK (key_version >= 1),
  created_at INTEGER NOT NULL
) STRICT, WITHOUT ROWID;

CREATE TABLE vault_key_wraps (
  holder_kind TEXT NOT NULL CHECK (holder_kind IN ('account')),
  holder_id TEXT NOT NULL,
  vault_id TEXT NOT NULL REFERENCES vaults (id) ON DELETE CASCADE,
  key_version INTEGER NOT NULL CHECK (key_version >= 1),
  wrap TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (holder_kind, holder_id, vault_id, key_version)
) STRICT, WITHOUT ROWID;
