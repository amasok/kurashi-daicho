// 記録を 1 つ開いて直す画面が、どれも同じに動くこと。中身は架空のもの。
// 開けないときの文は apps/web/test/library-edit-screens.test.ts で確かめる
import { expect, type Page, test } from '@playwright/test';
import type { Product } from '../packages/domain/src/library/index.ts';
import { signUp } from './support/identity.ts';
import { button, fill, pressReady, row, sent, title } from './support/library.ts';
import { putProducts } from './support/put-products.ts';

const day = (text: string) => text as NonNullable<Product['fuel']>[number]['on'];
const on = day('2026-01-10');
const uuid = (number: number) => `${String(number).padStart(8, '0')}-1111-4111-8111-111111111111`;
const short = (number: number) => String(number).padStart(12, '0');
const BLANK = { format: 1, warranties: [], documents: [], editedAt: 1 } as const;
const CAR: Product = {
  ...{ ...BLANK, kind: 'car', name: 'あおぞら号' },
  deadlines: [{ id: uuid(1), name: '架空の点検', action: 'renew', dueOn: day('2030-04-01') }],
  payments: [{ id: uuid(2), name: '架空の駐車場' }],
  history: [{ id: uuid(3), on, paymentId: uuid(2), amount: 9000, every: 1 }],
  care: [{ id: short(4), name: '架空の交換' }],
  careLog: [{ id: short(5), taskId: short(4), on }],
  fuel: [{ id: short(6), on, quantity: 30 }],
};
const SUPPLY: Product = {
  ...{ ...BLANK, kind: 'supply', name: 'ほしぞら洗剤' },
  purchases: [{ id: uuid(8), on, quantity: 1 }],
  stocks: [{ id: short(9), on, quantity: 2 }],
};

const NONE = 'この記録は見つかりません';
/** 道、見出し、直す欄、消すボタン、消した後に開いていた画面の見出し。ほかを消すものは後に置く */
const SCREENS = [
  [CAR, `deadlines/${uuid(1)}`, '期限を直す', '何の期限', 'この期限', 'この期限は見つかりません'],
  [CAR, `history/${uuid(3)}`, '金額の記録を直す', 'メモ', 'この記録', NONE],
  [
    CAR,
    `payments/${uuid(2)}`,
    '支払いを直す',
    '何の支払い',
    'この支払い',
    'この支払いは見つかりません',
  ],
  [CAR, `care-log/${short(5)}`, 'メンテの記録', 'メモ', 'この記録', NONE],
  [CAR, `care/${short(4)}`, 'メンテを直す', 'やること', 'このメンテ', 'このメンテは見つかりません'],
  [CAR, `fuel/${short(6)}`, '給油の記録', 'メモ', 'この記録', NONE],
  [CAR, 'vehicle', '車両情報', '色', null, null],
  [SUPPLY, `purchases/${uuid(8)}`, '買った記録', 'メモ', 'この記録', NONE],
  [SUPPLY, `stocks/${short(9)}`, '家にある量', '単位', 'この記録', NONE],
] as const;

const moved = (page: Page) =>
  page.getByRole('alert').filter({
    hasText: /^ほかの画面か端末で変わっていました。新しい内容に替えました。$/,
  });

test('ほかで直されたら作り直し、保存と削除で戻る。待つ間に移った画面からは、引き戻さない', async ({
  page,
}) => {
  test.setTimeout(300_000);
  // 直す画面からも、メニューでほかの画面へ移れる幅
  await page.setViewportSize({ width: 1200, height: 844 });
  const { recoveryKey } = await signUp(page, 'e2e-474@example.com');
  await putProducts(page, recoveryKey, [CAR, SUPPLY]);
  const details = new Map<string, string>();
  for (const { name } of [CAR, SUPPLY]) {
    await page.goto('/list');
    await row(page, name).click();
    await expect(title(page, name)).toBeVisible();
    details.set(name, new URL(page.url()).pathname);
  }
  const other = await page.context().newPage();

  for (const [product, path, heading, label, removed, gone] of SCREENS) {
    await test.step(heading, async () => {
      const detail = details.get(product.name) ?? '';
      const link = `${detail}/${path}`;
      const open = async (each: Page) => {
        await each.goto(link);
        await expect(title(each, heading)).toBeFocused();
        await expect(button(each, '保存する')).toHaveAttribute('aria-disabled', 'false');
      };
      const field = other.getByLabel(label, { exact: true });

      await open(other);
      await field.fill('打ちかけ');
      await open(page);
      await expect(moved(page)).toHaveCount(0);
      await fill(page, { [label]: '架空一' });
      await button(page, '保存する').click();
      await expect(page).toHaveURL(detail);
      await expect(title(page, product.name)).toBeVisible();
      await expect(moved(other)).toBeVisible();
      await expect(field).toHaveValue('架空一');

      // 保存を待つ間に、ほかの画面へ移る
      await open(page);
      await fill(page, { [label]: '架空二' });
      await page.evaluate(() => {
        for (const selector of ['form button[type="submit"]', 'a[href="/list"]']) {
          document.querySelector<HTMLElement>(selector)?.click();
        }
      });
      await expect(field).toHaveValue('架空二');
      await sent(page);
      await expect(page).toHaveURL('/list');

      if (removed === null) return;
      await open(page);
      await pressReady(page, `${removed}を消す`);
      await pressReady(page, '消す');
      await expect(page).toHaveURL(detail);
      await expect(title(page, product.name)).toBeVisible();
      await expect(title(other, gone)).toBeVisible();
      await button(other, '戻る').click();
      await expect(other).toHaveURL(detail);
    });
  }
});
