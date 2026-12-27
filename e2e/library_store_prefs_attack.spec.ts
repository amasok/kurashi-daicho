// 画面で選んだもの (保管庫・並び) の置き場所を壊しにいく。本物の IndexedDB で確かめる。
// 画面は使わず、アプリの部品だけを空のページに読み込む。中身は架空のもの
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { build } from 'vite';
import type { LibraryStore } from '../apps/web/src/contexts/library/application/ports.ts';

const ORIGIN = 'http://parts.test';
let part = '';

test.beforeAll(async () => {
  const built = await build({
    configFile: false,
    logLevel: 'silent',
    build: {
      write: false,
      minify: false,
      lib: {
        entry: fileURLToPath(
          new URL(
            '../apps/web/src/contexts/library/infrastructure/library-store.ts',
            import.meta.url,
          ),
        ),
        formats: ['iife'],
        name: 'part',
      },
    },
  });
  const [result] = [built].flat();
  if (!result || !('output' in result)) throw new Error('組み立てられない');
  part = `${result.output[0].code};window.parts = part;`;
});

test('前の版の行を読め、後から足した保管庫があっても、選んだものを失わない', async ({ page }) => {
  await page.route(`${ORIGIN}/**`, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>parts</title>' }),
  );
  await page.goto(ORIGIN);
  await page.addScriptTag({ content: part });
  const seen = await page.evaluate(async () => {
    const store = (
      window as unknown as { parts: { libraryStore: () => LibraryStore } }
    ).parts.libraryStore();
    // DB を作り、前の版の画面が書いた行 (並びだけがある) に書き換える
    await store.admit('hanako', ['b-vault']);
    await store.admit('taro', ['c-vault']);
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('torisetsu-library');
      request.onsuccess = () => {
        resolve(request.result);
      };
      request.onerror = () => {
        reject(new Error('open'));
      };
    });
    const put = (value: object, key: string[]) =>
      new Promise<void>((resolve) => {
        const transaction = database.transaction('vaults', 'readwrite');
        transaction.objectStore('vaults').put(value, key);
        transaction.oncomplete = () => {
          resolve();
        };
      });
    await put({ format: 1, position: null, order: 'purchase' }, ['hanako', 'b-vault']);
    const old = await store.preferences('hanako');
    // 鍵の順で前に来る、空の行が増える
    await store.admit('hanako', ['a-vault', 'b-vault']);
    const added = await store.preferences('hanako');
    await store.keepPreferences('hanako', { shownVault: 'b-vault' });
    await store.keepPreferences('hanako', { lastVault: 'a-vault' });
    await store.keepPreferences('hanako', { shownVault: null });
    const kept = await store.preferences('hanako');
    // 控えを置いていない人の分は、行を作らない
    await store.keepPreferences('jiro', { order: 'purchase' });
    const others = [await store.preferences('taro'), await store.preferences('jiro')];
    // 知らない版の行は、読まず、書き換えずに断る
    await put({ format: 99, order: 'purchase', shownVault: 'x' }, ['taro', 'c-vault']);
    const refused = (work: Promise<unknown>) =>
      work.then(
        () => false,
        () => true,
      );
    const unknown = [
      await refused(store.keepPreferences('taro', { order: 'deadline' })),
      await refused(store.preferences('taro')),
    ];
    const row = await new Promise<unknown>((resolve) => {
      const request = database.transaction('vaults').objectStore('vaults').get(['taro', 'c-vault']);
      request.onsuccess = () => {
        resolve(request.result);
      };
    });
    database.close();
    return { old, added, kept, others, unknown, row };
  });
  expect(seen).toEqual({
    old: { order: 'purchase' },
    added: { order: 'purchase' },
    kept: { order: 'purchase', shownVault: null, lastVault: 'a-vault' },
    others: [{}, {}],
    unknown: [true, true],
    row: { format: 99, order: 'purchase', shownVault: 'x' },
  });
});
