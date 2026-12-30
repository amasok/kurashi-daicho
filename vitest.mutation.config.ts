import { defineConfig } from 'vitest/config';

// ミューテーションテスト (stryker.config.json) だけが使う。Workers を起動しない、domain のテストだけを回す
export default defineConfig({
  test: {
    name: 'domain',
    // 重いテストがあるので、壊すファイルに関係するテストだけに絞れる。コンマで区切った glob
    include: (process.env.MUTATION_TESTS ?? 'packages/domain/src/**/*.test.ts').split(','),
    setupFiles: ['tools/property/fixed.ts'],
    testTimeout: 20_000,
  },
});
