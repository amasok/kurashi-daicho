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
4. 開発環境で確かめたコミットに `vX.Y.Z` のタグを付けると、本番に出る。その前に、下の「新しくなったこと」の日付を入れる

`develop` やリリース用のブランチは作らない。

3 と 4 は `.github/workflows/release.yml` が行う。CI が通った後に出し、`/api/health` が新しい版を返すまで確かめる。タグのコミットが、`main` に入ったときの確かめと開発環境への配備にすべて通っていれば、同じ CI は繰り返さない。通った記録がなければ、全部流す。出す前に、D1 のマイグレーション (`apps/worker/migrations/`) を流す。流せなければ出さない。

Cloudflare は、出すときに Worker の起動の CPU 時間を測り、1 秒を超えると断る。同じコードでも 0.2〜1 秒ほどまで揺れるので (2026-12-31)、それで断られたときだけ、4 回まで出し直す。断られても、前の版がそのまま動いている。何度も断られるようになったら、起動の予行 (`app/warm-up.ts`) と、読み込むパッケージを減らす。

スイッチの一覧。どれも `wrangler.jsonc` に書き、最初の本番から、どの環境でも入にしている。困ったときに止めるために残す。切なら、API がないのと同じ 404 を返す。

- **ログイン** (`IDENTITY_ENABLED`): 画面は、API が 404 のときに「準備中」だけを出すので、画面用のスイッチは持たない
- **製品** (`LIBRARY_ENABLED`): `IDENTITY_ENABLED` も要る。ログインだけが入なら、設定は使え、製品の画面が「準備中」になる
- **エージェントをつなぐこと** (`AGENT_ENABLED`)
  - 切にすると、新しくつなぐことと `/mcp` と、説明書を取ってくること (`/api/library/manuals`) が止まる。公式サイトの画像を取ってくること (`/api/library/site-images`) は、人も使うので `LIBRARY_ENABLED` に従い、止まらない
  - 切でも、つないだものを見ることと止めることはできる。画面は、切でつないだものもなければ、入口を出さない
- **共有の保管庫を作る・招く・参加すること** (`HOUSEHOLD_ENABLED`)
  - 切でも、入っている共有の保管庫を見ること、招待を取り消すこと、受け取った鍵を包み直すこと、外す・抜ける・権限を下げる・なくすことはできる
  - 画面は、切で、共有の保管庫に入っても申し込んでもいなければ、設定に「保管庫」を出さない
- **期限の通知** (`REMINDER_ENABLED`): 鍵が要る
  - 切では、知らせる日と宛先を書くことと、送ることが止まる。宛先を消すことはできる
  - 画面は、切なら設定に「お知らせ」を出さない
- **リマインダー** (`TODO_ENABLED`): `REMINDER_ENABLED` も要る。[stage-8.md](stage-8.md)
  - 切では、合図を書くことと「やった」を 503 `signal_unavailable` で断り、送ることも止まる。入れてある記録は、読むことと消すことができ、消すと合図も消える
- **待機リスト** (`WAITLIST_ENABLED`): 申し込みだけを止める。画面は「いまは受け付けていません」と出す。運営者は、待っている人を見ることも消すこともできる
- **新しいファイル** (`FILE_UPLOADS_ENABLED`): 運用のためのもので、出し終わっても残す

### 新しくなったこと

アプリの「新しくなったこと」と GitHub の Release の文は、どちらも `apps/web/src/app/release-notes.ts` から作る。

1. 使う人に関係のある変更は、同じ PR で、次の版の分に 1 行足す。なければ、`date: null` で版を足す。アプリの画面の言葉で短く書き、開発のことは書かない。公開するものなので、個人に関わることや、持っているものが分かる例も書かない。開発環境では「次の版」として見られる
2. タグを付ける前に、その版の `date` に日本の日付を入れて `main` に入れる。出す日が決まっていれば、その版の最後の変更と一緒に入れると、`main` の確かめが 1 回で済む。タグは、それが入ったコミットに付ける
3. 本番に出たら、同じ文を GitHub の Release にする。開発のことを足したければ、`release.md` の後ろに書き足す

   ```sh
   npm run --silent release:notes v0.9.0 > release.md
   gh release create v0.9.0 --verify-tag --title v0.9.0 --notes-file release.md
   ```

その版の分・日付・中身のどれかがなければ、`release.yml` の `target` のジョブが、build の前に止める。止まったら、`main` で書き足し、右端を上げた新しいタグを付ける (タグは付け替えない)。そのときは、書いた分の版も、新しいタグに合わせる。

設定の塊の大きさには上限がある (`tools/bundle/bundle.test.ts`)。近づいたら、古い版の文を短くまとめる。

## 決まり

- **できていない機能**: 画面と API の両方をスイッチの裏に置いて `main` に入れる。既定は切。出し終わったらスイッチを消す
- **急ぎの直し**: `main` で直し、新しいタグを付ける。`main` に、まだ出せない変更を残さない
- **戻すとき**: 前のタグのコードを出し直す。タグは付け替えない
  - Worker だけを前に戻すと、Cron の時刻は戻らないことがある。片付けは日本の 3:23 だけに動き、知らない時刻に呼ばれても何もしないので、時刻が増えたままでも 1 日 1 回のまま
  - 2-5 の作り直しを入れた版より前に戻すと、その間は、申し込みの自動の取り消しが効かず、切り離したアカウントも消えない。切り離したアカウントがあるアドレスでは、コードで入ったときにそちらが選ばれることがある。中身は鍵がないと開けない。もう一度進める前に、`resets` の行を消す。消さないと、使い続けていた人の作り直しが確定できてしまう。戻した直後に新しい画面が残っている端末では、コードで入った後に「準備中」が出る。画面が前の版に替わると直る
  - 退会を入れた版より前に戻すと、その間は、退会したアカウントのアドレスで新しく登録でき、退会したアカウントにもパスキーで入れてしまう。30 日で消えるのは変わらない。間に登録された人がいると、もう一度進めた後も、退会は取り消せない。メールアドレスの変更の知らせは、下の「知らせの種類」のとおり、戻している間は送れない
  - 通知を入にした後で、通知を入れた版 (7-2) より前に戻すと、その間のログアウトでは、宛先が消えない。もう一度進める前に、`DELETE FROM push_subscriptions;` を流す。端末は、次に開いたときに登録し直す
  - 共有の保管庫の外す操作 (5-7) を入れた版より前に戻すと、抜けた人がいる印や、確かめ直しの印を見ない。確かめ直しを待つ保管庫があるときは戻さない。アカウントが 30 日で消えるときに共有の保管庫の分を片付けないので、長く戻したままにしない
  - 名前で招くこと (5-8) を入れた版より前に戻すと、新しい画面が残っている端末では、共有の保管庫を作る・認める・外すことが断られる。画面が前の版に替わると直る。その間に鍵を入れ替えても、名前の招待が消えない。もう一度進める前に、`DELETE FROM household_direct_invites;` を流す
  - 共有の保管庫をエージェントに使わせること (5-11) を入れた版より前に戻すと、止めた設定を見ないので、自分だけの保管庫を止めた人のエージェントが、また使えてしまう。`AGENT_ENABLED` を `false` にして出す。もう一度進める前に、`UPDATE household_members SET agent_allowed = 0;` を流す。流さないと、戻している間に入り直した人に、前の許しが残る
  - 使える人を画面から足せる版 (0018 のマイグレーション) より前に戻すと、画面から足した人は許可リストにないものとして扱われ、メールのコードで入れず、知らせも届かない。パスキーと、続いているセッションは使える。長く戻したままにするなら、その間だけ `EMAIL_RECIPIENT_ALLOWLIST` に足す。もう一度進める前に外す。残すと、その人も運営者になる
  - 待機リストを入れた版 (0020 のマイグレーション) より前に戻すと、その間は、申し込みを受け付けず、180 日たった申し込みも消えない。待機リストから許した人への、まだ送れていない知らせは、下の「知らせの種類」のとおり送れず、送れていない印は 7 日で消える。もう一度進めると、残っている申し込みから続けられる
  - エージェントの一時停止を入れた版 (0021 のマイグレーション) より前に戻すと、止めた印を見ないので、一時停止したエージェントが、また使えてしまう。`AGENT_ENABLED` を `false` にして出すか、先に `UPDATE agent_tokens SET stopped_at = unixepoch() * 1000 WHERE stopped_at IS NULL AND (paused_at IS NOT NULL OR idle_days IS NOT NULL);` を流す。流すと、つなぎ直しが要る。戻す前から開いていた新しい画面では、つなぐことが断られ、開き直すと直る
  - エージェントの使える国を入れた版 (0022 のマイグレーション) より前に戻すと、国を見ないので、違う国からも、また使えてしまう。気になるなら `AGENT_ENABLED` を `false` にして出す。その間は使った記録が残らず、30 日たった記録も消えない。もう一度進めると、覚えていた国のまま、また断り、古い記録は次の片付けで消える
  - 資産の種類を分けた版 (0023 のマイグレーション) より前に戻すと、ETF にしたものは、種類の名前が「etf」、数の単位が「つ」と出る。中身と合計は変わらず、直しても消えない。その間はドル円を取らないので、日が抜ける (埋め方は [assets.md](assets.md) の「レートが抜けたとき」)
  - 資産を見せる範囲を入れた版 (0024 のマイグレーション) より前に戻すと、範囲を見ないので、「見せない」と「値段の更新だけ」のエージェントにも、資産がすべて見え、許可があれば書けてしまう。`AGENT_ENABLED` を `false` にして出す。その間、新しい画面が残っている端末では、つなぐことが断られる (範囲のないトークンを作らせないため)。もう一度進めると、選んであった範囲がまた効き、戻している間に作ったものは「見せない」になる
  - 値段の記録を入れた版 ([assets.md](assets.md) の A-10) より前に戻すと、エージェントがまとめて入れた値段が見えず、前の値段で評価額が出る。値段の記録が、直せないものとして一覧に 1 つ出る。消えないので、もう一度進めると戻る
  - 契約のドルの支払いを入れた版 ([usd-contracts.md](usd-contracts.md)) より前に戻すと、ドルの支払いのある契約は、額が「アプリを新しくすると出ます」になり、直せない。円として出ることはなく、合計には入らない。もう一度進めると戻る
  - 現金・預金を入れた版より前に戻すと、現金・預金の記録が読めず、残高が合計に入らない。直せないだけで消えないので、もう一度進めると戻る。ドルの口座を入れた版 (v0.9.0) より前に戻したときも、ドルの口座だけが同じようになる。円として出ることはなく、円の口座はそのまま使える。MMF を入れた版 (v0.10.0) より前に戻したときは、MMF だけが同じようになる
  - オーナーの引き継ぎを入れた版 (0025 のマイグレーション) より前に戻すと、その間は、オーナーが開いても、申し出が取りやめにならない。もう一度進める**前に**、下の「引き継ぎの申し出を消す」の SQL を流す。流さないと、続けて使っているオーナーが、知らないうちに替わりうる。選んだことは残る (その間に名簿が書き直されていれば、効かなくなるので、選び直してもらう)。もう引き継いだ保管庫では、前の画面の端末は伝言を開けずに止まり、もう一度進めると続く。新しい画面を開いたままの、8 人の保管庫のオーナーは、読み込み直すまで、招く・外すなど名簿を書く操作が断られる
  - 前の内容を残す版より前に戻すと、エージェントが変えた項目の「前」が出ない。その間にエージェントが書いた項目の「前」は、もう一度進めても「残っていません」と出る
- **マイグレーション**: 足す → 新しいほうに切り替える → 古いほうを消す、を別々のリリースに分ける。1 つ前のコードが、新しい表の形でも動くようにする
- **端末のデータの形**: IndexedDB と暗号文の形式にも、同じ「足す → 切り替える → 消す」を当てる。知らない版に出会ったら、消さずに更新を促す。1 つ前の画面が新しい端末のデータで動くことを CI で確かめる。例外は、送信待ちを足した `torisetsu-library` の版 2。送信待ちを知らない画面に消させないため、1 つ前の画面は、これを開かず、控えなしで動く。送信待ちのファイルを足した版 3 も同じ
- **知らせの種類**: 前のコードが知らない種類の知らせは、送れずに DB に残り、新しいコードに戻ったときに送り直す。戻している間は、送れないまま知らせの枠を使い、ほかの知らせを待たせるので、長く続くなら、その種類の行を `notices` から消す
- **版の番号**: 機能を足したら真ん中、直しだけなら右端を上げる。真ん中は 9 で止めず、0.9.0 の次は 0.10.0 にする。1.0.0 にするのは、運営者が決めたときだけ
- **ログを見るとき**: エージェントをつないでいる人がいる環境では、`wrangler tail` を使わない。要求のヘッダのトークンが、手元に出るおそれがあるため。トレースと `invocation_logs` も入れない
- **端末に残る古い画面**: API は、1 つ前のリリースの画面からの要求も受け付ける。古すぎる画面には、更新を促す

## 環境

| | 開発 | 本番 |
|---|---|---|
| 出るとき | `main` に入ったとき | タグを付けたとき |
| D1・R2・秘密の値・`rp.id` | 専用 | 専用 |
| 使える人 | 確かめる人だけ。3 人まで | 使う人だけ。8 人まで |
| 運営者 (秘密の値の許可リスト) | 運営者だけ | 運営者 1 人だけ |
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
- 依存の更新は、Dependabot が週に 1 回 PR にする (`.github/dependabot.yml`)。小さい更新は 1 つにまとめ、公開から 7 日たった版だけを対象にする。CI が通っても、自動ではマージしない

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

- R2 のバケットを、環境ごとに作る (`kurashi-daicho-dev` と `kurashi-daicho`)。保存の種類は Standard、jurisdiction は付けない。公開 (`r2.dev`、独自ドメイン)、ライフサイクルの規則、通知、Data Catalog、アクセスのログ、S3 用の鍵は、どれも足さない。先に、Budget alert を最小の額で付け、同じアカウントで使っている量が 1 GB より十分小さいことを確かめる ([cost.md](cost.md))
- D1 のデータベースを、環境ごとに作る (`kurashi-daicho-dev` と `kurashi-daicho`)。ID は GitHub の `D1_DATABASE_ID` にだけ置く
- Worker の秘密の値を、環境ごとに置く (下の表)。`VAPID_PRIVATE_KEY` のほかは、1 つでも足りないと、デプロイが失敗する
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
| `EMAIL_RECIPIENT_ALLOWLIST` | **運営者**のアドレス。ここにある人は、画面で使える人を足す・外すことができ、エージェントの 1 日の回数の上限もゆるくなる ([stage-4.md](stage-4.md))。カンマ区切りで並べられるが、本番では 1 人だけにする | 下の「使える人」 |
| `EMAIL_SENDER` | 差出人のアドレス | Resend でドメインを確かめてから決める |
| `RESEND_API_KEY` | Resend の API キー | Resend の画面で、送信だけの権限で作る |
| `VAPID_PRIVATE_KEY` | 通知の送り主を示す秘密鍵。`REMINDER_ENABLED` が切の間は、なくてもよい | 下の「通知の鍵」 |

- メールの送り方は、`wrangler.jsonc` の `EMAIL_PROVIDER` で選ぶ (`resend` か `cloudflare`。なければ `resend`)。公開中の 2 つの環境は Resend。`cloudflare` では `RESEND_API_KEY` が要らず、binding が要る ([self-host.md](self-host.md))
- 鍵は、それぞれ別に作る。同じ値を使い回していると API が動かない
- `EMAIL_ENCRYPTION_KEYS` を替えるときは、`2:<新しい鍵>,1:<前の鍵>` のように足す。新しい書き込みから、いちばん大きい版を使う。前の鍵は、その版の行がなくなるまで消さない。行があるのは `accounts`・`notices`・`allowed_people`・`waitlist`。待機リストの行は最長 180 日、待機リストから足した人への送れなかった知らせは、その人を外すまで残る。通知の宛先 (`push_subscriptions`) も、この鍵から導いた鍵で暗号化している
- `EMAIL_LOOKUP_KEY` をなくしたり、ただ替えたりすると、登録済みの人がログインできなくなる。替えるには、すべてのアドレスの HMAC を計算し直す
- `VAPID_PRIVATE_KEY` のほかの鍵は作り直せないので、Cloudflare のほかにも、運営者だけが読める場所に控えておく
- 送信数の上限 (コードの `EMAIL_DAILY_LIMIT`・`EMAIL_MONTHLY_LIMIT` と、知らせの `EMAIL_NOTICE_DAILY_LIMIT`・`EMAIL_NOTICE_MONTHLY_LIMIT`) は秘密ではないので、`wrangler.jsonc` に書く。Resend の無料の枠 (1 日 100 通、1 か月 3,000 通。UTC の日付で区切る) は 1 つのチームで分け合うので、2 つの環境の、コードと知らせの合計を枠の半分までにする (`tools/deploy/config.test.ts` で確かめる)。残りの半分は、同じチームのほかのアプリの分
- パスキーを使える場所 (`PASSKEY_RP_ID`・`PASSKEY_ORIGINS`) も `wrangler.jsonc` に書く。後から変えると、すべてのパスキーが使えなくなる

### 使える人

運営者のほかの人は、秘密の値ではなく、設定の「使える人」で足す。足した後、画面の「送る文をコピー」で写した文を、本人に送る。サーバーからは知らせない。待機リストに申し込んだ人は、「待っている人」の「使えるようにする」を押すと、サーバーが本人にメールで知らせる。「まだ送れていません」と出たら、同じように文を写して送る。

秘密の値に運営者のほかの人が入っているときは、画面に移す。そのままだと、その人も運営者になり、全員のアドレスを見て、足す・外すことができる。1 は、画面から足せる版を出す**前に**行う。

1. `EMAIL_RECIPIENT_ALLOWLIST` を、運営者のアドレスだけにして置き直す。外した人は、画面から足すまで、メールのコードで入れない。続いているセッションとパスキーは使える
2. 運営者が、設定の「使える人」で、その人のアドレスを足す。もう登録していた人は、足す前は「許可から外れている人」に出る

- 運営者が自分のメールアドレスを変えるときは、先に、新しいアドレスを `EMAIL_RECIPIENT_ALLOWLIST` に足し、変えた知らせが前のアドレスに届いてから、前のものを外す。画面から足したアドレスに変えると、運営者ではなくなる。そうなったら、秘密の値にいまのアドレスを入れると戻る

### 通知の鍵

鍵の組 (VAPID) は、環境ごとに 1 つ作る。リポジトリのルートで動かすと、秘密鍵は画面に出ずに、そのまま Worker の秘密の値に入り、公開鍵だけが画面に出る。

```sh
node tools/push-keys/main.ts | npx wrangler secret put VAPID_PRIVATE_KEY --config apps/worker/wrangler.jsonc --env development
```

1. 上を動かす。本番は `--env production`。途中で失敗したら、もう一度動かせばよい。そのたびに新しい組になるので、最後に成功したときの公開鍵を使う
2. 出てきた公開鍵を、`wrangler.jsonc` の、その環境の `VAPID_PUBLIC_KEY` に書く。秘密ではない。書くまでは空にしておく
3. 同じ PR で、その環境の `REMINDER_ENABLED` を `true` にし、`secrets.required` に `VAPID_PRIVATE_KEY` を足す

- 入にした後、ログに `push_keys_unusable` が出たら、鍵がないか、公開鍵と組になっていない。その間は 1 台にも送らず、宛先も消えない
- 秘密鍵は控えなくてよい。なくしたら作り直す。公開鍵が替わるので、通知を入れていた人は、全員入れ直しになる

## D1 を前の時点に戻す

戻すと、数えた使用量が、R2 にある量より小さくなる。そのまま新しいファイルを受け付けると、無料の枠を超えて請求されうる。順番を変えない。

1. `wrangler.jsonc` の、その環境の `LIBRARY_ENABLED` を `false` にして出す。書き込みも、共有の保管庫の操作も、片付けも、R2 の呼び出しも、通知も止まる
2. 10 分待つ。送っている途中の断片が、書き終わるか打ち切られるまで。共有の保管庫があれば、この間に、下の「共有の保管庫を確かめ直してもらう」の控えを取る
3. Cloudflare のダッシュボードか Wrangler で、その環境の D1 を Time Travel で戻す
4. すぐに、D1 のコンソールで次の SQL を流す。見回りをはじめからにし、使っているファイルが、端末から付け直す前に消えないように 30 日待たせる。`changed_at` も進めるのは、端末がこれを元に、消した書類のファイルがもうないと判断するため。戻した先にまだない表の文は、飛ばしてよい。`vaults` に `agent_access` の列がない時点 (0016 より前) に戻したら、先にマイグレーションを流す。`allowed_people` の表がない時点 (0018 より前) でも、先に流す。流すまで、メールのコードも登録も使えない。終わりの 2 つは、共有の保管庫がなくても必ず流す。戻した時点より後に止めたエージェントや、切った設定が、生き返らないようにするため

   ```sql
   UPDATE r2_audit SET position = '', finished_at = NULL;
   UPDATE files SET created_at = (unixepoch() + 29 * 86400) * 1000 WHERE state = 'uploading';
   UPDATE files SET delete_at = (unixepoch() + 30 * 86400) * 1000 WHERE state = 'detached';
   UPDATE products SET deleted_at = unixepoch() * 1000 WHERE deleted_at IS NOT NULL AND record IS NOT NULL;
   UPDATE products SET changed_at = unixepoch() * 1000 WHERE record IS NOT NULL;
   UPDATE agent_tokens SET stopped_at = unixepoch() * 1000 WHERE stopped_at IS NULL;
   UPDATE vaults SET agent_access = 0, agent_people = 0;
   ```

   共有の保管庫があれば、続けて下の「共有の保管庫を確かめ直してもらう」の SQL を流す

5. `LIBRARY_GENERATION` を 1 つ増やし、`FILE_UPLOADS_ENABLED` を `false`、`LIBRARY_ENABLED` を `true` にして出す。製品は使えるが、新しいファイルは入れられない
6. 見回りが 1 周するのを待つ。1 日に 1,000 件ずつ見るので、ファイルが多いと何日もかかる。`SELECT finished_at FROM r2_audit;` が空でなくなれば終わり
7. `SELECT file_bytes FROM storage_usage WHERE scope = 'all';` が、ダッシュボードに出るバケットの大きさより小さくないことを確かめ、`FILE_UPLOADS_ENABLED` を `true` に戻して出す。見回りは大きさを数え直さないものがあるので、この確かめは省かない。小さければ、`false` のまま調べる

- エージェントは、自分だけの保管庫でも、すべて止まる。使う人には、保管庫の画面で設定を入れ直し、つなぎ直してもらう
- 画面の「使える人」も戻る。戻した時点より後に外した人が、また登録できるようになるので、運営者が一覧を見て外し直す。後に足した人は、足し直す
- 消した通知の宛先も戻る。4 の後に `DELETE FROM push_subscriptions;` も流す。表がまだなければ飛ばす。端末は、次に開いたときに登録し直す
- 1 日に R2 を呼んだ回数も戻るので、戻した日は、上限の 2 倍まで呼べる。上限は無料の枠の 1 割ほどなので収まる
- 数えていないファイルか、登録より大きいファイルが見つかると、ログに `uncounted_file` が出る。戻していないのに出たら、数え方が壊れているので、`FILE_UPLOADS_ENABLED` を `false` にして調べる
- 戻した時点より後の退会は、なかったことになる。退会した人には、もう一度退会してもらう。メールアドレスの変更も戻る
- 見つかったファイルは、持ち主が分からないまま 30 日残り、自動で消える。その間は使用量に数える

### 共有の保管庫を確かめ直してもらう

戻すと、外した人・抜けた人・使った招待が生き返り、鍵の版も戻る。外した人に新しい鍵を渡さないように、オーナーが人を確かめ直すまで、ほかの人には開かせない ([stage-5.md](stage-5.md) の「D1 を前の時点に戻したとき」)。

戻す前に、もう入っていない人を控える。結果の 1 つの値を、そのまま手元に置く。使い終わったら消す。

```sql
SELECT json_group_array(json_array(vault_id, account_id, ended_at, ended_by))
FROM household_members WHERE ended_at IS NOT NULL;
```

戻した後、上の 4 に続けて、次を上から順に流す。`<控え>` は控えた値、`<世代>` は 5 で入れる新しい `LIBRARY_GENERATION` に置き換える。どちらの表もまだない時点に戻したら、飛ばしてよい。表はあるが、`successor_id` の列がない時点 (0025 より前) に戻したら、先にマイグレーションを流す。

```sql
UPDATE household_members SET ended_at = gone.value ->> 2, ended_by = gone.value ->> 3
  FROM json_each('<控え>') AS gone
  WHERE vault_id = gone.value ->> 0 AND account_id = gone.value ->> 1 AND household_members.ended_at IS NULL;
UPDATE households SET manager_id = NULL, successor_id = NULL
  WHERE manager_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM household_members AS m WHERE m.vault_id = households.vault_id AND m.account_id = households.manager_id AND m.ended_at IS NULL);
DELETE FROM vaults
  WHERE kind = 'household' AND NOT EXISTS (SELECT 1 FROM household_members AS m WHERE m.vault_id = vaults.id AND m.ended_at IS NULL);
UPDATE households SET ended_at = unixepoch() * 1000
  WHERE ended_at IS NULL AND NOT EXISTS (SELECT 1 FROM vaults WHERE vaults.id = households.vault_id);
DELETE FROM vault_key_wraps
  WHERE vault_id IN (SELECT id FROM vaults WHERE kind = 'household') AND (holder_kind = 'agent' OR (holder_kind IN ('member', 'shared') AND NOT EXISTS (SELECT 1 FROM household_members AS m WHERE m.vault_id = vault_key_wraps.vault_id AND m.account_id = vault_key_wraps.holder_id AND m.ended_at IS NULL)));
DELETE FROM household_invites;
DELETE FROM household_direct_invites;
DELETE FROM household_handovers
  WHERE NOT EXISTS (SELECT 1 FROM household_members AS m WHERE m.vault_id = household_handovers.vault_id AND m.account_id = household_handovers.account_id AND m.ended_at IS NULL);
UPDATE products SET created_by = (SELECT m.account_id FROM household_members AS m JOIN households AS h ON h.vault_id = m.vault_id WHERE m.vault_id = products.vault_id AND m.ended_at IS NULL ORDER BY m.account_id IS h.manager_id DESC, m.role = 'edit' DESC, m.joined_at, m.account_id LIMIT 1)
  WHERE record IS NOT NULL AND vault_id IN (SELECT id FROM vaults WHERE kind = 'household') AND NOT EXISTS (SELECT 1 FROM household_members AS m WHERE m.vault_id = products.vault_id AND m.account_id = products.created_by AND m.ended_at IS NULL);
UPDATE files SET created_by = (SELECT m.account_id FROM household_members AS m JOIN households AS h ON h.vault_id = m.vault_id WHERE m.vault_id = files.vault_id AND m.ended_at IS NULL ORDER BY m.account_id IS h.manager_id DESC, m.role = 'edit' DESC, m.joined_at, m.account_id LIMIT 1)
  WHERE vault_id IN (SELECT id FROM vaults WHERE kind = 'household') AND NOT EXISTS (SELECT 1 FROM household_members AS m WHERE m.vault_id = files.vault_id AND m.account_id = files.created_by AND m.ended_at IS NULL);
INSERT INTO storage_usage (scope, record_bytes, file_bytes, files)
  SELECT id, 0, 0, 0 FROM accounts WHERE 1 ON CONFLICT DO NOTHING;
UPDATE storage_usage SET record_bytes = (SELECT coalesce(sum(length(record) * 3 / 4), 0) FROM products WHERE storage_usage.scope IN ('all', products.created_by));
UPDATE storage_usage SET file_bytes = (SELECT coalesce(sum(bytes), 0) FROM files WHERE created_by = scope), files = (SELECT count(*) FROM files WHERE created_by = scope)
  WHERE scope <> 'all';
UPDATE household_members SET agent_allowed = 0;
UPDATE households SET check_due = manager_id IS NOT NULL, rotation_due = 1, version_floor = <世代> * 1000,
  handover_id = NULL, handover_to = NULL, handover_expires_at = NULL, handover_accepted_at = NULL,
  successor_id = CASE WHEN manager_id IS NULL AND EXISTS (SELECT 1 FROM household_members AS m WHERE m.vault_id = households.vault_id AND m.account_id = households.successor_id AND m.ended_at IS NULL) THEN successor_id END,
  takeover_id = NULL, takeover_at = NULL, takeover_ready_at = NULL
  WHERE ended_at IS NULL;
```

- 控えを取れなかったときは、どの保管庫のだれが外れたかを本人たちに確かめるまで、`LIBRARY_ENABLED` を入れない。確かめたら、控えと同じ形 (`[["保管庫の ID", "アカウントの ID", 日時, "removed"]]`) を手で作る
- 5 の後、オーナーが鍵を開くと、メンバーを 1 人ずつ「残す」「外す」で選ぶ画面が出る。それまで、ほかの人には「オーナーの確かめを待っています」と出る。控えと、まだ送っていない変更は消えない
- 戻した時点より後に参加した人は、招き直す。戻した時点より後に配った招待のリンクは、使わないように伝える。名前の招待も消えるので、招き直してもらう
- 権限も戻る。オーナーに、残す人の権限を見てもらう
- オーナーを譲る前の時点に戻したら、前のオーナーがオーナーに戻る (上の SQL で、戻す前に抜けていた人は戻らない)。譲ったことを見た端末には「データを前に戻したため、オーナーが○○さんに戻りました」と出て、押してもらうまで新しい鍵を受け取らない。前のオーナーには、確かめ直しが済んだら、もう一度譲ってもらう。頼んでいる途中の譲渡は消えるので、頼み直してもらう。前のオーナーがアカウントをもう使えなければ、その保管庫の `manager_id` を NULL、`check_due` を 0 にして「オーナーのいない保管庫」にする
- 「あとを頼む人」と、引き継ぎの申し出も消える。オーナーに、確かめ直しが済んだら選び直してもらう。戻した先でもうオーナーがいなかった保管庫だけは、選び直せる人がいないので、選ばれていた人を残す。その人は、もう一度申し出られる
- 譲った後に前のオーナーが外されていた保管庫を、譲る前の時点に戻すと、オーナーのいない保管庫になり、鍵の版も戻るので、残った人の端末の同期は止まったままになる。書き出して、新しい保管庫を作り直すように伝える
- 番号の下限を世代から決めるのは、戻す前に使った番号に、別の鍵ができないようにするため。世代は、戻すたびに必ず増やす

## 引き継ぎの申し出を消す

オーナーの引き継ぎ ([takeover.md](takeover.md)) を入れた版より前のコードに戻していたとき、もう一度進める前に流す。まだ送れていない、申し出の知らせも消す。申し出ていた人には、もう一度申し出てもらう。

```sql
DELETE FROM notices WHERE kind = 'takeover-requested';
UPDATE households SET takeover_id = NULL, takeover_at = NULL, takeover_ready_at = NULL WHERE takeover_at IS NOT NULL;
```

## 名前とアドレス

2026-12 に、名前を「トリセツ」から「くらし台帳」に、アドレスを `torisetsu` から `kurashi` に、リポジトリ・Worker・D1・R2 の名前を `torisetsu` から `kurashi-daicho` に変えた。開発環境は、新しい名前で空から作り直した。

- パッケージ・Cookie・端末の DB の名前と、暗号の文脈の文字列 (`torisetsu/v1/…`) は、`torisetsu` のまま変えない。変えると、今あるデータを読めなくなる
- パスキーと、端末に置いた鍵・控え・まだ送っていない変更は、アドレスに結び付いている。アドレスを変えると、パスキーは作り直しになり、送っていない変更は前のアドレスに残る
- 新しいアドレスは、出す前に Cloudflare で Worker に付けておく。CI のトークンには、独自ドメインを足す権限がない

## アカウントを無効にする

止めたい人がいるときに、運営者が行う。無効にすると、続いているセッションもすぐに使えなくなる。

1. `EMAIL_RECIPIENT_ALLOWLIST` にあれば、そのアドレスを外す。画面の「使える人」から足した人なら、3 の SQL が一緒に外すので、何もしなくてよい
2. `npm run account:disable` を動かし、聞かれたら、控えておいたその環境の `EMAIL_LOOKUP_KEY` と、アドレスを貼り付ける。どちらも画面には出ない。引数やファイルでは渡さない (履歴に残るため)
3. 出てきた SQL を、Cloudflare のダッシュボードで、その環境の D1 のコンソールで、1 文ずつ順に流す。まとめて流すと、2 つ目の結果が見えないことがある。道具は DB につながない
4. 1 つ目の文が画面から足した許可を外し、2 つ目の文が、無効にしたアカウントの ID を返す。同じアドレスの、作り直しなどで切り離したものもまとめて無効になる。1 行も返らなければ、環境・鍵・アドレスのどれかが違うか、もう無効になっている

- 切り離したものを残すと、そちらのセッションやパスキーで使い続けられる。アカウントを 1 つずつ選んで無効にしない
- SQL に入っているのは、アドレスそのものではなく HMAC。それでも Issue や PR には貼らない
- メールアドレスを変えた人は、変えた後のアドレスで無効にする。作り直す前のアカウントは前のアドレスに残っているので、前のアドレスでも行う
- 後から作り直されることはない。無効にしたアカウントがアドレスを持ち続け、コードで入ることも断る。ただし、退会したものは無効にしても 30 日で消え、アドレスが空くので、秘密の値にも「使える人」にも戻さない

### 登録した人の許可だけを外す

アカウントは止めずに、画面から足した許可だけを外したいときに行う。画面からは、登録した人を外せない。

上の 2 で出てきた SQL のうち、**1 つ目の文 (`DELETE FROM allowed_people`) だけ**を流す。2 つ目の文は流さない。外した後は、そのアドレスではコードが届かない。続いているセッションとパスキーは残る。

### 退会による消去を止める

鍵を取られた人から、覚えのないメールアドレスの変更の知らせが届いたと連絡があり、退会までされていたときに行う。無効にするだけでは、30 日後に消える。

1. 取った人が使ったアドレス (許可リストにあるもの) を、許可リストから外す。秘密の値にあれば置き直し、画面から足した人なら、上の「登録した人の許可だけを外す」を行う。本人の前のアドレスは残す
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
