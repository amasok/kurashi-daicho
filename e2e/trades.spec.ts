// 売買の記録 (docs/assets.md の A-5)。中身は架空のもの
import { expect, type Page, test } from '@playwright/test';
import { fits, signUp } from './support/identity.ts';
import {
  button,
  fill,
  pressReady,
  row,
  secondDevice,
  sent,
  startNew,
  tab,
  title,
} from './support/library.ts';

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
      Array.from(document.querySelectorAll('.field, .payment, .rows li, .button, .chips label'))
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
const choose = (page: Page, name: string) => page.getByRole('radio', { name, exact: true }).check();
const trade = (page: Page) => page.getByRole('link', { name: /の売買を足す$/ });
const preview = (page: Page) => page.locator('.trade-preview');
const dayBefore = (page: Page, days: number) =>
  page.evaluate((count) => new Date(Date.now() - count * 864e5).toLocaleDateString('sv-SE'), days);

async function addPrice(page: Page, unit: string, price: string, on: string): Promise<void> {
  await tab(page, '値段を入れる').click();
  await fill(page, { [`${unit}の値段（円）`]: price, いつの値段か: on });
  await pressReady(page, '保存する');
  await expect(tab(page, '値段を入れる')).toBeVisible();
}

/** 100 株を 1,000 円で持っている */
async function startStock(page: Page): Promise<void> {
  await tab(page, '一覧').click();
  await startNew(page, '資産');
  await fill(page, { 名前: 'ほしぞら自動車', だれのもの: 'はると', '数（株）': '100' });
  await fill(page, { '買値（1 株、円）': '1000' });
  await pressReady(page, '保存する');
  await expect(title(page, 'ほしぞら自動車')).toBeVisible();
}

async function buy(page: Page, count: string, price: string, on: string): Promise<void> {
  await trade(page).click();
  await fill(page, { 買った日: on, '買った数（株）': count, '買った値段（1 株、円）': price });
  await pressReady(page, '保存する');
  await expect(trade(page)).toBeVisible();
}

test('買い増して、一部を売り、実際の数に合わせる。直して、消して、隠せる', async ({ page }) => {
  await signUp(page, 'e2e-210@example.com');
  const errors: string[] = [];
  page.on('pageerror', ({ message }) => errors.push(message));
  await startStock(page);
  // 売買がまだなくても、残せることが分かる。はじめの分から、持ち分を直せる
  await expect(page.getByRole('heading', { name: '売買の記録' })).toBeVisible();
  await expect(trade(page)).toHaveCount(1);
  await page.getByText(/^1 件.*を見る/).click();
  await sent(page);
  await look(page, '00-no-trades');
  await page.getByRole('link', { name: /はじめの分（日付なし）.*100 株.*1,000円/s }).click();
  await expect(page.getByLabel('数（株）')).toHaveValue('100');
  await button(page, '戻る').click();
  await addPrice(page, '1 株', '1800', await dayBefore(page, 90));
  await addPrice(page, '1 株', '2100', await dayBefore(page, 45));
  await addPrice(page, '1 株', '2500', await dayBefore(page, 0));

  await trade(page).click();
  await fill(page, { 買った日: await dayBefore(page, 60) });
  await fill(page, { '買った数（株）': '100', '買った値段（1 株、円）': '2,000' });
  await expect(preview(page)).toContainText('200 株');
  await expect(preview(page)).toContainText('1,500円');
  await look(page, '01-buy');
  await pressReady(page, '保存する');
  await expect(section(page, '持ち分')).toContainText('200 株');
  await expect(section(page, '持ち分')).toContainText('平均の買値 1,500円');
  await expect(totals(page)).toContainText('+200,000円');

  await trade(page).click();
  await choose(page, '一部を売った');
  await fill(page, { 売った日: await dayBefore(page, 20), '売った数（株）': '250' });
  await pressReady(page, '保存する');
  await expect(page.getByRole('alert').getByText(/持っている数より多く売る/)).toBeVisible();
  await fill(page, { '売った数（株）': '50', '売った値段（1 株、円）': '2300' });
  await expect(preview(page)).toContainText('+40,000円');
  await look(page, '02-sell');
  await pressReady(page, '保存する');
  await expect(section(page, '持ち分')).toContainText('150 株');

  const chart = section(page, '1 株の値段');
  await expect(chart.getByRole('img')).toHaveAccessibleName(/買った日は.*売った日は/s);
  await expect(chart).toContainText('売った日');

  await trade(page).click();
  await choose(page, '実際の数に合わせる');
  await fill(page, { '実際の数（株）': '160' });
  await look(page, '03-adjust');
  await pressReady(page, '保存する');
  await expect(section(page, '持ち分')).toContainText('160 株');
  await page.getByText(/^4 件.*を見る/).click();
  await sent(page);
  await look(page, '04-history');

  // 直すと、その後の数と平均も変わる
  await page.getByRole('link', { name: /の数に合わせた/ }).click();
  await look(page, '05-edit');
  await pressReady(page, 'この記録を消す');
  await pressReady(page, '消す');
  await expect(section(page, '持ち分')).toContainText('150 株');
  await page.getByText(/^3 件.*を見る/).click();
  await page.getByRole('link', { name: /に買った.*100 株/s }).click();
  await fill(page, { '買った値段（1 株、円）': '3000' });
  await pressReady(page, '保存する');
  await expect(section(page, '持ち分')).toContainText('平均の買値 2,000円');

  // 始まりの数を直す所だと分かる
  await page.getByRole('link', { name: /150 株）を直す$/ }).click();
  await expect(page.getByLabel('始まりの数（株）')).toHaveValue('100');
  await look(page, '06-edit-lot');
  await button(page, '戻る').click();

  await tab(page, '設定').click();
  await page.getByRole('switch', { name: /金額を隠す/ }).click();
  await tab(page, '一覧').click();
  await row(page, 'ほしぞら自動車').click();
  await page.getByText(/^3 件.*を見る/).click();
  await expect(page.getByRole('main')).not.toContainText(/\d(円| 株(?!の|あたり))/);
  await expect(page.locator('.chart-mark')).toHaveCount(0);
  await look(page, '07-hidden');
  await trade(page).click();
  await fill(page, { '買った数（株）': '7' });
  await expect(preview(page)).not.toContainText(/\d/);
  await look(page, '08-hidden-buy');
  expect(errors).toEqual([]);
});

test('全部売ると、合計から外れる。金を買い増して分割しても、買った額は変わらない', async ({
  page,
}) => {
  await signUp(page, 'e2e-211@example.com');
  await startStock(page);
  await trade(page).click();
  await choose(page, '一部を売った');
  await fill(page, { '売った数（株）': '100', '売った値段（1 株、円）': '1500' });
  await pressReady(page, '保存する');
  await expect(page.getByText('いまは、1 つも持っていません。')).toBeVisible();
  await expect(totals(page)).toHaveCount(0);
  await look(page, '11-sold-out');

  await tab(page, '一覧').click();
  await startNew(page, '資産');
  await choose(page, '金');
  await fill(page, { 名前: '金地金', '1 本の重さ（g）': '1000', 本数: '3' });
  await fill(page, { '買値（1 g、円）': '4000' });
  await pressReady(page, '保存する');
  await expect(title(page, '金地金')).toBeVisible();
  await trade(page).click();
  await fill(page, { '買った数（本）': '1', '買った値段（1 g、円）': '8000' });
  await look(page, '12-buy-gold');
  await pressReady(page, '保存する');
  const lots = section(page, '持っている分');
  await expect(lots).toContainText('1 kg × 4 本');
  await expect(totals(page)).toContainText('20,000,000円');

  await tab(page, '精錬分割を足す').click();
  await fill(page, { 分割した日: await dayBefore(page, 0) });
  await fill(page, { 分割する本数: '2', '1 本の重さ（g）': '100', 本数: '20' });
  await expect(page.getByText('100 g の 1 本あたり 500,000円です。')).toBeVisible();
  await pressReady(page, '保存する');
  await expect(lots).toContainText('100 g × 20 本');
  await expect(lots).toContainText('1 kg × 2 本');
  await expect(totals(page)).toContainText('20,000,000円');
  await page.getByText(/^3 件.*を見る/).click();
  // 分割で受け取ったものは、分割した日から始まる。分割前の買値は出さない
  await page.getByText(/^1 件.*を見る/).click();
  const received = page.getByRole('link', { name: /に精錬分割で受け取った/ });
  await expect(received).toContainText('100 g × 20 本');
  await expect(received).not.toContainText('円');
  await look(page, '13-gold');
});

test('2 台で別々に買い増すと、両方が残る', async ({ page, browser }) => {
  const email = 'e2e-212@example.com';
  const { code, recoveryKey } = await signUp(page, email);
  await startStock(page);
  await sent(page);
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const other = await secondDevice(context, email, code, recoveryKey);
  await row(other, 'ほしぞら自動車').click();
  await expect(trade(other)).toBeVisible();

  await context.setOffline(true);
  await buy(other, '30', '2000', await dayBefore(other, 1));
  await buy(page, '70', '3000', await dayBefore(page, 2));
  await sent(page);
  await context.setOffline(false);
  await sent(other);
  await expect(section(other, '持ち分')).toContainText('200 株');
  // (100 × 1,000 + 70 × 3,000 + 30 × 2,000) ÷ 200
  await expect(section(other, '持ち分')).toContainText('平均の買値 1,850円');
  await page.reload();
  await expect(section(page, '持ち分')).toContainText('200 株');
  await context.close();
});
