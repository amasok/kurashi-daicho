import type { PushViewStore } from '../../reminder/index.ts';
import { mergeKeys, openableVaults, withoutEnded } from '../../vault/index.ts';
import type { AppLock, AppLockStore } from '../application/app-lock.ts';
import {
  type DeviceStore,
  type LeftKeys,
  type RememberedDevice,
  StorageError,
} from '../application/ports.ts';
import {
  APP_LOCK,
  DATABASE,
  type DeviceRow,
  DEVICES,
  done,
  FLAGS,
  FORMAT,
  IDLE_LOCK,
  type IdleLock,
  LOGOUT_PENDING,
  PUSH_VIEW,
  type PushViewRow,
  readDevice,
  readIdleLock,
  readPushView,
  type Slot,
} from './device-rows.ts';

const DATABASE_VERSION = 1;

/** 外された端末の鍵。1 つ前の画面は、この行を読まない */
const LEFT = 'left';
type LeftKey = [typeof LEFT, accountId: string];

interface LeftRow {
  readonly format: typeof FORMAT;
  readonly keys: LeftKeys;
}

/**
 * 端末の鍵を IndexedDB に置く。鍵はどれも取り出せない CryptoKey のまま入れる。
 *
 * 1 つの操作は 1 つのトランザクションにする。途中で画面が閉じても、消し忘れや、
 * 別のアカウントとの混ざりを残さないため。
 */
export function deviceStore(): DeviceStore {
  return {
    load: () =>
      transact('readonly', async ({ devices, flags }) => {
        const [current, candidate, left, logoutPending, idleLock] = await Promise.all([
          readDevice(devices, 'current'),
          readDevice(devices, 'candidate'),
          readLeft(devices),
          done(flags.count(LOGOUT_PENDING)),
          readIdleLock(flags),
        ]);
        return { current, candidate, left, logoutPending: logoutPending > 0, idleLock };
      }),

    saveCandidate: (device) =>
      transact('readwrite', async ({ devices, flags }) => {
        if ((await done(flags.count(LOGOUT_PENDING))) > 0) throw new StorageError('storage');
        write(devices, 'candidate', device);
      }),

    settle: (deviceId) =>
      transact('readwrite', async ({ devices, flags }) => {
        const current = await readDevice(devices, 'current');
        const candidate = await readDevice(devices, 'candidate');
        if (candidate?.deviceId === deviceId) {
          write(devices, 'current', candidate);
          devices.delete([LEFT, candidate.accountId] satisfies LeftKey);
          await unlock(flags);
        } else if (current?.deviceId !== deviceId) return;
        devices.delete('candidate' satisfies Slot);
        await dropUnusedAppLock(devices, flags);
      }),

    saveHouseholds: (deviceId, keys) =>
      transact('readwrite', async ({ devices }) => {
        for (const slot of ['current', 'candidate'] as const) {
          const device = await readDevice(devices, slot);
          if (device?.deviceId !== deviceId) continue;
          const households = mergeKeys(device.households ?? [], keys);
          write(devices, slot, { ...device, households });
          return households;
        }
        return null;
      }),

    dropHouseholds: (deviceId, ids) =>
      transact('readwrite', async ({ devices }) => {
        for (const slot of ['current', 'candidate'] as const) {
          const device = await readDevice(devices, slot);
          if (device?.deviceId !== deviceId) continue;
          const households = withoutEnded(device.households ?? [], ids);
          write(devices, slot, { ...device, households });
          return households;
        }
        return null;
      }),

    forget: (deviceId) =>
      transact('readwrite', async ({ devices, flags }) => {
        for (const slot of ['current', 'candidate'] as const) {
          if ((await readDevice(devices, slot))?.deviceId !== deviceId) continue;
          devices.delete(slot);
          if (slot === 'current') flags.delete(PUSH_VIEW);
        }
        await dropUnusedAppLock(devices, flags);
      }),

    leave: (deviceId) =>
      transact('readwrite', async ({ devices, flags }) => {
        for (const slot of ['current', 'candidate'] as const) {
          const device = await readDevice(devices, slot);
          if (device?.deviceId !== deviceId) continue;
          const { accountId } = device;
          const vaults = openableVaults(device.vaults, device.households);
          const row = { format: FORMAT, keys: { accountId, vaults } } satisfies LeftRow;
          devices.put(row, [LEFT, accountId] satisfies LeftKey);
          devices.delete(slot);
          if (slot === 'current') flags.delete(PUSH_VIEW);
        }
      }),

    forgetLeft: (accountId) =>
      transact('readwrite', async ({ devices, flags }) => {
        devices.delete([LEFT, accountId] satisfies LeftKey);
        await dropUnusedAppLock(devices, flags);
      }),

    clear: () =>
      transact('readwrite', async ({ devices, flags }) => {
        devices.clear();
        flags.delete(PUSH_VIEW);
        flags.delete(APP_LOCK);
        await unlock(flags);
      }),

    signOut: () =>
      transact('readwrite', async ({ devices, flags }) => {
        devices.clear();
        flags.delete(PUSH_VIEW);
        flags.delete(APP_LOCK);
        flags.put(true, LOGOUT_PENDING);
        await unlock(flags);
      }),

    lockIdle: () =>
      transact('readwrite', async ({ devices, flags }) => {
        devices.clear();
        const idleLock = await readIdleLock(flags);
        if (idleLock) writeIdleLock(flags, { ...idleLock, locked: true });
      }),

    logoutSent: () =>
      transact('readwrite', ({ flags }) => {
        flags.delete(LOGOUT_PENDING);
      }),

    setIdleLock: (lastUsedAt) =>
      transact('readwrite', ({ flags }) => {
        if (lastUsedAt === null) flags.delete(IDLE_LOCK);
        else writeIdleLock(flags, { lastUsedAt, locked: false });
      }),

    markUsed: (at) =>
      transact('readwrite', async ({ flags }) => {
        const idleLock = await readIdleLock(flags);
        if (idleLock) writeIdleLock(flags, { ...idleLock, lastUsedAt: at });
      }),
  };
}

/** リマインダーの様子を、鍵と同じ DB に置く。鍵のない人の分は、読まず、書かない */
export function pushViewStore(): PushViewStore {
  const isRemembered = async (devices: IDBObjectStore, accountId: string) =>
    (await readDevice(devices, 'current'))?.accountId === accountId ||
    (await readDevice(devices, 'candidate'))?.accountId === accountId;
  return {
    load: (accountId) =>
      transact('readonly', async ({ devices, flags }) =>
        (await isRemembered(devices, accountId)) ? readPushView(flags, accountId) : null,
      ),
    update: (accountId, change) =>
      transact('readwrite', async ({ devices, flags }) => {
        if (!(await isRemembered(devices, accountId))) return null;
        const found = await readPushView(flags, accountId);
        const view = change(found);
        if (view !== found) flags.put({ format: FORMAT, view } satisfies PushViewRow, PUSH_VIEW);
        return view;
      }),
  };
}

interface AppLockRow {
  readonly format: typeof FORMAT;
  readonly lock: AppLock;
}

/** 画面のロックの設定。守る鍵と同じ DB に置き、鍵がなければ効かせない */
export function appLockStore(): AppLockStore {
  return {
    load: () =>
      transact('readonly', async ({ devices, flags }) => {
        const lock = await readAppLock(flags);
        return lock && (await guards(devices, lock.accountId)) ? lock : null;
      }),
    save: (lock) =>
      transact('readwrite', async ({ devices, flags }) => {
        if (!(await guards(devices, lock.accountId))) return false;
        flags.put({ format: FORMAT, lock } satisfies AppLockRow, APP_LOCK);
        return true;
      }),
    update: (accountId, change) =>
      transact('readwrite', async ({ flags }) => {
        const found = await readAppLock(flags);
        if (found?.accountId !== accountId) return null;
        const lock = change(found);
        if (lock) flags.put({ format: FORMAT, lock } satisfies AppLockRow, APP_LOCK);
        else flags.delete(APP_LOCK);
        return lock;
      }),
  };
}

/** 知らない版なら、ロックがないことにせず、更新を促す */
async function readAppLock(flags: IDBObjectStore): Promise<AppLock | null> {
  const row = (await done(flags.get(APP_LOCK))) as AppLockRow | { format: unknown } | undefined;
  if (row === undefined) return null;
  if (row.format !== FORMAT) throw new StorageError('outdated');
  return (row as AppLockRow).lock;
}

/** その人の鍵がこの端末にあるか。別の人が使い始めた端末では、前の人のロックで締め出さない */
async function guards(devices: IDBObjectStore, accountId: string): Promise<boolean> {
  const current = await readDevice(devices, 'current');
  if (current) return current.accountId === accountId;
  if ((await readDevice(devices, 'candidate'))?.accountId === accountId) return true;
  return (await readLeft(devices)).some((keys) => keys.accountId === accountId);
}

/** 鍵を消したか、別の人の鍵に替えた。使い終わった設定と包みを残さない */
async function dropUnusedAppLock(devices: IDBObjectStore, flags: IDBObjectStore): Promise<void> {
  const row = (await done(flags.get(APP_LOCK))) as Partial<AppLockRow> | undefined;
  // 読めない版は、新しい画面に任せる
  if (row?.format !== FORMAT || !row.lock) return;
  if (!(await guards(devices, row.lock.accountId))) flags.delete(APP_LOCK);
}

interface Stores {
  readonly devices: IDBObjectStore;
  readonly flags: IDBObjectStore;
}

/** 書き終わるまで待つ。途中で失敗したら、何も変えない */
async function transact<T>(
  mode: IDBTransactionMode,
  work: (stores: Stores) => T | Promise<T>,
): Promise<T> {
  let database: IDBDatabase | undefined;
  try {
    database = await open();
    // 送る前に置いた鍵が、電源が落ちても残るようにする
    const transaction = database.transaction([DEVICES, FLAGS], mode, { durability: 'strict' });
    const finished = new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => {
        resolve();
      };
      transaction.onabort = () => {
        reject(new StorageError('storage'));
      };
    });
    // 先に work が失敗したときに、だれも待っていない失敗にしない
    finished.catch(() => undefined);
    let result: T;
    try {
      result = await work({
        devices: transaction.objectStore(DEVICES),
        flags: transaction.objectStore(FLAGS),
      });
    } catch (error) {
      abort(transaction);
      throw error;
    }
    await finished;
    return result;
  } catch (error) {
    // 元の例外は、中身を持ち出さないように捨てる
    throw error instanceof StorageError ? error : new StorageError('storage');
  } finally {
    database?.close();
  }
}

function abort(transaction: IDBTransaction): void {
  try {
    transaction.abort();
  } catch {
    // もう終わっている
  }
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(DEVICES);
      request.result.createObjectStore(FLAGS);
    };
    request.onsuccess = () => {
      resolve(request.result);
    };
    request.onerror = () => {
      // 新しい版の画面が、DB の形を変えた後
      const outdated = request.error?.name === 'VersionError';
      reject(new StorageError(outdated ? 'outdated' : 'storage'));
    };
  });
}

async function readLeft(devices: IDBObjectStore): Promise<LeftKeys[]> {
  const rows = (await done(devices.getAll(IDBKeyRange.bound([LEFT], [LEFT, []])))) as (
    LeftRow | { format: unknown }
  )[];
  return rows.map((row) => {
    if (row.format !== FORMAT) throw new StorageError('outdated');
    return (row as LeftRow).keys;
  });
}

function writeIdleLock(flags: IDBObjectStore, idleLock: IdleLock): void {
  flags.put(idleLock, IDLE_LOCK);
}

/** 新しい鍵を置いたか、本人が鍵を消した。閉じた理由は、もう伝えなくてよい */
async function unlock(flags: IDBObjectStore): Promise<void> {
  const idleLock = await readIdleLock(flags);
  if (idleLock?.locked) writeIdleLock(flags, { ...idleLock, locked: false });
}

function write(devices: IDBObjectStore, slot: Slot, device: RememberedDevice): void {
  devices.put({ format: FORMAT, device } satisfies DeviceRow, slot);
}
