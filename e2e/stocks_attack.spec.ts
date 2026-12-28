// 家にある量と、金額のない記録の画面を壊しにいく (docs/supplies.md の S-4b)。中身は架空のもの
import { type Browser, expect, type Page, test } from '@playwright/test';
import { press, signUp } from './support/identity.ts';
import {
  button,
  fill,
  openDetails,
  PRODUCTS,
  pressReady,
  sent,
  startNew,
  tab,
  title,
} from './support/library.ts';
import { create, openKeys, type Person, person } from './support/shared.ts';

test.beforeEach(async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 390, height: 844 });
});

const NAME = '架空の電池';
const dayBefore = (page: Page, days: number) =>
  page.evaluate((count) => new Date(Date.now() - count * 864e5).toLocaleDateString('sv-SE'), days);
const section = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
const records = (page: Page) => section(page, '買った記録').getByRole('listitem');
const stocks = (page: Page) => section(page, '家にある量').getByRole('listitem');
const apart = (page: Page) => page.getByRole('checkbox', { name: /に、この分は入っていない$/ });
const missing = (page: Page) => page.getByText('買った記録が抜けているかもしれません');
const openStock = (page: Page) => pressReady(page, `${NAME}の家にある量を入れる`);
const openBought = (page: Page) => pressReady(page, `${NAME}を買った`);

async function supply(page: Page, fields: Record<string, string> = {}, vault?: string) {
  await startNew(page, '消耗品');
  await openDetails(page);
  await fill(page, { 名前: NAME, 標準の量: '1', 単位: '本', ...fields });
  if (vault) await page.getByRole('radio', { name: vault }).check();
  await pressReady(page, '保存する');
  await expect(title(page, NAME)).toBeVisible();
}

async function count(page: Page, quantity: string, daysAgo: number) {
  await openStock(page);
  await fill(page, { 数えた日: await dayBefore(page, daysAgo), 量: quantity });
  await pressReady(page, '記録する');
  await expect(page.getByText('の、家にある量を記録しました。')).toBeFocused();
}

/** 30 日前に 1 本、2 日前に 3 本。2 本の抜けがある */
async function gapped(page: Page) {
  await count(page, '1', 30);
  await count(page, '3', 2);
  await expect(missing(page)).toBeVisible();
}

test('続けて押しても 1 回分で送るのも 1 回。2 つのタブで抜けを足すと、もう片方は閉じてもらう', async ({
  context,
  page,
}) => {
  await signUp(page, 'e2e-394@example.com');
  await supply(page);
  await count(page, '5', 0);
  await sent(page);

  let puts = 0;
  await page.route(PRODUCTS, async (route) => {
    if (route.request().method() === 'PUT') puts += 1;
    await route.continue();
  });
  await openBought(page);
  await expect(apart(page)).toBeChecked();
  await button(page, '記録する').dblclick();
  await expect(page.getByText('家にある量は 6 本になりました。')).toBeFocused();
  await sent(page);
  await expect(records(page)).toHaveCount(1);
  await expect(stocks(page)).toContainText(['6 本']);
  expect(puts).toBe(1);
  // 同じ量の入れ直しは、送らない
  await count(page, '6', 0);
  await sent(page);
  await expect(stocks(page)).toHaveCount(1);
  expect(puts).toBe(1);

  await count(page, '1', 30);
  await count(page, '20', 0);
  await expect(missing(page)).toBeVisible();
  await sent(page);
  const other = await context.newPage();
  await other.setViewportSize({ width: 390, height: 844 });
  await other.goto(page.url());
  await pressReady(other, '買った記録を足す');
  await expect(other.getByLabel('払った額')).toHaveValue('');
  await pressReady(page, '買った記録を足す');
  await pressReady(page, '記録する');
  await expect(missing(page)).toHaveCount(0);
  await expect(other.getByText('ほかの画面か端末で変わり、抜けはなくなりました。')).toBeVisible();
  await expect(missing(other)).toHaveCount(0);
  await expect(records(other)).toHaveCount(2);
  // ふつうの「買った」に替えない。そのまま押すと、もう 1 回分になるため
  await expect(button(other, '記録する')).toHaveCount(0);
  await button(other, '閉じる').click();
  await expect(button(other, `${NAME}を買った`)).toBeVisible();
  await expect(records(page)).toHaveCount(2);
});

test('金額を隠していても、金額のない記録の数は出て、額は出ない', async ({ page }) => {
  await signUp(page, 'e2e-395@example.com');
  await supply(page, { 買った日: await dayBefore(page, 40), 払った額: '7319' });
  await openBought(page);
  await fill(page, { 買った日: await dayBefore(page, 20), 払った額: '' });
  await pressReady(page, '記録する');
  await expect(records(page)).toHaveCount(2);
  await count(page, '0', 0);
  await sent(page);
  const detail = new URL(page.url()).pathname;

  await tab(page, '設定').click();
  await page.getByRole('switch', { name: '金額を隠す' }).click();
  await expect(page.getByRole('switch', { name: '金額を隠す' })).toBeChecked();
  const html = () => page.evaluate(() => document.documentElement.outerHTML.replaceAll(',', ''));
  await tab(page, 'お金').click();
  await expect(section(page, '消耗品（実績）')).toContainText(
    '金額のない記録 1 回は、入っていません。',
  );
  // 7319 円を、直近 2 か月で割った額も出ない
  expect(await html()).not.toMatch(/7319|3660|3659/);
  await page.goto(detail);
  await expect(records(page)).toHaveCount(2);
  await expect(stocks(page)).toHaveCount(1);
  expect(await html()).not.toMatch(/7319/);
});

test('もう買わないものは、抜けも「家にある量」のボタンも直す道も出ない', async ({ page }) => {
  await signUp(page, 'e2e-396@example.com');
  await supply(page);
  await gapped(page);
  // 期限の画面の枠には、抜けを出さない
  await tab(page, '期限').click();
  await expect(missing(page)).toHaveCount(0);
  await page.goBack();
  await expect(missing(page)).toBeVisible();
  await pressReady(page, 'もう買わない');
  await pressReady(page, 'もう買わない');
  await expect(page.getByText('に、買うのをやめました')).toBeVisible();
  await expect(missing(page)).toHaveCount(0);
  await expect(button(page, `${NAME}の家にある量を入れる`)).toHaveCount(0);
  await expect(button(page, 'このままにする')).toHaveCount(0);
  await expect(stocks(page)).toHaveCount(2);
  await expect(stocks(page).getByRole('link')).toHaveCount(0);
});

const SHARED = '架空の山小屋';

async function admit(owner: Person, guest: Person): Promise<void> {
  const openVault = async (page: Page) => {
    await page.goto('/settings');
    await page.getByRole('link', { name: new RegExp(`^${SHARED} `) }).click();
    await expect(title(page, `${SHARED}の保管庫`)).toBeVisible();
  };
  await openVault(owner.page);
  await press(owner.page, '人を招く');
  await owner.page.getByRole('radio', { name: '見るだけ' }).check();
  await press(owner.page, 'リンクを作る');
  await openKeys(owner);
  const link = await owner.page.getByLabel('招待のリンク', { exact: true }).inputValue();
  await press(owner.page, '渡しました');
  await guest.page.goto(link);
  await guest.page.getByLabel('あなたの名前').fill('そら');
  await press(guest.page, '参加を申し込む');
  await openKeys(guest);
  await expect(guest.page.getByText('参加を申し込みました')).toBeVisible();
  await openVault(owner.page);
  await press(owner.page, '申し込みを見る');
  await openKeys(owner);
  await press(owner.page, '参加を認める');
  await expect(owner.page.getByText('参加を認めました')).toBeVisible();
}

test('見るだけの人には、抜けの文だけが出て、ボタンも直す道も出ない', async ({
  browser,
}: {
  browser: Browser;
}) => {
  test.setTimeout(300_000);
  const aoi = await person(browser, 'e2e-397@example.com');
  const sora = await person(browser, 'e2e-398@example.com');
  await create(aoi, SHARED);
  await admit(aoi, sora);
  await aoi.page.goto('/');
  await supply(aoi.page, {}, `${SHARED}（共有）`);
  await gapped(aoi.page);
  await sent(aoi.page);
  const detail = new URL(aoi.page.url()).pathname;
  const link = (await stocks(aoi.page).first().getByRole('link').getAttribute('href')) ?? '';

  const { page } = sora;
  await page.goto(detail);
  await expect(stocks(page)).toHaveCount(2);
  await expect(missing(page)).toBeVisible();
  for (const name of [
    `${NAME}の家にある量を入れる`,
    `${NAME}を買った`,
    '買った記録を足す',
    'このままにする',
  ]) {
    await expect(button(page, name)).toHaveCount(0);
  }
  await expect(stocks(page).getByRole('link')).toHaveCount(0);
  await page.goto(link);
  await expect(title(page, 'ここでは直せません')).toBeVisible();
  for (const { page: each, errors, context } of [
    { ...aoi, context: aoi.page.context() },
    { ...sora, context: sora.page.context() },
  ]) {
    expect(errors, each.url()).toEqual([]);
    await context.close();
  }
});

test('オフラインの「このままにする」は、開き直してつながると送られ、また聞かない', async ({
  context,
  page,
}) => {
  await signUp(page, 'e2e-399@example.com');
  await supply(page);
  await gapped(page);
  await sent(page);
  await context.setOffline(true);
  await pressReady(page, 'このままにする');
  await expect(page.getByText('このままにしました。')).toBeFocused();
  await expect(missing(page)).toHaveCount(0);
  await expect(page.locator('.waiting').first()).toBeVisible();
  const put = page.waitForResponse(
    (response) => response.request().method() === 'PUT' && response.ok(),
  );
  await context.setOffline(false);
  await put;
  await sent(page);
  await page.reload();
  await expect(stocks(page).first()).toContainText('3 本');
  await expect(missing(page)).toHaveCount(0);
});
