import { DELETED_LIFETIME, type Product } from '@torisetsu/domain/library';
import type { OpenedVault } from '../../vault/index.ts';
import { type Attempt, type Base, isConflict, mayHaveWritten } from './attempt.ts';
import { createEditor, type ProductEditor } from './editor.ts';
import { discard, receive, receiveAll, type Received, replaceAll, written } from './held.ts';
import {
  type HeldProduct,
  LibraryError,
  type LibraryErrorCode,
  type LibraryPorts,
  type Position,
  type ProductState,
  type StoredChange,
  type StoredVault,
} from './ports.ts';
import {
  type OpenedProduct,
  openRecord,
  type RecordVault,
  recordVault,
  sealRecord,
} from './records.ts';
import {
  CLOSED,
  isDeleted,
  type LibraryState,
  type ProductEntry,
  type WriteProblem,
} from './state.ts';

/** 記録の暗号文の上限 (バイト)。サーバーの 32 KiB より小さくし、消す印の分を空けておく */
const MAX_RECORD_BYTES = 31 * 1024;

export interface LibraryAccount {
  readonly accountId: string;
  /** この端末を覚えている。覚えなければ、端末には何も置かない */
  readonly remembered: boolean;
  readonly vaults: readonly OpenedVault[];
}

/** メモリに置く、開いた製品 */
interface Shown extends HeldProduct {
  readonly entry: ProductEntry | null;
}

interface Vault extends RecordVault {
  position: Position | null;
  products: ReadonlyMap<string, Shown>;
}

/** 開いているアカウント。閉じたら、待っていた処理の結果はすべて捨てる */
interface Opened {
  readonly account: LibraryAccount;
  vaults: readonly Vault[];
  /** 端末の控えを開き終わった */
  ready: Promise<void>;
  /** 端末に控えを置けるようになった。置かない人なら false */
  storable: Promise<boolean | 'failed'>;
}

export type Library = ReturnType<typeof createLibrary>;

/**
 * 製品の一覧と、端末の控え。画面はこの状態を映すだけにする。
 *
 * - 受け取った記録は、開いて確かめてから控えに置く
 * - 中身はメモリにだけ置き、アカウントが閉じたら捨てる
 */
export function createLibrary(ports: LibraryPorts) {
  const { api, store, now } = ports;
  const listeners = new Set<() => void>();
  let state = CLOSED;
  let opened: Opened | null = null;
  let receiving: Promise<LibraryErrorCode | null> | null = null;
  /** 消す・戻すのうち、応答が届いていないもの */
  const unanswered = new Map<string, Attempt>();

  const update = (change: Partial<LibraryState>) => {
    state = { ...state, ...change };
    for (const listener of listeners) listener();
  };

  function show({ vaults }: Opened, change: Partial<LibraryState> = {}): void {
    const products = vaults.flatMap((vault) => [...vault.products.values()]);
    update({
      ...change,
      entries: products.flatMap(({ entry }) => entry ?? []),
      complete: vaults.length > 0 && vaults.every(({ position }) => position?.complete),
      unread: products.filter(({ unread }) => unread !== null).length,
    });
  }

  const find = (id: string) => state.entries.find((entry) => entry.id === id) ?? null;

  function open(account: LibraryAccount): void {
    if (opened && sameAccount(opened.account, account)) return;
    close();
    const mine: Opened = {
      account,
      vaults: [],
      ready: Promise.resolve(),
      storable: prepareStore(account),
    };
    opened = mine;
    update({ ...CLOSED, status: 'opening' });
    mine.ready = openHeld(mine);
    void mine.storable.then((storable) => {
      if (storable === 'failed' && mine === opened) update({ storageFailed: true });
    });
  }

  /** ログアウトした、鍵を閉じた、など。中身をメモリから捨てる */
  function close(): void {
    if (!opened) return;
    opened = null;
    receiving = null;
    unanswered.clear();
    update(CLOSED);
  }

  /** 鍵がこの端末にある人のほかの控えを消す。鍵は、先に消えている */
  async function tidy(): Promise<void> {
    await ports
      .withRemembered(async (accountIds) => {
        if (accountIds) await store.retain(accountIds);
      })
      // 消せなくても、鍵がないので開けない。次に起動したときに、また消す
      .catch(() => undefined);
  }

  async function prepareStore({ accountId, remembered, vaults }: LibraryAccount) {
    try {
      return await ports.withRemembered(async (accountIds) => {
        if (accountIds) await store.retain(accountIds);
        if (!remembered || !accountIds?.includes(accountId)) return false;
        await store.admit(
          accountId,
          vaults.map(({ id }) => id),
        );
        return true;
      });
    } catch {
      return remembered && 'failed';
    }
  }

  /** 端末の控えを開く。電波を待たずに見せる */
  async function openHeld(mine: Opened): Promise<void> {
    const { accountId, remembered } = mine.account;
    const vaults = await Promise.all(
      mine.account.vaults.map(async (openedVault): Promise<Vault> => {
        const vault = await recordVault(openedVault);
        const empty = { ...vault, position: null, products: new Map<string, Shown>() };
        if (!remembered) return empty;
        try {
          const stored = await store.load(accountId, vault.id);
          const { broken, ...found } = await openStored(vault, stored);
          if (broken.length > 0) {
            const ids = broken.map(({ id }) => id);
            await store.update(accountId, vault.id, ids, (current) => discard(current, broken));
          }
          return { ...vault, ...found };
        } catch {
          if (mine === opened) update({ storageFailed: true });
          return empty;
        }
      }),
    );
    if (mine !== opened) return;
    mine.vaults = vaults;
    show(mine, { status: 'open' });
  }

  async function openStored(vault: RecordVault, stored: StoredVault) {
    const broken: HeldProduct[] = [];
    const shown = await Promise.all(
      stored.products.map(async (held) => {
        const copy = held.copy && (await openVersion(vault, held.copy.state));
        if (copy && !copy.readable) {
          broken.push(held);
          return null;
        }
        const base = toShown({ ...held, unread: null }, copy?.product ?? null);
        if (!held.unread) return base;
        // 前は読めなかったが、画面が新しくなって読めるようになったかもしれない
        const { generation, state: unread } = held.unread;
        const again = await openVersion(vault, unread);
        return toShown(receive(base, generation, again), again.product, base);
      }),
    );
    return {
      broken,
      // 控えが壊れていたら、はじめから受け取り直す
      position: broken.length > 0 ? null : stored.position,
      products: new Map(shown.flatMap((product) => (product ? [[product.id, product]] : []))),
    };
  }

  /**
   * サーバーから変更を受け取る。失敗したら、その理由を返す
   * @param fresh いま受け取っている分には入っていないかもしれないので、終わってからもう一度受け取る
   */
  function sync({ fresh = false } = {}): Promise<LibraryErrorCode | null> {
    const mine = opened;
    if (!mine) return Promise.resolve(null);
    if (receiving && !fresh) return receiving;
    const next = (receiving ?? mine.ready).then(async () => {
      if (mine !== opened) return null;
      update({ receiving: true });
      let problem: LibraryErrorCode | null = null;
      try {
        for (const vault of mine.vaults) await receiveVault(mine, vault);
      } catch (error) {
        problem = codeOf(error);
      }
      if (mine !== opened) return null;
      if (receiving === next) receiving = null;
      const unavailable = problem === 'closed' || (problem && state.status === 'unavailable');
      update({
        problem,
        receiving: receiving !== null,
        status: unavailable ? 'unavailable' : 'open',
      });
      return problem;
    });
    receiving = next;
    return next;
  }

  async function receiveVault(mine: Opened, vault: Vault): Promise<void> {
    let more = true;
    while (more && mine === opened) {
      const { position } = vault;
      const from = position?.after ?? 0;
      const page = await listAfter(vault, from);
      const known = generationOf(vault);
      if (known !== null && page.generation !== known) return replaceVault(mine, vault, known);
      ({ more } = page);
      const { generation, after, received } = page;
      const complete = position?.complete ?? false;
      await keep(mine, vault, received, (stored) =>
        receiveAll(stored, from, { generation, after, complete: complete || !more }, received),
      );
    }
  }

  /** 運営者が、サーバーを前の時点に戻した。途中のものを混ぜないように、全部そろってから置き換える */
  async function replaceVault(mine: Opened, vault: Vault, replaced: number): Promise<void> {
    const received: OpenedVersion[] = [];
    let page = await listAfter(vault, 0);
    const { generation } = page;
    received.push(...page.received);
    while (page.more) {
      if (mine !== opened) return;
      page = await listAfter(vault, page.after);
      if (page.generation !== generation) throw new LibraryError('trouble');
      received.push(...page.received);
    }
    const position = { generation, after: page.after, complete: true };
    await keep(
      mine,
      vault,
      received,
      (stored) => replaceAll(stored, replaced, position, received),
      'all',
    );
  }

  async function listAfter(vault: Vault, after: number) {
    const page = await api.list(vault.id, after);
    let last = after;
    // 同じ製品が 2 つあると、新しいほうを古いほうで上書きしてしまう
    if (new Set(page.products.map(({ id }) => id)).size < page.products.length) {
      throw new LibraryError('trouble');
    }
    for (const { change } of page.products) {
      // 番号が進まないと、同じ所をいつまでも受け取り続ける
      if (change <= last) throw new LibraryError('trouble');
      last = change;
    }
    if (page.more && last === after) throw new LibraryError('trouble');
    const received = await Promise.all(page.products.map((found) => openVersion(vault, found)));
    return { generation: page.generation, more: page.more, after: last, received };
  }

  /** 端末の控えとメモリの両方に、同じ決まりで置く */
  async function keep(
    mine: Opened,
    vault: Vault,
    received: readonly OpenedVersion[],
    change: (stored: StoredVault) => StoredChange | null,
    ids: readonly string[] | 'all' = received.map(({ state: { id } }) => id),
  ): Promise<void> {
    if ((await mine.storable) === true) {
      if (mine !== opened) return;
      try {
        await store.update(mine.account.accountId, vault.id, ids, change);
      } catch {
        // 位置も進んでいないので、次に開いたときに受け取り直す
        if (mine === opened) update({ storageFailed: true });
      }
    }
    if (mine !== opened) return;
    const { position, products } = vault;
    const next = change({ position, products: [...products.values()] });
    if (!next) return;
    const contents = new Map(received.map(({ state: { id }, product }) => [id, product]));
    const shown = new Map(products);
    for (const id of next.remove) shown.delete(id);
    for (const held of next.put) {
      shown.set(held.id, toShown(held, contents.get(held.id) ?? null, products.get(held.id)));
    }
    vault.position = next.position;
    vault.products = shown;
    show(mine);
  }

  /** 書き始めた人が、いまも開いている。待つ間にアカウントが替わったら、ほかの人の保管庫に書かない */
  const openedBy = (accountId: string) => (opened?.account.accountId === accountId ? opened : null);

  /** 新しい版を暗号化して、送れる形にする */
  async function prepare(
    accountId: string,
    id: string,
    base: Base | null,
    product: Product,
  ): Promise<Attempt | WriteProblem> {
    const mine = openedBy(accountId);
    await mine?.ready;
    const vault = mine?.vaults.find(({ products }) => products.has(id)) ?? mine?.vaults[0];
    if (!mine || !vault) return 'trouble';
    if (!vault.position) {
      const problem = await sync();
      if (problem) return problem;
    }
    if (!vault.position || mine !== opened) return 'trouble';
    const { generation } = vault.position;
    // 同じ版の番号が、別の中身に付き直されているかもしれない
    if (base && base.generation !== generation) return 'generation-changed';
    const baseVersion = base?.version ?? 0;
    const deleted = product.deletedAt !== undefined;
    const record = await sealRecord(vault, id, baseVersion + 1, product);
    // 消す印の分は空けてあるので、消すときは確かめない
    if (!deleted && record.length > MAX_RECORD_BYTES) return 'too-large';
    const writeId = crypto.randomUUID();
    const { keyVersion } = vault;
    const target = { productId: id, generation, writeId, baseVersion, keyVersion };
    if (mine !== opened) return 'trouble';
    return { vaultId: vault.id, product, write: { ...target, record, deleted } };
  }

  /** @returns 書けたら null */
  async function send(
    accountId: string,
    { vaultId, write, product }: Attempt,
  ): Promise<LibraryErrorCode | null> {
    const mine = openedBy(accountId);
    const vault = mine?.vaults.find(({ id }) => id === vaultId);
    if (!mine || !vault) return 'trouble';
    try {
      await api.put(vault.id, write);
    } catch (error) {
      return failed(error);
    }
    const { productId, baseVersion, keyVersion, record, deleted } = write;
    await keepWritten(mine, vault, write.generation, {
      state: {
        ...{ id: productId, version: baseVersion + 1, change: 0, changedAt: now() },
        ...{ keyVersion, record, deletedAt: deleted ? now() : null },
      },
      readable: true,
      product: { status: 'editable', product },
    });
    return null;
  }

  async function keepWritten(
    mine: Opened,
    vault: Vault,
    generation: number,
    version: OpenedVersion,
  ): Promise<void> {
    await keep(mine, vault, [version], ({ position, products }) => {
      if (position?.generation !== generation) return null;
      const { state: own } = version;
      const held = products.find(({ id }) => id === own.id);
      return { position, put: [written(held, generation, own)], remove: [] };
    });
    // 変更の番号と、サーバーの時計での日時を受け取る
    void sync({ fresh: true });
  }

  function failed(error: unknown): LibraryErrorCode {
    const code = codeOf(error);
    if (code === 'unauthenticated') ports.sessionLost();
    return code;
  }

  async function syncFor(accountId: string): Promise<LibraryErrorCode | null> {
    const problem = openedBy(accountId) ? await sync({ fresh: true }) : null;
    return openedBy(accountId) ? problem : 'trouble';
  }

  /** ほかの端末で変わっていた。新しい内容を受け取る */
  async function refresh(accountId: string): Promise<WriteProblem> {
    return (await syncFor(accountId)) ?? 'changed';
  }

  /** サーバーにある、いまの記録に、消す印だけを付けるか外す */
  async function mark(entry: ProductEntry, deleted: boolean): Promise<WriteProblem | null> {
    if (entry.locked || entry.product.format !== 1) return 'locked';
    const accountId = opened?.account.accountId;
    if (accountId === undefined) return 'trouble';
    const { id, version, generation } = entry;
    const key = [id, generation, version, deleted].join(' ');
    let attempt = unanswered.get(key);
    if (!attempt) {
      const product = withDeletion(entry.product as Product, deleted ? now() : null);
      const prepared = await prepare(accountId, id, entry, product);
      if (prepared === 'generation-changed') return refresh(accountId);
      if (typeof prepared === 'string') return prepared;
      attempt = prepared;
      unanswered.set(key, attempt);
    }
    const problem = await send(accountId, attempt);
    if (problem === null || !mayHaveWritten(problem)) unanswered.delete(key);
    if (problem === null || !isConflict(problem)) return problem;
    return refresh(accountId);
  }

  return {
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    state: (): LibraryState => state,
    open,
    close,
    tidy,
    sync,

    /** 製品の登録か編集を始める。開いた後の変更を、上書きしない */
    edit(id?: string): ProductEditor {
      const accountId = opened?.account.accountId ?? '';
      const editing = {
        find: (product: string) => (openedBy(accountId) ? find(product) : null),
        prepare: prepare.bind(null, accountId),
        send: send.bind(null, accountId),
        sync: () => syncFor(accountId),
        now,
      };
      return createEditor(editing, id);
    },

    /** 「消したもの」に移す */
    remove: (entry: ProductEntry): Promise<WriteProblem | null> => mark(entry, true),
    restore: (entry: ProductEntry): Promise<WriteProblem | null> => mark(entry, false),

    /** すぐに完全に消す。画面に出している版だけを消し、その後の変更は消さない */
    async purge(entry: ProductEntry): Promise<WriteProblem | null> {
      const mine = opened;
      const vault = mine?.vaults.find(({ products }) => products.has(entry.id));
      if (!mine || !vault || !isDeleted(entry)) return 'trouble';
      // 見せていない変更があるときは、消さない
      if (entry.locked === 'unread') return 'locked';
      const { id, version, generation } = entry;
      try {
        await api.purge(vault.id, { id, generation, version });
      } catch (error) {
        const problem = failed(error);
        return isConflict(problem) ? refresh(mine.account.accountId) : problem;
      }
      await keepWritten(mine, vault, generation, {
        state: { id, version: version + 1, change: 0, changedAt: now(), record: null },
        readable: true,
        product: null,
      });
      return null;
    },
  };
}

/** 完全に消える日時。まだ分からなければ null */
export const purgedAt = ({ deletedAt }: ProductEntry): number | null =>
  deletedAt === null ? null : deletedAt + DELETED_LIFETIME;

/** 控えの世代。位置を捨てていても、残した製品から分かる */
function generationOf({ position, products }: Vault): number | null {
  if (position) return position.generation;
  const [held] = products.values();
  return (held?.copy ?? held?.unread)?.generation ?? null;
}

interface OpenedVersion extends Received {
  readonly product: OpenedProduct | null;
}

async function openVersion(vault: RecordVault, state: ProductState): Promise<OpenedVersion> {
  if (state.record === null) return { state, readable: true, product: null };
  const product = await openRecord(vault, state);
  return { state, readable: product !== null, product };
}

/**
 * @param opened 新しく受け取った版の中身
 * @param before 控えが替わらなかったときに、中身を引き継ぐもの
 */
function toShown(held: HeldProduct, opened: OpenedProduct | null, before?: Shown): Shown {
  const { copy } = held;
  if (!copy || copy.state.record === null) return { ...held, entry: null };
  const { generation, state } = copy;
  const kept = before?.copy?.state === state ? before.entry : null;
  const product = kept?.product ?? opened?.product;
  if (!product) return { ...held, entry: null };
  const newer = kept ? kept.locked === 'newer' : opened?.status === 'newer';
  const { id, version, deletedAt } = state;
  const locked = newer ? 'newer' : held.unread ? 'unread' : null;
  return { ...held, entry: { id, version, generation, product, locked, deletedAt } };
}

/** ほかの項目には触らない。直した日時も変えない */
function withDeletion(product: Product, deletedAt: number | null): Product {
  const marked = { ...product };
  delete marked.deletedAt;
  return deletedAt === null ? marked : { ...marked, deletedAt };
}

function codeOf(error: unknown): LibraryErrorCode {
  return error instanceof LibraryError ? error.code : 'trouble';
}

/** 鍵が替わったときも、開き直す */
function sameAccount(a: LibraryAccount, b: LibraryAccount): boolean {
  const key = ({ accountId, remembered, vaults }: LibraryAccount) =>
    JSON.stringify([accountId, remembered, vaults.map(({ id, keyVersion }) => [id, keyVersion])]);
  return key(a) === key(b);
}
