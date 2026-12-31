// エージェントが書き換えた項目の、前といまを並べて見る (docs/assets.md の「前の内容」)。中身は架空のもの
import { expect, type Page, test } from '@playwright/test';
import type { Product } from '../packages/domain/src/library/index.ts';
import { AGENT, connectAgent, note } from './support/agents.ts';
import { fits, press, signUp } from './support/identity.ts';
import { button, pressReady, row, sent, tab } from './support/library.ts';
import { putProducts } from './support/put-products.ts';

const NAME = 'ほしぞら自動車';
const [LOT, SPRING, AUTUMN, VOUCHER, GIFT] = [1, 2, 3, 4, 5].map((number) =>
  String(number).padStart(12, '0'),
) as [string, string, string, string, string];
const LINK = '00000000-0000-4000-8000-000000000001';
const MEMO = `${'小型車が中心の、架空の自動車会社。'.repeat(8)}長く持つつもり。`;
const STOCK = {
  ...{ format: 1, kind: 'asset', name: NAME, warranties: [], documents: [], editedAt: 1 },
  asset: { type: 'stock-jp', code: '0000', sector: '輸送用機器' },
  note: MEMO,
  lots: [{ id: LOT, holder: 'はると', account: 'ひかり証券', quantity: 100, cost: 2000 }],
  dividends: [
    { id: SPRING, month: 3, amount: 50, holdUntil: '03-28', checkedAt: 1 },
    { id: AUTUMN, month: 9, amount: 50, holdUntil: '09-28', checkedAt: 1 },
  ],
  benefits: [
    {
      ...{ id: VOUCHER, name: '架空の食事券', kind: 'amount', months: [3] },
      steps: [{ quantity: 100, value: 1000 }],
    },
    {
      ...{ id: GIFT, name: '架空のカレンダー', kind: 'amount', months: [9] },
      steps: [{ quantity: 100, value: 500 }],
    },
  ],
  links: [{ id: LINK, type: 'other', name: '決算の資料', url: 'https://example.com/ir' }],
} as unknown as Product;

const change = (page: Page, title: string | RegExp) =>
  note(page).getByRole('listitem').filter({ hasText: title });

async function look(page: Page, name: string): Promise<void> {
  const directory = process.env.BEFORE_SHOTS;
  for (const width of [320, 1200, 360]) {
    await page.setViewportSize({ width, height: 1600 });
    await fits(page);
    if (directory && width === 360) {
      await note(page).screenshot({ path: `${directory}/${name}.png` });
    }
  }
}

test('文章・配当の予定・優待・足したもの・消したものの、前といまが分かり、確かめると消える', async ({
  page,
  request,
}) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 360, height: 800 });
  const { recoveryKey } = await signUp(page, 'e2e-491@example.com');
  await putProducts(page, recoveryKey, [STOCK]);
  const { call, find } = await connectAgent(page, request, recoveryKey, { canDelete: true });
  await page.goto('/settings/agents');
  await press(page, `${AGENT}に資産を見せる範囲を選ぶ`);
  await page.getByRole('radio', { name: '全部', exact: true }).check();
  await press(page, '決める');
  await press(page, '復旧キーで開く');
  await page.getByLabel('復旧キー', { exact: true }).fill(recoveryKey);
  await button(page, '開く').click();
  await expect(page.getByRole('listitem').filter({ hasText: AGENT })).toContainText('資産：全部');

  const edit = async (input: object) => {
    const text = await call('update_product', { ...(await find(NAME)), ...input });
    expect(text).toContain('"updated":true');
    expect(text).not.toContain('長く持つつもり');
  };
  const changed = MEMO.replace('長く持つつもり', '来年に見直すつもり');
  // 間の値は出さない
  await edit({ note: '間のメモ' });
  await edit({
    note: changed,
    benefits: [{ id: VOUCHER, steps: [{ quantity: 100, value: 1500 }] }],
    removeBenefitIds: [GIFT],
    lots: [{ id: LOT, quantity: 200 }],
    removeLinkIds: [LINK],
  });
  const { id } = await find(NAME);
  const dividends = [
    { month: 3, amount: 55, holdUntil: '03-30' },
    { month: 9, amount: 50, holdUntil: '09-28' },
    { month: 6, amount: 10, holdUntil: '06-28' },
  ];
  expect(await call('update_assets', { updates: [{ id, dividends }] })).toContain('"updated":true');

  await page.goto('/');
  await tab(page, '一覧').click();
  await row(page, NAME).click();
  await expect(change(page, 'メモ')).toContainText('前…');
  await expect(change(page, 'メモ')).toContainText('長く持つつもり');
  await expect(change(page, 'メモ')).toContainText('来年に見直すつもり');
  const spring = change(page, '配当の予定：3月ごろ');
  await expect(spring).toContainText(/前1 株 50円\s*3月28日まで持つ/);
  await expect(spring).toContainText(/いま1 株 55円\s*3月30日まで持つ/);
  await expect(change(page, '配当の予定追加')).toContainText('6月ごろ');
  await expect(change(page, '株主優待：架空の食事券')).toContainText('1 回 1,500円分');
  await expect(change(page, '株主優待削除')).toContainText('架空のカレンダー');
  await expect(change(page, '持ち分：はるとの分')).toContainText(/前100 株いま200 株/);
  await expect(change(page, 'リンク削除')).toContainText('決算の資料');
  await expect(note(page)).not.toContainText('間のメモ');
  await expect(note(page)).not.toContainText('前の内容は残っていません');
  await look(page, '01-changed-360');
  await change(page, 'メモ').getByText('前の全文を見る').click();
  await expect(change(page, 'メモ')).toContainText(MEMO);
  await look(page, '02-long-note-open-360');

  // 金額を隠すと、額も数も、増えたか減ったかも出ない
  await tab(page, '設定').click();
  await page.getByRole('switch', { name: /金額を隠す/ }).click();
  await tab(page, '一覧').click();
  await row(page, NAME).click();
  await expect(change(page, '持ち分：はるとの分')).toContainText('隠している金額か数が変わって');
  await expect(note(page)).not.toContainText(/\d円|[2-9]00 株|1,500/);
  await look(page, '03-hidden-360');

  await pressReady(page, '合っています');
  await expect(note(page)).toHaveCount(0);
  await sent(page);
  await page.reload();
  await expect(page.getByRole('main')).toContainText('来年に見直すつもり');
  await expect(note(page)).toHaveCount(0);
});
