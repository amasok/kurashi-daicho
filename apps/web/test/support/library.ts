// 製品の application のテストの道具。サーバーと端末の控えの代わり。製品は架空のもの
import {
  type Bytes,
  encryptRecord,
  generateVaultKey,
  importVaultKey,
  recordKeyFromVaultKey,
} from '@torisetsu/crypto';
import {
  type HeldProduct,
  type LibraryApi,
  LibraryError,
  type LibraryErrorCode,
  type LibraryStore,
  type ListOrder,
  type Pending,
  type Position,
  type ProductState,
  type ProductWrite,
  type StoredVault,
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

/** 決まりに合わない記録も、正しい鍵で暗号化する */
export async function sealJson(
  { vaults: [vault] }: LibraryAccount,
  id: string,
  version: number,
  json: string,
): Promise<Bytes> {
  if (!vault) throw new Error('保管庫がない');
  const context = { vault: vault.id, keyVersion: 1, type: 'product', id, version };
  return encryptRecord(
    await recordKeyFromVaultKey(vault.key),
    context,
    new TextEncoder().encode(json),
  );
}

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
  /** 要求を受け取るたびに、答える前に呼ぶ */
  before: ((method: Method) => unknown) | null = null;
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

  /** ほかの端末が、この版を書いた */
  async write(account: LibraryAccount, id: string, version: number, json: string) {
    const record = await sealJson(account, id, version, json);
    const state = { id, version, changedAt: this.time, keyVersion: 1, record, deletedAt: null };
    this.place(state);
  }

  /** 次の 1 回が届いたら知らせ、`release` まで答えを止める */
  hold(method: Method) {
    const reached = Promise.withResolvers<undefined>();
    const released = Promise.withResolvers<undefined>();
    this.before = (called) => {
      if (called !== method) return;
      this.before = null;
      reached.resolve(undefined);
      return released.promise;
    };
    return {
      reached: reached.promise,
      release: () => {
        released.resolve(undefined);
      },
    };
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

  async #call<T>(method: Method, handle: () => T): Promise<T> {
    await this.before?.(method);
    if (this.offline) throw new LibraryError('unreachable');
    const index = this.#faults.findIndex((fault) => fault.method === method);
    const [fault] = index === -1 ? [] : this.#faults.splice(index, 1);
    if (fault && !fault.after) throw new LibraryError(fault.code);
    const result = handle();
    if (fault) throw new LibraryError(fault.code);
    return result;
  }
}

type StoredCopy = Omit<HeldProduct, 'pending'>;

/** メモリに置く、端末の控えと送信待ち */
export class MemoryLibraryStore implements LibraryStore {
  readonly vaults = new Map<
    string,
    { position: Position | null; products: Map<string, StoredCopy>; order?: ListOrder }
  >();
  /** 鍵は「アカウント 保管庫 製品」 */
  readonly outbox = new Map<string, Pending>();
  broken = false;
  /** 読めるが、書けない */
  full = false;

  accounts = () => [...new Set([...this.vaults.keys()].map((key) => key.split(' ')[0]))];
  held = () => [...this.vaults.values()].flatMap(({ products }) => [...products.values()]);
  pending = () => [...this.outbox.values()];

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

  load(...[accountId, vaultId, ids]: Parameters<LibraryStore['load']>) {
    return this.#run(() => structuredClone(this.#read(`${accountId} ${vaultId}`, ids)));
  }

  update(...[accountId, vaultId, ids, change]: Parameters<LibraryStore['update']>) {
    return this.#run(() => {
      const key = `${accountId} ${vaultId}`;
      const stored = this.#read(key, ids);
      const vault = this.vaults.get(key);
      const next = stored && structuredClone(change(stored));
      if (!vault || !next) return false;
      if (this.full) throw new Error('full');
      vault.position = next.position;
      for (const id of next.remove) vault.products.delete(id);
      for (const { id, copy, unread, pending } of next.put) {
        if (copy ?? unread) vault.products.set(id, { id, copy, unread });
        else vault.products.delete(id);
        if (pending) this.outbox.set(`${key} ${id}`, pending);
        else this.outbox.delete(`${key} ${id}`);
      }
      return true;
    });
  }

  order(accountId: string) {
    return this.#run(() => this.#vaultsOf(accountId)[0]?.order ?? null);
  }

  keepOrder(accountId: string, order: ListOrder) {
    return this.#run(() => {
      for (const vault of this.#vaultsOf(accountId)) vault.order = order;
    });
  }

  unsent() {
    return this.#run(() =>
      [...this.outbox].map(([key, pending]) => {
        const [accountId = '', vaultId = '', id = ''] = key.split(' ');
        return structuredClone({ accountId, vaultId, id, pending });
      }),
    );
  }

  discard(accountId: string, revisions: readonly string[]) {
    return this.#run(() => {
      for (const [key, { revision }] of this.outbox) {
        if (key.startsWith(`${accountId} `) && revisions.includes(revision)) {
          this.outbox.delete(key);
        }
      }
    });
  }

  #vaultsOf = (accountId: string) =>
    [...this.vaults].flatMap(([key, vault]) => (key.startsWith(`${accountId} `) ? [vault] : []));

  #read(key: string, ids: readonly string[] | 'all'): StoredVault | null {
    const vault = this.vaults.get(key);
    if (!vault) return null;
    const waiting = new Map(
      [...this.outbox].flatMap(([name, pending]) =>
        name.startsWith(`${key} `) ? [[name.slice(key.length + 1), pending] as const] : [],
      ),
    );
    const all = [...new Set([...vault.products.keys(), ...waiting.keys()])];
    const products = all
      .filter((id) => ids === 'all' || ids.includes(id))
      .map((id) => ({
        ...(vault.products.get(id) ?? { id, copy: null, unread: null }),
        pending: waiting.get(id) ?? null,
      }));
    return { position: vault.position, products };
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
  /** 後でもう一度送る予定。時間は進まないので、`retry` で起こす */
  readonly timers = new Map<symbol, { delay: number; work: () => void }>();
  remembered: readonly string[] | null;
  readonly #server: FakeLibraryServer;
  readonly #tabs = new Set<() => void>();
  readonly #libraries = new Set<Library>();
  #sending: Promise<unknown> = Promise.resolve();

  constructor(server: FakeLibraryServer, remembered: readonly string[] | null) {
    this.#server = server;
    this.remembered = remembered;
  }

  /** @param replaced 途中で手を入れるもの */
  tab(replaced: { api?: LibraryApi; store?: LibraryStore } = {}): Library {
    let own: (() => void) | undefined;
    const library = createLibrary({
      api: this.#server.api,
      store: this.store,
      withRemembered: (work) => work(this.remembered),
      sendAlone: (work) => {
        const turn = this.#sending.then(work);
        this.#sending = turn.catch(() => undefined);
        return turn;
      },
      tabs: {
        announce: () => {
          for (const listener of this.#tabs) if (listener !== own) listener();
        },
        listen: (listener) => {
          own = listener;
          this.#tabs.add(listener);
        },
      },
      later: (delay, work) => {
        const key = Symbol('timer');
        this.timers.set(key, { delay, work });
        return () => this.timers.delete(key);
      },
      keepStorage: () => undefined,
      sessionLost: () => this.lostSessions.push(true),
      now: () => this.#server.time,
      ...replaced,
    });
    this.#libraries.add(library);
    return library;
  }

  /** 開いて、受け取り終わるまで待つ */
  async open(account: LibraryAccount): Promise<Library> {
    const library = this.tab();
    library.open(account);
    await library.sync();
    await this.idle();
    return library;
  }

  /** 待っていた送り直しを、いま始める */
  async retry(): Promise<void> {
    const due = [...this.timers.values()];
    this.timers.clear();
    for (const { work } of due) work();
    await this.idle();
  }

  /** どのタブも、送り終わって、受け取り終わるまで待つ */
  async idle(): Promise<void> {
    for (let quiet = 0; quiet < 3; quiet += 1) {
      const before = this.#sending;
      await before;
      await new Promise((resolve) => setTimeout(resolve, 0));
      const receiving = [...this.#libraries].some((library) => library.state().receiving);
      if (receiving || before !== this.#sending) quiet = -1;
    }
  }
}

/** 送り終わって、その結果を受け取り終わるまで待つ */
export async function flush(library: Library): Promise<void> {
  await library.flush();
  await library.sync({ fresh: true });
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
