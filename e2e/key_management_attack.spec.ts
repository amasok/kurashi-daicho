// 鍵の管理の画面を壊しにいく: キーボードだけの操作、二度押し、オフライン
import { expect, type Locator, type Page, test } from '@playwright/test';
import { heading, openSecurity, signUp } from './support/identity.ts';

/** Tab だけで目的の要素まで移る */
async function tabTo(page: Page, target: Locator) {
  await expect(target).toBeVisible();
  for (let count = 0; count < 40; count += 1) {
    await page.keyboard.press('Tab');
    if (await target.evaluate((element) => element === document.activeElement)) return;
  }
  throw new Error('Tab で届かない');
}

/** 書き込みの要求を数え、`release` を呼ぶまで止める */
async function holdPosts(page: Page, path: string) {
  const { promise, resolve } = Promise.withResolvers<undefined>();
  const posts: string[] = [];
  await page.route(`**${path}`, async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    posts.push(route.request().url());
    await promise;
    await route.continue();
  });
  return {
    posts,
    release: () => {
      resolve(undefined);
    },
  };
}

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

async function openWithKey(page: Page, recoveryKey: string) {
  await button(page, '復旧キーで開く').click();
  await page.getByLabel('復旧キー', { exact: true }).fill(recoveryKey);
  await button(page, '開く').click();
}

async function readNewKey(page: Page): Promise<string> {
  await expect(heading(page, '新しい復旧キーを控えてください')).toBeVisible();
  return (await page.locator('.recovery-key').innerText()).replace(/\s+/g, ' ').trim();
}

test('キーボードだけで作り直せ、続けて Enter を押しても 1 回しか送らない', async ({ page }) => {
  const { recoveryKey } = await signUp(page, 'e2e-56@example.com');
  await openSecurity(page);
  // つながっていると分かるまでは、押しても始まらない
  await expect(button(page, '復旧キーを作り直す')).toHaveAttribute('aria-disabled', 'false');
  await tabTo(page, button(page, '復旧キーを作り直す'));
  await page.keyboard.press('Enter');
  await tabTo(page, button(page, '復旧キーで開く'));
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('復旧キー', { exact: true })).toBeVisible();
  await page.getByLabel('復旧キー', { exact: true }).focus();
  await page.keyboard.type(recoveryKey);
  // 復旧キーは複数行の欄なので、Tab で「開く」まで移る
  await tabTo(page, button(page, '開く'));
  await page.keyboard.press('Enter');
  const next = await readNewKey(page);
  await tabTo(page, button(page, '控えました'));
  await page.keyboard.press('Space');
  const ending = page.getByLabel('新しい復旧キーの最後の 4 文字');
  await expect(ending).toBeVisible();
  await tabTo(page, ending);
  await page.keyboard.type(next.slice(-4));

  const held = await holdPosts(page, '/api/identity/recovery-key');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await expect.poll(() => held.posts.length).toBe(1);
  await page.keyboard.press('Enter');
  // 送っている間に戻っても、結果を伝えるまで画面を替えない
  await page.getByRole('button', { name: '戻る' }).click();
  held.release();
  await expect(heading(page, '復旧キーを作り直しました')).toBeVisible();
  expect(held.posts).toHaveLength(1);
  await tabTo(page, button(page, 'わかりました'));
  await page.keyboard.press('Enter');
  await expect(heading(page, 'ログインと鍵')).toBeVisible();
});

test('ほかをすべてログアウトは、二度押ししても 1 回しか送らない', async ({ page }) => {
  const { recoveryKey } = await signUp(page, 'e2e-57@example.com');
  await openSecurity(page);
  await button(page, 'ほかの端末をすべてログアウト').click();
  await button(page, '復旧キーで開く').click();
  await page.getByLabel('復旧キー', { exact: true }).fill(recoveryKey);
  const held = await holdPosts(page, '/api/identity/sessions/end-others');
  await button(page, '開く').dblclick();
  await expect.poll(() => held.posts.length).toBe(1);
  await button(page, '開く').click({ force: true });
  held.release();
  await expect(page.getByText('ほかの端末をすべてログアウトしました')).toBeVisible();
  expect(held.posts).toHaveLength(1);
});

test('オフラインでは、鍵の変更を始められず、端末だけの設定は変えられる', async ({
  context,
  page,
}) => {
  await signUp(page, 'e2e-58@example.com');
  await openSecurity(page);
  await expect(page.getByText('に作成。')).toBeVisible();
  await context.setOffline(true);
  await expect(page.getByText('つながっているときに出ます。').first()).toBeVisible();
  for (const name of ['復旧キーを作り直す', 'ほかの端末をすべてログアウト']) {
    await expect(button(page, name)).toHaveAttribute('aria-disabled', 'true');
    await button(page, name).click({ force: true });
    await expect(heading(page, 'ログインと鍵')).toBeVisible();
  }
  const lock = page.getByLabel('使わないときは鍵を閉じる');
  await lock.check();
  await expect(lock).toBeChecked();
  await context.setOffline(false);
  await expect(button(page, '復旧キーを作り直す')).toHaveAttribute('aria-disabled', 'false');
});

test('送るときに電波が切れたら、替わっていないと伝え、戻れば同じ復旧キーで替えられる', async ({
  context,
  page,
}) => {
  const { recoveryKey } = await signUp(page, 'e2e-59@example.com');
  await openSecurity(page);
  await button(page, '復旧キーを作り直す').click();
  await openWithKey(page, recoveryKey);
  const next = await readNewKey(page);
  await button(page, '控えました').click();
  await page.getByLabel('新しい復旧キーの最後の 4 文字').fill(next.slice(-4));
  await context.setOffline(true);
  await button(page, 'この復旧キーに替える').click();
  await expect(page.getByText('つながりませんでした')).toBeVisible();
  await expect(page.getByText('まだ替わっていません')).toBeVisible();
  await context.setOffline(false);
  await button(page, 'この復旧キーに替える').click();
  await expect(heading(page, '復旧キーを作り直しました')).toBeVisible();
});
