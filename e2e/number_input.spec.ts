// 数の欄の、3 桁ごとのカンマ。カーソルの細かい動きは e2e/room/amount-field.spec.ts で、3 つのブラウザで試す。中身は架空のもの
import { expect, type Locator, type Page, test } from '@playwright/test';
import { fits, signUp } from './support/identity.ts';
import {
  button,
  fill,
  openDetails,
  pressReady,
  PRODUCTS,
  sent,
  startNew,
  tab,
  title,
} from './support/library.ts';

test.beforeEach(async ({ page }) => {
  // 登録と鍵の計算を挟む
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 390, height: 844 });
});

/** NUMBER_SHOTS に置き場所を渡したときだけ、写真を撮る */
async function look(page: Page, name: string): Promise<void> {
  await fits(page);
  const directory = process.env.NUMBER_SHOTS;
  if (directory) await page.screenshot({ path: `${directory}/${name}.png` });
}

/** カーソルを `|` で表した、欄の中身 */
const typed = (field: Locator) =>
  field.evaluate((input: HTMLInputElement) => {
    const at = input.selectionStart ?? 0;
    return `${input.value.slice(0, at)}|${input.value.slice(at)}`;
  });

async function press(page: Page, ...keys: string[]): Promise<void> {
  for (const key of keys) await page.keyboard.press(key);
}

test('製品の価格を、途中で足し引きして保存し、開き直しても、カンマは変更に数えない', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await signUp(page, 'e2e-411@example.com');
  await startNew(page);
  await openDetails(page);
  await fill(page, { 製品の名前: '架空の冷蔵庫' });
  const price = page.getByLabel('購入価格', { exact: true });
  await price.click();
  await page.keyboard.type('1234567');
  expect(await typed(price)).toBe('1,234,567|');
  // 途中に足す
  await press(page, 'ArrowLeft', 'ArrowLeft', 'ArrowLeft', 'ArrowLeft', '9');
  expect(await typed(price)).toBe('12,349|,567');
  // 途中を消し、カンマの隣でも消す
  await press(page, 'Backspace');
  expect(await typed(price)).toBe('1,234|,567');
  await press(page, 'ArrowRight', 'Backspace');
  expect(await typed(price)).toBe('123|,567');
  // 貼り付け
  await page.evaluate(() => navigator.clipboard.writeText('¥１2,89,50円'));
  await press(page, 'ControlOrMeta+a', 'ControlOrMeta+v');
  expect(await typed(price)).toBe('¥128,950円|');
  await look(page, 'product-price');
  await pressReady(page, '保存する');
  await expect(page.locator('.facts')).toContainText('128,950円');
  await sent(page);

  let writes = 0;
  await page.route(PRODUCTS, async (route) => {
    if (route.request().method() !== 'GET') writes += 1;
    await route.continue();
  });
  await tab(page, '編集').or(button(page, '編集')).click();
  await expect(price).toHaveValue('128,950');
  await price.click();
  await press(page, 'End', 'Backspace', '0');
  await expect(price).toHaveValue('128,950');
  await pressReady(page, '保存する');
  await expect(page.locator('.facts')).toContainText('128,950円');
  await sent(page);
  expect(writes).toBe(0);
});

test('持ち分の数と小数の買値、走行距離と間隔にもカンマが付き、開き直しても残る', async ({
  page,
}) => {
  await signUp(page, 'e2e-412@example.com');
  await tab(page, '一覧').click();
  await startNew(page, '資産');
  await fill(page, { 名前: 'ほしぞら自動車', 証券コード: '1234', だれのもの: 'はると' });
  await page.getByRole('radio', { name: '特定口座', exact: true }).check();
  const [count, cost] = [page.getByLabel('数（株）'), page.getByLabel('買値（1 株、円）')];
  await count.click();
  await page.keyboard.type('12000');
  await cost.click();
  await page.keyboard.type('2345.');
  await expect(cost).toHaveValue('2,345.');
  await page.keyboard.type('5');
  await expect(count).toHaveValue('12,000');
  await expect(cost).toHaveValue('2,345.5');
  // コードには付けない
  await expect(page.getByLabel('証券コード')).toHaveValue('1234');
  await count.scrollIntoViewIfNeeded();
  await look(page, 'asset-lot');
  await pressReady(page, '保存する');
  await expect(title(page, 'ほしぞら自動車')).toBeVisible();
  await page.getByRole('link', { name: /はるとの分.*を直す/ }).click();
  await expect(count).toHaveValue('12,000');
  await expect(cost).toHaveValue('2,345.5');
  await pressReady(page, '保存する');
  await expect(title(page, 'ほしぞら自動車')).toBeVisible();

  await tab(page, '一覧').click();
  await startNew(page, '車');
  await openDetails(page);
  await fill(page, { 名前: 'あおぞら号' });
  await pressReady(page, '保存する');
  await pressReady(page, '給油した');
  const odometer = page.getByLabel('走行距離（km）');
  await fill(page, { '量（L）': '32.5', 払った額: '5480' });
  await odometer.click();
  await page.keyboard.type('123456');
  await expect(odometer).toHaveValue('123,456');
  await odometer.scrollIntoViewIfNeeded();
  await look(page, 'odometer');
  await pressReady(page, '記録する');
  await expect(page.getByText(/の給油を記録しました。/)).toBeFocused();
  const fuel = page.getByRole('region', { name: '給油', exact: true });
  await fuel.getByText('給油の記録 1 件を見る').click();
  await fuel.locator('.rows').first().getByRole('link').click();
  await expect(odometer).toHaveValue('123,456');
  await expect(page.getByLabel('払った額')).toHaveValue('5,480');
  await sent(page);
});
