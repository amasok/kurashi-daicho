# テストの考え方

層ごとに、壊れ方に合った道具で確かめる。何度も踏む所ほど軽く、金額や数がずれる所ほど厚くする。

| 層 | 確かめること | 道具 | 置き場所 |
|---|---|---|---|
| 書き方と依存の向き | 層をまたぐ import、外とのやりとり、R2 の呼び出し、結果を待たない `fc.assert` | ESLint、dependency-cruiser、`tsc` | `eslint.config.js`、`.dependency-cruiser.mjs`、`tools/boundaries/` |
| 業務のルール (`packages/domain`) | 決まりの例と境目。文書 ([assets.md](assets.md) など) の決まりから書く | Vitest | `src/**/*.test.ts` |
| 〃 | いつも成り立つこと: まとめても数と額が変わらない、2 度通しても同じ、どんな記録でも例外を投げない | fast-check | `*-property.test.ts` |
| 端末のユースケース | 2 台の順番と失敗を入れ替えても、直したことが消えない | Vitest、fast-check の `scheduler` | `apps/web/test/` |
| サーバー | 権限、D1 と R2 の読み書き、回数の枠 | Vitest (Workers の実行環境) | `apps/worker/test/` |
| 暗号 (`packages/crypto`) | 決まった見本との一致。端末とサーバーの両方の実行環境 | Vitest | `packages/crypto/src/` |
| 画面 | 登録からオフラインまでの流れ、見やすさ、速さ | Playwright | `e2e/` |
| テストそのもの | コードを壊したら、テストが落ちるか | StrykerJS | `stryker.config.json` |

## 流し方

- PR ごと: `npm test` に、性質のテストも入る。種は固定なので、関係のない PR が、たまたま見つかった不具合で落ちない
- 毎週月曜と手動 (`.github/workflows/deep-tests.yml`): 種を変えて 2 万回ずつ試す `npm run test:deep` と、ミューテーションテスト。PR の必須には入れず、点数の下限も置かない
- 手元で 1 つのファイルを壊す: `npm run test:mutation -- --mutate packages/domain/src/library/trade-fold.ts`。重ければ `MUTATION_TESTS='packages/domain/src/library/trade*.test.ts'` で、使うテストを絞る

`test:deep` が落ちたら、ログの `seed` と `path` を `fc.assert(…, { seed, path })` に書くと、同じ入力で落ちる。`Counterexample` は、いちばん短く縮めた入力。直したら、その入力をふつうの例のテストにして残す。

## 機能を足すとき

1. 文書の決まりから、例と境目のテストを書く。いまのコードの結果を写さない
2. 不具合を直すときは、直す前に落ちるテストを先に書く
3. 数・額・まとめを変えるなら、`*-property.test.ts` に操作か性質を足す。画面とエージェントの操作は `operations-property-support.ts`、読むだけの計算は `crafted-records-property.test.ts` の `READERS` に 1 行足す
4. そこを手で壊し (条件を外す、`<` を `<=` にする)、テストが落ちることを見る。広く変えたら `test:mutation` で確かめる
5. 固定時間の sleep を使わず、出来事を待つ

fast-check は `*-property.test.ts` (`apps/worker` を除く) と、その道具の `*-property-support.ts` だけで使い、`await fc.assert(…)` と書く。`fc.assert` は Promise を返すので、待たないと、落ちるはずのテストが通る。ほかの書き方は lint が断る。

## 取り入れなかったもの

| 道具 | 理由 |
|---|---|
| Jazzer.js (ファジング) | ネイティブの部品と install スクリプトが要る。読み取りは小さな関数なので、fast-check で足りる |
| Pact (契約テスト) | 画面とサーバーが同じリポジトリにあり、`packages/contract` の zod の形を両方が使う |
| Quint (仕様のモデル検査) | モデルとコードを別々に保つことになる。まとめと送信の順番は、本物のコードを `scheduler` で動かして確かめる |
| Lean (証明) | 書ける人と手間が見合わない。数の決まりは、性質のテストとミューテーションで確かめる |
