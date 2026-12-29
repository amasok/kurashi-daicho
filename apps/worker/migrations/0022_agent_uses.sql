-- エージェントを使った記録と、使える国 (docs/stage-4.md の「使える国と、使った記録」)。
-- 1 つ前のコードは、列の名前を並べて書くので、足した列も表も知らないまま動く

-- 使える国。2 文字の符号を「,」で並べる。NULL は、まだ覚えていない。空は、覚えた国をすべて外した
ALTER TABLE agent_tokens ADD COLUMN countries TEXT CHECK (length(countries) <= 8);
-- 1 なら、どの国からでも使える
ALTER TABLE agent_tokens ADD COLUMN any_country INTEGER NOT NULL DEFAULT 0
  CHECK (any_country IN (0, 1));
-- 違う国を断ったことを、最後にメールで知らせた日時
ALTER TABLE agent_tokens ADD COLUMN block_notified_at INTEGER;

-- 日ごとの、使った場所と回数。IP アドレスも、何を読み書きしたかも入れない。
-- 索引を足すと、書く行が増える
CREATE TABLE agent_uses (
  token_id TEXT NOT NULL REFERENCES agent_tokens (id) ON DELETE CASCADE,
  -- 日本の日付
  day TEXT NOT NULL,
  -- 1 日の行の上限を超えて「そのほか」にまとめた行は、country が空で、asn が 0
  country TEXT NOT NULL,
  asn INTEGER NOT NULL,
  network TEXT NOT NULL,
  -- その日の前の記録に、同じ国とネットワークがない
  is_new INTEGER NOT NULL CHECK (is_new IN (0, 1)),
  reads INTEGER NOT NULL,
  writes INTEGER NOT NULL,
  deletes INTEGER NOT NULL,
  last_at INTEGER NOT NULL,
  PRIMARY KEY (token_id, day, country, asn)
) STRICT, WITHOUT ROWID;

-- 違う国からの利用を断ったこと。国ごとに、その日のはじめの 1 回だけを書く
CREATE TABLE agent_blocks (
  token_id TEXT NOT NULL REFERENCES agent_tokens (id) ON DELETE CASCADE,
  country TEXT NOT NULL,
  blocked_at INTEGER NOT NULL,
  PRIMARY KEY (token_id, country)
) STRICT, WITHOUT ROWID;
