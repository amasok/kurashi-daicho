-- エージェントのトークンを、一時停止できるようにする (docs/stage-4.md の「一時停止」)。
-- 1 つ前のコードは、列の名前を並べて書くので、足した列を知らないまま動く

-- 止めた日時。再開すると NULL に戻す
ALTER TABLE agent_tokens ADD COLUMN paused_at INTEGER;
-- 何日使わなかったら止めるか。NULL は、自動では止めない。前からあるトークンも、こうなる
ALTER TABLE agent_tokens ADD COLUMN idle_days INTEGER CHECK (idle_days IN (3, 7, 14, 30));
-- 最後に再開した日時。使わなかった日を、ここから数え直す
ALTER TABLE agent_tokens ADD COLUMN resumed_at INTEGER;
-- 止まっている間に、最後に使おうとされた UTC の日付
ALTER TABLE agent_tokens ADD COLUMN tried_day TEXT;
