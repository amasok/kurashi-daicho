// メモリの中だけの IndexedDB。画面が使う所だけを作り、失敗を好きな所で起こせる。
// 本物のブラウザでの動きは e2e が確かめる
type Key = string | readonly Key[];
type Rows = { key: Key; value: unknown }[];
type Stores = Map<string, Rows>;
type FailureName = 'QuotaExceededError' | 'UnknownError' | 'VersionError';

/** 仕様の順。文字列は、並びより先 */
function compare(a: Key, b: Key): number {
  if (typeof a === 'string') return typeof b !== 'string' || a < b ? -1 : a === b ? 0 : 1;
  if (typeof b === 'string') return 1;
  for (const [index, one] of a.entries()) {
    const other = b[index];
    if (other === undefined) return 1;
    const order = compare(one, other);
    if (order !== 0) return order;
  }
  return a.length - b.length;
}

class FakeRange {
  readonly #lower: Key;
  readonly #upper: Key;
  constructor(lower: Key, upper: Key) {
    this.#lower = lower;
    this.#upper = upper;
  }
  static bound = (lower: Key, upper: Key) => new FakeRange(lower, upper);
  has = (key: Key) => compare(key, this.#lower) >= 0 && compare(key, this.#upper) <= 0;
}

interface FakeRequest {
  result?: unknown;
  error?: DOMException;
  transaction?: { abort: () => void };
  onsuccess?: () => void;
  onerror?: (event: { preventDefault: () => void }) => void;
  onupgradeneeded?: () => void;
}
const event = { preventDefault: () => undefined };
const soon = (work: () => void) => void setTimeout(work, 0);
const copyOf = (stores: Stores): Stores =>
  new Map([...stores].map(([name, rows]) => [name, [...rows]]));

class FakeTransaction {
  oncomplete?: () => void;
  onabort?: () => void;
  readonly #db: FakeIndexedDb;
  readonly #name: string;
  readonly #isReadOnly: boolean;
  readonly #scope: readonly string[];
  /** 始まるまでは空。先に始まった書き込みが終わってから写す */
  #work: Stores = new Map();
  #release: () => void = () => undefined;
  readonly #waiting: { request: FakeRequest; run: () => unknown }[] = [];
  #state: 'active' | 'finished' = 'active';

  constructor(db: FakeIndexedDb, name: string, scope: readonly string[], isReadOnly: boolean) {
    this.#db = db;
    this.#name = name;
    this.#isReadOnly = isReadOnly;
    this.#scope = scope;
    // 本物と同じく、ないまとまりは指せない
    if (scope.some((store) => !db.storesOf(name).has(store))) {
      throw new DOMException('', 'NotFoundError');
    }
    // 同じ DB の書き込みは、重ねずに順に進める
    void db.turn(
      name,
      () =>
        new Promise<void>((release) => {
          this.#release = release;
          this.#work = copyOf(db.storesOf(name));
          if (this.#state === 'finished') release();
          else
            soon(() => {
              this.#next();
            });
        }),
    );
  }

  objectStore(name: string) {
    if (!this.#scope.includes(name)) throw new DOMException(name, 'NotFoundError');
    // 中身は、始まった後に読む
    const rowsOf = () => this.#work.get(name) ?? [];
    const at = (key: Key) => rowsOf().findIndex((row) => compare(row.key, key) === 0);
    const remove = (key: Key) => {
      const index = at(key);
      if (index >= 0) rowsOf().splice(index, 1);
    };
    const write = (run: () => void) => {
      if (this.#isReadOnly) throw new DOMException('', 'ReadOnlyError');
      return this.#ask(run);
    };
    return {
      get: (key: Key) => this.#ask(() => structuredClone(rowsOf()[at(key)]?.value)),
      getAll: (range: FakeRange) =>
        this.#ask(() =>
          rowsOf()
            .filter(({ key }) => range.has(key))
            .sort((a, b) => compare(a.key, b.key))
            .map(({ value }) => structuredClone(value)),
        ),
      count: (key: Key) => this.#ask(() => (at(key) >= 0 ? 1 : 0)),
      put: (value: unknown, key: Key) => {
        const copy: unknown = structuredClone(value);
        return write(() => {
          const refused = this.#db.refusePut?.(key);
          if (refused) throw new DOMException('', refused);
          remove(key);
          rowsOf().push({ key, value: copy });
        });
      },
      delete: (key: Key) =>
        write(() => {
          remove(key);
        }),
      clear: () =>
        write(() => {
          rowsOf().length = 0;
        }),
    };
  }

  abort(): void {
    if (this.#state === 'finished') throw new DOMException('', 'InvalidStateError');
    this.#state = 'finished';
    this.#release();
    for (const { request } of this.#waiting.splice(0)) {
      request.error = new DOMException('', 'AbortError');
      request.onerror?.(event);
    }
    soon(() => this.onabort?.());
  }

  #ask(run: () => unknown): FakeRequest {
    if (this.#state === 'finished') throw new DOMException('', 'TransactionInactiveError');
    const request: FakeRequest = {};
    this.#waiting.push({ request, run });
    return request;
  }

  /** 1 つずつ答える。答えた後に、次の頼みがなければ書き終える */
  #next(): void {
    if (this.#state === 'finished') return;
    if (this.#db.isCut) {
      this.abort();
      return;
    }
    const asked = this.#waiting.shift();
    if (!asked) {
      if (this.#db.refuseCommit) {
        this.abort();
        return;
      }
      this.#state = 'finished';
      if (!this.#isReadOnly) this.#db.replace(this.#name, this.#work);
      this.#release();
      this.oncomplete?.();
      return;
    }
    const { request, run } = asked;
    try {
      request.result = run();
    } catch (error) {
      request.error = error as DOMException;
      request.onerror?.(event);
      // 止めなかった失敗は、全体をなかったことにする
      this.abort();
      return;
    }
    request.onsuccess?.();
    soon(() => {
      this.#next();
    });
  }
}

export class FakeIndexedDb {
  readonly #databases = new Map<string, { version: number; stores: Stores }>();
  readonly #turns = new Map<string, Promise<void>>();
  /** 閉じていない接続の数 */
  opened = 0;
  refuseOpen: FailureName | null = null;
  /** 失敗にするなら、その名前を返す */
  refusePut: ((key: Key) => FailureName | undefined) | null = null;
  /** 頼みはすべて通り、書き終えるところで失敗する */
  refuseCommit = false;
  /** ブラウザが、使っている途中の接続を閉じた */
  isCut = false;

  /** 頼みに答える前に 1 回だけ、新しい版の画面が DB の形を変えようとする */
  isUpgradeWaiting = false;
  /** 上の頼みに応じて、読み終える前に閉じた接続の数 */
  gaveWay = 0;

  /** `indexedDB` と `IDBKeyRange` の代わりに置く */
  readonly globals = {
    indexedDB: { open: (name: string, version?: number) => this.#open(name, version) },
    IDBKeyRange: FakeRange,
  };

  get names(): string[] {
    return [...this.#databases.keys()];
  }

  /** その DB で、前の順番が終わってから `work` を始める */
  turn(name: string, work: () => Promise<void>): Promise<void> {
    const next = (this.#turns.get(name) ?? Promise.resolve()).then(work);
    this.#turns.set(name, next);
    return next;
  }

  storesOf(name: string): Stores {
    const found = this.#databases.get(name);
    if (!found) throw new Error(`${name} がない`);
    return found.stores;
  }

  /** 前の版や、壊れた画面が残したもの */
  seed(name: string, version: number, stores: Readonly<Record<string, readonly [Key, unknown][]>>) {
    const rows = Object.entries(stores).map(
      ([store, all]) => [store, all.map(([key, value]) => ({ key, value }))] as const,
    );
    this.#databases.set(name, { version, stores: new Map(rows) });
  }

  /** 置いてあるもの。鍵の順 */
  rows(name: string, store: string): [Key, unknown][] {
    return (this.storesOf(name).get(store) ?? [])
      .toSorted((a, b) => compare(a.key, b.key))
      .map(({ key, value }) => [key, value]);
  }

  replace(name: string, stores: Stores): void {
    const found = this.#databases.get(name);
    if (found) found.stores = stores;
  }

  #open(name: string, version?: number): FakeRequest {
    const request: FakeRequest = {};
    soon(() => {
      const found = this.#databases.get(name);
      const isTooNew = found && version !== undefined && found.version > version;
      const refused = isTooNew ? 'VersionError' : this.refuseOpen;
      if (refused) {
        request.error = new DOMException('', refused);
        request.onerror?.(event);
        return;
      }
      if (!found || (version !== undefined && found.version < version)) {
        if (!this.#upgrade(request, name, version ?? 1)) return;
      }
      this.opened += 1;
      request.result = this.#connection(name);
      request.onsuccess?.();
    });
    return request;
  }

  /** @returns 途中でやめたら false */
  #upgrade(request: FakeRequest, name: string, version: number): boolean {
    const stores: Stores = copyOf(this.#databases.get(name)?.stores ?? new Map<string, Rows>());
    const outcome = { isAborted: false };
    request.transaction = {
      abort: () => {
        outcome.isAborted = true;
      },
    };
    request.result = { createObjectStore: (store: string) => stores.set(store, []) };
    request.onupgradeneeded?.();
    if (outcome.isAborted) {
      request.error = new DOMException('', 'AbortError');
      request.onerror?.(event);
      return false;
    }
    this.#databases.set(name, { version, stores });
    return true;
  }

  #connection(name: string) {
    let isOpen = true;
    const connection: {
      onversionchange?: () => void;
      transaction: (stores: string[], mode: IDBTransactionMode) => FakeTransaction;
      close: () => void;
    } = {
      transaction: (stores: string[], mode: IDBTransactionMode) => {
        if (!isOpen) throw new DOMException('', 'InvalidStateError');
        const transaction = new FakeTransaction(this, name, stores, mode === 'readonly');
        if (this.isUpgradeWaiting) {
          this.isUpgradeWaiting = false;
          const before = this.opened;
          connection.onversionchange?.();
          this.gaveWay += before - this.opened;
        }
        return transaction;
      },
      close: () => {
        if (isOpen) this.opened -= 1;
        isOpen = false;
      },
    };
    return connection;
  }
}
