// パスキーの画面を壊しにいく側のテスト: 狭い幅、キーボードだけ、オフライン、二度押し、秘密の残り方
import { expect, type Locator, type Page, test } from '@playwright/test';
import { readEmailCode } from './support/email.ts';
import {
  ENTRY,
  enterByEmail,
  heading,
  HOME,
  noteRecoveryKey,
  PASSKEY,
  press,
  signOut,
  unlockWithRecoveryKey,
} from './support/identity.ts';

async function addAuthenticator(page: Page, { prf = true }: { prf?: boolean } = {}) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      ctap2Version: 'ctap2_1',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      hasPrf: prf,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
}

async function toSetup(page: Page, email: string) {
  await page.goto('/');
  const code = await enterByEmail(page, email);
  const recoveryKey = await noteRecoveryKey(page);
  await press(page, '登録する');
  await expect(heading(page, PASSKEY)).toBeVisible();
  return { code, recoveryKey };
}

async function becomeNewDevice(page: Page) {
  await page.context().clearCookies();
  await page.goto('/icon.svg');
  await page.evaluate(async () => {
    await new Promise((resolve, reject) => {
      const request = indexedDB.deleteDatabase('torisetsu');
      request.onsuccess = resolve;
      request.onerror = reject;
      request.onblocked = reject;
    });
  });
  await page.goto('/');
  await expect(heading(page, ENTRY)).toBeVisible();
}

async function openSecurity(page: Page) {
  await page.getByRole('link', { name: '設定' }).click();
  await page.getByRole('link', { name: /ログインと鍵/ }).click();
}

const fits = async (page: Page) => {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(0);
};

test.describe('幅 320', () => {
  test.use({ viewport: { width: 320, height: 568 } });

  test('パスキーの画面は、横にはみ出さない', async ({ page }) => {
    await addAuthenticator(page);
    const email = 'e2e-37@example.com';
    const { code } = await toSetup(page, email);
    await fits(page);
    await press(page, 'パスキーを作る');
    await expect(heading(page, HOME)).toBeVisible();
    await openSecurity(page);
    await expect(page.getByText(/月.+日に追加$/)).toBeVisible();
    await fits(page);
    await press(page, 'パスキーを足す');
    await expect(heading(page, '先に、鍵を')).toBeVisible();
    await fits(page);

    await becomeNewDevice(page);
    await fits(page);
    await enterByEmail(page, email, code);
    await expect(heading(page, 'この端末で中身を開く')).toBeVisible();
    await fits(page);
  });

  test('ログインだけに使えるパスキーの画面も、横にはみ出さない', async ({ page }) => {
    await addAuthenticator(page, { prf: false });
    await toSetup(page, 'e2e-38@example.com');
    await press(page, 'パスキーを作る');
    await expect(heading(page, 'このパスキーはログインだけに使えます')).toBeVisible();
    await fits(page);
  });
});

/** Tab だけで移って、Enter で押す */
async function byKeyboard(page: Page, target: Locator) {
  await expect(target).toBeVisible();
  for (let index = 0; index < 30; index += 1) {
    await page.keyboard.press('Tab');
    if (await target.evaluate((element) => element === document.activeElement)) {
      await page.keyboard.press('Enter');
      return;
    }
  }
  throw new Error('Tab で届かない');
}

test('キーボードだけで、作る・ログインする・鍵を開くができる', async ({ page }) => {
  await addAuthenticator(page);
  const button = (name: string) => page.getByRole('button', { name });
  const email = 'e2e-39@example.com';
  const { code } = await toSetup(page, email);
  await byKeyboard(page, button('パスキーを作る'));
  await expect(heading(page, HOME)).toBeVisible();

  await signOut(page);
  await byKeyboard(page, button('パスキーでログイン'));
  await expect(heading(page, HOME)).toBeVisible();

  await becomeNewDevice(page);
  await enterByEmail(page, email, code);
  await byKeyboard(page, button('パスキーで開く'));
  await expect(heading(page, HOME)).toBeVisible();
});

test('オフラインでは認証器を呼ばず、つながれば続けられる', async ({ page }) => {
  await addAuthenticator(page);
  await page.addInitScript(() => {
    const get = navigator.credentials.get.bind(navigator.credentials);
    navigator.credentials.get = (options) => {
      sessionStorage.setItem('asked', 'get');
      return get(options);
    };
  });
  await toSetup(page, 'e2e-40@example.com');

  await page.context().setOffline(true);
  await press(page, 'パスキーを作る');
  await expect(page.getByRole('alert').or(page.locator('.problem')).first()).not.toBeEmpty();
  await expect(heading(page, PASSKEY)).toBeVisible();
  await page.context().setOffline(false);
  await press(page, 'パスキーを作る');
  await expect(heading(page, HOME)).toBeVisible();
  await signOut(page);
  // ログアウトがサーバーに届いてから、電波を切る
  await page.reload();
  await expect(heading(page, ENTRY)).toBeVisible();

  await page.context().setOffline(true);
  await press(page, 'パスキーでログイン');
  await expect(page.getByText(/つながって|オフライン|電波/).first()).toBeVisible();
  await expect(heading(page, ENTRY)).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem('asked'))).toBeNull();
  await page.context().setOffline(false);
  await press(page, 'パスキーでログイン');
  await expect(heading(page, HOME)).toBeVisible();
});

test('二度押ししても 1 回だけ足し、応答が届かなければ、もう一度で足せていたと分かる', async ({
  page,
}) => {
  await addAuthenticator(page);
  await toSetup(page, 'e2e-41@example.com');
  let posts = 0;
  await page.route('**/api/identity/passkeys', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    posts += 1;
    // サーバーには届け、応答だけを捨てる
    await route.fetch();
    return route.abort();
  });
  await page.getByRole('button', { name: 'パスキーを作る' }).dblclick();
  await expect(page.getByRole('button', { name: 'もう一度確かめる' })).toBeVisible();
  expect(posts).toBe(1);
  await press(page, 'もう一度確かめる');
  await expect(heading(page, HOME)).toBeVisible();
  expect(posts).toBe(1);
  await openSecurity(page);
  await expect(page.getByText(/月.+日に追加$/)).toHaveCount(1);
});

test('PRF の出力は、送った本文にも、端末の保存場所にも、コンソールにも残らない', async ({
  page,
}) => {
  const outputs: number[][] = [];
  await page.exposeFunction('reportPrf', (bytes: number[]) => {
    outputs.push(bytes);
  });
  await page.addInitScript(() => {
    for (const name of ['create', 'get'] as const) {
      const original = navigator.credentials[name].bind(navigator.credentials) as (
        options: unknown,
      ) => Promise<PublicKeyCredential>;
      navigator.credentials[name] = async (options?: unknown) => {
        const credential = await original(options);
        const first = credential.getClientExtensionResults().prf?.results?.first;
        if (first) {
          const bytes = new Uint8Array(first as ArrayBuffer);
          await (window as unknown as { reportPrf: (b: number[]) => Promise<void> }).reportPrf([
            ...bytes,
          ]);
        }
        return credential;
      };
    }
  });
  const seen: string[] = [];
  page.on('console', (message) => seen.push(message.text()));
  page.on('request', (request) => {
    seen.push(request.url(), request.postData() ?? '', JSON.stringify(request.headers()));
  });
  await addAuthenticator(page);
  const email = 'e2e-42@example.com';
  const { recoveryKey } = await toSetup(page, email);
  await press(page, 'パスキーを作る');
  await expect(heading(page, HOME)).toBeVisible();
  await signOut(page);
  await press(page, 'パスキーでログイン');
  await expect(heading(page, HOME)).toBeVisible();
  await becomeNewDevice(page);
  const code = await readEmailCode(email);
  await enterByEmail(page, email, code);
  await unlockWithRecoveryKey(page, recoveryKey);
  await expect(heading(page, HOME)).toBeVisible();

  seen.push(
    await page.evaluate(async () => {
      const cached = [];
      for (const name of await caches.keys()) {
        const cache = await caches.open(name);
        for (const request of await cache.keys()) {
          const response = await cache.match(request);
          cached.push(request.url, await response?.text());
        }
      }
      const stored = [localStorage, sessionStorage].map((storage) => Object.entries(storage));
      return JSON.stringify([stored, document.cookie, cached]);
    }),
  );
  expect(outputs.length).toBeGreaterThan(0);
  const everything = seen.join('\n');
  for (const bytes of outputs) {
    const buffer = Buffer.from(bytes);
    for (const form of [
      buffer.toString('base64url'),
      buffer.toString('base64').replace(/=+$/, ''),
      buffer.toString('hex'),
      bytes.join(),
    ]) {
      expect(everything.includes(form)).toBe(false);
    }
  }
});
