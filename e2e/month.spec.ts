// 今月のまとめ (docs/design.md の「今月のまとめ」)。中身は架空のもの。時計は 2027 年 1 月 15 日で止める
import { expect, type Page, test } from '@playwright/test';
import type { Product } from '../packages/domain/src/library/index.ts';
import { fits, signUp } from './support/identity.ts';
import { button, tab, title } from './support/library.ts';
import { putProducts } from './support/put-products.ts';

test.beforeEach(async ({ page }) => {
  // 登録と鍵の計算を挟む
  test.setTimeout(180_000);
  await page.clock.setFixedTime(new Date('2027-01-15T12:00:00+09:00'));
  await page.setViewportSize({ width: 390, height: 844 });
});

/** どの幅でもはみ出さないことを確かめ、MONTH_SHOTS に置き場所を渡したときだけ、写真を撮る */
async function look(page: Page, name: string): Promise<void> {
  const directory = process.env.MONTH_SHOTS;
  for (const width of [320, 1200, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(page.locator('.list-pane, .detail-pane')).toHaveCount(width > 1000 ? 2 : 1);
    await fits(page);
    if (directory) {
      await page.screenshot({ path: `${directory}/${name}-${String(width)}.png`, fullPage: true });
    }
  }
}

const day = (text: string) => text as never;
const id = (digit: number) => `${String(digit).repeat(8)}-1111-4111-8111-111111111111`;
const plain = { format: 1, warranties: [], documents: [], editedAt: 1 } as const;
const RECORDS: readonly Product[] = [
  {
    ...{ ...plain, kind: 'contract', name: 'みずうみ動画' },
    payments: [{ id: id(1), name: '月額' }],
    history: [
      { id: id(2), on: day('2026-02-10'), paymentId: id(1), amount: 990, every: 1 },
      { id: id(3), on: day('2027-01-10'), paymentId: id(1), amount: 1290, every: 1 },
    ],
  },
  {
    ...{ ...plain, format: 4, kind: 'contract', name: 'あおぞら設計' },
    payments: [{ id: id(4), name: '基本' }],
    history: [
      { id: id(5), on: day('2026-01-31'), paymentId: id(4), amount: 20, currency: 'usd', every: 1 },
    ],
    deadlines: [{ id: id(6), name: '更新', action: 'renew', dueOn: day('2027-02-20'), months: 12 }],
  },
  {
    ...{ ...plain, kind: 'contract', name: 'こもれび新聞' },
    payments: [{ id: id(7), name: '購読' }],
  },
  {
    ...{ ...plain, kind: 'asset', name: 'ほしぞら電機', asset: { type: 'stock-jp' } },
    lots: [{ id: '0123456789ab', quantity: 100, holder: 'はると', wrapper: 'nisa-growth' }],
    dividends: [{ id: '0123456789ac', amount: 20, month: 1, checkedAt: 1 }],
  },
];

const main = (page: Page) => page.getByRole('main').last();
const section = (page: Page, name: string) => page.getByRole('region', { name, exact: true });

test('お金から開いて月を移り、記録を開いて同じ月に戻れて、金額を隠せる', async ({ page }) => {
  const { recoveryKey } = await signUp(page, 'e2e-510@example.com');
  const errors: string[] = [];
  page.on('pageerror', ({ message }) => errors.push(message));
  await putProducts(page, recoveryKey, RECORDS);
  await page.reload();
  await tab(page, 'お金').click();
  await page.getByRole('link', { name: /^今月のまとめ/ }).click();
  await expect(title(page, '今月のまとめ')).toBeVisible();

  const payments = section(page, '支払い');
  // 1,290 + 20 × 162.79
  await expect(payments.locator('.totals')).toContainText('約 4,546円');
  await expect(section(page, '昨日までの分')).toContainText('1,290円');
  await expect(section(page, 'これからの分')).toContainText('約 3,256円');
  await expect(section(page, '額か日の分からない支払い')).toContainText('こもれび新聞');
  await expect(section(page, '見込み')).toContainText('約 2,000円');
  await expect(section(page, '値段が変わった契約')).toContainText('+3,600円');
  await expect(main(page)).toContainText('この月の期限とやることは、ありません。');
  await look(page, '01-now');

  await button(page, '次の月').click();
  await expect(title(page, '2027年2月のまとめ')).toBeVisible();
  const tasks = section(page, '期限とやること');
  await expect(tasks).toContainText('20日');
  await look(page, '02-next');
  await tasks.getByRole('link', { name: /あおぞら設計/ }).click();
  await expect(title(page, 'あおぞら設計')).toBeVisible();
  await button(page, '戻る').click();
  await expect(title(page, '2027年2月のまとめ')).toBeVisible();

  await button(page, '前の月').click();
  await expect(title(page, '今月のまとめ')).toBeVisible();
  await button(page, '前の月').click();
  await expect(title(page, '2026年12月のまとめ')).toBeVisible();
  await expect(payments.locator('.totals')).toContainText('約 4,246円');
  await look(page, '03-before');

  // 何度移っても、1 回で「お金」に戻る
  await button(page, '戻る').click();
  await expect(title(page, 'お金')).toBeVisible();

  await page.evaluate(() => {
    localStorage.setItem('torisetsu-hide-amounts', '1');
  });
  await page.goto('/money/month');
  await expect(payments.locator('.totals')).toContainText('•••円');
  await expect(section(page, '値段が変わった契約')).toBeVisible();
  await expect(main(page)).not.toContainText(/\d(?:円|ドル)/);
  await look(page, '04-hidden');
  expect(errors).toEqual([]);
});
