import { expect, type Page, test } from '@playwright/test';
import {
  type RecordingServer,
  startApp,
  startOtherSite,
  startUnguardedApp,
} from './support/server.ts';
import { visit } from './support/visit.ts';

// PDF を描く「部屋」の形 (docs/stage-3.md の「ファイルを開く」) が、3 つのブラウザで成り立つことを示す。
// 部屋のコードは、外へ送ろうとするものに替える。本物の PDF.js は pdf.spec.ts が試す。

let app: RecordingServer;
/** 守りを外したアプリ */
let unguarded: RecordingServer;
/** ほかのサイトの代わり */
let other: RecordingServer;

test.beforeEach(async () => {
  [app, unguarded, other] = await Promise.all([startApp(), startUnguardedApp(), startOtherSite()]);
});
test.afterEach(async () => {
  await Promise.all([app, unguarded, other].map((server) => server.stop()));
});

/** 2 つの数を足す add だけを持つ WebAssembly */
const ADD_WASM = [
  0, 97, 115, 109, 1, 0, 0, 0, 1, 7, 1, 96, 2, 127, 127, 1, 127, 3, 2, 1, 0, 7, 7, 1, 3, 97, 100,
  100, 0, 0, 10, 9, 1, 7, 0, 32, 0, 32, 1, 106, 11,
];

const PROBES = [
  'fetch',
  'xhr',
  'beacon',
  'websocket',
  'event-source',
  'image',
  'stylesheet',
  'prefetch',
  'preload',
  'font',
  'script',
  'import',
  'frame',
  'object',
  'video',
  'form',
  'popup',
  'navigate',
  'worker-fetch',
  'worker-xhr',
  'worker-websocket',
  'worker-import',
  'worker-import-scripts',
  'worker-nested',
];

const draw = (page: Page) =>
  page.evaluate(async (wasm) => {
    await window.openRoom();
    return window.askRoom({ type: 'draw', wasm: Uint8Array.from(wasm) });
  }, ADD_WASM);

const probe = (page: Page, name: string, url: string) =>
  page.evaluate(
    async (request) => {
      await window.openRoom();
      window.tellRoom({ type: 'probe', ...request });
    },
    { name, url },
  );

test('サーバーが止まっていても、部屋の Worker と WebAssembly で描ける', async ({ page }) => {
  await visit(page, app.url);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await app.stop();

  await page.reload();

  // 赤の 123 は、WebAssembly が足した数
  expect(await draw(page)).toEqual([123, 45, 67, 255]);
  expect(await page.evaluate(() => window.violations)).toEqual([]);
});

const reach = async (page: Page, url: string) => {
  await visit(page, url);
  return page.evaluate(async () => {
    document.cookie = 'app=1';
    localStorage.setItem('app', '1');
    await window.openRoom();
    return window.askRoom({ type: 'reach' });
  });
};

test('部屋から、アプリの画面・保存したもの・文字列の実行に届かない', async ({ page }) => {
  // 守りがなければ、すべてに届く試し方であること
  expect(Object.values((await reach(page, unguarded.url)) as object)).not.toContain('断られた');

  expect(await reach(page, app.url)).toEqual({
    origin: 'null',
    parent: '断られた',
    top: '断られた',
    cookie: '断られた',
    localStorage: '断られた',
    indexedDB: '断られた',
    caches: '断られた',
    serviceWorker: '断られた',
    eval: '断られた',
    workerEval: '断られた',
    inlineScript: '断られた',
  });
});

for (const name of PROBES) {
  test(`部屋から外へ送れない: ${name}`, async ({ browserName, context, page }) => {
    test.skip(name === 'prefetch' && browserName === 'webkit', 'WebKit は prefetch をしない');
    await visit(page, app.url);
    await probe(page, name, `${app.url}/leak`);
    await probe(page, name, `${other.url}/leak`);

    // 同じ方法を後から始めた、守りのない部屋の分が届いた時点で、先の分が届いていないことを見る
    const control = await context.newPage();
    await visit(control, unguarded.url);
    await probe(control, name, `${other.url}/unguarded`);
    await expect.poll(() => other.requests).toContain('/unguarded');
    expect([...app.requests, ...other.requests]).not.toContain('/leak');
  });
}
