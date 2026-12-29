// 積立と再投資 (docs/assets.md の A-6)。中身は架空のもの
import { expect, type Page, test } from '@playwright/test';
import { fits, signUp } from './support/identity.ts';
import { button, fill, pressReady, row, startNew, tab, title } from './support/library.ts';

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
const choose = (page: Page, name: string) => page.getByRole('radio', { name, exact: true }).check();
const asked = (page: Page) => section(page, '積立・再投資の日の値段').getByRole('listitem');
/** 今月から数えた月。「2026年11月」 */
const monthOf = (page: Page, months: number) =>
  page.evaluate((count) => {
    const now = new Date();
    const then = new Date(now.getFullYear(), now.getMonth() + count, 1);
    return `${String(then.getFullYear())}年${String(then.getMonth() + 1)}月`;
  }, months);
const pick = async (page: Page, label: string, month: string) => {
  const select = page.getByLabel(label);
  const text = await select.locator('option', { hasText: `${month}の分` }).textContent();
  await select.selectOption({ label: text ?? '' });
};

test('積立と再投資を決めて、抜けた日の値段を入れる。飛ばせて、日付も直せて、隠せる', async ({
  page,
}) => {
  await signUp(page, 'e2e-238@example.com');
  const errors: string[] = [];
  page.on('pageerror', ({ message }) => errors.push(message));
  await tab(page, '一覧').click();
  await startNew(page, '資産');
  await fill(page, { 名前: 'ほしぞら全世界株式' });
  await choose(page, '投資信託');
  await fill(page, { だれのもの: 'はると', '数（口）': '100000' });
  await fill(page, { '買値（1 万口、円）': '20000' });
  await pressReady(page, '保存する');
  await expect(title(page, 'ほしぞら全世界株式')).toBeVisible();

  const plan = page.getByRole('link', { name: /積立・再投資$/ });
  await plan.click();
  await look(page, '01-plan-empty');
  await choose(page, '積み立てる');
  await pressReady(page, '保存する');
  await expect(page.getByRole('alert').getByText(/毎月の額を/)).toBeVisible();
  await fill(page, { '毎月の額（円）': '50,000' });
  await page.getByLabel('積立の設定日').selectOption('10');
  // 決めなければ、次に来る月から
  await expect(page.getByLabel('どの月の分から記録するか（約定の日）')).not.toHaveValue('');
  await pick(page, 'どの月の分から記録するか（約定の日）', await monthOf(page, -2));
  await choose(page, '再投資する');
  const paid = (await monthOf(page, -1)).replace(/^.*年/, '');
  await page.getByRole('checkbox', { name: paid, exact: true }).check();
  await page.getByLabel('決算日').selectOption('20');
  await pick(page, 'どの決算の分から再投資するか', await monthOf(page, -1));
  await look(page, '02-plan');
  await pressReady(page, '保存する');
  await expect(section(page, '持ち分')).toContainText('積立 毎月 10 日に 50,000円');
  await expect(section(page, '持ち分')).toContainText('次の約定は');
  await look(page, '03-card');

  // 前の設定のまま開ける
  await plan.click();
  await expect(page.getByLabel('どの月の分から記録するか（約定の日）')).toHaveValue('');
  await look(page, '04-plan-edit');
  await button(page, '戻る').click();

  await tab(page, 'お金').click();
  await page.getByRole('link', { name: /値段の更新が要るもの/ }).click();
  await expect(asked(page).nth(2)).toContainText('値段と分配金');
  const count = await asked(page).count();
  await look(page, '05-asked');
  await asked(page).first().getByRole('link').click();
  await fill(page, { 'この日の値段（1 万口、円）': '25000' });
  await expect(page.locator('.trade-preview')).toContainText('20,000 口を足して、120,000 口');
  await look(page, '06-fill');
  await pressReady(page, '保存する');
  await expect(asked(page)).toHaveCount(count - 1);

  // 前の日が残っていれば、再投資は入れられない
  await asked(page).nth(1).getByRole('link').click();
  await fill(page, { 'この日の値段（1 万口、円）': '25000' });
  await fill(page, { '分配金（1 万口、税を引く前、円）': '100' });
  await expect(page.locator('.trade-preview')).toContainText('前の日の値段を先に');
  await button(page, '戻る').click();

  await asked(page).first().getByRole('link').click();
  await page.getByText('日付が違う・買われなかった').click();
  await look(page, '07-move-skip');
  await page.getByRole('button', { name: /の積立を飛ばす$/ }).click();
  await pressReady(page, '飛ばす');
  await expect(asked(page)).toHaveCount(count - 2);

  await asked(page).first().getByRole('link').click();
  await fill(page, { 'この日の値段（1 万口、円）': '25000' });
  await fill(page, { '分配金（1 万口、税を引く前、円）': '100' });
  await look(page, '08-reinvest');
  await pressReady(page, '保存する');
  await expect(asked(page)).toHaveCount(count - 3);

  await tab(page, '一覧').click();
  await row(page, 'ほしぞら全世界株式').click();
  await page.getByText(/売買の記録 2 件/).click();
  await expect(section(page, '持ち分')).toContainText('に積立で買った');
  await expect(section(page, '持ち分')).toContainText('に分配金を再投資した');
  await look(page, '09-history');

  await tab(page, '設定').click();
  await page.getByRole('switch', { name: /金額を隠す/ }).click();
  await tab(page, '一覧').click();
  await row(page, 'ほしぞら全世界株式').click();
  await expect(section(page, '持ち分')).not.toContainText(/\d(円| 口)/);
  await look(page, '10-hidden');
  await plan.click();
  await expect(page.getByLabel('毎月の額（円）')).not.toHaveValue(/\d/);
  await look(page, '11-hidden-plan');
  expect(errors).toEqual([]);
});
