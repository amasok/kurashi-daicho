-- 別の保管庫へ移した記録の、移した先 (docs/stage-5.md の「保管庫の間で移す」)。元の記録は、完全に消した
-- のと同じ印になる。送り直しをもう済んだと見分け、ほかの端末にある送信待ちを移した先へ付け替えるために残す。
-- products に列を足さないので、1 つ前のコードと、列を並べない問い合わせは変わらない

CREATE TABLE product_moves (
  vault_id TEXT NOT NULL REFERENCES vaults (id) ON DELETE CASCADE,
  product_id TEXT NOT NULL,
  -- 移した先の保管庫が先になくなっても、印は残す
  to_vault_id TEXT NOT NULL,
  to_product_id TEXT NOT NULL,
  PRIMARY KEY (vault_id, product_id)
) STRICT, WITHOUT ROWID;
