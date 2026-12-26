import { expect, test } from '@playwright/test';

test('画面が開き、CSP に断られるものがない', async ({ page }) => {
  const problems: string[] = [];
  page.on('console', (message) => {
    // ログインしていないときの 401 は、ブラウザが自分で書く
    if (message.location().url.endsWith('/api/identity/session')) return;
    if (message.type() === 'error') problems.push(message.text());
  });
  page.on('pageerror', (error) => problems.push(error.message));

  await page.goto('/');

  await expect(page.getByLabel('メールアドレス')).toBeVisible();
  await page.evaluate(() => navigator.serviceWorker.ready);
  expect(problems).toEqual([]);
});

for (const path of ['/', '/icon.svg', '/sw.js', '/products/unknown']) {
  test(`${path} に安全のヘッダが付く`, async ({ request }) => {
    const response = await request.get(path, { headers: { 'Sec-Fetch-Mode': 'navigate' } });
    const headers = response.headers();

    expect(response.status()).toBe(200);
    expect(headers['content-security-policy']).toContain("default-src 'none'; script-src 'self';");
    expect(headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(headers['content-security-policy']).not.toContain('unsafe');
    expect(headers['x-frame-options']).toBe('DENY');
    expect(headers['x-content-type-options']).toBe('nosniff');
    expect(headers['referrer-policy']).toBe('no-referrer');
    expect(headers['strict-transport-security']).toMatch(/^max-age=\d{8,}/);
    // 古い画面が、ブラウザのキャッシュに残り続けない
    expect(headers['cache-control']).toContain('max-age=0');
  });
}

test('画面の知らない URL には、画面を返す', async ({ page }) => {
  const response = await page.goto('/products/unknown');

  expect(response?.status()).toBe(200);
  await expect(page.getByLabel('メールアドレス')).toBeVisible();
});

for (const mode of ['navigate', 'cors']) {
  test(`知らない API は、画面ではなく JSON の 404 を返す (${mode})`, async ({ request }) => {
    for (const path of ['/api', '/api/', '/api/unknown']) {
      const response = await request.get(path, { headers: { 'Sec-Fetch-Mode': mode } });

      expect(response.status()).toBe(404);
      expect(await response.json()).toEqual({ error: 'not_found' });
      expect(response.headers()['content-security-policy']).toContain("default-src 'none'");
    }
  });
}
