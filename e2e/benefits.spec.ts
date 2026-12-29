// 株主優待と、優待も入れた利回り (docs/assets.md の「株主優待」)。中身は架空のもの
import { expect, type Page, test } from '@playwright/test';
import { fits, signUp } from './support/identity.ts';
import { button, fill, pressReady, sent, startNew, tab, title } from './support/library.ts';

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
    const cut = await page.evaluate(() =>
      Array.from(
        document.querySelectorAll(
          '.list-pane, .detail-pane, .field, .field-pair, .totals, .totals dd, .items a, .asset-groups li, .payment, .figures, .rows li, .button, .chips label, .check-row, .yield-table, .month-bars, .month-head',
        ),
      )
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
const choose = (page: Page, name: string) => page.getByRole('radio', { name, exact: true }).check();

/** 株を 1 つ登録して、値段を入れる */
async function register(
  page: Page,
  name: string,
  [holder, wrapper]: readonly [string, string],
  [quantity, cost, price]: readonly [string, string, string],
): Promise<void> {
  await tab(page, '一覧').click();
  await startNew(page, '資産');
  await choose(page, '日本株');
  const other = page.getByRole('radio', { name: 'ほかの人', exact: true });
  if ((await other.count()) > 0) {
    await other.check();
    await fill(page, { ほかの人の名前: holder });
  } else await fill(page, { だれのもの: holder });
  await choose(page, wrapper);
  await fill(page, { 名前: name, '数（株）': quantity, '買値（1 株、円）': cost });
  await pressReady(page, '保存する');
  await expect(title(page, name)).toBeVisible();
  await tab(page, '値段を入れる').click();
  await fill(page, { '1 株の値段（円）': price });
  await pressReady(page, '保存する');
  await expect(tab(page, '配当を足す')).toBeVisible();
}

test('優待を入れると、優待も入れた利回りと配当だけの利回りを切り替えられ、選んだものが残る', async ({
  page,
}) => {
  await signUp(page, 'e2e-403@example.com');
  const errors: string[] = [];
  page.on('pageerror', ({ message }) => errors.push(message));
  await register(page, 'ほしぞら食品', ['はると', 'NISA 成長投資枠'], ['100', '1000', '2000']);
  await tab(page, '配当を足す').click();
  await choose(page, '1 回');
  await page.getByLabel('1 株あたり（円、税を引く前）').fill('30');
  await page.getByLabel('入るころ').selectOption('6');
  await pressReady(page, '保存する');
  const dividends = section(page, '配当');
  const benefits = section(page, '株主優待');
  await expect(dividends).toContainText('3.0%');

  // 優待の記録が 1 つもなければ、切り替えを出さない
  const both = button(page, '優待を入れる');
  const only = button(page, '配当だけ');
  await tab(page, 'お金').click();
  await tab(page, '利回りの一覧').click();
  await expect(page.getByRole('table')).toContainText('3.0%');
  await expect(both).toHaveCount(0);
  await expect(page.getByText('配当だけの数')).toHaveCount(0);
  await page.getByRole('table').getByRole('link', { name: 'ほしぞら食品' }).click();

  // 金額の優待
  await tab(page, '優待を足す').click();
  await pressReady(page, '保存する');
  await expect(page.getByRole('alert').getByText(/優待の名前を/)).toBeVisible();
  await fill(page, { 優待の名前: '買い物券' });
  for (const month of ['3月', '9月']) {
    await page.getByRole('checkbox', { name: month, exact: true }).check();
  }
  const quantities = page.getByLabel('何株以上で（1 人あたり）');
  const values = page.getByLabel('1 回あたり何円分（円）');
  const worth = page.getByRole('status', { name: '計算した額' });
  await quantities.fill('100');
  await expect(worth).toContainText('まだ円に直せません');
  await values.fill('1000');
  await button(page, '株数の段階を足す').click();
  await quantities.nth(1).fill('500');
  await values.nth(1).fill('3000');
  await expect(worth).toContainText('100 株以上で、1 年に 約 2,000円分');
  await expect(worth).toContainText('500 株以上で、1 年に 約 6,000円分');
  await expect(worth).toContainText('いまの持ち分では、1 年に 約 2,000円分');
  await look(page, '01-amount');
  await pressReady(page, '保存する');
  await expect(benefits).toContainText('約 2,000円分');
  // (3,000 + 2,000) ÷ 100,000。配当だけの分も、内訳に残る
  await expect(dividends).toContainText('買った額での利回り（優待も入れて）5.0%');
  await expect(dividends).toContainText('配当だけだと、買った額で 3.0%、いまの値段で 1.5%');
  await sent(page);
  await look(page, '02-detail-both');

  // 配当のない銘柄の、割引の優待
  await register(page, 'みどり雑貨', ['みお', '特定口座'], ['100', '2000', '2500']);
  await tab(page, '優待を足す').click();
  await fill(page, { 優待の名前: '割引券' });
  await expect(page.getByLabel('1 年でいくら使う前提ですか（円）')).toHaveCount(0);
  await choose(page, '割引');
  await quantities.fill('100');
  await page.getByLabel('何 % 引き（%）').fill('10');
  await expect(worth).toContainText('まだ円に直せません');
  await page.getByLabel('1 年でいくら使う前提ですか（円）').fill('50000');
  await expect(worth).toContainText('約 5,000円分');
  await page.getByLabel('1 年の割引の上限（円、なくてもよい）').fill('3000');
  await expect(worth).toContainText('約 3,000円分');
  await look(page, '03-discount');
  await pressReady(page, '保存する');
  await expect(benefits).toContainText('1 年で 50,000円使う前提');
  await expect(dividends).toContainText('1.5%');
  // 額のない優待は、0 円とせず、数だけを添える
  await tab(page, '優待を足す').click();
  await fill(page, { 優待の名前: 'お楽しみの品' });
  await quantities.fill('100');
  await pressReady(page, '保存する');
  await expect(benefits).toContainText('円に直せません');
  await expect(dividends).toContainText('円に直せない優待が 1 つあり、入れていません');
  await look(page, '04-detail-discount');

  // 「お金」のまとめ。(3,000 + 2,000 + 3,000) ÷ 300,000
  await tab(page, 'お金').click();
  const summary = section(page, '利回り');
  await expect(page.locator('.totals')).toContainText('約 5,000円分');
  await expect(page.locator('.totals')).toContainText('3,000円');
  await expect(both).toHaveAttribute('aria-pressed', 'true');
  await expect(summary).toContainText('2.7%');
  await expect(summary).toContainText('優待も入れた数です');
  await look(page, '05-money-both');
  await only.click();
  await expect(summary).toContainText('3.0%');
  await expect(summary).toContainText('配当だけの数です');
  await expect(page.locator('.totals')).toContainText('約 5,000円分');
  await look(page, '06-money-dividends');

  // 選んだものは、ほかの画面でも、開き直しても同じ
  await tab(page, '利回りの一覧').click();
  await expect(title(page, '配当利回り')).toBeVisible();
  await expect(only).toHaveAttribute('aria-pressed', 'true');
  const table = page.getByRole('table', { name: '配当だけの数' });
  await expect(table.getByRole('link')).toHaveText(['ほしぞら食品']);
  await look(page, '07-yields-dividends');
  await button(page, '高配当の銘柄を選ぶ').click();
  await expect(page.getByText('ここの利回りは、配当だけの数です。')).toBeVisible();
  await page.goBack();
  await page.reload();
  await expect(only).toHaveAttribute('aria-pressed', 'true');
  await both.click();
  const given = page.getByRole('table', { name: '優待も入れた数' });
  await expect(given.getByRole('link')).toHaveText(['ほしぞら食品', 'みどり雑貨']);
  await expect(given.getByRole('row', { name: /全体/ })).toContainText('2.7%');
  await look(page, '08-yields-both');
  await page.getByRole('checkbox', { name: 'みお', exact: true }).check();
  await expect(given.getByRole('row', { name: /全体/ })).toContainText('1.5%');
  await page.getByRole('checkbox', { name: 'みんな', exact: true }).check();
  await only.click();
  await table.getByRole('link', { name: 'ほしぞら食品' }).click();
  await expect(dividends).toContainText('買った額での利回り（配当だけ）3.0%');
  await expect(dividends).toContainText('優待も入れると、買った額で 5.0%、いまの値段で 2.5%');
  await look(page, '09-detail-dividends');

  // 隠すと、優待の円・使う前提の額・株数が出ない。利回りは出る
  await tab(page, '設定').click();
  await page.getByRole('switch', { name: /金額を隠す/ }).click();
  const main = page.getByRole('main');
  await tab(page, 'お金').click();
  await both.click();
  await expect(summary).toContainText('2.7%');
  await expect(main).not.toContainText(/\d円|\d{3} 株/);
  await look(page, '10-money-hidden');
  await tab(page, '利回りの一覧').click();
  await expect(given.getByRole('row', { name: /全体/ })).toContainText('2.7%');
  await expect(main).not.toContainText(/\d円/);
  await look(page, '11-yields-hidden');
  await given.getByRole('link', { name: 'みどり雑貨' }).click();
  await expect(benefits).toContainText('•••円使う前提');
  await expect(main).not.toContainText(/\d円|\d{3} 株/);
  await look(page, '12-detail-hidden');
  await benefits.getByRole('link', { name: /割引券/ }).click();
  await expect(quantities).toHaveValue('•••');
  await expect(page.getByLabel('1 年でいくら使う前提ですか（円）')).toHaveValue('•••円');
  await expect(main).not.toContainText(/\d円|\d{3} 株/);
  await look(page, '13-form-hidden');
  await button(page, 'この優待を消す').click();
  await button(page, '消す').click();
  await expect(benefits).not.toContainText('割引券');
  await expect(benefits).toContainText('お楽しみの品');
  expect(errors).toEqual([]);
});
