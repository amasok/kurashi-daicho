import type { Bytes } from '@torisetsu/crypto';
import type {
  Copy,
  HeldProduct,
  Position,
  ProductState,
  StoredChange,
  StoredVault,
} from './ports.ts';

/** サーバーから受け取り、開けるかを確かめた版 */
export interface Received {
  readonly state: ProductState;
  /** 復号して、形も確かめられた。完全に消した印は、いつも true */
  readonly readable: boolean;
}

/**
 * 受け取った版を、いまある控えに重ねる。
 * 開けないものと、見たことのある版より古いものでは、控えを替えずに「使えなかった版」に置く。
 */
export function receive(
  held: HeldProduct | undefined,
  generation: number,
  { state, readable }: Received,
): HeldProduct {
  const known = (copy: Copy | null | undefined) =>
    copy?.generation === generation && copy.state.change >= state.change;
  // ほかのタブが、先に受け取っていた
  if (held && (known(held.copy) || known(held.unread))) return held;
  // 自分が書く前の一覧が、書いた後に届いた
  const own = held?.copy;
  if (held && own?.written && own.generation === generation && state.version < own.state.version) {
    return held;
  }
  const received = { generation, state };
  const copy = held?.copy ?? null;
  const usable = readable && (copy?.generation !== generation || follows(copy.state, state));
  return usable
    ? { id: state.id, copy: received, unread: null }
    : { id: state.id, copy, unread: received };
}

/** 自分が書けた版にする。変更の番号はまだ分からないので、次に受け取ったときに入る */
export function written(
  held: HeldProduct | undefined,
  generation: number,
  state: ProductState,
): HeldProduct {
  const copy = held?.copy;
  const newer = copy?.generation === generation && copy.state.version >= state.version;
  if (held && newer) return held;
  const change = copy?.generation === generation ? copy.state.change : 0;
  return {
    id: state.id,
    copy: { generation, written: true, state: { ...state, change } },
    unread: null,
  };
}

/**
 * 受け取ったひとまとまりを、控えに書く形にする
 * @param from この番号の後から受け取った
 */
export function receiveAll(
  stored: StoredVault,
  from: number,
  position: Position,
  received: readonly Received[],
): StoredChange | null {
  const before = stored.position;
  // 別のタブが、もう新しい世代で受け取り直している
  if (before && before.generation !== position.generation) return null;
  const held = new Map(stored.products.map((product) => [product.id, product]));
  // 間の分を書けていなかったり、控えを捨てたりしていれば、位置を進めない。次に開いたときに受け取り直す
  const joined = (before?.after ?? 0) >= from;
  return {
    position: !joined
      ? before
      : before
        ? {
            ...position,
            after: Math.max(before.after, position.after),
            complete: before.complete || position.complete,
          }
        : position,
    put: changed(held, position.generation, received),
    remove: [],
  };
}

/**
 * 世代が変わったので、はじめから受け取り直したもので置き換える
 * @param replaced 受け取り直す前の世代
 */
export function replaceAll(
  stored: StoredVault,
  replaced: number,
  position: Position,
  received: readonly Received[],
): StoredChange | null {
  const current = stored.position?.generation ?? replaced;
  // 待つ間に、別のタブがもっと新しい世代に替えていた
  if (current !== replaced && current !== position.generation) return null;
  const held = new Map(stored.products.map((product) => [product.id, product]));
  const ids = new Set(received.map(({ state }) => state.id));
  return {
    position,
    put: changed(held, position.generation, received),
    remove: [...held.keys()].filter((id) => !ids.has(id)),
  };
}

/** 開けなかった控えを捨てて、はじめから受け取り直す。待つ間に置き換わったものは残す */
export function discard(stored: StoredVault, broken: readonly HeldProduct[]): StoredChange {
  const mark = ({ id, copy }: HeldProduct) =>
    JSON.stringify([id, copy?.generation, copy?.state.version, copy?.state.change]);
  const marks = new Set(broken.map(mark));
  return {
    position: null,
    put: [],
    remove: stored.products.filter((held) => marks.has(mark(held))).map(({ id }) => id),
  };
}

function changed(
  held: ReadonlyMap<string, HeldProduct>,
  generation: number,
  received: readonly Received[],
): HeldProduct[] {
  return received.flatMap((version) => {
    const before = held.get(version.state.id);
    const after = receive(before, generation, version);
    return after === before ? [] : [after];
  });
}

/** 前の版の後に来てよいか。同じ版なら、中身も同じものだけ */
function follows(before: ProductState, after: ProductState): boolean {
  if (after.version !== before.version) return after.version > before.version;
  return before.record === null || after.record === null
    ? before.record === after.record
    : sameBytes(before.record, after.record);
}

function sameBytes(a: Bytes, b: Bytes): boolean {
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
}
