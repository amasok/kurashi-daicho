// 現金・預金 (docs/assets.md の「現金・預金」)。中身は架空のもの
import { expect, type Page, test } from '@playwright/test';
import type { Product } from '../packages/domain/src/library/index.ts';
import { fits, signUp } from './support/identity.ts';
import { button, fill, pressReady, row, sent, startNew, tab, title } from './support/library.ts';
import { putProducts } from './support/put-products.ts';

test.beforeEach(async ({ page }) => {
  // 登録と鍵の計算を挟む
  test.setTimeout(180_000);
  page.setDefaultTimeout(15_000);
  await page.setViewportSize({ width: 360, height: 800 });
});

/** どの幅でもはみ出さないことを確かめ、ASSET_SHOTS に置き場所を渡したときだけ、写真を撮る */
async function look(page: Page, name: string): Promise<void> {
  const directory = process.env.ASSET_SHOTS;
  for (const width of [320, 1200, 360]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(page.locator('.list-pane, .detail-pane')).toHaveCount(width > 1000 ? 2 : 1);
    await fits(page);
  }
  if (directory) await page.screenshot({ path: `${directory}/${name}.png`, fullPage: true });
}
const section = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
const totals = (page: Page) => page.locator('.asset-totals');
const main = (page: Page) => page.getByRole('main');
const daysAgo = (days: number) =>
  new Date(Date.now() - days * 24 * 60 * 60_000).toISOString().slice(0, 10) as never;

const STOCK: Product = {
  ...{ format: 1, kind: 'asset', name: 'ほしぞら自動車', warranties: [], documents: [] },
  ...{ editedAt: 1, asset: { type: 'stock-jp', region: '日本' } },
  lots: [{ id: '000000000001', holder: 'みお', quantity: 100, cost: 2000, account: '架空証券' }],
  quotes: [{ on: daysAgo(1), price: 3000, checkedAt: Date.now() }],
};
const SAVINGS: Product = {
  ...{ format: 5, kind: 'asset', name: '貯金', warranties: [], documents: [] },
  ...{ editedAt: 1, asset: { type: 'cash', holder: 'みお' } },
  balances: [
    { on: daysAgo(70), amount: 520_000, checkedAt: 1 },
    { on: daysAgo(40), amount: 610_000, checkedAt: 2 },
    { on: daysAgo(9), amount: 580_000, checkedAt: Date.now() - 9 * 24 * 60 * 60_000 },
  ],
};

test('口座の名前・持ち主・残高だけで登録し、入れ直すと、前との差が出る', async ({ page }) => {
  await signUp(page, 'e2e-483@example.com');
  await tab(page, '一覧').click();
  await startNew(page, '資産');
  // 種類を替える前に打ったメモは、隠れたまま保存しない
  await button(page, 'くわしく入れる').click();
  await page.getByLabel('メモ', { exact: true }).fill('架空のメモ');
  await page.getByRole('radio', { name: '現金・預金', exact: true }).check();
  await expect(page.getByLabel('メモ', { exact: true })).toBeVisible();
  await page.getByLabel('メモ', { exact: true }).fill('');
  await expect(page.getByLabel('メモ', { exact: true })).toBeHidden();
  // 持ち分・値段・配当は聞かず、口座番号を入れないように書いてある
  await expect(main(page).getByLabel(/買値|株数|証券コード|セクター/)).toHaveCount(0);
  await expect(main(page)).toContainText('口座番号');
  await fill(page, { 口座の名前: '生活費', だれのもの: 'はると', '残高（円）': '350,000' });
  await look(page, '01-new');
  await fill(page, { '残高（円）': '-1' });
  await pressReady(page, '保存する');
  await expect(page.getByRole('alert').getByText(/円の数字だけで入れて/)).toBeVisible();
  await fill(page, { '残高（円）': '350,000' });
  await pressReady(page, '保存する');
  await expect(title(page, '生活費')).toBeVisible();
  await expect(totals(page)).toContainText('350,000円');
  await expect(main(page)).not.toContainText(/持ち分|配当|評価額/);

  await page.getByRole('link', { name: '残高を入れる' }).first().click();
  await fill(page, { '残高（円）': '0' });
  await expect(main(page)).toContainText('前との差は');
  await expect(main(page)).toContainText('置き換えます');
  await pressReady(page, '保存する');
  await expect(totals(page)).toContainText('0円');
  await sent(page);

  // 種類は替えられない
  await button(page, '編集').click();
  await expect(main(page)).toContainText('ほかの種類に替えられません');
  await expect(page.getByRole('radio', { name: '日本株', exact: true })).toHaveCount(0);
});

test('お金の合計と内訳に入り、図から外せる。古い残高は、資産の更新に出る', async ({ page }) => {
  const { recoveryKey } = await signUp(page, 'e2e-484@example.com');
  await putProducts(page, recoveryKey, [STOCK, SAVINGS]);
  await page.reload();
  await tab(page, '一覧').click();
  await row(page, '貯金').click();
  await expect(totals(page)).toContainText('580,000円');
  await expect(totals(page)).toContainText('-30,000円');
  await expect(section(page, '残高')).toContainText('残高の移り変わり');
  await look(page, '02-detail');

  await tab(page, 'お金').click();
  await expect(main(page)).toContainText('880,000円');
  await expect(section(page, '内訳')).toContainText('現金・預金');
  await expect(section(page, '内訳')).toContainText('580,000円66%');
  await look(page, '03-money');
  const map = page.getByRole('group', { name: '内訳のヒートマップ' });
  const inMap = page.getByLabel('図に現金・預金を入れる');
  await expect(inMap).toBeChecked();
  await expect(map).toContainText('貯金');
  await inMap.uncheck();
  await expect(map).not.toContainText('貯金');
  // 合計は変わらない
  await expect(main(page)).toContainText('880,000円');
  await page.reload();
  await expect(inMap).not.toBeChecked();

  await page.getByRole('link', { name: /更新が要る|資産の更新/ }).click();
  await page.getByRole('link', { name: /貯金/ }).click();
  await fill(page, { '残高（円）': '600000' });
  await expect(main(page)).toContainText('+20,000円');
  await pressReady(page, '保存する');
  await expect(main(page)).not.toContainText('貯金');
  await sent(page);
});
