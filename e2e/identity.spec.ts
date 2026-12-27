import { expect, test } from '@playwright/test';
import { readEmailCode } from './support/email.ts';
import { look } from './support/household.ts';
import {
  ENTRY,
  enterByEmail,
  heading,
  HOME,
  noteRecoveryKey,
  press,
  PASSKEY,
  readyForOffline,
  register,
  signOut,
  signUp,
  storedOnDevice,
  unlockWithRecoveryKey,
} from './support/identity.ts';

const NOTHING = { slots: [], accounts: [], devices: [], keys: [], flags: [], text: '[]' };

test('登録してログアウトし、復旧キーでログインする', async ({ context, page }) => {
  const email = 'e2e-1@example.com';
  const { recoveryKey, code } = await signUp(page, email);
  expect(recoveryKey).toMatch(/^(?:[0-9A-Y]{4} ){7}[0-9A-Y]{4}$/);
  // 画面のコードからは、Cookie が見えない
  expect(await page.evaluate(() => document.cookie)).toBe('');
  expect((await context.cookies()).map(({ name }) => name)).toEqual(['__Host-torisetsu-session']);

  await page.getByRole('link', { name: '設定' }).click();
  await expect(page.getByText(email)).toBeVisible();
  await expect(page.getByText('覚えています')).toBeVisible();
  await press(page, 'ログアウト');

  await expect(page.getByText('この端末の鍵は消しました')).toBeVisible();
  await expect.poll(() => storedOnDevice(page)).toEqual(NOTHING);
  expect(await context.cookies()).toEqual([]);

  await enterByEmail(page, email, code);
  // 区切りと大文字小文字は問わない
  await unlockWithRecoveryKey(page, recoveryKey.toLowerCase().replaceAll(' ', '-'));
  await expect(heading(page, HOME)).toBeVisible();
  await page.reload();
  await expect(heading(page, HOME)).toBeVisible();
  await expect(page.getByText('ログインが切れています')).toBeHidden();
});

test('覚えた端末では、セッションが切れても、コードだけで開く。鍵は取り出せない', async ({
  context,
  page,
}) => {
  const email = 'e2e-2@example.com';
  const { recoveryKey, code } = await signUp(page, email);
  const before = await storedOnDevice(page);
  expect(before.slots).toEqual(['current']);
  expect(before.keys).toEqual([
    { extractable: false, algorithm: 'ECDSA', usages: ['sign'] },
    { extractable: false, algorithm: 'HKDF', usages: ['deriveKey'] },
  ]);

  await context.clearCookies();
  await page.reload();

  // 401 では鍵を消さず、あるものは見せる
  await expect(page.getByText('ログインが切れています')).toBeVisible();
  await expect(heading(page, HOME)).toBeVisible();
  expect(await storedOnDevice(page)).toEqual(before);

  await page.getByRole('button', { name: 'ログイン', exact: true }).click();
  await enterByEmail(page, email, code);
  await expect(heading(page, HOME)).toBeVisible();
  await expect(page.getByText('ログインが切れています')).toBeHidden();
  expect(await storedOnDevice(page)).toEqual(before);

  // 復旧キーとコードは、どこにも残っていない
  const kept = await page.evaluate(() =>
    JSON.stringify([
      Object.entries(localStorage),
      Object.entries(sessionStorage),
      location.href,
      document.title,
      document.documentElement.outerHTML,
      history.state,
    ]),
  );
  for (const secret of [
    recoveryKey,
    recoveryKey.replaceAll(' ', ''),
    recoveryKey.slice(-4),
    code,
  ]) {
    expect(kept + before.text).not.toContain(secret);
  }
});

test('覚えない端末には、鍵を残さない。開き直すと、復旧キーが要る', async ({ page }) => {
  const email = 'e2e-3@example.com';
  const { recoveryKey } = await signUp(page, email, { remember: false });
  expect(await storedOnDevice(page)).toEqual(NOTHING);
  await page.getByRole('link', { name: '設定' }).click();
  await expect(page.getByText('覚えていません')).toBeVisible();

  await page.reload();
  await expect(heading(page, 'この端末で中身を開く')).toBeVisible();
  await expect(page.getByLabel('この端末を覚える')).toBeHidden();
  await press(page, '復旧キーで開く');
  await page.getByLabel('復旧キー', { exact: true }).fill(recoveryKey);
  await page.getByRole('button', { name: '開く', exact: true }).click();
  await expect(page.getByText('覚えていません')).toBeVisible();
  expect(await storedOnDevice(page)).toEqual(NOTHING);
});

test('復旧キーのコピーと保存、最後の 4 文字の確かめ', async ({ context, page }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/');
  await enterByEmail(page, 'e2e-4@example.com');
  await expect(heading(page, '復旧キーを控えてください')).toBeVisible();
  const text = (await page.locator('.recovery-key').innerText()).replace(/\s+/g, ' ').trim();
  const formatted = text.replaceAll(' ', '-');

  await expect(page.getByText('復旧キーをクリップボードから消してください')).toBeVisible();
  await look(page, '00-recovery-key');
  await press(page, 'コピー');
  await expect(page.getByText('コピーしました')).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(formatted);

  const downloading = page.waitForEvent('download');
  await press(page, 'ファイルに保存');
  const download = await downloading;
  expect(download.suggestedFilename()).toBe('torisetsu-recovery-key.txt');
  const chunks: Buffer[] = [];
  for await (const chunk of await download.createReadStream()) chunks.push(chunk as Buffer);
  expect(Buffer.concat(chunks).toString()).toContain(formatted);

  await press(page, '控えました');
  await page.getByLabel('復旧キーの最後の 4 文字').fill('0000');
  await press(page, '登録する');
  await expect(page.getByText('控えた復旧キーと合いません')).toBeVisible();
  await press(page, '復旧キーをもう一度見る');
  await expect(page.locator('.recovery-key')).toContainText(text.slice(0, 4));
  await press(page, '控えました');
  // 似た文字と小文字も読む
  await page.getByLabel('復旧キーの最後の 4 文字').fill(text.slice(-4).toLowerCase());
  await register(page);
});

test('違うコードと、送り直し', async ({ page }) => {
  const email = 'e2e-5@example.com';
  await page.clock.install();
  await page.goto('/');
  await page.getByLabel('メールアドレス').fill('まちがい');
  await press(page, 'ログイン用のコードを送る');
  await expect(page.getByText('メールアドレスの形を確かめてください')).toBeVisible();

  await page.getByLabel('メールアドレス').fill(email);
  await press(page, 'ログイン用のコードを送る');
  const resend = page.getByRole('button', { name: /コードを送り直す/ });
  await expect(resend).toHaveAttribute('aria-disabled', 'true');
  let requests = 0;
  page.on('request', (request) => {
    if (request.url().endsWith('/email-codes')) requests += 1;
  });
  await resend.click({ force: true });
  // 入口に戻って同じアドレスを入れても、続けては送らない
  await press(page, '戻る');
  await page.getByLabel('メールアドレス').fill(email.toUpperCase());
  await press(page, 'ログイン用のコードを送る');
  await expect(heading(page, 'メールのコードを')).toBeVisible();
  expect(requests).toBe(0);

  const first = await readEmailCode(email);
  await page.clock.fastForward(61_000);
  await resend.click();
  await expect(page.getByText('送り直しました')).toBeVisible();
  expect(requests).toBe(1);
  const second = await readEmailCode(email, first);
  await page.getByLabel('6 桁のコード').fill(first);
  await page.getByRole('button', { name: 'ログイン', exact: true }).click();
  await expect(page.getByText('コードが違うか、もう使えなくなっています')).toBeVisible();
  await page.getByLabel('6 桁のコード').fill(second);
  await page.getByRole('button', { name: 'ログイン', exact: true }).click();
  await expect(heading(page, '復旧キーを控えてください')).toBeVisible();
});

test('違うアカウントでログインすると、前の人の鍵を消してから始める', async ({ context, page }) => {
  const other = 'e2e-6@example.com';
  const first = await signUp(page, other);
  await signOut(page);
  await signUp(page, 'e2e-7@example.com');
  const before = await storedOnDevice(page);
  await context.clearCookies();
  await page.reload();
  await page.getByRole('button', { name: 'ログイン', exact: true }).click();
  await enterByEmail(page, other, first.code);

  // 開くまでは消さない
  await expect(page.getByText('別のアカウントの鍵が残っています')).toBeVisible();
  expect(await storedOnDevice(page)).toEqual(before);

  await unlockWithRecoveryKey(page, first.recoveryKey);
  await expect(heading(page, HOME)).toBeVisible();
  const after = await storedOnDevice(page);
  expect(after.slots).toEqual(['current']);
  expect(after.accounts).not.toEqual(before.accounts);
});

test('覚えない端末として違うアカウントで開いても、前の人の鍵を消す', async ({ context, page }) => {
  await signUp(page, 'e2e-8@example.com');
  await context.clearCookies();
  await page.reload();
  await page.getByRole('button', { name: 'ログイン', exact: true }).click();
  await enterByEmail(page, 'e2e-9@example.com');
  await noteRecoveryKey(page, { remember: false });
  await expect(page.getByText('別のアカウントの鍵が残っています')).toBeVisible();
  await register(page);
  expect(await storedOnDevice(page)).toEqual(NOTHING);
});

test('ほかのタブのログアウトは、開いているタブにも伝わる', async ({ context, page }) => {
  await signUp(page, 'e2e-10@example.com');
  const other = await context.newPage();
  await other.goto('/');
  await expect(heading(other, HOME)).toBeVisible();

  await signOut(page);

  await expect(heading(other, ENTRY)).toBeVisible();
});

test.describe('電波がないとき', () => {
  test('覚えた端末なら、起動して中身まで進む', async ({ context, page }) => {
    await signUp(page, 'e2e-11@example.com');
    await readyForOffline(page);

    await context.setOffline(true);
    await page.reload();
    await expect(heading(page, HOME)).toBeVisible();
    await expect(page.getByText('オフラインです')).toBeVisible();

    await context.setOffline(false);
    await expect(page.getByText('オフラインです')).toBeHidden();
  });

  test('ログアウトすると、鍵をすぐに消し、つながったときにサーバーに伝える', async ({
    context,
    page,
  }) => {
    const email = 'e2e-12@example.com';
    const { recoveryKey, code } = await signUp(page, email);
    await readyForOffline(page);
    const [session] = await context.cookies();

    await context.setOffline(true);
    await signOut(page);
    await expect(page.getByText('つながったときに送ります')).toBeVisible();
    expect(await storedOnDevice(page)).toEqual({ ...NOTHING, flags: ['logout-pending'] });
    // 閉じて開き直しても、鍵は戻らない
    await page.reload();
    await expect(page.getByText('オフラインです')).toBeVisible();
    await expect(heading(page, HOME)).toBeHidden();

    await context.setOffline(false);
    await expect(heading(page, ENTRY)).toBeVisible();
    await expect.poll(() => storedOnDevice(page)).toEqual(NOTHING);
    // 前のセッションは、サーバーでも使えない
    if (!session) throw new Error('Cookie がない');
    await context.addCookies([session]);
    expect(await page.evaluate(async () => (await fetch('/api/identity/session')).status)).toBe(
      401,
    );

    await enterByEmail(page, email, code);
    await unlockWithRecoveryKey(page, recoveryKey);
    await expect(heading(page, HOME)).toBeVisible();
  });
});

test('ログインの機能が切のときは、「準備中」だけを出す', async ({ context, page }) => {
  await context.route('**/api/**', (route) =>
    route.fulfill({ status: 404, json: { error: 'not_found' } }),
  );
  await page.goto('/');
  await expect(page.getByText('準備中')).toBeVisible();
  await expect(page.getByRole('button')).toHaveCount(0);
  await expect(page.getByRole('textbox')).toHaveCount(0);
});

test('幅 320 でも、キーボードだけで登録とログアウトができる', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  const { keyboard } = page;
  /** 横にはみ出さず、画面が替わったら見出しに移っている */
  const arrived = async (name: string) => {
    await expect(heading(page, name)).toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  };
  const tabTo = async (role: 'button' | 'textbox' | 'link', name: string) => {
    const target = page.getByRole(role, { name, exact: true });
    for (let count = 0; count < 12; count++) {
      if (await target.evaluate((element) => element === document.activeElement)) return;
      await keyboard.press('Tab');
    }
    await expect(target).toBeFocused();
  };

  await page.goto('/');
  await arrived(ENTRY);
  await tabTo('textbox', 'メールアドレス');
  await keyboard.type('e2e-18@example.com');
  await keyboard.press('Enter');
  await arrived('メールのコードを入れてください');
  const code = page.getByLabel('6 桁のコード');
  await expect(code).toHaveAttribute('autocomplete', 'one-time-code');
  await tabTo('textbox', '6 桁のコード');
  await keyboard.type('12');
  await keyboard.press('Enter');
  await expect(page.getByRole('alert')).toHaveText('6 桁の数字を入れてください。');
  await expect(code).toHaveAccessibleDescription('6 桁の数字を入れてください。');
  await code.fill(await readEmailCode('e2e-18@example.com'));
  await keyboard.press('Enter');
  await arrived('復旧キーを控えてください');
  const ending = (await page.locator('.recovery-key').innerText()).trim().slice(-4);
  await tabTo('button', '控えました');
  await keyboard.press('Enter');
  await arrived('最後の 4 文字を入れてください');
  await tabTo('textbox', '復旧キーの最後の 4 文字');
  await keyboard.type(ending);
  await keyboard.press('Enter');
  await arrived(PASSKEY);
  await tabTo('button', 'あとで作る');
  await keyboard.press('Enter');
  await arrived('くらし台帳');
  await tabTo('link', '設定');
  await keyboard.press('Enter');
  await arrived('設定');
  await page.goBack();
  await arrived('くらし台帳');
  await page.goForward();
  await tabTo('button', 'ログアウト');
  await keyboard.press('Enter');
  await arrived(ENTRY);
});
