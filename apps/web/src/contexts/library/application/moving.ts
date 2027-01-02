import {
  canBeTargetOf,
  carryTargets,
  type ContractTarget,
  kindOf,
  type Product,
  type ProductFile,
  replaceFiles,
  targetIdsOf,
  targetOf,
} from '@torisetsu/domain/library';
import type { Bytes } from '@torisetsu/crypto';
import { type FileShelf, toUnsent } from './files.ts';
import { BEFORE_MOVE, heldMark, written } from './held.ts';
import { idFrom } from './ids.ts';
import { decide, fileIdsOf, isPending, isReadable, withoutPending } from './outbox.ts';
import { movedToOf } from './placing.ts';
import type { LibraryStore, MovedTo, Pending, ProductState } from './ports.ts';
import { resealRecord, sealRecord } from './records.ts';
import { documentsWith, type LostDocument } from './sender.ts';
import { editable, EMPTY, hasUnread, latestOf, opened, type Shelf, type Shown } from './shelf.ts';
import type { MovedHow, WriteProblem } from './state.ts';

export interface MovingPlace {
  readonly shelf: Shelf;
  readonly files: FileShelf;
}

/** 移す記録。移す先の鍵で暗号化してある */
export interface SealedMove {
  readonly shown: Shown;
  readonly product: Product;
  readonly version: number;
  readonly to: MovedTo & { readonly keyVersion: number; readonly record: Bytes };
}

/** 記録を移す間に見る保管庫 */
export interface Route {
  readonly from: Shelf;
  readonly to: Shelf;
  /** 開いている保管庫。続けて移した対象を、最後の移した先までたどる */
  readonly shelves: readonly Shelf[];
}

/** その日時のサーバーの内容を、最後まで受け取ってある */
const hasReceived = (shelf: Shelf, at: number): boolean => (shelf.checkedAt() ?? -Infinity) >= at;

/**
 * 対象の、移す先での記録
 * @param since この日時より後に受け取っていなければ、元にまだある対象も、移っていないとは言わない
 * @returns 移す先になければ null。まだ受け取っていないだけかもしれなければ `unsure`
 */
function arrivedTarget(
  product: Product,
  id: string,
  { from, to, shelves }: Route,
  since: number,
): ContractTarget | 'unsure' | null {
  const passed = new Set<Shown>();
  let [shelf, shown, at] = [from, from.products().get(id), since];
  // おかしなサーバーが輪にしても、止まる
  while (shown && !passed.has(shown)) {
    passed.add(shown);
    const movedTo = movedToOf(shown);
    if (!movedTo) break;
    const next = shelves.find(({ vault }) => vault.id === movedTo.vaultId);
    if (!next) return null;
    at = shown.copy?.state.changedAt ?? at;
    [shelf, shown] = [next, next.products().get(movedTo.productId)];
  }
  const arrived = shown && shelf === to ? latestOf(shown)?.product : undefined;
  if (shown && arrived) {
    return canBeTargetOf(kindOf(product), arrived) ? targetOf(shown.id, arrived) : null;
  }
  return hasReceived(shelf, at) ? null : 'unsure';
}

/**
 * 契約と消耗品の対象を、同じ保管庫へ移した記録に付け替え、ほかは外す。移した先の ID はサーバーが返すので、
 * そこに対象になれる記録があると、この端末で確かめられたときだけ付け替える
 */
export function withTargetsIn(product: Product, route: Route): Product {
  if (route.from === route.to) return product;
  return carryTargets(product, (id) => {
    const arrived = arrivedTarget(product, id, route, -Infinity);
    return arrived === null || arrived === 'unsure' ? undefined : arrived;
  });
}

/** 移す先でつながらない対象の ID */
export const cutIn = (product: Product, route: Route): readonly string[] =>
  targetIdsOf(product).filter((id) => {
    const arrived = arrivedTarget(product, id, route, -Infinity);
    return arrived === null || arrived === 'unsure';
  });

/** 送っていない変更の対象に、移した先へまだ届いていないだけかもしれないものがある */
function awaitsTargets({ contents, copy }: Shown, route: Route): boolean {
  const since = copy?.state.changedAt ?? -Infinity;
  return [contents.mine, contents.base].some((each) => {
    const product = editable(each);
    return (
      product !== null &&
      targetIdsOf(product).some((id) => arrivedTarget(product, id, route, since) === 'unsure')
    );
  });
}

/**
 * 対象のほかは中身を変えずに、移す先の鍵で暗号化し直す。移した先の ID は、同じ版と同じ移す先からは、いつも
 * 同じものを作る。応答が届かずに送り直しても、2 度押しても、記録は 1 つになる
 * @param seen 画面に出している版
 * @param told 外れると知らせた対象の ID。ほかも外れるなら、移さない
 * @param withPrices ID が変わると、値段の記録から引けなくなるので、見えている値段を記録に写す
 */
export async function sealMove(
  route: Route,
  { id, version, generation }: { id: string; version: number; generation: number },
  told: ReadonlySet<string>,
  withPrices: (product: Product) => Product,
): Promise<SealedMove | WriteProblem> {
  const { from, to } = route;
  const shown = from.products().get(id);
  if (!shown?.copy || isPending(shown)) return 'changed';
  if (hasUnread(shown)) return 'locked';
  const { state } = shown.copy;
  if (state.record === null || state.version !== version || shown.copy.generation !== generation) {
    return 'changed';
  }
  const held = editable(shown.contents.copy);
  if (!held) return 'locked';
  if (held.deletedAt !== undefined) return 'changed';
  const productId = await idFrom(
    [from.vault.id, id, version, generation, to.vault.id].map(String).join(' '),
  );
  if (cutIn(held, route).some((target) => !told.has(target))) return 'target-not-arrived';
  const product = withTargetsIn(withPrices(held), route);
  // 送信待ちを通らずに送る
  if (!isReadable(product)) return 'unreadable';
  const sealed =
    product === held
      ? await resealRecord(from.vault, id, state, to.vault, productId)
      : await sealRecord(to.vault, productId, 1, product);
  if (!sealed) return 'locked';
  const { keyVersion, record } = sealed;
  return {
    ...{ shown, product, version },
    to: { vaultId: to.vault.id, productId, keyVersion, record },
  };
}

/** 移せた。受け取り直す前に、移した先へ置いてから、元を印にする。間で止まっても、どちらからも消えない */
export async function settleMove(
  from: Shelf,
  to: Shelf,
  { shown: { id }, product, version, to: moved }: SealedMove,
  generation: number,
  now: number,
): Promise<void> {
  const { productId, keyVersion, record, vaultId } = moved;
  const common = { change: 0, changedAt: now };
  const arrived: ProductState = {
    ...{ ...common, id: productId, version: 1, keyVersion, record, deletedAt: null },
  };
  await to.change([productId], ({ position, products }) => {
    // もう受け取っているか、前の時点に戻されていれば、サーバーから受け取るものを使う
    if (position?.generation !== generation || products.has(productId)) {
      return Promise.resolve(null);
    }
    const held = written(undefined, generation, arrived);
    return Promise.resolve({ put: [{ ...held, contents: { ...EMPTY, copy: opened(product) } }] });
  });
  const left: ProductState = {
    ...{ ...common, id, version: version + 1, record: null, movedTo: { vaultId, productId } },
  };
  await from.change([id], ({ position, products }) => {
    const shown = products.get(id);
    if (!shown || position?.generation !== generation) return Promise.resolve(null);
    const held = written(shown, generation, left);
    const copy = held === shown ? shown.contents.copy : null;
    return Promise.resolve({ put: [{ ...held, contents: { ...shown.contents, copy } }] });
  });
}

/** 移した先と、そこでできること */
export interface Destination {
  readonly shelf: Shelf;
  readonly canChange: boolean;
  readonly paused: boolean;
  /** 自分だけの保管庫 */
  readonly isPersonal: boolean;
}

/**
 * 移されたものの、送っていない変更をどうするか。移した先も、そこを見られる人も、サーバーが付けて
 * 返すので、黙って従うのは、自分だけの保管庫へ移されたときだけにする
 * @param shown 元の記録
 * @param to 開いていなければ null
 * @param shelves 開いている保管庫
 * @param isMember 移した先に入っているが、鍵を開いていない
 */
export function movedHow(
  from: Shelf,
  shown: Shown,
  to: Destination | null,
  productId: string,
  isMember: boolean,
  shelves: readonly Shelf[],
): MovedHow {
  if (!to) return isMember ? 'open' : 'lost';
  // 同じ保管庫の中では移せない。印を輪にされても、付け替えを繰り返さない
  if (to.shelf === from || !to.canChange) return 'lost';
  const target = to.shelf.products().get(productId);
  // 移した先にも送信待ちがあれば、それが終わってから重ねる
  const isReady = target?.copy && !hasUnread(target) && !isPending(target);
  if (to.paused || !isReady || (from.kept() && !to.shelf.kept())) return 'wait';
  // いま付け替えると、届いていないだけの対象が外れて、送信待ちと一緒に消える
  if (awaitsTargets(shown, { from, to: to.shelf, shelves })) return 'wait';
  return to.isPersonal ? 'follow' : 'confirm';
}

/**
 * 送信待ちを、元・自分のまま、移した先の鍵で暗号化し直して付け替える。移した先では、いつもの
 * 「変更の重なり」でまとめる。まだ送っていないファイルは、新しい ID と鍵で暗号化し直す
 * @param seen 見せた内容の印
 * @param placed メモリにだけ、移した先へ置いた。元を消す前に呼ぶ
 * @returns `lost` は、端末になくて付け替えられなかった書類
 */
export async function carryOver(
  id: string,
  seen: string,
  from: MovingPlace,
  to: MovingPlace,
  shelves: readonly Shelf[],
  transfer: (
    from: { readonly productId: string; readonly revision: string },
    productId: string,
    pending: Pending,
  ) => ReturnType<LibraryStore['transfer']>,
  placed: (productId: string) => void,
): Promise<WriteProblem | { readonly lost: readonly LostDocument[] }> {
  const shown = from.shelf.products().get(id);
  if (!shown?.pending || heldMark(shown) !== seen) return 'changed';
  const decision = decide(shown, true);
  if (decision.step !== 'moved' || decision.to.vaultId !== to.shelf.vault.id) return 'changed';
  const { productId } = decision.to;
  const target = to.shelf.products().get(productId);
  const mine = editable(shown.contents.mine);
  if (!mine) return 'locked';
  if (!target?.copy || hasUnread(target) || isPending(target)) return 'unsent';
  const { pending } = shown;
  // 送れていたのに応答が届かなかったファイルは、記録と一緒に移っている
  const arrived = new Set(fileIdsOf(target.contents.copy?.product ?? { documents: [] }));
  const unsent = new Set(pending.files.map((file) => file.id));
  const replaced = new Map<string, ProductFile | null>();
  const added = () => [...replaced.values()].flatMap((file) => file ?? []);
  const giveUp = async (problem: WriteProblem) => {
    await to.files.drop(added().map((file) => file.id));
    return problem;
  };
  for (const file of mine.documents.flatMap(({ files }) => files)) {
    if (!unsent.has(file.id) || arrived.has(file.id) || replaced.has(file.id)) continue;
    try {
      const plain = await from.files.open(file);
      const fresh = plain && (await to.files.seal(plain, file));
      if (plain && !fresh) return await giveUp('not-kept');
      replaced.set(file.id, fresh);
    } catch {
      return giveUp('not-kept');
    }
  }
  // 移した先で付いている対象を、前の保管庫の ID で上書きしないように、元も同じに付け替える
  const route = { from: from.shelf, to: to.shelf, shelves };
  const product = withTargetsIn(replaceFiles(mine, replaced), route);
  // 読めない形に付け替えると、元も消えて、変更を開けなくなる
  if (!isReadable(product)) return giveUp('unreadable');
  const base = pending.review ? null : editable(shown.contents.base);
  const before = base && withTargetsIn(base, route);
  const { vault } = to.shelf;
  const { generation } = target.copy;
  const next: Pending = {
    revision: crypto.randomUUID(),
    base: before && {
      generation,
      ...(await sealRecord(vault, productId, BEFORE_MOVE, before)),
    },
    mine: {
      ...(await sealRecord(vault, productId, target.copy.state.version + 1, product)),
      writeId: crypto.randomUUID(),
    },
    ...{ started: null, next: null, refused: null },
    // 元が分からなければ、違う所をすべて選んでもらう
    review: before === null,
    files: added().map(toUnsent),
  };
  const missing = [...replaced].flatMap(([fileId, file]) => (file ? [] : [fileId]));
  const lost = documentsWith(mine, missing);
  if (from.shelf.kept() && to.shelf.kept()) {
    const { revision } = pending;
    const isDone = await transfer({ productId: id, revision }, productId, next).catch(() => null);
    if (!isDone) {
      await Promise.all([from.shelf.reload(), to.shelf.reload()]).catch(() => undefined);
      return giveUp(isDone === null ? 'not-kept' : 'changed');
    }
    // 先に移した先を読む。入れ替わる間も、変更が画面から消えない
    await to.shelf.reload();
    await from.shelf.reload();
    return { lost };
  }
  // どちらかはメモリにしかない。移した先に置いてから、元を消す
  let isPlaced = false as boolean;
  const outcome = await to.shelf.change(
    [productId],
    ({ products }) => {
      const held = products.get(productId);
      isPlaced = held !== undefined && !isPending(held);
      if (!held || !isPlaced) return Promise.resolve(null);
      const contents = {
        ...held.contents,
        ...{ base: before && opened(before), mine: opened(product), next: null },
      };
      return Promise.resolve({ put: [{ ...held, pending: next, contents }] });
    },
    { mustKeep: true },
  );
  if (outcome !== 'done' || !isPlaced) return giveUp(outcome === 'done' ? 'changed' : 'not-kept');
  placed(productId);
  await from.shelf.change([id], ({ products }) => {
    const held = products.get(id);
    return Promise.resolve(
      held && heldMark(held) === seen ? { put: [withoutPending(held)] } : null,
    );
  });
  return { lost };
}
