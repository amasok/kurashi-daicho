-- エージェントが渡した URL の説明書を、端末のために取ってきた回数。取りに行く前に増やし、失敗しても戻さない
CREATE TABLE manual_fetches (
  -- UTC の日付
  day TEXT NOT NULL PRIMARY KEY,
  fetches INTEGER NOT NULL
) STRICT, WITHOUT ROWID;
