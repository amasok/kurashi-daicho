import {
  canBeTargetOf,
  kindOf,
  nameWithTarget,
  oneLine,
  targetIdsOf,
} from '@torisetsu/domain/library';
import { isDeleted, type ProductEntry } from './state.ts';

// 契約と消耗品の名前に添える、対象 (docs/contract-targets.md)。起動のときから使うので、画面の節とは分けておく

const byId = new WeakMap<readonly ProductEntry[], ReadonlyMap<string, ProductEntry>>();

/** 同じ保管庫の記録。消したものも返す。まだ受け取っていないか、見つからなければ undefined */
export function entryIn(
  entries: readonly ProductEntry[],
  vaultId: string,
  id: string,
): ProductEntry | undefined {
  let found = byId.get(entries);
  if (!found) {
    found = new Map(entries.map((entry) => [`${entry.vaultId} ${entry.id}`, entry]));
    byId.set(entries, found);
  }
  return found.get(`${vaultId} ${id}`);
}

/** 付いている対象のうち、消していないもの。手放したものも入る。記録の順 */
export const liveTargets = (
  { vaultId, product }: Pick<ProductEntry, 'vaultId' | 'product'>,
  entries: readonly ProductEntry[],
): readonly ProductEntry[] =>
  targetIdsOf(product).flatMap((id) => {
    const found = entryIn(entries, vaultId, id);
    return found && !isDeleted(found) && canBeTargetOf(kindOf(product), found.product)
      ? [found]
      : [];
  });

/** 「遠隔操作アプリ（ファミリーカー ほか 1 件）」。呼び名があれば呼び名。対象がなければ、名前だけ */
export function namedWithTarget(entry: ProductEntry, entries: readonly ProductEntry[]): string {
  const { name, nickname } = entry.product;
  const [first, ...others] = liveTargets(entry, entries).map(({ product }) => ({
    name: oneLine(product.nickname ?? product.name),
  }));
  return nameWithTarget(oneLine(nickname ?? name), first, others.length);
}
