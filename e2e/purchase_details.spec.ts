// 購入先・注文番号と、保証の対象になるもの・連絡先 (docs/contract-targets.md の「一緒に足す欄」)。店・番号・URL は架空のもの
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

/** FIELD_SHOTS に置き場所を渡したときだけ、写真を撮る */
async function look(page: Page, name: string): Promise<void> {
  await fits(page);
  const directory = process.env.FIELD_SHOTS;
  if (!directory) return;
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await page.screenshot({
      path: `${directory}/field-${name}-360-${colorScheme}.png`,
      fullPage: true,
    });
  }
  await page.emulateMedia({ colorScheme: null });
}

const [PHONE_WARRANTY, URL_WARRANTY] = ['1', '2'].map(
  (end) => `00000000-0000-4000-8000-00000000000${end}`,
) as [string, string];
const PAGE = 'https://example.com/help';
const AGENT_MADE: Product = {
  ...{ format: 1, name: '架空の加湿器', documents: [], editedAt: 1 },
  warranties: [
    { id: PHONE_WARRANTY, type: 'maker', name: '本体', months: 12, contact: '0120-000-000' },
    { id: URL_WARRANTY, type: 'extended', name: 'タンク', months: 36, contact: PAGE },
  ],
  agent: {
    ...{ name: '架空の道具', at: 1, action: 'added' },
    unchecked: ['name', `warranty:${PHONE_WARRANTY}`, `warranty:${URL_WARRANTY}`],
  },
};

test('購入先・注文番号と保証の連絡先を入れて直せる。確かめていない連絡先は押せない', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 360, height: 780 });
  const { recoveryKey } = await signUp(page, 'e2e-515@example.com');
  await putProducts(page, recoveryKey, [AGENT_MADE]);
  await page.reload();

  await startNew(page);
  await openDetails(page);
  await fill(page, { 製品の名前: '架空のケトル', 購入先: 'ほしぞら電器', 注文番号: 'AB-0007' });
  await expect(page.getByLabel('注文番号')).toHaveAccessibleDescription(/カードの番号は入れない/);
  await page.getByLabel('保証の長さ').selectOption('1 年');
  await button(page, '保証の名前や連絡先を入れる').click();
  await fill(page, { 対象になるもの: '部品と出張費。消耗部品は除く', 連絡先: '0120-000-000' });
  await look(page, '01-form');
  await pressReady(page, '保存する');
  await expect(title(page, '架空のケトル')).toBeVisible();
  await expect(page.locator('.facts')).toContainText('ほしぞら電器');
  await expect(page.locator('.facts')).toContainText('AB-0007');
  const warranties = page.getByRole('region', { name: '保証', exact: true });
  await expect(warranties).toContainText('部品と出張費。消耗部品は除く');
  await expect(warranties.getByRole('link', { name: '0120-000-000' })).toHaveAttribute(
    'href',
    'tel:0120000000',
  );
  await sent(page);
  await look(page, '02-product');

  // 期限を入れ直さずに、連絡先だけを直す
  await button(page, 'メーカー保証の名前や連絡先を直す').click();
  await page.getByLabel('連絡先', { exact: true }).fill('ほしぞら電器の修理窓口');
  await look(page, '03-panel');
  await pressReady(page, '保存する');
  await expect(warranties).toContainText('ほしぞら電器の修理窓口');
  await expect(warranties).toContainText('部品と出張費。消耗部品は除く');
  await expect(warranties.locator('a[href^="tel:"]')).toHaveCount(0);
  await sent(page);

  // 注文番号と連絡先で見つかる
  await tab(page, '一覧').click();
  const search = page.getByRole('searchbox', { name: '探す' });
  for (const word of ['ab0007', '修理窓口']) {
    await search.fill(word);
    await expect(row(page, '架空のケトル')).toBeVisible();
    await expect(row(page, '架空の加湿器')).toHaveCount(0);
  }
  await search.fill('');

  // エージェントが入れた連絡先は、確かめると押せる
  await row(page, '架空の加湿器').click();
  await expect(warranties).toContainText('0120-000-000');
  await expect(warranties).toContainText(PAGE);
  await expect(warranties.locator('a[href^="tel:"], a[target="_blank"]')).toHaveCount(0);
  await look(page, '04-unchecked');
  await pressReady(page, '合っています');
  await expect(warranties.locator('a[href="tel:0120000000"]')).toBeVisible();
  const link = warranties.locator(`a[href="${PAGE}"]`);
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  await look(page, '05-checked');
});
