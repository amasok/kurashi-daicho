import { expect, type Page, test } from '@playwright/test';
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
  storedOnDevice,
  unlockWithRecoveryKey,
} from './support/identity.ts';

/** 仮想の認証器を付ける */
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

/**
 * 次の 1 回だけ、本人が操作をやめたことにする。仮想の認証器は、本人確認に 1 度失敗すると
 * 使えなくなるので、ブラウザが返す失敗のほうを写す。
 */
function cancelNext(page: Page, method: 'create' | 'get') {
  return page.evaluate((name) => {
    navigator.credentials[name] = () => {
      Reflect.deleteProperty(navigator.credentials, name);
      return Promise.reject(new DOMException('', 'NotAllowedError'));
    };
  }, method);
}

/** 登録して、続けてパスキーを作る */
async function signUpWithPasskey(page: Page, email: string) {
  if (page.url() === 'about:blank') await page.goto('/');
  const code = await enterByEmail(page, email);
  const recoveryKey = await noteRecoveryKey(page);
  await press(page, '登録する');
  await expect(heading(page, PASSKEY)).toBeVisible();
  await press(page, 'パスキーを作る');
  return { code, recoveryKey };
}

/**
 * パスキーだけが同期された、別の端末にする。仮想の認証器は PRF の秘密を写せないので、
 * 同じページのまま、端末に置いたものと Cookie をすべて消す。
 */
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

/** 送った本文を集める */
function recordBodies(page: Page) {
  const bodies: { path: string; body: string }[] = [];
  page.on('request', (request) => {
    const body = request.postData();
    if (body) bodies.push({ path: new URL(request.url()).pathname, body });
  });
  return bodies;
}

test('登録してパスキーを作り、ログアウトした後も、別の端末でも、パスキーだけで開く', async ({
  page,
}) => {
  await addAuthenticator(page);
  const bodies = recordBodies(page);
  const email = 'e2e-31@example.com';
  await signUpWithPasskey(page, email);
  await expect(heading(page, HOME)).toBeVisible();

  await signOut(page);
  await press(page, 'パスキーでログイン');
  await expect(heading(page, HOME)).toBeVisible();
  expect((await storedOnDevice(page)).slots).toEqual(['current']);

  await becomeNewDevice(page);
  await page.getByLabel('この端末を覚える').setChecked(false);
  await press(page, 'パスキーでログイン');
  await expect(heading(page, HOME)).toBeVisible();
  expect((await storedOnDevice(page)).slots).toEqual([]);

  await page.getByRole('link', { name: '設定' }).click();
  await expect(page.getByText('パスキー 1 つ、復旧キーあり')).toBeVisible();

  const passkeyBodies = bodies.filter(({ path }) => /passkeys(\/login)?$/.test(path));
  expect(passkeyBodies).toHaveLength(3);
  for (const { body } of bodies) expect(body).not.toMatch(/prf|clientExtensionResults/i);
});

test('鍵のない端末にコードで入り、パスキーで鍵を開く。やめたら元の画面に残る', async ({ page }) => {
  await addAuthenticator(page);
  const email = 'e2e-32@example.com';
  const { code } = await signUpWithPasskey(page, email);
  await expect(heading(page, HOME)).toBeVisible();
  await becomeNewDevice(page);

  await cancelNext(page, 'get');
  await press(page, 'パスキーでログイン');
  await expect(page.getByText('パスキーを使いませんでした')).toBeVisible();
  await expect(heading(page, ENTRY)).toBeVisible();

  await enterByEmail(page, email, code);
  await expect(heading(page, 'この端末で中身を開く')).toBeVisible();
  await cancelNext(page, 'get');
  await press(page, 'パスキーで開く');
  await expect(page.getByText('パスキーを使いませんでした')).toBeVisible();
  await expect(heading(page, 'この端末で中身を開く')).toBeVisible();

  await press(page, 'パスキーで開く');
  await expect(heading(page, HOME)).toBeVisible();
});

test('PRF のないパスキーは、ログインだけに使え、鍵は復旧キーで開く', async ({ page }) => {
  await addAuthenticator(page, { prf: false });
  const { recoveryKey } = await signUpWithPasskey(page, 'e2e-33@example.com');
  await expect(heading(page, 'このパスキーはログインだけに使えます')).toBeVisible();
  await expect(page.getByText('新しい端末では、復旧キーも要ります')).toBeVisible();
  await press(page, 'わかりました');
  await expect(heading(page, HOME)).toBeVisible();

  await becomeNewDevice(page);
  await press(page, 'パスキーでログイン');
  await expect(heading(page, 'この端末で中身を開く')).toBeVisible();
  await expect(page.getByRole('button', { name: 'パスキーで開く' })).toBeHidden();
  await unlockWithRecoveryKey(page, recoveryKey);
  await expect(heading(page, HOME)).toBeVisible();
});

test('作るのをやめても先へ進め、設定から、復旧キーで鍵を開いて足せる', async ({ page }) => {
  await addAuthenticator(page);
  await page.goto('/');
  await cancelNext(page, 'create');
  const { recoveryKey } = await signUpWithPasskey(page, 'e2e-34@example.com');
  await expect(page.getByText('パスキーを使いませんでした')).toBeVisible();
  await press(page, 'あとで作る');
  await expect(heading(page, HOME)).toBeVisible();

  await page.getByRole('link', { name: '設定' }).click();
  await page.getByRole('link', { name: /ログインと鍵/ }).click();
  await expect(page.getByText('まだありません')).toBeVisible();
  await press(page, 'パスキーを足す');
  await press(page, '復旧キーで開く');
  await page.getByLabel('復旧キー', { exact: true }).fill(recoveryKey);
  await page.getByRole('button', { name: '開く', exact: true }).click();
  await expect(heading(page, PASSKEY)).toBeVisible();
  await press(page, 'パスキーを作る');

  await expect(heading(page, 'ログインと鍵')).toBeVisible();
  await expect(page.getByText(/月.+日に追加$/)).toBeVisible();

  // 同じ認証器には、もう作れない
  await press(page, 'パスキーを足す');
  await press(page, 'パスキーで開く');
  await press(page, 'パスキーを作る');
  await expect(page.getByText('もうパスキーがあります')).toBeVisible();
});

test('パスキーを足すと、メールで知らせる', async ({ page }) => {
  await addAuthenticator(page);
  const email = 'e2e-35@example.com';
  await signUpWithPasskey(page, email);
  await expect(heading(page, HOME)).toBeVisible();
  await expect
    .poll(async () => {
      const response = await fetch(`http://127.0.0.1:8791/emails?to=${encodeURIComponent(email)}`);
      return ((await response.json()) as { text: string }[]).map(({ text }) =>
        text.includes('パスキー'),
      );
    })
    .toEqual([false, true]);
  // 知らせの後でも、コードを読める
  expect(await readEmailCode(email)).toMatch(/^[0-9]{6}$/);
});

test('パスキーに対応していないブラウザでは、出さない', async ({ page }) => {
  await page.addInitScript(() => {
    Reflect.deleteProperty(window, 'PublicKeyCredential');
  });
  await page.goto('/');
  await enterByEmail(page, 'e2e-36@example.com');
  await noteRecoveryKey(page);
  await press(page, '登録する');
  await expect(heading(page, HOME)).toBeVisible();
  await signOut(page);
  await expect(page.getByRole('button', { name: 'パスキーでログイン' })).toBeHidden();
});
