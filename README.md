# くらし台帳

家にある製品の説明書・保証書・保証期限を、端末どうしの暗号化 (E2EE) で保存し、選んだ人と共有するアプリ。

AI のエージェントに「これ買ったから登録しといて」と頼むと、MCP を通して説明書の PDF を取得し、登録できるようにする。

**使えるのは、運営者が足した人だけです。** だれでも登録できる形にはしていません。

- 設計: [docs/design.md](docs/design.md)
- 公開先: https://kurashi.kounoco.net

## 動かし方

Node.js は `.node-version` の版を使う。

```sh
npm ci
npm run build        # 画面を apps/web/dist に作る
npm run dev:worker   # http://localhost:8787 (本番と同じ配り方。画面は build したもの)
npm run dev:mail     # ログインのコードを受け取る (メールの代わり。外には送らない)
npm run dev:web      # http://localhost:5173 (画面を直しながら見る。API は dev:worker に渡す)
```

`dev:web` では Service Worker を動かさない。オフラインや更新を見るときは、`build` してから `dev:worker` で開く。

## テスト

```sh
npm run format:check   # 整形。直すときは npm run format
npm run typecheck      # 型
npm run lint           # ESLint と、依存の向き
npm test               # 単体・結合 (サーバーは Workers の実行環境で動く)
npx playwright install chromium   # はじめの 1 回だけ
npm run test:e2e       # 画面 (オフラインでの起動、更新、ヘッダ)
npm run test:speed     # 速さ (ほかのテストと並べずに測る)
npx playwright install chromium webkit firefox   # 次を流す前に、はじめの 1 回だけ
npm run test:room      # PDF を描く部屋と、共有の保管庫の鍵 (3 つのブラウザ。中で build する)
```

名前・色・アイコンは、本番と開発で分けてある (`apps/web/public/production/` と `development/`)。`DEPLOY_ENVIRONMENT=production` を渡して build したときだけ本番の見た目になる。アイコンは、それぞれの `icon.svg` を直し、`npm run icons` で PNG を作り直す。

出し方は [docs/release.md](docs/release.md)。

## ライセンス

MIT
