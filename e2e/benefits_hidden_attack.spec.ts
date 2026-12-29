// 金額を隠したとき、株数が足りるかどうかが分からないこと。中身は架空のもの
import { expect, type Page, test } from '@playwright/test';
import { signUp } from './support/identity.ts';
import { button, fill, pressReady, startNew, tab, title } from './support/library.ts';

const choose = (page: Page, name: string) => page.getByRole('radio', { name, exact: true }).check();

async function register(page: Page, name: string, quantity: string): Promise<void> {
  await tab(page, '一覧').click();
  await startNew(page, '資産');
  await choose(page, '日本株');
  await fill(page, { 名前: name, '数（株）': quantity, '買値（1 株、円）': '1000' });
  await pressReady(page, '保存する');
  await expect(title(page, name)).toBeVisible();
  await tab(page, '優待を足す').click();
  await fill(page, { 優待の名前: '品物' });
  await page.getByLabel('何株以上で（1 人あたり）').fill('100');
  await pressReady(page, '保存する');
  await expect(page.getByRole('region', { name: '株主優待' })).toContainText('品物');
}

const attributes = (page: Page) =>
  page.evaluate(() =>
    Array.from(document.querySelectorAll('[aria-label], [title], input, textarea'))
      .map((element) =>
        [
          element.getAttribute('aria-label'),
          element.getAttribute('title'),
          'value' in element ? String(element.value) : '',
        ].join(' '),
      )
      .join('\n'),
  );

test('隠すと、足りる銘柄と足りない銘柄の優待の行が、同じに見える', async ({ page }) => {
  test.setTimeout(180_000);
  await signUp(page, 'e2e-404@example.com');
  await register(page, '足りる商店', '100');
  await register(page, '足りない商店', '50');
  await tab(page, '設定').click();
  await page.getByRole('switch', { name: /金額を隠す/ }).click();
  const region = page.getByRole('region', { name: '株主優待' });
  const open = async (name: string) => {
    await tab(page, '一覧').click();
    await page.getByRole('link', { name: new RegExp(`^${name}`) }).click();
    await expect(title(page, name)).toBeVisible();
    return region.getByRole('listitem').innerText();
  };
  const short = await open('足りない商店');
  expect(await attributes(page)).not.toMatch(/\d円|\d{2,} 株/);
  await region.getByRole('link', { name: /品物/ }).click();
  await expect(button(page, 'この優待を消す')).toBeVisible();
  expect(await attributes(page)).not.toMatch(/\d円|50|100/);
  const enough = await open('足りる商店');
  expect(enough).toBe(short);
});
