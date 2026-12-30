// 契約のドルの支払い (docs/usd-contracts.md)。中身は架空のもの。レートは、画面に付けた公開の値
import { expect, type Page, test } from '@playwright/test';
import type { Product } from '../packages/domain/src/library/index.ts';
import { fits, signUp } from './support/identity.ts';
import { button, fill, pressReady, sent, startNew, tab, title } from './support/library.ts';
import { putProducts } from './support/put-products.ts';

test.beforeEach(async ({ page }) => {
  // 登録と鍵の計算を挟む
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 390, height: 844 });
});

/** どの幅でもはみ出さないことを確かめ、USD_SHOTS に置き場所を渡したときだけ、写真を撮る */
async function look(page: Page, name: string): Promise<void> {
  const directory = process.env.USD_SHOTS;
  for (const width of [320, 1200, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(page.locator('.list-pane, .detail-pane')).toHaveCount(width > 1000 ? 2 : 1);
    await fits(page);
    const cut = await page.evaluate(() =>
      Array.from(
        document.querySelectorAll(
          '.field, .field-pair, .totals, .totals dd, .items a, .payment, .figures, .rows li, .button, .chips label',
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

const main = (page: Page) => page.getByRole('main');
const choose = (page: Page, name: string) => page.getByRole('radio', { name, exact: true }).check();
const paying = (page: Page, name: string) => page.locator('.items').getByRole('link', { name });
const totals = (page: Page) => page.locator('.totals').first();

test('契約をドルで登録し、値上げもドルで比べる。合計はいまのレートの円で、隠すとどちらも出ない', async ({
  page,
}) => {
  await signUp(page, 'e2e-451@example.com');
  await tab(page, '一覧').click();
  await startNew(page, '契約');
  await expect(page.getByRole('radio', { name: '円', exact: true })).toBeChecked();
  await choose(page, 'ドル');
  await fill(page, { 名前: 'ほしぞら文書', '金額（ドル）': '12.5' });
  // 12.5 × 162.79
  await expect(main(page)).toContainText('いまのレートで 約 2,035円');
  await look(page, '01-new');
  await pressReady(page, '保存する');
  await expect(title(page, 'ほしぞら文書')).toBeVisible();
  const payment = page.locator('.payment');
  await expect(payment).toContainText('毎月 12.50ドル');
  await expect(payment).toContainText('約 2,035円');
  await expect(main(page)).toContainText('1 ドル 162.79 円（2026年12月29日）');
  await expect(main(page)).toContainText('カード会社のレートと手数料');
  await look(page, '02-detail');
  await sent(page);

  await button(page, '月額の金額が変わった').click();
  await expect(page.getByRole('radio', { name: 'ドル', exact: true })).toBeChecked();
  await fill(page, { '金額（ドル）': '15' });
  await look(page, '03-price');
  await pressReady(page, '保存する');
  await expect(payment).toContainText('毎月 15ドル');
  await sent(page);

  await tab(page, 'お金').click();
  await expect(totals(page)).toContainText('約 2,442円');
  await expect(main(page)).toContainText('欧州中央銀行の参照レートから計算した値');
  await look(page, '04-money');
  await page.evaluate(() => {
    localStorage.setItem('torisetsu-hide-amounts', '1');
  });
  await page.reload();
  await expect(totals(page)).toContainText('•••円');
  await expect(page.locator('.items')).toContainText('•••ドル');
  await expect(main(page)).not.toContainText(/2,442|15ドル|12\.50/);
  await look(page, '05-money-hidden');
});

const day = (text: string) => text as never;
const id = (digit: number) => `${String(digit).repeat(8)}-1111-4111-8111-111111111111`;
/** ドルの値上げ、円からドルに替えたもの、円だけのもの */
const RECORDS: readonly Product[] = [
  {
    ...{ format: 4, kind: 'contract', name: 'あおぞら設計', warranties: [], documents: [] },
    editedAt: 1,
    payments: [
      { id: id(1), name: '基本' },
      { id: id(2), name: '追加の席' },
    ],
    history: [
      { id: id(3), on: day('2026-01-01'), paymentId: id(1), amount: 20, currency: 'usd', every: 1 },
      { id: id(4), on: day('2026-06-01'), paymentId: id(1), amount: 25, currency: 'usd', every: 1 },
      { id: id(5), on: day('2026-01-01'), paymentId: id(2), amount: 1500, every: 1 },
    ],
  },
  {
    ...{ format: 4, kind: 'contract', name: 'ゆうやけ保管', warranties: [], documents: [] },
    editedAt: 1,
    payments: [{ id: id(6), name: '年額' }],
    history: [
      { id: id(7), on: day('2025-02-01'), paymentId: id(6), amount: 9000, every: 12 },
      {
        id: id(8),
        on: day('2026-02-01'),
        paymentId: id(6),
        amount: 60,
        currency: 'usd',
        every: 12,
      },
    ],
  },
  {
    ...{ format: 1, kind: 'contract', name: 'みずうみ動画', warranties: [], documents: [] },
    ...{ editedAt: 1, payments: [{ id: id(9), name: '月額' }] },
    history: [
      { id: `0${id(1).slice(1)}`, on: day('2026-01-01'), paymentId: id(9), amount: 990, every: 1 },
    ],
  },
];

test('1 つの契約に円とドルが混じっても円で足し、通貨を替えたことは値上げと書かない', async ({
  page,
}) => {
  const { recoveryKey } = await signUp(page, 'e2e-452@example.com');
  await putProducts(page, recoveryKey, RECORDS);
  await page.reload();
  await tab(page, 'お金').click();
  // 25 × 162.79 + 1,500 + 5 × 162.79 + 990 = 7,373.7
  await expect(totals(page)).toContainText('約 7,374円');
  await expect(paying(page, 'あおぞら設計')).toContainText('月あたり 約 5,570円');
  await expect(paying(page, 'ゆうやけ保管')).toContainText('毎年 60ドル（月あたり 約 814円）');
  const changes = page.getByLabel('金額が変わった記録');
  await expect(changes).toContainText('5ドルの値上げ');
  await expect(changes).toContainText('円からドルに替えた');
  await expect(changes).toContainText('9,000円 → 60ドル');
  await look(page, '06-money-mixed');

  await paying(page, 'ゆうやけ保管').click();
  await page.getByRole('link', { name: /2026年2月1日から/ }).click();
  await expect(page.getByLabel('金額（ドル）')).toHaveValue('60');
  await look(page, '07-history');
  await choose(page, '円');
  await fill(page, { 金額: '9500' });
  await pressReady(page, '保存する');
  await expect(page.locator('.payment')).toContainText('毎年 9,500円');
  await expect(main(page)).not.toContainText('ドル');
});
