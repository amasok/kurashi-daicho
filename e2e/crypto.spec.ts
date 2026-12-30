// 暗号資産 (docs/assets.md の「暗号資産」)。中身は架空のもの
import { expect, type Page, test } from '@playwright/test';
import type { Product } from '../packages/domain/src/library/index.ts';
import { fits, signUp } from './support/identity.ts';
import { button, fill, pressReady, row, sent, startNew, tab, title } from './support/library.ts';
import { putProducts } from './support/put-products.ts';

test.beforeEach(async ({ page }) => {
  // 登録と鍵の計算を挟む
  test.setTimeout(180_000);
  page.setDefaultTimeout(15_000);
  await page.setViewportSize({ width: 390, height: 844 });
});

/** どの幅でもはみ出さないことを確かめ、ASSET_SHOTS に置き場所を渡したときだけ、写真を撮る */
async function look(page: Page, name: string): Promise<void> {
  const directory = process.env.ASSET_SHOTS;
  for (const width of [320, 1200, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(page.locator('.list-pane, .detail-pane')).toHaveCount(width > 1000 ? 2 : 1);
    await fits(page);
    if (directory) {
      await page.screenshot({ path: `${directory}/${name}-${String(width)}.png`, fullPage: true });
    }
  }
}
const section = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
const choose = (page: Page, name: string) => page.getByRole('radio', { name, exact: true }).check();
const main = (page: Page) => page.getByRole('main');

test('小数 8 桁の枚数で登録し、値段を入れ、買い増して、内訳で見る', async ({ page }) => {
  await signUp(page, 'e2e-456@example.com');
  await tab(page, '一覧').click();
  await startNew(page, '資産');
  await choose(page, '暗号資産');
  // 口座の区分・通貨・配当は聞かない。秘密鍵を入れないように書いてある
  await expect(page.getByRole('radio', { name: /NISA|特定口座|ドル/ })).toHaveCount(0);
  await expect(page.getByText(/復元用の単語（シードフレーズ）は/).first()).toBeVisible();
  await fill(page, {
    ...{ 名前: '架空コイン', 記号: 'KKK', '取引所・ウォレット': '架空取引所' },
    ...{ '数（KKK）': '0.001234567', '買値（1 枚、円）': '9000000' },
  });
  await look(page, '01-new');
  await pressReady(page, '保存する');
  await expect(page.getByRole('alert').getByText(/小数 8 桁までの数字/)).toBeVisible();
  await fill(page, { '数（KKK）': '0.00123456' });
  await pressReady(page, '保存する');
  await expect(title(page, '架空コイン')).toBeVisible();
  await expect(section(page, '持ち分')).toContainText('0.00123456 KKK');
  await expect(main(page)).not.toContainText('12.3456');

  await page.getByRole('link', { name: '値段を入れる' }).first().click();
  await fill(page, { '1 枚の値段（円）': '15,234,567' });
  await look(page, '02-price');
  await pressReady(page, '保存する');
  await expect(page.locator('.asset-totals')).toContainText('18,808円');
  await expect(page.locator('.asset-totals')).toContainText('+7,697円');

  await page.getByRole('link', { name: /の売買を足す$/ }).click();
  await fill(page, { '買った数（KKK）': '0.00000001', '買った値段（1 枚、円）': '15000000' });
  await look(page, '03-trade');
  await pressReady(page, '保存する');
  await expect(section(page, '持ち分')).toContainText('0.00123457 KKK');
  await look(page, '04-detail');

  // 1 枚が 1 円もしないもの
  await tab(page, '一覧').click();
  await startNew(page, '資産');
  await choose(page, '暗号資産');
  await choose(page, '1 円未満');
  await fill(page, {
    名前: '安いコイン',
    '数（枚）': '5000000',
    '買値（1 枚、円）': '0.0012345678',
  });
  await look(page, '05-cheap');
  await pressReady(page, '保存する');
  await expect(title(page, '安いコイン')).toBeVisible();
  await expect(section(page, '持ち分')).toContainText('5,000,000 枚');
  await expect(section(page, '持ち分')).toContainText('0.0012345678円');
  await sent(page);

  await tab(page, 'お金').click();
  await expect(section(page, '内訳')).toContainText('暗号資産');
  await look(page, '06-money');
});

test('「ほか」で登録したものを、持ち分・値段・売買を残したまま、暗号資産に替える', async ({
  page,
}) => {
  const { recoveryKey } = await signUp(page, 'e2e-457@example.com');
  const other: Product = {
    ...{ format: 1, kind: 'asset', name: '架空コイン', warranties: [], documents: [] },
    ...{ editedAt: 1, asset: { type: 'other', code: 'KKK' } },
    lots: [{ id: '000000000001', holder: 'はると', quantity: 0.5, cost: 9_000_000 }],
    trades: [
      {
        ...{ id: '000000000002', lotId: '000000000001', on: '2026-03-01' as never, kind: 'buy' },
        ...{ quantity: 0.25, price: 12_000_000 },
      },
    ],
    quotes: [{ on: '2026-12-25' as never, price: 15_000_000, checkedAt: Date.now() }],
  };
  await putProducts(page, recoveryKey, [other]);
  await page.reload();
  await tab(page, '一覧').click();
  await row(page, '架空コイン').click();
  await expect(page.locator('.asset-totals')).toContainText('11,250,000円');
  await button(page, '編集').click();
  await choose(page, '暗号資産');
  await expect(page.getByText(/そのまま残ります。/)).toBeVisible();
  await expect(page.getByRole('radio', { name: '1 円未満' })).toHaveCount(0);
  await look(page, '07-change');
  await pressReady(page, '保存する');
  await expect(title(page, '架空コイン')).toBeVisible();
  await expect(main(page)).toContainText('暗号資産');
  await expect(page.locator('.asset-totals')).toContainText('11,250,000円');
  await expect(section(page, '持ち分')).toContainText('0.75 KKK');
  await sent(page);
  await look(page, '08-changed');
});
