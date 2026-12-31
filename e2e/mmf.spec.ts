// MMF (docs/assets.md の「MMF」)。中身は架空のもの
import { expect, type Page, test } from '@playwright/test';
import { fits, signUp } from './support/identity.ts';
import {
  button,
  fill,
  hideAmounts,
  pressReady,
  row,
  sent,
  startNew,
  tab,
  title,
} from './support/library.ts';

/** どの幅でもはみ出さないことを確かめ、ASSET_SHOTS に置き場所を渡したときだけ、写真を撮る */
async function look(page: Page, name: string): Promise<void> {
  const directory = process.env.ASSET_SHOTS;
  for (const width of [320, 1200, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(page.locator('.list-pane, .detail-pane')).toHaveCount(width > 1000 ? 2 : 1);
    await fits(page);
  }
  if (directory) await page.screenshot({ path: `${directory}/${name}.png`, fullPage: true });
}
const section = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
const totals = (page: Page) => page.locator('.asset-totals');
const main = (page: Page) => page.getByRole('main');

test('残高だけで登録し、利回り・払った額・分配金・新しい残高を入れる。隠すと、額が出ない', async ({
  page,
}) => {
  // 登録と鍵の計算を挟む
  test.setTimeout(180_000);
  page.setDefaultTimeout(15_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await signUp(page, 'e2e-494@example.com');
  await tab(page, '一覧').click();
  await startNew(page, '資産');
  await page.getByRole('radio', { name: 'MMF', exact: true }).check();
  await expect(main(page).getByLabel(/買値|株数|口数|証券コード|セクター/)).toHaveCount(0);
  await page.getByRole('radio', { name: 'ドル', exact: true }).check();
  await fill(page, { 口座の名前: 'ほしぞら MMF', だれのもの: 'はると', '残高（ドル）': '1000' });
  await look(page, '01-new');
  await pressReady(page, '保存する');
  await expect(title(page, 'ほしぞら MMF')).toBeVisible();
  await expect(totals(page)).toContainText('1,000ドル');
  await expect(section(page, '取得額との差')).toContainText('円で払った額を入れると');
  await sent(page);

  // 利回りと、円で払った額
  await button(page, '編集').click();
  await expect(main(page)).toContainText('ほかの種類に替えられません');
  await fill(page, { '年の利回り（%、なくてもよい）': '12' });
  await fill(page, { '円で払った額（円、なくてもよい）': '100000' });
  await expect(main(page)).toContainText('の残高（1,000ドル）の分として');
  await look(page, '02-edit');
  await pressReady(page, '保存する');
  await expect(section(page, '分配金')).toContainText('12%');
  await expect(section(page, '分配金')).toContainText('120ドル');
  await expect(section(page, '取得額との差')).toContainText('100,000円');
  await sent(page);

  // 再投資された分配金を足すまでは、増えた残高の取得額は分からない
  await page.getByRole('link', { name: '残高を入れる' }).first().click();
  await fill(page, { '残高（ドル）': '1008' });
  await expect(main(page)).toContainText('+8ドル');
  await pressReady(page, '保存する');
  await expect(totals(page)).toContainText('1,008ドル');
  await expect(section(page, '取得額との差')).toContainText('差を出していません');
  await sent(page);
  await look(page, '03-moved');

  await button(page, '編集').click();
  await page.getByLabel('この額のまま、いまの残高の分にする').check();
  await pressReady(page, '保存する');
  await expect(section(page, '取得額との差')).toContainText('100,000円');
  await sent(page);

  await page.getByRole('link', { name: '分配金を足す' }).click();
  await fill(page, { '分配金（ドル、税を引く前）': '10.04' });
  await fill(page, { '手取りの合計（ドル、なくてもよい）': '8' });
  await look(page, '04-distribution');
  await pressReady(page, '保存する');
  await expect(section(page, '分配金')).toContainText('入った分配金 1 件を見る');
  await sent(page);
  await look(page, '05-detail');

  await tab(page, 'お金').click();
  await expect(section(page, '内訳')).toContainText('MMF');
  await page
    .getByText(/いま売ったときの/)
    .first()
    .click();
  await expect(main(page)).toContainText('20.315%');
  await look(page, '06-money');
  await page
    .getByRole('link', { name: /配当の予定/ })
    .first()
    .click();
  await expect(main(page)).toContainText('ほしぞら MMF');
  await look(page, '07-dividends');

  await tab(page, '設定').click();
  await hideAmounts(page);
  await tab(page, '一覧').click();
  await row(page, 'ほしぞら MMF').click();
  await expect(totals(page)).toContainText('•••ドル');
  await expect(section(page, '分配金')).toContainText('12%');
  await page.getByText('入った分配金 1 件を見る').click();
  await expect(main(page)).not.toContainText(/1,008|100,000|10\.04|120ドル|8ドル/);
  await look(page, '08-hidden');
});
