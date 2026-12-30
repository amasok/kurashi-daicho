import {
  accepts,
  addPurchase,
  addStock,
  type CalendarDate,
  kindOf,
  priceRise,
  type Product,
  type Purchase,
  type PurchaseProblem,
  purchasesOf,
  removePurchase,
  removeStock,
  replacePurchase,
  replaceStock,
  sameToAgent,
  type Standard,
  type Stock,
  stockGap,
  type StockProblem,
  stocksOf,
  supplyOutlook,
  withStandard,
} from '@torisetsu/domain/library';
import { allRead } from './all-read.ts';
import { newCareId } from './care.ts';
import type { AnyProduct } from './records.ts';

// 消耗品の、標準の量・買った記録・家にある量 (docs/supplies.md の「エージェント」)。
// 返す項目は 1 つずつ選ぶ。形と長さは、もう確かめてある

/** 1 度に返す、買った記録と、家にある量の記録の、それぞれの数 */
const SHOWN = 20;

export const holdsPurchases = (product: AnyProduct): boolean =>
  accepts(kindOf(product), 'purchases');

export const shownPurchase = ({ id, on, price, quantity, unit, shop, note }: Purchase) => ({
  ...{ id, on, price, quantity, unit, shop, note },
});

export const shownStock = ({ id, on, quantity, unit }: Stock) => ({ id, on, quantity, unit });

/** 買った記録が抜けているかもしれない所。なければ undefined */
export function shownGap(product: AnyProduct, today: CalendarDate) {
  const gap = stockGap(product, today);
  if (!gap) return undefined;
  const { stockId, after, until, quantity, unit } = gap;
  return { stockId, after, until, quantity, unit };
}

/** 一覧に出す目安。消耗品でなければ undefined */
export function outlookSummary(product: AnyProduct, today: CalendarDate) {
  const outlook = supplyOutlook(product, today);
  return outlook?.status === 'too-few'
    ? { status: outlook.status, needed: outlook.needed }
    : outlook && { status: outlook.status, dueOn: outlook.dueOn };
}

/** 値上がり。単価は、割り切れないときの長い端数を落とす */
export function shownRise(product: AnyProduct, today: CalendarDate) {
  const rise = holdsPurchases(product) ? priceRise(product, today) : undefined;
  const plain = (amount: number) => Number(amount.toPrecision(6));
  return (
    rise && {
      latest: plain(rise.latest),
      usual: plain(rise.usual),
      percent: Math.round(rise.rate * 100),
    }
  );
}

export function suppliesOf(product: AnyProduct, today: CalendarDate) {
  if (!holdsPurchases(product)) return {};
  const { standard } = product;
  return {
    standard: standard && { quantity: standard.quantity, unit: standard.unit },
    purchases: purchasesOf(product).reverse().slice(0, SHOWN).map(shownPurchase),
    stocks: product.stocks && stocksOf(product).reverse().slice(0, SHOWN).map(shownStock),
    stockGap: shownGap(product, today),
    outlook: supplyOutlook(product, today),
    priceRise: shownRise(product, today),
  };
}

/** null は「空にする」 */
interface PurchaseChange {
  readonly id: string;
  readonly on?: string | undefined;
  readonly price?: number | null | undefined;
  readonly quantity?: number | null | undefined;
  readonly unit?: string | null | undefined;
  readonly shop?: string | null | undefined;
  readonly note?: string | null | undefined;
}

interface StockChange {
  readonly id: string;
  readonly on?: string | undefined;
  readonly quantity?: number | undefined;
  readonly unit?: string | null | undefined;
}

export interface SupplyChanges {
  readonly standard?:
    { readonly quantity: number; readonly unit?: string | null | undefined } | null | undefined;
  /** 直すだけ。足すのは `recordPurchase` */
  readonly purchases?: readonly PurchaseChange[] | undefined;
  readonly removePurchaseIds?: readonly string[] | undefined;
  /** 直すだけ。足すのは `recordStock` */
  readonly stocks?: readonly StockChange[] | undefined;
  readonly removeStockIds?: readonly string[] | undefined;
}

export type SupplyProblem =
  | 'unknown-item'
  | 'future-date'
  | 'invalid-purchase'
  | Extract<PurchaseProblem, 'too-old' | 'too-large'>;

const PROBLEMS = {
  invalid: 'invalid-purchase',
  changed: 'unknown-item',
  'too-old': 'too-old',
  'too-large': 'too-large',
} as const satisfies Record<PurchaseProblem | StockProblem, SupplyProblem>;

/** 空にするか、消す。もう空かどうかは見ない */
export const isEmptyingSupplies = ({
  standard,
  purchases = [],
  removePurchaseIds = [],
  stocks = [],
  removeStockIds = [],
}: SupplyChanges): boolean =>
  standard === null ||
  standard?.unit === null ||
  removePurchaseIds.length + removeStockIds.length > 0 ||
  [...purchases, ...stocks].some((change) => Object.values(change).includes(null));

/** 消す・標準の量・買った記録・家にある量の順に重ねる。人が確かめたことにはしないので、印は変えない */
export function applySupplies(
  product: Product,
  change: SupplyChanges,
  today: CalendarDate,
): Product | SupplyProblem {
  const { standard, purchases = [], removePurchaseIds = [], ...others } = change;
  const { stocks = [], removeStockIds = [], ...rest } = others;
  allRead(rest);
  const { agent, editedAt } = product;
  let after = product;
  for (const id of removePurchaseIds) {
    if (after.purchases?.some((purchase) => purchase.id === id)) {
      after = removePurchase(after, id, editedAt);
    }
  }
  for (const id of removeStockIds) {
    if (after.stocks?.some((stock) => stock.id === id)) after = removeStock(after, id, editedAt);
  }
  if (standard !== undefined) {
    const next = withStandard(after, standardOf(standard, product.standard), editedAt);
    if (next === 'invalid') return 'invalid-purchase';
    after = next;
  }
  const isFuture = (on: string | undefined, found: { readonly on: string }) =>
    on !== undefined && on > today && on !== found.on;
  for (const each of purchases) {
    const found = after.purchases?.find(({ id }) => id === each.id);
    if (!found) return 'unknown-item';
    if (isFuture(each.on, found)) return 'future-date';
    const next = replacePurchase(after, changedPurchase(found, each), editedAt);
    if (typeof next === 'string') return PROBLEMS[next];
    after = next;
  }
  for (const { id: stockId, on, quantity, unit, ...unread } of stocks) {
    allRead(unread);
    const found = after.stocks?.find(({ id }) => id === stockId);
    if (!found) return 'unknown-item';
    if (isFuture(on, found)) return 'future-date';
    const input = {
      id: found.id,
      on: (on ?? found.on) as CalendarDate,
      quantity: quantity ?? found.quantity,
      unit: changedText(unit, found.unit),
    };
    const next = replaceStock(after, input, editedAt);
    if (typeof next === 'string') return PROBLEMS[next];
    after = next;
  }
  return agent ? { ...after, agent } : after;
}

/** 単位を渡さなければ、いまの単位のままにする */
function standardOf(
  change: NonNullable<SupplyChanges['standard']> | null,
  before: Standard | undefined,
) {
  if (!change) return undefined;
  const { quantity, unit, ...rest } = change;
  allRead(rest);
  return { quantity, unit: changedText(unit, before?.unit) };
}

function changedPurchase(found: Purchase, change: Omit<PurchaseChange, 'id'>) {
  const { on, price = found.price, quantity = found.quantity, unit: given, ...others } = change;
  const { shop, note, ...rest } = others;
  allRead(rest);
  // 量のない単位は残せないので、量と一緒になくす
  const unit = quantity === null && given === undefined ? null : given;
  return {
    id: found.id,
    on: (on ?? found.on) as CalendarDate,
    price: price ?? undefined,
    quantity: quantity ?? undefined,
    unit: changedText(unit, found.unit),
    shop: changedText(shop, found.shop),
    note: changedText(note, found.note),
  };
}

const changedText = (
  given: string | null | undefined,
  current: string | undefined,
): string | undefined =>
  given === undefined ? current : (sameToAgent(given, current) ?? undefined);

/** 新しく買った記録。日付は、もう決めてある */
export interface NewPurchase {
  readonly on: CalendarDate;
  /** 分からなければ undefined */
  readonly price: number | undefined;
  readonly quantity?: number | undefined;
  readonly unit?: string | undefined;
  readonly shop?: string | undefined;
  readonly note?: string | undefined;
}

export function withNewPurchase(
  product: Product,
  id: string,
  { on, price, quantity, unit, shop, note, ...rest }: NewPurchase,
): Product | SupplyProblem {
  allRead(rest);
  const added = addPurchase(
    product,
    { id, on, price, quantity, unit, shop, note },
    product.editedAt,
  );
  return typeof added === 'string' ? PROBLEMS[added] : added;
}

/** 数えた、家にある量。日付は、もう決めてある */
export interface NewStock {
  readonly on: CalendarDate;
  readonly quantity: number;
  readonly unit?: string | undefined;
}

export function withNewStock(
  product: Product,
  { on, quantity, unit, ...rest }: NewStock,
): { readonly after: Product; readonly stockId: string } | SupplyProblem {
  allRead(rest);
  const stockId = newCareId();
  const after = addStock(product, { id: stockId, on, quantity, unit }, product.editedAt);
  return typeof after === 'string' ? PROBLEMS[after] : { after, stockId };
}
