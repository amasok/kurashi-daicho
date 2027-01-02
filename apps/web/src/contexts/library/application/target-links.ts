import {
  canBeTargetOf,
  isLinkedTo,
  kindOf,
  type LinkingKind,
  linkingKindsOf,
} from '@torisetsu/domain/library';
import { isDeleted, isDisposed, type LibraryState, type ProductEntry } from './state.ts';
import { cutTargets } from './target-names.ts';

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

export type Received = Pick<LibraryState, 'complete' | 'receiving' | 'problem' | 'unread'>;

/** 手元にない記録を、もうないと言ってよいか。受け取りの途中か、読めない変更があれば、言えない */
export const isSettled = ({ complete, receiving, problem, unread }: Received): boolean =>
  complete && !receiving && problem === null && unread === 0;

/** 移すと、ひも付けが切れるもの */
export interface CutLinks {
  /** 一緒に移らず、外れる対象。名前の分かるもの */
  readonly targets: readonly ProductEntry[];
  /** 外れる対象のうち、消したか、もうないもの */
  readonly unnamed: number;
  /** 外れる対象のうち、まだ受け取っていないだけかもしれないもの */
  readonly waiting: number;
  /** 一緒に移らない、続いている契約と、使っている消耗品 */
  readonly contracts: readonly ProductEntry[];
  readonly supplies: readonly ProductEntry[];
}

/**
 * 移す前に知らせる、切れるひも付け。もう同じ移す先へ移してある対象は、移した先でつながる
 * @param moving 一緒に移すもの
 */
export function cutLinks(
  state: Received & Pick<LibraryState, 'entries' | 'movedIds'>,
  moving: readonly ProductEntry[],
  toVaultId: string,
): CutLinks {
  const ids = new Set(moving.map(({ vaultId, id }) => `${vaultId} ${id}`));
  const isMoving = ({ vaultId, id }: ProductEntry) => ids.has(`${vaultId} ${id}`);
  const targets = new Map<string, ProductEntry>();
  const [unnamed, waiting] = [new Set<string>(), new Set<string>()];
  const [contracts, supplies] = [new Set<ProductEntry>(), new Set<ProductEntry>()];
  for (const entry of moving) {
    for (const [id, found] of cutTargets(state, entry, isMoving, toVaultId)) {
      if (!found && !isSettled(state)) waiting.add(id);
      else if (found && !isDeleted(found) && canBeTargetOf(kindOf(entry.product), found.product)) {
        targets.set(id, found);
      } else unnamed.add(id);
    }
    for (const from of linkingKindsOf(entry.product)) {
      for (const linked of linkedTo(state.entries, entry, from)) {
        if (isMoving(linked) || isDisposed(linked)) continue;
        (from === 'contract' ? contracts : supplies).add(linked);
      }
    }
  }
  return {
    ...{ targets: [...targets.values()].sort(byName), unnamed: unnamed.size },
    waiting: waiting.size,
    ...{ contracts: [...contracts].sort(byName), supplies: [...supplies].sort(byName) },
  };
}
