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

いまスイッチの裏にあるもの: ログイン (`wrangler.jsonc` の `IDENTITY_ENABLED`)。本番では切で、API がないのと同じ 404 を返す。画面は、API が 404 のときに「準備中」だけを出すので、画面用のスイッチは持たない。

## 決まり

- **できていない機能**: 画面と API の両方をスイッチの裏に置いて `main` に入れる。既定は切。出し終わったらスイッチを消す
- **急ぎの直し**: `main` で直し、新しいタグを付ける。`main` に、まだ出せない変更を残さない
- **戻すとき**: 前のタグのコードを出し直す。タグは付け替えない
- **マイグレーション**: 足す → 新しいほうに切り替える → 古いほうを消す、を別々のリリースに分ける。1 つ前のコードが、新しい表の形でも動くようにする
- **端末のデータの形**: IndexedDB と暗号文の形式にも、同じ「足す → 切り替える → 消す」を当てる。知らない版に出会ったら、消さずに更新を促す。1 つ前の画面が新しい端末のデータで動くことを CI で確かめる
- **知らせの種類**: 前のコードが知らない種類の知らせは、送れずに DB に残り、新しいコードに戻ったときに送り直す。戻している間は、送れないまま知らせの枠を使い、ほかの知らせを待たせるので、長く続くなら、その種類の行を `notices` から消す
- **版の番号**: 1.0.0 までは、機能を足したら真ん中、直しだけなら右端を上げる
- **端末に残る古い画面**: API は、1 つ前のリリースの画面からの要求も受け付ける。古すぎる画面には、更新を促す

## 環境

| | 開発 | 本番 |
|---|---|---|
| 出るとき | `main` に入ったとき | タグを付けたとき |
| D1・R2・秘密の値・`rp.id` | 専用 | 専用 |
| 許可リスト | 確かめる人だけ | 使う人だけ |
| データ | 架空のものだけ | 本物 |

開発環境のドメインは、本番のドメインの下に置かない。下に置くと、そのページから本番のパスキーを使えてしまう。本番の Worker では、既定で付く公開用の URL とプレビューの URL を切る。

## 公開リポジトリでの守り

- デプロイの権限は GitHub の Environment に置く。フォークからの PR には渡さない
- 本番の Environment は、`v*` のタグからだけ使え、運営者の承認を必須にする。`v*` のタグは、運営者だけが作れる
- CI で使う外部の Action は、コミットの SHA で固定する
- Terraform の plan と apply は CI で行わない。出力に ID などが出るため
- D1 の ID は設定ファイルに書かず、デプロイのときに渡す。`tools/deploy/write-config.ts` が、秘密の値 `D1_DATABASE_ID` を足した設定 (`wrangler.deploy.json`。コミットしない) を作り、マイグレーションとデプロイの両方がそれを使う
- アカウントの ID も秘密の値として渡し、ログに出ても伏せられるようにする。Wrangler の `--dry-run` の出力に ID は出ない。実際に出したときのログは、はじめの 1 回で確かめる
- 秘密の値は、要る手順 (設定を作る、マイグレーション、デプロイ) にだけ渡す。依存のパッケージの install スクリプトは `.npmrc` で止める

## はじめの設定

GitHub:

1. Environment `development` を作り、使えるブランチを `main` だけにする
2. Environment `production` を作り、使えるタグを `v*` だけにし、運営者の承認を必須にする
3. それぞれに、秘密の値 `CLOUDFLARE_API_TOKEN`・`CLOUDFLARE_ACCOUNT_ID`・`D1_DATABASE_ID` を置く。リポジトリ全体の秘密の値にはしない
4. ruleset で、`v*` のタグを作る・動かす・消すのを運営者だけにする。`main` には CI の `check` を必須にする
5. リポジトリの変数 `DEPLOY_ENABLED` を `true` にする。それまではデプロイだけを飛ばす

Cloudflare:

- D1 のデータベースを、環境ごとに作る (`torisetsu-dev` と `torisetsu`)。ID は GitHub の `D1_DATABASE_ID` にだけ置く
- Worker の秘密の値を、環境ごとに置く (下の表)。1 つでも足りないと、デプロイが失敗する
- API トークンは環境ごとに分ける。はじめの 1 回は Worker を作るので Workers の Admin、作った後はその Worker だけの Editor に絞る。独自ドメインは Worker ごとの権限に対応していないとも書かれているので、絞って出せなければ Workers 全体の Editor にする。どちらにも、`kounoco.net` だけの Workers Routes の書き込みと、マイグレーションを流すための D1 の編集を付ける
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
- 送信数の上限 (コードの `EMAIL_DAILY_LIMIT`・`EMAIL_MONTHLY_LIMIT` と、知らせの `EMAIL_NOTICE_DAILY_LIMIT`・`EMAIL_NOTICE_MONTHLY_LIMIT`) は秘密ではないので、`wrangler.jsonc` に書く。Resend の無料の枠 (1 日 100 通、1 か月 3,000 通。UTC の日付で区切る) は 1 つのチームで分け合うので、2 つの環境の、コードと知らせの合計をそれより小さくする (`tools/deploy/config.test.ts` で確かめる)。同じチームでほかのアプリも送るなら、その分も引く
- パスキーを使える場所 (`PASSKEY_RP_ID`・`PASSKEY_ORIGINS`) も `wrangler.jsonc` に書く。後から変えると、すべてのパスキーが使えなくなる

## 手元で動かす

- `npm run dev:worker` は、手元の D1 にマイグレーションを流してから始まる。秘密の値は要らない。`wrangler.jsonc` のいちばん上の `vars` に、手元だけの架空の値がある
- 画面は、別の画面で `npm run dev:web` を動かして開く。API は `dev:worker` につなぐ。Service Worker は build した画面でだけ動くので、オフラインは `npm run build` の後に `dev:worker` のほうを開いて確かめる
- メールは外に送らない。別の画面で `npm run dev:mail` を動かしておくと、届いたコードがそこに出る。`http://127.0.0.1:8791/emails?to=<アドレス>` でも読める
- 手元で使えるアドレスは `user@example.com`
- 画面のテスト (Playwright) は、両方を自分で動かす。コードは `e2e/support/email.ts` の `readEmailCode` で読む
