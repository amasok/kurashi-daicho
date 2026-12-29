// 起動の画面のほかの入り口でも、待ち続ける場合にすることが出るか。
import { expect, type Page, test } from '@playwright/test';
import { readEmailCode } from './support/email.ts';
import { heading } from './support/identity.ts';

const late = (page: Page) => page.getByText('時間がかかっています');
const retry = (page: Page) => page.getByRole('button', { name: 'もう一度試す' });

test('つながらない画面の「もう一度試す」が順番待ちで止まったら、読み直せる', async ({
  page,
  context,
}) => {
  await page.route('**/api/**', (route) => route.abort());
  await page.clock.install();
  await page.goto('/');
  await expect(retry(page)).toBeVisible();

  const holder = await context.newPage();
  await holder.goto('/api/health');
  await holder.evaluate(
    () =>
      new Promise<void>((held) => {
        void navigator.locks.request('torisetsu-identity', () => {
          held();
          return new Promise(() => undefined);
        });
      }),
  );
  await retry(page).click();
  await expect(retry(page)).toHaveAttribute('aria-disabled', 'true');
  // 続けて押しても、何も起きない
  await retry(page).click({ force: true });
  await page.clock.fastForward(10_000);
  await expect(late(page)).toBeVisible();
  await expect(retry(page)).toHaveAttribute('aria-disabled', 'false');
  await Promise.all([page.waitForEvent('load'), retry(page).click()]);
  await expect(late(page)).toBeHidden();
});

test('端末に残った変更の確かめが返らなくても、することを見せ、時間切れの後は次の画面に進む', async ({
  page,
}) => {
  await page.clock.install();
  await page.addInitScript(() => {
    const open = Reflect.get(IDBFactory.prototype, 'open') as (
      this: IDBFactory,
      ...args: [string, (number | undefined)?]
    ) => IDBOpenDBRequest;
    IDBFactory.prototype.open = function (...args) {
      const isStuck = document.documentElement.dataset['stuck'] === 'yes';
      if (!isStuck || args[0] !== 'torisetsu-library') return open.apply(this, args);
      document.documentElement.dataset['opening'] = 'yes';
      return new EventTarget() as IDBOpenDBRequest;
    };
  });
  await page.goto('/');
  await expect(page.getByLabel('メールアドレス')).toBeVisible();
  const email = 'e2e-251@example.com';
  await page.getByLabel('メールアドレス').fill(email);
  await page.getByRole('button', { name: 'ログイン用のコードを送る' }).click();
  await page.getByLabel('6 桁のコード').fill(await readEmailCode(email));
  await page.evaluate(() => {
    document.documentElement.dataset['stuck'] = 'yes';
  });
  await page.getByRole('button', { name: 'ログイン', exact: true }).click();
  await expect(page.locator('html[data-opening]')).toBeAttached();
  await page.clock.fastForward(10_000);
  await expect(late(page)).toBeVisible();
  await expect(retry(page)).toBeVisible();

  await page.clock.fastForward(5_000);
  await expect(heading(page, '復旧キーを控えてください')).toBeVisible();
  await expect(late(page)).toBeHidden();
});
