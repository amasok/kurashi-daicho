import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig, devices } from '@playwright/test';

const PORT = 8790;
const WORKER = `http://localhost:${String(PORT)}`;
// テストごとに違うアドレスを使えるように、多めに許す
const EMAILS = Array.from({ length: 70 }, (_, index) => `e2e-${String(index + 1)}@example.com`);
// 送信数の上限に前の回の分が残らないように、DB は毎回新しい場所に作る。
// テストを流すプロセスにも環境変数で渡り、日数を進めるときに使う (e2e/support/days.ts)
const STATE = (process.env.E2E_STATE ??= mkdtempSync(join(tmpdir(), 'torisetsu-e2e-')));

export default defineConfig({
  testDir: 'e2e',
  forbidOnly: Boolean(process.env.CI),
  reporter: process.env.CI ? [['github'], ['list']] : 'list',
  use: {
    baseURL: WORKER,
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: devices['Desktop Chrome'] }],
  // 本番と同じ配り方 (静的ファイルと Worker) で確かめる
  webServer: [
    {
      command: [
        'npm run build',
        'cd apps/worker',
        `npx wrangler d1 migrations apply DB --local --persist-to "${STATE}"`,
        `npx wrangler dev --port ${String(PORT)} --persist-to "${STATE}" --var EMAIL_RECIPIENT_ALLOWLIST:${EMAILS.join()}`,
      ].join(' && '),
      url: `${WORKER}/api/health`,
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      command: 'npm run dev:mail',
      url: 'http://127.0.0.1:8791/emails',
      reuseExistingServer: false,
    },
  ],
});
