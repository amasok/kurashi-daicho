-- オーナーの引き継ぎ (docs/takeover.md)。
-- 1 つ前のコードは、列の名前を並べて書くので、足した列を知らないまま動く

-- オーナーが選んだ「あとを頼む人」。名簿にも、オーナーの印を付けて書いてある
ALTER TABLE households ADD COLUMN successor_id TEXT;
-- 引き継ぎの申し出。取りやめになったか、なければ NULL
ALTER TABLE households ADD COLUMN takeover_id TEXT;
-- 申し出た日時。取りやめになった後も、もう一度申し出られるまで残す
ALTER TABLE households ADD COLUMN takeover_at INTEGER;
-- 替えられる日時。オーナーに知らせを送れるまで NULL
ALTER TABLE households ADD COLUMN takeover_ready_at INTEGER;

-- 引き継いだときの伝言だけにある。前のオーナーの名簿と、その人への印
ALTER TABLE household_handovers ADD COLUMN roster TEXT;
-- その人の、そのときの版の鍵の包み
ALTER TABLE household_handovers ADD COLUMN key_wrap TEXT;
