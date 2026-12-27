import { expect, type Page } from '@playwright/test';

/**
 * 画面を開く。CI の WebKit は、まれに、はじめの読み込みが止まったままになる。
 * 確かめたいのは開いた後なので、開くところだけをやり直す
 */
export async function visit(page: Page, url: string): Promise<void> {
  await expect(async () => {
    await page.goto(url, { timeout: 15_000 });
  }).toPass({ timeout: 60_000 });
}
