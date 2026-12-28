// 消耗品の画面を壊しにいく (docs/supplies.md の「画面」)。中身は架空のもの
import { type Browser, expect, type Page, test } from '@playwright/test';
import { press, signUp } from './support/identity.ts';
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
import { create, openKeys, type Person, person } from './support/shared.ts';

test.beforeEach(async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 390, height: 844 });
});

const dayBefore = (page: Page, days: number) =>
  page.evaluate((count) => new Date(Date.now() - count * 864e5).toLocaleDateString('sv-SE'), days);
const section = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
const records = (page: Page) => section(page, '買った記録').getByRole('listitem');
const frame = (page: Page) => section(page, 'そろそろやること');
const vaults = (page: Page) => page.getByRole('group', { name: '保管庫' });

/** 30 日ごとに 2 回買って、「そろそろ」に入る消耗品を登録する */
async function soon(page: Page, name: string, price: string, vault?: string): Promise<void> {
  await tab(page, '一覧').click();
  await startNew(page, '消耗品');
  await openDetails(page);
  await fill(page, { 名前: name, 標準の量: '1.5', 単位: 'kg' });
  await fill(page, { 買った日: await dayBefore(page, 58), 払った額: price });
  if (vault) await page.getByRole('radio', { name: vault }).check();
  await pressReady(page, '保存する');
  await expect(title(page, name)).toBeVisible();
  await pressReady(page, `${name}を買った`);
  await fill(page, { 買った日: await dayBefore(page, 28) });
  await pressReady(page, '記録する');
  await expect(records(page)).toHaveCount(2);
  await sent(page);
}

/** 画面の文字・属性・欄の値に、隠した額が残っていないか */
async function noAmounts(page: Page, amounts: RegExp): Promise<void> {
  const text = await page.evaluate(() => {
    const values = Array.from(document.querySelectorAll('input'), ({ value }) => value);
    return [document.documentElement.outerHTML, ...values].join('\n').replaceAll(',', '');
  });
  expect(text, page.url()).not.toMatch(amounts);
}

async function hideAmounts(page: Page): Promise<void> {
  await tab(page, '設定').click();
  await page.getByRole('switch', { name: '金額を隠す' }).click();
  await expect(page.getByRole('switch', { name: '金額を隠す' })).toBeChecked();
}

test('金額を隠すと、期限の枠の「買った」にも、欄の誤りの文にも、ほかで直された後の画面にも出ない', async ({
  context,
  page,
}) => {
  await signUp(page, 'e2e-360@example.com');
  await soon(page, 'ほしぞら洗剤', '73451');
  const detail = new URL(page.url()).pathname;
  await hideAmounts(page);
  const amounts = /73451|48967|61234|\d\s*円\s*→/;

  await tab(page, '期限').click();
  await pressReady(page, 'ほしぞら洗剤を買った');
  await expect(page.getByLabel('払った額')).toHaveValue('•••円');
  await noAmounts(page, amounts);
  // 日付の誤りの文にも、金額は出ない
  await fill(page, { 買った日: await dayBefore(page, -1) });
  await button(page, '記録する').click();
  await expect(page.getByText('買った日を、今日までの日付で入れてください。')).toBeVisible();
  await noAmounts(page, amounts);

  // 同じ記録を開いたまま、もう片方の画面で金額を直す
  await page.goto(detail);
  const link = await records(page).first().getByRole('link').getAttribute('href');
  const other = await context.newPage();
  await other.setViewportSize({ width: 390, height: 844 });
  await other.goto(link ?? '');
  await expect(other.getByLabel('払った額')).toHaveValue('•••円');
  await page.goto(link ?? '');
  await expect(page.getByLabel('払った額')).toHaveValue('•••円');
  await context.setOffline(true);
  await page.getByLabel('払った額').fill('61234');
  await pressReady(page, '保存する');
  await expect(page.getByText('ほかの画面か端末で変わっていました。')).toHaveCount(0);
  await expect(other.getByText('ほかの画面か端末で変わっていました。')).toBeVisible();
  await noAmounts(other, amounts);
  await context.setOffline(false);
  await sent(page);
});

test('「記録する」を続けて押しても 1 回分で、つながらない間の直しと消すのも送られる', async ({
  context,
  page,
}) => {
  await signUp(page, 'e2e-361@example.com');
  await soon(page, 'ほしぞら洗剤', '1200');
  const detail = new URL(page.url()).pathname;
  await context.setOffline(true);
  await tab(page, '期限').click();
  await pressReady(page, 'ほしぞら洗剤を買った');
  await button(page, '記録する').dblclick();
  await expect(page.getByText('「ほしぞら洗剤」を買ったことを記録しました。')).toBeFocused();
  await tab(page, '一覧').click();
  await row(page, 'ほしぞら洗剤').click();
  await expect(records(page)).toHaveCount(3);
  await records(page).first().getByRole('link').click();
  await fill(page, { 払った額: '1,234' });
  await pressReady(page, '保存する');
  await expect(records(page).first()).toContainText('1,234円');
  await records(page).last().getByRole('link').click();
  await pressReady(page, 'この記録を消す');
  await pressReady(page, '消す');
  await expect(records(page)).toHaveCount(2);
  await context.setOffline(false);
  await sent(page);
  await page.goto(detail);
  await expect(records(page)).toHaveCount(2);
  await expect(records(page).first()).toContainText('1,234円');
});

test('もう買わないものと消したものは、買ったり直したりできない', async ({ page }) => {
  await signUp(page, 'e2e-362@example.com');
  await soon(page, 'ほしぞら洗剤', '1200');
  const detail = new URL(page.url()).pathname;
  const link = (await records(page).first().getByRole('link').getAttribute('href')) ?? '';
  await pressReady(page, 'もう買わない');
  await pressReady(page, 'もう買わない');
  await expect(page.getByText('に、買うのをやめました')).toBeVisible();
  await expect(button(page, 'ほしぞら洗剤を買った')).toHaveCount(0);
  await expect(records(page).getByRole('link')).toHaveCount(0);
  await tab(page, '期限').click();
  await expect(frame(page)).toHaveCount(0);
  // 払ったことは変わらないので、「お金」は残る
  await tab(page, 'お金').click();
  await expect(section(page, '消耗品（実績）')).toBeVisible();

  await page.goto(detail);
  await pressReady(page, 'この記録を消す');
  await pressReady(page, '消す');
  await expect(page.getByText('を消しました')).toBeVisible();
  await expect(tab(page, 'お金')).toHaveCount(0);
  await page.goto(link);
  await expect(button(page, '保存する')).toHaveCount(0);
  await expect(button(page, 'この記録を消す')).toHaveCount(0);
});

const SHARED = '架空の山小屋';

async function admit(owner: Person, guest: Person, role: string): Promise<void> {
  const openVault = async (page: Page) => {
    await page.goto('/settings');
    await page.getByRole('link', { name: new RegExp(`^${SHARED} `) }).click();
    await expect(title(page, `${SHARED}の保管庫`)).toBeVisible();
  };
  await openVault(owner.page);
  await press(owner.page, '人を招く');
  await owner.page.getByRole('radio', { name: role }).check();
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

test('見るだけの保管庫では「買った」も直しも出ず、絞り込みに枠と平均が従う', async ({
  browser,
}: {
  browser: Browser;
}) => {
  test.setTimeout(300_000);
  const aoi = await person(browser, 'e2e-363@example.com');
  const sora = await person(browser, 'e2e-364@example.com');
  await create(aoi, SHARED);
  await admit(aoi, sora, '見るだけ');
  await aoi.page.goto('/');
  await soon(aoi.page, '共有の洗剤', '900', `${SHARED}（共有）`);
  const detail = new URL(aoi.page.url()).pathname;
  const link = (await records(aoi.page).first().getByRole('link').getAttribute('href')) ?? '';

  const { page } = sora;
  await page.goto('/');
  await soon(page, '自分の電池', '6000');
  await page.goto(detail);
  await expect(records(page)).toHaveCount(2);
  await expect(section(page, '次に買う目安')).toBeVisible();
  await expect(button(page, '共有の洗剤を買った')).toHaveCount(0);
  await expect(records(page).getByRole('link')).toHaveCount(0);
  await expect(button(page, 'もう買わない')).toHaveCount(0);
  await page.goto(link);
  await expect(title(page, 'ここでは直せません')).toBeVisible();

  await page.goto('/');
  await tab(page, '期限').click();
  await expect(frame(page).getByRole('listitem')).toHaveCount(2);
  await expect(button(page, '共有の洗剤を買った')).toHaveCount(0);
  await expect(button(page, '自分の電池を買った')).toHaveCount(1);
  await vaults(page).getByRole('button', { name: SHARED }).click();
  await expect(frame(page).getByRole('listitem')).toHaveCount(1);
  await expect(button(page, '自分の電池を買った')).toHaveCount(0);
  await tab(page, 'お金').click();
  const spending = section(page, '消耗品（実績）');
  // 900 円を 2 回、直近 2 か月で割る
  await expect(spending).toContainText('900円');
  await vaults(page).getByRole('button', { name: '自分' }).click();
  await expect(spending).toContainText('6,000円');
  for (const { page: each, errors } of [aoi, sora]) {
    expect(errors).toEqual([]);
    await each.context().close();
  }
});
