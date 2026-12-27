-- 期限の通知 (docs/stage-7.md の「サーバーに置くもの」)。表を足すだけなので、1 つ前のコードは知らないまま動く。
-- 日付は、暦の日を `2026-03-14` の形で置く

-- 保管庫ごとの、知らせる日。どの期限か、いくつあるかは入れない
CREATE TABLE reminder_days (
  vault_id TEXT NOT NULL PRIMARY KEY REFERENCES vaults (id) ON DELETE CASCADE,
  -- 計算に使った記録の、世代と変更の番号
  generation INTEGER NOT NULL CHECK (generation >= 1),
  change INTEGER NOT NULL CHECK (change >= 0),
  -- 日付の JSON の並び。近い順
  days TEXT NOT NULL,
  -- 最後に書いた日 (UTC) と、その日に書いた回数
  written_on TEXT NOT NULL,
  writes INTEGER NOT NULL
) STRICT, WITHOUT ROWID;

-- 端末ごとの、通知の宛先
CREATE TABLE push_subscriptions (
  device_id TEXT NOT NULL PRIMARY KEY REFERENCES devices (id) ON DELETE CASCADE,
  -- 宛先の暗号文と、暗号化した鍵の版
  endpoint TEXT NOT NULL,
  endpoint_key_version INTEGER NOT NULL CHECK (endpoint_key_version >= 1),
  -- 切った保管庫の ID の、JSON の並び
  muted TEXT NOT NULL,
  -- 最後に送った日 (日本)。はじめは、入れた日
  last_sent_on TEXT NOT NULL,
  -- 最後に試した日時。まだなら NULL
  last_tried_at INTEGER,
  -- 続けて失敗した数
  failures INTEGER NOT NULL,
  created_at INTEGER NOT NULL
) STRICT, WITHOUT ROWID;

-- 日 (UTC) ごとの、アプリ全体で書いた回数
CREATE TABLE reminder_counts (
  day TEXT NOT NULL PRIMARY KEY,
  days_writes INTEGER NOT NULL,
  subscription_writes INTEGER NOT NULL,
  -- 最後に数えた要求ごとの乱数。同じ batch の続きの文が、いま数えたかを見分ける
  operation_id TEXT NOT NULL
) STRICT, WITHOUT ROWID;
