import {
  type CalendarDate,
  deletedDocuments,
  matchesSearch,
  nearestWarranty,
  type Product,
  type ProductDocument,
  searchKeys,
  type Warranty,
  warrantyExpiry,
  type WarrantyState,
  warrantyState,
  withoutExpired,
} from '@torisetsu/domain/library';
import { isDeleted, isDisposed, isInUse, type ProductEntry } from './state.ts';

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
    .filter(isInUse)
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

/** 同じ年に買ったもの。購入日がなければ、year は null */
export interface PurchaseYear {
  readonly year: number | null;
  readonly items: readonly ListItem[];
}

/** 買った順。新しい年が上で、購入日のないものは最後 */
export function groupByPurchase(items: readonly ListItem[]): PurchaseYear[] {
  const date = ({ entry }: ListItem) => entry.product.purchasedOn ?? '';
  const years = new Map<number | null, ListItem[]>();
  const sorted = [...items].sort(
    (a, b) => compare(date(b), date(a)) || b.entry.product.editedAt - a.entry.product.editedAt,
  );
  for (const item of sorted) {
    // 時差で年がずれないように、文字列のまま読む
    const year = Number(date(item).slice(0, 4)) || null;
    const found = years.get(year);
    if (found) found.push(item);
    else years.set(year, [item]);
  }
  return [...years].map(([year, found]) => ({ year, items: found }));
}

/** 手放したもの。最近手放したものから。期限は出さない */
export function listDisposed(entries: readonly ProductEntry[]): ListItem[] {
  const date = ({ product }: ProductEntry) => product.disposedOn ?? '';
  return entries
    .filter(isDisposed)
    .sort((a, b) => compare(date(b), date(a)) || b.product.editedAt - a.product.editedAt)
    .map((entry) => ({ entry, warranty: undefined }));
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** 最近消したものから */
export function listDeleted(entries: readonly ProductEntry[]): ProductEntry[] {
  const deletedAt = ({ deletedAt, product }: ProductEntry) => deletedAt ?? product.deletedAt ?? 0;
  return entries.filter(isDeleted).sort((a, b) => deletedAt(b) - deletedAt(a));
}

/** 製品は残したまま、消した書類 */
export interface DeletedDocument {
  readonly entry: ProductEntry;
  readonly document: ProductDocument;
}

/**
 * 最近消したものから。もう戻せないと分かっているものは出さない。
 * 端末の時計はずれていることがあるので、日付だけでは隠さない
 */
export const listDeletedDocuments = (entries: readonly ProductEntry[]): DeletedDocument[] =>
  entries
    .filter((entry) => !isDeleted(entry))
    .flatMap((entry) =>
      deletedDocuments(withoutExpired(entry.product as Product, entry.expired)).map((document) => ({
        entry,
        document,
      })),
    )
    .sort((a, b) => (b.document.deletedAt ?? 0) - (a.document.deletedAt ?? 0));

/** まだ終わっていない保証を、近い順に分ける */
export function listDeadlines(
  entries: readonly ProductEntry[],
  today: CalendarDate,
): Record<'soon' | 'withinYear' | 'later', Deadline[]> {
  const deadlines = entries
    .filter(isInUse)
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

/** 名前・呼び名・メーカー・型番・メモの一部で探す。索引は、メモリにだけ置く */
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
