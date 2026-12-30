import { isUsdSen } from '../currency/index.ts';
import { isHolding, isUnitPrice, scaled } from './asset.ts';
import type { CalendarDate } from './calendar-date.ts';
import { isDollar } from './currency.ts';
import { without } from './entries.ts';
import { tradeRows } from './holding.ts';
import type { FoldedTrade, Lot, NewerProduct, Product, TradeSum } from './product.ts';

// ドル建ての、記録に残っていないレートを、計算のときだけ補う (docs/assets.md の「買った日のレート」)。補った銘柄を
// `heldLots` などに渡せば、どの画面でも同じ額になる。補ったものは、保存しない

type Trading = Pick<
  Product | NewerProduct,
  'asset' | 'lots' | 'trades' | 'tradeSums' | 'tradeFolded'
>;

/** 何で補ったか。`day` はその日のレート、`now` はいまのレート */
export type AssumedBy = 'day' | 'now';

export interface RateGuide {
  /** その日の、1 ドルの銭 */
  readonly on: (day: CalendarDate) => number | undefined;
  /** いまの、1 ドルの銭 */
  readonly now: number | undefined;
}

export interface Assumed<T> {
  /** レートを補った銘柄。計算と、画面に出すことだけに使う */
  readonly product: T;
  /** `product` の持ち分・売買・合計のうち、レートを補ったもの */
  readonly by: ReadonlyMap<object, AssumedBy>;
}

const isRated = ({ usdSen }: { readonly usdSen?: number | undefined }): boolean =>
  usdSen !== undefined && isUsdSen(usdSen);

/** 記録にあるレートは変えない。日付のないものと、レートのない日のものは、いまのレートで補う */
export function withAssumedRates<T extends Trading>(product: T, guide: RateGuide): Assumed<T> {
  const by = new Map<object, AssumedBy>();
  if (!isDollar(product.asset)) return { product, by };
  const rateFor = (day: CalendarDate | undefined) => {
    const sen = day && guide.on(day);
    if (sen !== undefined) return { sen, how: 'day' as const };
    return guide.now === undefined ? undefined : { sen: guide.now, how: 'now' as const };
  };
  const filled = <I extends object>(
    item: I,
    day: CalendarDate | undefined,
    fill: (sen: number) => I,
  ): I => {
    const found = rateFor(day);
    if (!found) return item;
    const changed = fill(found.sen);
    by.set(changed, found.how);
    return changed;
  };
  const { lots, trades, tradeSums, tradeFolded = [] } = product;
  const changed = {
    ...(lots && {
      lots: lots.map((lot) =>
        lot.cost === undefined || isRated(lot)
          ? lot
          : filled(lot, lot.boughtOn, (usdSen) => ({ ...lot, usdSen })),
      ),
    }),
    ...(trades && {
      trades: trades.map((trade) => {
        const isAdjust = trade.kind === 'adjust';
        if ((isAdjust ? trade.cost : trade.price) === undefined || isRated(trade)) return trade;
        // 数を合わせた日は、買った日ではない
        return filled(trade, isAdjust ? undefined : trade.on, (usdSen) => ({ ...trade, usdSen }));
      }),
    }),
    ...(tradeSums && {
      tradeSums: tradeSums.map((sum) =>
        unratedIn(sum) === 0
          ? sum
          : filled(sum, sum.from === sum.to ? sum.from : undefined, (sen) =>
              ratedSum(sum, tradeFolded, sen),
            ),
      ),
    }),
  };
  return by.size === 0 ? { product, by } : { product: { ...product, ...changed }, by };
}

/** まとめた買った分のうち、値段はあるが、レートの分からないものの数。売った分のレートは、計算に使わない */
const unratedIn = ({ kind, count, unpriced = 0, unrated, yen }: TradeSum): number =>
  kind === 'buy' && unpriced === 0 ? (unrated ?? (yen === undefined ? count : 0)) : 0;

/**
 * レートの分からない分だけを補う。どれがその分かが残っていなければ、分けられないので、全部を同じレートで計算する
 */
function ratedSum(sum: TradeSum, folded: readonly FoldedTrade[], sen: number): TradeSum {
  const missing = unratedIn(sum);
  const all = BigInt(sum.amount);
  const left = folded.filter((each) => each.sum === sum.id && !isRated(each));
  const amount = left.reduce(
    (total, { quantity, price }) =>
      isHolding(quantity) && isUnitPrice(price) ? total + scaled(quantity) * scaled(price) : total,
    0n,
  );
  const isKnown = missing < sum.count && left.length === missing && amount <= all;
  const yen = isKnown ? BigInt(sum.yen ?? 0) + amount * BigInt(sen) : all * BigInt(sen);
  return { ...without(sum, ['unrated']), yen: yen.toString() };
}

/** 円の買った額に使っていて、記録にはレートのない所 */
export interface RateGap {
  /** 直す所。始まりの持ち分か、売買か、まとめた合計 (実際の数に合わせて直す) */
  readonly at: 'lot' | 'adjust' | { readonly tradeId: string };
  /** 補えなかったら undefined */
  readonly by: AssumedBy | undefined;
}

/**
 * 1 つの持ち分の、いまの円の買った額に効いている、レートのない所。古い順
 * @param lot `product` の中の持ち分
 */
export function rateGaps({ product, by }: Assumed<Trading>, lot: Lot): RateGap[] {
  if (!isDollar(product.asset)) return [];
  const gapIn = (item: object, isMissing: boolean, at: RateGap['at']): RateGap[] =>
    isMissing || by.has(item) ? [{ at, by: by.get(item) }] : [];
  let gaps = gapIn(lot, lot.cost !== undefined && !isRated(lot), 'lot');
  /** 1 つ前の数 */
  let held: number | undefined = lot.quantity;
  for (const { item, quantity } of tradeRows(product, lot).reverse()) {
    // 株式分割は、買った額を変えない
    if ('split' in item) {
      held = quantity;
      continue;
    }
    const { kind } = 'sum' in item ? item.sum : item.trade;
    // 全部売った後に買えば、前の買値は残らない。買わずに数を合わせたら、前の平均を引き継ぐ
    if (kind === 'buy' && held === 0) gaps = [];
    held = quantity;
    // 数が合わない間のものは、買値の計算に入らない
    if (quantity === undefined) continue;
    if ('sum' in item) {
      gaps = [...gaps, ...gapIn(item.sum, unratedIn(item.sum) > 0, 'adjust')];
    } else {
      const { trade } = item;
      const at = { tradeId: trade.id };
      if (trade.kind === 'adjust' && trade.cost !== undefined) {
        gaps = gapIn(trade, !isRated(trade), at);
      } else if (trade.kind === 'buy' && trade.price !== undefined) {
        gaps = [...gaps, ...gapIn(trade, !isRated(trade), at)];
      }
    }
  }
  return held === 0 ? [] : gaps;
}
