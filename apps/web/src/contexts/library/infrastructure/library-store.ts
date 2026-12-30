import { contentMark, copyMark } from '../application/held.ts';
import type {
  KeptPreferences,
  LibraryStore,
  Pending,
  Position,
  SealedProfile,
  StoredChange,
  StoredVault,
  Unsent,
} from '../application/ports.ts';
import {
  DATABASE,
  FORMAT,
  OUTBOX,
  type ProductKey,
  type ProductRow,
  PRODUCTS,
  type VaultKey,
} from './library-rows.ts';

/**
 * - 1: 控えだけ
 * - 2: 送信待ちを足した
 * - 3: ファイルを足した
 * - 4: 「端末に置く」を選んだ製品を足した
 *
 * 版を上げると、前の版の画面はこの DB を開けず、控えを置かずに動く。送信待ちや、送信待ちのファイルや、
 * 選んで置いたファイルを、知らない画面に消させないため
 */
const DATABASE_VERSION = 4;
const VAULTS = 'vaults';
/** ファイルごとの、大きさと日時 */
const FILES = 'files';
/** ファイルの断片。中身は暗号文 */
const CHUNKS = 'chunks';
/** 「端末に置く」を選んだ製品 */
const PLACED = 'placed';
const STORES = [VAULTS, PRODUCTS, OUTBOX, FILES, CHUNKS, PLACED] as const;
/** 空きがないときに、1 度に空ける量 (バイト) */
const ROOM = 32 * 1024 * 1024;
/** 画面で選んだものは、その人のどの行にも同じものを置く。まだ選んでいなければない */
interface VaultRow extends Partial<KeptPreferences> {
  readonly format: typeof FORMAT;
  readonly position: Position | null;
  /** 前の鍵の記録を、その日に書き直した数 */
  readonly renewals?: { readonly day: number; readonly count: number };
  /** 共有の保管庫の名前や人 */
  readonly profile?: SealedProfile;
}

interface PendingRow {
  readonly format: typeof FORMAT;
  /** 版 2 の画面が書いたものには、`files` がない */
  readonly pending: Omit<Pending, 'files'> & Partial<Pick<Pending, 'files'>>;
}

type FileKey = [...VaultKey, fileId: string];
type ChunkKey = [...FileKey, index: number];

interface FileRow {
  readonly format: typeof FORMAT;
  readonly file: {
    /** 置いてある断片の、大きさの合計 */
    readonly bytes: number;
    readonly createdAt: number;
    /** サーバーにあるものの控えを、最後に開いた日時。null は、まだ送っていないもの */
    readonly openedAt: number | null;
  };
}

interface ChunkRow {
  readonly format: typeof FORMAT;
  readonly chunk: Uint8Array<ArrayBuffer>;
}

interface PlacedRow {
  readonly format: typeof FORMAT;
  /** その製品が使っているファイル。勝手に消さない */
  readonly files: readonly string[];
}

type Stores = Readonly<Record<(typeof STORES)[number], IDBObjectStore>>;

/** 製品の控えと送信待ちを IndexedDB に置く。中身は暗号文のままで、ほかは ID・版・時刻だけ */
export function libraryStore(): LibraryStore {
  return {
    retain: (accountIds) =>
      transactInTurn('readwrite', async (stores) => {
        const waiting = await waitingFiles(stores);
        const placed = (await done(stores.files.getAllKeys())) as FileKey[];
        for (const key of placed) {
          if (!accountIds.includes(key[0]) && !waiting.has(key[2])) deleteFile(stores, key);
        }
        const held = (await done(stores.vaults.getAllKeys())) as VaultKey[];
        for (const key of held) {
          if (accountIds.includes(key[0])) continue;
          stores.vaults.delete(key);
          stores.products.delete(within(key));
          stores.placed.delete(within(key));
        }
      }),

    admit: (accountId, vaultIds) =>
      transactInTurn('readwrite', async ({ vaults }) => {
        for (const vaultId of vaultIds) {
          const key: VaultKey = [accountId, vaultId];
          if ((await done(vaults.count(key))) > 0) continue;
          vaults.put({ format: FORMAT, position: null } satisfies VaultRow, key);
        }
      }),

    load: (accountId, vaultId, ids) =>
      transact('readonly', (stores) => read(stores, [accountId, vaultId], ids)),

    update: (accountId, vaultId, ids, change) =>
      withRoom(async (stores) => {
        const key: VaultKey = [accountId, vaultId];
        const stored = await read(stores, key, ids);
        // 待つ間に、ログアウトして消えていた
        const next = stored && change(stored);
        if (next) {
          const row = (await done(stores.vaults.get(key))) as VaultRow;
          write(stores, key, stored, next, row);
          await writeFiles(stores, key, next.files);
        }
        return next !== null;
      }),

    preferences: (accountId) =>
      transact('readonly', async ({ vaults }) => {
        const rows = (await done(vaults.getAll(ofAccount(accountId)))) as VaultRow[];
        // 後から足した保管庫の行には、まだない
        const chosen = <Name extends keyof KeptPreferences>(name: Name) =>
          rows.map((row) => checked(row)?.[name]).find((value) => value !== undefined);
        const order = chosen('order');
        const shownVault = chosen('shownVault');
        const lastVault = chosen('lastVault');
        const holders = chosen('holders');
        const assetFilter = chosen('assetFilter');
        const countsBenefits = chosen('countsBenefits');
        const stacksBenefits = chosen('stacksBenefits');
        return {
          ...((order === 'purchase' || order === 'deadline') && { order }),
          ...(shownVault !== undefined && { shownVault }),
          ...(lastVault !== undefined && { lastVault }),
          ...(holders !== undefined && { holders }),
          ...(assetFilter !== undefined && { assetFilter }),
          ...(typeof countsBenefits === 'boolean' && { countsBenefits }),
          ...(typeof stacksBenefits === 'boolean' && { stacksBenefits }),
        };
      }),

    keepPreferences: (accountId, chosen) =>
      transact('readwrite', async ({ vaults }) => {
        for (const key of await done(vaults.getAllKeys(ofAccount(accountId)))) {
          const row = checked((await done(vaults.get(key))) as VaultRow | undefined);
          if (row) vaults.put({ ...row, ...chosen } satisfies VaultRow, key);
        }
      }),

    keepProfile: ({ accountId, vaultId }, profile) =>
      transact('readwrite', async ({ vaults }) => {
        const key: VaultKey = [accountId, vaultId];
        const row = checked((await done(vaults.get(key))) as VaultRow | undefined);
        if (row) vaults.put({ ...row, profile } satisfies VaultRow, key);
      }),

    profile: ({ accountId, vaultId }) =>
      transact('readonly', async ({ vaults }) => {
        const key: VaultKey = [accountId, vaultId];
        return checked((await done(vaults.get(key))) as VaultRow | undefined)?.profile ?? null;
      }),

    unsent: () =>
      transactInTurn('readonly', async ({ outbox }) => {
        const [keys, rows] = await Promise.all([
          done(outbox.getAllKeys()) as Promise<ProductKey[]>,
          done(outbox.getAll()) as Promise<PendingRow[]>,
        ]);
        return rows.flatMap((row, index): Unsent[] => {
          const [accountId, vaultId, id] = keys[index] ?? [];
          const pending = pendingOf(row);
          return accountId && vaultId && id && pending ? [{ accountId, vaultId, id, pending }] : [];
        });
      }),

    discard: (accountId, revisions) =>
      transactInTurn('readwrite', async (stores) => {
        const { outbox } = stores;
        const keys = (await done(outbox.getAllKeys(ofAccount(accountId)))) as ProductKey[];
        for (const key of keys) {
          const pending = pendingOf((await done(outbox.get(key))) as PendingRow | undefined);
          if (!pending || !revisions.includes(contentMark(pending))) continue;
          outbox.delete(key);
          for (const { id } of pending.files) deleteFile(stores, [key[0], key[1], id]);
        }
      }),

    forgetVault: ({ accountId, vaultId }) =>
      transact('readwrite', async (stores) => {
        const key: VaultKey = [accountId, vaultId];
        if ((await done(stores.outbox.count(within(key)))) > 0) return false;
        for (const file of (await done(stores.files.getAllKeys(within(key)))) as FileKey[]) {
          deleteFile(stores, file);
        }
        stores.vaults.delete(key);
        stores.products.delete(within(key));
        stores.placed.delete(within(key));
        return true;
      }),

    takeRenewal: ({ accountId, vaultId }, day, limit) =>
      transact('readwrite', async ({ vaults }) => {
        const key: VaultKey = [accountId, vaultId];
        const row = checked((await done(vaults.get(key))) as VaultRow | undefined);
        const countOf = (found?: VaultRow) =>
          found?.renewals?.day === day ? found.renewals.count : 0;
        // 1 日に書ける数はみんなで分けるので、その人の保管庫のすべてを合わせて数える
        const rows = (await done(vaults.getAll(within([accountId])))) as VaultRow[];
        if (!row || rows.reduce((sum, each) => sum + countOf(each), 0) >= limit) return false;
        vaults.put({ ...row, renewals: { day, count: countOf(row) + 1 } } satisfies VaultRow, key);
        return true;
      }),

    keepChunk: ({ accountId, vaultId }, { id, openedAt, now }, index, chunk) =>
      withRoom(async ({ vaults, files, chunks }) => {
        // 待つ間に、ログアウトして消えていた
        if ((await done(vaults.count([accountId, vaultId]))) === 0) return false;
        const key: FileKey = [accountId, vaultId, id];
        const chunkKey: ChunkKey = [...key, index];
        const [row, before] = await Promise.all([
          done(files.get(key)) as Promise<FileRow | undefined>,
          done(chunks.get(chunkKey)) as Promise<ChunkRow | undefined>,
        ]);
        const { bytes = 0, createdAt = now } = checked(row)?.file ?? {};
        const added = chunk.length - (checked(before)?.chunk.length ?? 0);
        const file = { bytes: bytes + added, createdAt, openedAt };
        files.put({ format: FORMAT, file } satisfies FileRow, key);
        chunks.put({ format: FORMAT, chunk } satisfies ChunkRow, chunkKey);
        return true;
      }),

    chunk: ({ accountId, vaultId }, fileId, index) =>
      transact('readonly', async ({ chunks }) => {
        const key: ChunkKey = [accountId, vaultId, fileId, index];
        return checked((await done(chunks.get(key))) as ChunkRow | undefined)?.chunk ?? null;
      }),

    touchFile: ({ accountId, vaultId }, fileId, openedAt) =>
      transact('readwrite', async ({ files }) => {
        const key: FileKey = [accountId, vaultId, fileId];
        const row = checked((await done(files.get(key))) as FileRow | undefined);
        // これから送るものを、消してよいものに変えない
        if (row?.file.openedAt == null) return;
        files.put({ format: FORMAT, file: { ...row.file, openedAt } } satisfies FileRow, key);
      }),

    dropFiles: ({ accountId, vaultId }, fileIds) =>
      transact('readwrite', (stores) => {
        for (const id of fileIds) deleteFile(stores, [accountId, vaultId, id]);
        return Promise.resolve();
      }),

    onDevice: ({ accountId, vaultId }) =>
      transact('readonly', async ({ files, placed }) => {
        const range = within([accountId, vaultId]);
        const [fileKeys, fileRows, productKeys, placedRows] = await Promise.all([
          done(files.getAllKeys(range)) as Promise<FileKey[]>,
          done(files.getAll(range)) as Promise<FileRow[]>,
          done(placed.getAllKeys(range)) as Promise<ProductKey[]>,
          done(placed.getAll(range)) as Promise<PlacedRow[]>,
        ]);
        return {
          files: new Map(
            fileRows.map((row, index) => [
              fileKeys[index]?.[2] ?? '',
              checked(row)?.file.bytes ?? 0,
            ]),
          ),
          placed: new Map(
            placedRows.map((row, index) => [
              productKeys[index]?.[2] ?? '',
              checked(row)?.files ?? [],
            ]),
          ),
        };
      }),

    place: ({ accountId, vaultId }, productId, fileIds) =>
      withRoom(async ({ vaults, placed }) => {
        // 待つ間に、ログアウトして消えていた
        if ((await done(vaults.count([accountId, vaultId]))) === 0) return false;
        const key: ProductKey = [accountId, vaultId, productId];
        if (fileIds) placed.put({ format: FORMAT, files: fileIds } satisfies PlacedRow, key);
        else placed.delete(key);
        return true;
      }),

    renewPlaced: ({ accountId, vaultId }, productId, fileIds) =>
      withRoom(async ({ placed }) => {
        const key: ProductKey = [accountId, vaultId, productId];
        if ((await done(placed.count(key))) === 0) return false;
        placed.put({ format: FORMAT, files: fileIds } satisfies PlacedRow, key);
        return true;
      }),

    rehome: (from, to, fileIds) =>
      withRoom(async ({ vaults, files, chunks, placed }) => {
        if ((await done(vaults.count([to.accountId, to.vaultId]))) === 0) return false;
        const [before, after]: ProductKey[] = [productKeyOf(from), productKeyOf(to)] as const;
        const row = checked((await done(placed.get(before))) as PlacedRow | undefined);
        if (row) {
          placed.put(row, after);
          placed.delete(before);
        }
        for (const id of new Set([...(row?.files ?? []), ...fileIds])) {
          const [source, target]: FileKey[] = [
            [from.accountId, from.vaultId, id],
            [to.accountId, to.vaultId, id],
          ] as const;
          const file = checked((await done(files.get(source))) as FileRow | undefined);
          // まだ送っていないものは、送信待ちと一緒に付け替える
          if (file?.file.openedAt == null) continue;
          const range = IDBKeyRange.bound(source, [...source, []]);
          for (const key of (await done(chunks.getAllKeys(range))) as ChunkKey[]) {
            chunks.put(await done(chunks.get(key)), [...target, key[3]] satisfies ChunkKey);
          }
          files.put(file, target);
          files.delete(source);
          chunks.delete(range);
        }
        return true;
      }),

    transfer: (from, to, pending) =>
      withRoom(async (stores) => {
        const { vaults, outbox } = stores;
        const [before, after]: ProductKey[] = [productKeyOf(from), productKeyOf(to)] as const;
        if ((await done(vaults.count([to.accountId, to.vaultId]))) === 0) return false;
        const held = pendingOf((await done(outbox.get(before))) as PendingRow | undefined);
        if (held?.revision !== from.revision || (await done(outbox.count(after))) > 0) return false;
        outbox.put({ format: FORMAT, pending } satisfies PendingRow, after);
        outbox.delete(before);
        for (const { id } of held.files) deleteFile(stores, [from.accountId, from.vaultId, id]);
        return true;
      }),

    trimFiles: (limit) =>
      transact('readwrite', async (stores) => {
        const opened = await openedFiles(stores);
        const total = opened.reduce((sum, { bytes }) => sum + bytes, 0);
        deleteOldest(stores, opened, total - limit);
      }),

    sweepFiles: (accountId, before) =>
      transact('readwrite', async (stores) => {
        const waiting = await waitingFiles(stores);
        const range = ofAccount(accountId);
        const [keys, rows] = await Promise.all([
          done(stores.files.getAllKeys(range)) as Promise<FileKey[]>,
          done(stores.files.getAll(range)) as Promise<FileRow[]>,
        ]);
        for (const [index, row] of rows.entries()) {
          const [key, file] = [keys[index], checked(row)?.file];
          if (!key || file?.openedAt !== null || waiting.has(key[2])) continue;
          if (file.createdAt < before) deleteFile(stores, key);
        }
      }),

    async makeRoom(bytes) {
      // 古いブラウザには storage がない
      const storage = navigator.storage as StorageManager | undefined;
      const { quota, usage } = (await storage?.estimate().catch(() => undefined)) ?? {};
      if (quota === undefined || usage === undefined) return true;
      const short = bytes - (quota - usage);
      if (short <= 0) return true;
      return transact('readwrite', async (stores) => {
        const opened = await openedFiles(stores);
        // すべて消しても足りないなら、控えを残す
        if (opened.reduce((sum, file) => sum + file.bytes, 0) < short) return false;
        deleteOldest(stores, opened, short);
        return true;
      });
    },
  };
}

/** 版 2 の画面が書いた送信待ちも、同じ形にして読む */
function pendingOf(row: PendingRow | undefined): Pending | undefined {
  const pending = checked(row)?.pending;
  return pending && { ...pending, files: pending.files ?? [] };
}

/** どの送信待ちのファイルか */
async function waitingFiles({ outbox }: Stores): Promise<Set<string>> {
  const rows = (await done(outbox.getAll())) as PendingRow[];
  return new Set(rows.flatMap((row) => pendingOf(row)?.files.map(({ id }) => id) ?? []));
}

function deleteFile({ files, chunks }: Stores, key: FileKey): void {
  files.delete(key);
  chunks.delete(IDBKeyRange.bound(key, [...key, []]));
}

interface OpenedFile {
  readonly key: FileKey;
  readonly bytes: number;
  readonly openedAt: number;
}

/** サーバーにあるものの控えのうち、消してよいもの。古く開いた順。「端末に置く」を選んだ製品のものは入らない */
async function openedFiles({ files, placed }: Stores): Promise<OpenedFile[]> {
  const [keys, rows, productKeys, placedRows] = await Promise.all([
    done(files.getAllKeys()) as Promise<FileKey[]>,
    done(files.getAll()) as Promise<FileRow[]>,
    done(placed.getAllKeys()) as Promise<ProductKey[]>,
    done(placed.getAll()) as Promise<PlacedRow[]>,
  ]);
  const nameOf = (...key: FileKey) => key.join(' ');
  const chosen = new Set(
    placedRows.flatMap((row, index) => {
      const [accountId = '', vaultId = ''] = productKeys[index] ?? [];
      return checked(row)?.files.map((id) => nameOf(accountId, vaultId, id)) ?? [];
    }),
  );
  return rows
    .flatMap((row, index): OpenedFile[] => {
      const [key, file] = [keys[index], checked(row)?.file];
      if (!key || file?.openedAt == null || chosen.has(nameOf(...key))) return [];
      return [{ key, bytes: file.bytes, openedAt: file.openedAt }];
    })
    .sort((a, b) => a.openedAt - b.openedAt);
}

/** @returns 空けた量 */
function deleteOldest(stores: Stores, opened: readonly OpenedFile[], bytes: number): number {
  let freed = 0;
  for (const { key, bytes: size } of opened) {
    if (freed >= bytes) break;
    deleteFile(stores, key);
    freed += size;
  }
  return freed;
}

const freeRoom = (bytes: number): Promise<number> =>
  transact('readwrite', async (stores) => deleteOldest(stores, await openedFiles(stores), bytes));

/** 書く。空きがなければ、選んでいない書類の控えを古い順に消して、1 度だけやり直す */
async function withRoom<T>(work: (stores: Stores) => Promise<T>): Promise<T> {
  try {
    return await transact('readwrite', work);
  } catch (error) {
    if ((error as Error).name !== 'QuotaExceededError' || (await freeRoom(ROOM)) === 0) throw error;
    return transact('readwrite', work);
  }
}

/** 製品を書き換えると一緒に変わるファイル */
async function writeFiles(
  stores: Stores,
  key: VaultKey,
  { sent, dropped }: StoredChange['files'],
): Promise<void> {
  for (const id of dropped) deleteFile(stores, [...key, id]);
  for (const id of sent) {
    const fileKey: FileKey = [...key, id];
    const row = checked((await done(stores.files.get(fileKey))) as FileRow | undefined);
    if (!row || row.file.openedAt !== null) continue;
    // これからは、サーバーにあるものの控えになる
    const file = { ...row.file, openedAt: row.file.createdAt };
    stores.files.put({ format: FORMAT, file } satisfies FileRow, fileKey);
  }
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
    const [product, pending] = [copies.get(id)?.product, pendingOf(waiting.get(id)) ?? null];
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

const productKeyOf = (place: {
  readonly accountId: string;
  readonly vaultId: string;
  readonly productId: string;
}): ProductKey => [place.accountId, place.vaultId, place.productId];

/** その人の、すべての行 */
const ofAccount = (accountId: string): IDBKeyRange =>
  IDBKeyRange.bound([accountId], [accountId, []]);

/** その保管庫の、すべての製品 */
function within(key: readonly string[]): IDBKeyRange {
  // 配列は、どの文字列よりも後に並ぶ
  return IDBKeyRange.bound(key, [...key, []]);
}

/** identity の順番 (Web Locks) の中で呼ばれるもの。DB が開かなければ、待つのをやめて順番を放す */
const transactInTurn = <T>(
  mode: IDBTransactionMode,
  work: (stores: Stores) => Promise<T>,
): Promise<T> => transact(mode, work, OPEN_TIMEOUT);

/** 書き終わるまで待つ。途中で失敗したら、何も変えない */
async function transact<T>(
  mode: IDBTransactionMode,
  work: (stores: Stores) => Promise<T>,
  timeout?: number,
): Promise<T> {
  const database = await open(timeout);
  try {
    // 「保存しました」と伝えた変更が、電源が落ちても残るようにする
    const transaction = database.transaction(STORES, mode, {
      durability: 'strict',
    });
    const finished = new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => {
        resolve();
      };
      transaction.onabort = () => {
        reject(namedError(transaction.error, 'aborted'));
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
        files: transaction.objectStore(FILES),
        chunks: transaction.objectStore(CHUNKS),
        placed: transaction.objectStore(PLACED),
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

/** 空きがないことだけは、名前で分かるようにする */
function namedError(cause: DOMException | null, message: string): Error {
  const error = new Error(message);
  if (cause) error.name = cause.name;
  return error;
}

function abort(transaction: IDBTransaction): void {
  try {
    transaction.abort();
  } catch {
    // もう終わっている
  }
}

/**
 * 順番の中で、DB が開くのを待つ長さ。答えがないまま待ち続けると、ほかのタブの起動まで止める。
 * 開く前にやめるので、後から何かを書くことはない
 */
const OPEN_TIMEOUT = 15_000;

/** @param timeout この長さで開かなければ失敗にする。なければ、開くまで待つ */
function open(timeout?: number): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let expired = false;
    const expire = () => {
      expired = true;
      reject(new Error('cannot open'));
    };
    const timer = timeout === undefined ? undefined : setTimeout(expire, timeout);
    const request = indexedDB.open(DATABASE, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      const { objectStoreNames: names } = request.result;
      for (const name of STORES) {
        if (!names.contains(name)) request.result.createObjectStore(name);
      }
    };
    request.onsuccess = () => {
      clearTimeout(timer);
      if (expired) request.result.close();
      else resolve(request.result);
    };
    request.onerror = () => {
      clearTimeout(timer);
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
      reject(namedError(request.error, 'request failed'));
    };
  });
}
