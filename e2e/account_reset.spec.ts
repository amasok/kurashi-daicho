// 鍵をすべてなくしたときの作り直しと、切り離したアカウントの付け戻し
import { type Browser, expect, type Page, test } from '@playwright/test';
import { ageReset } from './support/days.ts';
import {
  addAuthenticator,
  enterByEmail,
  fits,
  heading,
  HOME,
  noteRecoveryKey,
  openSecurity,
  PASSKEY,
  press,
  signUp,
  skipPasskey,
  storedOnDevice,
  unlockWithRecoveryKey,
} from './support/identity.ts';

const PHONE = { width: 320, height: 640 };
const DETACHED = 'このアカウントは切り離されています';

async function newDevice(browser: Browser): Promise<Page> {
  const page = await (await browser.newContext({ viewport: PHONE })).newPage();
  await page.goto('/');
  return page;
}

/** 登録した端末と、鍵を持たない別の端末からの申し込み */
async function requestReset(browser: Browser, page: Page, email: string) {
  const { recoveryKey, code } = await signUp(page, email);
  const [accountId = ''] = (await storedOnDevice(page)).accounts;
  // 開いたままだと、画面が様子を聞いて取り消す
  await page.goto('about:blank');
  const other = await newDevice(browser);
  const used = await enterByEmail(other, email, code);
  await press(other, 'どちらもなくしたとき');
  await expect(heading(other, 'まず、鍵が残っていないか確かめてください')).toBeVisible();
  await fits(other);
  await press(other, '作り直しを申し込む');
  await expect(heading(other, '申し込みました')).toBeVisible();
  await fits(other);
  return { recoveryKey, accountId, other, code: used };
}

test('7 日待って作り直し、見つかった復旧キーで元に戻す', async ({ browser, page }) => {
  const email = 'e2e-60@example.com';
  const { recoveryKey, accountId, other, code } = await requestReset(browser, page, email);
  await ageReset(other, accountId, 7);
  await other.reload();
  await press(other, 'どちらもなくしたとき');
  await expect(heading(other, '作り直せます')).toBeVisible();
  await press(other, '作り直しを始める');
  const newKey = await noteRecoveryKey(other);
  expect(newKey).not.toBe(recoveryKey);
  await fits(other);
  await press(other, 'この復旧キーで作り直す');
  await skipPasskey(other);
  await openSecurity(other);
  await expect(other.getByRole('heading', { name: '作り直す前のアカウント' })).toBeVisible();
  await fits(other);

  // セッションが切れた覚えた端末は、コードだけで元のアカウントを開く
  await page.context().clearCookies();
  await page.goto('/');
  await expect(page.getByText(DETACHED)).toBeVisible();
  await press(page, 'ログイン');
  await enterByEmail(page, email, code);
  await expect(heading(page, HOME)).toBeVisible();
  expect((await storedOnDevice(page)).accounts).toEqual([accountId]);
  await expect(page.getByText(DETACHED)).toBeVisible();
  await page.getByRole('link', { name: 'くわしく' }).click();
  await press(page, 'このアカウントに戻す');
  await press(page, '復旧キーで開く');
  await page.getByLabel('復旧キー', { exact: true }).fill(recoveryKey);
  await page.getByRole('button', { name: '開く', exact: true }).click();
  await expect(page.getByText('メールアドレスをこのアカウントに戻しました')).toBeVisible();
  await expect(page.getByRole('button', { name: 'このアカウントに戻す' })).toBeHidden();

  // 作り直したほうは、見ることだけができる
  await other.reload();
  await expect(other.getByText('こちらは見ることだけができ')).toBeVisible();
  await expect(other.getByRole('button', { name: '復旧キーを作り直す' })).toHaveAttribute(
    'aria-disabled',
    'true',
  );
});

test('パスキーで入っているときは、メールのコードで入り直してから元に戻す', async ({
  browser,
  page,
}) => {
  await page.setViewportSize(PHONE);
  await addAuthenticator(page);
  const email = 'e2e-65@example.com';
  await page.goto('/');
  const code = await enterByEmail(page, email);
  await noteRecoveryKey(page);
  await press(page, '登録する');
  await expect(heading(page, PASSKEY)).toBeVisible();
  await press(page, 'パスキーを作る');
  await expect(heading(page, HOME)).toBeVisible();
  const [accountId = ''] = (await storedOnDevice(page)).accounts;
  await page.goto('/icon.svg');

  const other = await newDevice(browser);
  const used = await enterByEmail(other, email, code);
  await press(other, 'どちらもなくしたとき');
  await press(other, '作り直しを申し込む');
  await expect(heading(other, '申し込みました')).toBeVisible();
  await ageReset(other, accountId, 7);
  await other.reload();
  await press(other, 'どちらもなくしたとき');
  await press(other, '作り直しを始める');
  await noteRecoveryKey(other);
  await press(other, 'この復旧キーで作り直す');
  await skipPasskey(other);

  await page.context().clearCookies();
  await page.goto('/');
  await press(page, 'ログイン');
  await press(page, 'パスキーでログイン');
  await page.getByRole('link', { name: 'くわしく' }).click();
  await fits(page);
  await press(page, 'このアカウントに戻す');
  await expect(heading(page, 'メールのコードで入り直してください')).toBeVisible();
  await fits(page);
  await press(page, 'メールのコードでログインする');
  await enterByEmail(page, email, used);
  await page.getByRole('link', { name: 'くわしく' }).click();
  await press(page, 'このアカウントに戻す');
  await press(page, 'パスキーで開く');
  await expect(page.getByText('メールアドレスをこのアカウントに戻しました')).toBeVisible();
  expect((await storedOnDevice(page)).accounts).toEqual([accountId]);
});

test('作り直した後、新しい端末からも、前のアカウントを選んで開ける', async ({ browser, page }) => {
  const email = 'e2e-61@example.com';
  const { recoveryKey, accountId, other, code } = await requestReset(browser, page, email);
  await ageReset(other, accountId, 8);
  await other.reload();
  await press(other, 'どちらもなくしたとき');
  await press(other, '作り直しを始める');
  await noteRecoveryKey(other);
  await press(other, 'この復旧キーで作り直す');
  await skipPasskey(other);

  const third = await newDevice(browser);
  await enterByEmail(third, email, code);
  await fits(third);
  await third.getByRole('button', { name: /^作り直す前のアカウント/ }).click();
  await expect(third.getByText('作り直す前のアカウントです')).toBeVisible();
  await fits(third);
  await unlockWithRecoveryKey(third, recoveryKey);
  await expect(third.getByText(DETACHED)).toBeVisible();
  await fits(third);
  expect((await storedOnDevice(third)).accounts).toEqual([accountId]);
});

test('使い続けている人がいれば、申し込みは取り消される', async ({ browser, page }) => {
  const { accountId, other } = await requestReset(browser, page, 'e2e-62@example.com');
  await ageReset(other, accountId, 7);
  await page.goto('/');
  await expect(page.getByText('作り直しの申し込みを取り消しました')).toBeVisible();
  await page.getByRole('link', { name: 'くわしく' }).click();
  await expect(page.getByText('申し込んだ覚えがなければ')).toBeVisible();
  await other.reload();
  await press(other, 'どちらもなくしたとき');
  await expect(heading(other, '申し込みは取り消されました')).toBeVisible();
  await expect(other.getByRole('button', { name: '作り直しを始める' })).toBeHidden();
  await fits(other);
});

test('開いたままの画面にも、戻ってきたときに取り消したことを出す', async ({ browser, page }) => {
  const email = 'e2e-64@example.com';
  const { code } = await signUp(page, email);
  const other = await newDevice(browser);
  await enterByEmail(other, email, code);
  await press(other, 'どちらもなくしたとき');
  await press(other, '作り直しを申し込む');
  await expect(heading(other, '申し込みました')).toBeVisible();
  await expect(page.getByText('作り直しの申し込みを取り消しました')).toBeHidden();
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page.getByText('作り直しの申し込みを取り消しました')).toBeVisible();
});
