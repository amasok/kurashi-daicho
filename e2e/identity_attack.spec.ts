// 登録とログインを壊しにいく側のテスト。壊れた保存場所、失敗する応答、二度押し、入力の揺れ。
import { expect, type Page, test } from '@playwright/test';
import { readEmailCode } from './support/email.ts';
import {
  enterByEmail,
  ENTRY,
  heading,
  HOME,
  noteRecoveryKey,
  press,
  signOut,
  register,
  signUp,
  skipPasskey,
  storedOnDevice,
} from './support/identity.ts';

// 応答を差し替えるので、間に Service Worker を挟まない
test.use({ serviceWorkers: 'block' });

const OUTDATED = 'この画面が古いので、端末のデータを読めません';

/** IndexedDB の中身を、画面を通さずに書き換える */
function tamper(page: Page, how: 'newer-database' | 'current-format' | 'candidate-format') {
  return page.evaluate(
    (how) =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.open('torisetsu', how === 'newer-database' ? 2 : 1);
        request.onerror = () => {
          reject(new Error('open'));
        };
        request.onsuccess = () => {
          const database = request.result;
          if (how === 'newer-database') {
            database.close();
            resolve();
            return;
          }
          const transaction = database.transaction('devices', 'readwrite');
          const devices = transaction.objectStore('devices');
          const read = devices.get('current');
          read.onsuccess = () => {
            const row = read.result as object;
            devices.put({ ...row, format: 2 }, how === 'current-format' ? 'current' : 'candidate');
          };
          transaction.oncomplete = () => {
            database.close();
            resolve();
          };
        };
      }),
    how,
  );
}

const rows = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<{ version: number; keys: string[] }>((resolve, reject) => {
        const request = indexedDB.open('torisetsu');
        request.onerror = () => {
          reject(new Error('open'));
        };
        request.onsuccess = () => {
          const database = request.result;
          const keys = database.transaction('devices').objectStore('devices').getAllKeys();
          keys.onsuccess = () => {
            database.close();
            resolve({ version: database.version, keys: keys.result.map(String) });
          };
        };
      }),
  );

for (const [how, email, slots] of [
  ['newer-database', 'e2e-19@example.com', ['current']],
  ['current-format', 'e2e-20@example.com', ['current']],
  ['candidate-format', 'e2e-21@example.com', ['candidate', 'current']],
] as const) {
  test(`端末に知らない版があれば、消さず、API も呼ばずに止まる (${how})`, async ({
    context,
    page,
  }) => {
    await signUp(page, email);
    // 登録したばかりの画面が裏で送る要求を数えないように、アプリを閉じてから書き換える
    await page.goto('/icon.svg');
    await tamper(page, how);
    // セッションが切れていても、401 の側に進んで消したりしない
    await context.clearCookies();
    let calls = 0;
    page.on('request', (request) => {
      if (request.url().includes('/api/identity')) calls += 1;
    });
    await page.goto('/');

    await expect(page.getByText(OUTDATED)).toBeVisible();
    await press(page, 'もう一度試す');
    await expect(page.getByText(OUTDATED)).toBeVisible();
    expect(calls).toBe(0);
    expect((await rows(page)).keys).toEqual(slots);
  });
}

test('5xx・429・HTML が返っても、鍵を消さずに中身を見せる', async ({ context, page }) => {
  await signUp(page, 'e2e-22@example.com');
  const before = await storedOnDevice(page);
  const answers = [
    { status: 500, contentType: 'text/html', body: '<p>error</p>' },
    { status: 503, body: '' },
    { status: 429, contentType: 'application/json', body: '{"error":"too_many_requests"}' },
    { status: 429, contentType: 'text/html', body: '<p>slow down</p>' },
    { status: 200, contentType: 'text/html', body: '<!doctype html><title>portal</title>' },
  ];
  for (const answer of answers) {
    await context.route('**/api/**', (route) => route.fulfill(answer));
    await page.reload();
    await expect(page.getByText('いまはつながりません')).toBeVisible();
    await expect(heading(page, HOME)).toBeVisible();
    expect(await storedOnDevice(page)).toEqual(before);
    await context.unroute('**/api/**');
  }
  // 401 のあと、端末の状態を聞く API だけが壊れていても同じ
  await context.clearCookies();
  for (const answer of answers) {
    await context.route('**/device-status**', (route) => route.fulfill(answer));
    await page.reload();
    await expect(page.getByText('ログインが切れています')).toBeVisible();
    expect(await storedOnDevice(page)).toEqual(before);
    await context.unroute('**/device-status**');
  }
});

test('二度押ししても 1 回だけ送り、秘密は端末のどこにも残らない', async ({ context, page }) => {
  const email = 'e2e-23@example.com';
  const logged: string[] = [];
  page.on('console', (message) => logged.push(message.text()));
  page.on('pageerror', (error) => logged.push(String(error)));
  const sent: { url: string; body: string }[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST') {
      sent.push({ url: new URL(request.url()).pathname, body: request.postData() ?? '' });
    }
  });
  await page.goto('/');
  const code = await enterByEmail(page, email);
  const recoveryKey = await noteRecoveryKey(page);
  await page.getByRole('button', { name: '登録する' }).dblclick();
  await skipPasskey(page);
  expect(sent.filter(({ url }) => url === '/api/registration')).toHaveLength(1);

  await signOut(page);
  const second = await enterByEmail(page, email, code);
  await expect(heading(page, 'この端末で中身を開く')).toBeVisible();
  await press(page, '復旧キーで開く');
  // 全角で、改行や空白を挟んで貼り付けても読む
  const wide = recoveryKey.replace(/[!-~]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0xfee0));
  await page
    .getByLabel('復旧キー', { exact: true })
    .fill(`\n ${wide.replaceAll(' ', '\u3000')} \n`);
  await page.getByRole('button', { name: '開く', exact: true }).dblclick();
  await expect(heading(page, HOME)).toBeVisible();
  const unlocks = sent.filter(({ url }) => url === '/api/identity/unlock/auth-key');
  expect(unlocks).toHaveLength(1);

  const { authKey } = JSON.parse(unlocks[0]?.body ?? '{}') as { authKey: string };
  const kept = await page.evaluate(async () => {
    const cached: string[] = [];
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      for (const request of await cache.keys()) cached.push(request.url);
    }
    return JSON.stringify([
      Object.entries(localStorage),
      Object.entries(sessionStorage),
      cached,
      location.href,
      document.title,
      document.cookie,
      history.state,
      document.documentElement.outerHTML,
    ]);
  });
  const everything =
    kept +
    (await storedOnDevice(page)).text +
    logged.join() +
    (await context.cookies()).map((c) => c.value).join();
  expect(authKey.length).toBeGreaterThan(30);
  for (const secret of [
    recoveryKey,
    recoveryKey.replaceAll(' ', ''),
    wide,
    authKey,
    code,
    second,
  ]) {
    expect(everything).not.toContain(secret);
  }
  // 復旧キーは、どの要求にも入れない
  const bodies = sent.map(({ body }) => body).join();
  for (const secret of [
    recoveryKey,
    recoveryKey.replaceAll(' ', ''),
    recoveryKey.replaceAll(' ', '-'),
  ]) {
    expect(bodies).not.toContain(secret);
  }
});

test('全角のコードと 4 文字、空白を挟んだ貼り付けを読む', async ({ page }) => {
  const email = 'e2e-24@example.com';
  await page.goto('/');
  await page.getByLabel('メールアドレス').fill(`  ${email.toUpperCase()}  `);
  await press(page, 'ログイン用のコードを送る');
  const code = await readEmailCode(email);
  const wide = (text: string) =>
    text.replace(/[!-~]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0xfee0));
  await page
    .getByLabel('6 桁のコード')
    .fill(` ${wide(code.slice(0, 3))}\u3000${wide(code.slice(3))}\n`);
  await expect(page.getByLabel('6 桁のコード')).toHaveValue(code);
  await page.getByRole('button', { name: 'ログイン', exact: true }).click();
  const recoveryKey = await noteRecoveryKey(page);
  await page.getByLabel('復旧キーの最後の 4 文字').fill(` ${wide(recoveryKey.slice(-4))} `);
  await register(page);
});

/** この端末を覚えたまま、セッションだけが切れた 2 つのタブ */
async function twoSignedOutTabs(page: Page, email: string) {
  const { code } = await signUp(page, email);
  await page.context().clearCookies();
  await page.reload();
  await expect(page.getByText('ログインが切れています')).toBeVisible();
  const other = await page.context().newPage();
  await other.goto('/settings');
  await expect(other.getByText('ログインが切れています').first()).toBeVisible();
  return { code, other };
}

test('つながらないまま何度も確かめ直してもログアウトは 1 度で、後のログインを消さない', async ({
  context,
  page,
}) => {
  const email = 'e2e-26@example.com';
  const { code, other } = await twoSignedOutTabs(page, email);
  let logouts = 0;
  context.on('response', (response) => {
    if (response.url().endsWith('/logout') && response.ok()) logouts += 1;
  });
  await context.route('**/api/**', (route) => route.abort());
  // 失敗を待たずに通信を戻すと、このログアウトがそのまま届いて、応答を数えられないことがある
  const failed = context.waitForEvent('requestfailed', (request) =>
    request.url().endsWith('/logout'),
  );
  await signOut(other);
  await failed;
  await expect(heading(page, HOME)).toBeHidden();
  await context.unroute('**/api/**');

  await Promise.all(
    [page, other].map((tab) =>
      tab.evaluate(() => {
        for (let i = 0; i < 5; i++) window.dispatchEvent(new Event('online'));
      }),
    ),
  );
  await expect(other.getByText('ログアウトしました')).toBeVisible();
  await expect.poll(async () => (await storedOnDevice(page)).flags).toEqual([]);
  // 応答の知らせは、端末の印が消えるより遅れて届くことがある。増えすぎは、下でもう一度見る
  await expect.poll(() => logouts).toBe(1);
  await enterByEmail(page, email, code);
  await expect(heading(page, 'この端末で中身を開く')).toBeVisible();
  expect(logouts).toBe(1);
});

test('ほかのタブが「覚えない」で別のアカウントを登録したら、前の人の中身を出し続けない', async ({
  context,
  page,
}) => {
  await signUp(page, 'e2e-27@example.com');
  await context.clearCookies();
  await page.reload();
  const other = await context.newPage();
  await other.goto('/');
  await press(other, 'ログイン');
  await enterByEmail(other, 'e2e-28@example.com');
  await noteRecoveryKey(other, { remember: false });
  await register(other);
  // 前の人のタブは、前の人の中身を出し続けない
  await expect(heading(page, 'この端末で中身を開く')).toBeVisible();
  await expect.poll(async () => (await storedOnDevice(other)).slots).toEqual([]);
});

test('端末に置けない・壊れた DB では、登録せずに止まる', async ({ page }) => {
  await page.goto('/');
  // 版は同じで、保存場所がない DB にする
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const request = indexedDB.deleteDatabase('torisetsu');
        request.onsuccess = () => {
          const create = indexedDB.open('torisetsu', 1);
          create.onsuccess = () => {
            create.result.close();
            resolve();
          };
        };
      }),
  );
  await page.reload();
  await expect(page.getByText('この端末に置いた鍵を読めません')).toBeVisible();
  await expect(page.getByRole('textbox')).toHaveCount(0);
});

test('日本語入力で全角のまま打っても、コードの数字が重ならない', async ({ context, page }) => {
  await page.goto('/');
  await page.getByLabel('メールアドレス').fill('e2e-25@example.com');
  await press(page, 'ログイン用のコードを送る');
  const input = page.getByLabel('6 桁のコード');
  await input.focus();
  const ime = await context.newCDPSession(page);
  for (const text of ['１', '１２', '１２３']) {
    await ime.send('Input.imeSetComposition', {
      text,
      selectionStart: text.length,
      selectionEnd: text.length,
    });
  }
  await ime.send('Input.insertText', { text: '１２３' });
  await expect(input).toHaveValue('123');
});

test('「開く」の途中で、ほかのタブがログアウトしたら開かない', async ({ context, page }) => {
  const email = 'e2e-29@example.com';
  const { code, other } = await twoSignedOutTabs(page, email);
  await press(page, 'ログイン');
  const { promise: held, resolve: release } = Promise.withResolvers<undefined>();
  let arrived = false;
  await page.route('**/unlock/device', async (route) => {
    arrived = true;
    await held;
    await route.continue();
  });
  await enterByEmail(page, email, code);
  await expect.poll(() => arrived).toBe(true);
  const revoked = context.waitForEvent('response', (response) =>
    response.url().endsWith('/logout'),
  );
  await signOut(other);
  release(undefined);
  await revoked;

  await expect.poll(async () => (await storedOnDevice(other)).flags).toEqual([]);
  // ログアウトしたので、このタブにも中身を出さない
  await expect(heading(page, ENTRY)).toBeVisible();
});
