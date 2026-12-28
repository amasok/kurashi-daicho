import {
  DATABASE,
  DEVICES,
  done,
  FLAGS,
  LOGOUT_PENDING,
  readDevice,
  readIdleLock,
  readPushView,
} from '../../contexts/identity/infrastructure/device-rows.ts';
import { isIdleTooLong } from '../../contexts/identity/application/idle.ts';
import type { ProductState } from '../../contexts/library/application/ports.ts';
import {
  DATABASE as LIBRARY,
  FORMAT,
  OUTBOX,
  type ProductKey,
  type ProductRow,
  PRODUCTS,
} from '../../contexts/library/infrastructure/library-rows.ts';
import { joinedVaults } from '../../contexts/vault/index.ts';
import type { OpenDevice } from './compose.ts';

// 端末の DB を、読むだけの部品。作らず、書かない。版も決めないので、画面が版を上げても開ける

/** 鍵がないか、ログアウトの途中か、使わない間に閉じていれば null。壊れていれば例外 */
export const readOpenDevice = (now: number): Promise<OpenDevice | null> =>
  read(DATABASE, [DEVICES, FLAGS], async (store) => {
    const [devices, flags] = [store(DEVICES), store(FLAGS)];
    const [device, leaving, idleLock] = await Promise.all([
      readDevice(devices, 'current'),
      done(flags.count(LOGOUT_PENDING)),
      readIdleLock(flags),
    ]);
    if (!device || leaving > 0 || idleLock?.locked || isIdleTooLong(idleLock, now)) return null;
    const { accountId, deviceId, vaults, households } = device;
    const view = await readPushView(flags, accountId);
    return { accountId, deviceId, vaults: joinedVaults(vaults, households), view };
  });

/** 送っていない変更か、読めていない版があれば、サーバーにあるものと同じとは言えないので null */
export const readCopy = (
  accountId: string,
  vaultId: string,
  id: string,
): Promise<ProductState | null> =>
  read(LIBRARY, [PRODUCTS, OUTBOX], async (store) => {
    const key: ProductKey = [accountId, vaultId, id];
    const [row, waiting] = await Promise.all([
      done(store(PRODUCTS).get(key)) as Promise<ProductRow | { format: unknown } | undefined>,
      done(store(OUTBOX).count(key)),
    ]);
    if (row?.format !== FORMAT || waiting > 0) return null;
    const { copy, unread } = (row as ProductRow).product;
    return unread ? null : (copy?.state ?? null);
  });

async function read<T>(
  name: string,
  stores: string[],
  work: (store: (name: string) => IDBObjectStore) => Promise<T>,
): Promise<T | null> {
  const database = await openExisting(name);
  if (!database) return null;
  try {
    const transaction = database.transaction(stores, 'readonly');
    return await work((store) => transaction.objectStore(store));
  } finally {
    database.close();
  }
}

/** @returns なければ、作らずに null */
function openExisting(name: string): Promise<IDBDatabase | null> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name);
    let isMissing = false;
    request.onupgradeneeded = () => {
      isMissing = true;
      request.transaction?.abort();
    };
    request.onsuccess = () => {
      const { result } = request;
      // 画面が版を上げるのを、止めない
      result.onversionchange = () => {
        result.close();
      };
      resolve(result);
    };
    request.onerror = (event) => {
      event.preventDefault();
      if (isMissing) resolve(null);
      else reject(new Error('端末の DB を開けない'));
    };
  });
}
