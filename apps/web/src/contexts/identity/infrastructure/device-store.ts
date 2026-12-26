import { type DeviceStore, type RememberedDevice, StorageError } from '../application/ports.ts';

const DATABASE = 'torisetsu';
const DATABASE_VERSION = 1;
const DEVICES = 'devices';
const FLAGS = 'flags';
const LOGOUT_PENDING = 'logout-pending';
/** 端末に置く形の版。知らない版は、消さずに更新を促す (docs/release.md) */
const FORMAT = 1;

type Slot = 'current' | 'candidate';

interface DeviceRow {
  readonly format: typeof FORMAT;
  readonly device: RememberedDevice;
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
        const [current, candidate, logoutPending] = await Promise.all([
          read(devices, 'current'),
          read(devices, 'candidate'),
          done(flags.count(LOGOUT_PENDING)),
        ]);
        return { current, candidate, logoutPending: logoutPending > 0 };
      }),

    saveCandidate: (device) =>
      transact('readwrite', async ({ devices, flags }) => {
        if ((await done(flags.count(LOGOUT_PENDING))) > 0) throw new StorageError('storage');
        write(devices, 'candidate', device);
      }),

    settle: (deviceId) =>
      transact('readwrite', async ({ devices }) => {
        const current = await read(devices, 'current');
        const candidate = await read(devices, 'candidate');
        if (candidate?.deviceId === deviceId) write(devices, 'current', candidate);
        else if (current?.deviceId !== deviceId) return;
        devices.delete('candidate' satisfies Slot);
      }),

    forget: (deviceId) =>
      transact('readwrite', async ({ devices }) => {
        for (const slot of ['current', 'candidate'] as const) {
          if ((await read(devices, slot))?.deviceId === deviceId) devices.delete(slot);
        }
      }),

    clear: () =>
      transact('readwrite', ({ devices }) => {
        devices.clear();
      }),

    signOut: () =>
      transact('readwrite', ({ devices, flags }) => {
        devices.clear();
        flags.put(true, LOGOUT_PENDING);
      }),

    logoutSent: () =>
      transact('readwrite', ({ flags }) => {
        flags.delete(LOGOUT_PENDING);
      }),
  };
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

async function read(devices: IDBObjectStore, slot: Slot): Promise<RememberedDevice | null> {
  const row = (await done(devices.get(slot))) as DeviceRow | { format: unknown } | undefined;
  if (row === undefined) return null;
  if (row.format !== FORMAT) throw new StorageError('outdated');
  return (row as DeviceRow).device;
}

function write(devices: IDBObjectStore, slot: Slot, device: RememberedDevice): void {
  devices.put({ format: FORMAT, device } satisfies DeviceRow, slot);
}

function done<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => {
      resolve(request.result);
    };
    request.onerror = () => {
      reject(new StorageError('storage'));
    };
  });
}
