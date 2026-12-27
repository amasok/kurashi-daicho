# 開発とリリース

トランクベース開発 (TBD) で進める。長く残るブランチは `main` だけにする。

## 流れ

```
短いブランチ ─ PR ─▶ main ─ 自動 ─▶ 開発環境
                       │
                       └─ タグ vX.Y.Z ─ 承認 ─▶ 本番
```

1. `main` から短いブランチを切り、1〜2 日で戻せる大きさにする
2. PR で CI が通ったら `main` に入れる。`main` はいつでも出せる状態に保つ
3. `main` に入ると、開発環境に自動で出る
4. 開発環境で確かめたコミットに `vX.Y.Z` のタグを付けると、本番に出る。GitHub の Release に、変わったことを書く

`develop` やリリース用のブランチは作らない。

3 と 4 は `.github/workflows/release.yml` が行う。CI が通った後に出し、`/api/health` が新しい版を返すまで確かめる。出す前に、D1 のマイグレーション (`apps/worker/migrations/`) を流す。流せなければ出さない。

いまスイッチの裏にあるもの: ログイン (`wrangler.jsonc` の `IDENTITY_ENABLED`) と、製品の API (`LIBRARY_ENABLED`。`IDENTITY_ENABLED` も要る)。本番ではどちらも切で、API がないのと同じ 404 を返す。画面は、API が 404 のときに「準備中」だけを出すので、画面用のスイッチは持たない。エージェントをつなぐこと (`AGENT_ENABLED`) は、開発環境では入、本番では切。切にすると、新しくつなぐことと `/mcp` と、説明書を取ってくること (`/api/library/manuals`) が止まる (404)。公式サイトの画像を取ってくること (`/api/library/site-images`) は、人も使うので `LIBRARY_ENABLED` に従い、止まらない。切でも、つないだものを見ることと止めることはできる。画面は、切でつないだものもなければ、入口を出さない。家族を作る・招く・参加すること (`HOUSEHOLD_ENABLED`) は、外す操作 (5-4) と、完全に消せる人の絞り込み (5-5) ができるまで開発環境でも切、本番では、段階 5 をすべて終えてセキュリティレビューをするまで切。切でも、入っている家族を見ること、招待を取り消すこと、受け取った鍵を包み直すことはできる。画面は、切で、家族に入っても申し込んでもいなければ、設定に入口を出さない。手元とテストでは入。新しいファイルだけを止める `FILE_UPLOADS_ENABLED` は、運用のためのもので、出し終わっても残す。ログインだけが入なら、設定は使え、製品の画面が「準備中」になる。

## 決まり

- **できていない機能**: 画面と API の両方をスイッチの裏に置いて `main` に入れる。既定は切。出し終わったらスイッチを消す
- **急ぎの直し**: `main` で直し、新しいタグを付ける。`main` に、まだ出せない変更を残さない
- **戻すとき**: 前のタグのコードを出し直す。タグは付け替えない
  - 2-5 の作り直しを入れた版より前に戻すと、その間は、申し込みの自動の取り消しが効かず、切り離したアカウントも消えない。切り離したアカウントがあるアドレスでは、コードで入ったときにそちらが選ばれることがある。中身は鍵がないと開けない。もう一度進める前に、`resets` の行を消す。消さないと、使い続けていた人の作り直しが確定できてしまう。戻した直後に新しい画面が残っている端末では、コードで入った後に「準備中」が出る。画面が前の版に替わると直る
  - 退会を入れた版より前に戻すと、その間は、退会したアカウントのアドレスで新しく登録でき、退会したアカウントにもパスキーで入れてしまう。30 日で消えるのは変わらない。間に登録された人がいると、もう一度進めた後も、退会は取り消せない。メールアドレスの変更の知らせは、下の「知らせの種類」のとおり、戻している間は送れない
- **マイグレーション**: 足す → 新しいほうに切り替える → 古いほうを消す、を別々のリリースに分ける。1 つ前のコードが、新しい表の形でも動くようにする
- **端末のデータの形**: IndexedDB と暗号文の形式にも、同じ「足す → 切り替える → 消す」を当てる。知らない版に出会ったら、消さずに更新を促す。1 つ前の画面が新しい端末のデータで動くことを CI で確かめる。例外は、送信待ちを足した `torisetsu-library` の版 2。送信待ちを知らない画面に消させないため、1 つ前の画面は、これを開かず、控えなしで動く。送信待ちのファイルを足した版 3 も同じ
- **知らせの種類**: 前のコードが知らない種類の知らせは、送れずに DB に残り、新しいコードに戻ったときに送り直す。戻している間は、送れないまま知らせの枠を使い、ほかの知らせを待たせるので、長く続くなら、その種類の行を `notices` から消す
- **版の番号**: 1.0.0 までは、機能を足したら真ん中、直しだけなら右端を上げる
- **ログを見るとき**: エージェントをつないでいる人がいる環境では、`wrangler tail` を使わない。要求のヘッダのトークンが、手元に出るおそれがあるため。トレースと `invocation_logs` も入れない
- **端末に残る古い画面**: API は、1 つ前のリリースの画面からの要求も受け付ける。古すぎる画面には、更新を促す

## 環境

| | 開発 | 本番 |
|---|---|---|
| 出るとき | `main` に入ったとき | タグを付けたとき |
| D1・R2・秘密の値・`rp.id` | 専用 | 専用 |
| 許可リスト | 確かめる人だけ | 使う人だけ |
| データ | 架空のものだけ | 本物 |
| 名前とアイコン | くらし台帳（開発）、黄色に「開発」の印 | くらし台帳、紺色 |

名前とアイコンは、build のときに `DEPLOY_ENVIRONMENT` で決まる。`production` のほかは、渡さないときも開発の見た目になる。中身は `apps/web/public/<環境>/` にあり、名前と色はその中の `manifest.webmanifest` だけに書く。出す前に `tools/deploy/check-look.ts` が、出す先と build の見た目が合うことを確かめ、合わなければ出さない。

開発環境のドメインは、本番のドメインの下に置かない。下に置くと、そのページから本番のパスキーを使えてしまう。本番の Worker では、既定で付く公開用の URL とプレビューの URL を切る。

## 公開リポジトリでの守り

- デプロイの権限は GitHub の Environment に置く。フォークからの PR には渡さない
- 本番の Environment は、`v*` のタグからだけ使え、運営者の承認を必須にする。`v*` のタグは、運営者だけが作れる
- CI で使う外部の Action は、コミットの SHA で固定する
- Terraform の plan と apply は CI で行わない。出力に ID などが出るため
- D1 の ID は設定ファイルに書かず、デプロイのときに渡す。`tools/deploy/write-config.ts` が、秘密の値 `D1_DATABASE_ID` を足した設定 (`wrangler.deploy.json`。コミットしない) を作り、マイグレーションとデプロイの両方がそれを使う
- アカウントの ID も秘密の値として渡し、ログに出ても伏せられるようにする。Wrangler の `--dry-run` の出力に ID は出ない。実際に出したときのログは、はじめの 1 回で確かめる
- 秘密の値は、要る手順 (設定を作る、マイグレーション、デプロイ) にだけ渡す。画面の build は、秘密の値のない別のジョブで行い、成果物だけをデプロイのジョブに渡す。デプロイのジョブには、Worker のパッケージと wrangler (と、それらが指すもの) だけを入れ、画面の build やテストのためのほかのパッケージは入れない。依存のパッケージの install スクリプトは `.npmrc` で止める

## はじめの設定

GitHub (上から順に行う):

1. Environment `development` を作り、使えるブランチを `main` だけにする
2. Environment `production` を作り、使えるタグを `v*` だけにし、運営者の承認を必須にする
3. それぞれに、秘密の値 `CLOUDFLARE_API_TOKEN`・`CLOUDFLARE_ACCOUNT_ID`・`D1_DATABASE_ID` を置く。リポジトリ全体の秘密の値にはしない
4. ruleset で、`v*` のタグを作る・動かす・消すのを運営者だけにする。`main` には CI の `check` を必須にする
5. Dependabot のアラートと、非公開の脆弱性報告 (Private vulnerability reporting) を有効にする
6. 最後に、リポジトリの変数 `DEPLOY_ENABLED` を `true` にする。それまではデプロイだけを飛ばす

順番を変えない。とくに、Environment より先に `DEPLOY_ENABLED` を `true` にしない。ジョブが使う Environment がないと、GitHub は制限のないものを自動で作る。そのまま秘密の値を置くと、`production` が、承認も、使えるタグの制限もないまま動いてしまう。

Cloudflare:

- R2 のバケットを、環境ごとに作る (`torisetsu-dev` と `torisetsu`)。保存の種類は Standard、jurisdiction は付けない。公開 (`r2.dev`、独自ドメイン)、ライフサイクルの規則、通知、Data Catalog、アクセスのログ、S3 用の鍵は、どれも足さない。先に、Budget alert を最小の額で付け、同じアカウントで使っている量が 1 GB より十分小さいことを確かめる ([cost.md](cost.md))
- D1 のデータベースを、環境ごとに作る (`torisetsu-dev` と `torisetsu`)。ID は GitHub の `D1_DATABASE_ID` にだけ置く
- Worker の秘密の値を、環境ごとに置く (下の表)。1 つでも足りないと、デプロイが失敗する
- API トークンは環境ごとに分ける。はじめの 1 回は Worker を作るので Workers の Admin、作った後はその Worker だけの Editor に絞る。独自ドメインは Worker ごとの権限に対応していないとも書かれているので、絞って出せなければ Workers 全体の Editor にする。どちらにも、`kounoco.net` だけの Workers Routes の書き込みと、マイグレーションを流すための D1 の編集を付ける
  - 開発環境のトークンは、アカウントのもの (Account API token) で、Workers Scripts と D1 の編集だけにした。独自ドメインが付いた後は、Workers Routes の権限がなくても出せる。`cf` (Cloudflare の CLI) で作れて、値は画面に出さず、そのまま `gh secret set` に渡せる
- HTTP で来た要求を HTTPS に送るのは、ゾーンの「Always Use HTTPS」で行う
- ゾーンの設定で、HTML やスクリプトを書き換える機能 (Email Obfuscation、Web Analytics の自動挿入、Rocket Loader など) を切る。Service Worker は中身のハッシュを確かめてから端末に置くので、書き換わると新しい版が入らなくなる

### Worker の秘密の値

開発環境と本番で、別の値にする。`apps/worker` で `npx wrangler secret put <名前> --env <環境>` で、値を聞かれてから貼り付ける (コマンドの引数やファイルに書かない)。

| 名前 | 中身 | 作り方 |
|---|---|---|
| `EMAIL_LOOKUP_KEY` | メールアドレスを探すための HMAC の鍵 | `openssl rand -base64 32` |
| `EMAIL_CODE_KEY` | コードの HMAC の鍵 | `openssl rand -base64 32` |
| `EMAIL_ENCRYPTION_KEYS` | メールアドレスを暗号化する鍵。`<版>:<鍵>` をカンマ区切りで並べる。はじめは `1:<鍵>` | 鍵は `openssl rand -base64 32` |
| `EMAIL_RECIPIENT_ALLOWLIST` | メールを送ってよいアドレス。カンマ区切り | |
| `EMAIL_SENDER` | 差出人のアドレス | Resend でドメインを確かめてから決める |
| `RESEND_API_KEY` | Resend の API キー | Resend の画面で、送信だけの権限で作る |

- 鍵は、それぞれ別に作る。同じ値を使い回していると API が動かない
- `EMAIL_ENCRYPTION_KEYS` を替えるときは、`2:<新しい鍵>,1:<前の鍵>` のように足す。新しい書き込みから、いちばん大きい版を使う。前の鍵は、その版の行がなくなるまで消さない
- `EMAIL_LOOKUP_KEY` をなくしたり、ただ替えたりすると、登録済みの人がログインできなくなる。替えるには、すべてのアドレスの HMAC を計算し直す
- 鍵は作り直せないので、Cloudflare のほかにも、運営者だけが読める場所に控えておく
- 送信数の上限 (コードの `EMAIL_DAILY_LIMIT`・`EMAIL_MONTHLY_LIMIT` と、知らせの `EMAIL_NOTICE_DAILY_LIMIT`・`EMAIL_NOTICE_MONTHLY_LIMIT`) は秘密ではないので、`wrangler.jsonc` に書く。Resend の無料の枠 (1 日 100 通、1 か月 3,000 通。UTC の日付で区切る) は 1 つのチームで分け合うので、2 つの環境の、コードと知らせの合計を枠の半分までにする (`tools/deploy/config.test.ts` で確かめる)。残りの半分は、同じチームのほかのアプリの分
- パスキーを使える場所 (`PASSKEY_RP_ID`・`PASSKEY_ORIGINS`) も `wrangler.jsonc` に書く。後から変えると、すべてのパスキーが使えなくなる

## 自動のデプロイの前に、開発環境へ手元から出す

`DEPLOY_ENABLED` を `true` にするまでの間だけ、開発環境に限って行ってよい。本番には使わない。

1. CI が通った `main` のコミットを、変更のない状態で取り出す
2. `npm ci` の後、`APP_VERSION` にコミットの先頭 12 文字、`DEPLOY_ENVIRONMENT` に `development` を渡して `npm run build` を動かす。続けて `DEPLOY_ENVIRONMENT=development node tools/deploy/check-look.ts` で、開発の名前とアイコンになったことを確かめる
3. `DEPLOY_ENVIRONMENT=development` と `D1_DATABASE_ID` を渡して `node tools/deploy/write-config.ts` を動かす
4. `release.yml` の「Migrate the database」「Deploy」と同じコマンドを、`--env development` で動かす
5. `https://kurashi-dev.kounoco.net/api/health` が、出した版を返すことを確かめる

Worker の秘密の値は、先に運営者が置く。出力には ID が出ることがあるので、Issue や PR に貼らない。

## D1 を前の時点に戻す

戻すと、数えた使用量が、R2 にある量より小さくなる。そのまま新しいファイルを受け付けると、無料の枠を超えて請求されうる。順番を変えない。

1. `wrangler.jsonc` の、その環境の `LIBRARY_ENABLED` を `false` にして出す。書き込みも、片付けも、R2 の呼び出しも止まる
2. 10 分待つ。送っている途中の断片が、書き終わるか打ち切られるまで
3. Cloudflare のダッシュボードか Wrangler で、その環境の D1 を Time Travel で戻す
4. すぐに、D1 のコンソールで次の SQL を流す。見回りをはじめからにし、使っているファイルが、端末から付け直す前に消えないように 30 日待たせる。`changed_at` も進めるのは、端末がこれを元に、消した書類のファイルがもうないと判断するため。戻した先にまだない表の文は、飛ばしてよい

   ```sql
   UPDATE r2_audit SET position = '', finished_at = NULL;
   UPDATE files SET created_at = (unixepoch() + 29 * 86400) * 1000 WHERE state = 'uploading';
   UPDATE files SET delete_at = (unixepoch() + 30 * 86400) * 1000 WHERE state = 'detached';
   UPDATE products SET deleted_at = unixepoch() * 1000 WHERE deleted_at IS NOT NULL AND record IS NOT NULL;
   UPDATE products SET changed_at = unixepoch() * 1000 WHERE record IS NOT NULL;
   ```

5. `LIBRARY_GENERATION` を 1 つ増やし、`FILE_UPLOADS_ENABLED` を `false`、`LIBRARY_ENABLED` を `true` にして出す。製品は使えるが、新しいファイルは入れられない
6. 見回りが 1 周するのを待つ。1 日に 1,000 件ずつ見るので、ファイルが多いと何日もかかる。`SELECT finished_at FROM r2_audit;` が空でなくなれば終わり
7. `SELECT file_bytes FROM storage_usage WHERE scope = 'all';` が、ダッシュボードに出るバケットの大きさより小さくないことを確かめ、`FILE_UPLOADS_ENABLED` を `true` に戻して出す。見回りは大きさを数え直さないものがあるので、この確かめは省かない。小さければ、`false` のまま調べる

- 1 日に R2 を呼んだ回数も戻るので、戻した日は、上限の 2 倍まで呼べる。上限は無料の枠の 1 割ほどなので収まる
- 数えていないファイルか、登録より大きいファイルが見つかると、ログに `uncounted_file` が出る。戻していないのに出たら、数え方が壊れているので、`FILE_UPLOADS_ENABLED` を `false` にして調べる
- 戻した時点より後の退会は、なかったことになる。退会した人には、もう一度退会してもらう。メールアドレスの変更も戻る
- 見つかったファイルは、持ち主が分からないまま 30 日残り、自動で消える。その間は使用量に数える

## アドレスを変える

2026-12 に、名前を「トリセツ」から「くらし台帳」に、アドレスを `torisetsu` から `kurashi` に変えた。パッケージ・Worker・D1・R2・Cookie・端末の DB の名前と、暗号の文脈の文字列 (`torisetsu/v1/…`) は、`torisetsu` のまま変えない。変えると、今あるデータを読めなくなる。

- パスキーはアドレスに結び付いているので、新しいアドレスで作り直す。はじめは、メールのコードと復旧キーで入る
- 端末に置いた鍵・控え・まだ送っていない変更は、アドレスごとに別になる。前のアドレスで送り終えてから移る。そのために、開発環境では前のアドレスにもしばらく出す。前のアドレスでは、パスキーのほかは今までどおり使える
- 移り終えたら、`wrangler.jsonc` の `routes` と `config.test.ts` から前のアドレスを消し、Cloudflare でも独自ドメインを外す
- 新しいアドレスは、出す前に Cloudflare で Worker に付けておく。CI のトークンには、独自ドメインを足す権限がない

## アカウントを無効にする

止めたい人がいるときに、運営者が行う。無効にすると、続いているセッションもすぐに使えなくなる。

1. `EMAIL_RECIPIENT_ALLOWLIST` から、そのアドレスを外す
2. `npm run account:disable` を動かし、聞かれたら、控えておいたその環境の `EMAIL_LOOKUP_KEY` と、アドレスを貼り付ける。どちらも画面には出ない。引数やファイルでは渡さない (履歴に残るため)
3. 出てきた SQL を、Cloudflare のダッシュボードで、その環境の D1 のコンソールに貼って流す。道具は DB につながない
4. 無効にしたアカウントの ID が返る。同じアドレスの、作り直しなどで切り離したものもまとめて無効になる。1 行も返らなければ、環境・鍵・アドレスのどれかが違うか、もう無効になっている

- 切り離したものを残すと、そちらのセッションやパスキーで使い続けられる。アカウントを 1 つずつ選んで無効にしない
- SQL に入っているのは、アドレスそのものではなく HMAC。それでも Issue や PR には貼らない
- メールアドレスを変えた人は、変えた後のアドレスで無効にする。作り直す前のアカウントは前のアドレスに残っているので、前のアドレスでも行う
- 後から作り直されることはない。無効にしたアカウントがアドレスを持ち続け、コードで入ることも断る。ただし、退会したものは無効にしても 30 日で消え、アドレスが空くので、許可リストに戻さない

### 退会による消去を止める

鍵を取られた人から、覚えのないメールアドレスの変更の知らせが届いたと連絡があり、退会までされていたときに行う。無効にするだけでは、30 日後に消える。

1. 取った人が使ったアドレス (許可リストにあるもの) を、許可リストから外す。本人の前のアドレスは残す
2. D1 のコンソールで、退会したアカウントを調べる。知らせの日時と合うものを、本人に確かめて選ぶ

   ```sql
   SELECT id, created_at, detached_at FROM accounts WHERE detached_by = 'withdrawal';
   ```

3. 選んだ ID で、退会をなかったことにする。先に無効にしていたら、本人が入れるように `disabled_at` も NULL に戻す。前からのセッションと端末は、退会したときに消えているので戻らない

   ```sql
   UPDATE accounts SET detached_at = NULL, detached_by = NULL WHERE id = '...' AND detached_by = 'withdrawal';
   ```

4. 本人に、すぐパスキーで入り、復旧キーを作り直し、知らないパスキーを消し、アドレスを戻してもらう。前のアドレスで新しく登録していたら、戻せない
5. パスキーがない人は、アドレスのコードを受け取れないので入れない。データを残すかどうかを本人と決め、残す間は `disabled_at` も入れておく

## 手元で動かす

- `npm run dev:worker` は、手元の D1 にマイグレーションを流してから始まる。秘密の値は要らない。`wrangler.jsonc` のいちばん上の `vars` に、手元だけの架空の値がある
- 画面は、別の画面で `npm run dev:web` を動かして開く。API は `dev:worker` につなぐ。Service Worker は build した画面でだけ動くので、オフラインは `npm run build` の後に `dev:worker` のほうを開いて確かめる
- メールは外に送らない。別の画面で `npm run dev:mail` を動かしておくと、届いたコードがそこに出る。`http://127.0.0.1:8791/emails?to=<アドレス>` でも読める
- 手元で使えるアドレスは `user@example.com`
- 画面のテスト (Playwright) は、両方を自分で動かす。コードは `e2e/support/email.ts` の `readEmailCode` で読む
