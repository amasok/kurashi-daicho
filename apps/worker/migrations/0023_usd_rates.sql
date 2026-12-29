-- 1 日ごとのドル円 (docs/assets.md の「種類の分け直しとドル建て」)。だれのものでもない、公開されている値。
-- 1 つ前のコードは、この表を知らないまま動く

CREATE TABLE usd_rates (
  -- 欧州中央銀行がレートを出した日。YYYY-MM-DD
  day TEXT NOT NULL PRIMARY KEY CHECK (day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  -- 1 ドルが何銭か。162.79 円なら 16279
  sen INTEGER NOT NULL CHECK (sen BETWEEN 2000 AND 100000)
) STRICT, WITHOUT ROWID;

-- はじめに取った値も、離れすぎていないかを比べられるように、画面に付けた過去の分の最後の日を入れておく
INSERT INTO usd_rates (day, sen) VALUES ('2026-12-29', 16279);
