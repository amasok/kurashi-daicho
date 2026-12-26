import { defineConfig, devices } from '@playwright/test';

// PDF を描く「部屋」の試し。アプリを build せず、WebKit と Firefox でも流す
export default defineConfig({
  testDir: 'e2e/room',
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
