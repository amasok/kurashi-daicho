// エージェントが値段をまとめて入れ、人が見て、確かめて、消す (docs/assets.md の「値段の記録」)。中身は架空のもの
import { expect, type Page, test } from '@playwright/test';
import type { Product } from '../packages/domain/src/library/index.ts';
import { AGENT, connectAgent, note } from './support/agents.ts';
import { fits, press, signUp } from './support/identity.ts';
import { button, pressReady, row, sent, tab } from './support/library.ts';
import { putProducts } from './support/put-products.ts';

const daysAgo = (days: number) => {
  const date = new Date(Date.now() - days * 24 * 60 * 60_000);
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(date);
};
const stock = (name: string, asset: object, price: number, format = 1) =>
  ({
    ...{ format, kind: 'asset', name, warranties: [], documents: [], editedAt: 1, asset },
    lots: [{ id: '000000000001', holder: 'はると', quantity: 10, cost: price }],
    quotes: [{ on: daysAgo(3), price, checkedAt: Date.now() - 3 * 24 * 60 * 60_000 }],
  }) as unknown as Product;
const RECORDS = [
  stock('ほしぞら自動車', { type: 'stock-jp', code: '0000' }, 2600),
  stock('あおぞら海外', { type: 'stock-foreign', typeChosen: true, currency: 'usd' }, 180, 2),
];

const main = (page: Page) => page.getByRole('main');

async function look(page: Page, name: string): Promise<void> {
  const directory = process.env.ASSET_SHOTS;
  for (const width of [320, 1200, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(page.locator('.list-pane, .detail-pane')).toHaveCount(width > 1000 ? 2 : 1);
    await fits(page);
    if (directory) {
      await page.screenshot({ path: `${directory}/${name}-${String(width)}.png`, fullPage: true });
    }
  }
}

test('まとめて入れた値段が評価額に出て、大きく違うものだけを確かめ、消すと戻らない', async ({
  page,
  request,
}) => {
  // 登録と鍵の計算を挟む
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 390, height: 844 });
  const { recoveryKey } = await signUp(page, 'e2e-450@example.com');
  await putProducts(page, recoveryKey, RECORDS);
  const { call } = await connectAgent(page, request, recoveryKey);
  await page.goto('/settings/agents');
  await press(page, `${AGENT}に資産を見せる範囲を選ぶ`);
  await page.getByRole('radio', { name: '値段の更新だけ', exact: true }).check();
  await press(page, '決める');
  await press(page, '復旧キーで開く');
  await page.getByLabel('復旧キー', { exact: true }).fill(recoveryKey);
  await button(page, '開く').click();
  await expect(page.getByRole('listitem').filter({ hasText: AGENT })).toContainText(
    '資産：値段の更新だけ',
  );

  const listed = await call('list_stale_assets', {});
  const { assets } = JSON.parse(listed.slice(listed.indexOf('\n') + 1)) as {
    assets: { id: string; name: string; currency: string }[];
  };
  expect(assets).toHaveLength(2);
  const prices = assets.map(({ id, currency }) => ({
    ...{ id, currency, priceOn: daysAgo(1) },
    price: currency === 'usd' ? 200 : 2750,
  }));
  expect(await call('update_prices', { prices })).toContain('"written":2');

  await page.goto('/');
  await tab(page, 'お金').click();
  await row(page, 'ほしぞら自動車').click();
  await expect(page.locator('.asset-totals')).toContainText('27,500円');
  // いつもの値段は、確かめてもらわない。だれが入れたかは分かる
  await expect(main(page)).toContainText(`${AGENT} が更新`);
  await expect(note(page)).toHaveCount(0);
  await main(page).getByText('値段の記録 2 件を見る').click();
  await expect(main(page).getByRole('link', { name: /2,750円/ })).toContainText(
    'エージェントが入れた',
  );
  await look(page, '01-routine');
  await tab(page, 'お金').click();
  await expect(page.getByText(/ほしぞら自動車/).first()).toBeVisible();
  await expect(page.getByRole('button', { name: /確かめるもの/ })).toHaveCount(0);

  // 大きく違う値段は、確かめてもらう
  const far = {
    ...{ id: assets.find(({ currency }) => currency === 'jpy')?.id, currency: 'jpy' },
    ...{ price: 27_500, priceOn: daysAgo(0), priceChecked: true },
  };
  expect(await call('update_prices', { prices: [far] })).toContain('"written":1');
  await page.reload();
  await row(page, 'ほしぞら自動車').click();
  await expect(note(page)).toContainText('値段 1 つ');
  await expect(note(page)).toContainText('前と大きく違う');
  await look(page, '02-asked');
  await press(page, '合っています');
  await expect(note(page)).toHaveCount(0);
  await sent(page);
  await expect(page.locator('.asset-totals')).toContainText('275,000円');

  await tab(page, 'お金').click();
  await row(page, 'あおぞら海外').click();
  await expect(page.locator('.asset-totals')).toContainText('2,000ドル');
  await main(page).getByText('値段の記録 2 件を見る').click();
  await main(page)
    .getByRole('link', { name: /200ドル/ })
    .click();
  await press(page, 'この値段を消す');
  await pressReady(page, '消す');
  await expect(page.locator('.asset-totals')).toContainText('1,800ドル');
  await sent(page);
  await page.reload();
  await expect(page.locator('.asset-totals')).toContainText('1,800ドル');
  await expect(note(page)).toHaveCount(0);

  // 値段の記録そのものは、どの一覧にも出ない
  for (const name of ['お金', '一覧']) {
    await tab(page, name).click();
    await expect(page.getByText('資産の値段（AI エージェント）')).toHaveCount(0);
  }
});
