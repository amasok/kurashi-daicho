// 資産の登録・持ち分・値段・精錬分割 (docs/assets.md の A-1)。中身は架空のもの
import { expect, type Page, test } from '@playwright/test';
import type { Product } from '../packages/domain/src/library/index.ts';
import { fits, signUp } from './support/identity.ts';
import {
  button,
  fill,
  openDetails,
  pressReady,
  row,
  sent,
  startNew,
  tab,
  title,
} from './support/library.ts';
import { putProducts } from './support/put-products.ts';

test.beforeEach(async ({ page }) => {
  // 登録と鍵の計算を挟む
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 390, height: 844 });
});

function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', ({ message }) => errors.push(message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  return errors;
}

/** どの幅でもはみ出さないことを確かめ、ASSET_SHOTS に置き場所を渡したときだけ、写真を撮る */
async function look(page: Page, name: string): Promise<void> {
  const directory = process.env.ASSET_SHOTS;
  for (const width of [320, 1200, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(page.locator('.list-pane, .detail-pane')).toHaveCount(width > 1000 ? 2 : 1);
    await fits(page);
    // ヒートマップは、幅が変わったあとに並べ直す
    const cut = () =>
      page.evaluate(() =>
        Array.from(
          document.querySelectorAll(
            '.list-pane, .detail-pane, .field, .field-pair, .totals, .totals dd, .items a, .asset-groups li, .heat, .heat-map, .heat-key, .heat-key span, .heat-pick, .orders, .payment, .figures, .rows li, .button, .chips label',
          ),
        )
          .filter((element) => element.scrollWidth > element.clientWidth + 1)
          .map(({ className }) => className),
      );
    await expect.poll(cut, `${name} ${String(width)}`).toEqual([]);
    if (directory) {
      await page.screenshot({ path: `${directory}/${name}-${String(width)}.png`, fullPage: true });
    }
  }
}

const section = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
const totals = (page: Page) => page.locator('.asset-totals');
const choose = (page: Page, name: string) => page.getByRole('radio', { name, exact: true }).check();
const dayBefore = (page: Page, days: number) =>
  page.evaluate((count) => new Date(Date.now() - count * 864e5).toLocaleDateString('sv-SE'), days);

async function addPrice(page: Page, unit: string, price: string, on?: string): Promise<void> {
  await tab(page, '値段を入れる').click();
  await fill(page, {
    [`${unit}${unit.endsWith('g') ? ' ' : ''}の値段（円）`]: price,
    ...(on && { いつの値段か: on }),
  });
  await pressReady(page, '保存する');
  await expect(tab(page, '値段を入れる')).toBeVisible();
}

test('株を 2 人の持ち分で入れ、値段を入れると、評価額と差が出る。隠すと、割合もグラフも出ない', async ({
  page,
}) => {
  await signUp(page, 'e2e-207@example.com');
  const errors = watchErrors(page);
  await tab(page, '一覧').click();
  await startNew(page, '資産');
  await look(page, '01-new-stock');
  await expect(page.getByText('口座の番号は入れません。')).toBeVisible();
  // 持ち分に何か入れたら、数を聞く
  await fill(page, { 名前: 'ほしぞら自動車', 証券コード: '0000', セクター: '輸送用機器' });
  await fill(page, { だれのもの: 'はると', 証券口座: 'ひかり証券', '買値（1 株、円）': '2,000' });
  await choose(page, 'NISA 成長投資枠');
  await pressReady(page, '保存する');
  await expect(page.getByRole('alert').getByText(/^数を、/)).toBeVisible();
  await expect(page.getByLabel('数（株）')).toBeFocused();
  await fill(page, { '数（株）': '１，０００' });
  await pressReady(page, '保存する');
  await expect(title(page, 'ほしぞら自動車')).toBeVisible();
  await expect(totals(page)).toContainText('値段がまだです');
  await expect(totals(page)).toContainText('2,000,000円');
  await look(page, '02-stock-no-price');

  // 前に使った名前は、押して選べる
  await tab(page, '持ち分を足す').click();
  await expect(page.getByRole('radio', { name: 'はると', exact: true })).toBeVisible();
  await choose(page, 'ほかの人');
  await fill(page, { ほかの人の名前: 'みお', 証券口座: 'みなみ証券', '数（株）': '500' });
  await choose(page, '特定口座');
  await look(page, '03-add-lot');
  await pressReady(page, '保存する');
  await expect(section(page, '持ち分')).toContainText('みおの分');

  await addPrice(page, '1 株', '2500', await dayBefore(page, 60));
  await expect(section(page, '1 株の値段').getByRole('img')).toHaveCount(0);
  await addPrice(page, '1 株', '2300.5', await dayBefore(page, 30));
  await addPrice(page, '1 株', '2650');
  await expect(totals(page)).toContainText('3,975,000円');
  await expect(totals(page)).toContainText('+650,000円');
  await expect(totals(page)).toContainText('+32.5%');
  await expect(page.getByText('買値のない持ち分が 1 つあり、差に入れていません。')).toBeVisible();
  await expect(section(page, '1 株の値段').getByRole('img')).toBeVisible();

  await page.getByRole('link', { name: '会社のことを書く' }).click();
  await fill(page, { どんなものか: '小型車が中心の、架空の自動車会社。' });
  await pressReady(page, '保存する');
  await expect(section(page, '会社のこと')).toContainText('架空の自動車会社');
  await sent(page);
  await look(page, '04-stock');

  // 1 件ずつ直して消せる
  await page.getByRole('link', { name: 'みおの分（みなみ証券、500 株）を直す' }).click();
  await fill(page, { '買値（1 株、円）': '2400' });
  await look(page, '05-edit-lot');
  await pressReady(page, '保存する');
  await expect(totals(page)).toContainText('+775,000円');
  await expect(totals(page)).toContainText('+24.2%');
  await page.getByText('値段の記録 3 件を見る').click();
  await section(page, '1 株の値段')
    .getByRole('link', { name: /2,300\.5円/ })
    .click();
  await look(page, '06-edit-price');
  await pressReady(page, 'この値段を消す');
  await pressReady(page, '消す');
  await expect(page.getByText('値段の記録 2 件を見る')).toBeVisible();

  // 数の意味が変わる種類は、選ばせない
  await button(page, '編集').click();
  await expect(page.getByRole('radio', { name: '海外株', exact: true })).toBeVisible();
  await expect(page.getByRole('radio', { name: 'ETF', exact: true })).toBeVisible();
  await expect(page.getByRole('radio', { name: /前のまま/ })).toHaveCount(0);
  await expect(page.getByRole('radio', { name: '金', exact: true })).toHaveCount(0);
  await look(page, '07-edit');
  await button(page, '戻る').click();

  // 金額を隠すと、割合からも、線の形からも分からない
  await tab(page, '設定').click();
  await page.getByRole('switch', { name: /金額を隠す/ }).click();
  await tab(page, '一覧').click();
  await row(page, 'ほしぞら自動車').click();
  await expect(totals(page)).toContainText('•••円');
  await expect(totals(page)).not.toContainText('%');
  await expect(section(page, '1 株の値段').getByRole('img')).toHaveCount(0);
  await expect(page.getByRole('main')).not.toContainText(/\d円/);
  await look(page, '08-stock-hidden');
  expect(errors).toEqual([]);
});

test('金を一部だけ精錬分割し、入れ間違いを取り消せる。買った額は変わらない', async ({ page }) => {
  await signUp(page, 'e2e-208@example.com');
  const errors = watchErrors(page);
  await tab(page, '一覧').click();
  await startNew(page, '資産');
  await choose(page, '金');
  await fill(page, { 名前: '金地金', 純度: '99.99%', だれのもの: 'はると', 保管場所: '貸金庫' });
  await fill(page, { '1 本の重さ（g）': '1000', 本数: '3', '買値（1 g、円）': '4300' });
  await fill(page, { 買った店: 'かがやき貴金属', '買った日（なくてもよい）': '2012-05-18' });
  await openDetails(page);
  await fill(page, { メモ: '計算書は、金庫の中' });
  await look(page, '11-new-gold');
  await pressReady(page, '保存する');
  await expect(title(page, '金地金')).toBeVisible();
  await expect(totals(page)).toContainText('12,900,000円');
  await addPrice(page, '1 g', '20000');
  await expect(totals(page)).toContainText('60,000,000円');
  await expect(totals(page)).toContainText('+47,100,000円');
  const history = section(page, '手に入れた流れ');
  await expect(history).toContainText('1 kg を 3 本買った');

  await tab(page, '精錬分割を足す').click();
  await fill(page, { 分割した日: '2024-09-03', 頼んだ所: 'かがやき貴金属' });
  await fill(page, { 分割する本数: '1', '1 本の重さ（g）': '100', 本数: '11' });
  await expect(page.getByText('分割の前より 100 g 重くなっています')).toBeVisible();
  await pressReady(page, '保存する');
  await expect(page.getByRole('alert').getByText('前より重くなっています')).toBeVisible();
  await expect(page.getByLabel('本数', { exact: true })).toBeFocused();
  await fill(page, { 本数: '10', '手数料（円）': '165,000' });
  await expect(page.getByText('分割の前と同じです')).toBeVisible();
  await expect(page.getByText('100 g の 1 本あたり 430,000円です。')).toBeVisible();
  await look(page, '12-split');
  await pressReady(page, '保存する');
  const lots = section(page, '持っている分');
  await expect(lots).toContainText('100 g × 10 本');
  await expect(lots).toContainText('1 kg × 2 本');
  await expect(history).toContainText('1 kg を 3 本買った');
  await expect(history).toContainText('100 g × 10 本に分割');
  await expect(history).toContainText('手数料 165,000円');
  await expect(totals(page)).toContainText('+47,100,000円');
  await sent(page);
  await look(page, '13-gold');

  const received = page.getByRole('link', { name: /100 g × 10 本）を直す$/ });
  await received.click();
  await look(page, '14-edit-split');
  await pressReady(page, '精錬分割を取り消す');
  await pressReady(page, '取り消す');
  await expect(lots).toContainText('1 kg × 3 本');
  await expect(received).toHaveCount(0);
  await expect(totals(page)).toContainText('+47,100,000円');

  // 手放すと、評価額を出さない。戻せる
  await pressReady(page, '手放した');
  await pressReady(page, '手放したものに移す');
  await expect(page.getByText('手放したものに移しました。')).toBeVisible();
  await expect(totals(page)).toHaveCount(0);
  await look(page, '15-gold-gone');
  await pressReady(page, '一覧に戻す');
  await expect(totals(page)).toContainText('60,000,000円');
  await sent(page);
  await page.reload();
  await expect(totals(page)).toContainText('60,000,000円');
  expect(errors).toEqual([]);
});

test('保管庫を替えたら、前の保管庫で選んだ持ち主を残さない', async ({ page }) => {
  const { recoveryKey } = await signUp(page, 'e2e-213@example.com');
  await tab(page, '設定').click();
  await page.getByRole('link', { name: '作る', exact: true }).click();
  await fill(page, { 保管庫の名前: 'みどり家', あなたの名前: 'あおい' });
  await button(page, '作る').click();
  await button(page, '復旧キーで開く').click();
  await fill(page, { 復旧キー: recoveryKey });
  await button(page, '開く').click();
  await expect(page.getByText('みどり家').first()).toBeVisible();

  const register = async (name: string, vault: string, holder: string) => {
    await tab(page, '一覧').click();
    await startNew(page, '資産');
    await page.getByLabel(vault).check();
    await fill(page, { 名前: name, だれのもの: holder, '数（株）': '1' });
    await pressReady(page, '保存する');
    await expect(title(page, name)).toBeVisible();
    await sent(page);
  };
  await register('ほしぞら自動車', '自分（あなただけ）', 'はると');
  await register('みなと電機', 'みどり家（共有）', 'みお');

  await tab(page, '一覧').click();
  await startNew(page, '資産');
  await page.getByLabel('自分（あなただけ）').check();
  await choose(page, 'はると');
  await fill(page, { 名前: 'かぜ食品', '数（株）': '1' });
  await page.getByLabel('みどり家（共有）').check();
  await expect(page.getByRole('radio', { name: '決めない', exact: true }).first()).toBeChecked();
  await expect(page.getByRole('radio', { name: 'はると', exact: true })).toHaveCount(0);
  await pressReady(page, '保存する');
  await expect(title(page, 'かぜ食品')).toBeVisible();
  await expect(section(page, '持ち分')).toContainText('1 株');
  await expect(page.getByRole('main')).not.toContainText('はると');
});

/** 登録して、値段があれば入れる */
async function register(
  page: Page,
  type: string,
  fields: Record<string, string>,
  price?: readonly [unit: string, price: string, on?: string],
): Promise<void> {
  await tab(page, '一覧').click();
  await startNew(page, '資産');
  await choose(page, type);
  const known = page.getByRole('radio', { name: 'ほかの人', exact: true });
  const { だれのもの: holder, ...others } = fields;
  if (holder !== undefined) {
    if ((await known.count()) > 0) {
      const same = page.getByRole('radio', { name: holder, exact: true });
      if ((await same.count()) > 0) await same.check();
      else {
        await known.check();
        await fill(page, { ほかの人の名前: holder });
      }
    } else await fill(page, { だれのもの: holder });
  }
  await fill(page, others);
  await pressReady(page, '保存する');
  await expect(title(page, fields['名前'] ?? '')).toBeVisible();
  if (price) await addPrice(page, ...price);
}

test('お金の資産を、だれの分と内訳で見る。覚えて、隠せて、古い値段を続けて入れられる', async ({
  page,
}) => {
  await signUp(page, 'e2e-214@example.com');
  const errors = watchErrors(page);
  await expect(tab(page, 'お金')).toHaveCount(0);
  await register(page, '金', {
    ...{ 名前: '金地金', だれのもの: 'はると', 保管場所: '貸金庫', '1 本の重さ（g）': '100' },
    ...{ 本数: '10', '買値（1 g、円）': '4300' },
  });
  // 資産だけでも「お金」が出て、資産から始まる
  await tab(page, 'お金').click();
  await expect(button(page, '資産')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.totals')).toContainText('値段がまだです');
  await expect(page.getByRole('group', { name: 'だれの分' })).toHaveCount(0);

  const threeDaysAgo = await dayBefore(page, 3);
  await register(
    page,
    '日本株',
    {
      ...{ 名前: 'ほしぞら自動車', セクター: '輸送用機器', 地域: '日本', だれのもの: 'みお' },
      ...{ 証券口座: 'みなみ証券', '数（株）': '1500', '買値（1 株、円）': '2000' },
    },
    ['1 株', '2650', threeDaysAgo],
  );
  await register(page, '投資信託', { 名前: '世界の投資信託', '数（口）': '2000000' }, [
    ...(['1 万口', '24500'] as const),
  ]);
  await sent(page);

  await tab(page, 'お金').click();
  const band = page.locator('.totals');
  const items = section(page, '持っているもの').getByRole('listitem');
  const groups = section(page, '内訳').getByRole('listitem');
  await expect(band).toContainText('みんなの評価額');
  await expect(band).toContainText('8,875,000円');
  await expect(band).toContainText('+975,000円');
  await expect(band).toContainText('+32.5%');
  await expect(page.getByText(/^値段か数の分からない持ち分が 1 つあり/)).toBeVisible();
  await expect(page.getByText(/^買値の分からない持ち分が 1 つあり/)).toBeVisible();
  await expect(items).toHaveCount(3);
  await expect(items.first()).toContainText('世界の投資信託');
  await expect(groups).toHaveCount(3);
  await expect(groups.last()).toContainText('値段がまだです');

  // 値段のないものだけが並び、入れると消える
  await page.getByRole('link', { name: /値段の更新が要るもの 1 件/ }).click();
  await expect(title(page, '資産の更新')).toBeVisible();
  await expect(page.getByText('「資産を更新して」と頼むと')).toBeVisible();
  await look(page, '22-refresh');
  await page.getByRole('link', { name: /金地金/ }).click();
  await expect(page.getByText('金地金', { exact: true }).last()).toBeVisible();
  await look(page, '23-refresh-price');
  await fill(page, { '1 g の値段（円）': '20000' });
  await pressReady(page, '保存する');
  await expect(page.getByText('更新が要るものは、ありません。')).toBeVisible();
  await button(page, '戻る').click();
  await expect(band).toContainText('28,875,000円');
  await expect(page.getByRole('link', { name: /値段の更新が要るもの/ })).toHaveCount(0);
  await look(page, '20-money');
  for (const way of ['人', '口座', 'NISA', '地域', 'セクター']) {
    await button(page, way).click();
    await expect(groups).toHaveCount(way === 'NISA' ? 2 : 3);
    await look(page, `21-by-${way}`);
  }

  // 選んだ人の持ち分だけになり、記録を開いて戻っても、読み直しても残る
  const holder = (name: string) => page.getByRole('checkbox', { name, exact: true });
  await holder('みお').check();
  await expect(holder('みんな')).not.toBeChecked();
  await expect(band).toContainText('みおの評価額');
  await expect(band).toContainText('3,975,000円');
  await expect(items).toHaveCount(1);
  await holder('はると').check();
  await expect(band).toContainText('はるととみおの評価額');
  await expect(band).toContainText('23,975,000円');
  await expect(items).toHaveCount(2);
  await look(page, '24-two-people');
  await holder('はると').uncheck();
  await holder('持ち主なし').check();
  await expect(band).toContainText('8,875,000円');
  await holder('持ち主なし').uncheck();
  await items.first().getByRole('link').click();
  await expect(title(page, 'ほしぞら自動車')).toBeVisible();
  await button(page, '戻る').click();
  await expect(holder('みお')).toBeChecked();
  await page.reload();
  await expect(holder('みお')).toBeChecked();
  await expect(band).toContainText('3,975,000円');

  // 選んだ人がいなくなれば「みんな」になる
  await items.first().getByRole('link').click();
  await pressReady(page, '手放した');
  await pressReady(page, '手放したものに移す');
  await expect(page.getByText('手放したものに移しました。')).toBeVisible();
  await tab(page, 'お金').click();
  await expect(holder('みんな')).toBeChecked();
  await expect(band).toContainText('24,900,000円');

  // 金額を隠すと、割合もヒートマップも出ない
  await expect(page.locator('.heat')).toBeVisible();
  await tab(page, '設定').click();
  await page.getByRole('switch', { name: /金額を隠す/ }).click();
  await tab(page, 'お金').click();
  await expect(band).toContainText('•••円');
  await expect(page.locator('[class*="heat"]')).toHaveCount(0);
  await expect(page.getByRole('main')).not.toContainText(/\d円|%/);
  // 値段が公開されているものは、数からも額が分かる
  await expect(page.getByRole('main')).not.toContainText(/\d (株|口|g)/);
  await expect(items.first()).toContainText('金地金');
  await look(page, '25-hidden');
  await items.first().getByRole('link').click();
  await expect(section(page, '持っている分')).toContainText('•••');
  await expect(page.getByRole('main')).not.toContainText(/100 g|1,000 g|10 本/);
  await tab(page, 'お金').click();

  // 種類を選ばずに足せて、戻ると「お金」に帰る
  await pressReady(page, '資産を足す');
  await expect(title(page, '資産を登録')).toBeVisible();
  await button(page, '戻る').click();
  await expect(title(page, 'お金')).toBeVisible();
  await button(page, '支払い').click();
  await expect(page.getByText('まだありません。契約を登録すると、合計が出ます。')).toBeVisible();
  await look(page, '26-payments');

  // 読み直しても、見ていたほうと、内訳の分け方が残る
  await page.reload();
  await expect(button(page, '支払い')).toHaveAttribute('aria-pressed', 'true');
  await button(page, '資産').click();
  await button(page, '口座').click();
  await page.reload();
  await expect(button(page, '資産')).toHaveAttribute('aria-pressed', 'true');
  await expect(button(page, '口座')).toHaveAttribute('aria-pressed', 'true');
  expect(errors).toEqual([]);
});

test('確かめてから 1 日たった値段を、時計を進めて続けて入れる', async ({ page }) => {
  await page.clock.install();
  await signUp(page, 'e2e-215@example.com');
  await register(page, '日本株', { 名前: 'ほしぞら自動車', '数（株）': '1' }, ['1 株', '2650']);
  await register(page, '日本株', { 名前: 'みどり銀行', '数（株）': '1' }, ['1 株', '1900']);
  await sent(page);
  await tab(page, 'お金').click();
  await expect(page.locator('.totals')).toContainText('4,550円');
  await expect(page.getByRole('link', { name: /値段の更新が要るもの/ })).toHaveCount(0);
  await page.clock.fastForward('48:01:00');
  await page.getByRole('link', { name: /値段の更新が要るもの 2 件/ }).click();
  const rows = section(page, '値段の更新が要るもの').getByRole('listitem');
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText('2 日前');
  await look(page, '27-stale');
  for (const [name, left] of [
    ['ほしぞら自動車', 1],
    ['みどり銀行', 0],
  ] as const) {
    await page.getByRole('link', { name: new RegExp(name) }).click();
    await fill(page, { '1 株の値段（円）': '3000' });
    await pressReady(page, '保存する');
    await expect(title(page, '資産の更新')).toBeVisible();
    await expect(rows).toHaveCount(left);
  }
});

type HeldPart = readonly [holder: string, account: string, value: number, cost?: number];

/** 額 (万円) から作る、1 口 1 万円の持ち分 */
const held = (
  name: string,
  asset: NonNullable<Product['asset']>,
  ...parts: readonly HeldPart[]
): Product => ({
  ...{ format: 1, kind: 'asset', name, warranties: [], documents: [], editedAt: 1 },
  asset: { ...asset, ...(asset.type === 'stock-foreign' && { typeChosen: true }) },
  lots: parts.map(([holder, account, quantity, cost], index) => ({
    ...{ id: String(index + 1).padStart(12, '0'), holder, account, quantity },
    ...(cost !== undefined && { cost: Math.round((cost / quantity) * 1e8) / 1e4 }),
  })),
  quotes: [{ on: '2026-12-25' as never, price: 10_000, checkedAt: Date.now() }],
});
const japanese = (sector: string) => ({ type: 'stock-jp', region: '日本', sector });
const HOLDINGS: readonly Product[] = [
  held(
    'ほしぞら自動車',
    japanese('輸送用機器'),
    ['みお', 'みなみ証券', 300, 200],
    ['はると', 'きた証券', 97, 100],
  ),
  held('あおば電機', japanese('電気機器'), ['はると', 'みなみ証券', 286, 240]),
  held('こもれび食品', japanese('食料品'), ['みお', 'きた証券', 118, 131]),
  held('なぎさ海運', japanese('海運業'), ['はると', 'きた証券', 92, 64]),
  held('やまびこ銀行', japanese('銀行業'), ['みお', 'みなみ証券', 74, 71]),
  held('ひなた薬品', japanese('医薬品'), ['はると', 'みなみ証券', 41, 60]),
  held('みずうみ紙業', japanese('パルプ・紙'), ['みお', 'みなみ証券', 3, 2]),
  held('こぐま印刷', japanese('その他製品'), ['みお', 'みなみ証券', 2, 4]),
  held('世界の株式', { type: 'etf', region: '全世界' }, ['みお', 'みなみ証券', 520, 405]),
  held('Northwind Labs', { type: 'stock-foreign', region: 'アメリカ' }, [
    ...(['はると', 'きた証券', 248] as const),
  ]),
  held('Bluebird Foods', { type: 'stock-foreign', region: 'アメリカ' }, [
    ...(['みお', 'きた証券', 87, 95] as const),
  ]),
];

test('内訳をヒートマップで見る。四角を押すと額が出て、銘柄を開ける。隠すと、どこにも出ない', async ({
  page,
}) => {
  const { recoveryKey } = await signUp(page, 'e2e-460@example.com');
  const errors = watchErrors(page);
  await putProducts(page, recoveryKey, HOLDINGS);
  await page.reload();
  await tab(page, 'お金').click();
  const map = page.getByRole('group', { name: '内訳のヒートマップ' });
  const tiles = map.getByRole('button');
  const tile = (name: string) => map.getByRole('button', { name: new RegExp(`^${name}、`) });
  const pick = section(page, '内訳').locator('.heat-pick');
  const GUIDE = '四角を押すと、ここに詳しい額が出ます。';

  // 読み上げる名前に、まとまり・額・増減が入る。1 つの銘柄が 2 人の分でも、種類では 1 つの四角
  await expect(tile('ほしぞら自動車')).toHaveAccessibleName(
    /^ほしぞら自動車、日本株、3,970,000円、買った額との差 \+32\.3%$/,
  );
  await expect(tile('こもれび食品')).toHaveAccessibleName(/−9\.9%$/);
  await expect(tile('Northwind Labs')).toHaveAccessibleName(/増減は不明$/);
  await expect(tiles).toHaveCount(9);
  await expect(pick).toContainText(GUIDE);

  // CSP に当たらず、計算どおりの場所に出ている。大きさは、同じまとまりの中で額に比例する
  const boxes = () =>
    tiles.evaluateAll((all) =>
      all.map((each) => {
        const { x, y, width, height } = each.getBoundingClientRect();
        return { name: each.textContent, x, y, width, height };
      }),
    );
  const areaOf = async (name: string) => {
    const found = (await boxes()).find((box) => box.name.startsWith(name));
    return found ? (found.width + 2) * (found.height + 2) : 0;
  };
  expect((await areaOf('あおば電機')) / (await areaOf('こもれび食品'))).toBeCloseTo(286 / 118, 1);

  // 文字と地の色の差は、どの段でも 4.5 以上
  const contrasts = await page.locator('.heat-key > span').evaluateAll((all) =>
    all.map((each) => {
      const light = (color: string) => {
        const [r = 0, g = 0, b = 0] = (color.match(/[\d.]+/g) ?? []).map((part) => {
          const value = Number(part) / 255;
          return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const { color, backgroundColor } = getComputedStyle(each);
      const [low = 0, high = 0] = [light(color), light(backgroundColor)].sort((a, b) => a - b);
      return (high + 0.05) / (low + 0.05);
    }),
  );
  expect(contrasts).toHaveLength(7);
  expect(Math.min(...contrasts)).toBeGreaterThanOrEqual(4.5);

  // キーボードで押せて、もう 1 度押すと消える
  await tile('あおば電機').focus();
  await page.keyboard.press('Enter');
  await expect(tile('あおば電機')).toHaveAttribute('aria-pressed', 'true');
  await expect(tile('あおば電機')).toBeFocused();
  await expect(pick).toContainText('2,860,000円（全体の 15.3%）');
  await expect(pick).toContainText('買った額との差 +19.2%');
  await page.keyboard.press('Space');
  await expect(pick).toContainText(GUIDE);

  // 小さい分は 1 つにまとまり、中の銘柄を開ける
  await tile('ほか 3 件').click();
  await expect(pick.getByRole('listitem')).toHaveCount(3);
  await expect(pick.getByRole('listitem').nth(1)).toContainText('みずうみ紙業');
  await look(page, '31-heatmap-rest');
  await tile('ほしぞら自動車').click();

  // 幅を変えると、並べ直して収まる。1200 では 2 つの枠になり、画面を作り直すので、選び直す
  const widthOf = async () => (await map.boundingBox())?.width ?? 0;
  for (const width of [320, 1200, 390]) {
    await page.setViewportSize({ width, height: 2400 });
    await expect(page.locator('.list-pane, .detail-pane')).toHaveCount(width > 1000 ? 2 : 1);
    await expect
      .poll(async () => {
        const all = await boxes();
        const [left, right] = [
          Math.min(...all.map(({ x }) => x)),
          Math.max(...all.map((box) => box.x + box.width)),
        ];
        return Math.abs(right - left + 2 - (await widthOf()));
      })
      .toBeLessThan(1.5);
    await fits(page);
    if (width === 320) await expect(tile('ほしぞら自動車')).toHaveAttribute('aria-pressed', 'true');
    else await tile('ほしぞら自動車').click();
    await expect(pick).toContainText('3,970,000円（全体の 21.3%）');
    const directory = process.env.ASSET_SHOTS;
    if (directory) await page.screenshot({ path: `${directory}/heatmap-${String(width)}.png` });
  }
  await page.setViewportSize({ width: 390, height: 844 });

  // 人で分けると、同じ銘柄が人ごとの四角になり、増減もその人の分になる。前の選択は残らない
  await button(page, '人').click();
  await expect(pick).toContainText(GUIDE);
  await expect(tile('ほしぞら自動車、みお')).toHaveAccessibleName(/3,000,000円、.*\+50%$/);
  await expect(tile('ほしぞら自動車、はると')).toHaveAccessibleName(/970,000円、.*−3%$/);
  await look(page, '32-heatmap-people');

  // 絞って四角がなくなったら、選択を消し、戻しても選ばない。残るものは、選んだまま
  const everyone = page.getByRole('checkbox', { name: 'みんな', exact: true });
  await tile('あおば電機').click();
  await page.getByRole('checkbox', { name: 'みお', exact: true }).check();
  await expect(tile('あおば電機')).toHaveCount(0);
  await expect(pick).toContainText(GUIDE);
  await everyone.check();
  await expect(tile('あおば電機')).toHaveAttribute('aria-pressed', 'false');
  await expect(pick).toContainText(GUIDE);
  await tile('ほしぞら自動車、みお').click();
  await page.getByRole('checkbox', { name: 'みお', exact: true }).check();
  await expect(tile('ほしぞら自動車、みお')).toHaveAttribute('aria-pressed', 'true');

  await pick.getByRole('link', { name: 'ほしぞら自動車の画面を開く' }).click();
  await expect(title(page, 'ほしぞら自動車')).toBeVisible();

  await tab(page, '設定').click();
  await page.getByRole('switch', { name: /金額を隠す/ }).click();
  await tab(page, 'お金').click();
  await expect(section(page, '内訳').getByRole('listitem').first()).toContainText('•••円');
  await expect(page.locator('[class*="heat"]')).toHaveCount(0);
  // 税率は、だれでも同じ
  await expect(page.getByRole('main')).not.toContainText(/\d円|(?<!20\.315)%|増減/);
  expect(errors).toEqual([]);
});
