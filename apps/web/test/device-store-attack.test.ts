// 同じ端末の鍵の DB に、いくつもの操作が重なるとき。後の操作が、前の操作の書いたものを失わないこと。
// 鍵は本物で、人は架空のもの
import { generateDeviceKeyPair } from '@torisetsu/crypto';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { RememberedDevice } from '../src/contexts/identity/application/ports.ts';
import {
  deviceStore,
  pushViewStore,
} from '../src/contexts/identity/infrastructure/device-store.ts';
import { blankView } from '../src/contexts/reminder/application/ports.ts';
import { FakeIndexedDb } from './support/indexed-db.ts';

let hanako: RememberedDevice;
let db: FakeIndexedDb;

beforeAll(async () => {
  const { privateKey } = await generateDeviceKeyPair();
  hanako = { accountId: 'hanako', deviceId: 'device-1', privateKey, vaults: [] };
});
beforeEach(() => {
  db = new FakeIndexedDb();
  vi.stubGlobal('indexedDB', db.globals.indexedDB);
  vi.stubGlobal('IDBKeyRange', db.globals.IDBKeyRange);
  db.seed('torisetsu', 1, {
    devices: [['current', { format: 1, device: hanako }]],
    flags: [],
  });
});
afterEach(() => {
  expect(db.opened).toBe(0);
  vi.unstubAllGlobals();
});

it('重ねて書き換えても、どれも残る', async () => {
  const store = pushViewStore();
  const add = () =>
    store.update('hanako', (found) => {
      const view = found ?? blankView('hanako');
      return { ...view, count: ((view as { count?: number }).count ?? 0) + 1 };
    });
  await Promise.all([add(), add(), add()]);
  expect(await store.load('hanako')).toMatchObject({ count: 3 });
});

it('ログアウトと重ねて置こうとした新しい鍵は、残らない', async () => {
  const store = deviceStore();
  const [, saved] = await Promise.allSettled([store.signOut(), store.saveCandidate(hanako)]);
  expect(saved).toMatchObject({ status: 'rejected', reason: { code: 'storage' } });
  expect(db.rows('torisetsu', 'devices')).toEqual([]);
});
