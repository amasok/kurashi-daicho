import { expect, type Page } from '@playwright/test';
import { button, pressReady } from './library.ts';
import { openNewDocument } from './photos.ts';

/** 書類を足す画面で、PDF を選んだことにする */
export async function pickPdf(page: Page, buffer: Buffer, name = '取扱説明書.pdf'): Promise<void> {
  await page.getByLabel('PDF', { exact: true }).setInputFiles({
    name,
    mimeType: 'application/pdf',
    buffer,
  });
}

/** 製品の画面から PDF を足し、製品の画面に戻る */
export async function addPdf(
  page: Page,
  buffer: Buffer,
  { pages = 1, type = '説明書' } = {},
): Promise<void> {
  await openNewDocument(page);
  await button(page, type).click();
  await pickPdf(page, buffer);
  await expect(page.getByRole('heading', { name: '選んだ PDF' })).toBeVisible();
  await pressReady(page, `${String(pages)} ページを保存する`);
  await expect(button(page, '編集')).toBeVisible();
}

/** 描いた PDF の真ん中の、赤の濃さ */
export async function redOf(page: Page, name: string): Promise<number> {
  const canvas = page.getByRole('img', { name, exact: true });
  await expect(canvas).toBeVisible({ timeout: 20_000 });
  return canvas.evaluate((element) => {
    const drawn = element as HTMLCanvasElement;
    const copy = new OffscreenCanvas(drawn.width, drawn.height);
    const context = copy.getContext('2d');
    context?.drawImage(drawn, 0, 0);
    const middle = [Math.floor(drawn.width / 2), Math.floor(drawn.height / 2)] as const;
    return context?.getImageData(...middle, 1, 1).data[0] ?? -1;
  });
}
