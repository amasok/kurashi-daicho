// 手放した金額を隠すのと、確かめずに書き出す道を壊しにいく。中身は架空のもの
import { expect, type Page, test } from '@playwright/test';
import { heading, HOME, signUp } from './support/identity.ts';
import {
  add,
  button,
  downloaded,
  exportWithRecoveryKey,
  fill,
  pressReady,
  row,
  sent,
  tab,
} from './support/library.ts';

test.beforeEach(async ({ page }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 390, height: 844 });
});

const shown = (page: Page) => page.locator('body').innerText();

test('金額を隠していると、手放した金額は、詳細にも一覧にも出ない', async ({ page }) => {
  await signUp(page, 'e2e-204@example.com');
  await add(page, { 製品の名前: '架空の除湿機' });
  const detail = new URL(page.url()).pathname;
  await pressReady(page, '手放した');
  await page.getByRole('radio', { name: '譲った' }).check();
  await fill(page, { いくらで: '7777', '相手・店': '架空の知人' });
  await pressReady(page, '手放したものに移す');
  await expect(page.getByText(/7,777円/)).toBeVisible();
  await sent(page);

  await tab(page, '設定').click();
  await page.getByRole('switch', { name: '金額を隠す' }).click();
  await page.goto(detail);
  await expect(page.getByText(/に手放しました（譲った、•••円、架空の知人）/)).toBeVisible();
  expect(await page.content()).not.toMatch(/7,?777/);
  await tab(page, '一覧').click();
  await expect(row(page, '架空の除湿機')).toContainText('に譲った');
  expect(await shown(page)).not.toMatch(/7,?777/);
});

test('書き出し終わった後と、開き直した後は、もう一度確かめるまで保存が始まらない', async ({
  page,
}) => {
  const { recoveryKey } = await signUp(page, 'e2e-205@example.com');
  await add(page, { 製品の名前: '架空の扇風機' });
  await page.goto('/settings/export');
  const downloads: string[] = [];
  page.on('download', (download) => downloads.push(download.suggestedFilename()));
  await downloaded(page, () => exportWithRecoveryKey(page, recoveryKey));
  await expect(page.getByText('1 件を書き出しました')).toBeVisible();

  const form = page.getByLabel('復旧キー', { exact: true });
  await pressReady(page, '復旧キーで確かめて書き出す');
  await expect(form).toBeVisible();
  await expect(form).toHaveValue('');
  // 入れずに離れて戻っても、始まらない
  await page.goBack();
  await expect(heading(page, HOME)).toHaveCount(0);
  await page.goto('/settings/export');
  await pressReady(page, '復旧キーで確かめて書き出す');
  await expect(form).toBeVisible();
  await button(page, '戻る').click();
  expect(downloads).toHaveLength(1);
});
