// 新しい版が書いた契約の額を、円として見せないこと (docs/stage-6.md の「お金」)。中身は架空のもの
import { expect, test } from '@playwright/test';
import type { Product } from '../packages/domain/src/library/index.ts';
import { fits, signUp } from './support/identity.ts';
import { row, tab, title } from './support/library.ts';
import { putProducts } from './support/put-products.ts';

const contract = (format: number, name: string, amount: number) =>
  ({
    ...{ format, kind: 'contract', name, warranties: [], documents: [], editedAt: 1 },
    ...{
      note: `${name}のメモ`,
      payments: [{ id: '00000000-0000-4000-8000-000000000001', name: '月額' }],
    },
    history: [
      {
        id: '00000000-0000-4000-8000-000000000002',
        on: '2026-01-01',
        paymentId: '00000000-0000-4000-8000-000000000001',
        amount,
        every: 1,
      },
      {
        ...{
          id: '00000000-0000-4000-8000-000000000003',
          on: '2026-02-01',
          paymentId: '00000000-0000-4000-8000-000000000001',
        },
        ...{ amount: amount + 1, every: 1 },
      },
      {
        id: '00000000-0000-4000-8000-000000000004',
        on: '2026-03-01',
        deadlineId: '00000000-0000-4000-8000-000000000005',
        amount: amount + 2,
      },
    ],
  }) as unknown as Product;

test('新しい版が書いた契約の額は、お金の画面でも詳細でも出さず、数を添える', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 320, height: 844 });
  const { recoveryKey } = await signUp(page, 'e2e-446@example.com');
  const main = page.getByRole('main');
  const totals = page.locator('.totals');

  // 額の分からないものだけなら、0 円と見せない
  await putProducts(page, recoveryKey, [contract(3, '海外の動画', 771)]);
  await page.reload();
  await tab(page, 'お金').click();
  await expect(main).toContainText('金額の分からない支払いが 1 つあり、アプリを新しくすると');
  await expect(main).not.toContainText(/円|まだありません|いま払っているものは/);
  await fits(page);

  await putProducts(page, recoveryKey, [contract(1, '国内の動画', 880)]);
  await page.reload();
  await tab(page, 'お金').click();
  await expect(totals).toContainText('881円');
  await expect(totals).toContainText('10,572円');
  await expect(main).toContainText('金額の分からない支払いが 1 つあり、合計に入れていません。');
  await expect(main).not.toContainText(/海外の動画|77\d/);

  await tab(page, '一覧').click();
  await row(page, '海外の動画').click();
  await expect(title(page, '海外の動画')).toBeVisible();
  await expect(main).toContainText('新しい版のアプリで書かれています');
  await expect(page.locator('.payment')).toContainText('アプリを新しくすると出ます');
  await expect(main).toContainText('海外の動画のメモ');
  await expect(main).toContainText('2026年3月1日');
  await expect(main).not.toContainText(/円|77\d/);
  await fits(page);

  await tab(page, '一覧').click();
  await row(page, '国内の動画').click();
  for (const shown of ['880円', '881円', '882円']) await expect(main).toContainText(shown);
  await expect(main).not.toContainText('アプリを新しく');
});
