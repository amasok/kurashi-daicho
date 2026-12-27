-- 1 人が、いくつもの共有の保管庫に入れるようにする (docs/stage-5.md の「サーバーに置くもの」)。
-- 1 つ前のコードは、列の名前を並べて書くので、足した列を知らないまま動く

-- 1 人 1 つまでの一意の索引をやめる。抜けたか外れた保管庫も、この索引で引く
DROP INDEX household_members_current;
CREATE INDEX household_members_account ON household_members (account_id, ended_at);

-- メンバーに許すこと。オーナーの行では見ない
ALTER TABLE household_members
  ADD COLUMN role TEXT NOT NULL DEFAULT 'edit' CHECK (role IN ('view', 'edit'));

-- 認めたときに、メンバーに写す
ALTER TABLE household_invites
  ADD COLUMN role TEXT NOT NULL DEFAULT 'edit' CHECK (role IN ('view', 'edit'));

-- 招待に使った「探すための値」。使った後も取り消した後も消さず、同じ値の招待を作り直させない。
-- 前のリンクを持つ人には、期限が効かないため
CREATE TABLE household_invite_lookups (
  lookup TEXT NOT NULL PRIMARY KEY
) STRICT, WITHOUT ROWID;

INSERT INTO household_invite_lookups SELECT lookup FROM household_invites;
