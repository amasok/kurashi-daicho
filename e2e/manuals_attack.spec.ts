// 端末の控えの DB を、本物の IndexedDB で確かめる。版 3 からの引き継ぎと、「端末に置く」を選んだ分の片付け。
// アプリの画面は開かず、置き場所のコードだけをブラウザで動かす。中身は架空のもの
import { expect, type Page, test } from '@playwright/test';
import { build, type Rolldown } from 'vite';
import type { LibraryStore } from '../apps/web/src/contexts/library/application/ports.ts';

declare const torisetsu: { libraryStore: () => LibraryStore };

let code = '';

test.beforeAll(async () => {
  const built = await build({
    configFile: false,
    logLevel: 'error',
    build: {
      write: false,
      lib: {
        entry: 'apps/web/src/contexts/library/infrastructure/library-store.ts',
        formats: ['iife'],
        name: 'torisetsu',
      },
    },
  });
  const [bundle] = built as Rolldown.RolldownOutput[];
  code = bundle?.output[0].code ?? '';
});

/** 同じ origin の、アプリが動かない所を開く */
async function load(page: Page): Promise<void> {
  await page.goto('/api/health');
  await page.evaluate(`${code};globalThis.torisetsu = torisetsu;`);
}

test('版 3 の DB の送信待ちとファイルを失わずに、版 4 にする。版 3 の画面は開けなくなる', async ({
  page,
}) => {
  await load(page);
  const found = await page.evaluate(async () => {
    const done = <T>(request: IDBRequest<T>) =>
      new Promise<T>((resolve, reject) => {
        request.onsuccess = () => {
          resolve(request.result);
        };
        request.onerror = () => {
          reject(new Error(request.error?.name));
        };
      });
    const request = indexedDB.open('torisetsu-library', 3);
    request.onupgradeneeded = () => {
      for (const name of ['vaults', 'products', 'outbox', 'files', 'chunks']) {
        request.result.createObjectStore(name);
      }
    };
    const old = await done(request);
    const transaction = old.transaction(['vaults', 'outbox', 'files', 'chunks'], 'readwrite');
    transaction.objectStore('vaults').put({ format: 1, position: null }, ['a', 'v']);
    const pending = { revision: 'r1', files: [{ id: 'f', bytes: 3 }] };
    transaction.objectStore('outbox').put({ format: 1, pending }, ['a', 'v', 'p']);
    const file = { bytes: 3, createdAt: 1, openedAt: null };
    transaction.objectStore('files').put({ format: 1, file }, ['a', 'v', 'f']);
    const chunk = new Uint8Array([1, 2, 3]);
    transaction.objectStore('chunks').put({ format: 1, chunk }, ['a', 'v', 'f', 0]);
    await new Promise((resolve) => (transaction.oncomplete = resolve));
    // 版 3 の画面と同じく、使い終わったら閉じる
    old.close();

    const store = torisetsu.libraryStore();
    const place = { accountId: 'a', vaultId: 'v' };
    const unsent = await store.unsent();
    const kept = await store.chunk(place, 'f', 0);
    await store.place(place, 'p', ['f']);
    const reopened = await done(indexedDB.open('torisetsu-library', 3)).then(
      () => 'opened',
      (error: unknown) => (error as Error).message,
    );
    return {
      revisions: unsent.map(({ pending: { revision } }) => revision),
      chunk: kept && [...kept],
      placed: [...(await store.onDevice(place)).placed],
      reopened,
    };
  });
  expect(found).toEqual({
    revisions: ['r1'],
    chunk: [1, 2, 3],
    placed: [['p', ['f']]],
    reopened: 'VersionError',
  });
});

test('片付けと空き作りは、「端末に置く」を選んだ分を、数えず、消さない。ほかの人と保管庫の分は守らない', async ({
  page,
}) => {
  await load(page);
  const found = await page.evaluate(async () => {
    const store = torisetsu.libraryStore();
    const place = { accountId: 'a', vaultId: 'v' };
    const elsewhere = { accountId: 'b', vaultId: 'v' };
    await store.admit('a', ['v']);
    await store.admit('b', ['v']);
    const keep = (at: typeof place, id: string, openedAt: number | null) =>
      store.keepChunk(at, { id, openedAt, now: openedAt ?? 0 }, 0, new Uint8Array(100));
    await keep(place, 'placed', 1);
    await keep(place, 'old', 2);
    await keep(place, 'new', 3);
    await keep(place, 'unsent', null);
    // 同じ ID でも、ほかの人の分は守らない
    await keep(elsewhere, 'placed', 4);
    await store.place(place, 'p', ['placed']);
    const ids = async (at: typeof place) => [...(await store.onDevice(at)).files.keys()].sort();

    await store.trimFiles(200);
    const trimmed = [await ids(place), await ids(elsewhere)];
    // 空きは 50 バイトしかないと答える
    navigator.storage.estimate = () => Promise.resolve({ quota: 1000, usage: 950 });
    const roomForSmall = await store.makeRoom(120);
    const afterSmall = [await ids(place), await ids(elsewhere)];
    const roomForLarge = await store.makeRoom(1000);
    const afterLarge = [await ids(place), await ids(elsewhere)];
    return { trimmed, roomForSmall, afterSmall, roomForLarge, afterLarge };
  });
  expect(found).toEqual({
    trimmed: [['new', 'placed', 'unsent'], ['placed']],
    roomForSmall: true,
    afterSmall: [['placed', 'unsent'], ['placed']],
    roomForLarge: false,
    // 足りないと分かっているときは、消さない
    afterLarge: [['placed', 'unsent'], ['placed']],
  });
});
