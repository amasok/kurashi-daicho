// エージェントが変えた内容を、前の内容に戻す (docs/assets.md の「前の内容に戻す」)。中身は架空のもの
import { expect, type Page, test } from '@playwright/test';
import type { Product } from '../packages/domain/src/library/index.ts';
import { AGENT, connectAgent, note } from './support/agents.ts';
import { admit, finish, found, HOME, openKeys, openVault, person } from './support/household.ts';
import { fits, press } from './support/identity.ts';
import { button, hideAmounts, pressReady, row, sent, tab } from './support/library.ts';
import { putProducts } from './support/put-products.ts';

const NAME = 'ほしぞら自動車';
const ACCESS = 'この保管庫を、エージェントに使わせる';
const KETTLE = '架空のケトル';
const [LOT, SPRING, VOUCHER] = ['1', '2', '3'].map((end) => end.padStart(12, '0')) as [
  string,
  string,
  string,
];
const LINK = '00000000-0000-4000-8000-000000000001';
const STOCK = {
  ...{ format: 1, kind: 'asset', name: NAME, warranties: [], documents: [], editedAt: 1 },
  asset: { type: 'stock-jp', code: '0000' },
  // 大きくて、前の内容に残せない
  note: '長く持つつもり。'.repeat(240),
  lots: [{ id: LOT, holder: 'はると', account: 'ひかり証券', quantity: 100, cost: 2000 }],
  dividends: [{ id: SPRING, month: 3, amount: 50, checkedAt: 1 }],
  benefits: [
    {
      ...{ id: VOUCHER, name: '架空の食事券', kind: 'amount', months: [3] },
      steps: [{ quantity: 100, value: 1000 }],
    },
  ],
  links: [{ id: LINK, type: 'other', name: '決算の資料', url: 'https://example.com/ir' }],
} as unknown as Product;

const change = (page: Page, title: string) =>
  note(page).getByRole('listitem').filter({ hasText: title });
const after = (page: Page) => note(page).getByRole('list', { name: '戻した後' });

async function look(page: Page, name: string): Promise<void> {
  const directory = process.env.UNDO_SHOTS;
  for (const width of [320, 1200, 390]) {
    await page.setViewportSize({ width, height: 1600 });
    await fits(page);
    if (directory && width === 390) {
      await note(page).screenshot({ path: `${directory}/${name}.png` });
    }
  }
}

test('エージェントが変えた内容を、1 つずつでも、まとめてでも、前の内容に戻せる', async ({
  browser,
  request,
}) => {
  test.setTimeout(300_000);
  const aoi = await person(browser, 'e2e-498@example.com');
  const sora = await person(browser, 'e2e-499@example.com');
  const { page, recoveryKey } = aoi;
  await putProducts(page, recoveryKey, [STOCK]);
  await found(aoi);
  await admit(aoi, sora, 'そら', { role: '見るだけ' });
  await openVault(aoi);
  await page.getByRole('switch', { name: ACCESS }).click();
  await openKeys(aoi);
  await expect(page.getByText('エージェントの設定を変えました')).toBeVisible();
  await page.goto('/');
  const { call, find } = await connectAgent(page, request, recoveryKey, {
    canDelete: true,
    shared: ['自分', HOME],
  });
  await page.goto('/settings/agents');
  await press(page, `${AGENT}に資産を見せる範囲を選ぶ`);
  await page.getByRole('radio', { name: '全部', exact: true }).check();
  await press(page, '決める');
  await openKeys(aoi);
  await expect(page.getByRole('listitem').filter({ hasText: AGENT })).toContainText('資産：全部');

  const edit = async (target: { id: string; version: number }, input: object) => {
    expect(await call('update_product', { ...target, ...input })).toContain('"updated":true');
  };
  const open = async (shown: Page, name: string) => {
    await shown.goto('/');
    await tab(shown, '一覧').click();
    await row(shown, name).click();
  };
  await edit(await find(NAME), {
    note: '短いメモ',
    benefits: [{ id: VOUCHER, steps: [{ quantity: 100, value: 1500 }] }],
    lots: [{ id: LOT, quantity: 200 }],
    removeLinkIds: [LINK],
  });
  const { id } = await find(NAME);
  const dividends = [
    { month: 3, amount: 50 },
    { month: 9, amount: 30 },
  ];
  expect(await call('update_assets', { updates: [{ id, dividends }] })).toContain('"updated":true');

  await open(page, NAME);
  await look(page, '01-changed-390');

  // 1 つだけ戻す。やめれば、何も変わらない
  const lot = change(page, '持ち分：はるとの分');
  await lot.getByRole('button', { name: /元に戻す/ }).click();
  await expect(after(page)).toContainText(/戻した後100 株/);
  await look(page, '02-ask-one-390');
  await button(page, 'やめる').click();
  await expect(lot).toContainText(/前100 株いま200 株/);
  await lot.getByRole('button', { name: /元に戻す/ }).click();
  await button(page, '戻す').click();
  await expect(page.getByText('元に戻しました。')).toBeVisible();
  await expect(lot).toHaveCount(0);
  await expect(page.getByRole('main')).toContainText('100 株');

  // 金額を隠すと、確かめの画面でも隠れる
  await tab(page, '設定').click();
  await hideAmounts(page);
  await open(page, NAME);
  await pressReady(page, '元に戻す');
  await expect(after(page)).toContainText('株主優待');
  await expect(note(page)).not.toContainText(/\d円|1,000|1,500/);
  await look(page, '03-hidden-390');
  await button(page, 'やめる').click();
  await tab(page, '設定').click();
  await page.getByRole('switch', { name: '金額を隠す' }).click();
  await expect(page.getByRole('switch', { name: '金額を隠す' })).not.toBeChecked();

  // まとめて戻す。戻せないものは、名前とわけを先に出す
  await open(page, NAME);
  await pressReady(page, '元に戻す');
  const left = note(page).getByRole('group', { name: '戻せないもの' });
  await expect(left).toContainText('メモ');
  await expect(left).toContainText('前の内容が残っていないので、戻せません。');
  await expect(after(page)).toContainText('足し直します');
  await expect(after(page)).toContainText('決算の資料');
  await expect(after(page)).toContainText('消します');
  await expect(after(page)).toContainText('1 回 1,000円分');
  await look(page, '04-ask-all-390');
  await button(page, '戻す').click();
  await expect(page.getByText('元に戻しました。')).toBeVisible();

  // 戻せないものだけが残る
  await expect(note(page).getByRole('listitem')).toHaveCount(1);
  await expect(change(page, 'メモ')).toContainText('前の内容は残せませんでした。');
  await expect(button(page, '元に戻す')).toHaveCount(0);
  await look(page, '05-left-390');
  await sent(page);
  await page.reload();
  await expect(change(page, 'メモ')).toBeVisible();
  await expect(page.getByRole('main')).toContainText('決算の資料');
  await expect(page.getByRole('main')).not.toContainText('1,500円');

  // 足されたばかりの記録は、記録ごと消してもらう
  const read = async <T>(name: string, input: object) => {
    const text = await call(name, input);
    return JSON.parse(text.slice(text.indexOf('\n') + 1)) as T;
  };
  const { vaults } = await read<{ vaults: { id: string; shared: boolean }[] }>('list_vaults', {});
  const vault = vaults.find(({ shared }) => shared)?.id;
  await call('add_product', { vault, name: KETTLE, model: 'KT-1' });
  const kettle = async () => {
    const { products } = await read<{ products: { id: string; version: number }[] }>(
      'find_products',
      { vault, query: KETTLE },
    );
    const [found] = products;
    if (!found) throw new Error('製品がない');
    return { id: found.id, version: found.version };
  };
  // 続けて直しても、まだ足されたばかり
  await edit(await kettle(), { vault, maker: '架空電機' });
  await open(page, KETTLE);
  await expect(note(page)).toContainText('「この製品を消す」で消せます');
  await expect(button(page, '元に戻す')).toHaveCount(0);
  await pressReady(page, '合っています');
  await expect(note(page)).toHaveCount(0);
  await sent(page);
  await edit(await kettle(), { vault, model: 'KT-9' });

  // 見るだけの人には出さない
  await open(sora.page, KETTLE);
  await expect(sora.page.getByRole('main')).toContainText('KT-9');
  await expect(button(sora.page, '元に戻す')).toHaveCount(0);

  await open(page, KETTLE);
  await pressReady(page, '元に戻す');
  await button(page, '戻す').click();
  await expect(note(page)).toHaveCount(0);
  await expect(page.getByRole('main')).toContainText('KT-1');
  await sent(page);
  await expect(async () => {
    await open(sora.page, KETTLE);
    await expect(sora.page.getByRole('main')).toContainText('KT-1', { timeout: 2000 });
  }).toPass();
  await finish([aoi, sora]);
});
