import { expect, type Page, test } from '@playwright/test';
import { loadPdfPage, startBuiltApp } from './support/built.ts';
import * as pdfs from './support/pdfs.ts';
import { type RecordingServer, startOtherSite } from './support/server.ts';
import { visit } from './support/visit.ts';

// PDF を読む画面の部品

test.use({ viewport: { width: 390, height: 844 } });

let app: RecordingServer;
let other: RecordingServer;

test.beforeEach(async ({ page }) => {
  [app, other] = await Promise.all([startBuiltApp(), startOtherSite()]);
  await visit(page, app.url);
  await loadPdfPage(page);
});
test.afterEach(async () => {
  await Promise.all([app.stop(), other.stop()]);
});

const show = (page: Page, pdf: Buffer) =>
  page.evaluate((bytes) => {
    window.pdfPage.show(bytes, '説明書');
  }, pdf.toString('base64'));
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const picture = (page: Page, number: number) =>
  page.getByRole('img', { name: `説明書 ${String(number)} ページ` });
/** 画面に出ている絵の、横の画素数と左上の色 */
const look = (page: Page) =>
  page.locator('.pdf-page canvas').evaluate((canvas: HTMLCanvasElement) => {
    const context = new OffscreenCanvas(1, 1).getContext('2d');
    context?.drawImage(canvas, 0, 0);
    return { width: canvas.width, red: context?.getImageData(0, 0, 1, 1).data[0] };
  });

test('ページを送り、端では止まる', async ({ page }) => {
  await show(page, pdfs.pages(3));
  await expect(picture(page, 1)).toBeVisible();
  await expect(page.getByText('1 / 3')).toBeVisible();
  await expect(button(page, '前のページ')).toHaveAttribute('aria-disabled', 'true');

  // 続けて押しても、最後に頼んだページが出る
  await button(page, '次のページ').click();
  await button(page, '次のページ').click();

  await expect(picture(page, 3)).toBeVisible();
  await expect(page.getByText('3 / 3')).toBeVisible();
  expect((await look(page)).red).toBe(60);
  await expect(button(page, '次のページ')).toHaveAttribute('aria-disabled', 'true');
});

test('拡大すると描き直し、はみ出した所は動かして見られる', async ({ page }) => {
  await show(page, pdfs.pages(1));
  await expect(picture(page, 1)).toBeVisible();
  const { width } = await look(page);

  await button(page, '拡大').click();
  await button(page, '拡大').click();

  await expect(page.getByText('200%')).toBeVisible();
  await expect.poll(async () => (await look(page)).width).toBe(width * 2);
  const area = page.getByRole('region', { name: '説明書' });
  expect(await area.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
  // 下のボタンは、いつも見える
  await expect(button(page, '次のページ')).toBeInViewport();
});

test('リンクは、行き先を見せて確かめてから、新しいタブで開く', async ({ context, page }) => {
  const target = `${other.url}/linked?a=1`;
  await show(page, pdfs.linked([target]));

  await page.getByRole('button', { name: /^リンク/ }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText(target);
  await dialog.getByRole('button', { name: 'やめる' }).click();
  await expect(dialog).toBeHidden();
  expect(other.requests).toEqual([]);

  await page.getByRole('button', { name: /^リンク/ }).click();
  const opening = context.waitForEvent('page');
  await dialog.getByRole('link', { name: '開く' }).click();
  const opened = await opening;
  await expect.poll(() => other.requests).toContain('/linked');
  expect(await opened.evaluate(() => window.opener === null)).toBe(true);
});

test('開けないわけと、出せなかった画像があることを伝える', async ({ page }) => {
  await show(page, pdfs.locked());
  await expect(page.getByRole('alert')).toHaveText('パスワードの付いた PDF は開けません。');
  await expect(button(page, 'もう一度開く')).toHaveCount(0);

  await show(page, pdfs.hugeImage(60_000));
  await expect(page.getByText('このページには、出せなかった画像があります。')).toBeVisible();
});

test('画面を閉じると、部屋を捨てる', async ({ page }) => {
  await show(page, pdfs.pages(2));
  await expect(picture(page, 1)).toBeVisible();
  await expect(page.locator('iframe')).toHaveCount(1);

  await page.evaluate(() => {
    window.pdfPage.hide();
  });

  await expect(page.locator('iframe')).toHaveCount(0);
  await expect.poll(() => page.workers()).toEqual([]);
});
