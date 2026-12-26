-- 記録の暗号文は大きいので、読み飛ばせるように最後の列に置く

CREATE TABLE products (
  vault_id TEXT NOT NULL REFERENCES vaults (id) ON DELETE CASCADE,
  -- 端末が作る乱数。ほかの保管庫と重なっても、別の製品になる
  id TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version >= 1),
  key_version INTEGER NOT NULL CHECK (key_version >= 1),
  -- 入れた人。記録の大きさは、この人の分に数える
  created_by TEXT NOT NULL,
  -- 保管庫の中の変更の番号。いまの最大に 1 を足す
  change INTEGER NOT NULL CHECK (change >= 1),
  changed_at INTEGER NOT NULL,
  deleted_at INTEGER,
  -- 完全に消したら NULL にし、行は印として残す
  record TEXT,
  PRIMARY KEY (vault_id, id),
  CHECK (record IS NOT NULL OR deleted_at IS NOT NULL)
) STRICT, WITHOUT ROWID;

CREATE UNIQUE INDEX products_change ON products (vault_id, change);

-- 書けた送信。応答が届かずに送り直されたものを、2 回書かないために残す
CREATE TABLE product_writes (
  vault_id TEXT NOT NULL REFERENCES vaults (id) ON DELETE CASCADE,
  product_id TEXT NOT NULL,
  -- 端末が作る、送信の ID
  id TEXT NOT NULL,
  -- 書いた版
  version INTEGER NOT NULL CHECK (version >= 1),
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (vault_id, product_id, id)
) STRICT, WITHOUT ROWID;

CREATE TABLE storage_usage (
  -- アカウントの ID か、全体の 'all'。アカウントより先に減らすので、外部キーにしない
  scope TEXT NOT NULL PRIMARY KEY,
  -- 記録の暗号文の合計 (base64url にする前のバイト数)
  record_bytes INTEGER NOT NULL CHECK (record_bytes >= 0)
) STRICT, WITHOUT ROWID;

INSERT INTO storage_usage (scope, record_bytes) VALUES ('all', 0);

-- 保管庫の製品の数。完全に消した印は数えない。足すたびに行を数えると、D1 の読み取りの枠を使い切る
CREATE TABLE product_counts (
  vault_id TEXT NOT NULL PRIMARY KEY REFERENCES vaults (id) ON DELETE CASCADE,
  products INTEGER NOT NULL CHECK (products >= 0)
) STRICT, WITHOUT ROWID;

-- 製品を書いた回数。アプリ全体で 1 日 (UTC) ごとに数える
CREATE TABLE product_write_counts (
  day TEXT NOT NULL PRIMARY KEY,
  writes INTEGER NOT NULL
) STRICT, WITHOUT ROWID;
