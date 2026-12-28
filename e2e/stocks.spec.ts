// 消耗品の、家にある量と、金額のない記録 (docs/supplies.md の S-4b)。中身は架空のもの
import { expect, type Page, test } from '@playwright/test';
import { fits, signUp } from './support/identity.ts';
import {
  button,
  fill,
  openDetails,
  pressReady,
  row,
  secondDevice,
  sent,
  startNew,
  tab,
  title,
} from './support/library.ts';

test.beforeEach(async ({ page }) => {
  // 登録と鍵の計算を挟む
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 390, height: 844 });
});

/**
 * どの幅でもはみ出さないことを確かめ、STOCK_SHOTS に置き場所を渡したときだけ、写真を撮る。
 * @param open 幅を変えると、開いた枠が閉じることがあるので、幅ごとに開き直す
 */
async function look(page: Page, name: string, open?: () => Promise<void>): Promise<void> {
  const directory = process.env.STOCK_SHOTS;
  for (const width of [320, 1200, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(page.locator('.list-pane, .detail-pane')).toHaveCount(width > 1000 ? 2 : 1);
    if (open && (await page.locator('.entry-panel').count()) === 0) await open();
    await fits(page);
    const cut = await page.evaluate(() =>
      Array.from(
        document.querySelectorAll(
          '.list-pane, .detail-pane, .field, .field-pair, .choice, .deadline, .stock-gap, .rows li, .button',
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

const dayBefore = (page: Page, days: number) =>
  page.evaluate((count) => new Date(Date.now() - count * 864e5).toLocaleDateString('sv-SE'), days);
const section = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
const records = (page: Page) => section(page, '買った記録').getByRole('listitem');
const stocks = (page: Page) => section(page, '家にある量').getByRole('listitem');
const outlook = (page: Page) => section(page, '次に買う目安');
const apart = (page: Page) => page.getByRole('checkbox', { name: /に、この分は入っていない$/ });
const openStock = (page: Page) => pressReady(page, 'かぜまち電池の家にある量を入れる');
const openBought = (page: Page) => pressReady(page, 'かぜまち電池を買った');

/** 「かぜまち電池」を、標準の量 1 本で登録する */
async function battery(page: Page, fields: Record<string, string> = {}): Promise<void> {
  await startNew(page, '消耗品');
  await openDetails(page);
  await fill(page, { 名前: 'かぜまち電池', 標準の量: '1', 単位: '本', ...fields });
  await pressReady(page, '保存する');
  await expect(title(page, 'かぜまち電池')).toBeVisible();
}

/** 家にある量を数えて入れる */
async function count(page: Page, quantity: string, daysAgo = 0): Promise<void> {
  await openStock(page);
  await fill(page, { 数えた日: await dayBefore(page, daysAgo), 量: quantity });
  await pressReady(page, '記録する');
  await expect(page.getByText('の、家にある量を記録しました。')).toBeFocused();
}

test('登録のときと後から量を入れると目安が出て、1 つずつ直して消せる', async ({ page }) => {
  await signUp(page, 'e2e-389@example.com');
  await startNew(page, '消耗品');
  await openDetails(page);
  await fill(page, { 名前: 'かぜまち電池', 標準の量: '1', 単位: '本', いま家にある量: '4' });
  await look(page, '01-new');
  await pressReady(page, '保存する');
  await expect(title(page, 'かぜまち電池')).toBeVisible();
  await expect(stocks(page)).toContainText(['4 本']);
  await expect(records(page)).toHaveCount(0);
  await expect(outlook(page)).toContainText(
    'あと 1 回、買った日か家にある量を記録すると、目安が出ます。',
  );

  // 登録のときの分を、20 日前に数えたことに直す
  await stocks(page).getByRole('link').click();
  await fill(page, { 数えた日: await dayBefore(page, 20), 量: '' });
  await button(page, '保存する').click();
  await expect(page.getByText('家にある量は、「1.5」のように')).toBeVisible();
  await fill(page, { 量: '5' });
  await look(page, '02-edit');
  await pressReady(page, '保存する');
  await expect(stocks(page)).toContainText(['5 本']);

  await openStock(page);
  await expect(page.getByText(/前に数えたのは .* で、5 本でした。/)).toBeFocused();
  await expect(page.getByLabel('単位')).toHaveValue('本');
  await expect(page.getByLabel('量', { exact: true })).toHaveValue('');
  await fill(page, { 数えた日: await dayBefore(page, -1), 量: '3' });
  await button(page, '記録する').click();
  await expect(page.getByText('数えた日を、今日までの日付で入れてください。')).toBeVisible();
  await button(page, 'やめる').click();
  await openStock(page);
  await look(page, '03-stock', () => openStock(page));
  await button(page, 'やめる').click();
  await count(page, '3');
  // 20 日で 2 本なので、3 本で 30 日
  await expect(outlook(page)).toContainText('あと 30 日');
  await expect(outlook(page)).toContainText(/に数えた 3 本で、30 日ほどもつ見込みです。/);
  await look(page, '04-detail');

  await stocks(page).first().getByRole('link').click();
  await pressReady(page, 'この記録を消す');
  await pressReady(page, '消す');
  await expect(stocks(page)).toHaveCount(1);
  await sent(page);
});

test('数えた日と同じ日の「買った」は、数えた量にも足すかを選べる', async ({ page }) => {
  await signUp(page, 'e2e-390@example.com');
  await battery(page);
  await count(page, '5', 20);
  await count(page, '3');
  await openBought(page);
  await expect(apart(page)).toBeChecked();
  await look(page, '05-bought', () => openBought(page));
  // 数えていない日には聞かない。前に数えた日なら、付けずに聞く
  await fill(page, { 買った日: await dayBefore(page, 1) });
  await expect(apart(page)).toHaveCount(0);
  await fill(page, { 買った日: await dayBefore(page, 20) });
  await expect(apart(page)).not.toBeChecked();
  await fill(page, { 買った日: await dayBefore(page, 0), 単位: '箱' });
  await expect(apart(page)).toHaveCount(0);
  await fill(page, { 単位: '本' });
  await expect(apart(page)).toBeChecked();
  // 金額が分からなくても、そのまま 1 回押すだけ
  await pressReady(page, '記録する');
  await expect(page.getByText('家にある量は 4 本になりました。')).toBeFocused();
  await expect(stocks(page).first()).toContainText('4 本');
  await expect(records(page)).toHaveCount(1);
  await expect(outlook(page)).toContainText('あと 40 日');

  // 入っていると答えれば、数えた量は変わらない
  await openBought(page);
  await apart(page).uncheck();
  await pressReady(page, '記録する');
  await expect(records(page)).toHaveCount(2);
  await expect(stocks(page).first()).toContainText('4 本');

  // 数えた後に買った分は、合わせて出す
  await stocks(page).first().getByRole('link').click();
  await fill(page, { 数えた日: await dayBefore(page, 10) });
  await pressReady(page, '保存する');
  await expect(outlook(page)).toContainText(/に数えた 4 本と、その後に買った分で、\d+ 日ほどもつ/);
  await sent(page);
});

test('買った記録の抜けは、足すか「このままにする」まで聞き、ほかの端末でも繰り返さない', async ({
  browser,
  page,
}) => {
  test.setTimeout(240_000);
  const email = 'e2e-391@example.com';
  const { code, recoveryKey } = await signUp(page, email);
  await battery(page);
  await count(page, '1', 30);
  await count(page, '3', 2);
  const missing = page.getByText('買った記録が抜けているかもしれません');
  await expect(missing).toBeVisible();
  await expect(outlook(page)).toContainText('までに、あと 2 本買っていませんか。');
  await look(page, '06-gap');
  const openGap = () => pressReady(page, '買った記録を足す');
  await openGap();
  await expect(page.getByLabel('買った日')).toHaveValue(await dayBefore(page, 2));
  await expect(page.getByLabel('量', { exact: true })).toHaveValue('2');
  await expect(page.getByLabel('払った額')).toHaveValue('');
  await expect(apart(page)).toHaveCount(0);
  await look(page, '07-gap-bought', openGap);
  await pressReady(page, '記録する');
  await expect(missing).toHaveCount(0);
  await expect(records(page)).toContainText(['2 本']);
  await expect(stocks(page).first()).toContainText('3 本');

  // もっと多くなれば、また聞く
  await stocks(page).first().getByRole('link').click();
  await fill(page, { 量: '4' });
  await pressReady(page, '保存する');
  await expect(outlook(page)).toContainText('あと 1 本買っていませんか。');
  await pressReady(page, 'このままにする');
  await expect(page.getByText('このままにしました。')).toBeFocused();
  await expect(missing).toHaveCount(0);
  await sent(page);
  await page.reload();
  await expect(stocks(page).first()).toContainText('4 本');
  await expect(missing).toHaveCount(0);

  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const other = await secondDevice(context, email, code, recoveryKey);
  await row(other, 'かぜまち電池').click();
  await expect(stocks(other)).toHaveCount(2);
  await expect(other.getByText('買った記録が抜けているかもしれません')).toHaveCount(0);
  await context.close();
});

test('抜けが出ている日のふつうの「買った」は、数えた量に足さず、抜けを埋める', async ({ page }) => {
  await signUp(page, 'e2e-400@example.com');
  await battery(page);
  await count(page, '1', 20);
  // 同じ日に続けて入れても、知らせにフォーカスが移る
  await count(page, '3');
  await count(page, '2');
  const missing = page.getByText('買った記録が抜けているかもしれません');
  await expect(missing).toBeVisible();
  await openBought(page);
  await expect(apart(page)).not.toBeChecked();
  await pressReady(page, '記録する');
  await expect(page.getByText('に買ったことを記録しました。')).toBeFocused();
  await expect(missing).toHaveCount(0);
  await expect(stocks(page).first()).toContainText('2 本');
  await sent(page);
});

test('オフラインで入れた量が、つながると送られる', async ({ context, page }) => {
  await signUp(page, 'e2e-392@example.com');
  await battery(page);
  await sent(page);
  await context.setOffline(true);
  await count(page, '0');
  await expect(page.locator('.waiting').first()).toBeVisible();
  const put = page.waitForResponse(
    (response) => response.request().method() === 'PUT' && response.ok(),
  );
  await context.setOffline(false);
  await put;
  await sent(page);
  await page.reload();
  await expect(stocks(page)).toContainText(['0 本']);
});

test('金額のない記録は、お金の画面に数が出て、期限の枠からも、数えた量に足せる', async ({
  page,
}) => {
  await signUp(page, 'e2e-393@example.com');
  await battery(page, { 買った日: await dayBefore(page, 40), 払った額: '900' });
  await openBought(page);
  await fill(page, { 買った日: await dayBefore(page, 20), 払った額: '' });
  await pressReady(page, '記録する');
  await expect(records(page)).toHaveCount(2);
  await tab(page, 'お金').click();
  const spending = section(page, '消耗品（実績）');
  await expect(spending).toContainText('金額のない記録 1 回は、入っていません。');
  await look(page, '08-money');

  // 前と同じ金額は、金額のある記録から取る
  await tab(page, '期限').click();
  const frame = section(page, 'そろそろやること');
  await expect(frame).toContainText('かぜまち電池');
  await openBought(page);
  await expect(page.getByLabel('払った額')).toHaveValue('900');
  await button(page, 'やめる').click();
  await tab(page, '一覧').click();
  await row(page, 'かぜまち電池').click();
  await count(page, '0');
  await expect(outlook(page)).toContainText('に数えたときに、なくなっていました。');
  await look(page, '09-gone');
  await tab(page, '期限').click();
  await openBought(page);
  await look(page, '10-deadlines-bought', () => openBought(page));
  await pressReady(page, '記録する');
  await expect(page.getByText('家にある量は 1 本になりました。')).toBeFocused();
  await sent(page);
});
