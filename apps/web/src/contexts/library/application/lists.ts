import {
  type CalendarDate,
  matchesSearch,
  nearestWarranty,
  type Product,
  searchKeys,
  type Warranty,
  warrantyExpiry,
  type WarrantyState,
  warrantyState,
} from '@torisetsu/domain/library';
import { isDeleted, type ProductEntry } from './state.ts';

/** 一覧の 1 行 */
export interface ListItem {
  readonly entry: ProductEntry;
  /** いちばん近い保証の期限。決まらなければ undefined */
  readonly warranty: WarrantyState | undefined;
}

/** 期限の一覧の 1 行。保証が複数あれば、1 つずつ出す */
export interface Deadline {
  readonly entry: ProductEntry;
  readonly type: Warranty['type'];
  readonly id: string;
  readonly state: WarrantyState;
}

const YEAR = 365;

/** 期限の近い順、期限のないもの (新しい順)、終わったもの (最近のものから) */
export function listProducts(entries: readonly ProductEntry[], today: CalendarDate): ListItem[] {
  const items = entries
    .filter((entry) => !isDeleted(entry))
    .map((entry) => ({ entry, warranty: nearestWarranty(entry.product, today) }));
  const rank = ({ warranty }: ListItem) => (!warranty ? 1 : warranty.phase === 'expired' ? 2 : 0);
  const days = ({ warranty }: ListItem) => warranty?.daysLeft ?? 0;
  const byNewest = (a: ListItem, b: ListItem) =>
    b.entry.product.editedAt - a.entry.product.editedAt;
  return items.sort(
    (a, b) =>
      rank(a) - rank(b) ||
      (rank(a) === 2 ? days(b) - days(a) : days(a) - days(b)) ||
      byNewest(a, b),
  );
}

/** 最近消したものから */
export function listDeleted(entries: readonly ProductEntry[]): ProductEntry[] {
  const deletedAt = ({ deletedAt, product }: ProductEntry) => deletedAt ?? product.deletedAt ?? 0;
  return entries.filter(isDeleted).sort((a, b) => deletedAt(b) - deletedAt(a));
}

/** まだ終わっていない保証を、近い順に分ける */
export function listDeadlines(
  entries: readonly ProductEntry[],
  today: CalendarDate,
): Record<'soon' | 'withinYear' | 'later', Deadline[]> {
  const deadlines = entries
    .filter((entry) => !isDeleted(entry))
    .flatMap((entry) => warrantiesOf(entry, today))
    .filter(({ state }) => state.phase !== 'expired')
    .sort((a, b) => a.state.daysLeft - b.state.daysLeft);
  const soon = deadlines.filter(({ state }) => state.phase === 'expiring');
  const rest = deadlines.filter(({ state }) => state.phase !== 'expiring');
  return {
    soon,
    withinYear: rest.filter(({ state }) => state.daysLeft <= YEAR),
    later: rest.filter(({ state }) => state.daysLeft > YEAR),
  };
}

/** 期限の決まる保証を、すべて */
export function warrantiesOf(entry: ProductEntry, today: CalendarDate): Deadline[] {
  const { warranties, purchasedOn } = entry.product;
  return warranties.flatMap((warranty) => {
    const expiresOn = warrantyExpiry(warranty, purchasedOn);
    if (expiresOn === undefined) return [];
    const { id, type } = warranty;
    return [{ entry, type, id, state: warrantyState(expiresOn, today) }];
  });
}

const keysOf = new WeakMap<Product | ProductEntry['product'], string[]>();

/** 名前・メーカー・型番の一部で探す。索引は、メモリにだけ置く */
export function search(items: readonly ListItem[], query: string): ListItem[] {
  return items.filter(({ entry: { product } }) => {
    let keys = keysOf.get(product);
    if (!keys) {
      keys = searchKeys(product);
      keysOf.set(product, keys);
    }
    return matchesSearch(keys, query);
  });
}
