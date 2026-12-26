// 製品の application のテストの道具。サーバーと端末の控えの代わり。製品は架空のもの
import { type Bytes, generateVaultKey, importVaultKey } from '@torisetsu/crypto';
import {
  type HeldProduct,
  type LibraryApi,
  LibraryError,
  type LibraryErrorCode,
  type LibraryStore,
  type Position,
  type ProductState,
  type ProductWrite,
} from '../../src/contexts/library/application/ports.ts';
import {
  createLibrary,
  type Library,
  type LibraryAccount,
} from '../../src/contexts/library/index.ts';
import {
  type ProductInput,
  toInput,
} from '../../src/contexts/library/application/product-input.ts';

type Method = keyof LibraryApi;

export const input = (part: Partial<ProductInput> = {}): ProductInput => ({
  ...toInput(null),
  name: 'ほしぞら炊飯器',
  ...part,
});

/** 本物と同じ決まりで答える、1 つの保管庫だけのサーバー */
export class FakeLibraryServer {
  generation = 1;
  products = new Map<string, ProductState>();
  /** 受け付けた送信 */
  readonly writes = new Map<string, ProductWrite>();
  readonly sent: ProductWrite[] = [];
  readonly lists: number[] = [];
  pageSize = 100;
  time = 1_800_000_000_000;
  offline = false;
  #change = 0;
  readonly #faults: { method: Method; code: LibraryErrorCode; after: boolean }[] = [];

  /** 次の 1 回を、行う前に失敗させる */
  fail(method: Method, code: LibraryErrorCode = 'unreachable') {
    this.#faults.push({ method, code, after: false });
  }

  /** 次の 1 回は、行った後の応答だけを失う */
  lose(method: Method) {
    this.#faults.push({ method, code: 'unreachable', after: true });
  }

  /** 決まりを通さずに置く。おかしなサーバーの真似にも使う */
  place(state: Omit<ProductState, 'change'>) {
    this.products.set(state.id, { ...state, change: ++this.#change } as ProductState);
  }

  /** 運営者が、前の時点に戻す */
  rollBack(products: Map<string, ProductState>) {
    this.generation += 1;
    this.products = new Map(products);
    this.#change = Math.max(0, ...[...products.values()].map(({ change }) => change));
    this.writes.clear();
  }

  get api(): LibraryApi {
    return {
      list: (_vaultId, after) =>
        this.#call('list', () => {
          this.lists.push(after);
          const later = [...this.products.values()]
            .filter(({ change }) => change > after)
            .sort((a, b) => a.change - b.change);
          return {
            generation: this.generation,
            products: later.slice(0, this.pageSize),
            more: later.length > this.pageSize,
          };
        }),
      put: (_vaultId, write) =>
        this.#call('put', () => {
          this.sent.push(write);
          if (write.generation !== this.generation) throw new LibraryError('generation-changed');
          if (this.writes.has(write.writeId)) return;
          const { productId: id, baseVersion, keyVersion, record, deleted } = write;
          const current = this.products.get(id);
          if ((current?.version ?? 0) !== baseVersion || current?.record === null) {
            throw new LibraryError('version-conflict');
          }
          this.writes.set(write.writeId, write);
          const deletedAt = deleted ? this.time : null;
          const version = baseVersion + 1;
          this.place({ id, version, changedAt: this.time, keyVersion, record, deletedAt } as never);
        }),
      purge: (_vaultId, { id, generation, version }) =>
        this.#call('purge', () => {
          if (generation !== this.generation) throw new LibraryError('generation-changed');
          const current = this.products.get(id);
          if (!current || current.record === null) return;
          if (current.version !== version || current.deletedAt === null) {
            throw new LibraryError('version-conflict');
          }
          this.place({ id, version: version + 1, changedAt: this.time, record: null });
        }),
    };
  }

  // eslint-disable-next-line @typescript-eslint/require-await -- 本物と同じく、必ず後で答える
  async #call<T>(method: Method, handle: () => T): Promise<T> {
    if (this.offline) throw new LibraryError('unreachable');
    const index = this.#faults.findIndex((fault) => fault.method === method);
    const [fault] = index === -1 ? [] : this.#faults.splice(index, 1);
    if (fault && !fault.after) throw new LibraryError(fault.code);
    const result = handle();
    if (fault) throw new LibraryError(fault.code);
    return result;
  }
}

/** メモリに置く、端末の控え */
export class MemoryLibraryStore implements LibraryStore {
  readonly vaults = new Map<
    string,
    { position: Position | null; products: Map<string, HeldProduct> }
  >();
  broken = false;

  accounts = () => [...new Set([...this.vaults.keys()].map((key) => key.split(' ')[0]))];
  held = () => [...this.vaults.values()].flatMap(({ products }) => [...products.values()]);

  retain(accountIds: readonly string[]) {
    return this.#run(() => {
      for (const key of this.vaults.keys()) {
        if (!accountIds.includes(key.split(' ')[0] ?? '')) this.vaults.delete(key);
      }
    });
  }

  admit(accountId: string, vaultIds: readonly string[]) {
    return this.#run(() => {
      for (const id of vaultIds) {
        const key = `${accountId} ${id}`;
        if (!this.vaults.has(key)) this.vaults.set(key, { position: null, products: new Map() });
      }
    });
  }

  load(accountId: string, vaultId: string) {
    return this.#run(() => {
      const vault = this.vaults.get(`${accountId} ${vaultId}`);
      return structuredClone({
        position: vault?.position ?? null,
        products: [...(vault?.products.values() ?? [])],
      });
    });
  }

  update(...[accountId, vaultId, ids, change]: Parameters<LibraryStore['update']>) {
    return this.#run(() => {
      const vault = this.vaults.get(`${accountId} ${vaultId}`);
      if (!vault) return;
      const products = [...vault.products.values()].filter(
        ({ id }) => ids === 'all' || ids.includes(id),
      );
      const next = structuredClone(change({ position: vault.position, products }));
      if (!next) return;
      vault.position = next.position;
      for (const id of next.remove) vault.products.delete(id);
      for (const { id, copy, unread } of next.put) vault.products.set(id, { id, copy, unread });
    });
  }

  // eslint-disable-next-line @typescript-eslint/require-await -- 本物と同じく、必ず後で答える
  async #run<T>(work: () => T): Promise<T> {
    if (this.broken) throw new Error('broken');
    return work();
  }
}

/** 1 つの端末。`remembered` は、鍵を置いているアカウント */
export class FakeDevice {
  readonly store = new MemoryLibraryStore();
  readonly lostSessions: true[] = [];
  remembered: readonly string[] | null;
  readonly #server: FakeLibraryServer;

  constructor(server: FakeLibraryServer, remembered: readonly string[] | null) {
    this.#server = server;
    this.remembered = remembered;
  }

  tab(): Library {
    return createLibrary({
      api: this.#server.api,
      store: this.store,
      withRemembered: (work) => work(this.remembered),
      sessionLost: () => this.lostSessions.push(true),
      now: () => this.#server.time,
    });
  }

  /** 開いて、受け取り終わるまで待つ */
  async open(account: LibraryAccount): Promise<Library> {
    const library = this.tab();
    library.open(account);
    await library.sync();
    return library;
  }
}

export async function newAccount(accountId: string): Promise<LibraryAccount> {
  const key = await importVaultKey(generateVaultKey());
  const vaults = [{ id: crypto.randomUUID(), keyVersion: 1, key }];
  return { accountId, remembered: true, vaults };
}

export const names = (library: Library): string[] =>
  library
    .state()
    .entries.map(({ product }) => product.name)
    .sort();

/** 1 つだけある製品 */
export function only(library: Library) {
  const [entry, ...others] = library.state().entries;
  if (!entry || others.length > 0) throw new Error('製品が 1 つではない');
  return entry;
}

export const text = (bytes: Bytes): string => new TextDecoder().decode(bytes);
