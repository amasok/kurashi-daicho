import {
  isBarWeight,
  isGold,
  latestQuote,
  ONE,
  perOf,
  isHolding,
  roundedYen,
  scaled,
} from './asset.ts';
import type { CalendarDate } from './calendar-date.ts';
import { isDollar } from './currency.ts';
import { without } from './entries.ts';
import { type HeldLot, heldLot, historiesIn, lotFigures, quantityOn } from './holding.ts';
import type { Lot, NewerProduct, Product, Quote, StockSplit } from './product.ts';
import { SPLIT_ORIGIN, splitSourceOf, splitTradeId } from './split-source.ts';
import { splitPriceDay } from './stock-split.ts';

// 前の日の終わりに持っていた数・取得額・値段と、その間の売り買い (docs/assets.md の「推移」)。
// 分からないものを、いまの値で埋めない

type Trading = Pick<
  Product | NewerProduct,
  'asset' | 'lots' | 'trades' | 'tradeSums' | 'stockSplits'
>;
/** 売買と分割を当てない、始まりの持ち分を見るためのもの */
const untraded = ({ asset }: Trading): Trading => (asset ? { asset } : {});
type Histories = ReturnType<typeof historiesIn>;

/** その日の持ち分。`none` は持っていなかった。`unknown` は、いくつ持っていたか、記録から戻せない */
export type LotOnDay = HeldLot | 'none' | 'unknown';

/** 元の持ち分に、出した分の売買が残っている、精錬分割でできた持ち分か */
const hasSource = (product: Trading, { id }: Pick<Lot, 'id'>): boolean => {
  const source = splitSourceOf(product, id);
  return source !== undefined && (product.lots ?? []).some((lot) => lot.id === source.lotId);
};

/**
 * その日の終わりの持ち分。株数は、その日の単位 (株式分割の前なら、前の数) で、`quoteOnDay` の値段と掛けられる
 * @param held いまの持ち分 (`heldLots`)
 */
export function lotOnDay(
  product: Trading,
  held: HeldLot,
  on: CalendarDate,
  historyOf: Histories,
): LotOnDay {
  const { start } = held;
  const { split } = start;
  if (split && on < split.on) {
    if (start.boughtOn !== undefined && start.boughtOn > on) return 'none';
    // 精錬分割の前は、元の持ち分が数えている
    if (hasSource(product, start)) return 'none';
    return beforeBarSplit(product, start, split);
  }
  const quantity = quantityOn(product, start, on, historyOf);
  if (quantity === undefined) return 'unknown';
  if (quantity === 0) return 'none';
  const { steps } = historyOf(start);
  const costs =
    steps.findLast(({ step }) => step.on <= on)?.after ??
    steps[0]?.before ??
    // 売買も株式分割もないので、いまの買値と同じ
    held;
  const { unitCost, yenCost } = costs;
  return { ...held, quantity, average: undefined, unitCost, yenCost };
}

/** 精錬分割する前の、もとの重さと本数のバー */
function beforeBarSplit(
  product: Trading,
  start: Lot,
  { weight, quantity, paid }: NonNullable<Lot['split']>,
): HeldLot {
  // 元の持ち分が消えていれば、そのときの平均の買値は残っていない
  const rest = without(start, paid === undefined ? ['split'] : ['split', 'cost']);
  return heldLot(untraded(product), { ...rest, weight, quantity });
}

/**
 * その日か、その前の、いちばん新しい値段。`lotOnDay` の数に掛けられるように直してある。個人向け国債には使わない
 */
export function quoteOnDay(
  product: Pick<Product | NewerProduct, 'asset' | 'quotes' | 'stockSplits'>,
  on: CalendarDate,
): Quote | undefined {
  const { stockSplits = [] } = product;
  // その日には、まだ数に当てていない分割
  const isLater = (split: StockSplit) => split.done === true && splitPriceDay(product, split) > on;
  return latestQuote(
    stockSplits.some(isLater)
      ? {
          ...product,
          stockSplits: stockSplits.map((split) =>
            isLater(split) ? { ...split, done: false } : split,
          ),
        }
      : product,
    on,
  );
}

/**
 * `after` より後、`until` までに、買った額から売った額を引いた円。ドル建ては、それぞれの日のレートで円にする。
 * 精錬分割で、ほかの持ち分へ移した分は入れない
 * @param until なければ、記録にある終わりまで
 * @param isCounted 一緒に数える持ち分か。精錬分割で移した相手を数えないなら、移した額は分からない
 * @returns 値段やレートのない売り買いか、実際の数に合わせたものがあれば undefined
 */
export function tradedYen(
  product: Trading,
  lot: Lot,
  after: CalendarDate,
  until: CalendarDate | undefined,
  historyOf: Histories,
  isCounted: (lotId: string) => boolean = () => true,
): number | undefined {
  const { asset, lots = [] } = product;
  const isIn = (on: CalendarDate) => on > after && (until === undefined || on <= until);
  const per = perOf(asset);
  const weight = isGold(asset) ? lot.weight : 1;
  if (!isHolding(per) || !isBarWeight(weight)) return undefined;
  const isReceived = lot.split !== undefined && hasSource(product, lot);
  if (isReceived && isIn(lot.split.on)) {
    const source = splitSourceOf(product, lot.id);
    if (!source || !isCounted(source.lotId)) return undefined;
  }
  let total = 0;
  if (lot.boughtOn !== undefined && isIn(lot.boughtOn) && !isReceived) {
    const { cost } = lotFigures(product, heldLot(untraded(product), lot), undefined);
    if (cost === undefined) return undefined;
    total += cost;
  }
  let held: number | undefined = lot.quantity;
  for (const { step, quantity } of historyOf(lot).steps) {
    const before = held;
    held = quantity;
    if (!isIn(step.on) || 'split' in step.item) continue;
    if (step.isBad) return undefined;
    if (step.kind === 'adjust') {
      if (before !== quantity) return undefined;
      continue;
    }
    if ('trade' in step.item && step.item.trade.from === SPLIT_ORIGIN) {
      const { id } = step.item.trade;
      if (lots.some((each) => splitTradeId(each.id) === id && isCounted(each.id))) continue;
      return undefined;
    }
    const amount = isDollar(asset) ? step.yen : step.amount;
    if (amount === undefined) return undefined;
    const yen = roundedYen(
      amount * scaled(weight),
      ONE ** 2n * scaled(per) * (isDollar(asset) ? 100n : 1n),
    );
    if (yen === undefined) return undefined;
    total += step.kind === 'sell' ? -yen : yen;
  }
  return total;
}
