import { heldMark } from './held.ts';
import { decide, expiredOf } from './outbox.ts';
import { editable, hasUnread, latestOf, type Shown } from './shelf.ts';
import type { ProductEntry, Waiting } from './state.ts';

/**
 * 一覧と製品の画面に出すもの。送っていない変更があれば、自分の値を出す
 * @param checkedAt 控えが最新だと確かめた、サーバーの時計での日時
 */
export function toEntry(
  shown: Shown,
  complete: boolean,
  checkedAt: number | null,
): Omit<ProductEntry, 'vaultId'> | null {
  const { id, copy, pending, contents } = shown;
  const mine = latestOf(shown);
  const latest = mine ?? contents.copy;
  if (!latest) return null;
  // 自分の変更を開けないときは、控えを見せるだけにする
  const locked = latest.status === 'newer' ? 'newer' : hasUnread(shown) || !mine ? 'unread' : null;
  const { product } = latest;
  const state = copy?.state;
  const deletedAt = state?.record && product.deletedAt !== undefined ? state.deletedAt : null;
  return {
    id,
    version: state?.version ?? 0,
    generation: copy?.generation ?? 0,
    product,
    locked,
    deletedAt,
    expired: expiredOf(shown, checkedAt),
    waiting: pending && waitingOf(shown, complete),
    unsentFiles: pending?.files.map((file) => file.id) ?? [],
  };
}

function waitingOf(shown: Shown, complete: boolean): Waiting {
  const seen = heldMark(shown);
  const { pending, contents } = shown;
  if (pending?.refused) return { step: 'refused', reason: pending.refused, seen };
  const decision = decide(shown, complete);
  const mine = editable(contents.mine);
  switch (decision.step) {
    case 'choose': {
      if (!mine) return { step: 'send', seen };
      const { conflicts, theirs } = decision;
      const origin = pending?.review ? 'server' : 'device';
      return { step: 'choose', origin, conflicts, theirs, mine, seen };
    }
    case 'gone':
    case 'update-required':
      return { step: decision.step, seen };
    default:
      return { step: 'send', seen };
  }
}
