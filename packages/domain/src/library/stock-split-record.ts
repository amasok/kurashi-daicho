import { markItemChecked } from './agent-mark.ts';
import { isHolding, isUnitPrice, timesRatios } from './asset.ts';
import { type CalendarDate, dateInJapan, daysBetween } from './calendar-date.ts';
import { without } from './entries.ts';
import { isEqual } from './equal.ts';
import { splitCount, splitResults } from './holding.ts';
import { itemKey } from './items.ts';
import {
  type Lot,
  MAX_SPLIT_RATIO,
  MAX_STOCK_SPLITS,
  type NewerProduct,
  type Product,
  type SplitDividend,
  type SplitLot,
  type StockSplit,
} from './product.ts';
import { fittedRecord, sized } from './record-input.ts';
import { shortHash } from './short-hash.ts';
import { carriedFrom } from './stock-split-copy.ts';
import {
  countedSplits,
  enteredQuotes,
  isBeforeSplit,
  splitPriceDay,
  stockSplitsOf,
  takesStockSplits,
} from './stock-split.ts';
import { tradeLimitOf } from './trade-record.ts';

// 株式分割と併合を、足す・直す・消す・その日が来たら当てる (docs/assets.md の「株式分割・併合」)

export interface StockSplitInput {
  readonly on: CalendarDate;
  readonly from: number;
  readonly to: number;
  /**
   * 当てる持ち分。`quantity` は、証券会社の画面の数。省いたら、分割より前に買った持ち分のすべて。先の日付なら、
   * その日が来たときに決めるので、使わない
   */
  readonly lots?: readonly Pick<SplitLot, 'id' | 'quantity'>[] | undefined;
  readonly keepsDividends?: boolean | undefined;
}

export type StockSplitProblem =
  /** 種類か、値の決まりに合わない */
  | 'invalid'
  /** 直すものか、当てる持ち分がない */
  | 'changed'
  /** 同じ日の分割がもうある */
  | 'exists'
  /** 近い日付の分割がもうある。同じ分割の、日付の違いと見分けられない */
  | 'too-close'
  | 'too-many'
  /** 入れた数が、比率から求めた数と 1 より離れている */
  | 'far-count'
  /** 分割の後で売っていて、数が足りなくなる */
  | 'not-enough'
  /** まとめた古い売買の途中の日 */
  | 'in-folded'
  | 'too-large';

/** これより近い 2 つの分割は、同じ分割を、違う日付で入れたものとみなす */
export const SAME_SPLIT_DAYS = 31;

/** 2 台で同じ分割を入れても、1 つになる */
export const stockSplitIdOf = (on: CalendarDate): string => shortHash(`stock-split ${on}`);

/** 約分する。@returns 比率として使えなければ undefined */
export function splitRatio(from: number, to: number): { from: number; to: number } | undefined {
  if (![from, to].every((each) => Number.isSafeInteger(each) && each > 0) || from === to) {
    return undefined;
  }
  let [a, b] = [from, to];
  while (b > 0) [a, b] = [b, a % b];
  const ratio = { from: from / a, to: to / a };
  return Math.max(ratio.from, ratio.to) <= MAX_SPLIT_RATIO ? ratio : undefined;
}

const withStockSplits = (product: Product, splits: readonly StockSplit[]): Product => ({
  ...without(product, ['stockSplits']),
  ...(splits.length > 0 && { stockSplits: stockSplitsOf({ stockSplits: splits }) }),
});

/** 数が変わる日が来ている分割を、日付の順に当てる。なければ、渡された記録をそのまま返す */
export function withDueSplits<T extends Product | NewerProduct>(
  product: T,
  today: CalendarDate,
): T {
  if (!takesStockSplits(product.asset)) return product;
  const due = countedSplits(product).filter(
    (split) => !split.done && splitPriceDay(product, split) <= today,
  );
  if (due.length === 0) return product;
  return stockSplitsOf({ stockSplits: due }).reduce<Product>(
    (each, split) =>
      applied(
        each,
        split,
        (each.lots ?? [])
          .filter((lot) => isBeforeSplit(each, lot, split))
          .map(({ id }) => ({ id })),
      ),
    product as Product,
  ) as T;
}

/** 当て終わったことにして、配当の予定を直す */
function applied(product: Product, split: StockSplit, lots: readonly SplitLot[]): Product {
  const { dividends = [] } = product;
  const day = splitPriceDay(product, split);
  const changes = split.keepsDividends
    ? []
    : dividends.flatMap(({ id, amount, checkedAt }): SplitDividend[] => {
        const after = timesRatios(amount, [{ top: split.from, bottom: split.to }]);
        // 数が変わる日以後に確かめたものは、もう分割の後の額
        const isOld = dateInJapan(checkedAt) < day;
        return isOld && isUnitPrice(amount) && isUnitPrice(after) && after > 0
          ? [{ id, before: amount, after }]
          : [];
      });
  const done: StockSplit = {
    ...without(split, ['lots', 'dividends']),
    done: true,
    lots: [...lots].sort((a, b) => (a.id < b.id ? -1 : 1)),
    ...(changes.length > 0 && { dividends: changes }),
  };
  return {
    ...withStockSplits(
      product,
      (product.stockSplits ?? []).map((each) => (each.id === split.id ? done : each)),
    ),
    ...(dividends.length > 0 && {
      dividends: dividends.map((dividend) => {
        const change = changes.find(({ id }) => id === dividend.id);
        return change ? { ...dividend, amount: change.after } : dividend;
      }),
    }),
  };
}

/** 2 台のまとめで、分割は残り、配当の予定だけが前の額に戻ったものを、直し直す。続けて当てた分割は、順に当てる */
export function withSplitDividends(product: Product): Product {
  const changes = stockSplitsOf(product).flatMap((split) =>
    split.done
      ? (split.dividends ?? []).map((change) => ({ ...change, on: splitPriceDay(product, split) }))
      : [],
  );
  if (changes.length === 0) return product;
  const dividends = product.dividends?.map((dividend) => {
    const checkedOn = dateInJapan(dividend.checkedAt);
    const own = changes.filter(({ id, on }) => id === dividend.id && checkedOn < on);
    const last = own.at(-1)?.after;
    // 最後の額なら、もう直してある。前の分割の、当てる前の額とたまたま同じでも、直さない
    const fixed = (amount: number): number =>
      amount === last
        ? amount
        : own.reduce((now, { before, after }) => (now === before ? after : now), amount);
    const amount = fixed(dividend.amount);
    // 細工した分割で、直すたびに額が動くものは、直さない
    const isSettled = fixed(amount) === amount;
    return amount === dividend.amount || !isSettled ? dividend : { ...dividend, amount };
  });
  return { ...product, ...(dividends && { dividends }) };
}

/**
 * 画面と道具で見えている値段の記録の値段から、前の版のための写しを作る
 * @param shown `withSheets` が返したもの
 */
export function withShownPrice(
  product: Product,
  shown: Product | NewerProduct | undefined,
): Product {
  const split = stockSplitsOf(product).findLast(({ done }) => done);
  if (!split || !shown) return product;
  const last = enteredQuotes(shown)
    .filter(({ price }) => isUnitPrice(price))
    .reduce<ReturnType<typeof enteredQuotes>[number] | undefined>(
      (a, b) => (a && a.on > b.on ? a : b),
      undefined,
    );
  const { quotes = [] } = product;
  const day = splitPriceDay(product, split);
  if (!last || last.on >= day || quotes.some(({ on }) => on === last.on || on === day)) {
    return product;
  }
  const carried = carriedFrom(product, last, day);
  return carried ? { ...product, quotes: [...quotes, carried] } : product;
}

/**
 * その日が来ている分割を当てて、前の版のための写しも作った、記録に書ける形。だれが直したかを変えないように、
 * `editedAt` は進めない。どの端末で当てても同じ中身になる
 * @param shown `withSheets` が返したもの
 * @returns 当てるものがなければ、渡された記録をそのまま返す
 */
export function writtenDueSplits(
  product: Product,
  shown: Product | NewerProduct,
  today: CalendarDate,
): Product {
  const applied = withDueSplits(product, today);
  return applied === product ? product : fittedRecord(withShownPrice(applied, shown));
}

/** 入れた数を、直前の数と一緒に残す。比率から求めた数と同じなら、残さない */
function countedLots(
  product: Product,
  split: StockSplit,
  lots: readonly Pick<SplitLot, 'id' | 'quantity'>[],
): SplitLot[] | StockSplitProblem {
  const counted: SplitLot[] = [];
  for (const { id, quantity } of lots) {
    const lot = product.lots?.find((each) => each.id === id);
    if (!lot) return 'changed';
    if (!isBeforeSplit(product, lot, split)) return 'invalid';
    if (quantity === undefined) {
      counted.push({ id });
      continue;
    }
    if (quantity !== 0 && !isHolding(quantity)) return 'invalid';
    const held = splitResults(product, lot).find((each) => each.split.id === split.id)?.held;
    if (!isHolding(held)) return 'changed';
    if (Math.abs(quantity - (held * split.to) / split.from) > 1) return 'far-count';
    counted.push(quantity === splitCount(held, split) ? { id } : { id, held, quantity });
  }
  return counted;
}

const isInSum = ({ tradeSums = [] }: Product, on: CalendarDate, lotIds: readonly string[]) =>
  tradeSums.some(({ lotId, from, to }) => lotIds.includes(lotId) && from < on && on <= to);

interface Written {
  readonly today: CalendarDate;
  readonly now: number;
  /** `withSheets` が返したもの。値段の記録の値段から、前の版のための写しを作る */
  readonly shown?: Product | NewerProduct | undefined;
}

/**
 * 分割を足す。数が変わる日が先なら、予定として残す
 * @param previous 直すときの、直す前の記録。数が足りるかを、これと比べる
 */
export function addStockSplit(
  product: Product,
  input: StockSplitInput,
  { today, now, shown }: Written,
  previous = product,
): Product | StockSplitProblem {
  const { stockSplits = [], lots: owned = [] } = product;
  const ratio = splitRatio(input.from, input.to);
  if (!takesStockSplits(product.asset) || !ratio) return 'invalid';
  const { on, keepsDividends } = input;
  const id = stockSplitIdOf(on);
  if (stockSplits.some((each) => each.id === id || each.on === on)) return 'exists';
  if (stockSplits.some((each) => Math.abs(daysBetween(each.on, on)) <= SAME_SPLIT_DAYS)) {
    return 'too-close';
  }
  if (stockSplits.length >= MAX_STOCK_SPLITS) return 'too-many';
  const split: StockSplit = { id, on, ...ratio, ...(keepsDividends && { keepsDividends }) };
  // ID は日付で決まるので、消されたものを足し直すと、確かめていない印が残っている
  const marked = markItemChecked(product, itemKey('stockSplit', id));
  const planned = withStockSplits(marked, [...stockSplits, split]);
  const day = splitPriceDay(product, split);
  if (day > today) {
    // その日が来て、前の版のための写しを書いたときに、大きくなりすぎない
    const later = sized(previous, writtenDueSplits(planned, shown ?? planned, day));
    return later === 'too-large' ? later : sized(previous, { ...planned, editedAt: now });
  }

  const chosen =
    input.lots ??
    owned.filter((lot) => isBeforeSplit(product, lot, split)).map((lot) => ({ id: lot.id }));
  if (new Set(chosen.map((lot) => lot.id)).size < chosen.length) return 'invalid';
  const ids = chosen.map((lot) => lot.id);
  if (isInSum(product, day, ids)) return 'in-folded';
  // 直前の数は、当ててみて求める
  const tried = applied(
    planned,
    split,
    ids.map((each) => ({ id: each })),
  );
  const counted = countedLots(tried, split, chosen);
  if (typeof counted === 'string') return counted;
  const after = applied(planned, split, counted);
  for (const lotId of owned.map((lot) => lot.id)) {
    const limit = tradeLimitOf(previous, after, lotId);
    if (limit) return limit === 'split-later' ? 'invalid' : limit;
  }
  return sized(previous, { ...withShownPrice(after, shown), editedAt: now });
}

/** 分割で直した配当の予定を戻す。後から直した予定は、いまの額のまま残す */
export function withDividendsBack(product: Product, split: StockSplit): Product {
  const { dividends } = product;
  if (!dividends || !split.dividends) return product;
  return {
    ...product,
    dividends: dividends.map((dividend) => {
      const change = split.dividends?.find(({ id }) => id === dividend.id);
      return change?.after === dividend.amount ? { ...dividend, amount: change.before } : dividend;
    }),
  };
}

/** 分割をなくし、直した配当の予定を戻す */
const withoutSplit = (product: Product, split: StockSplit): Product =>
  withStockSplits(
    markItemChecked(withDividendsBack(product, split), itemKey('stockSplit', split.id)),
    (product.stockSplits ?? []).filter(({ id }) => id !== split.id),
  );

export function removeStockSplit(
  product: Product,
  id: string,
  { now, shown }: Omit<Written, 'today'>,
): Product | StockSplitProblem {
  const split = product.stockSplits?.find((each) => each.id === id);
  if (!split) return 'changed';
  const after = withoutSplit(product, split);
  for (const { id: lotId } of product.lots ?? []) {
    const limit = tradeLimitOf(product, after, lotId);
    if (limit) return limit === 'split-later' ? 'invalid' : limit;
  }
  return sized(product, { ...withShownPrice(after, shown), editedAt: now });
}

/** 消して足すのと同じ。変わらなければ、渡された記録をそのまま返す */
export function replaceStockSplit(
  product: Product,
  id: string,
  input: StockSplitInput,
  written: Written,
): Product | StockSplitProblem {
  const split = product.stockSplits?.find((each) => each.id === id);
  if (!split) return 'changed';
  const added = addStockSplit(withoutSplit(product, split), input, written, product);
  if (typeof added === 'string') return added;
  const next = added.stockSplits?.find(({ on }) => on === input.on);
  // 比率も日付も同じなら、優待の条件は、もう確かめてある
  const isSame = next?.on === split.on && next.from === split.from && next.to === split.to;
  const kept =
    isSame && split.benefitsSeen
      ? withStockSplits(
          added,
          (added.stockSplits ?? []).map((each) =>
            each === next ? { ...each, benefitsSeen: true } : each,
          ),
        )
      : added;
  return isEqual(kept.stockSplits, product.stockSplits) ? product : sized(product, kept);
}

/** 分割の後の、株主優待の条件を確かめた */
export function markSplitBenefits(product: Product, now: number): Product | 'too-large' {
  const { stockSplits = [] } = product;
  return sized(product, {
    ...product,
    stockSplits: stockSplits.map((each) => (each.done ? { ...each, benefitsSeen: true } : each)),
    editedAt: now,
  });
}

/** 優待の条件を、まだ確かめていない分割があるか */
export const needsBenefitCheck = ({
  benefits = [],
  stockSplits = [],
}: Pick<Product | NewerProduct, 'benefits' | 'stockSplits'>): boolean =>
  benefits.length > 0 && stockSplits.some(({ done, benefitsSeen }) => done && !benefitsSeen);

/** 分割より前に買ったのに、当てていない持ち分 */
export const lotsLeftOut = (
  product: Pick<Product | NewerProduct, 'asset' | 'lots'>,
  split: StockSplit,
): Lot[] =>
  split.done
    ? (product.lots ?? []).filter(
        (lot) => isBeforeSplit(product, lot, split) && !split.lots?.some(({ id }) => id === lot.id),
      )
    : [];
