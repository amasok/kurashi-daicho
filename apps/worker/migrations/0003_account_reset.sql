-- 列と索引を足すだけにする。accounts を作り直すと、外部キーで子の行がすべて消える。
-- 足した列はどれも NULL でよいので、1 つ前のコードの INSERT もそのまま通る

-- 切り離した日時。これが入っているアカウントは、メールアドレスで探しても出ない
ALTER TABLE accounts ADD COLUMN detached_at INTEGER;
-- 理由。値はコードの型で決める
ALTER TABLE accounts ADD COLUMN detached_by TEXT
  CHECK ((detached_by IS NULL) = (detached_at IS NULL));
-- 代わりにアドレスを持ったアカウント。先に消えることがあるので、外部キーにしない
ALTER TABLE accounts ADD COLUMN counterpart_id TEXT;

-- アドレスの一意は、切り離していないものの中だけにする
DROP INDEX accounts_email_hmac;
CREATE UNIQUE INDEX accounts_attached_email ON accounts (email_hmac) WHERE detached_at IS NULL;
CREATE INDEX accounts_email_hmac ON accounts (email_hmac);

-- 作り直しの申し込み。1 つのアカウントに 1 行だけで、新しい申し込みは上書きする
CREATE TABLE resets (
  account_id TEXT NOT NULL PRIMARY KEY REFERENCES accounts (id) ON DELETE CASCADE,
  requested_at INTEGER NOT NULL,
  -- 知らせを送れた日時。待つ日数は、ここから数える
  notified_at INTEGER,
  cancelled_at INTEGER,
  -- 取り消した後、新しい申し込みを受け付けない期限
  blocked_until INTEGER,
  CHECK ((cancelled_at IS NULL) = (blocked_until IS NULL))
) STRICT, WITHOUT ROWID;
