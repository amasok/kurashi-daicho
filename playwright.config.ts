import { defineConfig, devices } from '@playwright/test';

// サーバーが決める「今日」は日本の日付。テストとブラウザの時計もそろえないと、日本の 0:00 から 9:00 に 1 日ずれる
const TIME_ZONE = 'Asia/Tokyo';
process.env.TZ = TIME_ZONE;

const PORT = 8790;
const WORKER = `http://localhost:${String(PORT)}`;
// テストごとに違うアドレスを使えるように、多めに許す
const EMAILS = Array.from({ length: 493 }, (_, index) => `e2e-${String(index + 1)}@example.com`);

export default defineConfig({
  testDir: 'e2e',
  forbidOnly: Boolean(process.env.CI),
  reporter: process.env.CI ? [['github'], ['list']] : 'list',
  // CI の機械は、ときどき 10 秒ほど止まりかける。待つ時間だけを延ばし、流し直しはしない
  ...(process.env.CI && { timeout: 60_000, expect: { timeout: 20_000 } }),
  use: {
    baseURL: WORKER,
    timezoneId: TIME_ZONE,
    trace: 'retain-on-failure',
    // 動いている間は、前の画面の写しも出る。動きは e2e/motion.spec.ts だけで入れて確かめる
    contextOptions: { reducedMotion: 'reduce' },
  },
  projects: [
    // 部屋と暗号の試しは playwright.room.config.ts で流す
    {
      name: 'chromium',
      testIgnore: ['room/**', 'crypto/**', 'speed/**', 'shots/**'],
      use: devices['Desktop Chrome'],
    },
    // 速さは、ほかのテストと並べずに測る
    { name: 'speed', testDir: 'e2e/speed', use: devices['Desktop Chrome'] },
    // 確かめるものではなく、紹介のページの写真を撮り直すためのもの
    {
      name: 'shots',
      testDir: 'e2e/shots',
      use: { ...devices['Desktop Chrome'], deviceScaleFactor: 2 },
    },
  ],
  // 本番と同じ配り方 (静的ファイルと Worker) で確かめる
  webServer: [
    {
      // リマインダーは、まだどの環境でも切 (docs/stage-8.md)。切のときの画面は e2e/todo.spec.ts で確かめる。
      // 送信数の上限に前の回の分が残らないように、DB は毎回新しい場所に作る
      command: [
        'npm run build',
        'cd apps/worker',
        'state=$(mktemp -d)',
        'npx wrangler d1 migrations apply DB --local --persist-to "$state"',
        `npx wrangler dev --port ${String(PORT)} --persist-to "$state" --var TODO_ENABLED:true --var EMAIL_RECIPIENT_ALLOWLIST:${EMAILS.join()}`,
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
