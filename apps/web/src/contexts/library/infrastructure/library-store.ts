import { copyMark } from '../application/held.ts';
import type {
  HeldProduct,
  LibraryStore,
  ListOrder,
  Pending,
  Position,
  StoredChange,
  StoredVault,
  Unsent,
} from '../application/ports.ts';

/** 鍵の DB (`torisetsu`) とは分ける。片方が壊れても、もう片方を使えるようにする */
const DATABASE = 'torisetsu-library';
/**
 * - 1: 控えだけ
 * - 2: 送信待ちを足した
 *
 * 版を上げると、前の版の画面はこの DB を開けず、控えを置かずに動く。送信待ちを知らない画面に、消させないため
 */
const DATABASE_VERSION = 2;
const VAULTS = 'vaults';
const PRODUCTS = 'products';
const OUTBOX = 'outbox';
/** 端末に置く形の版。知らない版は、消さずに残す (docs/release.md) */
const FORMAT = 1;

type VaultKey = [accountId: string, vaultId: string];
type ProductKey = [...VaultKey, productId: string];

interface VaultRow {
  readonly format: typeof FORMAT;
  readonly position: Position | null;
  /** 一覧の並び。まだ選んでいなければない */
  readonly order?: ListOrder;
}

interface ProductRow {
  readonly format: typeof FORMAT;
  readonly product: Omit<HeldProduct, 'pending'>;
}

interface PendingRow {
  readonly format: typeof FORMAT;
  readonly pending: Pending;
}

interface Stores {
  readonly vaults: IDBObjectStore;
  readonly products: IDBObjectStore;
  readonly outbox: IDBObjectStore;
}

/** 製品の控えと送信待ちを IndexedDB に置く。中身は暗号文のままで、ほかは ID・版・時刻だけ */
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

    load: (accountId, vaultId, ids) =>
      transact('readonly', (stores) => read(stores, [accountId, vaultId], ids)),

    update: (accountId, vaultId, ids, change) =>
      transact('readwrite', async (stores) => {
        const key: VaultKey = [accountId, vaultId];
        const stored = await read(stores, key, ids);
        // 待つ間に、ログアウトして消えていた
        const next = stored && change(stored);
        if (next) {
          const row = (await done(stores.vaults.get(key))) as VaultRow;
          write(stores, key, stored, next, row);
        }
        return next !== null;
      }),

    order: (accountId) =>
      transact('readonly', async ({ vaults }) => {
        const rows = (await done(vaults.getAll(ofAccount(accountId)))) as VaultRow[];
        const order = rows.map((row) => checked(row)?.order).find(Boolean);
        return order === 'purchase' || order === 'deadline' ? order : null;
      }),

    keepOrder: (accountId, order) =>
      transact('readwrite', async ({ vaults }) => {
        for (const key of await done(vaults.getAllKeys(ofAccount(accountId)))) {
          const row = checked((await done(vaults.get(key))) as VaultRow | undefined);
          if (row) vaults.put({ ...row, order } satisfies VaultRow, key);
        }
      }),

    unsent: () =>
      transact('readonly', async ({ outbox }) => {
        const [keys, rows] = await Promise.all([
          done(outbox.getAllKeys()) as Promise<ProductKey[]>,
          done(outbox.getAll()) as Promise<PendingRow[]>,
        ]);
        return rows.flatMap((row, index): Unsent[] => {
          const [accountId, vaultId, id] = keys[index] ?? [];
          const pending = checked(row)?.pending;
          return accountId && vaultId && id && pending ? [{ accountId, vaultId, id, pending }] : [];
        });
      }),

    discard: (accountId, revisions) =>
      transact('readwrite', async ({ outbox }) => {
        const keys = (await done(outbox.getAllKeys(ofAccount(accountId)))) as ProductKey[];
        for (const key of keys) {
          const row = checked((await done(outbox.get(key))) as PendingRow | undefined);
          if (row && revisions.includes(row.pending.revision)) outbox.delete(key);
        }
      }),
  };
}

async function read(
  { vaults, products, outbox }: Stores,
  key: VaultKey,
  ids: readonly string[] | 'all',
): Promise<StoredVault | null> {
  const vault = checked((await done(vaults.get(key))) as VaultRow | undefined);
  if (!vault) return null;
  const readFrom = async <Row extends { readonly format: number }>(store: IDBObjectStore) => {
    if (ids !== 'all') {
      const rows = ids.map((id) => done(store.get([...key, id])) as Promise<Row | undefined>);
      return new Map((await Promise.all(rows)).map((row, index) => [ids[index], checked(row)]));
    }
    const [keys, rows] = await Promise.all([
      done(store.getAllKeys(within(key))) as Promise<ProductKey[]>,
      done(store.getAll(within(key))) as Promise<Row[]>,
    ]);
    return new Map(rows.map((row, index) => [keys[index]?.[2], checked(row)]));
  };
  const [copies, waiting] = await Promise.all([
    readFrom<ProductRow>(products),
    readFrom<PendingRow>(outbox),
  ]);
  const found = [...new Set([...copies.keys(), ...waiting.keys()])].flatMap((id) => {
    const [product, pending] = [copies.get(id)?.product, waiting.get(id)?.pending ?? null];
    if (id === undefined || !(product ?? pending)) return [];
    return [{ id, copy: product?.copy ?? null, unread: product?.unread ?? null, pending }];
  });
  return { position: vault.position, products: found };
}

/** 変わった部分だけを書く。控えを置く空きがなくても、送り終えた送信待ちは消せるようにする */
function write(
  { vaults, products, outbox }: Stores,
  key: VaultKey,
  stored: StoredVault,
  change: StoredChange,
  row: VaultRow,
): void {
  vaults.put({ ...row, position: change.position } satisfies VaultRow, key);
  const before = new Map(stored.products.map((held) => [held.id, held]));
  const productKey = (id: string): ProductKey => [...key, id];
  for (const id of change.remove) products.delete(productKey(id));
  for (const { id, copy, unread, pending } of change.put) {
    const held = before.get(id);
    if (!held || copyMark(held) !== copyMark({ copy, unread })) {
      if (copy ?? unread) {
        products.put(
          { format: FORMAT, product: { id, copy, unread } } satisfies ProductRow,
          productKey(id),
        );
      } else products.delete(productKey(id));
    }
    if (held?.pending?.revision === pending?.revision) continue;
    if (pending) outbox.put({ format: FORMAT, pending } satisfies PendingRow, productKey(id));
    else outbox.delete(productKey(id));
  }
}

/** 新しい版の画面が書いた行があれば、触らずに失敗にする */
function checked<Row extends { readonly format: number }>(row: Row | undefined): Row | undefined {
  if (row && row.format !== FORMAT) throw new Error('unknown format');
  return row;
}

/** その人の、すべての行 */
const ofAccount = (accountId: string): IDBKeyRange =>
  IDBKeyRange.bound([accountId], [accountId, []]);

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
    // 「保存しました」と伝えた変更が、電源が落ちても残るようにする
    const transaction = database.transaction([VAULTS, PRODUCTS, OUTBOX], mode, {
      durability: 'strict',
    });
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
        outbox: transaction.objectStore(OUTBOX),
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
      const { objectStoreNames: names } = request.result;
      for (const name of [VAULTS, PRODUCTS, OUTBOX]) {
        if (!names.contains(name)) request.result.createObjectStore(name);
      }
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
