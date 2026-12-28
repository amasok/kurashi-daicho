-- リマインダーの合図 (docs/stage-8.md の「サーバーに渡すもの」)。表と列を足すだけなので、
-- 1 つ前のコードは知らないまま動く。日時は、どれもミリ秒

-- 記録ごとの、いつ・だれに・何回知らせるか。文は入れない
CREATE TABLE reminder_signals (
  vault_id TEXT NOT NULL REFERENCES vaults (id) ON DELETE CASCADE,
  record_id TEXT NOT NULL,
  -- 決まりの JSON。packages/domain の `readSignalSchedule` でそろえた形
  schedule TEXT NOT NULL,
  -- どの回まで済んだか。まだなら NULL
  done_through INTEGER,
  -- 最後に知らせた回と、その回の何度目まで進んだか
  round_at INTEGER,
  sent INTEGER NOT NULL CHECK (sent >= 0),
  -- 次に知らせる日時。もうなければ NULL
  next_at INTEGER,
  PRIMARY KEY (vault_id, record_id)
) STRICT, WITHOUT ROWID;

-- 日 (UTC) ごとの、アプリ全体の数
CREATE TABLE signal_counts (
  day TEXT NOT NULL PRIMARY KEY,
  -- 決まりを書いた回数と、「やった」の回数
  writes INTEGER NOT NULL,
  dones INTEGER NOT NULL,
  -- 合図を進めた数と、送ろうとした台数
  sends INTEGER NOT NULL,
  -- 最後に数えた要求ごとの乱数。同じ batch の続きの文が、いま数えたかを見分ける
  operation_id TEXT NOT NULL
) STRICT, WITHOUT ROWID;

-- 通知のサービスごとの、使い回す署名
CREATE TABLE push_signatures (
  origin TEXT NOT NULL PRIMARY KEY,
  public_key TEXT NOT NULL,
  authorization TEXT NOT NULL,
  usable_until INTEGER NOT NULL
) STRICT, WITHOUT ROWID;

-- リマインダーの合図を受けられる端末か。1 つ前の画面が登録したものは 0 のまま
ALTER TABLE push_subscriptions ADD COLUMN signals INTEGER NOT NULL DEFAULT 0;
-- まだ送れていない合図の印。付けた日時
ALTER TABLE push_subscriptions ADD COLUMN signaled_at INTEGER;
