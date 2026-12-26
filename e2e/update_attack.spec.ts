// 壊しにいく側のテスト: 版の入れ替えの失敗、続けて出た版、切り替え待ちのまま切れた電波。
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, type Page, test } from '@playwright/test';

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
let current: string;
/** /assets の JS に返すエラー */
let broken: 404 | 500 | null;
/** 新旧が混ざって配られる間の、前の版が答えるファイル。前の版にないものには画面が返る */
let stale: RegExp | null;

test.beforeAll(async () => {
  builds = await mkdtemp(join(tmpdir(), 'torisetsu-update-attack-'));
  await Promise.all(
    ['v1', 'v2', 'v3'].map((version) =>
      run(
        'npx',
        ['vite', 'build', 'apps/web', '--outDir', join(builds, version), '--bypass-lock'],
        {
          cwd: repository,
          env: { ...process.env, APP_VERSION: version },
        },
      ),
    ),
  );
});

test.afterAll(async () => {
  await rm(builds, { recursive: true });
});

test.beforeEach(async () => {
  current = 'v1';
  broken = null;
  stale = null;
  server = createServer((request, response) => {
    const { pathname } = new URL(request.url ?? '/', 'http://localhost');
    if (broken && /^\/assets\/.*\.js$/.test(pathname)) {
      response.statusCode = broken;
      response.end();
      return;
    }
    const version = stale?.test(pathname) ? 'v1' : current;
    const send = (file: string, body: Buffer) => {
      response.setHeader('Content-Type', TYPES[extname(file)] ?? 'application/octet-stream');
      response.end(body);
    };
    const file = pathname === '/' ? 'index.html' : pathname;
    // 本番と同じく、ないファイルの代わりに 200 で画面を返す
    void readFile(join(builds, version, file)).then(
      (body) => {
        send(file, body);
      },
      async () => {
        send('index.html', await readFile(join(builds, version, 'index.html')));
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

async function open(page: Page) {
  await page.goto(origin);
  await page.evaluate(() => navigator.serviceWorker.ready);
  // 読み直して Service Worker の下に置く。置かないと、新しい版は待たずに切り替わる
  await page.reload();
  await expect(page.getByText('版 v1')).toBeVisible();
}

/** 新しい版を確かめ、端末に置き終えるか失敗するまで待つ */
function checkForUpdate(page: Page) {
  return page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready;
    const settled = new Promise<string>((resolve) => {
      registration.addEventListener(
        'updatefound',
        () => {
          const worker = registration.installing;
          worker?.addEventListener('statechange', () => {
            resolve(worker.state);
          });
        },
        { once: true },
      );
    });
    await registration.update();
    return settled;
  });
}

for (const failure of [404, 500] as const) {
  test(`新しい版のファイルが ${String(failure)} なら前の版のままにし、直れば知らせる`, async ({
    page,
  }) => {
    await open(page);
    current = 'v2';
    broken = failure;

    expect(await checkForUpdate(page)).toBe('redundant');
    await expect(page.getByText('新しい版があります')).toBeHidden();
    await page.reload();
    await expect(page.getByText('版 v1')).toBeVisible();

    broken = null;
    expect(await checkForUpdate(page)).toBe('installed');
    await page.getByRole('button', { name: '更新する' }).click();
    await expect(page.getByText('版 v2')).toBeVisible();
  });
}

for (const [name, files] of [
  ['sw.js だけが新しい', /^\/(?!sw\.js$)/],
  ['画面だけが古い', /^\/(?:index\.html)?$/],
  ['JS と CSS だけが古い', /^\/assets\//],
] as const) {
  test(`配り直しの途中で新旧が混ざっても、壊れた版を端末に置かない (${name})`, async ({ page }) => {
    await open(page);
    current = 'v2';
    stale = files;

    expect(await checkForUpdate(page)).toBe('redundant');
    await page.reload();
    await expect(page.getByText('版 v1')).toBeVisible();

    stale = null;
    expect(await checkForUpdate(page)).toBe('installed');
    await page.getByRole('button', { name: '更新する' }).click();
    await expect(page.getByText('版 v2')).toBeVisible();
  });
}

test('続けて 2 回版が出たら、1 回の更新でいちばん新しい版になる', async ({ page }) => {
  await open(page);
  current = 'v2';
  expect(await checkForUpdate(page)).toBe('installed');
  current = 'v3';
  expect(await checkForUpdate(page)).toBe('installed');

  let loads = 0;
  page.on('load', () => (loads += 1));
  await page.getByRole('button', { name: '更新する' }).click();

  await expect(page.getByText('版 v3')).toBeVisible();
  await page.evaluate(() => navigator.serviceWorker.ready);
  await expect(page.getByText('新しい版があります')).toBeHidden();
  expect(loads).toBe(1);
});

test('切り替え待ちのまま電波が切れても、次に開くと新しい版で起動する', async ({
  context,
  page,
}) => {
  await open(page);
  current = 'v2';
  expect(await checkForUpdate(page)).toBe('installed');

  await new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  });
  await context.setOffline(true);
  const next = await context.newPage();
  await next.goto(origin);

  await expect(next.getByText('版 v2')).toBeVisible();
  await expect(next.getByText('新しい版があります')).toBeHidden();
});
