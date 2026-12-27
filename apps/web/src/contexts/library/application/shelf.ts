import type { NewerProduct, Product } from '@torisetsu/domain/library';
import { copyMark, heldMark } from './held.ts';
import type {
  FileChange,
  HeldProduct,
  LibraryStore,
  Position,
  ProductState,
  SealedRecord,
} from './ports.ts';
import { type OpenedProduct, openRecord, type RecordVault } from './records.ts';

/** 開いた中身。ないか、開けなければ null */
export interface Contents {
  readonly copy: OpenedProduct | null;
  /** 送信待ちの 3 つ */
  readonly base: OpenedProduct | null;
  readonly mine: OpenedProduct | null;
  readonly next: OpenedProduct | null;
}

/** メモリに置く、開いた製品 */
export interface Shown extends HeldProduct {
  readonly contents: Contents;
}

export interface Shelved {
  readonly position: Position | null;
  readonly products: ReadonlyMap<string, Shown>;
}

export interface Change {
  /** 端末とメモリでは、受け取った所が違うことがあるので、それぞれに当てはめる。渡さなければ変えない */
  readonly position?: (before: Position | null) => Position | null;
  readonly put?: readonly Shown[];
  readonly remove?: readonly string[];
}

export type Outcome =
  /** 書いたか、書くものがなかった */
  | 'done'
  /** 端末に書けず、何も変えていない */
  | 'failed'
  /** ログアウトなどで、端末の置き場所がなくなっていた */
  | 'gone';

export type Shelf = ReturnType<typeof createShelf>;

export const EMPTY: Contents = { copy: null, base: null, mine: null, next: null };

/**
 * 端末から読んだものを開く
 * @param known 前に開いたもの。変わっていなければ、開き直さない
 */
export async function openHeld(
  vault: RecordVault,
  held: HeldProduct,
  known?: Shown,
): Promise<Shown> {
  if (known && heldMark(known) === heldMark(held)) return { ...held, contents: known.contents };
  const { copy, pending } = held;
  const read = (sealed: SealedRecord | null | undefined) =>
    sealed ? openRecord(vault, held.id, sealed) : Promise.resolve(null);
  const [copied, base, mine, next] = await Promise.all([
    copy && copy.state.record !== null
      ? known && copyMark(known) === copyMark(held)
        ? known.contents.copy
        : openRecord(vault, held.id, copy.state)
      : null,
    read(pending?.base),
    read(pending?.mine),
    read(pending?.next),
  ]);
  return { ...held, contents: { copy: copied, base, mine, next } };
}

/**
 * 1 つの保管庫の、控えと送信待ち。端末に置くものと、開いてメモリに置くものを、いつも一緒に変える。
 *
 * @param store 端末に置かないなら null
 * @param host.changed 変えた後に呼ぶ。端末に書いたなら `stored` は true
 * @param host.filesChanged 送り終わったか、使わなくなったファイル
 */
export function createShelf(
  vault: RecordVault,
  store: Pick<LibraryStore, 'load' | 'update'> | null,
  accountId: string,
  host: {
    readonly changed: (stored: boolean) => void;
    readonly storageFailed: () => void;
    readonly filesChanged: (files: FileChange) => void;
  },
) {
  let device = store;
  let memory: { position: Position | null; products: ReadonlyMap<string, Shown> } = {
    position: null,
    products: new Map(),
  };
  /** 端末に書けず、メモリのほうが進んでいる */
  let ahead = false;
  /** 控えが最新だと確かめた日時 (サーバーの時計)。端末には残さない */
  let checkedAt: number | null = null;
  let turn: Promise<unknown> = Promise.resolve();

  /** このタブの中では 1 つずつ行う。通信は、この中で待たない */
  function inTurn<T>(work: () => Promise<T>): Promise<T> {
    const next = turn.then(work);
    turn = next.catch(() => undefined);
    return next;
  }

  const open = (held: HeldProduct): Promise<Shown> =>
    openHeld(vault, held, memory.products.get(held.id));

  async function read(from: NonNullable<typeof device>, ids: readonly string[] | 'all') {
    const stored = await from.load(accountId, vault.id, ids);
    if (!stored) return null;
    const products = await Promise.all(stored.products.map(open));
    return {
      position: stored.position,
      products: new Map(products.map((shown) => [shown.id, shown])),
    };
  }

  /** 端末に書けなかった分は、メモリの控えを使う。送信待ちは、いつも端末のものを使う */
  function withAhead({ position, products }: Shelved, ids: readonly string[] | 'all'): Shelved {
    if (!ahead) return { position, products };
    const merged = new Map(products);
    for (const shown of memory.products.values()) {
      if (ids !== 'all' && !ids.includes(shown.id)) continue;
      const found = products.get(shown.id);
      const [mine, theirs] = [shown.copy, found?.copy];
      const older =
        mine && theirs?.generation === mine.generation && theirs.state.version > mine.state.version;
      if (older || !(shown.copy ?? shown.unread)) continue;
      const { pending = null, contents = EMPTY } = found ?? {};
      merged.set(shown.id, {
        ...shown,
        pending,
        contents: { ...contents, copy: shown.contents.copy },
      });
    }
    return { position, products: merged };
  }

  function adopt({ put = [], remove = [], position = (before) => before }: Change): void {
    const products = new Map(memory.products);
    for (const id of remove) products.delete(id);
    for (const shown of put) {
      if (shown.copy ?? shown.unread ?? shown.pending) products.set(shown.id, shown);
      else products.delete(shown.id);
    }
    memory = { position: position(memory.position), products };
  }

  return {
    vault,
    position: (): Position | null => memory.position,
    products: (): ReadonlyMap<string, Shown> => memory.products,
    checkedAt: (): number | null => checkedAt,
    /** 最後まで受け取った。`at` は、その応答の日時 */
    markChecked(at: number | null): void {
      checkedAt = at ?? checkedAt;
    },
    /** 端末に置いている。false なら、画面を閉じると消える */
    kept: (): boolean => device !== null,
    /** 端末に置けないので、メモリだけで使う */
    useMemoryOnly(): void {
      device = null;
    },

    /**
     * 端末にあるものを読み直す。ほかのタブが変えた分が入る
     * @returns 置き場所がなければ false
     */
    reload: (): Promise<boolean> =>
      inTurn(async () => {
        if (!device) return true;
        const stored = await read(device, 'all');
        if (!stored) return false;
        // 世代が替わっていれば、メモリの分はもう使えない
        if (stored.position?.generation !== memory.position?.generation) ahead = false;
        memory = ahead ? { ...withAhead(stored, 'all'), position: memory.position } : stored;
        host.changed(false);
        return true;
      }),

    /**
     * 読んで、次の形を決め、読んだときから変わっていなければ書く。ほかのタブが先に変えていたら、
     * 読むところからやり直す。IndexedDB のトランザクションは暗号の計算を待つ間に閉じてしまうので、
     * 比べるのと書くのだけを、同じトランザクションで行う。
     * @param decide 何度も呼ぶことがある。null なら何も書かない
     * @param mustKeep 端末に書けなければ、メモリも変えない
     */
    change: (
      ids: readonly string[] | 'all',
      decide: (shelved: Shelved) => Promise<Change | null>,
      { mustKeep = false } = {},
    ): Promise<Outcome> =>
      inTurn(async () => {
        for (;;) {
          let from = device;
          let found: Shelved | null;
          try {
            found = from ? await read(from, ids) : memory;
          } catch {
            host.storageFailed();
            if (mustKeep) return 'failed';
            ahead = true;
            from = null;
            found = memory;
          }
          if (!found) return 'gone';
          const { position, products } = found;
          const next = await decide(from ? withAhead(found, ids) : found);
          if (!next) return 'done';
          const files = fileChange(products, next);
          if (from) {
            const seen = markAll(products.values());
            try {
              let stale = false as boolean;
              const written = await from.update(accountId, vault.id, ids, (stored) => {
                stale =
                  JSON.stringify(stored.position) !== JSON.stringify(position) ||
                  markAll(stored.products) !== seen;
                if (stale) return null;
                const { put = [], remove = [] } = next;
                return {
                  position: next.position ? next.position(position) : position,
                  put: put.map(({ id, copy, unread, pending }) => ({ id, copy, unread, pending })),
                  remove,
                  files,
                };
              });
              if (stale) continue;
              if (!written) return 'gone';
            } catch {
              host.storageFailed();
              if (mustKeep) return 'failed';
              ahead = true;
            }
          }
          adopt(next);
          host.filesChanged(files);
          host.changed(from !== null);
          return 'done';
        }
      }),
  };
}

/** 製品を書き換えると、送り終わるファイルと、どこからも指されなくなるファイル */
function fileChange(
  before: ReadonlyMap<string, Shown>,
  { put = [], remove = [] }: Change,
): FileChange {
  const replaced = [...put.map(({ id }) => id), ...remove].flatMap((id) => before.get(id) ?? []);
  const waiting = new Set(put.flatMap(({ pending }) => pending?.files.map(({ id }) => id) ?? []));
  const used = new Set([...waiting, ...put.flatMap(filesOf)]);
  // 開けないものがあれば、指しているかどうかが分からない
  const unclear = put.some(({ copy, pending, contents }) => {
    const { mine, next } = contents;
    const hasCopy = copy !== null && copy.state.record !== null;
    return (hasCopy && !contents.copy) || (pending && !mine) || (pending?.next && !next);
  });
  const unsent = replaced.flatMap(({ pending }) => pending?.files.map(({ id }) => id) ?? []);
  return {
    sent: unsent.filter((id) => used.has(id) && !waiting.has(id)),
    dropped: unclear
      ? []
      : [...new Set([...unsent, ...replaced.flatMap(filesOf)])].filter((id) => !used.has(id)),
  };
}

const filesOf = ({ contents: { copy, base, mine, next } }: Shown): string[] =>
  [copy, base, mine, next].flatMap(
    (opened) =>
      opened?.product.documents.flatMap(({ files }) => files.map((file) => file.id)) ?? [],
  );

const markAll = (products: Iterable<HeldProduct>): string =>
  [...products].map(heldMark).sort().join('\n');

/** 送信待ちの、いちばん新しい自分の内容。なければ控え */
export function latestOf({ pending, contents }: Shown): OpenedProduct | null {
  if (!pending) return contents.copy;
  return pending.next ? contents.next : contents.mine;
}

/** 控えはあるが、壊れているか、その版の鍵がまだなくて開けない */
export const isClosedCopy = (
  shown: Shown,
): shown is Shown & {
  readonly copy: { readonly state: Extract<ProductState, { readonly keyVersion: number }> };
} => shown.copy !== null && shown.copy.state.record !== null && shown.contents.copy === null;

/** 使えていない版がある。いちばん新しい内容が分からないので、開けるまで変えさせない */
export const hasUnread = (shown: Shown): boolean => shown.unread !== null || isClosedCopy(shown);

/** 直せる形の中身。新しい画面が書いたものと、開けないものは null */
export const editable = (opened: OpenedProduct | null): Product | null =>
  opened?.status === 'editable' ? opened.product : null;

export const opened = (product: Product | NewerProduct): OpenedProduct =>
  product.format === 1
    ? { status: 'editable', product: product as Product }
    : { status: 'newer', product: product };
