// 後から読む画面 (docs/design.md の「後から読む画面」)。待ち・失敗・電波なし・版の入れ替え。中身は架空のもの
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer, request as ask, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, type Page, type Route, test } from '@playwright/test';
import { signUp } from './support/identity.ts';
import {
  add,
  button,
  enter,
  fill,
  pressReady,
  row,
  startNew,
  tab,
  title,
} from './support/library.ts';

const RECORDS = /\/assets\/record-screens-[^/]+\.js$/;
const MONEY = /\/assets\/money-screens-[^/]+\.js$/;
const SETTINGS = /\/assets\/settings-screens-[^/]+\.js$/;
const FAILED = 'この画面を読み込めませんでした';

test.use({ viewport: { width: 390, height: 844 } });

test.beforeEach(() => {
  // 登録と鍵の計算を挟む
  test.setTimeout(120_000);
});

/** はじめの画面が出た後に、残りの画面も読み終わる */
const readAhead = (page: Page) =>
  Promise.all(
    [RECORDS, MONEY, SETTINGS].map((file) =>
      page.waitForEvent('requestfinished', { predicate: (request) => file.test(request.url()) }),
    ),
  );

/** まだ開いていない画面を、ひととおり開く */
async function openEverything(page: Page, name: string): Promise<void> {
  await tab(page, '設定').click();
  await expect(title(page, '設定')).toBeVisible();
  await page.getByRole('link', { name: /ログインと鍵/ }).click();
  await expect(title(page, 'ログインと鍵')).toBeVisible();
  await button(page, '戻る').click();
  await page.getByRole('link', { name: /消したもの/ }).click();
  await expect(title(page, '消したもの')).toBeVisible();
  await tab(page, '一覧').click();
  await enter(page, { 製品の名前: name });
  // 「お金」は、続く支払いがあるときだけ、下のメニューに出る
  await tab(page, '一覧').click();
  await startNew(page, '契約');
  await fill(page, { 名前: '架空の動画配信', 金額: '990' });
  await pressReady(page, '保存する');
  await expect(title(page, '架空の動画配信')).toBeVisible();
  await tab(page, 'お金').click();
  await expect(page.locator('.totals dd').first()).toHaveText('990円');
}

test('はじめて開いた後に電波が切れても、まだ開いていない画面が開ける', async ({
  context,
  page,
}) => {
  const read = readAhead(page);
  await signUp(page, 'e2e-168@example.com');
  await read;
  // 1 度も読み直していないので、Service Worker はこの画面を受け持っていない
  expect(await page.evaluate(() => navigator.serviceWorker.controller)).toBeNull();
  await context.setOffline(true);
  await openEverything(page, '架空の電気ケトル');
});

test('電波のない所で起動しても、後から読む画面が端末から出る', async ({ context, page }) => {
  await signUp(page, 'e2e-169@example.com');
  await tab(page, '一覧').click();
  await add(page, { 製品の名前: '架空の加湿器' });
  const record = new URL(page.url()).pathname;
  await page.evaluate(() => navigator.serviceWorker.ready);
  await context.setOffline(true);
  for (const [path, name] of [
    [record, '架空の加湿器'],
    [`${record}/edit`, '編集'],
    ['/money', 'お金'],
    ['/money/dividends', '配当の予定'],
    ['/settings', '設定'],
    ['/settings/export', '全部書き出す'],
  ] as const) {
    await page.goto(path);
    await expect(title(page, name)).toBeVisible();
  }
});

test.describe('読み込みを止める', () => {
  // Service Worker の中の通信は、止められない
  test.use({ serviceWorkers: 'block' });

  test('読めなければ理由を伝え、ほかの画面は使え、読み直すと開ける', async ({ page }) => {
    await signUp(page, 'e2e-170@example.com');
    const crashes: string[] = [];
    page.on('pageerror', ({ message }) => {
      // Playwright が登録を止めると、登録したものがないまま続く。本物のブラウザでは起きない
      if (!message.includes("reading 'waiting'")) crashes.push(message);
    });
    // 古い版のファイルがないとき、本番では、代わりに画面の HTML が返る
    const gone = (route: Route) =>
      route.fulfill({ contentType: 'text/html', body: '<!doctype html>' });
    await page.route(RECORDS, gone);
    await page.reload();
    await tab(page, '一覧').click();
    await page.getByRole('button', { name: '自分で登録する' }).click();
    await page.getByRole('button', { name: /^製品/ }).click();
    await expect(page.getByText(FAILED)).toBeVisible();

    await button(page, '戻る').click();
    await tab(page, '設定').click();
    await expect(title(page, '設定')).toBeVisible();
    await tab(page, '一覧').click();
    await page.goto('/products/new');
    await page.getByRole('button', { name: /^製品/ }).click();
    await expect(page.getByText(FAILED)).toBeVisible();

    await page.unroute(RECORDS, gone);
    await button(page, '読み直す').click();
    await page.getByRole('button', { name: /^製品/ }).click();
    await expect(title(page, '製品を登録')).toBeVisible();
    expect(crashes).toEqual([]);
  });
});

test.describe('動きを入れる', () => {
  test.use({ serviceWorkers: 'block', contextOptions: { reducedMotion: 'no-preference' } });

  test('読み終わる前に開いても、動きが壊れず、短い待ちは見せず、読めたら中身が出る', async ({
    page,
  }) => {
    await signUp(page, 'e2e-174@example.com');
    await tab(page, '一覧').click();
    await add(page, { 製品の名前: '架空の扇風機' });
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(RECORDS, async (route) => {
      await held;
      await route.continue();
    });
    await page.goto('/list');
    // 時計を止めておく。機械が遅くても、待ちの長さが変わらない
    await page.clock.install();
    await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1_000);
    await row(page, '架空の扇風機').click();
    await expect(button(page, '戻る')).toBeVisible();
    await expect(page.getByText('開いています')).toHaveCount(0);
    await page.clock.runFor(1_000);
    await expect(page.getByText('開いています')).toBeVisible();
    await expect(page.locator('.motion-layer')).toHaveCount(0);

    release();
    await expect(title(page, '架空の扇風機')).toBeVisible();
    await expect(page.getByText('開いています')).toHaveCount(0);
    await button(page, '戻る').click();
    await page.clock.runFor(1_000);
    await expect(row(page, '架空の扇風機')).toBeVisible();
    await expect(page.locator('.motion-layer')).toHaveCount(0);
  });
});

test.describe('版の入れ替え', () => {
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

  test.beforeAll(async () => {
    builds = await mkdtemp(join(tmpdir(), 'kurashi-late-'));
    await Promise.all(
      ['v1', 'v2'].map((version) =>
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
    current = 'v1';
    // 画面は選んだ版から配り、API は本物の Worker に渡す
    server = createServer((request, response) => {
      const { pathname } = new URL(request.url ?? '/', 'http://localhost');
      if (pathname.startsWith('/api')) {
        request.pipe(
          ask(
            {
              ...{ host: 'localhost', port: 8790, path: request.url, method: request.method },
              headers: { ...request.headers, host: 'localhost:8790' },
            },
            (answer) => {
              response.writeHead(answer.statusCode ?? 500, answer.headers);
              answer.pipe(response);
            },
          ).on('error', () => response.destroy()),
        );
        return;
      }
      const send = (file: string) => (body: Buffer) => {
        response.setHeader('Content-Type', TYPES[extname(file)] ?? 'application/octet-stream');
        response.end(body);
      };
      const file = pathname === '/' ? 'index.html' : pathname;
      // 本番と同じく、ないファイルの代わりに 200 で画面を返す
      void readFile(join(builds, current, file)).then(send(file), async () => {
        send('index.html')(await readFile(join(builds, current, 'index.html')));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, 'localhost', resolve));
    origin = `http://localhost:${String((server.address() as AddressInfo).port)}`;
  });

  test.afterAll(async () => {
    await new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections();
    });
    await rm(builds, { recursive: true });
  });

  test('ほかのタブが新しい版に替えても、入力の途中のものが残り、保存でき、ほかの画面も開ける', async ({
    browser,
  }) => {
    const context = await browser.newContext({
      baseURL: origin,
      viewport: { width: 390, height: 844 },
    });
    const page = await context.newPage();
    await signUp(page, 'e2e-139@example.com');
    await page.evaluate(() => navigator.serviceWorker.ready);
    const read = readAhead(page);
    await page.reload();
    await read;
    const old = await page.evaluate(() =>
      performance.getEntriesByType('resource').map(({ name }) => new URL(name).pathname),
    );
    const file = old.find((path) => SETTINGS.test(path)) ?? '';
    await tab(page, '一覧').click();
    await startNew(page);
    await fill(page, { 製品の名前: '架空の空気清浄機' });

    // 新しい版が出て、ほかのタブが、起動したときに切り替える
    current = 'v2';
    await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.ready;
      await registration.update();
    });
    await expect
      .poll(() => page.evaluate(async () => (await navigator.serviceWorker.ready).waiting !== null))
      .toBe(true);
    const other = await context.newPage();
    await other.goto('/settings');
    await expect(title(other, '設定')).toBeVisible();
    await expect
      .poll(() => page.evaluate(async () => (await navigator.serviceWorker.ready).waiting === null))
      .toBe(true);
    // 前の版のファイルは、もうどこにもない
    await expect
      .poll(() =>
        page.evaluate(async (path) => (await fetch(path)).headers.get('Content-Type'), file),
      )
      .toContain('text/html');

    await expect(page.getByLabel('製品の名前', { exact: true })).toHaveValue('架空の空気清浄機');
    await button(page, '保存する').click();
    await expect(title(page, '架空の空気清浄機')).toBeVisible();
    await tab(page, '設定').click();
    await expect(title(page, '設定')).toBeVisible();
    await context.close();
  });
});
