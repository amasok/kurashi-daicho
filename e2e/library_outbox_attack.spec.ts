// 送信待ちを、本物の IndexedDB と画面で壊しにいく。製品は架空のもの
import { expect, type Page, test } from '@playwright/test';
import {
  enterByEmail,
  fits,
  heading,
  HOME,
  signUp,
  unlockWithRecoveryKey,
} from './support/identity.ts';
import {
  add,
  button,
  enter,
  exportedJson,
  fill,
  heldOnDevice,
  pressReady,
  row,
  secondDevice,
  sent,
  tab,
  title,
} from './support/library.ts';

test.beforeEach(() => {
  // 登録と鍵の計算を、何度か挟む
  test.setTimeout(90_000);
});

const WRITES = '**/api/library/vaults/*/products/*';

/** 送る要求だけが届かない */
const blockWrites = (page: Page) =>
  page
    .context()
    .route(WRITES, (route) =>
      route.request().method() === 'PUT' ? route.abort() : route.continue(),
    );

async function edit(page: Page, fields: Record<string, string>): Promise<void> {
  await pressReady(page, '編集');
  await fill(page, fields);
  await pressReady(page, '保存する');
  await expect(button(page, '編集')).toBeVisible();
}

/** outbox の行を、そのまま読むか足す */
function outbox(page: Page, added?: { key: string[]; row: unknown }) {
  return page.evaluate(async (added) => {
    const done = <T>(request: IDBRequest<T>) =>
      new Promise<T>((resolve, reject) => {
        request.onsuccess = () => {
          resolve(request.result);
        };
        request.onerror = () => {
          reject(new Error('IndexedDB'));
        };
      });
    const database = await done(indexedDB.open('torisetsu-library'));
    const vaults = database.transaction('vaults').objectStore('vaults');
    const vault = (await done(vaults.getAllKeys()))[0] as string[];
    if (added) {
      const store = database.transaction('outbox', 'readwrite').objectStore('outbox');
      await done(store.put(added.row, [...vault, ...added.key]));
    }
    const rows = await done(database.transaction('outbox').objectStore('outbox').getAll());
    database.close();
    return (rows as { format: number }[]).map(({ format }) => format).sort();
  }, added);
}

test('送信待ちを書けなければ、入力を残して伝え、前の送信待ちも控えも変えない', async ({ page }) => {
  await signUp(page, 'e2e-89@example.com');
  await add(page, { 製品の名前: '炊飯器' });
  await tab(page, '一覧').click();
  await row(page, '炊飯器').click();
  await blockWrites(page);
  await edit(page, { 型番: 'RC-55K' });
  await expect.poll(async () => (await heldOnDevice(page)).unsent).toBe(1);
  const before = await heldOnDevice(page);

  // 容量の上限で、送信待ちだけが書けない。同じトランザクションの、ほかの書き込みも残らない
  await page.evaluate(() => {
    const put = Reflect.get<IDBObjectStore, 'put'>(IDBObjectStore.prototype, 'put');
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'outbox') throw new DOMException('full', 'QuotaExceededError');
      return Reflect.apply(put, this, args);
    };
    Object.assign(window, {
      restorePut: () => {
        IDBObjectStore.prototype.put = put;
      },
    });
  });
  await pressReady(page, '編集');
  await fill(page, { メーカー: 'ミナト電機' });
  await pressReady(page, '保存する');
  await expect(page.getByRole('alert').filter({ hasText: /保存/ }).first()).toBeVisible();
  await expect(page.getByLabel('メーカー', { exact: true })).toHaveValue('ミナト電機');
  expect(await heldOnDevice(page)).toEqual(before);

  await page.evaluate(() => {
    (window as unknown as { restorePut: () => void }).restorePut();
  });
  await pressReady(page, '保存する');
  await expect(button(page, '編集')).toBeVisible();
  await page.context().unrouteAll({ behavior: 'ignoreErrors' });
  await page.reload();
  await sent(page);
  await expect(page.getByText('ミナト電機').last()).toBeVisible();
  await expect(page.getByText('RC-55K').last()).toBeVisible();
});

test('知らない形の送信待ちは、使っても、ログアウトしても消さない', async ({ page }) => {
  await signUp(page, 'e2e-90@example.com');
  await add(page, { 製品の名前: '炊飯器' });
  await outbox(page, { key: [crypto.randomUUID()], row: { format: 2, pending: {} } });
  await page.reload();
  // 端末の控えは使えないが、サーバーから受け取って見られる
  await tab(page, '一覧').click();
  await expect(row(page, '炊飯器')).toBeVisible();
  await row(page, '炊飯器').click();
  await edit(page, { 型番: 'RC-55K' });
  await sent(page);
  expect(await outbox(page)).toEqual([2]);
  await tab(page, '設定').click();
  await pressReady(page, 'ログアウト');
  await expect(page.getByLabel('メールアドレス')).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('メールアドレス')).toBeVisible();
  const rows = await page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        const request = indexedDB.open('torisetsu-library');
        request.onsuccess = () => {
          const count = request.result.transaction('outbox').objectStore('outbox').count();
          count.onsuccess = () => {
            resolve(count.result);
            request.result.close();
          };
        };
      }),
  );
  expect(rows).toBe(1);
});

test('HTML や長い文字列は、文字のまま出して書き出し、横にはみ出さない', async ({
  browser,
  page,
}) => {
  const email = 'e2e-91@example.com';
  const { recoveryKey, code } = await signUp(page, email);
  await add(page, { 製品の名前: '炊飯器' });
  const phone = await browser.newContext();
  const other = await secondDevice(phone, email, code, recoveryKey);
  await row(other, '炊飯器').click();

  const hostile = '<img src=x onerror="window.pwned=1">';
  const long = 'W'.repeat(100);
  await page.setViewportSize({ width: 320, height: 700 });
  await blockWrites(page);
  await edit(page, { 製品の名前: long, メーカー: hostile, 型番: long });
  await edit(other, { 製品の名前: hostile, 型番: 'M'.repeat(100) });
  await sent(other);
  await fits(page);

  // 送る要求が届くようになると、版が進んでいると分かる
  await page.context().unrouteAll({ behavior: 'ignoreErrors' });
  await page.reload();
  await expect(page.getByText('確かめてほしい変更が 1 件あります')).toBeVisible();
  await page.getByRole('link', { name: '見る', exact: true }).click();
  await expect(title(page, 'まだ送っていない変更')).toBeVisible();
  await fits(page);
  await page.locator('.items a').click();
  await expect(page.getByRole('radio', { name: new RegExp(long) })).toBeVisible();
  await expect(page.getByRole('radio', { name: /onerror/ })).toBeVisible();
  await fits(page);
  await page.getByRole('button', { name: 'これを残す' }).click();
  await expect(page.getByRole('radio', { name: /MMMM/ })).toBeVisible();
  await fits(page);

  await page.goto('/');
  await tab(page, '設定').click();
  await pressReady(page, 'ログアウト');
  const file = JSON.parse(await exportedJson(page)) as {
    products: { name: string; maker: string }[];
  };
  expect(file.products).toMatchObject([{ name: long, maker: hostile }]);
  await fits(page);
  expect(await page.evaluate(() => 'pwned' in window)).toBe(false);
  await phone.close();
});

test('版 1 の DB を開いたままのタブがあれば、閉じるのを待ってから引き上げる', async ({ page }) => {
  await signUp(page, 'e2e-92@example.com');
  await add(page, { 製品の名前: '炊飯器' });
  await page.evaluate(() => navigator.serviceWorker.ready);
  const old = await page.context().newPage();
  await old.goto('/icon.svg');
  await page.goto('/icon.svg');
  // 版 1 の DB を、開いたままにする
  await old.evaluate(async () => {
    const done = <T>(request: IDBRequest<T>) =>
      new Promise<T>((resolve, reject) => {
        request.onsuccess = () => {
          resolve(request.result);
        };
        request.onerror = () => {
          reject(new Error('IndexedDB'));
        };
      });
    await done(indexedDB.deleteDatabase('torisetsu-library'));
    const request = indexedDB.open('torisetsu-library', 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('vaults');
      request.result.createObjectStore('products');
    };
    Object.assign(window, { held: await done(request) });
  });
  await page.goto('/');
  // 引き上げを待つ間は、中身を出さない
  await expect(tab(page, '設定')).toBeVisible();
  await expect(heading(page, HOME).or(row(page, '炊飯器'))).toHaveCount(0);
  await old.evaluate(() => {
    (window as unknown as { held: IDBDatabase }).held.close();
  });
  await tab(page, '一覧').click();
  await expect(row(page, '炊飯器')).toBeVisible();
  await expect.poll(async () => (await heldOnDevice(page)).products).toBe(1);
});

test('違うアカウントの確かめは、読み直しても別のタブでも残り、選ぶまで消さない', async ({
  page,
}) => {
  await signUp(page, 'e2e-93@example.com');
  await add(page, { 製品の名前: '花子の炊飯器' });
  await tab(page, '一覧').click();
  await row(page, '花子の炊飯器').click();
  await blockWrites(page);
  await edit(page, { 型番: 'RC-55K' });
  await page.context().clearCookies();
  await page.reload();
  await button(page, 'ログイン').click();
  const code = await enterByEmail(page, 'e2e-94@example.com');
  const asked = 'まだ送っていない変更が1 件あります';
  await expect(heading(page, asked)).toBeVisible();
  // 読み直すと、前の人の画面に戻る (ログインは切れている)。送信待ちは残り、もう一度進むと、また聞く
  await page.reload();
  await tab(page, '一覧').click();
  await expect(row(page, '花子の炊飯器 RC-55K')).toBeVisible();
  expect((await heldOnDevice(page)).unsent).toBe(1);
  const second = await page.context().newPage();
  await second.goto('/');
  await button(second, 'ログイン').click();
  await enterByEmail(second, 'e2e-94@example.com', code);
  await expect(heading(second, asked)).toBeVisible();
  // 捨てるかを聞かれた所で、読み直す
  await pressReady(second, '捨てて続ける');
  await second.reload();
  await tab(second, '一覧').click();
  await expect(row(second, '花子の炊飯器 RC-55K')).toBeVisible();
  expect((await heldOnDevice(second)).unsent).toBe(1);
});

test('ログアウトの確かめの途中で読み直しても、送信待ちは残る', async ({ page }) => {
  const { recoveryKey, code } = await signUp(page, 'e2e-95@example.com');
  await add(page, { 製品の名前: '炊飯器' });
  await tab(page, '一覧').click();
  await row(page, '炊飯器').click();
  await blockWrites(page);
  await edit(page, { 型番: 'RC-55K' });
  await tab(page, '設定').click();
  await pressReady(page, 'ログアウト');
  await pressReady(page, '送ってからログアウト');
  await page.reload();
  await expect(button(page, 'ログアウト')).toBeVisible();
  expect((await heldOnDevice(page)).unsent).toBe(1);
  // 鍵だけを失っても (ログインの切れた後に開き直す)、続きから送る
  await page.context().clearCookies();
  await page.context().unrouteAll({ behavior: 'ignoreErrors' });
  await page.reload();
  await button(page, 'ログイン').click();
  await enterByEmail(page, 'e2e-95@example.com', code);
  const unlock = heading(page, 'この端末で中身を開く');
  await expect(unlock.or(tab(page, '一覧'))).toBeVisible();
  if (await unlock.isVisible()) await unlockWithRecoveryKey(page, recoveryKey);
  await tab(page, '一覧').click();
  await expect(row(page, '炊飯器 RC-55K')).toBeVisible();
  await sent(page);
});

test('書き出した後に別のタブで直した分を、黙って消さない', async ({ page }) => {
  await signUp(page, 'e2e-96@example.com');
  await add(page, { 製品の名前: '炊飯器' });
  await tab(page, '一覧').click();
  await row(page, '炊飯器').click();
  await blockWrites(page);
  await edit(page, { 型番: 'RC-55K' });
  await tab(page, '設定').click();
  await pressReady(page, 'ログアウト');
  expect(await exportedJson(page)).toContain('RC-55K');
  await expect(button(page, '書き出したので、ログアウト')).toBeVisible();

  const second = await page.context().newPage();
  await second.goto('/');
  await tab(second, '一覧').click();
  await row(second, '炊飯器 RC-55K').click();
  await edit(second, { 型番: 'RC-99' });
  await expect(button(page, '変更を捨ててログアウト')).toBeVisible();
  await expect(button(page, '書き出したので、ログアウト')).toHaveCount(0);
  expect((await heldOnDevice(page)).unsent).toBe(1);
});

test('覚えないタブの送信待ちは、別のタブで覚える形でログインし直しても残る', async ({ page }) => {
  const email = 'e2e-97@example.com';
  const { recoveryKey, code } = await signUp(page, email, { remember: false });
  await blockWrites(page);
  await enter(page, { 製品の名前: '炊飯器' });
  await tab(page, '一覧').click();
  await page.context().clearCookies();
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page.getByText('残すには、別のタブでログインしてください')).toBeVisible();
  const second = await page.context().newPage();
  await second.goto('/');
  await enterByEmail(second, email, code);
  await unlockWithRecoveryKey(second, recoveryKey);
  await expect(page.getByText('ログインが切れています')).toHaveCount(0);
  await expect.poll(async () => (await heldOnDevice(page)).unsent).toBe(1);
  await expect(row(page, '炊飯器')).toBeVisible();
  await page.context().unrouteAll({ behavior: 'ignoreErrors' });
  await page.reload();
  await expect(row(page, '炊飯器')).toBeVisible();
  await sent(page);
});
