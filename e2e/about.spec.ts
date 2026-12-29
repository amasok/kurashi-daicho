// 紹介のページ (apps/web/about/)。アプリとは別の、JavaScript のない HTML
import { expect, type Page, test } from '@playwright/test';
import { fits } from './support/identity.ts';

const headline = (page: Page) => page.getByRole('heading', { level: 1, name: /しまう台帳/ });

test('JavaScript を切っても読めて、写真がすべて出て、CSP に断られるものがない', async ({
  browser,
}) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  const problems: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(message.text());
  });
  page.on('requestfailed', (request) => problems.push(request.url()));

  await page.goto('/about/');

  await expect(headline(page)).toBeVisible();
  await expect(page.getByText('招待した人だけが使えます').first()).toBeVisible();
  const images = page.getByRole('img');
  await expect(images).toHaveCount(13);
  for (const image of await images.all()) {
    await image.scrollIntoViewIfNeeded();
    await expect
      .poll(() => image.evaluate((element) => (element as HTMLImageElement).naturalWidth))
      .toBeGreaterThan(0);
    await expect(image).toHaveAttribute('alt', /./);
  }
  expect(problems).toEqual([]);
  await context.close();
});

test('最初に見える所と最後に、順番待ちとログインへの道がある', async ({ page }) => {
  await page.goto('/about/');

  const wanted = page.getByRole('link', { name: '使ってみたい' });
  const login = page.getByRole('link', { name: '招待された人はログイン' });
  await expect(wanted).toHaveCount(2);
  await expect(login).toHaveCount(2);
  await expect(wanted.first()).toBeInViewport();
  for (const link of await wanted.all()) await expect(link).toHaveAttribute('href', '/waitlist');
  await login.last().click();
  await expect(page.getByLabel('メールアドレス')).toBeVisible();
});

test('どの幅でも、文字を 2 倍にしても、横にはみ出さない', async ({ page }) => {
  await page.goto('/about/');
  for (const width of [320, 390, 768, 1024, 1200]) {
    await page.setViewportSize({ width, height: 844 });
    await fits(page);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '200%';
  });
  await fits(page);
});

test('Service Worker のある端末でも開き、アプリは今までどおり動く', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  expect(await page.evaluate(() => navigator.serviceWorker.controller !== null)).toBe(true);

  for (const path of ['/about/', '/about', '/about/?from=mail']) {
    await page.goto(path);
    await expect(headline(page)).toBeVisible();
    expect(new URL(page.url()).pathname).toBe('/about/');
  }
  // アプリを入れる人に、このページのものまで受け取らせない
  const held = await page.evaluate(async () => {
    const names = await caches.keys();
    const requests = await Promise.all(names.map(async (name) => (await caches.open(name)).keys()));
    return requests.flat().map(({ url }) => new URL(url).pathname);
  });
  expect(held).toContain('/index.html');
  expect(held.filter((path) => path.startsWith('/about'))).toEqual([]);

  // 似た名前の画面は、アプリが受け持つ
  for (const path of ['/', '/aboutus']) {
    await page.goto(path);
    await expect(page.getByLabel('メールアドレス')).toBeVisible();
  }
});
