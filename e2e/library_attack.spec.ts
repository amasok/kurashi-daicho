// 端末の控え (IndexedDB) が使えない・書けない・知らない形のときを、壊しにいく。製品は架空のもの
import { expect, type Page, test } from '@playwright/test';
import { signOut, signUp } from './support/identity.ts';
import { sent } from './support/library.ts';

const SLOW = 60_000;
const WARNING = 'この端末に書き込めません';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const row = (page: Page, name: string) => page.getByRole('link', { name });
const title = (page: Page, name: string) => page.getByRole('heading', { name, exact: true });

async function add(page: Page, name: string): Promise<void> {
  await expect(button(page, '登録')).toHaveAttribute('aria-disabled', 'false');
  await button(page, '登録').click();
  await page.getByRole('button', { name: /^製品/ }).click();
  await page.getByLabel('製品の名前', { exact: true }).fill(name);
  await expect(button(page, '保存する')).toHaveAttribute('aria-disabled', 'false');
  await button(page, '保存する').click();
  await expect(title(page, name)).toBeVisible();
}

const toList = (page: Page) => page.getByRole('link', { name: '一覧', exact: true }).click();

/** 控えの行の形の版を替える。`format` を渡さなければ、読むだけ */
function formats(page: Page, store: 'vaults' | 'products', format?: number): Promise<number[]> {
  return page.evaluate(
    async ([name, next]) => {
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
      const objects = database.transaction(name, 'readwrite').objectStore(name);
      const keys = await done(objects.getAllKeys());
      const found: number[] = [];
      for (const key of keys) {
        const value = (await done(objects.get(key))) as { format: number };
        if (next !== null) await done(objects.put({ ...value, format: next }, key));
        found.push(next ?? value.format);
      }
      database.close();
      return found;
    },
    [store, format ?? null] as const,
  );
}

for (const [store, email] of [
  ['vaults', 'e2e-71@example.com'],
  ['products', 'e2e-72@example.com'],
] as const) {
  test(`知らない形の行 (${store}) は消さず、書き替えずに、動き続ける`, async ({ page }) => {
    test.setTimeout(SLOW);
    await signUp(page, email);
    await add(page, '炊飯器');
    await toList(page);
    await expect.poll(async () => (await formats(page, 'products')).length).toBe(1);
    await formats(page, store, 99);

    await page.reload();
    await expect(row(page, '炊飯器')).toBeVisible();
    await expect(page.getByText(WARNING)).toBeVisible();
    await add(page, '掃除機');
    await toList(page);
    await expect(row(page, '掃除機')).toBeVisible();
    expect(await formats(page, store)).toContain(99);
    // 送り終わる前に押すと、先に確かめが出る
    await sent(page);
    // ログアウトでは、知らない形でも消える
    await signOut(page);
    await expect.poll(() => formats(page, store)).toEqual([]);
  });
}

test('控えの DB が開けなくても、登録して見られる', async ({ page }) => {
  await page.addInitScript(() => {
    const open = indexedDB.open.bind(indexedDB);
    indexedDB.open = (name, version) => {
      if (name === 'torisetsu-library') throw new DOMException('blocked', 'SecurityError');
      return open(name, version);
    };
  });
  await signUp(page, 'e2e-73@example.com');
  await add(page, '炊飯器');
  await toList(page);
  await expect(row(page, '炊飯器')).toBeVisible();
  await expect(page.getByText(WARNING)).toBeVisible();
  await page.reload();
  await expect(row(page, '炊飯器')).toBeVisible();
});

test('製品を控えに書けなくても、登録して見られ、そのことを伝える', async ({ page }) => {
  await page.addInitScript(() => {
    const put: IDBObjectStore['put'] = Reflect.get(IDBObjectStore.prototype, 'put');
    IDBObjectStore.prototype.put = function (this: IDBObjectStore, value, key) {
      if (this.transaction.db.name === 'torisetsu-library' && this.name === 'products') {
        throw new DOMException('full', 'QuotaExceededError');
      }
      return put.call(this, value, key);
    };
  });
  await signUp(page, 'e2e-74@example.com');
  await add(page, '炊飯器');
  await toList(page);
  await expect(row(page, '炊飯器')).toBeVisible();
  await expect(page.getByText(WARNING)).toBeVisible();
});

test('新しい版の画面が作った控えの DB は、版も中身も変えずに使わない', async ({ page }) => {
  await signUp(page, 'e2e-75@example.com');
  await page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const request = indexedDB.open('torisetsu-library', 5);
        request.onsuccess = () => {
          request.result.close();
          resolve(null);
        };
        request.onerror = reject;
      }),
  );
  await page.reload();
  await add(page, '炊飯器');
  await toList(page);
  await expect(row(page, '炊飯器')).toBeVisible();
  await expect(page.getByText(WARNING)).toBeVisible();
  const versions = await page.evaluate(async () => indexedDB.databases());
  expect(versions).toContainEqual({ name: 'torisetsu-library', version: 5 });
});

test('記録の画面を描けなくても、アプリは消えず、戻ってほかの記録を開ける', async ({ page }) => {
  test.setTimeout(SLOW);
  await page.setViewportSize({ width: 390, height: 844 });
  await signUp(page, 'e2e-240@example.com');
  await toList(page);
  await add(page, '架空のポット');
  await button(page, '戻る').click();
  await add(page, '架空の炊飯器');
  await expect(title(page, '架空の炊飯器')).toBeVisible();
  await button(page, '戻る').click();
  await sent(page);

  // 記録の画面だけが使う部品を、描く途中で例外を出すようにする
  await page.evaluate(() => {
    const original = Object.getOwnPropertyDescriptor(Array.prototype, 'filter');
    if (!original) throw new Error('filter がない');
    Object.assign(window, { original });
    const filter = original.value as (...args: unknown[]) => unknown;
    Object.defineProperty(Array.prototype, 'filter', {
      ...original,
      value(this: unknown[], ...args: unknown[]) {
        if (location.pathname.startsWith('/products/') && this.includes(undefined)) {
          throw new RangeError('架空の失敗');
        }
        return filter.apply(this, args);
      },
    });
  });
  await row(page, '架空のポット').click();
  await expect(title(page, 'この記録を開けませんでした')).toBeVisible();
  await page.evaluate(() => {
    const { original } = window as unknown as { original: PropertyDescriptor };
    Object.defineProperty(Array.prototype, 'filter', original);
  });
  await button(page, '戻る').click();
  await row(page, '架空の炊飯器').click();
  await expect(title(page, '架空の炊飯器')).toBeVisible();
  await button(page, '戻る').click();
  await row(page, '架空のポット').click();
  await expect(title(page, '架空のポット')).toBeVisible();
});
