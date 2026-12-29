// 債券 (docs/assets.md の A-7)。中身は架空のもの
import { expect, type Page, test } from '@playwright/test';
import { fits, signUp } from './support/identity.ts';
import { button, fill, pressReady, row, startNew, tab, title } from './support/library.ts';

test.beforeEach(async ({ page }) => {
  // 登録と鍵の計算を挟む
  test.setTimeout(240_000);
  page.setDefaultTimeout(20_000);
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
const choose = (page: Page, name: string) => page.getByRole('radio', { name, exact: true }).check();
const check = (page: Page, name: string) =>
  page.getByRole('checkbox', { name, exact: true }).check();
/** 今日から数えた日。「2026-11-03」と、その月 */
const dayAfter = (page: Page, days: number) =>
  page.evaluate((count) => {
    const now = new Date();
    const then = new Date(now.getFullYear(), now.getMonth(), now.getDate() + count);
    const two = (value: number) => String(value).padStart(2, '0');
    return {
      on: `${String(then.getFullYear())}-${two(then.getMonth() + 1)}-${two(then.getDate())}`,
      month: `${String(then.getMonth() + 1)}月`,
      half: `${String(((then.getMonth() + 6) % 12) + 1)}月`,
    };
  }, days);

test('個人向け国債と社債を登録し、利子と満期を見て、利率を確かめ、返ってきたと記録する', async ({
  page,
}) => {
  await signUp(page, 'e2e-299@example.com');
  const errors: string[] = [];
  page.on('pageerror', ({ message }) => errors.push(message));

  await tab(page, '一覧').click();
  await startNew(page, '資産');
  await fill(page, { 名前: '個人向け国債 変動10年 第0回' });
  // 前の種類で選んだ NISA は、債券では選び直してもらう
  await choose(page, 'NISA 成長投資枠');
  await choose(page, '債券');
  await look(page, '01-new');
  // 利率も満期も、入れるまで保存できない
  await pressReady(page, '保存する');
  await expect(page.getByRole('alert').getByText(/年の利率は/)).toBeVisible();
  await fill(page, { '年の利率（%、税を引く前）': '1.25' });
  const far = await dayAfter(page, 3000);
  await fill(page, { 満期の日: far.on });
  await pressReady(page, '保存する');
  await expect(page.getByRole('alert').getByText(/利子の入る月を選んで/)).toBeVisible();
  await check(page, far.month);
  await check(page, far.half);
  // 個人向け国債には、買値を聞かない
  await expect(page.getByLabel(/買値/)).toHaveCount(0);
  await fill(page, { だれのもの: 'はると', '額面（円）': '1000000' });
  await pressReady(page, '保存する');
  await expect(page.getByRole('alert').getByText('口座の区分を選んでください。')).toBeVisible();
  await choose(page, '特定口座');
  await expect(page.getByRole('radio', { name: /NISA|iDeCo/ })).toHaveCount(0);
  await look(page, '02-filled');
  await pressReady(page, '保存する');
  await expect(title(page, '個人向け国債 変動10年 第0回')).toBeVisible();
  await expect(page.locator('.asset-totals')).toContainText('1,000,000円');
  await expect(section(page, '利率と満期')).toContainText('1.25%');
  await expect(section(page, '利率と満期')).toContainText('お知らせ：30 日前、7 日前');
  await expect(section(page, '利子')).toContainText('4,980円');
  await expect(page.getByText('値段を入れる')).toHaveCount(0);
  await look(page, '03-retail');

  // 半年ごとに変わる利率だけを確かめる
  await page.getByRole('link', { name: '利率を確かめる' }).click();
  await look(page, '04-rate');
  await fill(page, { '年の利率（%、税を引く前）': '1.4' });
  await pressReady(page, '保存する');
  await expect(section(page, '利率と満期')).toContainText('1.4%');
  await expect(section(page, '利子')).toContainText('5,577円');

  // 入った利子は、いまの利率の 1 回分から始める
  await page.getByRole('link', { name: '入った利子を足す' }).click();
  await expect(page.getByLabel('額面 100 円あたり（円、税を引く前）')).toHaveValue('0.7');
  await look(page, '05-paid');
  await pressReady(page, '保存する');
  await expect(section(page, '利子')).toContainText('実際の額');

  await tab(page, '一覧').click();
  await startNew(page, '資産');
  const soon = await dayAfter(page, 10);
  await fill(page, { 名前: 'ほしぞら電鉄 社債' });
  await choose(page, '債券');
  await choose(page, '社債・外国の債券など');
  await choose(page, '固定');
  await fill(page, { '年の利率（%、税を引く前）': '0.8', 満期の日: soon.on });
  await check(page, soon.month);
  await check(page, soon.half);
  await fill(page, { '額面（円）': '2000000', '買値（額面 100 円、円）': '99.5' });
  await look(page, '06-corporate-new');
  await pressReady(page, '保存する');
  await expect(title(page, 'ほしぞら電鉄 社債')).toBeVisible();

  // 値段を頼むのは社債だけ
  await tab(page, 'お金').click();
  await page.getByRole('link', { name: /値段の更新が要るもの 1 件/ }).click();
  await look(page, '07-stale');
  await section(page, '値段の更新が要るもの').getByRole('link').click();
  await fill(page, { '額面 100 円の値段（円）': '98.5' });
  await pressReady(page, '保存する');
  await expect(page.getByText('更新が要るものは、ありません。')).toBeVisible();

  await tab(page, 'お金').click();
  await expect(page.locator('.totals').first()).toContainText('2,970,000円');
  await expect(section(page, '内訳')).toContainText('債券');
  await look(page, '08-money');
  await page.getByRole('link', { name: '配当・利子の予定' }).click();
  await expect(section(page, '入る予定')).toContainText('額面 2,000,000円');
  await look(page, '09-plan');
  await page.getByRole('link', { name: '利回りの一覧' }).click();
  await look(page, '10-yields');

  // 満期は、期限の画面のいちばん上に出る
  await tab(page, '期限').click();
  await expect(page.locator('.next')).toContainText('もうすぐ満期です');
  await look(page, '11-deadlines');
  await page.locator('.next').click();
  await expect(page.locator('.asset-totals')).toContainText('1,970,000円');
  await expect(page.locator('.asset-totals')).toContainText('2,000,000円');
  await look(page, '12-corporate');

  // 満期が来た
  await button(page, '編集').click();
  await fill(page, { 満期の日: (await dayAfter(page, -3)).on });
  await pressReady(page, '保存する');
  await expect(page.getByText(/^満期が来ました。/)).toBeVisible();
  await look(page, '13-matured');
  await tab(page, '期限').click();
  await expect(page.locator('.next')).toContainText('「返ってきた」を押してください');
  await look(page, '14-overdue');
  await page.locator('.next').click();
  await pressReady(page, '返ってきた');
  await expect(page.getByLabel('いくらで')).toHaveValue('2,000,000');
  await look(page, '15-back');
  await pressReady(page, '手放したものに移す');
  await expect(page.getByText(/に手放しました（満期で返ってきた、2,000,000円）/)).toBeVisible();
  await tab(page, '期限').click();
  await expect(page.locator('.next')).toHaveCount(0);

  await tab(page, '設定').click();
  await page.getByRole('switch', { name: /金額を隠す/ }).click();
  await tab(page, '一覧').click();
  await row(page, '個人向け国債 変動10年 第0回').click();
  await expect(section(page, '持ち分')).toBeVisible();
  await expect(page.locator('.detail-pane')).not.toContainText(/\d円/);
  await look(page, '16-hidden');
  expect(errors).toEqual([]);
});
