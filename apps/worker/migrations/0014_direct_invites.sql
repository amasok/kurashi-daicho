-- 名前で招く (docs/stage-5.md の「名前で招く」と「名簿」)。
-- 1 つ前のコードは、列の名前を並べて書くので、足した列を知らないまま動く

-- 相手の控え。リンクで確かめ合った相手の公開鍵と名前。本人しか読めない
CREATE TABLE account_contacts (
  account_id TEXT NOT NULL PRIMARY KEY REFERENCES accounts (id) ON DELETE CASCADE,
  content TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version >= 1)
) STRICT, WITHOUT ROWID;

-- 名前の招待。受けたもの・断ったもの・取り消したものは、すぐ消す
CREATE TABLE household_direct_invites (
  vault_id TEXT NOT NULL REFERENCES vaults (id) ON DELETE CASCADE,
  -- 宛先。アカウントが消えたことをオーナーに伝えないように、外部キーを持たない
  account_id TEXT NOT NULL,
  -- 端末が作る乱数
  id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('view', 'edit')),
  -- 招いたときの、オーナーの代と鍵の版。どちらかが進んだら受けられない
  term INTEGER NOT NULL CHECK (term >= 1),
  key_version INTEGER NOT NULL CHECK (key_version >= 1),
  -- 「2 人だけの鍵」で暗号化した中身と、同じ相手の鍵で包んだ保管庫の鍵
  content TEXT NOT NULL,
  key_wrap TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (vault_id, account_id)
) STRICT, WITHOUT ROWID;

CREATE INDEX household_direct_invites_account ON household_direct_invites (account_id);

-- 名簿。オーナーが確かめた全員の並びの暗号文と、受け取る人ごとの印の JSON。まだ作っていなければ NULL
ALTER TABLE households ADD COLUMN roster TEXT;
ALTER TABLE households
  ADD COLUMN roster_version INTEGER NOT NULL DEFAULT 0 CHECK (roster_version >= 0);
