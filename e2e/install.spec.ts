import { devices, expect, type Page, test } from '@playwright/test';
import { ENTRY, heading, signUp } from './support/identity.ts';
import { button, enter, tab } from './support/library.ts';

const { userAgent, hasTouch, isMobile } = devices['iPhone 15'];
const NARROW = { width: 320, height: 640 };
const guide = (page: Page) => page.getByRole('region', { name: 'アプリのインストール' });
const close = (page: Page) => button(page, 'インストールの案内を閉じる');

/** ブラウザの代わりに、インストールできると知らせる */
const offer = (page: Page, outcome: 'accepted' | 'dismissed') =>
  page.evaluate((choice) => {
    window.dispatchEvent(
      Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
        prompt: () => {
          document.documentElement.dataset.prompted = 'true';
          return Promise.resolve();
        },
        userChoice: Promise.resolve({ outcome: choice }),
      }),
    );
  }, outcome);

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(NARROW.width);
}

test('知らせが来たら入口にボタンを出し、押すとブラウザの確認を出す', async ({ page }) => {
  await page.setViewportSize(NARROW);
  await page.goto('/');
  await expect(heading(page, ENTRY)).toBeVisible();
  await expect(guide(page)).toBeHidden();

  await offer(page, 'accepted');
  await expect(button(page, 'アプリをインストール')).toBeVisible();
  await fits(page);
  await button(page, 'アプリをインストール').press('Enter');

  await expect(page.locator('html')).toHaveAttribute('data-prompted', 'true');
  await expect(guide(page)).toBeHidden();
  await expect(heading(page, ENTRY)).toBeFocused();
});

test.describe('iPhone', () => {
  test.use({ userAgent, hasTouch, isMobile, viewport: NARROW });

  test('手順を見せ、閉じたら覚え、設定からは開ける', async ({ context, page }) => {
    await page.goto('/');
    const steps = button(page, 'ホーム画面に追加');
    await expect(steps).toHaveAttribute('aria-expanded', 'false');
    await steps.press('Enter');
    await expect(steps).toHaveAttribute('aria-expanded', 'true');
    await expect(guide(page).getByRole('listitem')).toHaveCount(3);
    await expect(guide(page)).toContainText('もう一度ログインします');
    await expect(guide(page)).toContainText(
      'まだ送っていない変更は、ホーム画面のアプリには移りません',
    );
    await expect(guide(page)).not.toContainText('件あります');
    await fits(page);

    await signUp(page, 'e2e-190@example.com');
    await expect(guide(page)).toBeVisible();
    await fits(page);

    // まだ送っていない変更は、移らないと伝える
    await context.setOffline(true);
    await enter(page, { 製品の名前: '架空の炊飯器' });
    await expect(guide(page)).toBeHidden();
    await tab(page, '一覧').click();
    await button(page, 'ホーム画面に追加').click();
    await expect(guide(page)).toContainText('まだ送っていない変更が 1 件あります');
    await fits(page);
    await context.setOffline(false);
    await expect(guide(page)).not.toContainText('件あります');

    await close(page).press('Enter');
    await expect(guide(page)).toBeHidden();
    await expect(page.getByRole('heading', { name: '一覧' })).toBeFocused();
    await page.reload();
    await expect(page.getByRole('link', { name: '架空の炊飯器' })).toBeVisible();
    await expect(guide(page)).toBeHidden();

    await tab(page, '設定').click();
    await button(page, 'ホーム画面に追加').click();
    await expect(guide(page).getByRole('listitem')).toHaveCount(3);
    await expect(close(page)).toBeHidden();
    await fits(page);
  });

  test('ホーム画面から開いたアプリには出さない', async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'standalone', { value: true });
    });
    await page.goto('/');
    await expect(heading(page, ENTRY)).toBeVisible();
    await expect(guide(page)).toBeHidden();
  });
});
