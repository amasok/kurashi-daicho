import {
  canBeTargetOf,
  isLinkedTo,
  kindOf,
  type LinkingKind,
  linkingKindsOf,
  targetIdsOf,
} from '@torisetsu/domain/library';
import { isDeleted, isDisposed, type LibraryState, type ProductEntry } from './state.ts';
import { entryIn } from './target-names.ts';

// 対象から、付いている契約と消耗品をたどる (docs/contract-targets.md)

const JAPANESE = new Intl.Collator('ja');
const nameOf = ({ product }: ProductEntry): string => product.nickname ?? product.name;
export const byName = (a: ProductEntry, b: ProductEntry): number =>
  JAPANESE.compare(nameOf(a), nameOf(b));

/** その対象に付いている、消していない記録 */
export const linkedTo = (
  entries: readonly ProductEntry[],
  { id, vaultId, product }: ProductEntry,
  from: LinkingKind,
): readonly ProductEntry[] =>
  canBeTargetOf(from, product)
    ? entries.filter(
        (entry) =>
          entry.vaultId === vaultId &&
          kindOf(entry.product) === from &&
          !isDeleted(entry) &&
          isLinkedTo(entry.product, id),
      )
    : [];

/** その対象の、続いている契約。名前の順 */
export const currentContracts = (
  entries: readonly ProductEntry[],
  target: ProductEntry,
): readonly ProductEntry[] =>
  linkedTo(entries, target, 'contract')
    .filter((entry) => !isDisposed(entry))
    .sort(byName);

/** 移すと、ひも付けが切れるもの */
export interface CutLinks {
  /** 一緒に移らず、外れる対象。名前の分かるもの */
  readonly targets: readonly ProductEntry[];
  /** 外れる対象のうち、消したか、手元にないもの */
  readonly unnamed: number;
  /** 一緒に移らない、続いている契約と、使っている消耗品 */
  readonly contracts: readonly ProductEntry[];
  readonly supplies: readonly ProductEntry[];
}

/**
 * 移す前に知らせる、切れるひも付け。もう同じ移す先へ移してある対象は、移した先でつながる
 * @param moving 一緒に移すもの
 */
export function cutLinks(
  { entries, movedIds }: Pick<LibraryState, 'entries' | 'movedIds'>,
  moving: readonly ProductEntry[],
  toVaultId: string,
): CutLinks {
  const ids = new Set(moving.map(({ vaultId, id }) => `${vaultId} ${id}`));
  const isMoving = ({ vaultId, id }: ProductEntry) => ids.has(`${vaultId} ${id}`);
  const targets = new Map<string, ProductEntry>();
  const unnamed = new Set<string>();
  const [contracts, supplies] = [new Set<ProductEntry>(), new Set<ProductEntry>()];
  for (const entry of moving) {
    for (const id of targetIdsOf(entry.product)) {
      const found = entryIn(entries, entry.vaultId, id);
      if (found && isMoving(found)) continue;
      const arrived = entryIn(entries, toVaultId, movedIds.get(id) ?? '');
      if (arrived && canBeTargetOf(kindOf(entry.product), arrived.product)) continue;
      if (found && !isDeleted(found) && canBeTargetOf(kindOf(entry.product), found.product)) {
        targets.set(id, found);
      } else unnamed.add(id);
    }
    for (const from of linkingKindsOf(entry.product)) {
      for (const linked of linkedTo(entries, entry, from)) {
        if (isMoving(linked) || isDisposed(linked)) continue;
        (from === 'contract' ? contracts : supplies).add(linked);
      }
    }
  }
  return {
    ...{ targets: [...targets.values()].sort(byName), unnamed: unnamed.size },
    ...{ contracts: [...contracts].sort(byName), supplies: [...supplies].sort(byName) },
  };
}
