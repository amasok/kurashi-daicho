// ローンの返済の、元金と利息と残りの目安。中身は架空のもの
import { expect, type Page, test } from '@playwright/test';
import { fits, signUp } from './support/identity.ts';
import { button, fill, pressReady, sent, startNew, tab, title } from './support/library.ts';

/** どの幅でもはみ出さないことを確かめ、LOAN_SHOTS に置き場所を渡したときだけ、写真を撮る */
async function look(page: Page, name: string): Promise<void> {
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await fits(page);
    const cut = await page.evaluate(() =>
      Array.from(document.querySelectorAll('.payment, .figures dd, .field, .more-fields'))
        .filter((element) => element.scrollWidth > element.clientWidth + 1)
        .map(({ className }) => className),
    );
    expect(cut, `${name} ${String(width)}`).toEqual([]);
    const directory = process.env.LOAN_SHOTS;
    if (directory) {
      const shown = name === 'card' ? page.locator('.payment') : page;
      await shown.screenshot({ path: `${directory}/${name}-${String(width)}.png` });
    }
  }
}

/** 今日から数えた日。端末の時差で見る */
const day = (page: Page, days: number) =>
  page.evaluate((count) => {
    const date = new Date();
    date.setDate(date.getDate() + count);
    return date.toLocaleDateString('sv-SE');
  }, days);

test('ローンの残高と金利を入れると、次の返済の元金と利息と残りが出て、空にすると消える', async ({
  page,
}) => {
  test.setTimeout(150_000);
  await signUp(page, 'e2e-358@example.com');
  await startNew(page, '家');
  await fill(page, { 名前: 'ほしぞらの家' });
  await pressReady(page, '保存する');
  await expect(title(page, 'ほしぞらの家')).toBeVisible();
  await page.getByRole('link', { name: '支払いを足す' }).click();
  await fill(page, { 何の支払い: '住宅ローン', 金額: '28228', いつから: await day(page, -400) });
  await page.getByText('ローンの返済なら').click();
  const on = await day(page, 0);
  await fill(page, { ローンの残高: '10,000,000', いつの残高か: on, '金利（年 %）': '1' });
  await look(page, 'form');
  // 1 つでも足りなければ、保存しない
  await fill(page, { いつの残高か: '' });
  await pressReady(page, '保存する');
  await expect(page.getByLabel('いつの残高か')).toBeFocused();
  await fill(page, { いつの残高か: on });
  await pressReady(page, '保存する');

  const payment = page.locator('.payment');
  await expect(payment).toContainText('次の返済の元金約 19,895円');
  await expect(payment).toContainText('利息約 8,333円');
  await expect(payment).toContainText('残り約 10,000,000円');
  await expect(payment).toContainText(/このまま返すと \d{4}年\d+月に終わります。/);
  await sent(page);
  await look(page, 'card');

  // 返済額が変わったときの日付には、次の返済の日が入っている
  await pressReady(page, '住宅ローンの金額が変わった');
  await expect(page.getByLabel('いつから')).not.toHaveValue(on);
  await expect(page.getByText('返済の日は、この日から数えます。')).toBeVisible();
  await look(page, 'price');
  await pressReady(page, 'やめる');

  // 合計は、返済額だけ
  await tab(page, 'お金').click();
  await expect(page.locator('.totals dd').first()).toHaveText('28,228円');
  await tab(page, '設定').click();
  await page.getByRole('switch', { name: '金額を隠す' }).click();
  await tab(page, '一覧').click();
  await page.getByRole('link', { name: /ほしぞらの家/ }).click();
  await expect(payment).toContainText('次の返済の元金約 •••円');
  await expect(payment).not.toContainText(/\d円/);

  await page.getByRole('link', { name: '住宅ローンの支払いを直す' }).click();
  // 入っていれば、はじめから開いている
  await expect(page.getByLabel('ローンの残高')).toHaveValue('•••円');
  await fill(page, { ローンの残高: '', いつの残高か: '', '金利（年 %）': '' });
  await pressReady(page, '保存する');
  await expect(button(page, '住宅ローンの金額が変わった')).toBeVisible();
  await expect(payment).not.toContainText('利息');
});
