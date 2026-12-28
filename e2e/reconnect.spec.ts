import { expect, test } from '@playwright/test';
import { signUp } from './support/identity.ts';
import { enter, sent } from './support/library.ts';

const SHOTS = process.env['SHOTS'];

test('電波はあるのに 1 度つながらなくても、触らずにつながり直して送る', async ({ page }) => {
  await signUp(page, 'e2e-378@example.com');
  await page.evaluate(() => navigator.serviceWorker.ready);
  // 開き直したときに、返事が遅い間は「確かめている」と出し、「つながったら」とは出さない
  let answer: () => void = () => undefined;
  const slow = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await page.route('**/api/library/vaults/*/products/*', (route) => route.abort());
  await enter(page, { 製品の名前: '架空の加湿器' });
  await page.route('**/api/identity/session', async (route) => {
    await slow;
    await route.abort();
  });
  await page.reload();
  const mark = page.locator('.waiting').last();
  await expect(mark).toHaveText('つながりを確かめています');
  await expect(mark.locator('.spinner')).toBeVisible();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/spin-1-checking.png` });

  answer();
  await expect(page.getByText('オフラインです')).toBeVisible();
  await expect(mark).toHaveText('つながったら送ります');
  await expect(mark.locator('.spinner')).toHaveCount(0);

  await page.unrouteAll();
  await expect(page.getByText('オフラインです')).toHaveCount(0);
  await sent(page);
});

test('開くのを待つ間と、保存を待つ間に、待っている印を出す', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  let answer: () => void = () => undefined;
  const slow = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await page.route('**/api/identity/session', async (route) => {
    await slow;
    await route.continue();
  });
  await page.goto('/');
  await expect(page.getByText('開いています')).toBeVisible();
  if (SHOTS) {
    await page.waitForTimeout(600);
    await page.screenshot({ path: `${SHOTS}/spin-2-cover.png` });
  }
  answer();
  await page.route(
    (url) => url.pathname.startsWith('/api/identity/'),
    () => undefined,
  );
  await page.getByLabel('メールアドレス').fill('e2e-379@example.com');
  const send = page.locator('button.button-main');
  await send.click();
  await expect(send).toHaveAttribute('aria-busy', 'true');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/spin-3-button.png` });
});
