// いま全部売ったときの利益と税の目安 (docs/assets.md の「いま売ったときの税金」)。中身は架空のもの
import { expect, type Page, test } from '@playwright/test';
import type { Lot, Product } from '../packages/domain/src/library/index.ts';
import { fits, signUp } from './support/identity.ts';
import { fill, pressReady, tab } from './support/library.ts';
import { putProducts } from './support/put-products.ts';

test.beforeEach(async ({ page }) => {
  // 登録と鍵の計算を挟む
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 360, height: 800 });
});

const held = (
  name: string,
  asset: NonNullable<Product['asset']>,
  lots: readonly Omit<Lot, 'id'>[],
  more: Partial<Product> = {},
): Product => ({
  ...{ format: 1, kind: 'asset', name, warranties: [], documents: [], editedAt: 1 },
  asset,
  lots: lots.map((lot, index) => ({ id: String(index + 1).padStart(12, '0'), ...lot })),
  quotes: [{ on: '2026-12-25' as never, price: 1000, checkedAt: Date.now() }],
  ...more,
});
const HOLDINGS: readonly Product[] = [
  held('ほしぞら自動車', { type: 'stock-jp' }, [
    { holder: 'はると', account: 'きた証券', wrapper: 'specific', quantity: 3000, cost: 600 },
    { holder: 'みお', account: 'みなみ証券', wrapper: 'nisa-growth', quantity: 500, cost: 700 },
  ]),
  held('あおば電機', { type: 'stock-jp' }, [
    { holder: 'みお', account: 'みなみ証券', wrapper: 'specific', quantity: 200, cost: 1500 },
    { holder: 'はると', quantity: 10, cost: 900 },
    { holder: 'はると', account: 'きた証券', wrapper: 'general', quantity: 30 },
  ]),
  held('金地金', { type: 'gold' }, [
    { holder: 'はると', account: '貸金庫', quantity: 1, weight: 100, cost: 700 },
  ]),
];

/** どの幅でもはみ出さないことを確かめ、ASSET_SHOTS に置き場所を渡したときだけ、写真を撮る */
async function look(page: Page, name: string): Promise<void> {
  for (const width of [320, 1200, 360]) {
    await page.setViewportSize({ width, height: 800 });
    await fits(page);
  }
  const directory = process.env.ASSET_SHOTS;
  if (!directory) return;
  // 下の切り替えに隠れないように、縦を長くして撮る
  await page.setViewportSize({ width: 360, height: 2600 });
  const open = (isOpen: boolean) =>
    page.locator('main details').evaluateAll((all, isOpen) => {
      for (const each of all) (each as HTMLDetailsElement).open = isOpen;
    }, isOpen);
  await page.screenshot({ path: `${directory}/${name}-closed.png` });
  await open(true);
  await page.screenshot({ path: `${directory}/${name}.png` });
  await open(false);
  await page.setViewportSize({ width: 360, height: 800 });
}

test('利益と税の目安を、税の決まりごとに分けて出し、隠している間は損得も見せない', async ({
  page,
}) => {
  const { recoveryKey } = await signUp(page, 'e2e-490@example.com');
  await putProducts(page, recoveryKey, HOLDINGS);
  await page.reload();
  await tab(page, 'お金').click();
  const tax = page.getByRole('region', { name: 'いま売ったときの税金（目安）' });
  const figure = (name: string | RegExp) => tax.locator('dl > div').filter({ hasText: name });
  const open = () => tax.getByText('いま売ったときの税金（目安）').click();
  // 合計の帯の中で、畳んである
  await expect(figure('税金（20.315%）')).toBeHidden();
  await open();
  // はるとの得は 1,201,000 円、みおの損は 100,000 円
  await expect(figure('利益（NISA などを除く）')).toContainText('+1,101,000円');
  await expect(figure('税金（20.315%）')).toContainText('243,983円');
  await expect(figure('税引き後の利益')).toContainText('+857,017円');
  await expect(tax.getByRole('listitem').filter({ hasText: 'NISA' })).toContainText('+150,000円');
  await expect(tax.getByRole('listitem').filter({ hasText: '特別控除' })).toContainText(
    '+30,000円',
  );
  await tax.getByText('人ごとの内訳を見る').click();
  await expect(tax.getByRole('listitem').filter({ hasText: 'みお' })).toContainText(
    /[−-]100,000円.*税金 0円/s,
  );
  await look(page, '01-tax');

  // 数だけの注意書きを開くと、どの持ち分のことかが分かり、直す画面へ行ける
  const missing = page.locator('details').filter({ hasText: '買値の分からない持ち分 1 つを見る' });
  await missing.locator('summary').click();
  const lot = missing.getByRole('link');
  await expect(lot).toContainText('あおば電機');
  await expect(lot).toContainText('はると　きた証券　一般口座');
  await expect(lot).toContainText('買値がありません');
  await lot.click();
  await fill(page, { '買値（1 株、円）': '1000' });
  await pressReady(page, '保存する');
  await tab(page, 'お金').click();
  await expect(tax).toBeVisible();
  await expect(missing).toHaveCount(0);
  await open();

  // 「だれの分」に合わせる。1 人なら、内訳は要らない
  await page.getByRole('checkbox', { name: 'みお', exact: true }).check();
  await expect(figure('税金（20.315%）')).toContainText('0円');
  await expect(tax).not.toContainText('金融所得でないもの');
  await expect(tax).not.toContainText('人ごと');
  await page.getByRole('checkbox', { name: 'みお', exact: true }).uncheck();

  await tab(page, '設定').click();
  await page.getByRole('switch', { name: /金額を隠す/ }).click();
  await tab(page, 'お金').click();
  await open();
  await expect(figure('税引き後の利益')).toBeVisible();
  await expect(tax).not.toContainText(/\d円|[+−-]|人ごと/);
  await look(page, '02-hidden');
});
