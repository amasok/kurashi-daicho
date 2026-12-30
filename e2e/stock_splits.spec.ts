// 株式分割と併合 (docs/assets.md の A-12)。中身は架空のもの
import { expect, type Page, test } from '@playwright/test';
import { fits, signUp } from './support/identity.ts';
import { button, fill, pressReady, sent, startNew, tab, title } from './support/library.ts';

test.beforeEach(async ({ page }) => {
  // 登録と鍵の計算を挟む
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 390, height: 844 });
});

/** どの幅でもはみ出さないことを確かめ、ASSET_SHOTS に置き場所を渡したときだけ、写真を撮る */
async function look(page: Page, name: string): Promise<void> {
  const directory = process.env.ASSET_SHOTS;
  for (const width of [320, 1200, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(page.locator('.list-pane, .detail-pane')).toHaveCount(width > 1000 ? 2 : 1);
    await fits(page);
    const cut = await page.evaluate(() =>
      Array.from(document.querySelectorAll('.field, .rows li, .button, .check-row, .split-lot'))
        .filter((element) => element.scrollWidth > element.clientWidth + 1)
        .map(({ className }) => className),
    );
    expect(cut, `${name} ${String(width)}`).toEqual([]);
    if (directory) {
      await page.screenshot({ path: `${directory}/${name}-${String(width)}.png`, fullPage: true });
    }
  }
}

const section = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
const totals = (page: Page) => page.locator('.asset-totals');
const splits = (page: Page) => section(page, '株式分割・併合');
const lots = (page: Page) => page.locator('.split-lot');
const dayFrom = (page: Page, days: number) =>
  page.evaluate((count) => new Date(Date.now() + count * 864e5).toLocaleDateString('sv-SE'), days);

async function addPrice(page: Page, price: string, on: string): Promise<void> {
  await tab(page, '値段を入れる').click();
  await fill(page, { '1 株の値段（円）': price, いつの値段か: on });
  await pressReady(page, '保存する');
  await expect(tab(page, '値段を入れる')).toBeVisible();
}

test('分割と併合を入れ、前と後を確かめ、予定を消し、取り消す', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await signUp(page, 'e2e-470@example.com');
  await tab(page, '一覧').click();
  await startNew(page, '資産');
  await fill(page, { 名前: 'ほしぞら自動車', だれのもの: 'はると', '数（株）': '105' });
  await fill(page, { '買値（1 株、円）': '3000' });
  await pressReady(page, '保存する');
  await expect(title(page, 'ほしぞら自動車')).toBeVisible();
  await addPrice(page, '2500', await dayFrom(page, -80));
  await addPrice(page, '3600', await dayFrom(page, -40));
  await expect(totals(page)).toContainText('378,000円');

  // 1 → 5。買った額も評価額も変わらない
  await page.getByRole('link', { name: '分割・併合を入れる' }).click();
  await fill(page, { 効力が出る日: await dayFrom(page, -20), '後の数（株）': '5' });
  await expect(lots(page)).toContainText('105 株');
  await expect(lots(page)).toContainText('525 株');
  await expect(lots(page)).toContainText('600円');
  await look(page, '01-split');
  await pressReady(page, '保存する');
  await expect(section(page, '持ち分')).toContainText('525 株');
  await expect(section(page, '持ち分')).toContainText('平均の買値 600円');
  await expect(totals(page)).toContainText('378,000円');
  await sent(page);
  await addPrice(page, '750', await dayFrom(page, -1));
  await expect(totals(page)).toContainText('393,750円');
  await page
    .getByText(/件.*を見る/)
    .first()
    .click();
  await expect(page.getByRole('main')).toContainText('株式分割 1 → 5');
  await look(page, '02-after');

  // 先の日付の併合は、予定として見せるだけ
  await page.getByRole('link', { name: '分割・併合を入れる' }).click();
  await fill(page, { 効力が出る日: await dayFrom(page, 40) });
  await fill(page, { '前の数（株）': '10', '後の数（株）': '1' });
  await expect(page.getByRole('main')).toContainText('端数は切り捨てます');
  await look(page, '03-coming');
  await pressReady(page, '保存する');
  await expect(splits(page)).toContainText('予定');
  await expect(section(page, '持ち分')).toContainText('525 株');
  await look(page, '04-planned');
  await splits(page)
    .getByRole('link', { name: /10 株 → 1 株の株式併合/ })
    .click();
  await pressReady(page, 'この予定を消す');
  await pressReady(page, '消す');
  await expect(splits(page)).not.toContainText('予定');

  // 比率を直すと、端数の出た持ち分だけ、証券会社の数を聞く
  await splits(page)
    .getByRole('link', { name: /1 株 → 5 株の株式分割/ })
    .click();
  await fill(page, { '前の数（株）': '10', '後の数（株）': '1' });
  const count = page.getByLabel('分割の直後の数（株）');
  await expect(count).toHaveValue('10');
  await fill(page, { '分割の直後の数（株）': '50' });
  await expect(page.locator('.trade-preview')).toBeVisible();
  await fill(page, { '分割の直後の数（株）': '11' });
  await expect(lots(page)).toContainText('11 株');
  await look(page, '05-fraction');
  // 権利落ち日を過ぎていれば、効力が出る日が明日でも、すぐ反映するので、同じように確かめる
  await fill(page, { 効力が出る日: await dayFrom(page, 1) });
  await expect(count).toHaveValue('10');
  await expect(page.getByLabel(/もう分割の後の数/)).toBeVisible();
  await button(page, '戻る').click();

  await splits(page)
    .getByRole('link', { name: /1 株 → 5 株の株式分割/ })
    .click();
  await pressReady(page, 'この記録を取り消す');
  await pressReady(page, '取り消す');
  await expect(section(page, '持ち分')).toContainText('105 株');
  await expect(section(page, '持ち分')).toContainText('買値 3,000円');
  await sent(page);
  await page.reload();
  expect(errors).toEqual([]);
});
