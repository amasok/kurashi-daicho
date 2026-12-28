import type { Bytes } from '@torisetsu/crypto';
import type { Copy, HeldProduct, Pending, Position, ProductState } from './ports.ts';

/**
 * 移した先の版 1 より前の中身を元にした、という印。元の保管庫の版は、移した先の版とは比べられない。
 * どの版よりも大きいので、これを知らない 1 つ前の画面は、送らずに待つ
 */
export const BEFORE_MOVE = 0xffff_ffff;

const markOf = (copy: Copy | null) =>
  copy && [copy.generation, copy.state.version, copy.state.change, copy.written ?? false];

/** 控えの印。同じなら、同じものを受け取っている */
export const copyMark = ({ copy, unread }: Pick<HeldProduct, 'copy' | 'unread'>): string =>
  JSON.stringify([markOf(copy), markOf(unread)]);

/** 控えと送信待ちの印。読んだ後に、ほかのタブが書き換えていないかを見分ける */
export const heldMark = (held: HeldProduct): string =>
  `${held.id} ${copyMark(held)} ${held.pending?.revision ?? ''}`;

/** 暗号文の終わりの認証タグの長さ (バイト) */
const TAG_LENGTH = 16;

/** 暗号化するたびに替わる、暗号文の印 */
export const recordMark = (record: Bytes): string =>
  Array.from(record.slice(-TAG_LENGTH), (byte) => byte.toString(16).padStart(2, '0')).join('');

/**
 * 送信待ちの、いちばん新しい中身の印。送り始めても、送れずに戻っても替わらず、人が直すと替わる。
 * 暗号文から決めるので、これを知らない 1 つ前の画面が直しても替わる
 */
export function contentMark({
  mine,
  next,
  sameAs,
}: Pick<Pending, 'mine' | 'next' | 'sameAs'>): string {
  const mark = recordMark((next ?? mine).record);
  return sameAs?.now === mark ? sameAs.first : mark;
}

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
  // 一度新しい鍵になった記録に、前の鍵のものは来ない。外した人が、前の鍵で作ったものかもしれない
  const isNext =
    copy?.generation !== generation || (follows(copy.state, state) && !hasOlderKey(held, state));
  const usable = readable && isNext;
  const rest = { id: state.id, pending: held?.pending ?? null };
  return usable ? { ...rest, copy: received, unread: null } : { ...rest, copy, unread: received };
}

/** 手元の控えか、直し始めたときの版より、前の鍵で暗号化されている */
export function hasOlderKey(held: HeldProduct | undefined, state: ProductState): boolean {
  return state.record !== null && state.keyVersion < newestKeyOf(held);
}

/** 手元の、サーバーから受け取った版の、いちばん新しい鍵の版。なければ 0 */
export function newestKeyOf(held: HeldProduct | undefined): number {
  const copied = held?.copy?.state;
  const base = held?.pending?.base;
  return Math.max(
    copied && copied.record !== null ? copied.keyVersion : 0,
    // 移した先のいまの鍵で、この端末が暗号化しただけのもの
    base && base.version !== BEFORE_MOVE ? base.keyVersion : 0,
  );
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
  // だれが直しても、入れた人は変わらない
  const createdBy = copy && copy.state.record !== null ? copy.state.createdBy : undefined;
  const own = state.record === null ? state : { ...state, createdBy };
  const unread = held?.unread ?? null;
  // 前に書けていた分の応答だけが、後から届くことがある。その後の版は、まだ読めていないまま残す
  const later = unread?.generation === generation && unread.state.version > state.version;
  return {
    id: state.id,
    copy: { generation, written: true, state: { ...own, change } },
    unread: later ? unread : null,
    pending: held?.pending ?? null,
  };
}

/** ひとまとまりを受け取った後の位置。別のタブが先に進めていれば、戻さない */
export function advance(before: Position | null, position: Position): Position {
  if (before?.generation !== position.generation) return position;
  return {
    ...position,
    after: Math.max(before.after, position.after),
    complete: before.complete || position.complete,
  };
}

/** 前の版の後に来てよいか。同じ版なら、中身も同じものだけ */
function follows(before: ProductState, after: ProductState): boolean {
  if (after.version !== before.version) return after.version > before.version;
  return before.record === null || after.record === null
    ? before.record === after.record
    : sameBytes(before.record, after.record);
}

export function sameBytes(a: Bytes, b: Bytes): boolean {
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
}
