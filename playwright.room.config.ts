import { defineConfig, devices } from '@playwright/test';

// PDF を描く「部屋」と暗号のテスト。WebKit と Firefox でも流す。
// アプリの build に試しの頁を足したものを、テストごとに小さなサーバーで配る
export default defineConfig({
  testDir: 'e2e',
  testMatch: ['room/**/*.spec.ts', 'crypto/**/*.spec.ts'],
  globalSetup: './e2e/room/support/build.ts',
  // CI は手元の数倍遅い
  timeout: 90_000,
  expect: { timeout: 20_000 },
  forbidOnly: Boolean(process.env.CI),
  fullyParallel: true,
  reporter: process.env.CI ? [['github'], ['list']] : 'list',
  use: { trace: 'retain-on-failure' },
  projects: [
    { name: 'chromium', use: devices['Desktop Chrome'] },
    { name: 'webkit', use: devices['Desktop Safari'] },
    { name: 'firefox', use: devices['Desktop Firefox'] },
  ],
});
