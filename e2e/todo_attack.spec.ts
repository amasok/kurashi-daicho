// リマインダーの画面を、壊しにいく側から確かめる。サーバーは本物で、通知は送らない。中身は架空のもの
import { type BrowserContext, expect, type Page, test } from '@playwright/test';
import { admit, finish, found, person } from './support/household.ts';
import { signUp, storedOnDevice } from './support/identity.ts';
import { button, pressReady, sent, startNew, tab, title } from './support/library.ts';

const WATER = '植木に水をやる';
const DONE = '**/api/reminder/signals/*/*/done';

test.beforeEach(() => {
  // 登録と鍵の計算を挟む
  test.setTimeout(150_000);
});

const today = (page: Page) => page.getByRole('region', { name: 'きょうのリマインダー' });
const doneButton = (page: Page) => button(page, `「${WATER}」をやった`);

async function addDaily(page: Page): Promise<void> {
  await tab(page, '期限').click();
  await startNew(page, 'リマインダー');
  await page.getByLabel('やること', { exact: true }).fill(WATER);
  await page.getByRole('radio', { name: '毎日' }).check();
  await page.getByLabel('時', { exact: true }).selectOption('23');
  await page.getByLabel('分', { exact: true }).selectOption('45');
  await pressReady(page, '保存する');
  await expect(title(page, WATER)).toBeVisible();
  await sent(page);
}

function countDone(context: BrowserContext): number[] {
  const statuses: number[] = [];
  context.on('response', (response) => {
    if (response.url().endsWith('/done')) statuses.push(response.status());
  });
  return statuses;
}

async function secondTab(context: BrowserContext): Promise<Page> {
  const other = await context.newPage();
  await other.goto('/');
  await expect(today(other)).toContainText(WATER);
  return other;
}

test('2 つのタブの両方でオフラインに押しても、1 回だけ送る', async ({ context, page }) => {
  await signUp(page, 'e2e-315@example.com');
  await addDaily(page);
  await page.evaluate(() => navigator.serviceWorker.ready);
  const other = await secondTab(context);
  await tab(page, '期限').click();
  const statuses = countDone(context);

  await context.setOffline(true);
  await doneButton(page).click();
  await expect(page.getByText('まだ送っていません')).toBeVisible();
  await doneButton(other).click();
  await expect(other.getByText('まだ送っていません')).toBeVisible();

  const arrived = context.waitForEvent('response', (response) => response.url().endsWith('/done'));
  await context.setOffline(false);
  await arrived;
  await expect(page.getByText('まだ送っていません')).toHaveCount(0);
  await expect(other.getByText('まだ送っていません')).toHaveCount(0);
  expect(statuses).toEqual([204]);
});

test('送っていない「やった」を捨ててログアウトすると、端末に残らず、送らない', async ({
  context,
  page,
}) => {
  await signUp(page, 'e2e-316@example.com');
  await addDaily(page);
  await tab(page, '期限').click();
  const statuses = countDone(context);
  await context.setOffline(true);
  await doneButton(page).click();
  await expect(page.getByText('まだ送っていません')).toBeVisible();
  await expect.poll(async () => (await storedOnDevice(page)).flags).toContain('push-view');
  await tab(page, '設定').click();
  await button(page, 'ログアウト').click();
  // 書き出しても「やった」は入らないので、書き出しは勧めない
  await expect(page.getByText('まだ送っていない変更が 1 件あります')).toBeVisible();
  await expect(page.getByRole('button', { name: /書き出/ })).toHaveCount(0);
  await button(page, '変更を捨ててログアウト').click();
  await expect.poll(async () => (await storedOnDevice(page)).flags).not.toContain('push-view');
  const loggedOut = context.waitForEvent('response', (response) =>
    response.url().includes('/api/'),
  );
  await context.setOffline(false);
  await loggedOut;
  await page.reload();
  await expect.poll(async () => (await storedOnDevice(page)).flags).not.toContain('push-view');
  expect(statuses).toEqual([]);
});

test('途中で機能が切になっても「やった」は捨てず、入になったら 1 回だけ送る', async ({
  context,
  page,
}) => {
  await signUp(page, 'e2e-317@example.com');
  await addDaily(page);
  await tab(page, '期限').click();
  const statuses = countDone(context);
  await page.route(DONE, (route) =>
    route.fulfill({ status: 503, json: { error: 'signal_unavailable' } }),
  );
  await doneButton(page).click();
  // 切と分かれば、枠ごと消える。断られたとは言わない
  await expect(today(page)).toHaveCount(0);
  await expect(page.getByText('送れませんでした')).toHaveCount(0);
  await tab(page, '設定').click();
  await button(page, 'ログアウト').click();
  await expect(page.getByText('まだ送っていない変更が 1 件あります')).toBeVisible();

  await page.unroute(DONE);
  const arrived = page.waitForResponse(
    (response) => response.url().endsWith('/done') && response.ok(),
  );
  await page.reload();
  await arrived;
  await tab(page, '期限').click();
  await expect(button(page, '登録')).toHaveAttribute('aria-disabled', 'false');
  await expect(today(page)).toHaveCount(0);
  await expect(page.getByText('まだ送っていません')).toHaveCount(0);
  expect(statuses).toEqual([503, 204]);
});

test('入力の途中で、ほかのタブが直しても消えず、両方が残る', async ({ context, page }) => {
  await signUp(page, 'e2e-318@example.com');
  await addDaily(page);
  const address = page.url();
  await pressReady(page, '直す');
  await page.getByLabel('メモ', { exact: true }).fill('ベランダも');
  await page.getByLabel('やること', { exact: true }).fill('花に水をやる');

  const other = await context.newPage();
  await other.goto(address);
  await pressReady(other, '直す');
  await other.getByLabel('時', { exact: true }).selectOption('22');
  await pressReady(other, '保存する');
  await expect(other.getByText('毎日 22:45')).toBeVisible();
  await sent(other);

  await expect(page.getByLabel('メモ', { exact: true })).toHaveValue('ベランダも');
  await expect(page.getByLabel('やること', { exact: true })).toHaveValue('花に水をやる');
  await pressReady(page, '保存する');
  await expect(page.getByText('毎日 22:45')).toBeVisible();
  await expect(page.getByText('ベランダも')).toBeVisible();
  await expect(title(page, '花に水をやる')).toBeVisible();
});

test('保管庫を選び直すと「だれに」は自分に戻り、相手が抜けたら詳細で伝える', async ({
  browser,
}) => {
  const aoi = await person(browser, 'e2e-313@example.com');
  const sora = await person(browser, 'e2e-314@example.com');
  await found(aoi);
  await admit(aoi, sora, 'そら');
  const { page } = aoi;
  await page.goto('/');
  await startNew(page, 'リマインダー');
  await page.getByLabel('やること', { exact: true }).fill(WATER);
  await page.getByRole('radio', { name: '毎日' }).check();
  await page.getByRole('radio', { name: /みどり家/ }).check();
  await page.getByRole('radio', { name: '人を選ぶ' }).check();
  await page.getByRole('checkbox', { name: 'そら' }).check();

  // 前の保管庫の人を、相手に残さない
  await page.getByRole('radio', { name: /^自分（/ }).check();
  await expect(page.getByRole('radio', { name: '人を選ぶ' })).toHaveCount(0);
  await page.getByRole('radio', { name: /みどり家/ }).check();
  await expect(page.getByRole('radio', { name: '自分', exact: true })).toBeChecked();

  // そらだけに知らせる
  await page.getByRole('radio', { name: '人を選ぶ' }).check();
  await page.getByRole('checkbox', { name: 'そら' }).check();
  await page.getByRole('checkbox', { name: /あなた|あおい/ }).uncheck();
  await pressReady(page, '保存する');
  await expect(title(page, WATER)).toBeVisible();
  await sent(page);
  const address = page.url();

  await sora.page.goto('/settings');
  await sora.page.getByRole('link', { name: /^みどり家 / }).click();
  await sora.page.getByRole('button', { name: '抜ける' }).click();
  await button(sora.page, '抜ける').click();
  await expect(sora.page.getByText('みどり家の保管庫から抜けました。')).toBeVisible();

  await page.goto(address);
  await expect(page.getByText('知らせる相手が、もうこの保管庫にいません。')).toBeVisible();
  // 選び直すまで保存しない
  await pressReady(page, '直す');
  await pressReady(page, '保存する');
  await expect(page.getByText('知らせる人を 1 人は選んでください。')).toBeVisible();
  await page.getByRole('radio', { name: '自分', exact: true }).check();
  await pressReady(page, '保存する');
  await expect(page.getByText('毎日', { exact: false }).first()).toBeVisible();
  await sent(page);
  await expect(page.getByText('知らせる相手が、もうこの保管庫にいません。')).toHaveCount(0);
  await finish([aoi, sora]);
});
