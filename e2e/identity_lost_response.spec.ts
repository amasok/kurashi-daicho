// 送った要求の応答だけが届かないとき。サーバーでは済んでいる。
import { type BrowserContext, expect, test } from '@playwright/test';
import {
  ENTRY,
  enterByEmail,
  heading,
  HOME,
  noteRecoveryKey,
  press,
  signOut,
  signUp,
  storedOnDevice,
  unlockWithRecoveryKey,
} from './support/identity.ts';

// 要求を途中で止めるので、間に Service Worker を挟まない
test.use({ serviceWorkers: 'block' });

/** サーバーには届け、応答は捨てる。Cookie も届かない。送った本文を返す */
async function loseResponses(context: BrowserContext, path: string, times: number) {
  const bodies: (string | null)[] = [];
  const accounts: unknown[] = [];
  await context.route(
    `**${path}`,
    async (route) => {
      const request = route.request();
      bodies.push(request.postData());
      const response = await fetch(request.url(), {
        method: request.method(),
        headers: await request.allHeaders(),
        body: request.postData(),
      });
      expect(response.status).toBe(200);
      accounts.push(((await response.json()) as { accountId: string }).accountId);
      await route.abort();
    },
    { times },
  );
  return { bodies, accounts };
}

test('登録の応答を捨てて送り直しても、アカウントは 1 つで、控えた復旧キーで開ける', async ({
  context,
  page,
}) => {
  const email = 'e2e-13@example.com';
  await page.goto('/');
  const code = await enterByEmail(page, email);
  const recoveryKey = await noteRecoveryKey(page);
  const lost = await loseResponses(context, '/api/registration', 2);
  await press(page, '登録する');

  await expect(heading(page, '登録できたか確かめられません')).toBeVisible();
  await expect(page.getByText('復旧キーを捨てないでください')).toBeVisible();
  await press(page, 'もう一度送る');
  await expect(page.getByRole('alert')).toContainText('つながりませんでした');
  await press(page, 'もう一度送る');
  await expect(heading(page, HOME)).toBeVisible();
  expect(lost.bodies).toHaveLength(2);
  expect(lost.bodies[1]).toBe(lost.bodies[0]);
  expect(new Set(lost.accounts).size).toBe(1);
  expect((await storedOnDevice(page)).accounts).toEqual([lost.accounts[0]]);

  await signOut(page);
  await enterByEmail(page, email, code);
  await unlockWithRecoveryKey(page, recoveryKey);
  await expect(heading(page, HOME)).toBeVisible();
  expect((await storedOnDevice(page)).accounts).toEqual([lost.accounts[0]]);
});

test('登録の応答が届かないまま閉じても、次はコードだけで開く', async ({ context, page }) => {
  const email = 'e2e-14@example.com';
  await page.goto('/');
  const code = await enterByEmail(page, email);
  await noteRecoveryKey(page);
  await loseResponses(context, '/api/registration', 1);
  await press(page, '登録する');
  await expect(heading(page, '登録できたか確かめられません')).toBeVisible();

  await page.reload();
  await expect(heading(page, ENTRY)).toBeVisible();
  await expect(page.getByText('復旧キーは捨てないでください')).toBeVisible();
  expect((await storedOnDevice(page)).slots).toEqual(['candidate']);
  await enterByEmail(page, email, code);

  await expect(heading(page, HOME)).toBeVisible();
  expect((await storedOnDevice(page)).slots).toEqual(['current']);
});

test('登録が届かないまま時間が切れても、同じ復旧キーで登録を続けられる', async ({
  context,
  page,
}) => {
  const email = 'e2e-15@example.com';
  await page.goto('/');
  const code = await enterByEmail(page, email);
  const recoveryKey = await noteRecoveryKey(page);
  await context.clearCookies();
  await press(page, '登録する');
  await expect(page.getByText('時間が切れました')).toBeVisible();

  await enterByEmail(page, email, code);
  expect(await noteRecoveryKey(page)).toBe(recoveryKey);
  await press(page, '登録する');
  await expect(heading(page, HOME)).toBeVisible();
});

test('「開く」の応答が届かなくても、次はコードだけで開く', async ({ context, page }) => {
  const email = 'e2e-16@example.com';
  const { recoveryKey, code } = await signUp(page, email);
  await signOut(page);
  const second = await enterByEmail(page, email, code);
  await loseResponses(context, '/api/identity/unlock/auth-key', 1);
  await unlockWithRecoveryKey(page, recoveryKey);
  await expect(page.getByRole('alert')).toContainText('つながりませんでした');
  await page.getByRole('button', { name: '開く', exact: true }).click();
  await expect(page.getByText('前の操作が済んだかどうかを')).toBeVisible();

  await enterByEmail(page, email, second);

  await expect(heading(page, HOME)).toBeVisible();
  expect((await storedOnDevice(page)).slots).toEqual(['current']);
});

test('「外された」とはっきり返ったときだけ、端末の鍵を消す', async ({ context, page }) => {
  await signUp(page, 'e2e-17@example.com');
  const before = await storedOnDevice(page);
  await context.clearCookies();

  for (const [status, json] of [
    [500, { error: 'internal_error' }],
    [403, { error: 'proof_rejected' }],
    [200, { status: 'unknown' }],
    [200, { status: 'active' }],
  ] as const) {
    await context.route('**/device-status', (route) => route.fulfill({ status, json }));
    await page.reload();
    await expect(page.getByText('ログインが切れています')).toBeVisible();
    expect(await storedOnDevice(page)).toEqual(before);
    await context.unroute('**/device-status');
  }

  await context.route('**/device-status', (route) =>
    route.fulfill({ json: { status: 'removed' } }),
  );
  await page.reload();
  await expect(page.getByText('この端末は、ほかの端末から外されました')).toBeVisible();
  expect((await storedOnDevice(page)).slots).toEqual([]);
});
