// 資産の合計の推移 (docs/assets.md の「推移」)。中身は架空のもので、額は手で計算した
import { expect, type Page, test } from '@playwright/test';
import type { Product } from '../packages/domain/src/library/index.ts';
import { fits, signUp } from './support/identity.ts';
import { button, hideAmounts, tab, title } from './support/library.ts';
import { putProducts } from './support/put-products.ts';

const LOTS = ['000000000001', '000000000002'] as const;
const part = (name: string, rest: object): Product => ({
  ...{ format: 1, kind: 'asset', name, warranties: [], documents: [], editedAt: 1 },
  ...rest,
});
const quotes = (...all: (readonly [string, number])[]) =>
  all.map(([on, price]) => ({ on, price, checkedAt: 1 }));

const HOLDINGS: readonly Product[] = [
  part('ほしぞら自動車', {
    asset: { type: 'stock-jp' },
    lots: [
      // 買った日が分からない
      { id: LOTS[0], holder: 'はると', wrapper: 'specific', quantity: 100, cost: 700 },
      {
        ...{ id: LOTS[1], holder: 'みお', wrapper: 'nisa-growth', quantity: 100, cost: 1000 },
        boughtOn: '2026-03-10',
      },
    ],
    trades: [
      {
        ...{ id: '000000000011', lotId: LOTS[1], on: '2026-12-10', kind: 'buy' },
        ...{ quantity: 50, price: 1200 },
      },
    ],
    quotes: quotes(
      ['2025-09-20', 800],
      ['2026-03-20', 1000],
      ['2026-11-20', 1200],
      ['2026-12-20', 1300],
      ['2027-01-15', 1400],
    ),
  }),
  part('みどり投信', {
    asset: { type: 'fund' },
    lots: [
      {
        ...{
          id: LOTS[0],
          holder: 'はると',
          wrapper: 'specific',
          quantity: 1_000_000,
          cost: 10_000,
        },
        boughtOn: '2026-05-01',
      },
    ],
    quotes: quotes(['2026-10-31', 11_000]),
  }),
  part('あおば銀行', {
    ...{ format: 5, asset: { type: 'cash', holder: 'みお' } },
    balances: [
      { on: '2026-06-30', amount: 500_000, checkedAt: 1 },
      { on: '2026-12-25', amount: 450_000, checkedAt: 1 },
    ],
  }),
];

/** どの幅でもはみ出さないことを確かめ、TREND_SHOTS に置き場所を渡したときだけ、写真を撮る */
async function look(page: Page, name: string): Promise<void> {
  const directory = process.env.TREND_SHOTS;
  for (const width of [320, 1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await fits(page);
    if (!directory) continue;
    await page.setViewportSize({ width, height: 1900 });
    await page.screenshot({ path: `${directory}/${name}-${String(width)}.png` });
    await page.setViewportSize({ width, height: 844 });
  }
}

test('月の棒を押すと額と差が出る。さかのぼり、しぼり、隠せて、足りない月は数を出す', async ({
  page,
}) => {
  // 登録と鍵の計算を挟む
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 390, height: 844 });
  const errors: string[] = [];
  page.on('pageerror', ({ message }) => errors.push(message));
  const { recoveryKey } = await signUp(page, 'e2e-500@example.com');
  await putProducts(page, recoveryKey, HOLDINGS);
  await page.clock.setFixedTime(new Date('2027-01-31T23:59:00+09:00'));
  await page.reload();
  await tab(page, 'お金').click();
  const band = page.locator('.totals');
  await expect(band).toContainText('1,900,000円');
  await page.getByRole('link', { name: /^推移/ }).click();
  await expect(title(page, '推移')).toBeVisible();

  const bars = page.getByRole('group', { name: '月を選ぶ' }).getByRole('button');
  const bar = (name: string) =>
    bars.and(page.getByRole('button', { name: new RegExp(`^${name}`) }));
  const shown = page.locator('.trend-month');
  // 今日の棒は、「お金」の合計と同じ
  await expect(bars).toHaveCount(12);
  await expect(bar('今日')).toHaveAttribute('aria-pressed', 'true');
  await expect(shown).toContainText('今日（2027年1月31日）');
  await expect(shown.getByRole('status')).toContainText('1,900,000円');
  await look(page, '01-today');

  // 12 月: 50 株 × 1,200 円を買い足し、残高が 5 万円減り、200 株が 100 円ずつ、50 株が 100 円ずつ上がった
  await bar('2026年12月').click();
  await expect(shown).toContainText('2026年12月31日');
  await expect(shown).toContainText('約 1,875,000円');
  await expect(shown).toContainText('前の月の終わりとの差+35,000円');
  await expect(shown).toContainText('買い足しと売った分+10,000円');
  await expect(shown).toContainText('値動き+25,000円');
  await expect(shown).not.toContainText('どちらか分からない分');
  await expect(shown).toContainText('前から持っていたとみなした持ち分 1 つ');
  await look(page, '02-december');

  // 投資信託の値段が、まだない月
  await bar('2026年9月').click();
  await expect(shown).toContainText('700,000円');
  await expect(shown).toContainText('合計に入れていないもの');
  await expect(shown).toContainText('まだ値段の記録がない持ち分 1 つ');
  await expect(bar('2026年9月')).toContainText('※');
  await look(page, '03-missing');
  await bar('2026年10月').click();
  await expect(shown).toContainText('どちらか分からない分+1,100,000円');

  const table = page.getByRole('table', { name: '月の終わりの額（円）' });
  await expect(table.getByRole('row', { name: /^2026年12月/ }).getByRole('cell')).toHaveText([
    ...['約 1,875,000', '1,680,000', '+35,000', '0'],
  ]);

  // 12 か月ずつさかのぼる
  await button(page, 'もっと前').click();
  await expect(bars).toHaveCount(5);
  await expect(bar('2026年1月')).toHaveAttribute('aria-pressed', 'true');
  await expect(button(page, 'もっと前')).toBeDisabled();
  await bar('2025年9月').click();
  await expect(shown).toContainText('80,000円');
  await expect(shown).toContainText('比べる記録がありません');
  await look(page, '04-older');
  await button(page, '新しいほうへ').click();
  await expect(bars).toHaveCount(12);

  // 「お金」でしぼると、ここも、しぼった分だけになる
  await button(page, '戻る').click();
  await page.getByRole('button', { name: /^しぼる/ }).click();
  await page.getByRole('checkbox', { name: 'NISA 全部', exact: true }).check();
  await button(page, '閉じる').click();
  await page.getByRole('link', { name: /^推移/ }).click();
  await expect(shown.getByRole('status')).toContainText('210,000円');
  await expect(bars).toHaveCount(11);
  await look(page, '05-nisa');

  // 日本時間で日が替わると、先月の終わりと今日に分かれる
  await page.clock.setFixedTime(new Date('2027-02-01T00:01:00+09:00'));
  await page.reload();
  await expect(shown).toContainText('今日（2027年2月1日）');
  await expect(bar('2027年1月')).toHaveAttribute('aria-label', /^2027年1月 210,000円/);

  // 隠すと、棒も表も出ない
  await button(page, '戻る').click();
  await tab(page, '設定').click();
  await hideAmounts(page);
  await tab(page, 'お金').click();
  await page.getByRole('link', { name: /^推移/ }).click();
  await expect(page.getByText('金額を隠している間は、推移を出しません。')).toBeVisible();
  await expect(page.locator('.trend-chart, .trend-month')).toHaveCount(0);
  await expect(page.getByRole('table')).toHaveCount(0);
  await expect(page.getByRole('main')).not.toContainText(/\d,\d{3}/);
  expect(errors).toEqual([]);
});
