# コードの構成

TypeScript の 1 つのリポジトリ (npm workspaces) に、画面とサーバーを置く。DDD の考え方で業務のまとまり (コンテキスト) ごとに分け、機能を足すときに触る場所が 1 か所にまとまるようにする。

## コンテキスト

| 名前 | 受け持つもの | 主な言葉 | 段階 |
|---|---|---|---|
| `identity` | だれか。登録・ログインと、本人の鍵 | アカウント、メールアドレス、コード、パスキー、復旧キー、アカウントの鍵、端末 | 2 |
| `vault` | だれがどの保管庫を開けるか | 保管庫、保管庫の鍵、包み | 2 |
| `library` | 保管庫の中身 | 製品 (`Product`。車・家・契約・人も同じ形)、書類、保証、期限、お金 | 3、6 |
| `agent` | 外部のエージェント | トークン、許可 | 4 |
| `household` | 共有の保管庫と、そこに入る人 | 共有の保管庫、オーナー (`manager`)、メンバー、権限、招待、相手の控え | 5 |
| `reminder` | 期限の通知 | 知らせる日、通知の宛先 | 7 |
| `rates` | 1 日 1 回のドル円 | レート、出典 | 資産の A-9 |

フォルダは、その段階で要るものだけを作る。

### 保管庫にまとめる

記録は、必ず 1 つの**保管庫**に入る。自分だけのものは「自分だけの保管庫」、ほかの人と使うものは「共有の保管庫」に入れる。1 人が、いくつもの共有の保管庫に入れる。暗号化と MCP の許可は保管庫を単位にし、個人用と共有用で仕組みを分けない。容量だけは、ファイルを入れた人ごとに数える。そのため、書類には入れた人を記録する。

## フォルダ

```
apps/
  web/                      画面 (React の PWA)
    src/
      contexts/<名前>/
        application/        端末のユースケース (登録する、鍵を開く)
        infrastructure/     WebAuthn・IndexedDB・送信待ち・API の呼び出し
        ui/                 画面の部品
      shared/               どのコンテキストも同じ形で使う、画面の部品。業務の言葉を知らない
      app/                  起動、組み立て、画面の切り替え、Service Worker
  worker/                   サーバー (Cloudflare Workers)
    src/
      contexts/<名前>/
        application/        サーバーのユースケースと、ポート (interface)
        infrastructure/     D1・R2・メール送信の実装
        http/               ルートと入力の検証
      shared/               D1 の文を使い回す部品。業務の言葉を知らない
      app/                  起動、組み立て、共通のミドルウェア
    migrations/             D1 のマイグレーション
packages/
  domain/src/<名前>/        業務のルール。端末とサーバーで共有する
  crypto/src/               暗号の部品。端末とサーバーで共有する
  contract/src/<名前>/      API の入出力の形 (zod)
  contract/src/routes/      API の道とメソッドの表。画面とサーバーの両方が使う
tools/                      手元と CI で使う道具 (メールの受け皿、デプロイの設定、lint のテスト)
infra/                      D1 などの Terraform
docs/
```

## 依存の向き

```
ui / http ──▶ application ──▶ packages/domain
                   ▲               packages/crypto
                   │ ポートを実装
             infrastructure
```

1. `packages/domain` は何も import しない。React・Cloudflare・DB・WebCrypto を知らない
2. `packages/crypto` は Web 標準の WebCrypto だけを使う。業務の言葉を知らない
3. `application` は、外とのやりとりを自分で定義したポート越しに行う。D1 や IndexedDB を直接呼ばない
4. 実装をポートにつなぐのは `app/` だけ
5. ほかのコンテキストは、その `index.ts` が公開したものだけを使う。中のファイルを直接 import しない
6. `apps/web` と `apps/worker` は互いを import しない。共有は `packages/contract` で行う

この向きは CI の lint が確かめ、破ると落ちる。import は dependency-cruiser (`.dependency-cruiser.mjs`)、グローバル (`indexedDB` や `fetch` など) は ESLint が見る。細かい決まりは次のとおり。

- コンテキストの `index.ts` から出せるのは `application` と `packages/domain` だけ。`infrastructure` は、`app/` が直接 import してつなぐ
- `apps/*/src` の下に置けるのは `app/` と `contexts/<名前>/<層>/` と `shared/` だけ。サーバーの `shared/` は npm のパッケージだけを使い、`infrastructure` と `app/` からだけ使う。画面の `shared/` は React だけを使い、`ui` と `app/` からだけ使う。`src` の外も含め、ほかの場所に置いたファイルは使えない
- 画面の `shared/` に置くのは、変えるときに、使う所を必ず一緒に変えるものだけ。見た目が似ていても、決まりが違うもの (`identity` の見出しは、出たときにそこまで動く) は、コンテキストごとに書く。1 か所だけ変えたくなったら、`shared/` に条件を足さず、そこだけ使うのをやめる
- テストの補助ファイルは `apps/*/test/support/` に置き、同じアプリの `test/` からだけ使う
- R2 の binding と型を使えるのは `apps/worker/src/contexts/library/infrastructure/r2.ts` だけ。どの操作も、D1 で回数を増やしたときに返る許可を渡す ([cost.md](cost.md))
- 通知を受けた Service Worker が文を作る所 (`apps/web/src/app/push/`) は、端末の DB を読むだけにする。使えるのは、計算と、暗号を開く部品と、行を読む部品 (`device-rows.ts`・`library-rows.ts`) だけで、書く実装に届く import と、DB に書く呼び出しを lint が断る ([stage-8.md](stage-8.md) の「Service Worker が鍵を触る危険」)
- `import()` の行き先は文字列で書く。`import.meta` は `import.meta.env` だけを使う。lint から行き先が見えないため

### ほかのコンテキストの鍵で書くとき

エージェントのトークンを作るには、`identity` が開いたアカウントの鍵で `vault` の鍵を取り出し、トークンで包む。画面では、`identity` が「鍵を開いた後にすること」をポートにし、`app/` が `agent` をつなぐ (`apps/web/src/app/compose.ts`)。サーバーでは、`identity` の `changeKeys` が証しの確かめと知らせを、`vault` が包みを、`agent` がトークンを受け持ち、`app/` が 1 つの `batch` にまとめる (`apps/worker/src/app/dependencies/`)。

共有の保管庫を作る・招く・申し込む・認めるときの画面も同じ形で、`identity` が開いた AK を `app/` が `household` に渡し、`household` が返した、保管庫ごとの鍵を `identity` が端末に置く。設定の「保管庫」の一覧と、保管庫に入っているものは、`household` と `library` の両方を見せるので、`app/vaults.tsx` に置く。

エージェントが製品を読むとき (`/mcp`) は、鍵を開いて選ぶ処理を `agent` が、製品を読む文を `library` が受け持つ。「いま読んでよいか」の条件は `agent` が SQL で作り、`app/` が `library` の `productReader` に渡す。確かめた後に止められたトークンでは、読む文が 0 行になる。製品を足す・直す・消すときも、画面からの書き込みと同じ文を使い、「いま書いてよいか」(することごとの許可) とその日の回数の条件を `app/` が `library` の `productAdder` と `productEditor` に渡す。説明書の URL を確かめるときも、外に取りに行く `library` の `manualSource` を、`app/` が `agent` のポートに渡す。人やエージェントが渡した URL に `fetch` するのは `library/infrastructure/outside.ts` だけで、行き先の確かめもここに置く。説明書 (`manual-source.ts`) と、公式サイトのページと画像 (`site-source.ts`) は、これを使う。lint が、サーバーのほかの所の `fetch` を断る (例外は、決まった宛先に送る `mailer.ts` と、決まったホストにだけ通知を送る `reminder/infrastructure/push-sender.ts` と、決まった 1 つの URL を読む `rates/infrastructure/ecb.ts`)。要求の形は `packages/contract/src/mcp`、JSON-RPC の決まりは `agent/http` に置く。 共有の保管庫では、「いま使ってよいか」の条件 (オーナーの許し、人ごとの許し、いまのメンバーか) を `household` が、保管庫の設定の条件を `vault` が作り、`app/` が `agent` のセッションと製品の文に差し込む。画面で共有の保管庫を選んでつなぐときは、`household` が開いた鍵を `app/` が `agent` に貸し、`agent` が包んだ後に消す。

### 文を使い回す

`/mcp` の 1 回で流す文は 20 前後、合わせて 50 KB ほどあり、要求のたびに組み立てると、無料の枠の 10 ミリ秒のうち 2 ミリ秒ほどを使う。文が変わるのは、共有の保管庫か、資産の範囲、すること (足す・直す・消す) のような「形」が違うときだけなので、形ごとに 1 度だけ組み立てて使い回す (`apps/worker/src/shared/statements.ts` の `reusable`)。

- 文は許可の条件そのものなので、覚えるのは、文字列と、値を取り出す順番だけにする。要求の値、設定の上限、D1 の binding は覚えない
- 組み立てる関数には、値の代わりに枠 (`Slots`) を渡す。値と型が違うので、値を渡すと型で止まる。それでも枠でない値が文に残ったら、使わずに例外にする。いつも同じ値 (`'attached'` や件数の上限) も、値として渡す
- 文を変えるもの (`if` で分けるもの) は、必ず形 (`shape`) から決める。`reusable` は、要求の値が見えない所 (読み込んだときに 1 度だけ動く所) で呼び、要求ごとのものは後から渡す
- 覚える形は、1 か所につき 32 まで。超えたら古いものから忘れる。ID の並びのように長さの変わるものは、1 つの JSON の値にして、形を増やさない
- 使い回すのは、`/mcp` の毎回通る文と、製品とリマインダーを読み書きする文だけ。画面からの要求と、まれな文は、同じ条件に `inPlace` で値を入れて、そのつど組み立てる
- 送る文と値は、形のすべての組み合わせについて `apps/worker/test/statements.test.ts` が控えと比べる。控えは要約で、許可の条件だけは文のまま残してある。文を変えたら、コードと控えの差分を読んでから書き直す
- よく使う形は、起動のときの予行 (`app/warm-up.ts`) で先に作る

手元の workerd で、直す前と後を交互に測った 1 回の CPU 時間 (150 回の平均を 2 度。D1 は除く)。`find_products` は 3.7 から 1.5、`update_product` は 4.2 から 1.3、`update_prices` は 4.5 から 1.4、`record_trade` は 5.3 から 2.0 ミリ秒になった。ほかの作業で混んでいたので、比べるためだけの数。起動の予行は、手元の Node.js で 122 から 128 ミリ秒に延びた。開発環境では、まだ測っていない。

### 道具の表

道具の名前・すること (読む・書く・消す)・要る許可・資産との関わり・起動のときの予行の引数は、`contexts/agent/http/tool-table.ts` の 1 つの表に置く。一覧に並ぶ順も、この表で決まる。

- 説明と処理は `tools.ts` に、表と同じ名前で書く。どちらかに書き忘れると、型エラーになる
- 予行 (`app/rehearse-mcp.ts`・`app/warm-up.ts`) は、表から作る。予行しない道具には、引数の代わりに、そのわけ (`skipped`) を書く。予行が狙った所まで通ることは、`mcp-tool-table.test.ts` が道具ごとに確かめる
- テストの一覧も、表から作る (`test/support/tools.ts`)。許可を書き間違えると、ほかのテストでは気づけないので、`mcp-tool-table.test.ts` だけは、手で書いた見本と比べる
- `list_vaults`・`get_product`・`delete_product`・`update_reminder`・`complete_reminder` は、足したときから予行に入っておらず、わけも残っていなかった。手元の Node.js で測ると、入れても起動の予行は 112 ミリ秒のまま (差は 1 ミリ秒ほどで、測るたびの揺れより小さい) なので、いまはすべての道具を通す

### 起動の CPU 時間

Cloudflare は、出すときに起動の CPU 時間を測り、1 秒を超えると断る ([release.md](release.md))。一方、起動から減らした仕事が 1 回目の要求に移ると、無料の枠の 10 ミリ秒を超えやすくなる。減らすときは、起動と、起動し直した直後の 1 回目の要求の両方を、前後を交互に測って比べる。

予行で開く架空の製品を、100 個から 30 個に減らした。手元の workerd で、要求を受けるスレッドの CPU 時間を測った中央値 (ミリ秒。起動は 12 回、ほかは 24 回ずつ。起動には、空の Worker でもかかる 19 ほどが入る。D1 の中の時間は入らず、通信の分は入る。保管庫の記録は、どれも小さいものが 45 個で、1 回に 40 個まで開く。`add_product` だけは 12 個):

| | 100 個 | 30 個 |
|---|---|---|
| 起動 | 202 | 187 |
| 起動 (裏で最適化するスレッドも含む) | 273 | 251 |
| `find_products` の 1 回目 | 8.9 | 8.6 |
| `add_product` の 1 回目 | 12.4 | 11.9 |
| `update_prices` の 1 回目 | 11.7 | 11.5 |
| パスキーのログインの 1 回目 | 11.3 | 10.2 |

測る日や混み具合で 2 割ほど動くので、比べるためだけの数。同じ測り方で試して、入れなかったもの:

- 予行をやめると、起動は 99 になるが、`find_products` の 1 回目が 8.2 から 21.1 になる。1 個だけ開く形でも、10.6 に増える
- WebAuthn のライブラリを、使うときに読み込むと、パスキーのログインの 1 回目が 13.1 から 25.8 になる
- 道具の引数の JSON Schema を、先に作ってファイルに置くと、起動がさらに 9 ほど減る。Worker が 156 KiB 大きくなり、引数の文を変えるたびに作り直すことになるので、効き目に見合わない

Worker の大きさの上限は、`tools/bundle/worker.test.ts` で確かめる。

### 2 つのコンテキストをまとめて書くとき

登録では、`identity` のアカウントと `vault` の保管庫を、両方書くか、両方書かないかにする。このときは、各コンテキストが自分の表への書き込みの文を組み立てて返し、`app/` が 1 つの `batch` で流す (`apps/worker/src/app/registration.ts`)。相手の表は直接触らない。鍵をなくしたときの作り直し (同じファイル) と、切り離したアカウントの片付け (`apps/worker/src/app/cleanup.ts`。`library` の使用量も減らす) も同じ形にする。この形は、同時に書かないと壊れる所だけに使う。

製品を書く文には、セッションと保管庫の条件も入れる。このときは、`identity` と `vault` が自分の表を読む条件 (SQL の式) を組み立て、`app/` が `library` に渡す (`apps/worker/src/app/dependencies/`)。共有の保管庫を開けるかは、`household` の「いまのメンバーか」(`memberOf`) と「書ける人か」(`editorOf`) の条件を、`app/` が `vault` の条件に差し込む。読む条件 (`vaultOpenable`) と書く条件 (`vaultWritable`) は分けてあり、書く文のすべてに両方を入れる ([stage-5.md](stage-5.md) の「条件の組み立て」)。エージェントには、いまは自分だけの保管庫の条件だけを渡す。

共有の保管庫を作る・招く・申し込む・認めるときは、`household` が文をまとめて流す。`identity` の鍵の組と `vault` の保管庫・包みを書く文は、それぞれが組み立て、`app/` が渡す。`batch` のはじめの文で、できるかどうかをすべて確かめて 1 日の重さを数え、続く文は「いま数えたか」だけを条件にする (`household/infrastructure/conditions.ts` の `countOperation`)。できることの表は `packages/domain` の `canInHousehold` の 1 つだけで、サーバーはそれを SQL の条件にして使う。

通知を送る相手は、`reminder` の 1 つの文で選ぶ。`identity` が使える端末 (`LIVE_DEVICES`) を、`vault` と `household` が人の開ける保管庫 (`openableVaults`) を選ぶ問い合わせを組み立て、`app/` が渡す (`apps/worker/src/app/dependencies/reminder.ts`)。逆に、ログアウトや端末を外すときは、`identity` の `batch` に、`reminder` が組み立てた宛先を消す文を入れる。

## E2EE と DDD の折り合い

サーバーは暗号文しか持たないので、「製品名は空にできない」のような中身のルールをサーバーでは確かめられない。確かめる場所を分ける。

| ルール | 確かめる所 |
|---|---|
| 中身 (名前、保証期限の計算、重なった編集のまとめ方など) | `packages/domain`。端末と、鍵が開いている間の MCP で使う |
| 権限、容量、暗号文の形と大きさ、版 | サーバーの `application` |

## 作りすぎない決まり

- エンティティは、守るルールがあるものだけに作る。読むだけの画面には、形を決めた値をそのまま返す
- ポートは、外とのやりとりがあるものだけに作る
- イベントやメッセージの仕組みは、2 つ以上のコンテキストが同じ出来事を必要とするまで入れない

## 機能を足すとき

例: 製品に「修理の記録」を足す。

1. `packages/domain/src/library` にルールを足す
2. `apps/web/src/contexts/library` に、ユースケースと画面を足す
3. サーバーは、暗号文の種類が増えないなら変えない

## 使うもの

| 用途 | 選んだもの |
|---|---|
| 画面 | React、Vite |
| API | Hono |
| 入力の検証 | zod |
| パスキー | SimpleWebAuthn |
| メールの送信 | Resend (HTTP の API を直接呼ぶ) |
| オフライン | Service Worker (vite-plugin-pwa)、IndexedDB |
| D1 の読み書き | Drizzle |
| 単体・結合テスト | Vitest (サーバーは Workers の実行環境で動かす) |
| 画面のテスト | Playwright (仮想のパスキー) |
| デプロイ | Wrangler |
