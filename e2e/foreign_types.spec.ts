// 前からの「海外株・ETF」を、海外株と ETF に選び直す (docs/assets.md の A-9)。中身は架空のもの
import { expect, type Page, test } from '@playwright/test';
import type { Product } from '../packages/domain/src/library/index.ts';
import { fits, signUp } from './support/identity.ts';
import { button, fill, pressReady, row, sent, startNew, tab, title } from './support/library.ts';
import { putProducts } from './support/put-products.ts';

test.beforeEach(async ({ page }) => {
  // 登録と鍵の計算を挟む
  test.setTimeout(180_000);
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

/** 分ける前の画面が書いた形 */
const old = (name: string, price: number, more: Partial<Product> = {}): Product => ({
  ...{ format: 1, kind: 'asset', name, warranties: [], documents: [], editedAt: 1 },
  asset: { type: 'stock-foreign', region: '米国' },
  lots: [{ id: '000000000001', holder: 'はると', quantity: 10, cost: price }],
  quotes: [{ on: '2026-12-25' as never, price, checkedAt: Date.now() }],
  ...more,
});
const chooser = (page: Page) => page.getByRole('region', { name: '海外株か ETF か' });

test('前からの「海外株・ETF」は、値を変えずに 1 度だけ選び直せる。選ばなくても使える', async ({
  page,
}) => {
  const { recoveryKey } = await signUp(page, 'e2e-420@example.com');
  await putProducts(page, recoveryKey, [
    old('あおぞら海外', 24_000),
    old('みずうみ指数', 80_000),
    old('こもれび物産', 5000, {
      benefits: [
        {
          ...{ id: '000000000002', name: '架空の券', kind: 'amount', months: [3] },
          steps: [{ quantity: 1, value: 1000 }],
        },
      ],
    }),
  ]);
  await page.reload();
  await tab(page, 'お金').click();
  const groups = page.locator('.asset-groups');
  await expect(groups).toContainText('海外株・ETF');
  await expect(page.getByText('まだ分けていないものです')).toBeVisible();
  await look(page, '01-money-before');

  await tab(page, '一覧').click();
  await row(page, 'みずうみ指数').click();
  await look(page, '02-choose');
  await chooser(page).getByRole('button', { name: 'ETF', exact: true }).click();
  await expect(page.getByText('種類を「ETF」にしました。')).toBeVisible();
  await expect(chooser(page)).toHaveCount(0);
  await expect(page.locator('.asset-totals')).toContainText('800,000円');
  await sent(page);
  await look(page, '03-chosen');

  // 株主優待があるものは、ETF にできない
  await tab(page, '一覧').click();
  await row(page, 'こもれび物産').click();
  await expect(chooser(page).getByRole('button', { name: 'ETF', exact: true })).toHaveCount(0);
  await expect(chooser(page)).toContainText('ETF にはできません');
  await chooser(page).getByRole('button', { name: '海外株', exact: true }).click();
  await expect(chooser(page)).toHaveCount(0);

  // 編集で保存しても、選んだことにはならない
  await tab(page, '一覧').click();
  await row(page, 'あおぞら海外').click();
  await button(page, '編集').click();
  await expect(page.getByRole('radio', { name: '海外株・ETF（前のまま）' })).toBeChecked();
  await look(page, '04-edit');
  await fill(page, { 名前: 'あおぞら世界' });
  await pressReady(page, '保存する');
  await expect(title(page, 'あおぞら世界')).toBeVisible();
  await expect(chooser(page)).toBeVisible();
  await sent(page);

  await page.reload();
  await tab(page, 'お金').click();
  await expect(groups).toContainText('海外株・ETF');
  await expect(groups.getByText('ETF', { exact: true })).toBeVisible();
  await expect(groups.getByText('海外株', { exact: true })).toBeVisible();
  await look(page, '05-money-after');
});

test('新しく足すときは、海外株と ETF を分けて選ぶ。レートは、持ち物に関係なく端末に控える', async ({
  page,
}) => {
  const asked: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/api/rates')) asked.push(request.url());
  });
  await signUp(page, 'e2e-421@example.com');
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('torisetsu-rates')))
    .toContain('["2026-12-29",16279]');
  expect(asked.map((url) => new URL(url).pathname + new URL(url).search)).toEqual(['/api/rates']);

  await tab(page, '一覧').click();
  await startNew(page, '資産');
  await expect(page.getByRole('radio', { name: /前のまま/ })).toHaveCount(0);
  await page.getByRole('radio', { name: 'ETF', exact: true }).check();
  await look(page, '06-new');
  await fill(page, { 名前: 'みずうみ指数', '数（株）': '10' });
  await pressReady(page, '保存する');
  await expect(title(page, 'みずうみ指数')).toBeVisible();
  await expect(chooser(page)).toHaveCount(0);
  await expect(page.getByRole('main')).toContainText('ETF');
});
