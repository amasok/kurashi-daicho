-- オーナーを譲る (docs/stage-5.md の「オーナーを譲る」)。
-- 1 つ前のコードは、列の名前を並べて書くので、足した列を知らないまま動く

-- 譲る頼み。1 つの保管庫に 1 つまで。頼んでいなければ、どれも NULL
ALTER TABLE households ADD COLUMN handover_id TEXT;
-- 頼まれた人
ALTER TABLE households ADD COLUMN handover_to TEXT;
ALTER TABLE households ADD COLUMN handover_expires_at INTEGER;
-- 引き受けた日時。まだなら NULL
ALTER TABLE households ADD COLUMN handover_accepted_at INTEGER;

-- 新しいオーナーを伝える伝言。替えたときに、全員の分を作る。その人がメンバーの間は残す
CREATE TABLE household_handovers (
  vault_id TEXT NOT NULL REFERENCES vaults (id) ON DELETE CASCADE,
  -- 受け取る人
  account_id TEXT NOT NULL,
  -- 新しい代
  term INTEGER NOT NULL CHECK (term >= 2),
  -- 頼みの ID。送り直しを見分ける
  request_id TEXT NOT NULL,
  -- 伝える人。前のオーナー
  manager_id TEXT NOT NULL,
  key_version INTEGER NOT NULL CHECK (key_version >= 1),
  -- 伝える人と受け取る人の「2 人だけの鍵」で暗号化した中身
  content TEXT NOT NULL,
  PRIMARY KEY (vault_id, account_id, term)
) STRICT, WITHOUT ROWID;
