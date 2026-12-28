// 設定からの、メールアドレスの変更と退会
import { expect, type Page, test } from '@playwright/test';
import { readEmailCode } from './support/email.ts';
import {
  addAuthenticator,
  ENTRY,
  enterByEmail,
  fits,
  heading,
  openSecurity,
  press,
  signUp,
  storedOnDevice,
  unlockWithRecoveryKey,
} from './support/identity.ts';
import { add, enter, row, secondDevice, sent, tab } from './support/library.ts';

const DAY = 24 * 60 * 60_000;

async function openKeys(page: Page, recoveryKey: string) {
  await press(page, '復旧キーで開く');
  await page.getByLabel('復旧キー', { exact: true }).fill(recoveryKey);
  await page.getByRole('button', { name: '開く', exact: true }).click();
}

const mails = async (email: string) => {
  const response = await fetch(`http://127.0.0.1:8791/emails?to=${encodeURIComponent(email)}`);
  return (await response.json()) as { subject: string; text: string }[];
};
const subjects = async (email: string) => (await mails(email)).map(({ subject }) => subject);

/** 設定から、新しいアドレスのコードを入れる手前まで進む */
async function askNewEmail(page: Page, email: string) {
  await openSecurity(page);
  await press(page, 'メールアドレスを変える');
  await expect(heading(page, '新しいアドレスを')).toBeVisible();
  await fits(page);
  await page.getByLabel('新しいメールアドレス').fill(email);
  await press(page, '確認コードを送る');
  await expect(heading(page, 'メールのコードを')).toBeVisible();
}

test('メールアドレスを変えると、新しいアドレスで同じ製品が開き、前のアドレスに知らせる', async ({
  browser,
  page,
}) => {
  const [before, after] = ['e2e-191@example.com', 'e2e-192@example.com'];
  const { recoveryKey } = await signUp(page, before);
  await add(page, { 製品の名前: '架空の炊飯器' });
  await sent(page);
  await page.goto('/');
  await askNewEmail(page, after);
  await page.getByLabel('6 桁のコード').fill(await readEmailCode(after));
  await press(page, '確かめる');
  await expect(heading(page, '最後に、鍵を')).toBeVisible();
  await fits(page);
  expect(await subjects(before)).not.toContain('くらし台帳のメールアドレスを変えました');
  await openKeys(page, recoveryKey);
  await expect(page.getByText('メールアドレスを変えました')).toBeVisible();
  await expect(page.getByText(after)).toBeVisible();
  await fits(page);
  await expect.poll(() => subjects(before)).toContain('くらし台帳のメールアドレスを変えました');
  // この端末は、読み直してもそのまま使える
  await page.goto('/');
  await tab(page, '一覧').click();
  await expect(row(page, '架空の炊飯器')).toBeVisible();

  const other = await (await browser.newContext()).newPage();
  await other.goto('/');
  await enterByEmail(other, after, await readEmailCode(after));
  await unlockWithRecoveryKey(other, recoveryKey);
  await tab(other, '一覧').click();
  await expect(row(other, '架空の炊飯器')).toBeVisible();
});

test('許可のないアドレスでも同じ画面まで進み、コードは届かず、何も変わらない', async ({ page }) => {
  const email = 'e2e-193@example.com';
  await signUp(page, email);
  await askNewEmail(page, 'stranger@example.com');
  await expect(page.getByText('stranger@example.com')).toBeVisible();
  await page.getByLabel('6 桁のコード').fill('000000');
  await press(page, '確かめる');
  await expect(page.getByText('コードが違うか、もう使えなくなっています')).toBeVisible();
  expect(await mails('stranger@example.com')).toEqual([]);
  await press(page, '戻る');
  await expect(heading(page, '新しいアドレスを')).toBeVisible();
  await press(page, '戻る');
  await expect(page.getByText(email)).toBeVisible();
});

test('退会すると、すべての端末が使えなくなり、コードと鍵で取り消すと元に戻る', async ({
  browser,
  page,
}) => {
  await addAuthenticator(page);
  const email = 'e2e-194@example.com';
  const { recoveryKey, code } = await signUp(page, email);
  await add(page, { 製品の名前: '架空の洗濯機' });
  await sent(page);
  const other = await secondDevice(await browser.newContext(), email, code, recoveryKey);
  await expect(row(other, '架空の洗濯機')).toBeVisible();

  await page.goto('/');
  await openSecurity(page);
  await press(page, '退会について見る');
  await expect(page.getByRole('link', { name: '書き出しに進む' })).toBeVisible();
  await fits(page);
  await press(page, '退会に進む');
  await expect(page.getByText('開くと、すぐに退会します')).toBeVisible();
  await fits(page);
  await openKeys(page, recoveryKey);
  await expect(heading(page, ENTRY)).toBeVisible();
  await expect(page.getByText('退会しました。')).toBeVisible();
  expect((await storedOnDevice(page)).devices).toEqual([]);
  await expect.poll(() => subjects(email)).toContain('くらし台帳の退会を受け付けました');
  const deletedOn = new Date(Date.now() + 30 * DAY).toLocaleDateString('ja-JP', {
    dateStyle: 'long',
    timeZone: 'Asia/Tokyo',
  });
  expect((await mails(email)).at(-1)?.text).toContain(deletedOn);

  // ほかの端末は、つながったときに鍵が消える
  await other.reload();
  await expect(other.getByText('アカウントを退会しました')).toBeVisible();
  expect((await storedOnDevice(other)).devices).toEqual([]);

  const used = await readEmailCode(email, code);
  await enterByEmail(page, email, used);
  await expect(page.getByText('退会したアカウントです')).toBeVisible();
  await fits(page);
  await unlockWithRecoveryKey(page, recoveryKey);
  await expect(page.getByText('退会を取り消しました')).toBeVisible();
  await tab(page, '一覧').click();
  await expect(row(page, '架空の洗濯機')).toBeVisible();
  await expect.poll(() => subjects(email)).toContain('くらし台帳の退会を取り消しました');
});

test('まだ送っていない変更があれば知らせ、退会すると消える', async ({ page }) => {
  const { recoveryKey } = await signUp(page, 'e2e-195@example.com');
  let tries = 0;
  await page.route('**/api/library/vaults/*/products/*', (route) => {
    tries += 1;
    return route.abort();
  });
  await enter(page, { 製品の名前: '架空の加湿器' });
  // はじめて送るときに、送信待ちの印が替わる。退会を確かめている間に替わると、捨てずに残る
  await expect.poll(() => tries).toBeGreaterThan(0);
  await page.goto('/');
  await openSecurity(page);
  await press(page, '退会について見る');
  await expect(page.getByText('まだ送っていない変更が 1 件あります').last()).toBeVisible();
  await expect(page.getByRole('button', { name: 'ファイルに書き出す' })).toBeVisible();
  await fits(page);
  await press(page, '変更を捨てて退会に進む');
  await openKeys(page, recoveryKey);
  await expect(page.getByText('退会しました。')).toBeVisible();
  await page.reload();
  await expect(heading(page, ENTRY)).toBeVisible();
  await expect(page.getByText('まだ送っていない変更')).toHaveCount(0);
});
