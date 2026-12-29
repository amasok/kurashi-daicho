import { type BrowserContext, expect, type Page, test } from '@playwright/test';
import {
  enterByEmail,
  heading,
  HOME,
  noteRecoveryKey,
  PASSKEY,
  press,
  signUp,
} from './support/identity.ts';

const SHOTS = process.env['SHOTS'];
const IDENTITY_LOCK = 'torisetsu-identity';

/** 裏で止まった画面の代わりに、順番を取ったまま返さない。閉じると放す */
async function holdTurn(context: BrowserContext): Promise<Page> {
  const holder = await context.newPage();
  // 画面を動かさず、同じオリジンのページだけを置く
  await holder.goto('/api/health');
  await holder.evaluate(
    (name) =>
      new Promise<void>((held) => {
        void navigator.locks.request(name, () => {
          held();
          return new Promise(() => undefined);
        });
      }),
    IDENTITY_LOCK,
  );
  return holder;
}

const opening = (page: Page) => page.getByText('開いています');
const late = (page: Page) => page.getByText('時間がかかっています');
const retry = (page: Page) => page.getByRole('button', { name: 'もう一度試す' });

test('ほかの画面が順番を返さなくても、することを見せ、順番が来たら続きへ進む', async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signUp(page, 'e2e-255@example.com');
  const holder = await holdTurn(context);
  await page.clock.install();
  await page.reload();
  await expect(opening(page)).toBeVisible();
  await page.clock.fastForward(9_000);
  await expect(late(page)).toBeHidden();
  await page.clock.fastForward(1_000);
  await expect(late(page)).toBeVisible();
  await expect(page.getByText('すべてのアプリを閉じてから')).toBeVisible();
  await expect(page.getByText('データは消さないでください')).toBeVisible();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/stuck-start.png` });

  // 読み直しても、まだ順番は来ない
  await Promise.all([page.waitForEvent('load'), retry(page).click()]);
  await expect(opening(page)).toBeVisible();
  await expect(late(page)).toBeHidden();
  await page.clock.fastForward(10_000);
  await expect(late(page)).toBeVisible();

  await holder.close();
  await expect(heading(page, HOME)).toBeVisible();
  await expect(late(page)).toBeHidden();
});

test('端末の DB が答えなくても、することを見せ、答えが来たら続きへ進む', async ({ page }) => {
  await signUp(page, 'e2e-256@example.com');
  await page.clock.install();
  await page.addInitScript(() => {
    const { promise: answered, resolve } = Promise.withResolvers<undefined>();
    Object.assign(window, { answerDatabase: resolve });

    const open = Reflect.get(IDBFactory.prototype, 'open') as (
      this: IDBFactory,
      ...args: [string, (number | undefined)?]
    ) => IDBOpenDBRequest;
    IDBFactory.prototype.open = function (...args) {
      const request = open.apply(this, args);
      Object.defineProperty(request, 'onsuccess', {
        set(listener: (event: Event) => void) {
          request.addEventListener('success', (event) => {
            void answered.then(() => {
              listener.call(request, event);
            });
          });
        },
      });
      return request;
    };
  });
  await page.reload();
  await expect(opening(page)).toBeVisible();
  await page.clock.fastForward(10_000);
  await expect(late(page)).toBeVisible();
  await page.evaluate(() => {
    (window as unknown as { answerDatabase: () => void }).answerDatabase();
  });
  await expect(heading(page, HOME)).toBeVisible();
});

test('認証器が返らなくても、順番を持たずに待ち、「あとで」で進める', async ({ page, context }) => {
  await page.addInitScript(() => {
    navigator.credentials.create = () => {
      document.documentElement.dataset['asked'] = 'yes';
      return new Promise(() => undefined);
    };
  });
  await page.goto('/');
  await enterByEmail(page, 'e2e-257@example.com');
  await noteRecoveryKey(page);
  await press(page, '登録する');
  await expect(heading(page, PASSKEY)).toBeVisible();
  await press(page, 'パスキーを作る');
  await expect(page.locator('html[data-asked]')).toBeAttached();
  await expect(page.getByText('進まないときは')).toBeVisible();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/stuck-passkey.png` });

  // 待っている間も、ほかの画面は開ける
  const other = await context.newPage();
  await other.goto('/');
  await expect(heading(other, HOME)).toBeVisible();

  await press(page, 'あとで作る');
  await expect(heading(page, HOME)).toBeVisible();
  await page.reload();
  await expect(heading(page, HOME)).toBeVisible();
});

test('製品の控えの DB が開かなくても、パスキーの画面とほかの画面を、止め続けない', async ({
  page,
  context,
}) => {
  await page.clock.install();
  await page.addInitScript(() => {
    navigator.credentials.create = () => {
      document.documentElement.dataset['asked'] = 'yes';
      return new Promise(() => undefined);
    };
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
  await enterByEmail(page, 'e2e-258@example.com');
  await noteRecoveryKey(page);
  await page.evaluate(() => {
    document.documentElement.dataset['stuck'] = 'yes';
  });
  await press(page, '登録する');
  await expect(heading(page, PASSKEY)).toBeVisible();
  // 控えの片付けが、順番を持ったまま、DB が開くのを待っている
  await expect(page.locator('html[data-opening]')).toBeAttached();
  await press(page, 'パスキーを作る');
  const other = await context.newPage();
  await other.goto('/');
  await expect(opening(other)).toBeVisible();
  await expect(page.locator('html[data-asked]')).not.toBeAttached();

  await page.clock.fastForward(15_000);
  await expect(page.locator('html[data-asked]')).toBeAttached();
  await expect(heading(other, HOME)).toBeVisible();
});
