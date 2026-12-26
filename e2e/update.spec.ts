import { execFile } from 'node:child_process';
import { readFile, rm, mkdtemp } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, test } from '@playwright/test';

const run = promisify(execFile);
const repository = fileURLToPath(new URL('..', import.meta.url));
const TYPES: Record<string, string> = {
  '.css': 'text/css',
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json',
};

let builds: string;
let server: Server;
let origin: string;
/** いま配っている版 */
let current: string;

async function build(version: string) {
  // Vite は同じプロジェクトの build を同時に 2 つ走らせないので、その確認を外す
  const args = ['vite', 'build', 'apps/web', '--outDir', join(builds, version), '--bypass-lock'];
  await run('npx', args, { cwd: repository, env: { ...process.env, APP_VERSION: version } });
}

test.beforeAll(async () => {
  builds = await mkdtemp(join(tmpdir(), 'torisetsu-update-'));
  await Promise.all([build('v1'), build('v2')]);
});

test.afterAll(async () => {
  await rm(builds, { recursive: true });
});

test.beforeEach(async () => {
  current = 'v1';
  server = createServer((request, response) => {
    const { pathname } = new URL(request.url ?? '/', 'http://localhost');
    const file = pathname === '/' ? '/index.html' : pathname;
    readFile(join(builds, current, file)).then(
      (body) => {
        response.setHeader('Content-Type', TYPES[extname(file)] ?? 'application/octet-stream');
        response.end(body);
      },
      () => {
        response.statusCode = 404;
        response.end();
      },
    );
  });
  await new Promise<void>((resolve) => server.listen(0, 'localhost', resolve));
  origin = `http://localhost:${String((server.address() as AddressInfo).port)}`;
});

test.afterEach(async () => {
  await new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  });
});

test('使っている間に出た版は知らせ、押すと切り替わる', async ({ page }) => {
  await page.goto(origin);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await expect(page.getByText('版 v1')).toBeVisible();
  await expect(page.getByText('新しい版があります')).toBeHidden();

  current = 'v2';
  // 画面に戻ってきたときに確かめる
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));

  await expect(page.getByText('新しい版があります')).toBeVisible();
  await expect(page.getByText('版 v1')).toBeVisible();
  await page.getByRole('button', { name: '更新する' }).click();

  await expect(page.getByText('版 v2')).toBeVisible();
  await expect(page.getByText('新しい版があります')).toBeHidden();
});

test('知らせを押さなくても、次に開いたときには新しい版になる', async ({ context, page }) => {
  await page.goto(origin);
  await page.evaluate(() => navigator.serviceWorker.ready);
  // 読み直して Service Worker の下に置く。置かないと、新しい版は待たずに切り替わる
  await page.reload();
  current = 'v2';
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(page.getByText('新しい版があります')).toBeVisible();

  const next = await context.newPage();
  await next.goto(origin);

  await expect(next.getByText('版 v2')).toBeVisible();
  await expect(next.getByText('新しい版があります')).toBeHidden();

  // 前から開いていたタブも、押せば新しい版になる
  await page.getByRole('button', { name: '更新する' }).click();
  await expect(page.getByText('版 v2')).toBeVisible();
});
