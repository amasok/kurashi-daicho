// 壊しにいく側のテスト: ヘッダが抜ける応答、CSP と枠の実際の効き、API の取り違え。
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test } from '@playwright/test';

const SAFE_HEADERS = {
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'strict-transport-security': /^max-age=\d{8,}/,
  'content-security-policy': /frame-ancestors 'none'/,
};

for (const [method, path, status] of [
  ['HEAD', '/', 200],
  ['HEAD', '/api/health', 200],
  ['GET', '/index.html', 307],
  ['GET', '//api/health', 307],
  ['GET', '/api%2Fhealth', 307],
  ['OPTIONS', '/', 405],
  ['POST', '/products', 405],
  ['OPTIONS', '/api/health', 404],
  ['GET', '/api/%ff', 404],
  ['GET', '/api//health', 404],
] as const) {
  test(`${method} ${path} (${String(status)}) にも安全のヘッダが付く`, async ({
    baseURL,
    request,
  }) => {
    const response = await request.fetch(`${baseURL ?? ''}${path}`, { method, maxRedirects: 0 });

    expect(response.status()).toBe(status);
    for (const [name, value] of Object.entries(SAFE_HEADERS)) {
      expect(response.headers()[name], name).toMatch(value);
    }
  });
}

test('304 にも安全のヘッダが付く', async ({ request }) => {
  const etag = (await request.get('/')).headers()['etag'] ?? '';

  const response = await request.get('/', { headers: { 'If-None-Match': etag } });

  expect(response.status()).toBe(304);
  for (const [name, value] of Object.entries(SAFE_HEADERS)) {
    expect(response.headers()[name], name).toMatch(value);
  }
});

test('端末に置いた画面でも、インラインと外部のスクリプトは動かない', async ({ context, page }) => {
  let externalRequests = 0;
  await context.route('http://script.invalid/**', (route) => {
    externalRequests += 1;
    return route.fulfill({ contentType: 'text/javascript', body: 'window.ran = true' });
  });
  await page.goto('/');
  await page.evaluate(() => navigator.serviceWorker.ready);
  const response = await page.reload();
  expect(response?.fromServiceWorker()).toBe(true);

  const result = await page.evaluate(async () => {
    const blocked: string[] = [];
    const all = new Promise<void>((resolve) => {
      document.addEventListener('securitypolicyviolation', (event) => {
        blocked.push(event.blockedURI);
        if (blocked.length === 4) resolve();
      });
    });
    const inline = document.createElement('script');
    inline.textContent = 'window.ran = true';
    const data = document.createElement('script');
    data.src = 'data:text/javascript,window.ran=true';
    const external = document.createElement('script');
    external.src = 'http://script.invalid/a.js';
    const handler = document.createElement('img');
    handler.setAttribute('onerror', 'window.ran = true');
    document.body.append(inline, data, external, handler);
    handler.src = '/no-image';
    await all;
    return { ran: 'ran' in window, blocked: blocked.sort() };
  });

  expect(result).toEqual({
    ran: false,
    blocked: ['data', 'http://script.invalid/a.js', 'inline', 'inline'],
  });
  expect(externalRequests).toBe(0);
});

test('ほかのサイトの枠には入らない', async ({ baseURL, page }) => {
  const other = createServer((_request, response) => {
    response.setHeader('Content-Type', 'text/html');
    response.end(`<iframe src="${baseURL ?? ''}/"></iframe>`);
  });
  await new Promise<void>((resolve) => other.listen(0, 'localhost', resolve));
  const refused = page.waitForEvent('console', (message) =>
    message.text().includes('frame-ancestors'),
  );

  await page.goto(`http://localhost:${String((other.address() as AddressInfo).port)}/`);

  await refused;
  await new Promise((resolve) => {
    other.close(resolve);
    other.closeAllConnections();
  });
});

for (const path of ['/api', '/api?x=1', '/api/unknown', '/api/health?x=1']) {
  test(`Service Worker がいても、${path} を開くと API が答える`, async ({ page }) => {
    await page.goto('/');
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload();

    const response = await page.goto(path);

    expect(response?.fromServiceWorker()).toBe(false);
    expect(response?.headers()['content-type']).toContain('application/json');
  });
}
