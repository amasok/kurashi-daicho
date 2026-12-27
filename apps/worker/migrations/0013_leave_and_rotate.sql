-- 外す・抜ける・なくす・確かめ直し (docs/stage-5.md の「サーバーに置くもの」)。
-- 1 つ前のコードは、列の名前を並べて書くので、足した列を知らないまま動く

-- 抜けた人がいるので、鍵を入れ替える
ALTER TABLE households
  ADD COLUMN rotation_due INTEGER NOT NULL DEFAULT 0 CHECK (rotation_due IN (0, 1));
-- D1 を前の時点に戻した。オーナーが人を確かめ直すまで、ほかの人は読むことも書くこともできない
ALTER TABLE households
  ADD COLUMN check_due INTEGER NOT NULL DEFAULT 0 CHECK (check_due IN (0, 1));
-- 鍵・代・控え・名前・名札の版は、次に書くとき、この数より大きくする (docs/release.md)
ALTER TABLE households
  ADD COLUMN version_floor INTEGER NOT NULL DEFAULT 0 CHECK (version_floor >= 0);
-- なくなった日時。行は「なくなった」と答えるために残す
ALTER TABLE households ADD COLUMN ended_at INTEGER;

-- 終わった理由。値はコードの型で決める
ALTER TABLE household_members ADD COLUMN ended_by TEXT;
