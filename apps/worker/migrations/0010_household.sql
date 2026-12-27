-- 表を足すだけにする。1 つ前のコードは、どれも知らないまま動く。
-- 家族の保管庫は、vaults に kind = 'household' で置く。家族の ID は、保管庫の ID と同じ。
-- 管理者が相手に渡した鍵の包みは、vault_key_wraps に holder_kind = 'member'、holder_id = 受け取る人で置く

-- 本人の鍵の組。端末で 1 度だけ作り、替えない
CREATE TABLE account_key_pairs (
  account_id TEXT NOT NULL PRIMARY KEY REFERENCES accounts (id) ON DELETE CASCADE,
  public_key TEXT NOT NULL,
  -- AK から導いた鍵で包んだ秘密鍵
  wrap TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT, WITHOUT ROWID;

-- households と household_members は、保管庫が消えた後も「なくなった」と答えるために残す。外部キーを持たない
CREATE TABLE households (
  vault_id TEXT NOT NULL PRIMARY KEY,
  -- いなければ NULL
  manager_id TEXT,
  -- 管理者の代。引き継ぐたびに進む
  term INTEGER NOT NULL CHECK (term >= 1),
  -- 名前の暗号文と、暗号化した鍵の版と、名前の版
  name TEXT NOT NULL,
  name_key_version INTEGER NOT NULL CHECK (name_key_version >= 1),
  name_version INTEGER NOT NULL CHECK (name_version >= 1),
  created_at INTEGER NOT NULL
) STRICT, WITHOUT ROWID;

CREATE TABLE household_members (
  vault_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  -- 名札。家族に見せる名前の暗号文
  name TEXT NOT NULL,
  name_key_version INTEGER NOT NULL CHECK (name_key_version >= 1),
  name_version INTEGER NOT NULL CHECK (name_version >= 1),
  -- 確かめた相手の公開鍵の控え。本人しか読めない。版は、招き直した後も前の続きから数える
  notes TEXT NOT NULL,
  notes_version INTEGER NOT NULL CHECK (notes_version >= 1),
  -- 控えに書いてある、いちばん新しい管理者の代
  notes_term INTEGER NOT NULL CHECK (notes_term >= 1),
  joined_at INTEGER NOT NULL,
  ended_at INTEGER,
  PRIMARY KEY (vault_id, account_id)
) STRICT, WITHOUT ROWID;

-- 1 人が入れる家族は 1 つ
CREATE UNIQUE INDEX household_members_current ON household_members (account_id)
  WHERE ended_at IS NULL;

-- 使ったものと取り消したものは、すぐ消す
CREATE TABLE household_invites (
  vault_id TEXT NOT NULL REFERENCES vaults (id) ON DELETE CASCADE,
  -- 端末が作る乱数。招待の秘密とは無関係
  id TEXT NOT NULL,
  key_version INTEGER NOT NULL CHECK (key_version >= 1),
  -- 招待の秘密から導いた値。秘密そのものは置かない
  lookup TEXT NOT NULL,
  content TEXT NOT NULL,
  -- 管理者の控えの鍵で暗号化した、招待の秘密
  secret TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  -- 申し込み。はじめの 1 人だけ
  requested_by TEXT,
  requested_at INTEGER,
  request TEXT,
  -- 申し込んだ人の控え。認めたら household_members に写す
  notes TEXT,
  notes_version INTEGER CHECK (notes_version >= 1),
  PRIMARY KEY (vault_id, id),
  CHECK (
    (requested_by IS NULL) = (requested_at IS NULL)
    AND (requested_by IS NULL) = (request IS NULL)
    AND (requested_by IS NULL) = (notes IS NULL)
    AND (requested_by IS NULL) = (notes_version IS NULL)
  )
) STRICT, WITHOUT ROWID;

CREATE UNIQUE INDEX household_invites_lookup ON household_invites (lookup);

-- 知らせ。30 日で消える
CREATE TABLE household_events (
  vault_id TEXT NOT NULL REFERENCES vaults (id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  -- 端末が作る乱数
  id TEXT NOT NULL,
  -- 値はコードの型で決める
  kind TEXT NOT NULL,
  -- した人。参加では、参加した人
  account_id TEXT NOT NULL,
  key_version INTEGER NOT NULL CHECK (key_version >= 1),
  content TEXT NOT NULL,
  PRIMARY KEY (vault_id, created_at, id)
) STRICT, WITHOUT ROWID;

-- 家族の操作の重さ。アプリ全体で 1 日 (UTC) ごとに数える
CREATE TABLE household_counts (
  day TEXT NOT NULL PRIMARY KEY,
  weight INTEGER NOT NULL,
  -- 最後に数えた要求ごとの乱数。同じ batch の続きの文が、いま数えたかを見分ける
  operation_id TEXT NOT NULL
) STRICT, WITHOUT ROWID;
