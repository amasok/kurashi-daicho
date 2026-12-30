// ドル建ての資産 (docs/assets.md の A-9 の段 2)。中身は架空のもの。レートは、画面に付けた公開の値
import { expect, type Page, test } from '@playwright/test';
import type { Product } from '../packages/domain/src/library/index.ts';
import { fits, signUp } from './support/identity.ts';
import { button, fill, pressReady, row, sent, startNew, tab, title } from './support/library.ts';
import { putProducts } from './support/put-products.ts';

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
          '.field, .field-pair, .totals, .totals dd, .items a, .asset-groups li, .payment, .figures, .rows li, .button, .chips label',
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

const totals = (page: Page) => page.locator('.asset-totals');
const main = (page: Page) => page.getByRole('main');
const choose = (page: Page, name: string) => page.getByRole('radio', { name, exact: true }).check();
const rate = (page: Page) => page.getByLabel('買った日のレート（1 ドル、円）');
const hide = async (page: Page, hidden: boolean) => {
  await page.evaluate((is) => {
    if (is) localStorage.setItem('torisetsu-hide-amounts', '1');
    else localStorage.removeItem('torisetsu-hide-amounts');
  }, hidden);
  await page.reload();
};

test('海外株はドルで登録し、買った日のレートが入る。ドルと円の両方が出て、隠すとどちらも出ない', async ({
  page,
}) => {
  await signUp(page, 'e2e-440@example.com');
  await tab(page, '一覧').click();
  await startNew(page, '資産');
  await expect(page.getByRole('radio', { name: 'ドル', exact: true })).toHaveCount(0);
  await choose(page, 'ETF');
  await expect(page.getByRole('radio', { name: '円', exact: true })).toBeChecked();
  await expect(rate(page)).toHaveCount(0);
  await choose(page, '海外株');
  await expect(page.getByRole('radio', { name: 'ドル', exact: true })).toBeChecked();
  await fill(page, {
    ...{ 名前: 'あおぞら海外', '数（株）': '10', '買値（1 株、ドル）': '$150.25' },
    '買った日（なくてもよい）': '2026-01-10',
  });
  // 休みの日なので、前の営業日のもの
  await expect(rate(page)).toHaveValue('157.64');
  await expect(main(page)).toContainText('1月9日のレートです');
  await look(page, '01-new-dollar');

  // 人が直したら、日付を替えても残る。戻せる
  await rate(page).fill('158');
  await fill(page, { '買った日（なくてもよい）': '2025-06-02' });
  await expect(rate(page)).toHaveValue('158');
  await look(page, '02-rate-typed');
  await button(page, '6月2日のレート（142.73円）に戻す').click();
  await expect(rate(page)).toHaveValue('142.73');
  await fill(page, { '買った日（なくてもよい）': '2026-01-09' });
  await expect(rate(page)).toHaveValue('157.64');
  await pressReady(page, '保存する');
  await expect(title(page, 'あおぞら海外')).toBeVisible();

  await tab(page, '値段を入れる').click();
  await fill(page, { '1 株の値段（ドル）': '200' });
  await pressReady(page, '保存する');
  // 200 × 10 と、162.79 円。買ったのは 150.25 × 10 と、157.64 円
  await expect(totals(page)).toContainText('2,000ドル');
  await expect(totals(page)).toContainText('約 325,580円');
  await expect(totals(page)).toContainText('+497.50ドル');
  await expect(totals(page)).toContainText('+88,726円');
  await expect(main(page)).toContainText('1 ドル 162.79 円（2026年12月29日）');
  await expect(main(page)).toContainText('欧州中央銀行の参照レートから計算した値');
  await sent(page);

  await tab(page, '持ち分を、買った・売った').or(page.getByText('買った・売った').first()).click();
  await choose(page, '一部を売った');
  await fill(page, {
    ...{ 売った日: '2026-06-15', '売った数（株）': '4', '売った値段（1 株、ドル）': '180' },
  });
  await expect(page.getByLabel('売った日のレート（1 ドル、円）')).toHaveValue('160.19');
  // 4 × 180 × 160.19 - 4 × 150.25 × 157.64
  await expect(page.locator('.trade-preview')).toContainText('+119ドル、円では +20,595円');
  await look(page, '03-sell');
  await pressReady(page, '保存する');
  await expect(totals(page)).toContainText('1,200ドル');
  await page.getByText(/売買の記録 1 件/).click();
  await expect(main(page)).toContainText('（1 ドル 160.19円）');
  await look(page, '04-detail');
  await sent(page);

  // 実際の数に合わせるときは、その日のレートでなく、買ったときの平均が入る
  await page.getByText('買った・売った').first().click();
  await choose(page, '実際の数に合わせる');
  await expect(page.getByLabel('平均の買値のレート（1 ドル、円）')).toHaveCount(0);
  await fill(page, { '平均の買値（1 株、ドル）': '150.25' });
  await expect(page.getByLabel('平均の買値のレート（1 ドル、円）')).toHaveValue('157.64');
  await look(page, '13-adjust');
  await button(page, '戻る').click();

  await tab(page, 'お金').click();
  await expect(page.locator('.totals').first()).toContainText('195,348円');
  await look(page, '05-money');
  await hide(page, true);
  await expect(page.locator('.totals').first()).toContainText('•••円');
  await expect(main(page)).toContainText('1 ドル 162.79 円');
  await expect(page.locator('.items')).toContainText('•••ドル');
  await expect(main(page)).not.toContainText(/195,348|1,200/);
  await look(page, '06-money-hidden');
  await page.locator('.items').getByRole('link', { name: 'あおぞら海外' }).click();
  await expect(totals(page)).toContainText('•••ドル');
  await expect(main(page)).not.toContainText(/1,200|180|150\.25|195,348|\+/);
  await look(page, '07-detail-hidden');
});

/** レートのない持ち分 (買った日の分かるものと、分からないもの) と、円の ETF と、配当 */
const RECORDS: readonly Product[] = [
  {
    ...{ format: 2, kind: 'asset', name: 'あおぞら海外', warranties: [], documents: [] },
    ...{ editedAt: 1 },
    asset: { type: 'stock-foreign', typeChosen: true, currency: 'usd', region: '日本' },
    lots: [
      {
        ...{ id: '000000000001', holder: 'はると', quantity: 10, cost: 150 },
        ...{ boughtOn: '2026-01-09' as never, usdSen: 15_764 },
      },
      {
        ...{ id: '000000000002', holder: 'みお', quantity: 5, cost: 100 },
        boughtOn: '2025-06-02' as never,
      },
      { id: '000000000007', holder: 'そら', quantity: 1, cost: 100 },
    ],
    quotes: [
      { on: '2026-11-25' as never, price: 180, checkedAt: 1 },
      { on: '2026-12-25' as never, price: 200, checkedAt: Date.now() },
    ],
    dividends: [
      { id: '000000000003', amount: 0.5, month: 3, checkedAt: 1 },
      { id: '000000000004', amount: 0.5, month: 9, checkedAt: 1 },
    ],
    dividendLog: [{ id: '000000000005', on: '2026-06-15' as never, amount: 0.5, received: 6.75 }],
  },
  {
    ...{ format: 1, kind: 'asset', name: 'みずうみ指数', warranties: [], documents: [] },
    ...{ editedAt: 1, asset: { type: 'etf' } },
    lots: [{ id: '000000000006', holder: 'はると', quantity: 10, cost: 9000 }],
    quotes: [{ on: '2026-12-25' as never, price: 10_000, checkedAt: Date.now() }],
  },
];

test('買った日のレートは自動で補い、買った日も分からない持ち分は、目安だと伝えて、入れる所へつなぐ。円の銘柄は変わらない', async ({
  page,
}) => {
  const { recoveryKey } = await signUp(page, 'e2e-441@example.com');
  await putProducts(page, recoveryKey, RECORDS);
  await page.reload();
  await tab(page, 'お金').click();
  // 16 × 200 × 162.79 と、10 × 10,000
  await expect(page.locator('.totals').first()).toContainText('620,928円');
  // 下の 196,824 と、10 × 1,000
  await expect(page.locator('.totals').first()).toContainText('+206,824円');
  await expect(main(page)).toContainText(
    '買った日のレートが分からない持ち分が 1 つあり、差は、いまのレートで計算した目安です',
  );
  await expect(main(page)).toContainText('利回りは、いまのレートで計算しています');
  await look(page, '08-money-estimated');

  await row(page, 'みずうみ指数').click();
  await expect(totals(page)).toContainText('100,000円');
  await expect(main(page)).not.toContainText('ドル');
  await tab(page, 'お金').click();
  await page.locator('.items').getByRole('link', { name: 'あおぞら海外' }).click();
  await expect(totals(page)).toContainText('+1,100ドル');
  // 520,928 - 10 × 150 × 157.64 - 5 × 100 × 142.73 - 1 × 100 × 162.79
  await expect(totals(page)).toContainText('+196,824円');
  await expect(main(page)).toContainText('買った日は 1 ドル 142.73円（自動）');
  await expect(main(page)).toContainText('円の差は、買った日のレートを自動で使っています');
  // 6.75 × 160.19
  await expect(main(page)).toContainText('約 1,081円');
  await look(page, '09-detail-estimated');

  await page.getByRole('link', { name: /そらの分.*のレートを入れる/ }).click();
  await expect(rate(page)).toHaveValue('');
  await rate(page).fill('150');
  await pressReady(page, '保存する');
  await expect(main(page)).not.toContainText('目安です');
  // 520,928 - 236,460 - 71,365 - 15,000
  await expect(totals(page)).toContainText('+198,103円');

  await page.getByRole('link', { name: /みおの分.*のレートを入れる/ }).click();
  await expect(rate(page)).toHaveValue('142.73');
  await look(page, '10-lot');
  await pressReady(page, '保存する');
  await expect(page.getByRole('link', { name: /のレートを入れる/ })).toHaveCount(0);
  // 自動で補っていたものと同じ
  await expect(totals(page)).toContainText('+198,103円');
  await sent(page);

  await button(page, '編集').click();
  await expect(main(page)).toContainText('通貨は替えられません');
  await expect(page.getByRole('radio', { name: '円', exact: true })).toHaveCount(0);
  await look(page, '11-edit');
  await fill(page, { 名前: 'あおぞら世界' });
  await pressReady(page, '保存する');
  await expect(title(page, 'あおぞら世界')).toBeVisible();
  await expect(totals(page)).toContainText('3,200ドル');

  await tab(page, 'お金').click();
  await tab(page, '配当の予定').click();
  await expect(main(page)).toContainText('× 0.50ドル');
  await expect(main(page)).toContainText('欧州中央銀行の参照レートから計算した値');
  await look(page, '12-dividends');
});
