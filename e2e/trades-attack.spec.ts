// 売買の記録を、金額を隠したまま見る。読み上げの名前と title にも、数と値段が出ないこと。中身は架空のもの
import { expect, type Page, test } from '@playwright/test';
import { signUp } from './support/identity.ts';
import { fill, pressReady, row, startNew, tab, title } from './support/library.ts';

const choose = (page: Page, name: string) => page.getByRole('radio', { name, exact: true }).check();
const trade = (page: Page) => page.getByRole('link', { name: /を、買った・売った$/ }).first();

/** 画面の文と、読み上げの名前と、title */
const shown = (page: Page) =>
  page.evaluate(() => {
    const main = document.querySelector('main');
    const labels = Array.from(
      main?.querySelectorAll('[aria-label], title, [title]') ?? [],
      (each) =>
        [each.getAttribute('aria-label'), each.getAttribute('title'), each.textContent].join(' '),
    );
    return [main?.textContent ?? '', ...labels].join('\n');
  });

/** 入れた数と値段。どれも、ほかの所に出ない値にする */
const SECRETS = /4,321|8,765|9,876|13 本|20 本|14 本|7 本|6 本|\d円/;

test('金の売買を隠すと、一覧・履歴・足す画面のどこにも、数と値段が出ない', async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await signUp(page, 'e2e-231@example.com');
  await tab(page, '一覧').click();
  await startNew(page, '資産');
  await choose(page, '金');
  await fill(page, { 名前: '金地金', '1 本の重さ（g）': '500', 本数: '13' });
  await fill(page, { '買値（1 g、円）': '4321' });
  await pressReady(page, '保存する');
  await expect(title(page, '金地金')).toBeVisible();
  await trade(page).click();
  await fill(page, { '買った数（本）': '7', '買った値段（1 g、円）': '8765' });
  await pressReady(page, '保存する');
  await expect(trade(page)).toBeVisible();
  await trade(page).click();
  await choose(page, '一部を売った');
  await fill(page, { '売った数（本）': '6', '売った値段（1 g、円）': '9876' });
  await pressReady(page, '保存する');
  await expect(trade(page)).toBeVisible();

  // 隠す前は、同じ集め方で見つかる
  expect(await shown(page)).toMatch(SECRETS);

  await tab(page, '設定').click();
  await page.getByRole('switch', { name: /金額を隠す/ }).click();
  await tab(page, '一覧').click();
  await row(page, '金地金').click();
  await page.getByText(/売買の記録 2 件/).click();
  await expect(page.getByRole('link', { name: /に売った/ })).toBeVisible();
  expect(await shown(page)).not.toMatch(SECRETS);

  await trade(page).click();
  await choose(page, '一部を売った');
  expect(await shown(page)).not.toMatch(SECRETS);
  // 多すぎる売りの文にも、持っている数は出ない
  await fill(page, { '売った数（本）': '999' });
  await expect(page.locator('.trade-preview')).toContainText('持っている数より多く');
  await expect(page.locator('.trade-preview')).not.toContainText(/\d/);
});
