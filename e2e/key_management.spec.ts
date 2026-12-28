// 設定の「ログインと鍵」: パスキーの削除、復旧キーの作り直し、端末、使わないときに閉じる
import { type Browser, expect, type Page, test } from '@playwright/test';
import {
  addAuthenticator,
  becomeNewDevice,
  ENTRY,
  enterByEmail,
  fits,
  heading,
  HOME,
  noteRecoveryKey,
  openSecurity,
  press,
  signUp,
  storedOnDevice,
  unlockWithRecoveryKey,
} from './support/identity.ts';

/** 「鍵を開く」画面で、復旧キーを入れる */
async function openKeys(page: Page, recoveryKey: string) {
  await press(page, '復旧キーで開く');
  await page.getByLabel('復旧キー', { exact: true }).fill(recoveryKey);
  await page.getByRole('button', { name: '開く', exact: true }).click();
}

/** 新しい復旧キーを控え、最後の 4 文字まで入れる */
async function noteNewKey(page: Page): Promise<string> {
  await expect(heading(page, '新しい復旧キーを控えてください')).toBeVisible();
  const text = (await page.locator('.recovery-key').innerText()).replace(/\s+/g, ' ').trim();
  await press(page, '控えました');
  await page.getByLabel('新しい復旧キーの最後の 4 文字').fill(text.slice(-4));
  return text;
}

/** 同じアカウントに、別の端末から入る */
async function openElsewhere(browser: Browser, email: string, code: string, recoveryKey: string) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto('/');
  const used = await enterByEmail(page, email, code);
  await unlockWithRecoveryKey(page, recoveryKey);
  await expect(heading(page, HOME)).toBeVisible();
  return { page, code: used };
}

async function subjects(email: string): Promise<string[]> {
  const response = await fetch(`http://127.0.0.1:8791/emails?to=${encodeURIComponent(email)}`);
  return ((await response.json()) as { subject: string }[]).map(({ subject }) => subject);
}

test('最後のパスキーを消すと、そのパスキーでは入れず、メールで知らせる', async ({ page }) => {
  await addAuthenticator(page);
  const email = 'e2e-51@example.com';
  await page.goto('/');
  await enterByEmail(page, email);
  await noteRecoveryKey(page);
  await press(page, '登録する');
  await press(page, 'パスキーを作る');
  await expect(heading(page, HOME)).toBeVisible();
  await openSecurity(page);
  await page.getByRole('button', { name: /のパスキー .+ を消す$/ }).click();
  await press(page, 'パスキーで開く');
  await expect(page.getByText('パスキーを消しました')).toBeVisible();
  await expect(page.getByText('まだありません')).toBeVisible();
  await expect.poll(() => subjects(email)).toContain('くらし台帳のパスキーを消しました');

  await becomeNewDevice(page);
  await press(page, 'パスキーでログイン');
  await expect(page.getByText('パスキーを使いませんでした')).toBeVisible();
  await expect(heading(page, ENTRY)).toBeVisible();
});

test('復旧キーを作り直す。応答が届かなくても、どちらが使えるかを正しく伝える', async ({
  browser,
  page,
}) => {
  const email = 'e2e-52@example.com';
  const { recoveryKey, code } = await signUp(page, email);
  await openSecurity(page);
  await press(page, '復旧キーを作り直す');
  await openKeys(page, recoveryKey);
  const next = await noteNewKey(page);

  // サーバーでは済み、応答と、その後の確かめが届かない
  let lost = false;
  await page.route('**/api/identity/recovery-key', async (route) => {
    if (route.request().method() === 'POST') {
      await route.fetch();
      lost = true;
    }
    await route.abort();
  });
  await press(page, 'この復旧キーに替える');
  await expect(heading(page, '作り直せたか確かめられません')).toBeVisible();
  await expect(page.getByText('前の復旧キーも、捨てないでください')).toBeVisible();
  expect(lost).toBe(true);
  await page.unroute('**/api/identity/recovery-key');
  await press(page, 'もう一度確かめる');
  await expect(heading(page, '復旧キーを作り直しました')).toBeVisible();
  await press(page, 'わかりました');
  await expect(heading(page, 'ログインと鍵')).toBeVisible();
  await expect.poll(() => subjects(email)).toContain('くらし台帳の復旧キーを作り直しました');

  const other = await (await browser.newContext()).newPage();
  await other.goto('/');
  await enterByEmail(other, email, code);
  await unlockWithRecoveryKey(other, recoveryKey);
  await expect(other.getByText('この復旧キーでは開けません')).toBeVisible();
  await other.getByLabel('復旧キー', { exact: true }).fill(next);
  await other.getByRole('button', { name: '開く', exact: true }).click();
  await expect(heading(other, HOME)).toBeVisible();
});

test('端末を外すと、その端末は次につながったときに鍵を消す。ログアウトだけなら残す', async ({
  browser,
  page,
}) => {
  const email = 'e2e-53@example.com';
  const { recoveryKey, code } = await signUp(page, email);
  const { page: other } = await openElsewhere(browser, email, code, recoveryKey);
  await openSecurity(page);

  await press(page, 'ほかの端末をすべてログアウト');
  await openKeys(page, recoveryKey);
  await expect(page.getByText('ほかの端末をすべてログアウトしました')).toBeVisible();
  await other.reload();
  await expect(other.getByText('ログインが切れています')).toBeVisible();
  expect((await storedOnDevice(other)).slots).toEqual(['current']);

  await expect(page.getByText('いまは切れています')).toBeVisible();
  await page.getByRole('button', { name: /を外す$/ }).click();
  await openKeys(page, recoveryKey);
  await expect(page.getByText('端末を外しました')).toBeVisible();
  await expect(page.getByRole('button', { name: /を外す$/ })).toBeHidden();
  await other.reload();
  await expect(other.getByText('ほかの端末から外されたか')).toBeVisible();
  expect((await storedOnDevice(other)).slots).toEqual([]);
});

test('「使わないときは鍵を閉じる」を選ぶと、24 時間で鍵を消す', async ({ page }) => {
  const FLAGS = ['idle-lock', 'push-view'];
  await page.clock.install();
  await signUp(page, 'e2e-54@example.com');
  await openSecurity(page);
  await page.getByLabel('使わないときは鍵を閉じる').check();
  await expect.poll(async () => (await storedOnDevice(page)).flags).toEqual(FLAGS);
  await page.reload();
  await expect(page.getByLabel('使わないときは鍵を閉じる')).toBeChecked();
  await page.clock.fastForward('23:00:00');
  await page.reload();
  await expect(heading(page, 'ログインと鍵')).toBeVisible();
  await page.clock.fastForward('24:00:00');
  await expect(page.getByText('しばらく使わなかったので')).toBeVisible();
  // 送っていない「やった」を失わないように、リマインダーの様子は残す。文と鍵は入っていない
  expect(await storedOnDevice(page)).toMatchObject({ slots: [], flags: FLAGS });
});

test('幅 320 でも、横にはみ出さない', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  const { recoveryKey } = await signUp(page, 'e2e-55@example.com');
  await openSecurity(page);
  await fits(page);
  await press(page, '復旧キーを作り直す');
  await fits(page);
  await openKeys(page, recoveryKey);
  await expect(heading(page, '新しい復旧キーを控えてください')).toBeVisible();
  await fits(page);
  await noteNewKey(page);
  await fits(page);
  await page.getByRole('button', { name: '戻る' }).click();
  await expect(page.getByText('作り直しをやめました')).toBeVisible();
  await fits(page);
});
