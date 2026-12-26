import type {
  HeldProduct,
  LibraryStore,
  Position,
  StoredChange,
  StoredVault,
} from '../application/ports.ts';

/** 鍵の DB (`torisetsu`) とは分ける。片方が壊れても、もう片方を使えるようにする */
const DATABASE = 'torisetsu-library';
const DATABASE_VERSION = 1;
const VAULTS = 'vaults';
const PRODUCTS = 'products';
/** 端末に置く形の版。知らない版は、消さずに残す (docs/release.md) */
const FORMAT = 1;

type VaultKey = [accountId: string, vaultId: string];
type ProductKey = [...VaultKey, productId: string];

interface VaultRow {
  readonly format: typeof FORMAT;
  readonly position: Position | null;
}

interface ProductRow {
  readonly format: typeof FORMAT;
  readonly product: HeldProduct;
}

interface Stores {
  readonly vaults: IDBObjectStore;
  readonly products: IDBObjectStore;
}

/** 製品の控えを IndexedDB に置く。中身は暗号文のままで、ほかは ID・版・時刻だけ */
export function libraryStore(): LibraryStore {
  return {
    retain: (accountIds) =>
      transact('readwrite', async (stores) => {
        const held = (await done(stores.vaults.getAllKeys())) as VaultKey[];
        for (const key of held) {
          if (accountIds.includes(key[0])) continue;
          stores.vaults.delete(key);
          stores.products.delete(within(key));
        }
      }),

    admit: (accountId, vaultIds) =>
      transact('readwrite', async ({ vaults }) => {
        for (const vaultId of vaultIds) {
          const key: VaultKey = [accountId, vaultId];
          if ((await done(vaults.count(key))) > 0) continue;
          vaults.put({ format: FORMAT, position: null } satisfies VaultRow, key);
        }
      }),

    load: (accountId, vaultId) =>
      transact('readonly', async (stores) => {
        const key: VaultKey = [accountId, vaultId];
        return (await read(stores, key, 'all')) ?? { position: null, products: [] };
      }),

    update: (accountId, vaultId, ids, change) =>
      transact('readwrite', async (stores) => {
        const key: VaultKey = [accountId, vaultId];
        const stored = await read(stores, key, ids);
        // 待つ間に、ログアウトして消えていた
        const next = stored && change(stored);
        if (next) write(stores, key, next);
      }),
  };
}

async function read(
  { vaults, products }: Stores,
  key: VaultKey,
  ids: readonly string[] | 'all',
): Promise<StoredVault | null> {
  const row = checked((await done(vaults.get(key))) as VaultRow | undefined);
  if (!row) return null;
  const rows =
    ids === 'all'
      ? ((await done(products.getAll(within(key)))) as ProductRow[])
      : await Promise.all(
          ids.map((id) => done(products.get([...key, id])) as Promise<ProductRow | undefined>),
        );
  return { position: row.position, products: rows.flatMap((row) => checked(row)?.product ?? []) };
}

function write({ vaults, products }: Stores, key: VaultKey, change: StoredChange): void {
  vaults.put({ format: FORMAT, position: change.position } satisfies VaultRow, key);
  const productKey = (id: string): ProductKey => [...key, id];
  for (const id of change.remove) products.delete(productKey(id));
  for (const { id, copy, unread } of change.put) {
    products.put(
      { format: FORMAT, product: { id, copy, unread } } satisfies ProductRow,
      productKey(id),
    );
  }
}

/** 新しい版の画面が書いた行があれば、触らずに失敗にする */
function checked<Row extends { readonly format: number }>(row: Row | undefined): Row | undefined {
  if (row && row.format !== FORMAT) throw new Error('unknown format');
  return row;
}

/** その保管庫の、すべての製品 */
function within(key: VaultKey): IDBKeyRange {
  // 配列は、どの文字列よりも後に並ぶ
  return IDBKeyRange.bound(key, [...key, []]);
}

/** 書き終わるまで待つ。途中で失敗したら、何も変えない */
async function transact<T>(
  mode: IDBTransactionMode,
  work: (stores: Stores) => Promise<T>,
): Promise<T> {
  const database = await open();
  try {
    const transaction = database.transaction([VAULTS, PRODUCTS], mode);
    const finished = new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => {
        resolve();
      };
      transaction.onabort = () => {
        reject(new Error('aborted'));
      };
    });
    // 先に work が失敗したときに、だれも待っていない失敗にしない
    finished.catch(() => undefined);
    let result: T;
    try {
      result = await work({
        vaults: transaction.objectStore(VAULTS),
        products: transaction.objectStore(PRODUCTS),
      });
    } catch (error) {
      abort(transaction);
      throw error;
    }
    await finished;
    return result;
  } finally {
    database.close();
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
      request.result.createObjectStore(VAULTS);
      request.result.createObjectStore(PRODUCTS);
    };
    request.onsuccess = () => {
      resolve(request.result);
    };
    request.onerror = () => {
      reject(new Error('cannot open'));
    };
  });
}

function done<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => {
      resolve(request.result);
    };
    request.onerror = () => {
      reject(new Error('request failed'));
    };
  });
}
