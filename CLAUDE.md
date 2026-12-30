# 決まり

## 公開リポジトリなので、個人に関わる情報を出さない

- コード・文書・テストのデータ・画像・コミット・PR・Issue のどれにも、個人に関わる情報を入れない。例外は、コミットの作者のメールアドレスだけ
- 入れないものの例: 本名、家族のこと、住所、持っている製品や購入の記録、手元の絶対パス、アカウント ID、非公開のリポジトリの名前、AI のセッションの URL
- 例やテストのデータには、架空の名前と製品を使う
- 秘密の値と接続先の ID は、環境変数かコミットしないファイルで渡す
- push の前に、差分に上のものがないことを確かめる

## 設計

- 方針は `docs/design.md`。変えるときは、コードと同じ PR で直す

## よく使うコマンド

- 確かめる: `npm run format:check && npm run typecheck && npm run lint && npm run build && npm test`
- 画面のテスト: `npm run test:e2e` (中で build する)。速さだけは、ほかと並べずに `npm run test:speed` で測る
- PDF を描く部屋の形の試し: `npm run test:room` (Chromium・WebKit・Firefox。build はしない)
- 1 つだけ: `npx vitest run --project worker`、`npx playwright test e2e/offline.spec.ts`
- テストの書き方と、時間のかかる確かめ (`npm run test:deep`・`test:mutation`): `docs/testing.md`
- 依存の向き: `npm run lint:deps`。規則は `.dependency-cruiser.mjs`、違反の見本は `tools/boundaries/`
- デプロイは CI だけが行う。手元から `wrangler deploy` をしない。手順は `docs/release.md`
