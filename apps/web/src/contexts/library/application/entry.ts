import { heldMark } from './held.ts';
import { decide, expiredOf } from './outbox.ts';
import { editable, hasUnread, latestOf, type Shown } from './shelf.ts';
import type { MovedTo } from './ports.ts';
import type { OpenedProduct } from './records.ts';
import type { MovedHow, ProductEntry, VaultChoice, Waiting } from './state.ts';

/**
 * 一覧と製品の画面に出すもの。送っていない変更があれば、自分の値を出す
 * @param checkedAt 控えが最新だと確かめた、サーバーの時計での日時
 * @param canChange この保管庫のものを直せる
 * @param withPrices 見せる値段を合わせる
 * @param movedOf 移された先と、送っていない変更をどうするか
 */
export function toEntry(
  shown: Shown,
  complete: boolean,
  checkedAt: number | null,
  canChange: boolean,
  withPrices: (product: OpenedProduct['product']) => OpenedProduct['product'],
  movedOf: (to: MovedTo) => { readonly how: MovedHow; readonly vault: VaultChoice | null },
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
    product: withPrices(product),
    locked,
    deletedAt,
    expired: expiredOf(shown, checkedAt),
    createdBy: creatorIn(copy),
    waiting: pending && waitingOf(shown, complete, canChange, movedOf),
    unsentFiles: pending?.files.map((file) => file.id) ?? [],
  };
}

/** 前の版の画面が置いた控えには、入れた人がないので、自分とみなさない */
function creatorIn(copy: Shown['copy']): string | null | undefined {
  if (!copy || copy.state.record === null) return null;
  return copy.state.createdBy ?? (copy.written && copy.state.version === 1 ? null : undefined);
}

function waitingOf(
  shown: Shown,
  complete: boolean,
  canChange: boolean,
  movedOf: Parameters<typeof toEntry>[5],
): Waiting {
  const seen = heldMark(shown);
  const { pending, contents } = shown;
  const decision = decide(shown, complete);
  if (decision.step === 'moved') return { step: 'moved', ...movedOf(decision.to), seen };
  // 前に別の理由で断られていても、いまは送り直せない
  if (pending?.refused) {
    return { step: 'refused', reason: canChange ? pending.refused : 'view-only', seen };
  }
  // 残すほうを選んでも、送れない。ほかの保管庫に入れるか、捨てるかを決めてもらう
  if (!canChange && ['choose', 'gone', 'update-required'].includes(decision.step)) {
    return { step: 'refused', reason: 'view-only', seen };
  }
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
