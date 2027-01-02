import {
  type CalendarDate,
  canBeTargetOf,
  type ContractTarget,
  fold,
  isInUsd,
  type LinkingKind,
  linkingKindsOf,
  matchesSearch,
  nearestDeadline,
  type Outlook,
  payingOf,
  supplyOutlook,
  targetOf,
} from '@torisetsu/domain/library';
import { isDeleted, isDisposed, type LibraryState, type ProductEntry } from './state.ts';
import { byName, currentContracts, linkedTo } from './target-links.ts';
import { entryIn, liveTargets } from './target-names.ts';

// 契約と消耗品の対象を、画面に出すために調べる (docs/contract-targets.md)。勝手に外すことはしない

/**
 * 付いている対象。
 * - `shown`: 開ける。手放したものも入る
 * - `deleted`: 「消したもの」にある
 * - `missing`: 最後まで受け取っても、見つからないか、対象になれない種類だった
 * - `waiting`: まだ受け取っていないかもしれない。なくなったとは言えない
 */
export type LinkedTarget =
  | { readonly status: 'shown'; readonly target: ContractTarget; readonly entry: ProductEntry }
  | { readonly status: 'deleted' | 'missing' | 'waiting'; readonly target: ContractTarget };

type Received = Pick<LibraryState, 'complete' | 'receiving' | 'problem' | 'unread'>;

/** 手元にない記録を、もうないと言ってよいか。受け取りの途中か、読めない変更があれば、言えない */
const isSettled = ({ complete, receiving, problem, unread }: Received): boolean =>
  complete && !receiving && problem === null && unread === 0;

export const linkedTargets = (
  state: Received & Pick<LibraryState, 'entries'>,
  vaultId: string,
  from: LinkingKind,
  targets: readonly ContractTarget[],
): readonly LinkedTarget[] =>
  targets.map((target) => {
    const entry = entryIn(state.entries, vaultId, target.id);
    if (!entry) return { status: isSettled(state) ? 'missing' : 'waiting', target };
    if (!canBeTargetOf(from, entry.product)) return { status: 'missing', target };
    return isDeleted(entry) ? { status: 'deleted', target } : { status: 'shown', target, entry };
  });

/** 対象に選べるもの。名前の順。消したものと手放したものは出さない */
export const targetChoices = (
  entries: readonly ProductEntry[],
  vaultId: string,
  from: LinkingKind,
): readonly ProductEntry[] =>
  entries
    .filter(
      (entry) =>
        entry.vaultId === vaultId &&
        !isDeleted(entry) &&
        !isDisposed(entry) &&
        canBeTargetOf(from, entry.product),
    )
    .sort(byName);

/** 名前か呼び名に、打った言葉がすべて入っているもの */
export function searchChoices(
  choices: readonly ProductEntry[],
  query: string,
): readonly ProductEntry[] {
  return choices.filter(({ product: { name, nickname = '' } }) =>
    matchesSearch([fold(name), fold(nickname)], query),
  );
}

export const toTarget = ({ id, product }: ProductEntry): ContractTarget => targetOf(id, product);

/** 月あたりの額。通貨ごと */
export interface MonthlyAmounts {
  readonly jpy: number | undefined;
  readonly usd: number | undefined;
}

/** 「関連する契約」の 1 行 */
export interface RelatedContract {
  readonly entry: ProductEntry;
  /** いま払うものがなければ、どちらも undefined */
  readonly monthly: MonthlyAmounts;
  /** 自動で続くものは、次に来る日 */
  readonly deadline: ReturnType<typeof nearestDeadline>;
  /** 消していない、ほかの対象の数。額は割らない */
  readonly others: number;
}
export interface RelatedSupply {
  readonly entry: ProductEntry;
  readonly outlook: Outlook | undefined;
}
export interface Related {
  /** この記録に付けられる種類 */
  readonly kinds: readonly LinkingKind[];
  readonly contracts: readonly RelatedContract[];
  /** 解約した契約。新しいものから */
  readonly ended: readonly ProductEntry[];
  /** 買わなくなったものは入らない */
  readonly supplies: readonly RelatedSupply[];
}

export function relatedOf(
  entries: readonly ProductEntry[],
  target: ProductEntry,
  today: CalendarDate,
): Related {
  return {
    kinds: linkingKindsOf(target.product),
    contracts: currentContracts(entries, target).map((entry) => ({
      entry,
      monthly: monthlyOf(entry, today),
      deadline: nearestDeadline(entry.product, today),
      others: liveTargets(entry, entries).filter(({ id }) => id !== target.id).length,
    })),
    ended: linkedTo(entries, target, 'contract')
      .filter(isDisposed)
      .sort(
        (a, b) =>
          (b.product.disposedOn ?? '').localeCompare(a.product.disposedOn ?? '') || byName(a, b),
      ),
    supplies: linkedTo(entries, target, 'supply')
      .filter((entry) => !isDisposed(entry))
      .sort(byName)
      .map((entry) => ({ entry, outlook: supplyOutlook(entry.product, today) })),
  };
}

function monthlyOf({ product }: ProductEntry, today: CalendarDate): MonthlyAmounts {
  const all = payingOf(product, today);
  const sum = (each: typeof all) =>
    each.length === 0 ? undefined : each.reduce((total, { monthly }) => total + monthly, 0);
  return {
    jpy: sum(all.filter((one) => !isInUsd(one))),
    usd: sum(all.filter(isInUsd)),
  };
}
