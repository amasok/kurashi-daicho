// 機材ごとの保証に名前を付け、それぞれの保証書を結び付ける。機材・URL は架空のもの
import { expect, type Page, test } from '@playwright/test';
import { fits, signUp } from './support/identity.ts';
import {
  button,
  openDetails,
  pressReady,
  row,
  secondDevice,
  sent,
  startNew,
} from './support/library.ts';

test.beforeEach(async ({ page }) => {
  // 登録と鍵の計算を、何度か挟む
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 390, height: 844 });
});

const DEVICES = ['パネル', 'パワーコンディショナー', '蓄電池', '架台'] as const;
const urlOf = (index: number) => `https://example.com/warranty/${String(index + 1)}`;
const warranties = (page: Page) => page.getByRole('region', { name: '保証', exact: true });
const card = (page: Page, name: string) =>
  warranties(page).getByRole('group', { name, exact: true });
const linkTo = (index: number) => `.rows a[href="${urlOf(index)}"]`;

/** 同じ名前のリンクが並んでも、順番で見分けられる */
const paperOf = (index: number) => `説明書 / リンク example.com（${String(index + 1)} つ目）`;

/** 購入日と、長さの違う保証を 4 つ入れる。名前は、渡したときだけ付ける */
async function register(page: Page, names?: readonly string[]): Promise<void> {
  await startNew(page);
  await page.getByLabel('製品の名前').fill('架空の太陽光発電');
  await openDetails(page);
  await page.getByLabel('購入日').fill('2026-04-02');
  for (const [index, term] of ['10 年', '5 年', '3 年', '2 年'].entries()) {
    await button(page, '保証を足す').click();
    const name = page.getByLabel('保証の名前').nth(index);
    // 足したら、そのまま名前を打てる
    await expect(name).toBeFocused();
    if (names) await name.fill(names[index] ?? '');
    await page.getByLabel('長さ', { exact: true }).nth(index).selectOption(term);
  }
  await fits(page);
  await pressReady(page, '保存する');
  await expect(button(page, '編集')).toBeVisible();
}

test('4 つの保証に、それぞれリンクを結び付けて足す。もう 1 台でも分かれて見える', async ({
  browser,
  page,
}) => {
  const email = 'e2e-476@example.com';
  const { recoveryKey, code } = await signUp(page, email);
  await register(page, DEVICES);
  for (const [index, name] of DEVICES.entries()) {
    await card(page, name)
      .getByRole('link', { name: `${name}の書類を足す` })
      .click();
    // 写真・PDF と同じ並びで選べて、保証は選んである
    await expect(button(page, 'PDF を選ぶ')).toBeVisible();
    await button(page, 'リンクを貼る').click();
    await expect(page.getByLabel('どの保証の書類ですか')).toHaveValue(/^[0-9a-f-]{36}$/);
    await page.getByLabel('URL', { exact: true }).fill(urlOf(index));
    await pressReady(page, '保存する');
    await expect(card(page, name).locator(linkTo(index))).toContainText('保証書');
    await expect(page.locator('.rows a[href^="https://"]')).toHaveCount(index + 1);
  }
  await expect(card(page, 'パネル')).toContainText('2036年4月1日 まで');
  await expect(card(page, '架台')).toContainText('2028年4月1日 まで');
  // 期限とお知らせは、保証のまとまりだけに出す
  await expect(page.getByRole('region', { name: '期限' })).toContainText(
    '保証のほかの期限は、まだありません。',
  );
  await card(page, 'パネル')
    .getByRole('button', { name: /のお知らせ$/ })
    .click();
  await expect(card(page, 'パネル').getByRole('button', { name: '保存する' })).toBeVisible();
  await button(page, 'やめる').click();
  await fits(page);
  await sent(page);

  const second = await secondDevice(await browser.newContext(), email, code, recoveryKey);
  await row(second, '架空の太陽光発電').click();
  for (const [index, name] of DEVICES.entries()) {
    await expect(card(second, name).locator(linkTo(index))).toBeVisible();
  }

  // 保証を消しても、書類は残る
  await pressReady(page, '編集');
  await page.getByLabel('長さ', { exact: true }).nth(3).selectOption('なし');
  await pressReady(page, '保存する');
  await expect(card(page, '架台')).toHaveCount(0);
  await expect(page.locator(linkTo(3))).toBeVisible();
});

test('入れてある保証に後から名前を付け、入れてあるリンクを続けて結び付け、外せる', async ({
  context,
  page,
}) => {
  await signUp(page, 'e2e-477@example.com');
  await register(page);
  const product = new URL(page.url()).pathname;
  for (const index of DEVICES.keys()) {
    await page.goto(`${product}/documents/new`);
    await button(page, 'リンクを貼る').click();
    await button(page, '説明書').click();
    await page.getByLabel('URL', { exact: true }).fill(urlOf(index));
    await pressReady(page, '保存する');
    await expect(page.locator(linkTo(index))).toBeVisible();
  }

  await expect(warranties(page).getByText('名前を付けると')).toBeVisible();
  await button(page, '保証に名前を付ける').click();
  const terms = ['2036年4月1日', '2031年4月1日', '2029年4月1日', '2028年4月1日'];
  for (const [index, name] of DEVICES.entries()) {
    await page.getByLabel(`メーカー保証（${terms[index] ?? ''} まで）`).fill(name);
  }
  await fits(page);
  // 入れている間に、ほかで 1 つに名前が付いても、打ったものを残し、もう一度押せば保存できる
  const other = await context.newPage();
  await other.goto(product);
  await button(other, 'メーカー保証の名前や連絡先を直す').last().click();
  await other.getByRole('textbox', { name: '保証の名前' }).fill('土台');
  await pressReady(other, '保存する');
  await expect(card(other, '土台')).toBeVisible();
  await sent(other);
  await expect(page.getByLabel('土台（2028年4月1日 まで）')).toHaveValue('架台');
  await pressReady(page, '保存する');
  await expect(warranties(page).getByRole('alert').filter({ hasText: /./ })).toBeVisible();
  await pressReady(page, '保存する');
  await expect(page.getByText('保証に名前を付けました。')).toBeFocused();
  await expect(warranties(page).getByText('名前を付けると')).toHaveCount(0);

  await button(page, '入れてある書類を保証に分ける').click();
  for (const [index, name] of DEVICES.entries()) {
    await page.getByLabel(paperOf(index)).selectOption(name);
  }
  await fits(page);
  await button(other, '入れてある書類を保証に分ける').click();
  await other.getByLabel(paperOf(3)).selectOption('パネル');
  await pressReady(other, '保存する');
  await expect(other.getByText('書類を分けました。')).toBeFocused();
  await sent(other);
  await expect(card(page, 'パネル').locator(linkTo(3))).toBeVisible();
  await pressReady(page, '保存する');
  await expect(warranties(page).getByRole('alert').filter({ hasText: /./ })).toBeVisible();
  await pressReady(page, '保存する');
  await expect(page.getByText('書類を分けました。')).toBeFocused();
  for (const [index, name] of DEVICES.entries()) {
    await expect(card(page, name).locator(linkTo(index))).toBeVisible();
  }

  await button(page, '入れてある書類を保証に分ける').click();
  await page.getByLabel(paperOf(0)).selectOption('決めない');
  await pressReady(page, '保存する');
  await expect(card(page, 'パネル').locator(linkTo(0))).toHaveCount(0);
  await expect(page.locator(linkTo(0))).toBeVisible();

  // 1 つだけ直しても、期限は変わらない
  await button(page, '蓄電池の名前や連絡先を直す').click();
  await page.getByLabel('保証の名前').fill('蓄電池ユニット');
  await pressReady(page, '保存する');
  await expect(card(page, '蓄電池ユニット')).toContainText('2029年4月1日 まで');
  await sent(page);
});

test('保証が 1 つのふつうの製品には、保証のまとまりも、名前の欄も出さない', async ({ page }) => {
  await signUp(page, 'e2e-478@example.com');
  await startNew(page);
  await page.getByLabel('製品の名前').fill('架空のケトル');
  await openDetails(page);
  await page.getByLabel('購入日').fill('2026-04-02');
  await page.getByLabel('保証の長さ').selectOption('1 年');
  await expect(page.getByLabel('保証の名前')).toHaveCount(0);
  await pressReady(page, '保存する');
  await expect(page.locator('.deadline').getByText('2027年4月1日')).toBeVisible();
  await expect(warranties(page)).toHaveCount(0);
  await sent(page);

  // 名前だけ入れて長さを忘れたら、捨てずに知らせる
  await pressReady(page, '編集');
  await button(page, '保証を足す').click();
  await page.getByLabel('保証の名前').last().fill('ふた');
  await pressReady(page, '保存する');
  await expect(page.getByText('保証の長さを選んでください。')).toBeVisible();
  await button(page, 'この保証をやめる').click();
  await expect(page.getByLabel('保証の名前')).toHaveCount(1);
  await pressReady(page, '保存する');
  await expect(warranties(page)).toHaveCount(0);
});
