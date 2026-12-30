import { isHolding, isUnitPrice, timesRatios } from './asset.ts';
import { addDays, parseCalendarDate } from './calendar-date.ts';
import { isDollar } from './currency.ts';
import { without } from './entries.ts';
import { isEqual } from './equal.ts';
import { splitResults } from './holding.ts';
import type { Product, Quote, Trade } from './product.ts';
import { shortHash } from './short-hash.ts';
import {
  isCarriedQuote,
  isSplitCopy,
  ratiosToHeld,
  SPLIT_COPY_ORIGIN,
  splitPriceDay,
  stockSplitsOf,
  takesStockSplits,
} from './stock-split.ts';

// `stockSplits` を知らない前の版 (v0.6.0) が、数と値段を大きく間違えないための写し (docs/assets.md の
// 「株式分割・併合」の「前の版」)。新しい版は、写しを計算に使わず、書くたびに作り直す

/** 同じ日の、本物の「実際の数に合わせる」より後に当たるように、大きい ID にする */
const copyId = (splitId: string, lotId: string): string =>
  `ffffffff${shortHash(`${splitId} ${lotId}`)}`;

/** 記録に置く写しを、いまの分割と売買に合わせる。変わらなければ、渡された記録をそのまま返す */
export function settleSplits(product: Product): Product {
  const { stockSplits = [], trades = [], quotes = [] } = product;
  if (
    stockSplits.length === 0 &&
    !trades.some(isSplitCopy) &&
    !quotes.some(({ carried }) => carried)
  ) {
    return product;
  }
  const nextTrades = [...trades.filter((trade) => !isSplitCopy(trade)), ...copiesOf(product)];
  const nextQuotes = quotesWithCarried(product);
  const isSame = isEqual(nextTrades, trades) && isEqual(nextQuotes, quotes);
  if (isSame) return product;
  return {
    ...without(product, ['trades', 'quotes']),
    ...(nextTrades.length > 0 && { trades: nextTrades }),
    ...(nextQuotes.length > 0 && { quotes: nextQuotes }),
  };
}

/** 前の版は、同じ日の売買を先に当てる。数が変わる日の売買を後の数として当てるために、前の日に置く */
const copiesOf = (product: Product): Trade[] =>
  (product.lots ?? []).flatMap((lot) =>
    splitResults(product, lot).flatMap(({ split, held, quantity, average, usdSen }): Trade[] => {
      if (!isHolding(held) || quantity === undefined) return [];
      const on = parseCalendarDate(addDays(splitPriceDay(product, split), -1));
      // 日付の範囲を外れたものを書くと、記録ごと読めなくなる
      if (!on) return [];
      const copy = {
        ...{
          id: copyId(split.id, lot.id),
          lotId: lot.id,
          on,
        },
        from: SPLIT_COPY_ORIGIN,
      };
      // `adjust` は 0 にできない
      if (quantity === 0) return [{ ...copy, kind: 'sell', quantity: held }];
      return [
        {
          ...{ ...copy, kind: 'adjust', quantity },
          ...(isUnitPrice(average) && { cost: average }),
          ...(isDollar(product.asset) &&
            isUnitPrice(average) &&
            usdSen !== undefined && { usdSen }),
        },
      ];
    }),
  );

/** 分割の後の値段がまだなければ、前の値段を直したものを、数が変わる日に 1 つ置く */
function quotesWithCarried(product: Product): readonly Quote[] {
  const { quotes = [], quotesGone = [] } = product;
  const entered = quotes
    .filter((quote) => !isCarriedQuote(quote))
    .map((quote) => (quote.carried ? without(quote, ['carried']) : quote));
  const split = stockSplitsOf(product).findLast(({ done }) => done);
  if (!split || !takesStockSplits(product.asset)) return entered;
  const last = entered
    .filter(({ price }) => isUnitPrice(price))
    .reduce<Quote | undefined>((a, b) => (a && a.on > b.on ? a : b), undefined);
  const day = splitPriceDay(product, split);
  if (last && last.on >= day) return entered;
  // 範囲を外れた値段でも、同じ日付の値段を 2 つ置くと、記録ごと読めなくなる
  if (entered.some(({ on }) => on === day)) return entered;
  const kept = quotes.find(
    ({ on, carried, checkedAt }) =>
      on === day &&
      carried?.at === checkedAt &&
      !quotesGone.some((gone) => gone.on === carried.on && gone.at >= carried.at),
  );
  // まとめた値段の記録から作ったものは、この記録だけからは作り直せない
  const carried =
    last && !(kept && kept.checkedAt > last.checkedAt) ? carriedFrom(product, last, day) : kept;
  return carried ? [...entered, carried] : entered;
}

/**
 * @param on 置く日。数が変わる日
 * @returns 比率を掛けて、値段の範囲を外れたら undefined
 */
export function carriedFrom(product: Product, source: Quote, on: Quote['on']): Quote | undefined {
  const price = timesRatios(source.price, ratiosToHeld(product, source.on));
  if (!isUnitPrice(price)) return undefined;
  const { checkedAt } = source;
  return { on, price, checkedAt, carried: { on: source.on, at: checkedAt } };
}
