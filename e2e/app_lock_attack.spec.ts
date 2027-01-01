// 画面のロックを壊しにいくテスト (docs/stage-2.md の「画面のロック」)。製品は架空のもの
import { type Browser, expect, type Page, test } from '@playwright/test';
import { pages } from './room/support/pdfs.ts';
import {
  addAuthenticator,
  enterByEmail,
  ENTRY,
  heading,
  HOME,
  noteRecoveryKey,
  openSecurity,
  PASSKEY,
  press,
  signOut,
  signUp,
  storedOnDevice,
  unlockWithRecoveryKey,
} from './support/identity.ts';
import { add, button, row, sent, startNew, tab } from './support/library.ts';
import { addPdf, redOf } from './support/manuals.ts';
import { draw, openNewDocument } from './support/photos.ts';

const LOCKED = '本人か確かめてください';
const SETTING = '開くときにパスキーで確かめる';
const PRODUCT = '架空の炊飯器';
const PROBLEM = '.problem';

test.beforeEach(async ({ page }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 390, height: 844 });
});

async function signUpWithPasskey(page: Page, email: string) {
  // 読み直しも、新しく開いたのと同じにする (続けて開ける控えを消す)
  await page.addInitScript(() => {
    sessionStorage.removeItem('torisetsu-app-lock-left');
  });
  await addAuthenticator(page);
  await page.goto('/');
  const code = await enterByEmail(page, email);
  const recoveryKey = await noteRecoveryKey(page);
  await press(page, '登録する');
  await expect(heading(page, PASSKEY)).toBeVisible();
  await press(page, 'パスキーを作る');
  await expect(heading(page, HOME)).toBeVisible();
  return { recoveryKey, code };
}

async function turnOn(page: Page) {
  await openSecurity(page);
  await expect(page.getByLabel(SETTING)).toBeEnabled();
  await page.getByLabel(SETTING).click();
  await press(page, 'パスキーで確かめる');
  await expect(page.getByLabel(SETTING)).toBeChecked();
}

async function addProduct(page: Page) {
  await tab(page, '一覧').click();
  await add(page, { 製品の名前: PRODUCT });
  await sent(page);
}

const turn = (page: Page, visibility: 'hidden' | 'visible') =>
  page.evaluate((state) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: state });
    document.dispatchEvent(new Event('visibilitychange'));
  }, visibility);

const locked = (page: Page) => expect(heading(page, LOCKED)).toBeVisible();
const unlock = (page: Page) => press(page, 'パスキーで開く');

async function openWithRecoveryKey(page: Page, recoveryKey: string) {
  await press(page, '復旧キーで開く');
  await page.getByLabel('復旧キー', { exact: true }).fill(recoveryKey);
  await page.getByRole('button', { name: '開く', exact: true }).click();
}

/**
 * これから後、中身が 1 度でも文書に入ったら覚える。`fromStart` は読み直しの後も、起動の初めから見る
 */
async function watchLeaks(page: Page, fromStart = true) {
  const script = (words: string[]) => {
    const seen = new Set<string>();
    Object.assign(window, { leaked: seen });
    const look = () => {
      if (document.querySelector('.home, .motion-layer')) seen.add('中身の画面');
      const text = document.documentElement.textContent;
      const values = [...document.querySelectorAll('input, textarea')].map(
        (input) => (input as HTMLInputElement).value,
      );
      for (const word of words) {
        if (text.includes(word) || values.some((value) => value.includes(word))) seen.add(word);
      }
    };
    new MutationObserver(look).observe(document, {
      subtree: true,
      childList: true,
      characterData: true,
    });
    look();
  };
  if (fromStart) await page.addInitScript(script, [PRODUCT]);
  else await page.evaluate(script, [PRODUCT]);
}

const leaked = (page: Page) =>
  page.evaluate(() => [...(window as unknown as { leaked: Set<string> }).leaked]);

async function nothingShown(page: Page) {
  await locked(page);
  expect(await leaked(page)).toEqual([]);
}

test('起動、URL、戻る・進む、通知、招待のリンク、電波なし、どこからも中身は 1 度も入らない', async ({
  page,
  context,
}) => {
  const { recoveryKey } = await signUpWithPasskey(page, 'e2e-245@example.com');
  await addProduct(page);
  const detail = new URL(page.url()).pathname;
  await turnOn(page);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await watchLeaks(page);
  for (const path of [
    '/',
    detail,
    '/money',
    '/money/dividends',
    '/settings',
    '/join#kakuu-no-himitsu',
  ]) {
    await page.goto(path);
    await nothingShown(page);
  }
  await page.goto(detail);
  await nothingShown(page);
  await page.goBack();
  await nothingShown(page);
  await page.goForward();
  await nothingShown(page);
  // 通知を押した
  await page.evaluate(() => {
    navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: 'open-deadlines' }));
    window.dispatchEvent(new Event('online'));
  });
  await nothingShown(page);
  await context.setOffline(true);
  await page.goto(detail);
  await nothingShown(page);
  const other = await context.newPage();
  await watchLeaks(other);
  await other.goto(detail);
  await nothingShown(other);
  await context.setOffline(false);
  await nothingShown(other);
  // 仮想の認証器は元のタブだけにあるので、復旧キーで開く
  await openWithRecoveryKey(other, recoveryKey);
  await expect(other.getByRole('heading', { name: PRODUCT })).toBeVisible();
  // 開いたのは、そのタブだけ
  await nothingShown(page);
});

test('bfcache から戻ると、時間で閉じる。閉じた画面の入力は残り、開いた後には残らない。前の応答は使えない', async ({
  page,
}) => {
  await page.clock.install();
  const { recoveryKey } = await signUpWithPasskey(page, 'e2e-246@example.com');
  await addProduct(page);
  await turnOn(page);
  await tab(page, '一覧').click();
  const cached = (type: 'pagehide' | 'pageshow') =>
    page.evaluate((name) => {
      window.dispatchEvent(new PageTransitionEvent(name, { persisted: true }));
    }, type);
  await cached('pagehide');
  await page.clock.fastForward(59_000);
  await cached('pageshow');
  await expect(page.locator('#root')).toHaveCSS('opacity', '1');
  await cached('pagehide');
  await watchLeaks(page, false);
  await page.clock.fastForward(61_000);
  await cached('pageshow');
  await locked(page);

  await press(page, '復旧キーで開く');
  const input = page.getByLabel('復旧キー', { exact: true });
  await input.fill(recoveryKey.slice(0, 10));
  await turn(page, 'hidden');
  await page.clock.fastForward(600_000);
  await turn(page, 'visible');
  await expect(input).toHaveValue(recoveryKey.slice(0, 10));
  await input.fill(recoveryKey);
  await page.getByRole('button', { name: '開く', exact: true }).click();
  await expect(row(page, PRODUCT)).toBeVisible();

  // 1 回目の応答を取っておき、次の確かめで、そのまま返す
  await page.evaluate(() => {
    const get = navigator.credentials.get.bind(navigator.credentials);
    let first: Credential | null = null;
    navigator.credentials.get = async (options) => (first ??= await get(options));
  });
  const lockAgain = async () => {
    await turn(page, 'hidden');
    await page.clock.fastForward(61_000);
    await turn(page, 'visible');
    await locked(page);
  };
  await lockAgain();
  await press(page, '復旧キーで開く');
  await expect(input).toHaveValue('');
  await press(page, '戻る');
  await unlock(page);
  await expect(row(page, PRODUCT)).toBeVisible();
  await lockAgain();
  await unlock(page);
  await expect(page.locator(PROBLEM)).toBeVisible();
  await locked(page);
});

test('ほかのタブでログアウトして別の人が登録しても、閉じたタブに前の人の中身は出ない', async ({
  page,
  context,
}) => {
  const { recoveryKey } = await signUpWithPasskey(page, 'e2e-247@example.com');
  await addProduct(page);
  await turnOn(page);
  await tab(page, '一覧').click();
  await page.reload();
  await locked(page);
  await watchLeaks(page, false);
  const other = await context.newPage();
  await other.goto('/');
  await openWithRecoveryKey(other, recoveryKey);
  await tab(other, '一覧').click();
  await expect(row(other, PRODUCT)).toBeVisible();
  await nothingShown(page);
  await signOut(other);
  // 守るものがなくなったので、入口になる
  await expect(heading(page, ENTRY)).toBeVisible();
  expect(await leaked(page)).toEqual([]);
  expect((await storedOnDevice(page)).flags).not.toContain('app-lock');
  await other.goto('/');
  await enterByEmail(other, 'e2e-248@example.com');
  await noteRecoveryKey(other);
  await press(other, '登録する');
  await press(other, 'あとで作る');
  await expect(heading(other, HOME)).toBeVisible();
  await page.reload();
  await expect(heading(page, HOME)).toBeVisible();
  await expect(page.getByText(PRODUCT)).toHaveCount(0);
});

test('外された端末に未送信の変更があれば、鍵の置き方が変わっても閉じたまま', async ({
  browser,
  page,
  context,
}) => {
  const email = 'e2e-249@example.com';
  const { recoveryKey, code } = await signUpWithPasskey(page, email);
  await addProduct(page);
  await turnOn(page);
  await tab(page, '一覧').click();
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await unlock(page);
  await context.setOffline(true);
  await expect(page.getByText('オフラインです')).toBeVisible();
  await row(page, PRODUCT).click();
  await startOfflineEdit(page);
  const second = await removeFromElsewhere(browser, email, code, recoveryKey);
  await page.reload();
  await locked(page);
  await watchLeaks(page, false);
  await context.setOffline(false);
  // 外されたことを知って、鍵の置き方が変わるまで待つ
  await expect.poll(() => slots(page)).not.toContain('current');
  await nothingShown(page);
  await expect.poll(async () => (await slots(page)).length).toBe(1);
  await page.reload();
  await locked(page);
  await unlock(page);
  await expect(page.getByText('ほかの端末から外されたか')).toBeVisible();
  await second.close();
});

/** 鍵の置き場所の名前だけを読む */
const slots = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<string[]>((resolve, reject) => {
        const open = indexedDB.open('torisetsu');
        open.onsuccess = () => {
          const request = open.result.transaction('devices').objectStore('devices').getAllKeys();
          request.onsuccess = () => {
            open.result.close();
            resolve(request.result.map(String));
          };
          request.onerror = () => {
            reject(new Error('IndexedDB'));
          };
        };
      }),
  );

async function startOfflineEdit(page: Page) {
  await page.getByRole('link', { name: '一覧', exact: true }).click();
  await startNew(page);
  await page.getByLabel('製品の名前', { exact: true }).fill('架空の扇風機');
  await button(page, '保存する').click();
  await expect(page.getByRole('heading', { name: '架空の扇風機', exact: true })).toBeVisible();
}

/** 別の端末から入って、ほかの端末を外す */
async function removeFromElsewhere(
  browser: Browser,
  email: string,
  code: string,
  recoveryKey: string,
): Promise<Page> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto('/');
  await enterByEmail(page, email, code);
  await unlockWithRecoveryKey(page, recoveryKey);
  await openSecurity(page);
  await page.getByRole('button', { name: /を外す$/ }).click();
  await openWithRecoveryKey(page, recoveryKey);
  await expect(page.getByText('端末を外しました')).toBeVisible();
  return page;
}

/** 画面のロックが端末に置いている、復旧キーの版 */
const heldVersion = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<number>((resolve, reject) => {
        const open = indexedDB.open('torisetsu');
        open.onsuccess = () => {
          const request = open.result.transaction('flags').objectStore('flags').get('app-lock');
          request.onsuccess = () => {
            open.result.close();
            const row = request.result as { lock: { recovery: { version: number } } };
            resolve(row.lock.recovery.version);
          };
          request.onerror = () => {
            reject(new Error('IndexedDB'));
          };
        };
      }),
  );

test('この端末で復旧キーを作り直すと、電波がなくても、新しいキーだけで開く', async ({
  page,
  context,
}) => {
  const { recoveryKey } = await signUpWithPasskey(page, 'e2e-252@example.com');
  await turnOn(page);
  await press(page, '復旧キーを作り直す');
  await openWithRecoveryKey(page, recoveryKey);
  await expect(heading(page, '新しい復旧キーを控えてください')).toBeVisible();
  const next = (await page.locator('.recovery-key').innerText()).replace(/\s+/g, ' ').trim();
  await press(page, '控えました');
  await page.getByLabel('新しい復旧キーの最後の 4 文字').fill(next.slice(-4));
  await page.getByRole('button', { name: 'この復旧キーに替える' }).click();
  await press(page, 'わかりました');
  await expect(heading(page, 'ログインと鍵')).toBeVisible();
  await expect(page.getByLabel(SETTING)).toBeChecked();
  await page.evaluate(() => navigator.serviceWorker.ready);
  // 作り直した後は、電波があるうちに、端末の包みも置き直される
  await expect.poll(() => heldVersion(page)).toBe(2);
  await context.setOffline(true);
  await page.reload();
  await openWithRecoveryKey(page, recoveryKey);
  await expect(page.locator(PROBLEM)).toBeVisible();
  await page.getByLabel('復旧キー', { exact: true }).fill(next);
  await page.getByRole('button', { name: '開く', exact: true }).click();
  await expect(heading(page, 'ログインと鍵')).toBeVisible();
  await context.setOffline(false);
});

test('使わないときに鍵を閉じる設定と一緒でも、閉じた画面を触るだけでは延びず、中身は出ない', async ({
  page,
}) => {
  await page.clock.install();
  await signUpWithPasskey(page, 'e2e-253@example.com');
  await addProduct(page);
  await turnOn(page);
  await page.getByLabel('使わないときは鍵を閉じる').check();
  await turn(page, 'hidden');
  await page.clock.fastForward('23:00:00');
  await turn(page, 'visible');
  await locked(page);
  await watchLeaks(page, false);
  await heading(page, LOCKED).click();
  await page.clock.fastForward('02:00:00');
  await expect.poll(async () => (await storedOnDevice(page)).slots).toEqual([]);
  await expect(heading(page, LOCKED)).toHaveCount(0);
  expect(await leaked(page)).toEqual([]);
  // 鍵がない間は求めない
  await page.reload();
  await expect(heading(page, LOCKED)).toHaveCount(0);
  await expect(page.getByLabel('メールアドレス').or(page.getByText('開く')).first()).toBeVisible();
});

test('写真を選ぶ間は 5 分待つ。閉じている間に選び終わっても、開くと残り、やめたら猶予はない', async ({
  page,
}) => {
  await page.clock.install();
  await signUpWithPasskey(page, 'e2e-254@example.com');
  await addProduct(page);
  const detail = new URL(page.url()).pathname;
  await turnOn(page);
  await page.getByLabel('すぐ').click();
  await expect(page.getByLabel('すぐ')).toBeChecked();
  await tab(page, '一覧').click();
  await row(page, PRODUCT).click();
  await expect(page).toHaveURL(new RegExp(detail));
  await openNewDocument(page);
  await button(page, '説明書').click();
  const photo = await draw(page, { width: 300, height: 400 });
  const choose = async () => {
    const chooser = page.waitForEvent('filechooser');
    await button(page, '写真を選ぶ').click();
    return chooser;
  };
  const chooser = await choose();
  await turn(page, 'hidden');
  await page.clock.fastForward(299_000);
  await turn(page, 'visible');
  await expect(heading(page, LOCKED)).toHaveCount(0);
  await turn(page, 'hidden');
  await page.clock.fastForward(301_000);
  await turn(page, 'visible');
  await locked(page);
  await chooser.setFiles({ name: 'kakuu.jpg', mimeType: 'image/jpeg', buffer: photo });
  await unlock(page);
  await expect(button(page, '1 ページを保存する')).toBeVisible();

  // 選ぶのをやめた
  await choose();
  await page
    .getByLabel('写真', { exact: true })
    .evaluate((input) => input.dispatchEvent(new Event('cancel', { bubbles: true })));
  await turn(page, 'hidden');
  await locked(page);
});

test('PDF を読んでいる途中で閉じても、同じページから読める', async ({ page }) => {
  await page.clock.install();
  await signUpWithPasskey(page, 'e2e-259@example.com');
  await addProduct(page);
  await addPdf(page, pages(3), { pages: 3 });
  await sent(page);
  const detail = new URL(page.url()).pathname;
  await turnOn(page);
  await tab(page, '一覧').click();
  await row(page, PRODUCT).click();
  await expect(page).toHaveURL(new RegExp(detail));
  await page.getByRole('link', { name: '説明書を開く' }).click();
  await expect.poll(() => redOf(page, '説明書 1 ページ')).toBe(20);
  await button(page, '次のページ').click();
  await expect.poll(() => redOf(page, '説明書 2 ページ')).toBe(40);
  await turn(page, 'hidden');
  await page.clock.fastForward(61_000);
  await turn(page, 'visible');
  await locked(page);
  await expect(page.locator('canvas')).toHaveCount(0);
  await unlock(page);
  await expect.poll(() => redOf(page, '説明書 2 ページ')).toBe(40);
  await button(page, '次のページ').click();
  await expect.poll(() => redOf(page, '説明書 3 ページ')).toBe(60);
});

test('知らない版の設定の行があれば、中身を出さず、行も消さない', async ({ page }) => {
  await signUp(page, 'e2e-260@example.com');
  await addProduct(page);
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.open('torisetsu');
        request.onsuccess = () => {
          const transaction = request.result.transaction('flags', 'readwrite');
          transaction.objectStore('flags').put({ format: 2 }, 'app-lock');
          transaction.oncomplete = () => {
            request.result.close();
            resolve();
          };
          transaction.onerror = () => {
            reject(new Error('IndexedDB'));
          };
        };
      }),
  );
  await watchLeaks(page);
  await page.reload();
  await expect(page.getByText('この画面が古いので')).toBeVisible();
  await press(page, 'もう一度試す');
  await expect(page.getByText('この画面が古いので')).toBeVisible();
  expect(await leaked(page)).toEqual([]);
  expect((await storedOnDevice(page)).flags).toContain('app-lock');
});
