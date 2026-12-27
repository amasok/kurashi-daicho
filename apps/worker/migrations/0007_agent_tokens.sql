-- 鍵の包みは、vault_key_wraps に holder_kind = 'agent'、holder_id = トークンの ID で置く
CREATE TABLE agent_tokens (
  -- 端末が作る乱数。トークンとは無関係
  id TEXT NOT NULL PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  -- トークンから導いた値。トークンそのものは置かない
  lookup TEXT NOT NULL,
  -- 名前の暗号文。どの保管庫の、どの版の鍵で開くか
  name TEXT NOT NULL,
  vault_id TEXT NOT NULL,
  key_version INTEGER NOT NULL CHECK (key_version >= 1),
  -- 許可は 1 つずつ列にする。後から足す許可は、いまあるトークンに付かないように DEFAULT 0 にする
  can_add INTEGER NOT NULL CHECK (can_add IN (0, 1)),
  can_delete INTEGER NOT NULL CHECK (can_delete IN (0, 1)),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  stopped_at INTEGER,
  -- 最後に使った UTC の日付と、その日の回数
  last_used_day TEXT,
  calls INTEGER NOT NULL DEFAULT 0,
  writes INTEGER NOT NULL DEFAULT 0,
  deletes INTEGER NOT NULL DEFAULT 0
) STRICT, WITHOUT ROWID;

CREATE UNIQUE INDEX agent_tokens_lookup ON agent_tokens (lookup);
CREATE INDEX agent_tokens_account ON agent_tokens (account_id);
