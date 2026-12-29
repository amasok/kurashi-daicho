// 配当の予定・利回りの一覧・高配当の銘柄 (docs/assets.md の A-3)。中身は架空のもの
import { expect, type Page, test } from '@playwright/test';
import { fits, signUp } from './support/identity.ts';
import { button, fill, pressReady, row, sent, startNew, tab, title } from './support/library.ts';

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
const amounts = (page: Page) => page.getByLabel('1 株あたり（円、税を引く前）');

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

test('配当を入れると、詳細・お金・配当の予定・利回りの一覧・期限に出て、だれの分と隠すスイッチが効く', async ({
  page,
}) => {
  await signUp(page, 'e2e-216@example.com');
  const errors: string[] = [];
  page.on('pageerror', ({ message }) => errors.push(message));
  await register(page, 'ほしぞら自動車', ['はると', 'NISA 成長投資枠'], ['1000', '2000', '2500']);
  await tab(page, 'お金').click();
  await expect(tab(page, '利回りの一覧')).toHaveCount(0);
  await row(page, 'ほしぞら自動車').click();

  // 1 年に 2 回。2 回目は、はじめの回から半年後になる
  await tab(page, '配当を足す').click();
  await pressReady(page, '保存する');
  await expect(page.getByRole('alert').getByText(/あたりの額は、/)).toBeVisible();
  await expect(amounts(page).first()).toBeFocused();
  await amounts(page).first().fill('45');
  await page.getByLabel('いつまで持つ', { exact: true }).first().fill('3/31');
  await page.getByLabel('入るころ').first().selectOption('6');
  await expect(amounts(page).nth(1)).toHaveValue('45');
  await expect(page.getByLabel('いつまで持つ', { exact: true }).nth(1)).toHaveValue('9月30日');
  await expect(page.getByLabel('入るころ').nth(1)).toHaveValue('12');
  await expect(page.getByText('1 年で 90,000円（税引き後の目安）')).toBeVisible();
  await fill(page, { '配当性向（%、なくてもよい）': '35.5' });
  await look(page, '01-add-plan');
  await pressReady(page, '保存する');
  const dividends = section(page, '配当');
  await expect(dividends).toContainText('4.5%');
  await expect(dividends).toContainText('3.6%');
  await expect(dividends).toContainText('35.5%');
  await expect(dividends).toContainText('45,000円');
  await expect(dividends).toContainText('税なし');

  // 予定があれば、入った額から始まる
  await tab(page, '配当を足す').click();
  await expect(page.getByRole('radio', { name: '実際に入った額', exact: true })).toBeChecked();
  await amounts(page).fill('42');
  await fill(page, { '手取りの合計（円、なくてもよい）': '42000' });
  await look(page, '02-add-record');
  await pressReady(page, '保存する');
  await expect(dividends).toContainText('42,000円');
  await dividends.getByRole('checkbox', { name: '高配当の銘柄として数える' }).check();
  await sent(page);
  await look(page, '03-stock');

  await register(page, 'みどり銀行', ['みお', '特定口座'], ['1000', '1000', '2000']);
  await tab(page, '配当を足す').click();
  await choose(page, '1 回');
  await amounts(page).fill('40');
  await page.getByLabel('入るころ').selectOption('6');
  await pressReady(page, '保存する');
  await expect(dividends).toContainText('31,874円');

  // 「お金」のまとめ
  await tab(page, 'お金').click();
  const band = page.locator('.totals');
  await expect(band).toContainText('121,874円');
  await expect(section(page, '高配当の銘柄')).toContainText('印を付けた 1 銘柄');
  await expect(section(page, '次の配当')).toBeVisible();
  await look(page, '04-money');

  // 配当の予定。選んだ人の分だけになり、「お金」と同じ選び方が残る
  await tab(page, '配当の予定').click();
  await expect(title(page, '配当の予定')).toBeVisible();
  await expect(band).toContainText('121,874円');
  await expect(band).toContainText('130,000円');
  await expect(section(page, '銘柄ごとの割合')).toContainText('69%');
  await look(page, '05-dividends');
  await page.getByRole('checkbox', { name: 'みお', exact: true }).check();
  await expect(band).toContainText('31,874円');
  await expect(section(page, '入る予定').getByRole('listitem')).toHaveCount(1);
  await tab(page, '利回りの一覧').click();
  await expect(title(page, '配当利回り')).toBeVisible();
  await expect(page.getByRole('checkbox', { name: 'みお', exact: true })).toBeChecked();
  // みおの分には印がないので、配当のあるものすべてから始まる
  await expect(button(page, '配当のあるものすべて')).toHaveAttribute('aria-pressed', 'true');
  await expect(band).toContainText('4.0%');
  await expect(band).toContainText('2.0%');
  await page.getByRole('checkbox', { name: 'みんな', exact: true }).check();
  // 印のある 1 銘柄だけ
  await expect(band).toContainText('4.5%');

  // まとめて印を付ける
  await button(page, '高配当の銘柄を選ぶ').click();
  await expect(title(page, '高配当の銘柄を選ぶ')).toBeVisible();
  await page.getByRole('checkbox', { name: /みどり銀行/ }).check();
  await look(page, '06-pick-high');
  await pressReady(page, '保存する');
  await expect(title(page, '配当利回り')).toBeVisible();
  // 合計どうし。130,000 ÷ 3,000,000 と 130,000 ÷ 4,500,000
  await expect(band).toContainText('4.3%');
  await expect(band).toContainText('2.9%');
  await expect(page.getByRole('table')).toContainText('1 年 90,000円');
  await look(page, '07-yields');

  // 「いつまで持つか」は、期限に出る。知らせるのをやめると、消える
  await tab(page, '期限').click();
  const holds = page.getByRole('listitem').filter({ hasText: '配当のために持っておく日' });
  await expect(holds).toHaveCount(2);
  await look(page, '08-deadlines');
  await holds.first().getByRole('link').click();
  await dividends.getByRole('link', { name: /6月ごろ 入る予定/ }).click();
  await page.getByRole('checkbox', { name: 'いつまで持つかを、7 日前に知らせる' }).uncheck();
  await pressReady(page, '保存する');
  await expect(dividends).toBeVisible();
  await tab(page, '期限').click();
  await expect(holds).toHaveCount(0);

  // 隠すと、額・数・棒・割合が出ない。利回りは出る
  await tab(page, '設定').click();
  await page.getByRole('switch', { name: /金額を隠す/ }).click();
  await tab(page, 'お金').click();
  const main = page.getByRole('main');
  await expect(band).toContainText('•••円');
  await expect(main).not.toContainText(/\d円|\d{3} 株/);
  await look(page, '09-money-hidden');
  await tab(page, '配当の予定').click();
  await expect(band).toContainText('•••円');
  await expect(main).not.toContainText(/\d円|\d{3} 株/);
  await expect(page.locator('.meter, .month-bars, .share')).toHaveCount(0);
  await look(page, '10-dividends-hidden');
  await tab(page, '利回りの一覧').click();
  await expect(band).toContainText('4.3%');
  await expect(page.getByRole('columnheader', { name: '配当の割合' })).toHaveCount(0);
  await expect(main).not.toContainText(/\d円/);
  await look(page, '11-yields-hidden');
  await page.getByRole('table').getByRole('link', { name: 'ほしぞら自動車' }).click();
  await expect(section(page, '持ち分')).toContainText('•••');
  await expect(main).not.toContainText(/\d円|1,000 株/);
  await look(page, '12-stock-hidden');
  await page.getByRole('link', { name: /はるとの分.*を直す/ }).click();
  await expect(page.getByLabel('数（株）')).toHaveValue('•••');
  await page.getByLabel('数（株）').focus();
  await expect(page.getByLabel('数（株）')).toHaveValue('1,000');
  await look(page, '13-lot-hidden');
  expect(errors).toEqual([]);
});
