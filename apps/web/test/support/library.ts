// 製品の application のテストの道具。サーバーと端末の控えの代わり。製品は架空のもの
import {
  type Bytes,
  encryptRecord,
  generateVaultKey,
  importVaultKey,
  recordKeyFromVaultKey,
} from '@torisetsu/crypto';
import type {
  ExportItem,
  Exporting,
  VaultExport,
} from '../../src/contexts/library/application/export.ts';
import { chunksOf } from '../../src/contexts/library/application/files.ts';
import { contentMark } from '../../src/contexts/library/application/held.ts';
import type { PdfPort } from '../../src/contexts/library/application/pdf.ts';
import type { PhotoPort } from '../../src/contexts/library/application/photo.ts';
import {
  type HeldProduct,
  type KeptPreferences,
  ImageRefused,
  type LibraryApi,
  LibraryError,
  type LibraryErrorCode,
  type LibraryStore,
  ManualRefused,
  type Pending,
  type Position,
  type ProductState,
  type SealedProfile,
  type SignalPort,
  type ProductMove,
  type ProductWrite,
  type StoredVault,
  type VaultPlace,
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
import { unzip } from './zip.ts';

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
  const context = { vault: vault.id, keyVersion: vault.keyVersion, type: 'product', id, version };
  return encryptRecord(
    await recordKeyFromVaultKey(vault.key),
    context,
    new TextEncoder().encode(json),
  );
}

/** 本物と同じ決まりで答える、1 つの保管庫だけのサーバー */
export class FakeLibraryServer {
  generation = 1;
  /** 保管庫の、いまの鍵の版 */
  keyVersion = 1;
  products = new Map<string, ProductState>();
  /** 受け付けた送信 */
  readonly writes = new Map<string, ProductWrite>();
  readonly sent: ProductWrite[] = [];
  /** 本物と同じく、暗号文と、付いている製品だけを持つ */
  readonly files = new Map<
    string,
    { bytes: number; chunks: Map<number, Bytes>; product: string | null }
  >();
  /** 受け取った断片。「ファイル 番号」 */
  readonly putChunks: string[] = [];
  readonly gotChunks: string[] = [];
  readonly lists: number[] = [];
  pageSize = 100;
  time = 1_800_000_000_000;
  offline = false;
  /** 公式サイトの、画像の候補 */
  readonly sites = new Map<string, () => readonly string[]>();
  /** 説明書と画像の取得元。例外を投げれば、その理由で断る。null なら、途中で切れる */
  readonly sources = new Map<string, () => Bytes | null>();
  /** 取りに行った URL */
  readonly fetched: string[] = [];
  /** 要求を受け取るたびに、答える前に呼ぶ */
  before: ((method: Method) => unknown) | null = null;
  /** 移す先のサーバー。保管庫が 1 つだけのテストでは、移せない */
  destination: (vaultId: string) => FakeLibraryServer | null = () => null;
  /** 受け付けた移すこと */
  readonly moves: ProductMove[] = [];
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
    const keyVersion = account.vaults[0]?.keyVersion ?? 1;
    const state = { id, version, changedAt: this.time, keyVersion, record, deletedAt: null };
    this.place(state);
  }

  /** ほかの端末が送り終えたファイル。中身は使わない */
  attach(product: string, ...ids: string[]) {
    for (const id of ids) {
      this.files.set(id, { bytes: 1, chunks: new Map([[0, new Uint8Array(1)]]), product });
    }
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
            answeredAt: this.time,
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
          if (keyVersion !== this.keyVersion) throw new LibraryError('vault-key-changed');
          const lacking = (
            isLacking: (file: { bytes: number; chunks: Map<number, Bytes> }) => boolean,
          ) =>
            write.fileIds.filter((fileId) => {
              const file = this.files.get(fileId);
              return file && isLacking(file);
            });
          const missing = write.fileIds.filter((fileId) => !this.files.has(fileId));
          if (missing.length > 0) throw new LibraryError('files-missing', missing);
          const incomplete = lacking(
            ({ bytes, chunks }) => chunks.size < chunksOf({ id: '', bytes }),
          );
          if (incomplete.length > 0) throw new LibraryError('files-incomplete', incomplete);
          for (const [fileId, file] of this.files) {
            if (write.fileIds.includes(fileId)) file.product = id;
            else if (file.product === id) file.product = null;
          }
          this.writes.set(write.writeId, write);
          // 本物と同じく、消した日時は、消した後に書き直しても変わらない
          const deletedAt = deleted ? (current?.deletedAt ?? this.time) : null;
          const version = baseVersion + 1;
          const createdBy = current?.createdBy;
          const next = { id, version, changedAt: this.time, keyVersion, record, deletedAt };
          this.place({ ...next, createdBy } as never);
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
      move: (_vaultId, move) =>
        this.#call('move', () => {
          const { productId: id, generation, version, to } = move;
          if (generation !== this.generation) throw new LibraryError('generation-changed');
          const current = this.products.get(id);
          // 送り直しなら、もう移してある
          if (current?.record === null && current.movedTo?.productId === to.productId) {
            return 'already-moved';
          }
          if (!current || current.record === null || current.version !== version) {
            throw new LibraryError('version-conflict');
          }
          const target = this.destination(to.vaultId);
          if (!target || target.products.has(to.productId)) throw new LibraryError('trouble');
          if (target.keyVersion !== to.keyVersion) throw new LibraryError('vault-key-changed');
          this.moves.push(move);
          target.place({
            ...{ id: to.productId, version: 1, changedAt: this.time, deletedAt: null },
            ...{ keyVersion: to.keyVersion, record: to.record },
          });
          for (const [fileId, file] of this.files) {
            if (file.product !== id) continue;
            this.files.delete(fileId);
            target.files.set(fileId, { ...file, product: to.productId });
          }
          const { vaultId, productId } = to;
          this.place({
            ...{ id, version: version + 1, changedAt: this.time, record: null },
            movedTo: { vaultId, productId },
          } as never);
          return 'moved';
        }),
      registerFile: (_vaultId, { id, bytes }) =>
        this.#call('registerFile', () => {
          const file = this.files.get(id);
          if (file && file.bytes !== bytes) throw new LibraryError('file-id-taken');
          if (!file) this.files.set(id, { bytes, chunks: new Map(), product: null });
        }),
      arrivedChunks: (fileId) =>
        this.#call('arrivedChunks', () => [...this.#file(fileId).chunks.keys()]),
      putChunk: (fileId, index, chunk) =>
        this.#call('putChunk', () => {
          this.#file(fileId).chunks.set(index, chunk);
          this.putChunks.push(`${fileId} ${String(index)}`);
        }),
      chunk: (fileId, index, bytes) =>
        this.#call('chunk', () => {
          this.gotChunks.push(`${fileId} ${String(index)}`);
          const { chunks, product } = this.#file(fileId);
          const chunk = chunks.get(index);
          // 製品に付いていないものは、渡さない
          if (!chunk || product === null) throw new LibraryError('file-missing');
          if (chunk.length !== bytes) throw new LibraryError('trouble');
          return chunk;
        }),
      removeFile: (fileId) =>
        this.#call('removeFile', () => {
          if (this.#file(fileId).product !== null) throw new LibraryError('file-in-use');
          this.files.delete(fileId);
        }),
      usage: () =>
        this.#call('usage', () => ({
          files: {
            usedBytes: [...this.files.values()].reduce((total, { bytes }) => total + bytes, 0),
            limitBytes: 1_000_000_000,
            count: this.files.size,
            limitCount: 1000,
          },
        })),
      manual: (url) =>
        this.#call('manual', () => {
          this.fetched.push(url);
          const source = this.sources.get(url);
          if (!source) throw new ManualRefused('not_found', false);
          return source();
        }),
      siteImages: (url) =>
        this.#call('siteImages', () => {
          this.fetched.push(url);
          const site = this.sites.get(url);
          if (!site) throw new ImageRefused('not_found', false);
          return site();
        }),
      siteImage: (url) =>
        this.#call('siteImage', () => {
          this.fetched.push(url);
          const source = this.sources.get(url);
          if (!source) throw new ImageRefused('not_found', false);
          return source();
        }),
    };
  }

  #file(id: string) {
    const file = this.files.get(id);
    if (!file) throw new LibraryError('file-missing');
    return file;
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

/** 画素を扱うところは、ブラウザのテストで確かめる */
export const noPhotos: PhotoPort = {
  render: () => Promise.reject(new Error('使わない')),
  thumbnail: () => Promise.reject(new Error('使わない')),
};

/** 部屋は、ブラウザのテストで確かめる。どの PDF も 3 ページと答える */
export const noPdf: PdfPort = { countPages: () => Promise.resolve(3) };

type StoredCopy = Omit<HeldProduct, 'pending'>;

/** メモリに置く、端末の控えと送信待ち */
export class MemoryLibraryStore implements LibraryStore {
  readonly vaults = new Map<
    string,
    {
      position: Position | null;
      products: Map<string, StoredCopy>;
      chosen?: Partial<KeptPreferences>;
      renewals?: { day: number; count: number };
      profile?: SealedProfile;
    }
  >();
  /** 鍵は「アカウント 保管庫 製品」 */
  readonly outbox = new Map<string, Pending>();
  broken = false;
  /** 読めるが、書けない */
  full = false;

  /** 鍵は「アカウント 保管庫 ファイル」 */
  readonly files = new Map<
    string,
    { createdAt: number; openedAt: number | null; chunks: Map<number, Bytes> }
  >();
  /** 「端末に置く」を選んだ製品のファイル。鍵は「アカウント 保管庫 製品」 */
  readonly placed = new Map<string, readonly string[]>();
  /** これから空けられる量 (バイト) */
  room = Infinity;

  accounts = () => [...new Set([...this.vaults.keys()].map((key) => key.split(' ')[0]))];
  held = () => [...this.vaults.values()].flatMap(({ products }) => [...products.values()]);
  pending = () => [...this.outbox.values()];

  retain(accountIds: readonly string[]) {
    return this.#run(() => {
      for (const key of this.vaults.keys()) {
        if (!accountIds.includes(key.split(' ')[0] ?? '')) this.vaults.delete(key);
      }
      for (const key of this.placed.keys()) {
        if (!accountIds.includes(key.split(' ')[0] ?? '')) this.placed.delete(key);
      }
      for (const key of this.files.keys()) {
        const [accountId = '', , id = ''] = key.split(' ');
        if (!accountIds.includes(accountId) && !this.#waiting().has(id)) this.files.delete(key);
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
      for (const id of next.files.dropped) this.files.delete(`${key} ${id}`);
      for (const id of next.files.sent) {
        const file = this.files.get(`${key} ${id}`);
        if (file) file.openedAt ??= file.createdAt;
      }
      return true;
    });
  }

  preferences(accountId: string) {
    return this.#run(() => this.#vaultsOf(accountId)[0]?.chosen ?? {});
  }

  keepPreferences(accountId: string, chosen: Partial<KeptPreferences>) {
    return this.#run(() => {
      for (const vault of this.#vaultsOf(accountId)) vault.chosen = { ...vault.chosen, ...chosen };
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
      for (const [key, pending] of this.outbox) {
        if (key.startsWith(`${accountId} `) && revisions.includes(contentMark(pending))) {
          this.outbox.delete(key);
          const [, vaultId = ''] = key.split(' ');
          for (const { id } of pending.files) {
            this.files.delete(`${accountId} ${vaultId} ${id}`);
          }
        }
      }
    });
  }

  forgetVault({ accountId, vaultId }: VaultPlace) {
    return this.#run(() => {
      const prefix = `${accountId} ${vaultId}`;
      const isInside = (key: string) => key.startsWith(`${prefix} `);
      if ([...this.outbox.keys()].some(isInside)) return false;
      for (const rows of [this.files, this.placed]) {
        for (const key of rows.keys()) if (isInside(key)) rows.delete(key);
      }
      this.vaults.delete(prefix);
      return true;
    });
  }

  keepProfile({ accountId, vaultId }: VaultPlace, profile: SealedProfile) {
    return this.#run(() => {
      const vault = this.vaults.get(`${accountId} ${vaultId}`);
      if (vault) vault.profile = profile;
    });
  }

  profile({ accountId, vaultId }: VaultPlace) {
    return this.#run(() => this.vaults.get(`${accountId} ${vaultId}`)?.profile ?? null);
  }

  takeRenewal({ accountId, vaultId }: VaultPlace, day: number, limit: number) {
    return this.#run(() => {
      const vault = this.vaults.get(`${accountId} ${vaultId}`);
      const countOf = (found = vault) => (found?.renewals?.day === day ? found.renewals.count : 0);
      const total = [...this.vaults]
        .filter(([key]) => key.startsWith(`${accountId} `))
        .reduce((sum, [, each]) => sum + countOf(each), 0);
      if (!vault || total >= limit) return false;
      vault.renewals = { day, count: countOf() + 1 };
      return true;
    });
  }

  keepChunk(
    ...[place, { id, openedAt, now }, index, chunk]: Parameters<LibraryStore['keepChunk']>
  ) {
    return this.#run(() => {
      if (!this.vaults.has(`${place.accountId} ${place.vaultId}`)) return false;
      if (this.full) throw new Error('full');
      const key = `${place.accountId} ${place.vaultId} ${id}`;
      const file = this.files.get(key) ?? {
        createdAt: now,
        openedAt,
        chunks: new Map<number, Bytes>(),
      };
      file.chunks.set(index, chunk.slice());
      this.files.set(key, { ...file, openedAt });
      return true;
    });
  }

  chunk({ accountId, vaultId }: VaultPlace, id: string, index: number) {
    return this.#run(
      () => this.files.get(`${accountId} ${vaultId} ${id}`)?.chunks.get(index) ?? null,
    );
  }

  touchFile({ accountId, vaultId }: VaultPlace, id: string, openedAt: number) {
    return this.#run(() => {
      const file = this.files.get(`${accountId} ${vaultId} ${id}`);
      if (file && file.openedAt !== null) file.openedAt = openedAt;
    });
  }

  dropFiles({ accountId, vaultId }: VaultPlace, ids: readonly string[]) {
    return this.#run(() => {
      for (const id of ids) this.files.delete(`${accountId} ${vaultId} ${id}`);
    });
  }

  onDevice({ accountId, vaultId }: VaultPlace) {
    return this.#run(() => {
      const prefix = `${accountId} ${vaultId} `;
      const within = <T>(rows: Map<string, T>) =>
        [...rows].flatMap(([key, value]) =>
          key.startsWith(prefix) ? [[key.slice(prefix.length), value] as const] : [],
        );
      return {
        placed: new Map(within(this.placed)),
        files: new Map(
          within(this.files).map(([id, { chunks }]) => [
            id,
            [...chunks.values()].reduce((sum, { length }) => sum + length, 0),
          ]),
        ),
      };
    });
  }

  place({ accountId, vaultId }: VaultPlace, id: string, fileIds: readonly string[] | null) {
    return this.#run(() => {
      if (!this.vaults.has(`${accountId} ${vaultId}`)) return false;
      if (this.full) throw new Error('full');
      if (fileIds) this.placed.set(`${accountId} ${vaultId} ${id}`, fileIds);
      else this.placed.delete(`${accountId} ${vaultId} ${id}`);
      return true;
    });
  }

  renewPlaced({ accountId, vaultId }: VaultPlace, id: string, fileIds: readonly string[]) {
    return this.#run(() => {
      const key = `${accountId} ${vaultId} ${id}`;
      if (!this.placed.has(key)) return false;
      this.placed.set(key, fileIds);
      return true;
    });
  }

  rehome(...[from, to, fileIds]: Parameters<LibraryStore['rehome']>) {
    return this.#run(() => {
      const [source, target] = [from, to].map((at) => `${at.accountId} ${at.vaultId}`);
      if (!this.vaults.has(target ?? '')) return false;
      const chosen = this.placed.get(`${source ?? ''} ${from.productId}`);
      if (chosen) this.placed.set(`${target ?? ''} ${to.productId}`, chosen);
      this.placed.delete(`${source ?? ''} ${from.productId}`);
      for (const id of new Set([...(chosen ?? []), ...fileIds])) {
        const file = this.files.get(`${source ?? ''} ${id}`);
        if (!file || file.openedAt === null) continue;
        this.files.set(`${target ?? ''} ${id}`, file);
        this.files.delete(`${source ?? ''} ${id}`);
      }
      return true;
    });
  }

  transfer(...[from, to, pending]: Parameters<LibraryStore['transfer']>) {
    return this.#run(() => {
      const before = `${from.accountId} ${from.vaultId} ${from.productId}`;
      const after = `${to.accountId} ${to.vaultId} ${to.productId}`;
      const held = this.outbox.get(before);
      if (!this.vaults.has(`${to.accountId} ${to.vaultId}`)) return false;
      if (held?.revision !== from.revision || this.outbox.has(after)) return false;
      if (this.full) throw new Error('full');
      this.outbox.set(after, structuredClone(pending));
      this.outbox.delete(before);
      for (const { id } of held.files) {
        this.files.delete(`${from.accountId} ${from.vaultId} ${id}`);
      }
      return true;
    });
  }

  trimFiles(limit: number) {
    return this.#run(() => {
      const bytesOf = (chunks: Map<number, Bytes>) =>
        [...chunks.values()].reduce((sum, { length }) => sum + length, 0);
      const chosen = new Set([...this.placed.values()].flat());
      const opened = [...this.files]
        .filter(([key, { openedAt }]) => openedAt !== null && !chosen.has(key.split(' ')[2] ?? ''))
        .sort(([, a], [, b]) => (a.openedAt ?? 0) - (b.openedAt ?? 0));
      let total = opened.reduce((sum, [, { chunks }]) => sum + bytesOf(chunks), 0);
      for (const [key, { chunks }] of opened) {
        if (total <= limit) return;
        total -= bytesOf(chunks);
        this.files.delete(key);
      }
    });
  }

  sweepFiles(accountId: string, before: number) {
    return this.#run(() => {
      for (const [key, { createdAt, openedAt }] of this.files) {
        const [owner, , id = ''] = key.split(' ');
        const isDraft = openedAt === null && !this.#waiting().has(id);
        if (owner === accountId && isDraft && createdAt < before) this.files.delete(key);
      }
    });
  }

  makeRoom(bytes: number) {
    return this.#run(() => bytes <= this.room);
  }

  #waiting = () =>
    new Set([...this.outbox.values()].flatMap(({ files }) => files.map(({ id }) => id)));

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

export const noSignals: SignalPort = {
  accepts: () => Promise.resolve(false),
  written: () => undefined,
  unavailable: () => undefined,
};

/** 1 つの端末。`remembered` は、鍵を置いているアカウント */
export class FakeDevice {
  photos: PhotoPort = noPhotos;
  /** 端末の時計の、サーバーとのずれ */
  skew = 0;
  readonly store = new MemoryLibraryStore();
  /** リマインダーの合図。初めは切 */
  signals: SignalPort = noSignals;
  readonly lostSessions: true[] = [];
  /** 鍵を消してよいと伝わった保管庫 */
  readonly forgotten: string[] = [];
  /** 作った、外へ移した知らせ */
  readonly told: { vaultId: string; name: string | null; title: string }[] = [];
  /** できることや鍵を、聞き直すように頼まれた回数 */
  asked = 0;
  /** 後でもう一度送る予定。時間は進まないので、`retry` で起こす */
  readonly timers = new Map<symbol, { delay: number; work: () => void }>();
  remembered: readonly string[] | null;
  readonly #server: FakeLibraryServer;
  readonly #tabs = new Set<() => void>();
  readonly #libraries = new Set<Library>();
  #sending: Promise<unknown> = Promise.resolve();
  #placing: Promise<unknown> = Promise.resolve();
  #fetching: Promise<unknown> = Promise.resolve();

  constructor(server: FakeLibraryServer, remembered: readonly string[] | null) {
    this.#server = server;
    this.remembered = remembered;
  }

  /** @param replaced 途中で手を入れるもの */
  tab(
    replaced: { api?: LibraryApi; store?: LibraryStore; pdf?: PdfPort; photos?: PhotoPort } = {},
  ): Library {
    let own: (() => void) | undefined;
    const library = createLibrary({
      api: this.#server.api,
      signals: this.signals,
      store: this.store,
      withRemembered: (work) => work(this.remembered),
      sendAlone: (work) => {
        const turn = this.#sending.then(work);
        this.#sending = turn.catch(() => undefined);
        return turn;
      },
      placeAlone: (work) => {
        const turn = this.#placing.then(work);
        this.#placing = turn.catch(() => undefined);
        return turn;
      },
      manualAlone: (work) => {
        const turn = this.#fetching.then(work);
        this.#fetching = turn.catch(() => undefined);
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
      movedOutEvent: (vault, name, title) => {
        this.told.push({ vaultId: vault.id, name, title });
        const content = new Uint8Array(1);
        return Promise.resolve({ id: crypto.randomUUID(), keyVersion: vault.keyVersion, content });
      },
      photos: this.photos,
      pdf: noPdf,
      keepStorage: () => undefined,
      vaultsEnded: (_accountId, ids) => this.forgotten.push(...ids),
      accessChanged: () => (this.asked += 1),
      sessionLost: () => this.lostSessions.push(true),
      now: () => this.#server.time + this.skew,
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
      const placing = this.#placing;
      const fetching = this.#fetching;
      await Promise.all([before, placing, fetching]);
      await new Promise((resolve) => setTimeout(resolve, 0));
      const receiving = [...this.#libraries].some((library) => library.state().receiving);
      const moved = [before, placing, fetching].some(
        (turn, index) => turn !== [this.#sending, this.#placing, this.#fetching][index],
      );
      if (receiving || moved) quiet = -1;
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

export const text = (bytes: Bytes | undefined): string => new TextDecoder().decode(bytes);

/** 書き出し終わるまで、すべての ZIP を作る */
export async function exportedBy(exporting: Exporting) {
  const files = new Map<string, Bytes>();
  const parts: string[] = [];
  for (;;) {
    const { name, blob, result } = await exporting.next(new AbortController().signal);
    parts.push(name);
    for (const [path, bytes] of unzip(new Uint8Array(await blob.arrayBuffer())))
      files.set(path, bytes);
    if (!result) continue;
    /** 保管庫ごとのものを、つなげる */
    const every = (end: string) =>
      [...files].flatMap(([path, bytes]) => (path.endsWith(end) ? [text(bytes)] : [])).join('\n');
    return {
      ...{ ...result, parts, files },
      ...{ json: every('/products.json'), csv: every('/products.csv') },
    };
  }
}

/** 自分だけの保管庫の中身として書き出す */
export const personalOnly = (items: readonly ExportItem[]): VaultExport[] => [
  { name: '自分', kind: 'personal', items },
];
