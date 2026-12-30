// 端末の鍵の DB が壊れている・新しい・いっぱい・途中で閉じるとき。決まった失敗にし、置いてあるものを
// 消さないこと。通るときの流れは identity と e2e のテストが確かめる。鍵は本物で、人は架空のもの
import { generateDeviceKeyPair, generateVaultKey, importVaultKey } from '@torisetsu/crypto';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppLock } from '../src/contexts/identity/application/app-lock.ts';
import type { RememberedDevice } from '../src/contexts/identity/application/ports.ts';
import {
  appLockStore,
  deviceStore,
  pushViewStore,
} from '../src/contexts/identity/infrastructure/device-store.ts';
import { blankView } from '../src/contexts/reminder/application/ports.ts';
import type { OpenedVault } from '../src/contexts/vault/index.ts';
import { FakeIndexedDb } from './support/indexed-db.ts';

const DATABASE = 'torisetsu';
let vault: OpenedVault;
let hanako: RememberedDevice;
let taro: RememberedDevice;
let db: FakeIndexedDb;

beforeAll(async () => {
  const key = await importVaultKey(generateVaultKey());
  vault = { id: 'vault-1', keyVersion: 1, key };
  const { privateKey } = await generateDeviceKeyPair();
  hanako = { accountId: 'hanako', deviceId: 'device-1', privateKey, vaults: [vault] };
  taro = { ...hanako, accountId: 'taro', deviceId: 'device-2' };
});
beforeEach(() => {
  db = new FakeIndexedDb();
  vi.stubGlobal('indexedDB', db.globals.indexedDB);
  vi.stubGlobal('IDBKeyRange', db.globals.IDBKeyRange);
});
afterEach(() => {
  // どの終わり方でも、接続を残さない。残すと、次の版の画面が DB の形を変えられない
  expect(db.opened).toBe(0);
  vi.unstubAllGlobals();
});

type Rows = Parameters<FakeIndexedDb['seed']>[2][string];
const seed = (devices: Rows, flags: Rows = [], version = 1) => {
  db.seed(DATABASE, version, { devices, flags });
};
const kept = () => [db.rows(DATABASE, 'devices'), db.rows(DATABASE, 'flags')];
const row = (device: RememberedDevice) => ({ format: 1, device });
const lock = {
  accountId: 'hanako',
  delay: 0,
  rpId: 'example.com',
  passkeys: [],
  recovery: { version: 1, wrap: new Uint8Array(61) },
} satisfies AppLock;

/** 読んで決める操作のすべて。ログアウトなどの、中身によらずに消すものは入れない */
const careful: [string, () => Promise<unknown>][] = [
  ['load', () => deviceStore().load()],
  ['settle', () => deviceStore().settle('device-1')],
  ['saveHouseholds', () => deviceStore().saveHouseholds('device-1', [])],
  ['dropHouseholds', () => deviceStore().dropHouseholds('device-1', ['x'])],
  ['forget', () => deviceStore().forget('device-1')],
  ['leave', () => deviceStore().leave('device-1')],
  ['pushView.load', () => pushViewStore().load('hanako')],
  ['pushView.update', () => pushViewStore().update('hanako', () => blankView('hanako'))],
  ['appLock.save', () => appLockStore().save(lock)],
];

describe('読めない行', () => {
  it.each(careful)('知らない版の鍵があれば、%s は更新を促し、何も変えない', async (_, work) => {
    seed([['current', { format: 2, keys: 'new-shape' }]], [['push-view', { format: 1 }]]);
    const before = kept();
    await expect(work()).rejects.toMatchObject({ name: 'StorageError', code: 'outdated' });
    expect(kept()).toEqual(before);
  });

  it.each(careful)('壊れた鍵の行があれば、%s は失敗し、何も変えない', async (_, work) => {
    for (const broken of [{ format: 1 }, null]) {
      seed([['current', broken]]);
      await expect(work()).rejects.toMatchObject({ name: 'StorageError', code: 'storage' });
      expect(kept()).toEqual([[['current', broken]], []]);
    }
  });

  it('外された端末の鍵が知らない版でも、ないことにせず、本人の鍵も失わない', async () => {
    const newer = [['left', 'taro'], { format: 2 }] as const;
    seed([['current', row(hanako)], [...newer]]);
    await expect(deviceStore().load()).rejects.toMatchObject({ code: 'outdated' });
    expect(db.rows(DATABASE, 'devices').map(([key]) => key)).toEqual(['current', newer[0]]);
  });

  it('画面のロックの行が知らない版なら、ロックがないことにしない', async () => {
    const newer: Rows = [['app-lock', { format: 2 }]];
    seed([['current', row(hanako)]], newer);
    await expect(appLockStore().load()).rejects.toMatchObject({ code: 'outdated' });
    await expect(appLockStore().update('hanako', () => null)).rejects.toMatchObject({
      code: 'outdated',
    });
    // 鍵を消すのは止めない。読めない行は、新しい画面に任せる
    await deviceStore().forget('device-1');
    expect(kept()).toEqual([[], newer]);
  });

  it('リマインダーの様子が知らない版なら、上書きしない。ほかの人のものなら、ないものとする', async () => {
    seed([['current', row(hanako)]], [['push-view', { format: 2 }]]);
    const store = pushViewStore();
    await expect(store.load('hanako')).rejects.toMatchObject({ code: 'outdated' });
    const change = vi.fn(() => blankView('hanako'));
    await expect(store.update('hanako', change)).rejects.toMatchObject({ code: 'outdated' });
    expect(change).not.toHaveBeenCalled();
    expect(db.rows(DATABASE, 'flags')).toEqual([['push-view', { format: 2 }]]);

    seed([['current', row(hanako)]], [['push-view', { format: 1, view: blankView('taro') }]]);
    expect(await store.load('hanako')).toBeNull();
  });

  it('前の版の画面が書いた行を読み、使わなくなった項目だけを落とす', async () => {
    seed([['current', { format: 1, device: { ...hanako, household: { id: 'old' } } }]]);
    const { current, ...rest } = await deviceStore().load();
    expect(current).toEqual(hanako);
    expect(rest).toEqual({ candidate: null, left: [], logoutPending: false, idleLock: null });
  });
});

describe('DB が使えない', () => {
  it('新しい版の画面が DB の形を変えた後なら、更新を促し、中身に触らない', async () => {
    seed([['current', row(hanako)]], [], 2);
    const before = kept();
    await expect(deviceStore().load()).rejects.toMatchObject({ code: 'outdated' });
    await expect(deviceStore().signOut()).rejects.toMatchObject({ code: 'outdated' });
    expect(kept()).toEqual(before);
  });

  it('開けなければ、鍵がないことにせず、失敗にする', async () => {
    db.refuseOpen = 'UnknownError';
    await expect(deviceStore().load()).rejects.toMatchObject({ code: 'storage' });
    vi.stubGlobal('indexedDB', undefined);
    await expect(deviceStore().load()).rejects.toMatchObject({ code: 'storage' });
  });
});

describe('途中で失敗したら、前のまま残す', () => {
  const failures: [string, () => void][] = [
    ['書く場所がない', () => (db.refusePut = () => 'QuotaExceededError')],
    ['書き終えるところで失敗した', () => (db.refuseCommit = true)],
    ['ブラウザが接続を閉じた', () => (db.isCut = true)],
  ];

  // 前の鍵を消してから新しい鍵を置くので、途中までが残ると、どちらの鍵も失う
  it.each(failures)('鍵の置き換え (%s)', async (_, fail) => {
    seed(
      [
        ['current', row(taro)],
        ['candidate', row(hanako)],
      ],
      [['push-view', { format: 1, view: blankView('taro') }]],
    );
    const before = kept();
    fail();
    const store = deviceStore();
    for (const work of [
      () => store.settle('device-1'),
      () => store.leave('device-2'),
      () => store.saveCandidate(taro),
    ]) {
      await expect(work()).rejects.toMatchObject({ name: 'StorageError', code: 'storage' });
    }
    expect(kept()).toEqual(before);
  });

  // 置けたことにすると、鍵を消していないのに、ログアウトしたと見せる
  it.each(failures)('ログアウト (%s)', async (_, fail) => {
    seed([['current', row(hanako)]]);
    const before = kept();
    fail();
    await expect(deviceStore().signOut()).rejects.toMatchObject({ code: 'storage' });
    expect(kept()).toEqual(before);
  });

  it('続きの処理が例外を投げたら、読んだ後でも書かない', async () => {
    seed([['current', row(hanako)]], [['app-lock', { format: 1, lock }]]);
    const before = kept();
    const change = () => {
      throw new Error('secret-in-exception');
    };
    const failed = expect(appLockStore().update('hanako', change)).rejects;
    await failed.toMatchObject({ name: 'StorageError', message: 'storage' });
    expect(kept()).toEqual(before);
  });
});

describe('ほかのタブが先に変えていた', () => {
  it('ログアウトを伝え終わるまで、新しい鍵を置かない', async () => {
    seed([], [['logout-pending', true]]);
    await expect(deviceStore().saveCandidate(hanako)).rejects.toMatchObject({ code: 'storage' });
    expect(db.rows(DATABASE, 'devices')).toEqual([]);
  });

  it('待つ間に別の端末の鍵に替わっていたら、触らずに、ないと答える', async () => {
    seed(
      [
        ['current', row(taro)],
        ['candidate', row({ ...taro, deviceId: 'device-3' })],
      ],
      [['app-lock', { format: 1, lock: { ...lock, accountId: 'taro' } }]],
    );
    const before = kept();
    const store = deviceStore();
    expect(await store.saveHouseholds('device-1', [])).toBeNull();
    expect(await store.dropHouseholds('device-1', ['vault-1'])).toBeNull();
    await store.settle('device-1');
    await store.forget('device-1');
    await store.leave('device-1');
    expect(await appLockStore().save(lock)).toBe(false);
    expect(await pushViewStore().update('hanako', () => blankView('hanako'))).toBeNull();
    expect(kept()).toEqual(before);
  });
});

it('外された端末の鍵は、人ごとに残し、その人の分だけを消す', async () => {
  seed([
    ['current', row(hanako)],
    ['candidate', row(taro)],
  ]);
  const store = deviceStore();
  await store.leave('device-1');
  await store.leave('device-2');
  const accounts = async () => (await store.load()).left.map(({ accountId }) => accountId);
  expect(await accounts()).toEqual(['hanako', 'taro']);
  expect(await store.load()).toMatchObject({ current: null, candidate: null });
  await store.forgetLeft('hanako');
  expect(await accounts()).toEqual(['taro']);
});
