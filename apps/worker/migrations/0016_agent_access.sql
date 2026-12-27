-- 共有の保管庫を、許した人のエージェントが使えるようにする (docs/stage-5.md の「エージェント」)。
-- 1 つ前のコードは、列の名前を並べて書くので、足した列を知らないまま動く

-- エージェントに使わせるか。NULL は、種類ごとのはじめの値 (自分だけは許す、共有は許さない) と読む。
-- 1 つ前のコードが作った共有の保管庫が、許したことにならないようにするため
ALTER TABLE vaults ADD COLUMN agent_access INTEGER CHECK (agent_access IN (0, 1));
-- 種類「人」の記録を、エージェントに見せるか
ALTER TABLE vaults
  ADD COLUMN agent_people INTEGER NOT NULL DEFAULT 0 CHECK (agent_people IN (0, 1));

-- その人のエージェントに使わせるか。オーナーの行では見ない
ALTER TABLE household_members
  ADD COLUMN agent_allowed INTEGER NOT NULL DEFAULT 0 CHECK (agent_allowed IN (0, 1));

-- エージェントが共有の保管庫に書いた回数。アプリ全体で 1 日 (UTC) ごとに数える
ALTER TABLE household_counts
  ADD COLUMN agent_writes INTEGER NOT NULL DEFAULT 0 CHECK (agent_writes >= 0);
