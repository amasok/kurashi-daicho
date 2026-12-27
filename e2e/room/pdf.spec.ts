import { expect, type Page, test } from '@playwright/test';
import type { Picture } from '../../apps/web/test/support/pdf-page.tsx';
import { loadPdfPage, startBuiltApp } from './support/built.ts';
import * as pdfs from './support/pdfs.ts';
import { type RecordingServer, startOtherSite } from './support/server.ts';
import { visit } from './support/visit.ts';

// 本物のビルドに試しの頁を足し、本物の部屋と PDF.js で開く (docs/stage-3.md の「ファイルを開く」)

let app: RecordingServer;
let other: RecordingServer;
/** CSP に断られたもの。部屋の中の分も含む */
let refused: string[];

test.beforeEach(async ({ page }) => {
  refused = [];
  page.on('console', (message) => {
    if (/content.security.policy/i.test(message.text())) refused.push(message.text());
  });
  [app, other] = await Promise.all([startBuiltApp(), startOtherSite()]);
  await visit(page, app.url);
  await loadPdfPage(page);
});
test.afterEach(async () => {
  await Promise.all([app.stop(), other.stop()]);
});

const open = (page: Page, pdf: Buffer) =>
  page.evaluate((bytes) => window.pdfPage.open(bytes), pdf.toString('base64'));
const draw = (page: Page, number = 1, width = 200) =>
  page.evaluate(([n, w]) => window.pdfPage.draw(n, w), [number, width] as const);
const show = async (page: Page, pdf: Buffer) => {
  await page.evaluate((bytes) => {
    window.pdfPage.show(bytes, '説明書');
  }, pdf.toString('base64'));
};
/** アプリの画面が動いているか。止まっていれば、返らない */
const alive = (page: Page) =>
  page.evaluate(
    () =>
      new Promise((resolve) => {
        requestAnimationFrame(() => {
          resolve('動いている');
        });
      }),
  );

test('ページ数を返し、頼んだページを描く', async ({ page }) => {
  expect(await open(page, pdfs.pages(3))).toBe(3);

  expect(await draw(page, 1)).toMatchObject({ width: 200, height: 400, center: [20, 0, 0, 255] });
  expect(await draw(page, 3)).toMatchObject({ center: [60, 0, 0, 255], incomplete: false });
  // ないページは、そのページだけが開けない
  expect(await draw(page, 4)).toBe('broken');
  expect(await draw(page, 2)).toMatchObject({ center: [40, 0, 0, 255] });
  expect(refused).toEqual([]);
});

test('サーバーが止まっていても、日本語と、スキャンに多い形式を描ける', async ({ page }) => {
  await page.evaluate(() => navigator.serviceWorker.ready);
  await app.stop();
  await page.reload();
  await loadPdfPage(page);

  // どちらも、対応表か WebAssembly を読めなければ白いまま
  await open(page, pdfs.japanese());
  expect(await draw(page)).toMatchObject({ center: [0, 0, 0, 255], ink: 200 * 200 });
  await open(page, pdfs.jpeg2000());
  expect(await draw(page)).toMatchObject({ center: [200, 30, 40, 255], incomplete: false });
  await open(page, pdfs.jbig2());
  expect(await draw(page)).toMatchObject({ center: [0, 0, 0, 255], incomplete: false });
  for (const pdf of [pdfs.japaneseWithoutFont(), pdfs.latinWithoutFont()]) {
    await open(page, pdf);
    const drawn = (await draw(page)) as Picture;
    expect(drawn.ink).toBeGreaterThan(100);
  }
  expect(refused).toEqual([]);
});

test('スクリプト・送信・埋め込みファイル・自動で開くリンクは、動かず、通信も出ない', async ({
  context,
  page,
}) => {
  const opened: string[] = [];
  context.on('page', (created) => opened.push(created.url()));
  page.on('dialog', (dialog) => {
    opened.push(dialog.message());
    void dialog.dismiss();
  });

  for (const url of [other.url, app.url]) {
    await open(page, pdfs.hostile(`${url}/leak`));
    expect(await draw(page)).toMatchObject({ center: [255, 0, 0, 255] });
  }
  await page.evaluate(() => {
    window.pdfPage.close();
  });
  // 後から始めたものが届いた時点で、先の分が届いていないことを見る
  await page.request.get(`${other.url}/last`);
  await page.request.get(`${app.url}/last`);

  expect(other.requests).toEqual(['/last']);
  expect(app.requests).toContain('/last');
  expect(app.requests.filter((path) => path.startsWith('/leak'))).toEqual([]);
  expect(opened).toEqual([]);
  expect(refused).toEqual([]);
});

test('リンクは、https: と http: だけを返す', async ({ page }) => {
  await open(
    page,
    pdfs.linked([
      'https://example.com/a',
      'http://example.com/b',
      'javascript:alert\\(1\\)',
      'data:text/html,x',
      'file:///etc/hosts',
      'blob:https://example.com/x',
      'mailto:a@example.com',
      'ftp://example.com/',
    ]),
  );

  const { links } = (await draw(page)) as Picture;
  expect(links.map(({ url }) => url)).toEqual(['https://example.com/a', 'http://example.com/b']);
  expect(links[1]?.box.map((part) => Math.round(part * 100))).toEqual([0, 10, 50, 10]);
});

for (const [name, content, problem] of [
  ['HTML', Buffer.from('<!doctype html><script>alert(1)</script>'), 'not-pdf'],
  ['SVG', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'not-pdf'],
  ['HTML の後ろに付けた PDF', Buffer.concat([Buffer.from('<html>'), pdfs.pages(1)]), 'not-pdf'],
  ['空', Buffer.alloc(0), 'not-pdf'],
  ['壊れた PDF', pdfs.broken(), 'broken'],
  ['パスワード付き', pdfs.locked(), 'password'],
] as const) {
  test(`開けないものは、わけを返して部屋を捨てる: ${name}`, async ({ page }) => {
    const count = await page.evaluate(
      (bytes) => window.pdfPage.count(bytes),
      content.toString('base64'),
    );

    expect(count).toBe(problem);
    await expect(page.locator('iframe')).toHaveCount(0);
    await expect.poll(() => page.workers()).toEqual([]);
  });
}

test('入れるときに、ページ数だけを確かめて部屋を捨てる', async ({ page }) => {
  const count = await page.evaluate(
    (bytes) => window.pdfPage.count(bytes),
    pdfs.pages(5).toString('base64'),
  );

  expect(count).toBe(5);
  await expect(page.locator('iframe')).toHaveCount(0);
});

test('巨大なページは、上限の大きさに縮めて描く', async ({ page }) => {
  for (const [width, height, extra] of [
    [14_400, 14_400, ''],
    [14_400, 14_400, '/UserUnit 1000'],
    [10, 14_400, ''],
    [14_400, 10, ''],
  ] as const) {
    await open(page, pdfs.sized(width, height, extra));
    const picture = (await draw(page, 1, 100_000)) as Picture;
    expect(picture.ink).toBeGreaterThan(0);
    expect(picture.width * picture.height).toBeLessThanOrEqual(12_000_000);
    expect(Math.max(picture.width, picture.height)).toBeLessThanOrEqual(8192);
    await page.evaluate(() => {
      window.pdfPage.close();
    });
  }
});

test('巨大な画像があっても画面は止まらず、出せなかったことが分かる', async ({ page }) => {
  // 上限より小さいものは、縮めて描く
  await open(page, pdfs.hugeImage(7000));
  const drawing = draw(page);
  expect(await alive(page)).toBe('動いている');
  expect(await drawing).toMatchObject({ center: [0, 0, 0, 255], incomplete: false });

  await open(page, pdfs.hugeImage(60_000));
  expect(await draw(page)).toMatchObject({ center: [255, 255, 255, 255], incomplete: true });
});

test('壊れた画像を出せなかったことが分かる', async ({ page }) => {
  expect(await open(page, pdfs.brokenImageTwice())).toBe(2);
  // 2 度目からは、PDF.js は解かずに飛ばす
  for (const number of [1, 2, 1]) {
    expect(await draw(page, number)).toMatchObject({ ink: 0, incomplete: true });
  }
  await open(page, pdfs.brokenMask());
  expect(await draw(page)).toMatchObject({ ink: 0, incomplete: true });
  await open(page, pdfs.brokenInlineImage());
  expect(await draw(page)).toMatchObject({ ink: 0, incomplete: true });
});

test('描く手順が多すぎるページは、メモリを使い切る前にやめる', async ({ page }) => {
  await open(page, pdfs.explosive());
  const drawing = draw(page);
  expect(await alive(page)).toBe('動いている');

  // 部屋が自分でやめる。とても遅い所では、先に 20 秒が過ぎて部屋ごと捨てられる
  expect(['broken', 'stalled']).toContain(await drawing);
});

test('終わらない PDF でも画面は止まらず、20 秒で部屋を捨てる', async ({ page }) => {
  await page.clock.install();
  await show(page, pdfs.endless());
  await expect(page.locator('.pdf-area')).toHaveAttribute('aria-busy', 'true');
  expect(await alive(page)).toBe('動いている');
  await expect(page.locator('iframe')).toHaveCount(1);

  // 描き始める前に進めても効かないので、出るまで繰り返す
  await expect(async () => {
    await page.clock.fastForward(20_000);
    const alert = page.getByRole('alert');
    await expect(alert).toContainText('時間がかかりすぎた', { timeout: 1000 });
  }).toPass();
  await expect(page.locator('iframe')).toHaveCount(0);
  await expect.poll(() => page.workers()).toEqual([]);
  await expect(page.getByRole('button', { name: 'もう一度開く' })).toBeVisible();
});

test('続けて 20 回開け閉めしても、メモリに残らない', async ({ page }) => {
  await page.evaluate(async (bytes) => {
    for (let count = 0; count < 20; count += 1) {
      await window.pdfPage.open(bytes);
      await window.pdfPage.draw();
      window.pdfPage.close();
    }
  }, pdfs.japanese().toString('base64'));

  await expect(page.locator('iframe')).toHaveCount(0);
  await expect.poll(() => page.workers()).toEqual([]);
  await expect
    .poll(async () => {
      await page.requestGC();
      return page.evaluate(() => window.pdfPage.remaining());
    })
    .toBeLessThanOrEqual(2);
});

test('コードがハッシュと合わない部屋は動かない', async ({ page }) => {
  // アプリが読むときの確かめ (integrity) も外して、CSP だけで止まることを見る
  const changed = await startBuiltApp((path, content) => {
    if (path.includes('pdf-room')) return Buffer.concat([content, Buffer.from('\n//')]);
    if (!path.endsWith('.js')) return content;
    return Buffer.from(content.toString().replaceAll(/integrity:\w+,/g, ''));
  });
  try {
    await visit(page, changed.url);
    await loadPdfPage(page);
    await page.clock.install();
    const opening = open(page, pdfs.pages(1));
    await expect.poll(() => refused.length).toBeGreaterThan(0);
    expect(page.workers()).toEqual([]);
    await page.clock.fastForward(20_000);
    expect(await opening).toBe('stalled');
  } finally {
    await changed.stop();
  }
});

test('まとめたファイルがすり替わっていたら、部屋を作らない', async ({ page }) => {
  const changed = await startBuiltApp((path, content) =>
    path.includes('pdf-files') ? Buffer.concat([content, Buffer.from('x')]) : content,
  );
  try {
    await visit(page, changed.url);
    await loadPdfPage(page);
    expect(await open(page, pdfs.pages(1))).toBe('unavailable');
    await expect(page.locator('iframe')).toHaveCount(0);
  } finally {
    await changed.stop();
  }
});
