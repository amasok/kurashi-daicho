import { markItemChecked } from './agent-mark.ts';
import { isBarCount, isGold, isHolding, isUnitPrice, scaled } from './asset.ts';
import { isUsdSen } from '../currency/index.ts';
import { isDollar } from './currency.ts';
import { without } from './entries.ts';
import { isEqual } from './equal.ts';
import { inTradeOrder, stepsOf } from './holding.ts';
import { itemKey } from './items.ts';
import {
  type FoldedTrade,
  MAX_FOLDED_TRADE_IDS,
  MAX_FOLDED_TRADES,
  MAX_TRADES,
  type Product,
  type Trade,
  type TradeSum,
} from './product.ts';
import { SPLIT_ORIGIN } from './split-source.ts';
import { isSplitCopy, SPLIT_COPY_ORIGIN } from './stock-split.ts';

// 古い売買は、消さずに、続けて買った分か、続けて売った分ごとの合計にまとめる。買った分どうし、売った分どうしは、
// まとめて当てても結果が変わらないので、数も平均の買値も、まとめる前と同じになる。2 台が別々にまとめても、
// 売買 1 つにつき 1 度だけ数える (docs/assets.md の「まとめ方」)

type Folded = Pick<Product, 'tradeSums' | 'tradeFolded' | 'tradeFoldedIds'>;
type WithTrades = Folded & Pick<Product, 'trades' | 'lots'>;

/** 合計に足し引きする値 */
interface Amount {
  readonly count: number;
  readonly quantity: bigint;
  readonly amount: bigint;
  readonly unpriced: number;
  /** 数 × 値段 × 1 ドルの銭。記録に書くのは、ドル建てだけ */
  readonly yen: bigint;
  /** 値段はあるが、レートの分からないものの数 */
  readonly unrated: number;
}
const NONE: Amount = { count: 0, quantity: 0n, amount: 0n, unpriced: 0, yen: 0n, unrated: 0 };

const amountOf = ({
  quantity,
  price,
  usdSen,
}: Pick<Trade, 'quantity' | 'price' | 'usdSen'>): Amount => {
  // ほかの画面が書いた範囲を外れた値でも、計算を止めない
  const count = isHolding(quantity) ? scaled(quantity) : 0n;
  const one = { ...NONE, count: 1, quantity: count };
  if (!isUnitPrice(price)) return { ...one, unpriced: 1 };
  const amount = count * scaled(price);
  return usdSen !== undefined && isUsdSen(usdSen)
    ? { ...one, amount, yen: amount * BigInt(usdSen) }
    : { ...one, amount, unrated: 1 };
};
const amountIn = ({ count, quantity, amount, unpriced = 0, yen, unrated }: TradeSum): Amount => ({
  ...{ count, unpriced, yen: BigInt(yen ?? 0) },
  // 円の合計がなければ、値段のあるもののどれも、レートが分からない
  unrated: unrated ?? (yen === undefined ? count - unpriced : 0),
  ...{ quantity: BigInt(quantity), amount: BigInt(amount) },
});

const plus = (a: Amount, b: Amount, sign: 1 | -1): Amount => ({
  count: a.count + sign * b.count,
  quantity: a.quantity + BigInt(sign) * b.quantity,
  amount: a.amount + BigInt(sign) * b.amount,
  unpriced: a.unpriced + sign * b.unpriced,
  yen: a.yen + BigInt(sign) * b.yen,
  unrated: a.unrated + sign * b.unrated,
});

/** 記録に置ける、いちばん大きい数 (`WHOLE`)。細工した記録を足しても、読めない形にしない */
const MAX_WHOLE = 10n ** 40n - 1n;
const positive = (value: bigint): string =>
  (value < 0n ? 0n : value > MAX_WHOLE ? MAX_WHOLE : value).toString();
/** @param hasRates ドル建てか。円の資産の合計には、レートのことを書かない */
const withAmount = (sum: TradeSum, value: Amount, hasRates: boolean): TradeSum => ({
  ...without(sum, ['unpriced', 'yen', 'unrated']),
  ...{ count: value.count, quantity: positive(value.quantity), amount: positive(value.amount) },
  ...(value.unpriced > 0 && { unpriced: value.unpriced }),
  ...(hasRates && { yen: positive(value.yen) }),
  ...(hasRates && value.unrated > 0 && { unrated: value.unrated }),
});

const earlier = <T extends string>(a: T, b: T): T => (a < b ? a : b);
const later = <T extends string>(a: T, b: T): T => (a > b ? a : b);

/** どの端末でも、同じ並びにする */
const ordered = (sums: readonly TradeSum[]): TradeSum[] =>
  [...sums].sort((a, b) => (a.from === b.from ? (a.id < b.id ? -1 : 1) : a.from < b.from ? -1 : 1));

/** まとめてよいか。実際の数に合わせたものと、精錬分割に出した分と、計算に使えないものは、そのまま残す */
const isFoldable = ({ asset }: Product, { kind, quantity, price, from }: Trade): boolean =>
  // 株式分割の写しは、書くたびに作り直す
  from !== SPLIT_COPY_ORIGIN &&
  (kind === 'buy' || kind === 'sell') &&
  from !== SPLIT_ORIGIN &&
  (isGold(asset) ? isBarCount(quantity) : isHolding(quantity)) &&
  (price === undefined || isUnitPrice(price));

const foldedTrade = ({ id, quantity, price, usdSen }: Trade, sum: string): FoldedTrade => ({
  ...{ id, sum, quantity },
  ...(price !== undefined && { price }),
  ...(usdSen !== undefined && { usdSen }),
});

/** 1 つを合計に入れる */
const joined = (sum: TradeSum, trade: Trade, hasRates: boolean): TradeSum => ({
  ...withAmount(sum, plus(amountIn(sum), amountOf(trade), 1), hasRates),
  ...{ from: earlier(sum.from, trade.on), to: later(sum.to, trade.on) },
});

const emptySum = ({ id, lotId, kind, on, weight }: Trade): TradeSum => ({
  ...{ id, lotId, kind, from: on, to: on, count: 0, quantity: '0', amount: '0' },
  ...(weight !== undefined && { weight }),
});

/**
 * 1 つの持ち分の、まとめる売買を合計に入れる。当てる順で隣にある、同じことの合計があれば、それに足す。
 * なければ、新しく作る
 * @returns 合計と、どの売買をどの合計に入れたか
 */
function foldedLot(product: Product, lotId: string, gone: ReadonlySet<Trade>) {
  const lot = product.lots?.find(({ id }) => id === lotId) ?? { id: lotId, quantity: 0 };
  const placed: { sum?: TradeSum }[] = stepsOf(product, lot).map(({ item }) =>
    'sum' in item ? { sum: item.sum } : { ...item },
  );
  const into = new Map<Trade, string>();
  let last: { sum?: TradeSum } | undefined;
  placed.forEach((step, index) => {
    const { trade } = step as { trade?: Trade };
    if (trade && gone.has(trade)) {
      const near = [last, placed[index + 1]].find(
        (each) => each?.sum?.kind === trade.kind && each.sum.weight === trade.weight,
      );
      const place = near ?? step;
      place.sum = joined(near?.sum ?? emptySum(trade), trade, isDollar(product.asset));
      into.set(trade, place.sum.id);
      if (near && near !== last) return;
      last = place;
      return;
    }
    last = step;
  });
  return { sums: placed.flatMap(({ sum }) => (sum ? [sum] : [])), into };
}

/**
 * 新しいものは値ごと、その前のものは ID だけを残す。新しい画面が上限を上げていて、もう超えていれば、その数までは残す
 * @param before 前から ID だけのもの
 */
function newest(
  before: readonly string[],
  entries: readonly FoldedTrade[],
  ...versions: readonly Folded[]
): Pick<Product, 'tradeFolded' | 'tradeFoldedIds'> {
  const limitOf = (limit: number, countOf: (version: Folded) => number | undefined) =>
    Math.max(limit, ...versions.map((version) => countOf(version) ?? 0));
  const kept = entries.slice(-limitOf(MAX_FOLDED_TRADES, (each) => each.tradeFolded?.length));
  const older = entries.slice(0, entries.length - kept.length).map(({ id }) => id);
  const ids = [...before, ...older].slice(
    -limitOf(MAX_FOLDED_TRADE_IDS, (each) => each.tradeFoldedIds?.length),
  );
  return { tradeFolded: kept, ...(ids.length > 0 && { tradeFoldedIds: ids }) };
}

/** 株式分割の写しは、数えない */
const countOf = ({ trades = [] }: Pick<Product, 'trades'>): number =>
  trades.filter((trade) => !isSplitCopy(trade)).length;

/**
 * 直近の `keep` 個を残し、それより古い売買を、合計にまとめる。「確かめていない」印も外す。
 * 入っているものだけで決まるので、どの端末でも同じものがまとまる
 */
export function foldTrades(product: Product, keep: number): Product {
  const { trades = [] } = product;
  const count = countOf(product);
  if (count <= keep) return product;
  const gone = trades
    .filter((trade) => isFoldable(product, trade))
    .sort(inTradeOrder)
    .slice(0, count - keep);
  if (gone.length === 0) return product;
  const chosen = new Set(gone);
  const lotIds = new Set(gone.map(({ lotId }) => lotId));
  const folds = [...lotIds].map((lotId) => foldedLot(product, lotId, chosen));
  const entries = gone.map((trade): FoldedTrade => {
    const sum = folds.find(({ into }) => into.has(trade))?.into.get(trade) ?? trade.id;
    return foldedTrade(trade, sum);
  });
  const { tradeSums = [], tradeFolded = [], tradeFoldedIds = [] } = product;
  const kept = trades.filter((trade) => !chosen.has(trade));
  const marked = gone.reduce(
    (each, { id }) => markItemChecked(each, itemKey('trade', id)),
    product,
  );
  return {
    ...without(marked, ['trades']),
    ...(kept.length > 0 && { trades: kept }),
    tradeSums: ordered([
      ...tradeSums.filter(({ lotId }) => !lotIds.has(lotId)),
      ...folds.flatMap(({ sums }) => sums),
    ]),
    ...newest(tradeFoldedIds, [...tradeFolded, ...entries], product),
  };
}

/** 上限の数に収める。`versions` のどれかがもう超えていれば、その数までは残す */
export const withinTrades = (product: Product, ...versions: readonly WithTrades[]): Product =>
  foldTrades(product, Math.max(MAX_TRADES, ...versions.map(countOf)));

/** まとめたばかりの売買の ID */
export const foldedTradeIds = (...versions: readonly Folded[]): ReadonlySet<string> =>
  new Set(
    versions.flatMap(({ tradeFolded = [], tradeFoldedIds = [] }) => [
      ...tradeFoldedIds,
      ...tradeFolded.map(({ id }) => id),
    ]),
  );

interface TradeVersions {
  readonly base: WithTrades | null;
  readonly mine: WithTrades;
  readonly theirs: WithTrades;
}

interface LotFold {
  readonly sums: readonly TradeSum[];
  readonly entries: readonly FoldedTrade[];
}
const ofLot = ({ tradeSums = [], tradeFolded = [] }: Folded, lotId: string): LotFold => {
  const sums = tradeSums.filter((sum) => sum.lotId === lotId);
  return { sums, entries: tradeFolded.filter((entry) => sums.some(({ id }) => id === entry.sum)) };
};
const foldedIdsOf = ({ tradeFoldedIds = [] }: Folded) => tradeFoldedIds;
const countIn = ({ sums }: LotFold): number => sums.reduce((all, { count }) => all + count, 0);

const isWithin = ({ from, to }: TradeSum, on: Trade['on']): boolean => from <= on && on <= to;

/** 値の残っていない、まとめた売買を、並びに残っていた値から作り直す */
function entryIn(sums: readonly TradeSum[], trade: Trade): FoldedTrade[] {
  const { kind, on } = trade;
  const found = sums.filter((each) => each.kind === kind);
  // 日付を直してからまとめていれば、元の日付はどの合計にも入らない
  const sum = found.find((each) => isWithin(each, on)) ?? found[0];
  return sum ? [foldedTrade(trade, sum.id)] : [];
}

/**
 * 元の記録より後に、1 つの持ち分でまとめたもの。30 個を超えてまとめると、古いものは ID しか残って
 * いないので、値は元の並びから取る。ID も残っていないほど多くまとめていれば、合計の数の増え方から、足りない分を、
 * 元の並びにあって、いまの並びにないものから、まとめた順に補う
 */
function foldedSince(base: WithTrades, version: WithTrades, lotId: string): FoldedTrade[] {
  const [before, after] = [ofLot(base, lotId), ofLot(version, lotId)];
  const known = foldedTradeIds(base);
  const fresh = after.entries.filter(({ id }) => !known.has(id));
  const lost = countIn(after) - countIn(before) - fresh.length;
  if (lost <= 0) return fresh;
  const listed = new Set([...(version.trades ?? []), ...fresh].map(({ id }) => id));
  const found = (base.trades ?? [])
    .filter((trade) => trade.lotId === lotId && !listed.has(trade.id) && !known.has(trade.id))
    .sort(inTradeOrder)
    .flatMap((trade) => entryIn(after.sums, trade));
  const ids = new Set(version.tradeFoldedIds);
  const sure = found.filter(({ id }) => ids.has(id));
  if (ids.size < MAX_FOLDED_TRADE_IDS) return [...sure, ...fresh];
  const forgotten = forgottenSince(base, version);
  const others = found.filter(({ id }) => !ids.has(id) && forgotten.has(id));
  return [...others.slice(0, lost - sure.length), ...sure, ...fresh];
}

const countOfSums = ({ tradeSums = [] }: Folded) => countIn({ sums: tradeSums, entries: [] });

/** まとめたのに、ID も残っていない売買があるかもしれないか */
const isForgetful = (version: Folded): boolean =>
  foldedIdsOf(version).length >= MAX_FOLDED_TRADE_IDS ||
  countOfSums(version) > foldedTradeIds(version).size;

/**
 * 元の記録より後にまとめて、ID も残っていない売買。元の並びから消えたものには、消しただけのものもあるので、数を
 * 合計の増え方から求め、まとめた順に、その数だけにする。ID だけが残ったものは、どの持ち分のものか分からないので、
 * すべての持ち分を合わせて数える。合計の期間に入らないものは、まとめずに消したものなので、後に回す
 */
function forgottenSince(base: WithTrades, version: WithTrades): ReadonlySet<string> {
  const [before, after] = [foldedTradeIds(base), foldedTradeIds(version)];
  const listed = new Set((version.trades ?? []).map(({ id }) => id));
  const isFolded = ({ lotId, kind, on }: Trade): boolean =>
    (version.tradeSums ?? []).some(
      (sum) => sum.lotId === lotId && sum.kind === kind && isWithin(sum, on),
    );
  const gone = (base.trades ?? [])
    .filter(({ id }) => !listed.has(id) && !before.has(id) && !after.has(id))
    .sort((a, b) => Number(isFolded(b)) - Number(isFolded(a)) || inTradeOrder(a, b));
  const lotIds = new Set(version.lots?.map(({ id }) => id));
  // 持ち分ごと消していれば、その合計も消えているので、数を求められない
  const isWhole = (base.lots ?? []).every(({ id }) => lotIds.has(id));
  const known = [...after].filter((id) => !before.has(id)).length;
  const count = countOfSums(version) - countOfSums(base) - known;
  return new Set((isWhole ? gone.slice(0, Math.max(0, count)) : gone).map(({ id }) => id));
}

const lotIdsIn = (...versions: readonly Folded[]): ReadonlySet<string> =>
  new Set(versions.flatMap(({ tradeSums = [] }) => tradeSums.map(({ lotId }) => lotId)));

/** どちらかがまとめた売買の ID。もう片方が直すか消していても、合計に入っているほうを正とする */
export function foldedByEither({ base, mine, theirs }: TradeVersions): ReadonlySet<string> {
  const lost = base
    ? [mine, theirs].flatMap((version) =>
        [...lotIdsIn(version)].flatMap((lotId) => foldedSince(base, version, lotId)),
      )
    : [];
  return new Set([...foldedTradeIds(mine, theirs), ...lost.map(({ id }) => id)]);
}

/**
 * 2 台の合計を、持ち分ごとに合わせる。両方の合計を足し、元の合計を引くと、両方がまとめた売買だけが 2 度入って
 * いるので、自分が入れた分を引く
 * @param isKept まとめた後に残る持ち分か
 * @param hasRates まとめた後の資産が、ドル建てか
 */
export function mergeTradeSums(
  { base, mine, theirs }: TradeVersions,
  isKept: (lotId: string) => boolean,
  hasRates: boolean,
): Folded {
  const folds = [...lotIdsIn(theirs, mine)].filter(isKept).map((lotId): LotFold => {
    const [own, other] = [ofLot(mine, lotId), ofLot(theirs, lotId)];
    const has = ({ lots = [] }: WithTrades) => lots.some(({ id }) => id === lotId);
    // 片方が持ち分ごと消していたら、残したほうの合計だけを使う
    if (has(mine) !== has(theirs)) return has(mine) ? own : other;
    if (isEqual(own, other)) return other;
    return base
      ? fromBase({ mine, theirs }, base, lotId, hasRates)
      : withoutBase({ mine, theirs }, lotId, hasRates);
  });
  const sums = ordered(folds.flatMap((fold) => fold.sums));
  if (sums.length === 0) return {};
  const known = foldedTradeIds(base ?? {});
  const entries = folds.flatMap((fold) => fold.entries);
  // 数を切るときに、新しくまとめたものを残すように、元からあるものを前に置く
  const sorted = [
    ...entries.filter(({ id }) => known.has(id)),
    ...entries.filter(({ id }) => !known.has(id)),
  ];
  // 片方では値も残っているものは、値のほうで残す
  const named = new Set(entries.map(({ id }) => id));
  const ids = [...foldedIdsOf(theirs), ...foldedIdsOf(mine)].filter((id) => !named.has(id));
  const older = [...new Set(ids)];
  return {
    tradeSums: sums,
    ...newest(
      [...older.filter((id) => known.has(id)), ...older.filter((id) => !known.has(id))],
      sorted,
      mine,
      theirs,
    ),
  };
}

function fromBase(
  sides: Omit<TradeVersions, 'base'>,
  from: WithTrades,
  lotId: string,
  hasRates: boolean,
): LotFold {
  const base = ofLot(from, lotId);
  const [mine, theirs] = [ofLot(sides.mine, lotId), ofLot(sides.theirs, lotId)];
  const others = new Set(theirs.entries.map(({ id }) => id));
  const folded = new Set(foldedSince(from, sides.theirs, lotId).map(({ id }) => id));
  const twice = foldedSince(from, sides.mine, lotId).filter(({ id }) => folded.has(id));
  return {
    sums: summed(
      [...theirs.sums, ...mine.sums],
      [
        ...base.sums.map((sum) => [sum.id, amountIn(sum)] as const),
        ...twice.map((entry) => [entry.sum, amountOf(entry)] as const),
      ],
      hasRates,
    ),
    entries: [...theirs.entries, ...mine.entries.filter(({ id }) => !others.has(id))],
  };
}

/**
 * 元が分からない。両方の合計を足し、両方がまとめた売買を引く。両方がまとめたものが、すべては分からなければ
 * `ontoLarger` で合わせる
 */
function withoutBase(
  sides: Omit<TradeVersions, 'base'>,
  lotId: string,
  hasRates: boolean,
): LotFold {
  const { mine, theirs } = sides;
  const [own, other] = [ofLot(mine, lotId), ofLot(theirs, lotId)];
  const [ownIds, otherIds] = [new Set(foldedIdsOf(mine)), new Set(foldedIdsOf(theirs))];
  // どちらにも ID しか残っていないものは、値も、どの持ち分のものかも分からない
  if (isForgetful(mine) || isForgetful(theirs) || [...ownIds].some((id) => otherIds.has(id))) {
    return ontoLarger(sides, lotId, hasRates);
  }
  const [inMine, inTheirs] = [foldedTradeIds(mine), foldedTradeIds(theirs)];
  const known = new Set(other.entries.map(({ id }) => id));
  const valued = new Set(own.entries.map(({ id }) => id));
  // 別々に直してからまとめていれば値が違うので、`entries` に残すほうの値を、合計にも残す
  const twice = [
    ...own.entries.filter(({ id }) => inTheirs.has(id)),
    ...other.entries.filter(({ id }) => inMine.has(id) && !valued.has(id)),
  ];
  return {
    sums: summed(
      [...other.sums, ...own.sums],
      twice.map((entry) => [entry.sum, amountOf(entry)] as const),
      hasRates,
    ),
    entries: [...other.entries, ...own.entries.filter(({ id }) => !known.has(id))],
  };
}

/**
 * 数の多いほうに、もう片方だけがまとめたと分かる売買を足す。多いほうが、まとめた ID を忘れるほど多くまとめて
 * いれば、2 度数えないように、まだ並びにあるものだけを足す
 */
function ontoLarger(
  { mine, theirs }: Omit<TradeVersions, 'base'>,
  lotId: string,
  hasRates: boolean,
): LotFold {
  const isMine = countIn(ofLot(mine, lotId)) > countIn(ofLot(theirs, lotId));
  const [into, from] = isMine ? [mine, theirs] : [theirs, mine];
  const [larger, smaller] = [ofLot(into, lotId), ofLot(from, lotId)];
  const listed = (into.trades ?? []).filter((trade) => trade.lotId === lotId);
  const counted = foldedTradeIds(into);
  // ID しか残っていないものの値は、まだ並びにあるほうから取る
  const older = new Set(foldedIdsOf(from));
  const left = [
    ...listed.filter(({ id }) => older.has(id)).flatMap((trade) => entryIn(smaller.sums, trade)),
    ...smaller.entries.filter(
      (entry) => !isForgetful(into) || listed.some(({ id }) => id === entry.id),
    ),
  ].filter(({ id }) => !counted.has(id));
  const added = smaller.sums.flatMap((sum) => {
    const entries = left.filter((entry) => entry.sum === sum.id);
    const value = entries.reduce((all, entry) => plus(all, amountOf(entry), 1), NONE);
    return entries.length > 0 ? [withAmount(sum, value, hasRates)] : [];
  });
  return {
    sums: summed([...larger.sums, ...added], [], hasRates),
    entries: [...larger.entries, ...left],
  };
}

/** ID ごとに足し引きする。何も残らないものは外す */
function summed(
  added: readonly TradeSum[],
  subtracted: readonly (readonly [string, Amount])[],
  hasRates: boolean,
): TradeSum[] {
  const sums = new Map<string, { readonly sum: TradeSum; readonly value: Amount }>();
  for (const sum of added) {
    const found = sums.get(sum.id);
    sums.set(sum.id, {
      sum: found
        ? {
            ...{ ...sum, ...found.sum },
            ...{ from: earlier(sum.from, found.sum.from), to: later(sum.to, found.sum.to) },
          }
        : sum,
      value: found ? plus(found.value, amountIn(sum), 1) : amountIn(sum),
    });
  }
  for (const [id, value] of subtracted) {
    const found = sums.get(id);
    if (found) sums.set(id, { ...found, value: plus(found.value, value, -1) });
  }
  return [...sums.values()].flatMap(({ sum, value }) =>
    value.count > 0 ? [withAmount(sum, value, hasRates)] : [],
  );
}
