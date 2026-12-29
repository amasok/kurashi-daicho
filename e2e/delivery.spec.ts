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

for (const path of ['/', '/icon.svg', '/sw.js', '/products/unknown', '/about/']) {
  test(`${path} に安全のヘッダが付く`, async ({ request }) => {
    const response = await request.get(path, { headers: { 'Sec-Fetch-Mode': 'navigate' } });
    const headers = response.headers();

    expect(response.status()).toBe(200);
    const policy = headers['content-security-policy'] ?? '';
    expect(policy).toContain("default-src 'none';");
    expect(policy).toContain("frame-ancestors 'none'");
    // PDF を描く部屋のコード 1 つと、WebAssembly だけを足してある
    expect(policy).toMatch(/ script-src 'self' 'sha256-[\w+/]{43}=' 'wasm-unsafe-eval';/);
    expect(policy).toContain(" worker-src 'self' blob:;");
    expect(policy).toContain(" connect-src 'self';");
    expect(policy).not.toContain('frame-src');
    expect(policy.replace("'wasm-unsafe-eval'", '')).not.toContain('unsafe');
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

test('MCP の入口と /.well-known/ は、画面ではなく Worker が答える', async ({ request }) => {
  const headers = { 'Sec-Fetch-Mode': 'navigate' };
  const statuses = ['/mcp', '/mcp/sse', '/.well-known/oauth-protected-resource'].map(
    async (path) => {
      const response = await request.get(path, { headers });
      expect(response.headers()['content-type']).toContain('application/json');
      return response.status();
    },
  );
  expect(await Promise.all(statuses)).toEqual([405, 404, 404]);
});
