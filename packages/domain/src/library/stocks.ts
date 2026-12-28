import { markItemChecked } from './agent-mark.ts';
import { type CalendarDate, daysBetween } from './calendar-date.ts';
import { without } from './entries.ts';
import { isEqual } from './equal.ts';
import { itemKey } from './items.ts';
import { accepts, kindOf } from './kinds.ts';
import { oneLine } from './links.ts';
import {
  MAX_STOCKS,
  MAX_UNIT_LENGTH,
  type NewerProduct,
  type Product,
  type Purchase,
  type Stock,
} from './product.ts';
import { oldestOf } from './purchase-limit.ts';
import { isQuantity, unitKey } from './quantity.ts';
import { fits, sized } from './record-input.ts';

// 消耗品の、家にある量の記録と、その間の減り (docs/supplies.md の「家にある量」)

type AnyProduct = Product | NewerProduct;

/** なくなっていれば 0 */
const isLeft = (quantity: number): boolean => quantity === 0 || isQuantity(quantity);

/** 足し引きの小さなずれで、ちょうど 0 のものが 0 でなくならないようにする */
const rounded = (quantity: number): number => Number(quantity.toFixed(6));

/** 家にある量の記録。古い順で、同じ日なら並びの順。範囲を外れた値も、そのまま返す */
export const stocksOf = ({ stocks = [] }: Pick<AnyProduct, 'stocks'>): Stock[] =>
  [...stocks].sort((a, b) => (a.on < b.on ? -1 : a.on > b.on ? 1 : 0));

/** 画面と道具で入れるもの。まだ確かめていない */
export interface StockInput {
  /** 新しく作るなら `careId` の短い ID。直すなら、その記録の ID */
  readonly id: string;
  readonly on: CalendarDate;
  /** 0 は、なくなった */
  readonly quantity: number;
  /** 足すときに省けば、標準の単位になる。単位をなくすなら '' */
  readonly unit?: string | undefined;
}

export type StockProblem =
  /** 種類か、値の決まりに合わない */
  | 'invalid'
  /** 足す ID がもうあるか、直す記録がないか、見せていた「抜けているかもしれません」が変わった */
  | 'changed'
  /** 上限までいっぱいで、残っているどれよりも古い。足しても、すぐに外れる */
  | 'too-old'
  /** 記録の大きさの上限を超える */
  | 'too-large';

/** 家にある量を足す。上限を超えるなら、いちばん古いものを外す */
export function addStock(product: Product, input: StockInput, now: number): Product | StockProblem {
  const { stocks = [], standard } = product;
  if (!accepts(kindOf(product), 'purchases')) return 'invalid';
  if (stocks.some(({ id }) => id === input.id)) return 'changed';
  const stock = toStock(
    { ...input, unit: input.unit ?? standard?.unit },
    undefined,
    standard?.unit,
  );
  if (!stock) return 'invalid';
  const oldest = stocks.length >= MAX_STOCKS ? oldestOf(stocks) : undefined;
  if (oldest && stock.on < oldest.on) return 'too-old';
  const kept = stocks.filter((each) => each !== oldest);
  const marked = oldest ? markItemChecked(product, itemKey('stock', oldest.id)) : product;
  return sized(product, withStocks(marked, [...kept, stock], now));
}

/** 家にある量を直す。省いた単位は、なくす。知らない項目は残す */
export function replaceStock(
  product: Product,
  input: StockInput,
  now: number,
): Product | StockProblem {
  const found = product.stocks?.find(({ id }) => id === input.id);
  if (!found) return 'changed';
  const stock = toStock(input, found, found.unit);
  if (!stock) return 'invalid';
  // 日か単位が変われば、「そのまま」にした量も意味が変わる
  const isSameSpan = stock.on === found.on && unitKey(stock) === unitKey(found);
  const rest = without(found, isSameSpan ? ['unit'] : ['unit', 'extra']);
  return withReplaced(product, { ...rest, ...stock }, now);
}

export const removeStock = (product: Product, id: string, now: number): Product =>
  withStocks(
    markItemChecked(product, itemKey('stock', id)),
    (product.stocks ?? []).filter((stock) => stock.id !== id),
    now,
  );

/** @returns 決まりに合わなければ undefined。前から入っている値は、範囲を外れていても断らない */
function toStock(
  { id, on, quantity, unit: given = '' }: StockInput,
  found: Stock | undefined,
  knownUnit: string | undefined,
): Stock | undefined {
  const unit = oneLine(given).trim();
  const isUsable = isLeft(quantity) || quantity === found?.quantity;
  if (!isUsable || !fits(unit, MAX_UNIT_LENGTH, knownUnit)) return undefined;
  return { id, on, quantity, ...(unit && { unit }) };
}

const withReplaced = (product: Product, stock: Stock, now: number): Product | 'too-large' =>
  sized(
    product,
    withStocks(
      markItemChecked(product, itemKey('stock', stock.id)),
      (product.stocks ?? []).map((each) => (each.id === stock.id ? stock : each)),
      now,
    ),
  );

/** 1 つもなくなったら、項目ごと外す */
const withStocks = (product: Product, stocks: readonly Stock[], editedAt: number): Product => ({
  ...without(product, ['stocks']),
  ...(stocks.length > 0 && { stocks }),
  editedAt,
});

/**
 * 今日までの、使える記録。古い順に、1 日に 1 つ。同じ日に数え直していれば、並びの後ろのもの。
 * その日に買った分は、もう入っているものとする
 */
export function countedStocks(product: Pick<AnyProduct, 'stocks'>, today: CalendarDate): Stock[] {
  const usable = stocksOf(product).filter(({ on, quantity }) => on <= today && isLeft(quantity));
  return [...new Map(usable.map((stock) => [stock.on, stock])).values()];
}

/** その日に使う記録。同じ日に数え直していれば、後のもの */
export function stockOn(product: Pick<AnyProduct, 'stocks'>, on: CalendarDate): Stock | undefined {
  const last = countedStocks(product, on).at(-1);
  return last?.on === on ? last : undefined;
}

/** 足そうとしているものが、もう記録してあるか。単位を省けば、標準の単位で比べる */
export const isSameStock = (
  { standard }: Pick<AnyProduct, 'standard'>,
  stock: Stock,
  { quantity, unit = standard?.unit }: Pick<StockInput, 'quantity' | 'unit'>,
): boolean => stock.quantity === quantity && unitKey(stock) === unitKey({ unit });

/** 在庫と在庫の間 */
interface StockSpan {
  readonly from: Stock;
  readonly to: Stock;
  readonly days: number;
  /** 使った量。負なら、買った記録より多く残っている */
  readonly used: number;
}

/** 使った量が分かる区間だけ。間に買った量が分からないか、単位が違えば、入れない */
function stockSpans(
  stocks: readonly Stock[],
  purchases: readonly Purchase[],
): readonly StockSpan[] {
  return stocks.slice(1).flatMap((to, index) => {
    const from = stocks[index];
    if (!from || unitKey(from) !== unitKey(to)) return [];
    const between = purchases.filter(({ on }) => on > from.on && on <= to.on);
    const bought = boughtIn(unitKey(to), between);
    if (bought === undefined) return [];
    const used = rounded(from.quantity + bought - to.quantity);
    return [{ from, to, days: daysBetween(from.on, to.on), used }];
  });
}

/** 量 1 つ分が何日もつか。`on` は、それが分かった日 */
export interface Pace {
  readonly on: CalendarDate;
  readonly pace: number;
}

/**
 * 在庫と在庫の間の減りから求めたペース。`unit` と同じ単位の区間だけを使う。
 * 減りがちょうど 0 の区間は、その日数を次の区間に足す。捨てると、こまめに数えるほど速く出るため。
 * 増えた区間と、使った量の分からない区間は外し、足してきた日数もそこで切る。家に 1 つもなかった
 * 区間も切る。使わなかったのではなく、使えなかったため。最後が 0 の区間なら、次に減るまで使わない
 */
export function stockPaces(
  stocks: readonly Stock[],
  purchases: readonly Purchase[],
  unit: string,
): readonly Pace[] {
  const paces: Pace[] = [];
  let unchanged: { readonly to: Stock; readonly days: number } | undefined;
  for (const { from, to, days: length, used } of stockSpans(stocks, purchases)) {
    if (unitKey(to) !== unit) continue;
    const days = length + (unchanged?.to === from ? unchanged.days : 0);
    unchanged = used === 0 && to.quantity > 0 ? { to, days } : undefined;
    if (used > 0) paces.push({ on: to.on, pace: days / used });
  }
  return paces;
}

/** 買った量の合計。1 つでも、量が分からないか、単位が違えば undefined */
export function boughtIn(unit: string, purchases: readonly Purchase[]): number | undefined {
  let total = 0;
  for (const purchase of purchases) {
    if (!isQuantity(purchase.quantity) || unitKey(purchase) !== unit) return undefined;
    total += purchase.quantity;
  }
  return total;
}

/** 買った記録が抜けているかもしれない所。前の在庫と、その後に買った量より、多く残っている */
export interface StockGap {
  /** 多く残っていた記録 */
  readonly stockId: string;
  /** 抜けている記録の日は、この日より後 */
  readonly after: CalendarDate;
  /** 抜けている記録の日は、この日まで */
  readonly until: CalendarDate;
  /** 足りない量。少なくとも、これだけ買っている */
  readonly quantity: number;
  readonly unit?: string;
}

/**
 * いちばん新しい在庫と、その前の在庫の間だけを見る。人が「そのまま」にした量までなら返さない
 * @returns 消耗品でないか、もう買わないか、消していても undefined
 */
export function stockGap(product: AnyProduct, today: CalendarDate): StockGap | undefined {
  if (!accepts(kindOf(product), 'purchases')) return undefined;
  if (product.disposedOn !== undefined || product.deletedAt !== undefined) return undefined;
  const [span] = stockSpans(countedStocks(product, today).slice(-2), product.purchases ?? []);
  if (!span || span.used >= 0 || -span.used <= (span.to.extra ?? 0)) return undefined;
  const { from, to, used } = span;
  return {
    ...{ stockId: to.id, after: from.on, until: to.on, quantity: -used },
    ...(to.unit !== undefined && { unit: to.unit }),
  };
}

/**
 * 「抜けているかもしれません」を、そのままにする。多かった量を記録に書くので、どの端末でも、開き直しても
 * 出ない。後で直して、もっと多くなれば、また出る
 * @param gap 人に見せていたもの
 */
export function keepStockGap(
  product: Product,
  gap: StockGap,
  today: CalendarDate,
  now: number,
): Product | StockProblem {
  const found = product.stocks?.find(({ id }) => id === gap.stockId);
  if (!found || !isEqual(stockGap(product, today), gap)) return 'changed';
  return withReplaced(product, { ...found, extra: gap.quantity }, now);
}
