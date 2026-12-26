// 作り直しの画面を壊しにいくテスト。キーボードだけの操作、電波がないとき、二度押し、320px 幅
import { expect, type Locator, type Page, test } from '@playwright/test';
import { ageReset } from './support/days.ts';
import {
  enterByEmail,
  fits,
  heading,
  HOME,
  PASSKEY,
  signUp,
  storedOnDevice,
} from './support/identity.ts';

/** Tab で移り、Enter で押す。届かなければ失敗する */
async function activate(page: Page, target: Locator) {
  await expect(target).toBeVisible();
  for (let step = 0; step < 30; step += 1) {
    if (await target.evaluate((element) => element === document.activeElement)) {
      await page.keyboard.press('Enter');
      return;
    }
    await page.keyboard.press('Tab');
  }
  throw new Error('Tab で届かない');
}

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

test('キーボードだけで申し込み、二度押しと電波切れを越えて作り直せる', async ({
  browser,
  page,
}) => {
  const email = 'e2e-63@example.com';
  const { code } = await signUp(page, email);
  const [accountId = ''] = (await storedOnDevice(page)).accounts;
  await page.goto('about:blank');

  const context = await browser.newContext({ viewport: { width: 320, height: 568 } });
  const other = await context.newPage();
  await other.goto('/');
  await enterByEmail(other, email, code);
  await activate(other, button(other, 'どちらもなくしたとき'));
  const request = button(other, '作り直しを申し込む');

  await expect(request).toBeVisible();
  await context.setOffline(true);
  await activate(other, request);
  await expect(other.getByRole('alert')).toBeVisible();
  await expect(request).toBeVisible();
  await fits(other);
  await context.setOffline(false);

  let posts = 0;
  other.on('request', (sent) => {
    if (sent.method() === 'POST' && sent.url().endsWith('/api/identity/reset')) posts += 1;
  });
  await activate(other, request);
  await other.keyboard.press('Enter');
  await expect(heading(other, '申し込みました')).toBeVisible();
  await fits(other);
  expect(posts).toBe(1);

  await ageReset(other, accountId, 7);
  await other.reload();
  await activate(other, button(other, 'どちらもなくしたとき'));
  await activate(other, button(other, '作り直しを始める'));
  await expect(heading(other, '新しい復旧キーを控えてください')).toBeVisible();
  const key = (await other.locator('.recovery-key').innerText()).replace(/\s+/g, ' ').trim();
  await fits(other);
  await activate(other, button(other, '控えました'));
  await other.getByLabel('復旧キーの最後の 4 文字').focus();
  await other.keyboard.type(key.slice(-4));
  await other.keyboard.press('Enter');
  await expect(heading(other, PASSKEY)).toBeVisible();
  await activate(other, button(other, 'あとで作る'));
  await expect(heading(other, HOME)).toBeVisible();
  expect((await storedOnDevice(other)).accounts).not.toContain(accountId);
});
