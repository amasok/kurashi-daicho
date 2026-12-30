// ドルの支払いで、レートを読めないときと、金額を隠したとき (docs/usd-contracts.md)。中身は架空のもの
import { expect, test } from '@playwright/test';
import type { Product } from '../packages/domain/src/library/index.ts';
import { signUp } from './support/identity.ts';
import { tab, title } from './support/library.ts';
import { putProducts } from './support/put-products.ts';

// 画面に付けたレートを、読めなくできるようにする
test.use({ serviceWorkers: 'block' });

const day = (text: string) => text as never;
const id = (digit: number) => `${String(digit).repeat(8)}-1111-4111-8111-111111111111`;
const RECORD: Product = {
  ...{ format: 4, kind: 'contract', name: 'あおぞら設計', warranties: [], documents: [] },
  editedAt: 1,
  payments: [
    { id: id(1), name: '基本' },
    { id: id(2), name: '追加の席' },
  ],
  history: [
    {
      id: id(3),
      on: day('2026-01-01'),
      paymentId: id(1),
      amount: 23.45,
      currency: 'usd',
      every: 1,
    },
    { id: id(5), on: day('2026-01-01'), paymentId: id(2), amount: 1537, every: 1 },
  ],
};

test('レートを読めなければ合計を出さず、金額を隠すと、ドルも円も出ない', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 390, height: 844 });
  const { recoveryKey } = await signUp(page, 'e2e-453@example.com');
  await putProducts(page, recoveryKey, [RECORD]);
  let blocked = 0;
  await page.route(/usd-history/, async (route) => {
    blocked += 1;
    await route.abort();
  });
  await page.reload();
  await tab(page, 'お金').click();
  const main = page.getByRole('main');
  await expect(main).toContainText('ドルの支払い 1 つを円にできず、合計を出していません。');
  expect(blocked).toBeGreaterThan(0);
  await expect(page.locator('.totals')).toHaveCount(0);
  await expect(page.locator('.items')).toContainText('合計は、レートを読めたら出ます');
  await expect(page.locator('.items')).toContainText('23.45ドル');
  await expect(main).not.toContainText('約');
  // 円の分だけを、合計のように出さない
  await expect(main).not.toContainText(/月あたり\s*1,537円/);

  await page.locator('.items').getByRole('link', { name: 'あおぞら設計' }).click();
  await expect(title(page, 'あおぞら設計')).toBeVisible();
  await expect(main).toContainText('円の目安を出せません');
  await expect(main).not.toContainText(/約\s*3,8\d\d円/);

  await page.unroute(/usd-history/);
  await page.evaluate(() => {
    localStorage.setItem('torisetsu-hide-amounts', '1');
  });
  await page.reload();
  const secret = /23\.45|1,537|3,81\d|5,35\d/;
  await expect(main).toContainText('約 •••円');
  await expect(main).toContainText('•••ドル');
  await expect(main).not.toContainText(secret);
  // 金額の記録を直す画面
  await page.getByRole('link', { name: /2026年1月1日から.*ドル/ }).click();
  await expect(page.getByLabel('金額（ドル）')).toBeVisible();
  await expect(main).toContainText('いまのレートで 約 •••円');
  await expect(main).not.toContainText(secret);
  await expect(page.getByLabel('金額（ドル）')).toHaveValue('•••ドル');
});
