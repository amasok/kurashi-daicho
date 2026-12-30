// 「開くときにパスキーで確かめる」(docs/stage-2.md の「画面のロック」)
import { expect, type Page, test } from '@playwright/test';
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
  signOut,
  signUp,
  storedOnDevice,
} from './support/identity.ts';
import { pressReady, startNew, tab } from './support/library.ts';

const LOCKED = '本人か確かめてください';
const SETTING = '開くときにパスキーで確かめる';
const SHOTS = process.env['LOCK_SHOTS'];

const setting = (page: Page) => page.getByLabel(SETTING);
const shoot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
};

async function signUpWithPasskey(
  page: Page,
  email: string,
  { keepsNote = false } = {},
): Promise<string> {
  if (!keepsNote) {
    // 読み直しも、新しく開いたのと同じにする (続けて開ける控えを消す)
    await page.addInitScript(() => {
      sessionStorage.removeItem('torisetsu-app-lock-left');
    });
  }
  await addAuthenticator(page);
  await page.goto('/');
  await enterByEmail(page, email);
  const recoveryKey = await noteRecoveryKey(page);
  await press(page, '登録する');
  await expect(heading(page, PASSKEY)).toBeVisible();
  await press(page, 'パスキーを作る');
  await expect(heading(page, HOME)).toBeVisible();
  return recoveryKey;
}

async function turnOn(page: Page) {
  await openSecurity(page);
  await expect(setting(page)).toBeEnabled();
  await setting(page).click();
  await press(page, 'パスキーで確かめる');
  await expect(setting(page)).toBeChecked();
}

/** ほかのアプリへ移ったことにする */
const turn = (page: Page, visibility: 'hidden' | 'visible') =>
  page.evaluate((state) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: state });
    document.dispatchEvent(new Event('visibilitychange'));
  }, visibility);

/** ブラウザの「戻る」(-1)「進む」(1)。画面に届くまで待つ */
const travel = (page: Page, delta: number) =>
  page.evaluate(
    (by) =>
      new Promise<void>((resolve) => {
        window.addEventListener('popstate', () => setTimeout(resolve), { once: true });
        window.history.go(by);
      }),
    delta,
  );

async function openWithRecoveryKey(page: Page, recoveryKey: string) {
  await press(page, '復旧キーで開く');
  await page.getByLabel('復旧キー', { exact: true }).fill(recoveryKey);
  await page.getByRole('button', { name: '開く', exact: true }).click();
}

/** 中身が、文書のどこにもない */
async function hidesContents(page: Page, ...texts: string[]) {
  await expect(heading(page, LOCKED)).toBeVisible();
  const html = await page.content();
  for (const text of ['class="home', 'メイン', ...texts]) expect(html).not.toContain(text);
}

test('入れると、開くたびに閉じていて、つながらなくても、パスキーか復旧キーで開く', async ({
  page,
  context,
}) => {
  const recoveryKey = await signUpWithPasskey(page, 'e2e-220@example.com');
  await turnOn(page);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await hidesContents(page);
  await context.setOffline(true);
  // 直接開いても、戻っても、抜けられない
  await page.goto('/');
  await hidesContents(page);
  await page.goBack();
  await hidesContents(page);
  await press(page, 'パスキーで開く');
  await expect(heading(page, 'ログインと鍵')).toBeVisible();
  await expect(setting(page)).toBeChecked();

  await page.reload();
  await openWithRecoveryKey(page, 'AAAA');
  await expect(page.getByText('打ち間違いがあります')).toBeVisible();
  await page.getByLabel('復旧キー', { exact: true }).fill(recoveryKey);
  await page.getByRole('button', { name: '開く', exact: true }).click();
  await expect(heading(page, 'ログインと鍵')).toBeVisible();

  // 別の画面は、別に確かめる
  const other = await context.newPage();
  await other.goto('/');
  await hidesContents(other);
  await context.setOffline(false);
});

test('離れて 1 分で閉じ、開くと、入力の途中から続けられる', async ({ page }) => {
  await page.clock.install();
  await signUpWithPasskey(page, 'e2e-232@example.com');
  await turnOn(page);
  await tab(page, '期限').click();
  await startNew(page);
  const name = page.getByLabel('製品の名前', { exact: true });
  await name.fill('架空の炊飯器');
  await turn(page, 'hidden');
  await expect(page.locator('html[data-covered]')).toBeAttached();
  await expect(page.locator('#root')).toHaveCSS('opacity', '0');
  await page.clock.fastForward(30_000);
  await turn(page, 'visible');
  await expect(page.locator('#root')).toHaveCSS('opacity', '1');
  await expect(name).toBeFocused();

  await turn(page, 'hidden');
  await page.clock.fastForward(60_000);
  await turn(page, 'visible');
  await hidesContents(page, '炊飯器');
  // 閉じている間に「戻る」を続けて押しても、裏の画面は移らない
  const url = page.url();
  await travel(page, -1);
  await travel(page, -1);
  expect(page.url()).toBe(url);
  await press(page, 'パスキーで開く');
  await expect(name).toHaveValue('架空の炊飯器');
  await expect(name).toBeFocused();
  await name.press('End');
  await name.pressSequentially('2');
  await expect(name).toHaveValue('架空の炊飯器2');
  // 開いた後は、いつもどおり戻れる
  await travel(page, -1);
  await expect(name).toHaveCount(0);
});

test('読み直しても、選んだ長さの間は求めない。過ぎるか、閉じた後か、別のタブでは求める', async ({
  page,
  context,
}) => {
  await signUpWithPasskey(page, 'e2e-479@example.com', { keepsNote: true });
  await turnOn(page);
  for (let count = 0; count < 2; count++) {
    await page.reload();
    await expect(heading(page, 'ログインと鍵')).toBeVisible();
  }
  const other = await context.newPage();
  await other.goto('/');
  await hidesContents(other);
  // 同じタブでも、読み直しでなければ求める
  await page.goto('/');
  await hidesContents(page);
  await press(page, 'パスキーで開く');
  await openSecurity(page);

  await turn(page, 'hidden');
  // 1 分前に離れたことにする (偽の時計では、読み直しかどうかも読めなくなる)
  await page.evaluate(() => {
    const key = 'torisetsu-app-lock-left';
    const left = JSON.parse(sessionStorage.getItem(key) ?? 'null') as { at: number };
    sessionStorage.setItem(key, JSON.stringify({ ...left, at: left.at - 60_000 }));
  });
  await page.reload();
  await hidesContents(page);
  await page.reload();
  await hidesContents(page);
  await press(page, 'パスキーで開く');
  await expect(heading(page, 'ログインと鍵')).toBeVisible();
  await page.getByLabel('すぐ').click();
  await expect(page.getByLabel('すぐ')).toBeChecked();
  await page.reload();
  await hidesContents(page);
});

test('下から出るシートを開いたまま閉じても、同じところから続けられる', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.clock.install();
  await signUpWithPasskey(page, 'e2e-233@example.com');
  await turnOn(page);
  await tab(page, '期限').click();
  await pressReady(page, '登録');
  const sheet = page.locator('dialog.sheet-dialog');
  await expect(sheet).toBeVisible();
  await turn(page, 'hidden');
  await expect(sheet).toHaveCSS('opacity', '0');
  await page.clock.fastForward(60_000);
  await turn(page, 'visible');
  await hidesContents(page);
  await expect(sheet).toHaveCount(0);
  await press(page, 'パスキーで開く');
  await expect(sheet).toBeVisible();
  expect(await sheet.evaluate((dialog) => dialog.matches(':modal'))).toBe(true);
  await sheet.getByRole('button', { name: 'やめる' }).click();
  await expect(sheet).toHaveCount(0);

  // 閉じている間の「進む」では、裏の画面は移らない
  await turn(page, 'hidden');
  await page.clock.fastForward(60_000);
  await turn(page, 'visible');
  const path = new URL(page.url()).pathname;
  await travel(page, 1);
  await press(page, 'パスキーで開く');
  await expect(tab(page, '期限')).toBeVisible();
  await expect(page).toHaveURL((url) => url.pathname === path);
  await expect(sheet).toHaveCount(0);
});

test('認証器が返らなくても、押し直すか、復旧キーで開ける', async ({ page }) => {
  const recoveryKey = await signUpWithPasskey(page, 'e2e-234@example.com');
  await turnOn(page);
  await page.addInitScript(() => {
    navigator.credentials.get = () => new Promise(() => undefined);
  });
  await page.reload();
  await press(page, 'パスキーで開く');
  await expect(page.getByText('進まないときは')).toBeVisible();
  await press(page, 'パスキーで開く');
  await openWithRecoveryKey(page, recoveryKey);
  await expect(heading(page, 'ログインと鍵')).toBeVisible();
});

test('切るときと長くするときは、本人を確かめる。ログアウトすると、設定も消える', async ({
  page,
}) => {
  const recoveryKey = await signUpWithPasskey(page, 'e2e-235@example.com');
  await turnOn(page);
  await page.getByLabel('すぐ').click();
  await expect(page.getByLabel('すぐ')).toBeChecked();
  await page.getByLabel('5 分たったら').click();
  await expect(page.getByText('に延ばす前に')).toBeVisible();
  await expect(page.getByLabel('すぐ')).toBeChecked();
  await press(page, 'パスキーで確かめる');
  await expect(page.getByLabel('5 分たったら')).toBeChecked();

  await setting(page).click();
  await expect(setting(page)).toBeChecked();
  await press(page, 'やめる');
  await page.reload();
  await hidesContents(page);
  await press(page, 'パスキーで開く');
  await setting(page).click();
  await press(page, '復旧キーで確かめる');
  await page.getByLabel('復旧キー', { exact: true }).fill(recoveryKey);
  await page.getByRole('button', { name: '開く', exact: true }).click();
  await expect(setting(page)).not.toBeChecked();
  await page.reload();
  await expect(heading(page, 'ログインと鍵')).toBeVisible();

  await setting(page).click();
  await press(page, 'パスキーで確かめる');
  await expect(setting(page)).toBeChecked();
  expect((await storedOnDevice(page)).flags).toContain('app-lock');
  await signOut(page);
  expect((await storedOnDevice(page)).flags).not.toContain('app-lock');
  await page.reload();
  await expect(page.getByLabel('メールアドレス')).toBeVisible();
});

test('最後のパスキーを消すと、切って伝える', async ({ page }) => {
  await signUpWithPasskey(page, 'e2e-236@example.com');
  await turnOn(page);
  await page.getByRole('button', { name: /のパスキー .*を消す/ }).click();
  await press(page, 'パスキーで開く');
  await expect(page.getByText('パスキーを消しました。')).toBeVisible();
  await expect(page.getByText('使えるパスキーがなくなったので')).toBeVisible();
  await press(page, '閉じる');
  await expect(setting(page)).not.toBeChecked();
  await expect(setting(page)).toBeDisabled();
  await expect(page.getByText('パスキーを足すと使えます')).toBeVisible();
  await page.reload();
  await expect(heading(page, 'ログインと鍵')).toBeVisible();
});

test('パスキーがなければ選べず、することを伝える', async ({ page }) => {
  await signUp(page, 'e2e-237@example.com');
  await openSecurity(page);
  await expect(page.getByText('パスキーを足すと使えます')).toBeVisible();
  await expect(setting(page)).toBeDisabled();
});

for (const width of [390, 320]) {
  test(`幅 ${String(width)} で、はみ出さない`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 568 });
    await signUpWithPasskey(page, `e2e-${width === 390 ? '238' : '239'}@example.com`);
    await openSecurity(page);
    await expect(setting(page)).toBeEnabled();
    await fits(page);
    await shoot(page, `${String(width)}-1-off`);
    await setting(page).click();
    await fits(page);
    await shoot(page, `${String(width)}-2-turn-on`);
    await press(page, 'パスキーで確かめる');
    await expect(setting(page)).toBeChecked();
    await fits(page);
    await shoot(page, `${String(width)}-3-on`);
    await page.getByLabel('5 分たったら').click();
    await fits(page);
    await shoot(page, `${String(width)}-4-longer`);
    await page.reload();
    await expect(heading(page, LOCKED)).toBeVisible();
    await fits(page);
    await shoot(page, `${String(width)}-5-locked`);
    await press(page, '復旧キーで開く');
    await fits(page);
    await shoot(page, `${String(width)}-6-recovery-key`);
  });
}
