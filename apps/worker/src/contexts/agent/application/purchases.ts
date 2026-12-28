import {
  accepts,
  addPurchase,
  type CalendarDate,
  kindOf,
  priceRise,
  type Product,
  type Purchase,
  type PurchaseProblem,
  purchasesOf,
  removePurchase,
  replacePurchase,
  sameToAgent,
  type Standard,
  supplyOutlook,
  withStandard,
} from '@torisetsu/domain/library';
import type { AnyProduct } from './records.ts';

// 消耗品の、標準の量と買った記録 (docs/supplies.md の「エージェント」)。
// 返す項目は 1 つずつ選ぶ。形と長さは、もう確かめてある

/** 1 度に返す買った記録の数 */
const SHOWN_PURCHASES = 20;

export const holdsPurchases = (product: AnyProduct): boolean =>
  accepts(kindOf(product), 'purchases');

export const shownPurchase = ({ id, on, price, quantity, unit, shop, note }: Purchase) => ({
  ...{ id, on, price, quantity, unit, shop, note },
});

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
    purchases: purchasesOf(product).reverse().slice(0, SHOWN_PURCHASES).map(shownPurchase),
    outlook: supplyOutlook(product, today),
    priceRise: shownRise(product, today),
  };
}

/** null は「空にする」 */
interface PurchaseChange {
  readonly id: string;
  readonly on?: string | undefined;
  readonly price?: number | undefined;
  readonly quantity?: number | null | undefined;
  readonly unit?: string | null | undefined;
  readonly shop?: string | null | undefined;
  readonly note?: string | null | undefined;
}

export interface SupplyChanges {
  readonly standard?:
    { readonly quantity: number; readonly unit?: string | null | undefined } | null | undefined;
  /** 直すだけ。足すのは `recordPurchase` */
  readonly purchases?: readonly PurchaseChange[] | undefined;
  readonly removePurchaseIds?: readonly string[] | undefined;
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
} as const satisfies Record<PurchaseProblem, SupplyProblem>;

/** 空にするか、消す。もう空かどうかは見ない */
export const isEmptyingSupplies = ({
  standard,
  purchases = [],
  removePurchaseIds = [],
}: SupplyChanges): boolean =>
  standard === null ||
  standard?.unit === null ||
  removePurchaseIds.length > 0 ||
  purchases.some((change) => Object.values(change).includes(null));

/** 消す・標準の量・直すの順に重ねる。人が確かめたことにはしないので、印は変えない */
export function applySupplies(
  product: Product,
  { standard, purchases = [], removePurchaseIds = [] }: SupplyChanges,
  today: CalendarDate,
): Product | SupplyProblem {
  const { agent, editedAt } = product;
  let after = product;
  for (const id of removePurchaseIds) {
    if (after.purchases?.some((purchase) => purchase.id === id)) {
      after = removePurchase(after, id, editedAt);
    }
  }
  if (standard !== undefined) {
    const next = withStandard(after, standardOf(standard, product.standard), editedAt);
    if (next === 'invalid') return 'invalid-purchase';
    after = next;
  }
  for (const change of purchases) {
    const found = after.purchases?.find(({ id }) => id === change.id);
    if (!found) return 'unknown-item';
    if (change.on !== undefined && change.on > today && change.on !== found.on) {
      return 'future-date';
    }
    const next = replacePurchase(after, changedPurchase(found, change), editedAt);
    if (typeof next === 'string') return PROBLEMS[next];
    after = next;
  }
  return agent ? { ...after, agent } : after;
}

/** 単位を渡さなければ、いまの単位のままにする */
const standardOf = (
  change: NonNullable<SupplyChanges['standard']> | null,
  before: Standard | undefined,
) =>
  change ? { quantity: change.quantity, unit: changedText(change.unit, before?.unit) } : undefined;

function changedPurchase(found: Purchase, change: PurchaseChange) {
  const { quantity = found.quantity } = change;
  // 量のない単位は残せないので、量と一緒になくす
  const unit = change.quantity === null && change.unit === undefined ? null : change.unit;
  return {
    id: found.id,
    on: (change.on ?? found.on) as CalendarDate,
    price: change.price ?? found.price,
    quantity: quantity ?? undefined,
    unit: changedText(unit, found.unit),
    shop: changedText(change.shop, found.shop),
    note: changedText(change.note, found.note),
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
  readonly price: number;
  readonly quantity?: number | undefined;
  readonly unit?: string | undefined;
  readonly shop?: string | undefined;
  readonly note?: string | undefined;
}

export function withNewPurchase(
  product: Product,
  id: string,
  { on, price, quantity, unit, shop, note }: NewPurchase,
): Product | SupplyProblem {
  const added = addPurchase(
    product,
    { id, on, price, quantity, unit, shop, note },
    product.editedAt,
  );
  return typeof added === 'string' ? PROBLEMS[added] : added;
}
