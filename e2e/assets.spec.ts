// 資産の登録・持ち分・値段・精錬分割 (docs/assets.md の A-1)。中身は架空のもの
import { expect, type Page, test } from '@playwright/test';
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
    const cut = await page.evaluate(() =>
      Array.from(
        document.querySelectorAll(
          '.list-pane, .detail-pane, .field, .field-pair, .totals, .payment, .figures, .rows li, .button, .chips label',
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
  await expect(page.getByRole('radio', { name: '海外株・ETF', exact: true })).toBeVisible();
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
