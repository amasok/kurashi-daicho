// 推移の棒の目盛りが、0 円だけでも、数兆円でも、長い年月でも壊れないこと。中身は架空のもの
import { expect, test } from '@playwright/test';
import type { Product } from '../packages/domain/src/library/index.ts';
import { fits, signUp } from './support/identity.ts';
import { button, tab, title } from './support/library.ts';
import { putProducts } from './support/put-products.ts';

const part = (name: string, rest: object): Product => ({
  ...{ format: 1, kind: 'asset', name, warranties: [], documents: [], editedAt: 1 },
  ...rest,
});
const EMPTY = part('からっぽ銀行', {
  ...{ format: 5, asset: { type: 'cash' } },
  balances: [{ on: '2026-11-10', amount: 0, checkedAt: 1 }],
});
const HUGE = part('おおぞら重工', {
  asset: { type: 'stock-jp' },
  lots: [{ id: '000000000001', quantity: 5_000_000, cost: 1000, boughtOn: '2000-01-31' }],
  quotes: [{ on: '2000-01-31', price: 999_999, checkedAt: 1 }],
});

test('0 円だけでも、数兆円と長い年月でも、棒と目盛りが崩れない', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 320, height: 844 });
  const errors: string[] = [];
  page.on('pageerror', ({ message }) => errors.push(message));
  const { recoveryKey } = await signUp(page, 'e2e-501@example.com');
  await putProducts(page, recoveryKey, [EMPTY]);
  await page.clock.setFixedTime(new Date('2027-01-15T12:00:00+09:00'));
  await page.reload();
  await tab(page, 'お金').click();
  await page.getByRole('link', { name: /^推移/ }).click();
  await expect(title(page, '推移')).toBeVisible();
  const bars = page.getByRole('group', { name: '月を選ぶ' }).getByRole('button');
  await expect(bars).toHaveCount(3);
  await expect(page.locator('.trend-ticks')).toHaveText('01');
  await expect(page.locator('.trend-stack')).toHaveCount(0);
  await expect(page.getByRole('main')).not.toContainText(/NaN|Infinity/);
  await fits(page);

  await putProducts(page, recoveryKey, [HUGE]);
  await page.reload();
  await expect(bars).toHaveCount(12);
  await expect(page.locator('.trend-month').getByRole('status')).toContainText(
    '4,999,995,000,000円',
  );
  // 目盛りは、いちばん大きい額を含み、5 本まで
  await expect(page.locator('.trend-ticks > span')).toHaveText([
    ...['0', '20,000億', '40,000億', '60,000億'],
  ]);
  await fits(page);
  // 棒は、枠からはみ出さない
  const plot = await page.locator('.trend-plot').last().boundingBox();
  const stack = await page.locator('.trend-stack').last().boundingBox();
  expect(stack && plot && stack.height <= plot.height).toBe(true);
  for (let turn = 0; turn < 3; turn += 1) await button(page, 'もっと前').click();
  await expect(bars).toHaveCount(12);
  await fits(page);
  expect(errors).toEqual([]);
});
