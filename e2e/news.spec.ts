// 「新しくなったこと」(docs/design.md)。版の付いた画面を作って差し替え、版が上がったところを見る
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, type Page, test } from '@playwright/test';
import { RELEASE_NOTES } from '../apps/web/src/app/release-notes.ts';
import { fits, heading, HOME, signUp } from './support/identity.ts';
import { button, tab, title } from './support/library.ts';

const OLD = 'v0.7.1';
const NEW = 'v0.8.0';
const KEY = 'torisetsu-news-seen';

// Service Worker があると、画面を差し替えられない
test.use({ serviceWorkers: 'block', viewport: { width: 360, height: 800 } });

let builds: string;

test.beforeAll(async () => {
  builds = await mkdtemp(join(tmpdir(), 'kurashi-news-'));
  await Promise.all(
    [OLD, NEW].map((version) =>
      promisify(execFile)(
        'npx',
        ['vite', 'build', 'apps/web', '--outDir', join(builds, version), '--bypass-lock'],
        {
          cwd: fileURLToPath(new URL('..', import.meta.url)),
          env: { ...process.env, APP_VERSION: version },
        },
      ),
    ),
  );
});

test.afterAll(async () => {
  await rm(builds, { recursive: true });
});

/** 画面のファイルだけを、その版のものにする。API は本物の Worker に届く */
async function use(page: Page, version: string): Promise<void> {
  await page.unrouteAll();
  await page.route(
    ({ pathname }) => !pathname.startsWith('/api'),
    async (route) => {
      const file = join(builds, version, new URL(route.request().url()).pathname);
      const found = /\.\w+$/.test(file) && existsSync(file);
      await route.fulfill({ path: found ? file : join(builds, version, 'index.html') });
    },
  );
}

const notice = (page: Page) => page.getByRole('region', { name: '新しい版の知らせ' });
const releases = (page: Page) => page.getByRole('main').locator('details');
const opened = (page: Page) => page.getByRole('main').locator('details[open]');

async function look(page: Page, name: string): Promise<void> {
  for (const width of [320, 1200, 360]) {
    await page.setViewportSize({ width, height: 800 });
    await fits(page);
  }
  const directory = process.env.NEWS_SHOTS;
  if (directory) await page.screenshot({ path: `${directory}/${name}.png`, fullPage: true });
}

test('版が上がると 1 度だけ知らせ、版ごとの変わったことを見られる', async ({ context, page }) => {
  test.setTimeout(180_000);
  await use(page, OLD);
  await signUp(page, 'e2e-493@example.com');
  // 登録したばかりの人には出さない
  await expect(notice(page)).toBeHidden();
  expect(await page.evaluate((key) => localStorage.getItem(key), KEY)).toBe(OLD);

  await use(page, NEW);
  await page.reload();
  await expect(notice(page)).toBeVisible();
  await look(page, 'notice');
  await tab(page, '設定').click();
  await expect(title(page, '設定')).toBeVisible();
  await expect(notice(page)).toBeHidden();
  await tab(page, '期限').click();

  await notice(page).getByRole('link', { name: '新しくなったこと' }).press('Enter');
  await expect(title(page, '新しくなったこと')).toBeFocused();
  // まだ出していない版は、本番では出さない
  await expect(page.getByText('次の版')).toHaveCount(0);
  await expect(releases(page).first()).toContainText(`${NEW} 2026年12月31日 いまの版`);
  await expect(page.getByText('いまの版', { exact: true })).toHaveCount(1);
  await expect(opened(page)).toHaveCount(1);
  await expect(releases(page).first()).toHaveAttribute('open');
  await look(page, 'news');
  await releases(page).nth(1).locator('summary').press('Enter');
  await expect(opened(page)).toHaveCount(2);
  await expect(releases(page).nth(1).getByRole('heading', { name: '直したこと' })).toBeVisible();

  await button(page, '戻る').click();
  await expect(tab(page, '期限')).toHaveAttribute('aria-current', 'page');
  await expect(notice(page)).toBeHidden();
  await page.reload();
  await expect(heading(page, HOME)).toBeVisible();
  await expect(notice(page)).toBeHidden();

  // 壊れた値でも止まらない。閉じると、見出しに移り、もう出ない
  await page.evaluate((key) => {
    localStorage.setItem(key, '{こわれた');
  }, KEY);
  await page.reload();
  await button(page, '新しい版の知らせを閉じる').press('Enter');
  await expect(notice(page)).toBeHidden();
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
  await page.reload();
  await expect(heading(page, HOME)).toBeVisible();
  await expect(notice(page)).toBeHidden();

  // 設定からは、いつでも開ける。電波はいらない
  await tab(page, '設定').click();
  const link = page.getByRole('link', { name: '新しくなったこと' });
  await expect(link).toBeVisible();
  await look(page, 'settings');
  await context.setOffline(true);
  await link.click();
  await expect(title(page, '新しくなったこと')).toBeVisible();
  await context.setOffline(false);

  // 開発環境では、次の版の分も見られ、知らせは出さない
  await page.unrouteAll();
  await page.evaluate((key) => {
    localStorage.removeItem(key);
  }, KEY);
  await page.reload();
  await expect(releases(page)).toHaveCount(RELEASE_NOTES.length);
  await expect(page.getByText('次の版', { exact: true })).toHaveCount(
    RELEASE_NOTES.filter(({ date }) => date === null).length,
  );
  await expect(page.getByText('いまの版', { exact: true })).toHaveCount(0);
  await tab(page, '期限').click();
  await expect(heading(page, HOME)).toBeVisible();
  await expect(notice(page)).toBeHidden();
});
