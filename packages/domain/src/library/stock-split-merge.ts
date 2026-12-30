import { type CalendarDate, daysBetween } from './calendar-date.ts';
import { without } from './entries.ts';
import { isEqual } from './equal.ts';
import { itemKey } from './items.ts';
import type { Product, StockSplit } from './product.ts';
import { isCarriedQuote, isSplitCopy, stockSplitsOf } from './stock-split.ts';
import { SAME_SPLIT_DAYS, withDueSplits } from './stock-split-record.ts';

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
  const mine = withSameDates(each.mine, each.theirs, base);
  const day = [mine, each.theirs]
    .flatMap(({ stockSplits = [] }) => stockSplits.flatMap(({ done, on }) => (done ? [on] : [])))
    .reduce<CalendarDate | undefined>((a, b) => (a && a > b ? a : b), undefined);
  const apply = (product: Product) => (day ? withDueSplits(product, day) : product);
  const applied = { base: base && apply(base), mine: apply(mine), theirs: apply(each.theirs) };
  return withJoinedSplits(applied);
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
  const found = sides
    .filter((side) =>
      side.stockSplits?.some(
        ({ id, done, from, to }) => done && id === last.id && from === last.from && to === last.to,
      ),
    )
    .flatMap(({ quotes = [] }) =>
      quotes.filter((each) => isCarriedQuote(each) && each.on === last.on),
    )
    .sort((a, b) => b.checkedAt - a.checkedAt)[0];
  const { quotes = [] } = product;
  return found && !quotes.some(({ on }) => on === found.on)
    ? { ...product, quotes: [...quotes, found] }
    : product;
}

/** 両方が、近い日付で同じ比率の分割を新しく入れていれば、相手の日付にそろえる */
function withSameDates(mine: Product, theirs: Product, base: Product | null): Product {
  const isNew = ({ id }: StockSplit) => !base?.stockSplits?.some((each) => each.id === id);
  const others = (theirs.stockSplits ?? []).filter(isNew);
  const moved = new Map<string, StockSplit>();
  for (const split of (mine.stockSplits ?? []).filter(isNew)) {
    if (theirs.stockSplits?.some(({ id }) => id === split.id)) continue;
    const same = others.find(
      (other) =>
        other.from === split.from &&
        other.to === split.to &&
        Math.abs(daysBetween(other.on, split.on)) <= SAME_SPLIT_DAYS &&
        !mine.stockSplits?.some(({ id }) => id === other.id),
    );
    if (same) moved.set(split.id, same);
  }
  if (moved.size === 0) return mine;
  const keys = new Map(
    [...moved].map(([id, same]) => [itemKey('stockSplit', id), itemKey('stockSplit', same.id)]),
  );
  return {
    ...mine,
    stockSplits: (mine.stockSplits ?? []).map((split) => {
      const same = moved.get(split.id);
      return same ? { ...split, id: same.id, on: same.on } : split;
    }),
    ...(mine.agent && {
      agent: {
        ...mine.agent,
        unchecked: mine.agent.unchecked.map((key) => keys.get(key) ?? key),
      },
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
    const found = joinedSplit(
      base?.stockSplits?.find(({ id }) => id === split.id),
      split,
      other,
    );
    if (found) joined.set(split.id, found);
  }
  if (joined.size === 0) return all;
  const join = (product: Product): Product => ({
    ...product,
    stockSplits: (product.stockSplits ?? []).map((split) => joined.get(split.id) ?? split),
  });
  return { base, mine: join(mine), theirs: join(theirs) };
}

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
