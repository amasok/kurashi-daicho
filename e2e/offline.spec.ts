import { expect, test } from '@playwright/test';

test('電波を切っても起動する。API の応答は端末に残さない', async ({ context, page }) => {
  await page.goto('/');
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await page.evaluate(async () => {
    await fetch('/api/health');
  });

  await context.setOffline(true);

  await page.reload();
  await expect(page.getByRole('heading', { name: 'くらし台帳' })).toBeVisible();
  await page.goto('/products/unknown');
  await expect(page.getByRole('heading', { name: 'くらし台帳' })).toBeVisible();

  const api = await page.evaluate(() =>
    fetch('/api/health').then(
      () => 'answered',
      () => 'failed',
    ),
  );
  expect(api).toBe('failed');

  const cached = await page.evaluate(async () => {
    const keys = await caches.keys();
    const requests = await Promise.all(keys.map(async (key) => (await caches.open(key)).keys()));
    return requests.flat().map(({ url }) => new URL(url).pathname);
  });
  expect(cached).toContain('/index.html');
  expect(cached.filter((path) => path.startsWith('/api'))).toEqual([]);
});

test('端末に置いた画面にも CSP が付く', async ({ context, page }) => {
  await page.goto('/');
  await page.evaluate(() => navigator.serviceWorker.ready);
  await context.setOffline(true);

  const response = await page.reload();

  expect(response?.fromServiceWorker()).toBe(true);
  expect(response?.headers()['content-security-policy']).toContain("script-src 'self'");
});
