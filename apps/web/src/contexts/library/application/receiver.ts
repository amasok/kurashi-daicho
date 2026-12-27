import { advance, hasOlderKey, newestKeyOf, receive, type Received } from './held.ts';
import { reconcile } from './outbox.ts';
import {
  type HeldProduct,
  type LibraryApi,
  LibraryError,
  type Position,
  type ProductState,
} from './ports.ts';
import { type OpenedProduct, openRecord, type RecordVault } from './records.ts';
import { type Contents, EMPTY, isClosedCopy, type Shelf, type Shown } from './shelf.ts';

/** 受け取って、開いてみた版 */
interface OpenedVersion extends Received {
  readonly product: OpenedProduct | null;
}

/**
 * サーバーから変更を受け取り、棚に置く。失敗は LibraryError
 * @param current 待っている間に閉じたら false になる
 */
export async function receiveChanges(
  api: Pick<LibraryApi, 'list'>,
  shelf: Shelf,
  current: () => boolean,
): Promise<void> {
  let more = true;
  while (more && current()) {
    const position = shelf.position();
    const from = position?.after ?? 0;
    const page = await listAfter(api, shelf.vault, from);
    const known = generationOf(shelf);
    if (known !== null && page.generation !== known) {
      return replaceAll(api, shelf, known, current);
    }
    if (!current()) return;
    ({ more } = page);
    const { generation, after, received } = page;
    const complete = (position?.complete ?? false) || !more;
    const reached: Position = { generation, after, complete };
    const ids = received.map(({ state }) => state.id);
    const outcome = await shelf.change(ids, async (shelved) => {
      // 別のタブが、もう新しい世代で受け取り直している
      if (shelved.position && shelved.position.generation !== generation) return null;
      const put = await takeAll(shelf.vault, shelved.products, generation, received);
      return {
        // 間の分を書けていなかったり、控えを捨てたりしていれば、進めない。次に開いたときに受け取り直す
        position: (before) =>
          (before?.after ?? 0) >= from ? advance(before, reached) : (before ?? null),
        put,
      };
    });
    if (outcome === 'gone') return;
    const moved = shelf.position();
    if (moved?.generation !== generation) {
      await shelf.reload();
      return;
    }
    // 位置が進んでいないと、同じ所を受け取り続ける
    if (more && moved.after <= from) return;
    if (!more) shelf.markChecked(page.answeredAt);
  }
}

/**
 * 運営者が、サーバーを前の時点に戻した。途中のものを混ぜないように、全部そろってから置き換える。
 * 手元のものと違う製品は、黙って替えずに、選んでもらう形にする
 * @param replaced 受け取り直す前の世代
 */
async function replaceAll(
  api: Pick<LibraryApi, 'list'>,
  shelf: Shelf,
  replaced: number,
  current: () => boolean,
): Promise<void> {
  const received: OpenedVersion[] = [];
  let page = await listAfter(api, shelf.vault, 0);
  const { generation } = page;
  received.push(...page.received);
  while (page.more) {
    if (!current()) return;
    page = await listAfter(api, shelf.vault, page.after);
    if (page.generation !== generation) throw new LibraryError('trouble');
    received.push(...page.received);
  }
  if (!current()) return;
  const position = { generation, after: page.after, complete: true };
  const ids = new Set(received.map(({ state }) => state.id));
  await shelf.change('all', async (shelved) => {
    const before = shelved.position?.generation ?? replaced;
    // 待つ間に、別のタブが受け取り直していた
    if (before !== replaced) return null;
    refuseOlderKeys(shelf.vault, shelved.products, received);
    const put = await takeAll(shelf.vault, shelved.products, generation, received);
    const missing = [...shelved.products.values()].filter(({ id }) => !ids.has(id));
    const remove: string[] = [];
    for (const shown of missing) {
      const kept = await reconcile(shelf.vault, shown, null);
      if (kept) put.push(kept);
      else remove.push(shown.id);
    }
    return { position: () => position, put, remove };
  });
  if (shelf.position()?.generation !== generation) await shelf.reload();
}

/**
 * 端末から読んだ直後に直す。壊れた控えを捨てて、はじめから受け取り直す。
 * 前は読めなかった版も、画面が新しくなって読めるようになったかもしれない
 */
export async function repair(shelf: Shelf): Promise<void> {
  const { vault } = shelf;
  // 鍵がないだけなら、壊れてはいない。その版の鍵が届けば開けるので、控えを捨てない
  const isBroken = (shown: Shown) =>
    isClosedCopy(shown) && vault.keys.has(shown.copy.state.keyVersion);
  const needed = [...shelf.products().values()].filter(
    (shown) => isBroken(shown) || shown.unread !== null,
  );
  if (needed.length === 0) return;
  await shelf.change('all', async ({ products }) => {
    const put: Shown[] = [];
    let broken = false;
    for (const shown of products.values()) {
      if (isBroken(shown)) {
        broken = true;
        put.push({ ...shown, copy: null, unread: null });
      } else if (shown.unread) {
        const { generation, state } = shown.unread;
        const again = await openVersion(vault, state);
        if (again.readable) {
          put.push(await take(vault, { ...shown, unread: null }, generation, again));
        }
      }
    }
    return { put, ...(broken && { position: () => null }) };
  });
}

/** いまの控えの世代。位置を捨てていても、残した製品から分かる */
export function generationOf(shelf: Pick<Shelf, 'position' | 'products'>): number | null {
  const position = shelf.position();
  if (position) return position.generation;
  const held = [...shelf.products().values()];
  const copies = held.flatMap(({ copy, unread }) => (copy ?? unread)?.generation ?? []);
  if (copies.length > 0) return Math.max(...copies);
  const bases = held.flatMap(
    ({ pending }) => pending?.base?.generation ?? pending?.started?.generation ?? [],
  );
  return bases.length > 0 ? Math.max(...bases) : null;
}

async function takeAll(
  vault: RecordVault,
  products: ReadonlyMap<string, Shown>,
  generation: number,
  received: readonly OpenedVersion[],
): Promise<Shown[]> {
  const put: Shown[] = [];
  for (const version of received) {
    const before = products.get(version.state.id);
    const after = await take(vault, before, generation, version);
    if (after !== before) put.push(after);
  }
  return put;
}

/**
 * サーバーを前の時点に戻すと、前の鍵の記録が戻る。受け取るのは、見たことのあるどれよりも新しい版の鍵が
 * 届いた後だけにする。世代はサーバーが返すただの数で、偽れるため
 */
function refuseOlderKeys(
  vault: RecordVault,
  products: ReadonlyMap<string, Shown>,
  received: readonly OpenedVersion[],
): void {
  const isOlder = received.some(({ state }) => hasOlderKey(products.get(state.id), state));
  if (!isOlder) return;
  const newest = Math.max(...[...products.values()].map(newestKeyOf));
  if (vault.keyVersion <= newest) throw new LibraryError('vault-key-changed');
}

/** 受け取った 1 つの版を、いまあるものに重ねる */
async function take(
  vault: RecordVault,
  before: Shown | undefined,
  generation: number,
  version: OpenedVersion,
): Promise<Shown> {
  const { state, readable, product } = version;
  if (before && readable && isFromOther(before, generation)) {
    const kept = await reconcile(vault, before, { copy: { generation, state }, product });
    if (kept) return kept;
  }
  const held: HeldProduct = receive(before, generation, version);
  if (held === before) return before;
  const contents: Contents = before?.contents ?? EMPTY;
  const replaced = held.copy?.state === state;
  return { ...held, contents: replaced ? { ...contents, copy: product } : contents };
}

/** 別の世代のものを持っている。版の番号では比べられない */
const isFromOther = ({ copy, pending }: HeldProduct, generation: number): boolean =>
  [copy, pending?.base, pending?.started].some(
    (held) => held != null && held.generation !== generation,
  );

async function listAfter(api: Pick<LibraryApi, 'list'>, vault: RecordVault, after: number) {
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
  const received = await Promise.all(page.products.map((state) => openVersion(vault, state)));
  const { generation, more, answeredAt } = page;
  return { generation, more, answeredAt, after: last, received };
}

async function openVersion(vault: RecordVault, state: ProductState): Promise<OpenedVersion> {
  if (state.record === null) return { state, readable: true, product: null };
  const product = await openRecord(vault, state.id, state);
  return { state, readable: product !== null, product };
}
