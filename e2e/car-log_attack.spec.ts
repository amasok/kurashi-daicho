// 車の記録の画面を壊しにいく: 直す画面から消して戻る。桁と文字の多い値でも、320px ではみ出さない。車と店は架空のもの
import { expect, type Page, test } from '@playwright/test';
import { fits, signUp } from './support/identity.ts';
import {
  button,
  fill,
  openDetails,
  pressReady,
  sent,
  startNew,
  tab,
  title,
} from './support/library.ts';

test.beforeEach(async ({ page }) => {
  // 登録と鍵の計算を挟む
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 320, height: 700 });
});

const dayBefore = (page: Page, days: number) =>
  page.evaluate((count) => new Date(Date.now() - count * 864e5).toLocaleDateString('sv-SE'), days);
const section = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
const road = (page: Page) => section(page, '年表');
const entrance = (page: Page) => page.getByRole('link', { name: '費用と燃費の動きを見る' });

async function register(page: Page): Promise<void> {
  await tab(page, '一覧').click();
  await startNew(page, '車');
  await openDetails(page);
  await fill(page, { 名前: 'あおぞら号' });
  await pressReady(page, '保存する');
  await expect(title(page, 'あおぞら号')).toBeVisible();
}

async function refuel(page: Page, days: number, fields: Record<string, string>, shop?: string) {
  await pressReady(page, '給油した');
  await fill(page, { 給油した日: await dayBefore(page, days), ...fields });
  if (shop !== undefined) {
    await page.getByText('店とメモを残す').click();
    await fill(page, { 店: shop });
  }
  await pressReady(page, '記録する');
  await expect(page.getByText(/の給油を記録しました。/)).toBeFocused();
}

async function care(page: Page, name: string, days: number, price: string): Promise<void> {
  await tab(page, 'やることを足す').click();
  await fill(page, { やること: name });
  await pressReady(page, '保存する');
  await pressReady(page, `${name}をやった`);
  await fill(page, { やった日: await dayBefore(page, days), 払った額: price });
  await pressReady(page, '記録する');
  await expect(page.getByText(/をやったことを記録しました。/)).toBeFocused();
}

async function erase(page: Page, name: string): Promise<void> {
  await pressReady(page, name);
  await pressReady(page, '消す');
  await expect(title(page, '車の記録')).toBeVisible();
}

test('直す画面から消して戻っても、期間を保つ。全部消すと、記録がないと伝えて、詳細に戻れる', async ({
  page,
}) => {
  await signUp(page, 'e2e-333@example.com');
  const errors: string[] = [];
  page.on('pageerror', ({ message }) => errors.push(message));
  await register(page);
  await refuel(page, 10, { '量（L）': '30', 払った額: '5100' });
  await care(page, 'エアコンの掃除', 20, '2213');
  await care(page, 'ワイパーの交換', 20, '1819');
  await sent(page);
  await entrance(page).click();
  await button(page, 'すべて').click();

  await road(page).getByText('エアコンの掃除 ほか 1 件').click();
  await road(page)
    .getByRole('link', { name: /ワイパーの交換/ })
    .click();
  await erase(page, 'この記録を消す');
  await expect(button(page, 'すべて')).toHaveAttribute('aria-pressed', 'true');
  await expect(road(page)).not.toContainText('ほか 1 件');
  await expect(section(page, 'まとめ')).toContainText('7,313円');

  await road(page).getByRole('link', { name: /30 L/ }).click();
  await erase(page, 'この記録を消す');
  await expect(section(page, 'まとめ')).toContainText('2,213円');

  await road(page)
    .getByRole('link', { name: /エアコンの掃除/ })
    .click();
  await pressReady(page, 'この記録を消す');
  await pressReady(page, '消す');
  await expect(page.getByText('給油とメンテの記録は、まだありません')).toBeVisible();
  await button(page, '戻る').click();
  await expect(title(page, 'あおぞら号')).toBeVisible();
  await expect(entrance(page)).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('大きな額と距離、空白のない長い店の名前でも、320px ではみ出さない', async ({ page }) => {
  await signUp(page, 'e2e-334@example.com');
  await register(page);
  const most = '999999999';
  for (const [days, odometer, quantity, shop] of [
    [80, '9990000', '999', 'W'.repeat(40)],
    [45, '9999000', '1', 'あ'.repeat(40)],
    [10, '9999999', '999', 'W'.repeat(40)],
  ] as const) {
    const fields = { '量（L）': quantity, 払った額: most, '走行距離（km）': odometer };
    await refuel(page, days, fields, shop);
  }
  await care(page, 'M'.repeat(40), 20, most);
  await care(page, 'N'.repeat(40), 20, most);
  await sent(page);
  await entrance(page).click();
  await expect(title(page, '車の記録')).toBeVisible();
  await fits(page);
  for (const each of await page.getByText('数字で見る').all()) await each.click();
  await fits(page);
  await road(page)
    .getByText(/ほか 1 件/)
    .click();
  await fits(page);
});
