# 自分で動かす

くらし台帳を、自分の Cloudflare と GitHub のアカウントで動かす手順。上から順に進める。Cloudflare と GitHub のアカウントがあり、コマンドを打てる人に向けて書く。

例では、ドメインを `example.com`、本番を `kurashi.example.com`、開発環境を `kurashi-dev.example.com` とする。自分のものに読み替える。

**確かめたこと**: 名前を例のものに替えた写しで、どちらのメールの送り方でも、検査・build・設定の作成・出す予行 (`wrangler deploy --dry-run`) が通ること (2027-01-01)。公開中のアプリは、Resend で動いている。

**確かめていないこと**: Cloudflare Email Sending で、本物のメールを送ること。まっさらなアカウントで、この手順を最後まで通すこと。Cloudflare・GitHub・Resend の画面の名前と料金は、変わることがある。

## 1. 始める前に

### 要るもの

- **Cloudflare に置いた自分のドメイン**。ネームサーバーを Cloudflare に向け、状態が Active になっていること
- **Cloudflare の支払い方法** (カードか PayPal)。R2 (写真や PDF の置き場所) は、無料の枠だけで使うときも[申し込みの手続き](https://developers.cloudflare.com/r2/get-started/)が要り、Cloudflare の申し込みには[支払い方法の登録](https://developers.cloudflare.com/billing/get-started/create-billing-profile/)が要る
- **GitHub のアカウント**。fork は公開のままにする。標準の実行環境が無料で、承認を必須にする設定も使えるため
- **手元の道具**: Git、`.node-version` の版の Node.js、`openssl`
- **秘密の値を控える場所**。パスワード管理アプリなど、自分だけが読める所
- Resend で送るなら、[Resend](https://resend.com) のアカウント

### かかるお金

| もの | 料金 |
|---|---|
| ドメイン | 1 年ごとの登録料 (種類による) |
| Cloudflare の Workers・D1 | 無料プランの枠の中なら 0 円。枠を超えると止まり、請求はない |
| Cloudflare の R2 | 無料の枠の中なら 0 円。**超えると、止まらずに請求される** |
| GitHub Actions | 公開リポジトリの標準の実行環境は 0 円 |
| メール | 次の表 |

アプリの 1 日の上限は、**開発環境と本番の 2 つを、1 つの Cloudflare アカウントの無料プランで使う**前提で、合計が無料の枠に収まるように決めてある。同じアカウントでほかのアプリも動かしていると、枠を分け合うので、収まらないことがある。上限を上げる前に [cost.md](cost.md) を読む。

### メールの送り方を選ぶ

ログインのコードと、鍵の変更などの知らせに使う。

| | Resend (はじめの設定) | Cloudflare Email Sending |
|---|---|---|
| 無料で送れる相手 | だれでも | **Cloudflare で確認を済ませたアドレスだけ** (200 件まで) |
| 無料の数 | 1 日 100 通・月 3,000 通 | 確認を済ませたアドレスへは、1 日と 1 か月の数に入らない |
| だれにでも送るには | そのまま送れる | Workers Paid。月 5 ドルから。月 3,000 通まで込みで、その先は 1,000 通ごとに 0.35 ドル。1 日の上限は、新しいアカウントでは低めに始まる |
| 要るもの | Resend のアカウントと API キー | Cloudflare だけ。API キーは要らない |
| 使う人を足すとき | アプリで足すだけ | 無料プランでは、先に本人が確認のメールを開く |
| 同じ知らせの重なり | 送り直しても 1 通になる印を付ける | 印がない。送れたのに記録できなかったときは、2 通届くことがある |
| 状態 | 公開中のアプリで使っている | Cloudflare がベータとして出している。このアプリでは、本物で試していない |

迷ったら Resend にする。出典は、Cloudflare の[料金](https://developers.cloudflare.com/email-service/platform/pricing/)と[制限](https://developers.cloudflare.com/email-service/platform/limits/) (2027-01-01 に確かめた)。

Workers Paid にすると、Workers と D1 なども、枠を超えたときに止まらず請求されるようになる。このアプリの「超えたら止まる」という守りは、無料プランを前提にしている。

### 公開先の名前を決める

> **公開先の名前は、使い始めた後に変えられない。** パスキーは、作ったときの名前 (`PASSKEY_RP_ID`) に結び付く。変えると、全員のパスキーが使えなくなる。端末に置いた鍵と、まだ送っていない変更も、前の名前に残る。長く持ち続けるドメインで決める。

- 本番と開発環境に、**同じドメインのすぐ下の、別の名前**を付ける (`kurashi.example.com` と `kurashi-dev.example.com`)。`example.com` そのものは使わない
- 開発環境を、本番の下 (`dev.kurashi.example.com`) に置かない。開発環境のページから、本番のパスキーを使えてしまう
- どちらの名前にも、DNS のレコードがないことを確かめる
- 説明書や画像を URL から取ってくる機能は、自分のドメイン (`example.com`) とその下からは取ってこない

## 2. fork して、手元に置く

1. GitHub で、このリポジトリを fork する
2. fork の「Actions」のタブを開き、ワークフローを有効にする。fork では、はじめは動かない
3. 手元に写す。`<自分>` は GitHub のアカウント名

   ```sh
   git clone https://github.com/<自分>/kurashi-daicho.git
   cd kurashi-daicho
   git remote add upstream https://github.com/amasok/kurashi-daicho.git
   npm ci
   git switch -c self-host
   ```

この後のコマンドは、断りがなければ、リポジトリのルートで動かす。

## 3. Cloudflare に置き場所を作る

1. アカウントの名前を見る。メールアドレスが入っていたら、替えておく。fork の Actions のログは、だれでも読めるため
2. ダッシュボードの「Storage & databases」→「R2」で、R2 を申し込む。続けて、請求の知らせ (Budget alert) を最小の額で付ける
3. 手元からログインする

   ```sh
   npx wrangler login
   npx wrangler whoami
   ```

   `whoami` にアカウントが 2 つ以上出たら、使うほうを決め、`d1 create` より前に `export CLOUDFLARE_ACCOUNT_ID=<その ID>` を動かす。5 と 6 のコマンドも、同じ端末で動かす。決めておかないと、別のアカウントに作ってしまったり、途中で止まったりする。

4. D1 と R2 を、環境ごとに作る

   ```sh
   npx wrangler d1 create kurashi-daicho-dev
   npx wrangler d1 create kurashi-daicho
   npx wrangler r2 bucket create kurashi-daicho-dev
   npx wrangler r2 bucket create kurashi-daicho
   ```

5. `whoami` に出るアカウントの ID と、`d1 create` に出る 2 つの `database_id` を控える。**どれも、リポジトリのファイルには書かない** (`database_id` を書くと、テストが落ちる)。8 で GitHub に置く

Worker・D1・R2 の名前は、自分のアカウントの中だけのものなので、このまま使える。R2 に足してはいけない設定と、ゾーンで切っておく機能 (Email Obfuscation など) と「Always Use HTTPS」は、[release.md](release.md) の「はじめの設定」の Cloudflare の所にある。ここで済ませておく。ゾーンの設定は、同じドメインのほかのサイトにも効くので、あれば先に影響を確かめる。Workers をはじめて使うアカウントなら、ダッシュボードの「Workers & Pages」も一度開いておく。

## 4. メールを送れるようにする

選んだほうだけを行う。

### Resend

1. Resend の「Domains」で、送る元のドメインを足し、出てきた DNS のレコードを Cloudflare に足す。状態が Verified になるまで待つ
2. 「API Keys」で、権限を「Sending access」だけにしたキーを、開発環境と本番に 1 つずつ作る。次の 5 で使う

### Cloudflare Email Sending

1. ダッシュボードの「Compute」→「Email Service」→「Email Sending」の「Onboard Domain」で、送る元のドメインを選ぶ。DNS のレコードは Cloudflare が足す。DMARC のレコードがなければ、`p=reject` のものも足される。**同じドメインで、ほかのサービスからもメールを送っているなら**、先に [Domain configuration](https://developers.cloudflare.com/email-service/configuration/domains/) の DMARC の説明を読む
2. 無料プランなら、「Email Routing」→「Destination Addresses」で、**自分のアドレス**を足し、届いたメールの「Verify email address」を押す。これをしないと、はじめのログインのコードが届かない。Email Routing のほうの「Onboard Domain」は要らない。押すと、ドメインに受信のための MX レコードが足される

無料プランで、確認していないアドレスに送ろうとすると、コードも知らせも届かない。アプリの画面には、許可の有無が分からないように、送れたときと同じ文が出る。Worker のログには `mail_failed` とだけ残る。

## 5. 秘密の値を置く

中身と作り方は [release.md](release.md) の「Worker の秘密の値」。ここでは、置く順番だけを書く。

1. `openssl rand -base64 32` を、環境ごとに 3 回動かし、`EMAIL_LOOKUP_KEY`・`EMAIL_CODE_KEY`・`EMAIL_ENCRYPTION_KEYS` の鍵にする。6 つとも別の値にする。`EMAIL_ENCRYPTION_KEYS` だけは、先頭に `1:` を付ける

   > **この 3 つの鍵は、置く前に控える。** Cloudflare に置いた後は読み出せない。なくすと作り直せず、メールアドレスを読めなくなり、登録した人がログインできなくなる。

2. 開発環境の値を置く。1 つずつ聞かれるので、貼り付ける。はじめに、Worker がないので作るかを聞かれたら `y` と答える

   ```sh
   cd apps/worker
   for name in EMAIL_LOOKUP_KEY EMAIL_CODE_KEY EMAIL_ENCRYPTION_KEYS EMAIL_RECIPIENT_ALLOWLIST EMAIL_SENDER; do
     npx wrangler secret put "$name" --env development
   done
   cd ../..
   ```

   - `EMAIL_RECIPIENT_ALLOWLIST` は、**自分のアドレス 1 つだけ**。ここにある人が運営者になり、ほかの人を足せる
   - `EMAIL_SENDER` は、4 で用意したドメインのアドレス (`no-reply@example.com` など)。Cloudflare で送るなら、名前を付けず、アドレスだけを書く

3. Resend で送るなら、API キーも置く。Cloudflare で送るなら、飛ばす

   ```sh
   (cd apps/worker && npx wrangler secret put RESEND_API_KEY --env development)
   ```

4. 通知の鍵を作る。秘密鍵は画面に出ずに置かれ、公開鍵だけが出る。公開鍵は 6 で使うので控える

   ```sh
   node tools/push-keys/main.ts | npx wrangler secret put VAPID_PRIVATE_KEY --config apps/worker/wrangler.jsonc --env development
   ```

5. 2〜4 を、`development` を `production` に替えて、もう一度行う。3 つの鍵と API キーは、本番用に作った別の値を使う

`npx wrangler secret list --env development` (`apps/worker` で) で、名前だけを確かめられる。

## 6. 設定を自分のものに替える

| ファイル | 替える所 |
|---|---|
| `apps/worker/wrangler.jsonc` | `env` の `development` と `production` の両方で、`routes` の `pattern`、`PASSKEY_RP_ID`、`PASSKEY_ORIGINS` (`https://` から書く)、`VAPID_PUBLIC_KEY` (5 で出た、その環境の公開鍵) |
| `.github/workflows/release.yml` | `host=` の 2 か所 |
| `tools/deploy/config.test.ts` | 「パスキーは〜だけで使え」のテストの、2 つの名前。替えないと CI が落ちる |
| `apps/web/about/index.html` | GitHub へのリンク 2 つを、自分の fork に (下の「ライセンス」)。「使ってみるには」の節 (試験中・料金・使える場所) も、公開中のアプリのことなので、自分に合わせる。2 つのボタンと「招待した人だけが使えます」の文は残す。`e2e/about.spec.ts` が確かめているので、変えるならテストも直す |

上の 3 つのファイルの名前は、まとめて替えられる。

```sh
perl -pi -e 's/\bkounoco\.net\b/example.com/g' apps/worker/wrangler.jsonc .github/workflows/release.yml tools/deploy/config.test.ts
git grep -n kounoco
```

後のほうに残るのは、README と `docs/` の説明だけになる。`VAPID_PUBLIC_KEY` は、忘れても CI では分からず、期限の通知が届かない。手で必ず替える。

### Cloudflare でメールを送るとき

Resend なら、この節は飛ばす。

1. `apps/worker/wrangler.jsonc` の `env` の `development` と `production` の両方で、次の 3 つを行う
   - `EMAIL_PROVIDER` を `"cloudflare"` にする
   - `secrets` の `required` から `"RESEND_API_KEY"` を消す。残すと、鍵がないとしてデプロイが失敗する
   - `"secrets"` と同じ並びに、次の行を足す

     ```jsonc
     "send_email": [{ "name": "EMAIL" }],
     ```

2. `tools/deploy/config.test.ts` の「メールは〜で送り」のテストの、2 つの `'resend'` を `'cloudflare'` にする

`EMAIL_PROVIDER` は `resend` か `cloudflare`。書かなければ Resend になり、ほかの値ではログインの API が動かない。

### 確かめる

```sh
npm run format   # 名前の長さで、改行の位置が変わることがある
npm run typecheck && npm run lint && npm run build
npx vitest run tools/deploy
(cd apps/worker && npx wrangler deploy --dry-run --env production)
```

最後のものは、何も出さずに、送る中身だけを作る。**`--dry-run` を付けずに、手元から出さない**。デプロイは GitHub Actions だけが行う。

## 7. GitHub の守りを作る

[release.md](release.md) の「はじめの設定」の GitHub の 1・2・4・5 を、自分の fork で、この順に行う。Environment (`development` と `production`)、`v*` のタグと `main` の守りなど。3 の秘密の値は次の「8. デプロイの鍵を渡す」で、6 の `DEPLOY_ENABLED` は「9. はじめてのデプロイ」で行う。**先に `DEPLOY_ENABLED` を入れない。** 守りのない Environment ができてしまう。

その前に、fork に上流の `v*` のタグが写っていないかを見る。あれば消す。残っていると、同じ名前のタグで出せない。

```sh
git ls-remote --tags origin
git push origin --delete v0.11.0   # 出てきたものを 1 つずつ
git tag -d v0.11.0                 # 手元にもあれば
```

## 8. デプロイの鍵を渡す

1. Cloudflare の「Account API tokens」で、トークンを環境ごとに 1 つずつ作る。権限は次の 3 つ。アカウントとゾーンは、使うものだけに絞る

   | 範囲 | 権限 |
   |---|---|
   | アカウント | Workers Scripts の編集 |
   | アカウント | D1 の編集 |
   | 使うドメインのゾーン | Workers Routes の編集 |

   D1 の権限は、同じアカウントのほかのデータベースにも及ぶ。後から絞る話は [release.md](release.md) の「はじめの設定」

2. GitHub の「Settings」→「Environments」で、`development` と `production` のそれぞれに、秘密の値を置く。リポジトリ全体の秘密の値にはしない

   | 名前 | 値 |
   |---|---|
   | `CLOUDFLARE_API_TOKEN` | その環境のトークン |
   | `CLOUDFLARE_ACCOUNT_ID` | アカウントの ID (2 つとも同じ) |
   | `D1_DATABASE_ID` | その環境の D1 の `database_id` |

## 9. はじめてのデプロイ

1. 6 の変更をコミットして、fork に送る

   ```sh
   git add apps/worker/wrangler.jsonc .github/workflows/release.yml tools/deploy/config.test.ts apps/web/about/index.html
   git commit -m "Use my own domain"
   git push -u origin self-host
   ```

2. PR を作る。**送り先 (base) は、自分の fork の `main`** にする。はじめは上流のリポジトリが選ばれている。CI が通ったら、マージする
3. `main` の「Release」の実行が終わるのを待つ。ここでは、確かめだけをして、デプロイは飛ばされる
4. GitHub の「Settings」→「Secrets and variables」→「Actions」の「Variables」で、`DEPLOY_ENABLED` を `true` にする
5. 3 の実行を開き、「Re-run all jobs」を押す。開発環境に出る
6. `https://kurashi-dev.example.com` を開く。黄色の「くらし台帳（開発）」が出れば、次の「はじめてのログイン」をして、試しに 1 つ入れる。開発環境には、架空のものだけを入れる
7. 本番に出す。`apps/web/src/app/release-notes.ts` のいちばん上にある、`date` が `null` でない版の番号でタグを付ける

   ```sh
   git switch main && git pull
   npm run --silent release:notes v0.11.0   # その版の文が出れば使える
   git tag v0.11.0
   git push origin v0.11.0
   ```

8. GitHub の Actions に、承認を待つ実行が出る。自分で承認すると、`https://kurashi.example.com` に出る

うまくいかないとき:

- **独自ドメインを付けられない、と出る**: ダッシュボードで、その Worker の「Settings」→「Domains & Routes」→「Add」→「Custom Domain」に名前を足し、失敗したジョブをやり直す
- **「出した版が〜で動いていません」と出る**: はじめは、証明書ができるまで時間がかかることがある。URL の `/api/health` が開けるようになったら、失敗したジョブをやり直す
- **起動の時間の上限を超えた、と出る**: 4 回まで自動でやり直す。それでもだめなら、少し待ってジョブをやり直す
- **Cron の数を超えた、と出る**: 無料プランでは、アカウント全体で 5 個まで。このアプリは、環境ごとに 1 個使う

## 10. はじめてのログイン

1. 本番を開き、`EMAIL_RECIPIENT_ALLOWLIST` に入れた自分のアドレスを入れる。届いた 6 桁のコードを入れて進む
2. 出てきた**復旧キー**を、紙などに控える

   > **パスキーと復旧キーを両方なくすと、新しい端末では中身を開けない。** サーバーを動かしている自分でも、ほかの人の分も、戻せない。

3. 続けてパスキーを作る。設定に「使える人」があれば、運営者として入れている

コードが届かないときは、迷惑メールのフォルダ、アドレスが `EMAIL_RECIPIENT_ALLOWLIST` と同じか、`EMAIL_SENDER` のドメインの確認、Cloudflare の無料プランなら宛先の確認の順に見る。コードの申し込みは、1 つのアドレスに 10 分で 3 通まで。

## 11. 家族を足す

1. **Cloudflare の無料プランで送っているなら、先に** 4 の「Destination Addresses」に相手のアドレスを足し、本人に確認のメールを開いてもらう。Resend なら要らない
2. アプリの設定の「使える人」で、相手のアドレスを足す。本番は、自分を入れて 8 人まで
3. 「送る文をコピー」で写した文を、本人に送る。足しただけでは、メールは届かない
4. 分け合うには、設定で共有の保管庫を作り、「人を招く」でリンクか QR を渡す

- **メールアドレスを変えるとき**も、無料プランの Cloudflare では、先に新しいアドレスの確認が要る。前のアドレスの確認は、変えた知らせが届くまで残す。運営者が自分のアドレスを変える順番は [release.md](release.md) の「使える人」
- **待機リスト** (`/waitlist`) は、だれでも申し込める。無料プランの Cloudflare では、許した人にも、確認が済むまで「使えるようになりました」の知らせが届かない。要らなければ、`wrangler.jsonc` の `WAITLIST_ENABLED` を `"false"` にし、`tools/deploy/config.test.ts` の「待機リストは」のテストの値も合わせる

## 12. 更新を取り込む

1. 取り込む前に、上流の[「新しくなったこと」](../apps/web/src/app/release-notes.ts)を読む。各自が「全部書き出す」で控えを取っておくと安心できる
2. 上流の変更を、ブランチに取り込む。`--no-tags` を付けないと、上流のタグと、自分のタグがぶつかる

   ```sh
   git switch main && git pull
   git switch -c update
   git fetch --no-tags upstream
   git merge upstream/main
   ```

3. 6 で替えたファイルがぶつかったら、**自分の名前・公開鍵・メールの送り方を残し**、ほかは上流に合わせる。`git grep -n kounoco` と、6 の「確かめる」を、もう一度行う
4. 自分の fork の `main` に PR でマージする。開発環境に出るので、動くことを見てから、9 の 7 と同じようにタグを付けて、本番に出す

- タグには、まだ使っていない版を使う。自分の直しだけを出すときは、`release-notes.ts` に自分の版を足す
- データベースの形の変更は、デプロイのときに自動で流れる。流した後に前の版に戻すときは、先に [release.md](release.md) の「決まり」の「戻すとき」を読む

## 13. やめるとき

**消す前に、全員が書き出す。** サーバーにあるものは暗号化されていて、運営者がまとめて読める形で取り出すことはできない。

1. 使っている人それぞれに、アプリの設定の「全部書き出す」で ZIP を作ってもらう。中は、表計算で開ける一覧と、写真や PDF。**ZIP は暗号化されていない**ので、置き場所に気を付ける。これをアプリに読み戻す機能は、まだない
2. ZIP を開いて、中身があることを確かめる
3. GitHub の変数 `DEPLOY_ENABLED` を `false` にする
4. Cloudflare で、Worker、R2 のバケット (先に中身を空にする)、D1 の順に、環境ごとに消す。**消したら戻せない**
5. Cloudflare の API トークン、Resend の API キーとドメイン (または Email Sending の設定)、メールのための DNS のレコードを消す。R2 をほかで使っていなければ、申し込みも取り消す

## ライセンス

[AGPL-3.0](../LICENSE)。直したものを、家族や知り合いを含む、ほかの人にネットワーク越しに使わせるときは、**動いているもののコードを、使う人が手に入れられるようにする**。公開の fork から出し、紹介のページ (`/about/`) のリンクを fork に向けておけば、使う人がたどれる。著作権とライセンスの表示は残す。
