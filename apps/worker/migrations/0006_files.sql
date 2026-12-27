-- 書類のファイル。R2 に置いた量を数える元になる。保管庫やアカウントへの外部キーは持たない。
-- 先に行が消えると、R2 のファイルを数えも消しもできなくなるため

CREATE TABLE files (
  -- 端末が作る乱数。R2 の名前は <id>/<断片の番号>
  id TEXT NOT NULL PRIMARY KEY,
  -- 見回りで見つけた、持ち主の分からないファイルは、2 つとも NULL
  vault_id TEXT,
  created_by TEXT,
  -- 製品に付くまで NULL。外した後も残す
  product_id TEXT,
  -- 登録の要求ごとの乱数。続きの文が、いま足した行かを見分ける
  registration_id TEXT,
  -- 暗号文の大きさの合計。送り始める前から、この大きさで使用量に数える
  bytes INTEGER NOT NULL CHECK (bytes >= 0),
  chunks INTEGER NOT NULL CHECK (chunks >= 1),
  -- 送っている途中 → 製品に付いた ⇄ 外した → 消している。「消している」からは戻らない
  state TEXT NOT NULL CHECK (state IN ('uploading', 'attached', 'detached', 'deleting')),
  created_at INTEGER NOT NULL,
  -- 外したファイルを消す日時
  delete_at INTEGER,
  CHECK ((vault_id IS NULL) = (created_by IS NULL)),
  CHECK (vault_id IS NOT NULL OR state IN ('detached', 'deleting')),
  CHECK (state <> 'attached' OR product_id IS NOT NULL),
  CHECK ((state = 'detached') = (delete_at IS NOT NULL))
) STRICT, WITHOUT ROWID;

CREATE INDEX files_product ON files (vault_id, product_id) WHERE product_id IS NOT NULL;

-- 断片を R2 に書く許可と、届いたかどうか。R2 を呼ぶ前に足す
CREATE TABLE file_chunks (
  file_id TEXT NOT NULL REFERENCES files (id) ON DELETE CASCADE,
  number INTEGER NOT NULL CHECK (number >= 0),
  -- 最後に出した許可。見回りで見つけたものは NULL
  permit_id TEXT,
  -- 遅れて届く書き込みがなくなるまで、消すのを待つために使う
  permitted_at INTEGER NOT NULL,
  arrived INTEGER NOT NULL DEFAULT 0 CHECK (arrived IN (0, 1)),
  PRIMARY KEY (file_id, number)
) STRICT, WITHOUT ROWID;

ALTER TABLE storage_usage ADD COLUMN file_bytes INTEGER NOT NULL DEFAULT 0 CHECK (file_bytes >= 0);
ALTER TABLE storage_usage ADD COLUMN files INTEGER NOT NULL DEFAULT 0 CHECK (files >= 0);

-- R2 を呼んだ回数。呼ぶ前に増やし、失敗しても戻さない
CREATE TABLE r2_operations (
  -- UTC の日付
  day TEXT NOT NULL,
  -- 料金の種類。write は Class A、read は Class B
  kind TEXT NOT NULL CHECK (kind IN ('write', 'read')),
  operations INTEGER NOT NULL,
  PRIMARY KEY (day, kind)
) STRICT, WITHOUT ROWID;

-- 見回り。1 行だけ
CREATE TABLE r2_audit (
  id INTEGER NOT NULL PRIMARY KEY CHECK (id = 1),
  -- ここまで見た。次は、この名前より後から続ける
  position TEXT NOT NULL,
  -- 最後に 1 周し終えた日時
  finished_at INTEGER
) STRICT;

INSERT INTO r2_audit (id, position) VALUES (1, '');
