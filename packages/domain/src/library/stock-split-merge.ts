import { withBeforeId } from './agent-before.ts';
import { type CalendarDate, daysBetween } from './calendar-date.ts';
import { without } from './entries.ts';
import { isEqual } from './equal.ts';
import { itemKey } from './items.ts';
import type { Product, StockSplit } from './product.ts';
import {
  isBeforeSplit,
  isCarriedQuote,
  isSplitCopy,
  splitPriceDay,
  stockSplitsOf,
} from './stock-split.ts';
import { SAME_SPLIT_DAYS, withDividendsBack, withDueSplits } from './stock-split-record.ts';

// 2 つの記録をまとめる前に、株式分割をそろえる (docs/assets.md の「株式分割・併合」の「重なり」)

interface Versions {
  readonly base: Product | null;
  readonly mine: Product;
  readonly theirs: Product;
}

/** 写しを外し、同じ分割を 1 つにし、当てた・当てていないの違いをなくす */
export function withAlignedSplits(all: Versions): Versions {
  const each = { mine: withoutCopies(all.mine), theirs: withoutCopies(all.theirs) };
  const base = all.base && withoutCopies(all.base);
  if (!each.mine.stockSplits && !each.theirs.stockSplits) return { base, ...each };
  const same = withSameSplits({ base, ...each });
  const day = [same.mine, same.theirs]
    .flatMap((side) =>
      (side.stockSplits ?? []).flatMap((split) => (split.done ? [splitPriceDay(side, split)] : [])),
    )
    .reduce<CalendarDate | undefined>((a, b) => (a && a > b ? a : b), undefined);
  const apply = (product: Product) => (day ? withDueSplits(product, day) : product);
  return withJoinedSplits({
    base: same.base && apply(same.base),
    mine: apply(same.mine),
    theirs: apply(same.theirs),
  });
}

/** 写しは、まとめ終わってから作り直す */
function withoutCopies(product: Product): Product {
  const { trades = [], quotes = [] } = product;
  const hasTrades = trades.some(isSplitCopy);
  const hasQuotes = quotes.some(isCarriedQuote);
  if (!hasTrades && !hasQuotes) return product;
  const [ownTrades, ownQuotes] = [
    trades.filter((trade) => !isSplitCopy(trade)),
    quotes.filter((quote) => !isCarriedQuote(quote)),
  ];
  return {
    ...without(product, ['trades', 'quotes']),
    ...(ownTrades.length > 0 && { trades: ownTrades }),
    ...(ownQuotes.length > 0 && { quotes: ownQuotes }),
  };
}

/** 値段の記録から作った写しは、ほかに元がないので、同じ分割が残っていれば戻す */
export function withCarriedAgain(product: Product, ...sides: readonly Product[]): Product {
  const last = stockSplitsOf(product).findLast(({ done }) => done);
  if (!last) return product;
  const day = splitPriceDay(product, last);
  const found = sides
    .filter((side) =>
      side.stockSplits?.some(
        ({ id, done, from, to }) => done && id === last.id && from === last.from && to === last.to,
      ),
    )
    .flatMap(({ quotes = [] }) => quotes.filter((each) => isCarriedQuote(each) && each.on === day))
    .sort((a, b) => b.checkedAt - a.checkedAt)[0];
  const { quotes = [] } = product;
  return found && !quotes.some(({ on }) => on === found.on)
    ? { ...product, quotes: [...quotes, found] }
    : product;
}

const isNear = (a: StockSplit, b: StockSplit): boolean =>
  Math.abs(daysBetween(a.on, b.on)) <= SAME_SPLIT_DAYS;
const isSameRatio = (a: StockSplit, b: StockSplit): boolean => a.from === b.from && a.to === b.to;

/**
 * 日付が違うだけの同じ分割を、同じ ID と日付にそろえる。`addStockSplit` は、近い日付の 2 つを断るので、片方にしか
 * ない近い 2 つは、同じ分割とみなせる。比率などの違いは、項目ごとのまとめに任せる
 */
function withSameSplits(all: Versions): Versions {
  let { base, mine, theirs } = all;
  const isKnown = ({ id }: StockSplit) => all.base?.stockSplits?.some((each) => each.id === id);
  const onlyIn = (side: Product, other: Product, known: boolean) =>
    (side.stockSplits ?? []).filter(
      (split) =>
        !other.stockSplits?.some(({ id }) => id === split.id) &&
        (isKnown(split) ?? false) === known,
    );
  // 両方が新しく入れたか、両方が日付を直した。相手の日付にする。元の分割が両方から消えていれば、離れていても同じもの
  const moved = (all.base?.stockSplits ?? []).filter(
    ({ id }) => ![mine, theirs].some((side) => side.stockSplits?.some((each) => each.id === id)),
  );
  const isSame = (a: StockSplit, b: StockSplit) =>
    isNear(a, b) || (isSameRatio(a, b) && moved.some((old) => isSameRatio(a, old)));
  for (const split of onlyIn(mine, theirs, false)) {
    const same = nearest(onlyIn(theirs, mine, false), split, isSame);
    if (same) mine = withSplitAt(mine, split, same);
  }
  // 片方だけが日付を直した。離れた日に直しても、比率が同じなら、同じ分割
  const isMoved = (a: StockSplit, b: StockSplit) => isNear(a, b) || isSameRatio(a, b);
  for (const split of onlyIn(mine, theirs, false)) {
    const old = nearest(onlyIn(theirs, mine, true), split, isMoved);
    if (!old) continue;
    theirs = withSplitAt(theirs, old, split);
    base = base && withSplitAt(base, old, split);
  }
  for (const split of onlyIn(theirs, mine, false)) {
    const old = nearest(onlyIn(mine, theirs, true), split, isMoved);
    if (!old) continue;
    mine = withSplitAt(mine, old, split);
    base = base && withSplitAt(base, old, split);
  }
  return { base, mine, theirs };
}

const nearest = (
  splits: readonly StockSplit[],
  split: StockSplit,
  isSame: (a: StockSplit, b: StockSplit) => boolean,
): StockSplit | undefined =>
  splits
    .filter((each) => isSame(each, split))
    .sort(
      (a, b) => Math.abs(daysBetween(a.on, split.on)) - Math.abs(daysBetween(b.on, split.on)),
    )[0];

/** `old` の ID と日付を、`next` に替える。`next` がまだ先の予定なら、当てる前に戻す */
function withSplitAt(product: Product, old: StockSplit, next: StockSplit): Product {
  const found = product.stockSplits?.find(({ id }) => id === old.id);
  if (!found) return product;
  const isUndone = found.done && !next.done;
  const { agent } = product;
  const [oldKey, nextKey] = [itemKey('stockSplit', old.id), itemKey('stockSplit', next.id)];
  return {
    ...(isUndone ? withDividendsBack(product, found) : product),
    stockSplits: (product.stockSplits ?? []).map((split) =>
      split === found
        ? { ...(isUndone ? without(split, JOINED) : split), id: next.id, on: next.on }
        : split,
    ),
    ...(agent && {
      agent: withBeforeId(
        {
          ...agent,
          unchecked: agent.unchecked.map((key) => (key === oldKey ? nextKey : key)),
        },
        ...(['stockSplit', old.id, next.id] as const),
      ),
    }),
  };
}

type Part = { readonly id: string };

/** 日付と比率が同じ分割は、当てた持ち分などを合わせる。合わせられなければ、そのままにして人に聞く */
function withJoinedSplits(all: Versions): Versions {
  const { base, mine, theirs } = all;
  const joined = new Map<string, StockSplit>();
  for (const split of mine.stockSplits ?? []) {
    const other = theirs.stockSplits?.find(({ id }) => id === split.id);
    if (!other || isEqual(split, other)) continue;
    const was = base?.stockSplits?.find(({ id }) => id === split.id);
    // 片方だけが直したなら、合わせるものはない。両方を直した形にすると、もう片方も何か直したように見える
    if (isEqual(was, split) || isEqual(was, other)) continue;
    if (!was && (isLeftOut(mine, split, other) || isLeftOut(theirs, other, split))) continue;
    const found = joinedSplit(was, split, other);
    if (found) joined.set(split.id, found);
  }
  if (joined.size === 0) return all;
  const join = (product: Product): Product => ({
    ...product,
    stockSplits: (product.stockSplits ?? []).map((split) => joined.get(split.id) ?? split),
  });
  return { base, mine: join(mine), theirs: join(theirs) };
}

/** 相手が当てた持ち分を、知っていて当てなかったか。直さないと決めたものを、黙って直さない */
const isLeftOut = (product: Product, split: StockSplit, other: StockSplit): boolean =>
  (split.done ?? false) &&
  (product.lots ?? []).some(
    (lot) =>
      isBeforeSplit(product, lot, split) &&
      !split.lots?.some(({ id }) => id === lot.id) &&
      (other.lots ?? []).some(({ id }) => id === lot.id),
  );

const JOINED = ['done', 'lots', 'dividends', 'benefitsSeen'] as const;

function joinedSplit(
  base: StockSplit | undefined,
  mine: StockSplit,
  theirs: StockSplit,
): StockSplit | undefined {
  if (!isEqual(without(mine, JOINED), without(theirs, JOINED))) return undefined;
  const lots = joinedParts(base?.lots, mine.lots, theirs.lots);
  const dividends = joinedParts(base?.dividends, mine.dividends, theirs.dividends);
  if (!lots || !dividends) return undefined;
  return {
    ...without(theirs, JOINED),
    ...((mine.done || theirs.done) && { done: true, lots }),
    ...(dividends.length > 0 && { dividends }),
    ...((mine.benefitsSeen || theirs.benefitsSeen) && { benefitsSeen: true }),
  };
}

/** @returns 両方が同じものを別々に変えていれば undefined */
function joinedParts<T extends Part>(
  base: readonly T[] = [],
  mine: readonly T[] = [],
  theirs: readonly T[] = [],
): T[] | undefined {
  const ids = [...new Set([...mine, ...theirs].map(({ id }) => id))].sort();
  const parts: T[] = [];
  for (const id of ids) {
    const [was, left, right] = [base, mine, theirs].map((list) =>
      list.find((each) => each.id === id),
    );
    const isPlain = (part: T | undefined) => part !== undefined && Object.keys(part).length === 1;
    let kept: T | undefined;
    if (isEqual(left, right) || isEqual(was, left)) kept = right;
    else if (isEqual(was, right)) kept = left;
    // 数を入れていないほうは、比率で計算しただけ
    else if (isPlain(left) && right) kept = right;
    else if (isPlain(right) && left) kept = left;
    else return undefined;
    if (kept) parts.push(kept);
  }
  return parts;
}
