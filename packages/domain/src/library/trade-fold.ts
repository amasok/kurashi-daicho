import { markItemChecked } from './agent-mark.ts';
import { isBarCount, isGold, isHolding, isUnitPrice, scaled } from './asset.ts';
import { daysBetween } from './calendar-date.ts';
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

/** 売買の組の合計として、ありえる値か。どれか 1 項目だけを、別の売買の分まで引いていれば、ありえない値になる */
const isPossible = ({ count, quantity, amount, unpriced, yen, unrated }: Amount): boolean => {
  const priced = count - unpriced;
  const rated = priced - unrated;
  return (
    [count, unpriced, unrated, priced, rated].every((each) => each >= 0) &&
    [quantity, amount, yen].every((each) => each >= 0n) &&
    // 数のない売買は、まとめない
    (count === 0) === (quantity === 0n) &&
    (priced > 0 || amount === 0n) &&
    (rated > 0 || yen === 0n)
  );
};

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
 * @param faded 先に外す ID
 */
function newest(
  before: readonly string[],
  entries: readonly FoldedTrade[],
  faded: ReadonlySet<string>,
  ...versions: readonly Folded[]
): Pick<Product, 'tradeFolded' | 'tradeFoldedIds'> {
  const limitOf = (limit: number, countOf: (version: Folded) => number | undefined) =>
    Math.max(limit, ...versions.map((version) => countOf(version) ?? 0));
  const kept = entries.slice(-limitOf(MAX_FOLDED_TRADES, (each) => each.tradeFolded?.length));
  const older = entries.slice(0, entries.length - kept.length).map(({ id }) => id);
  const all = [...before, ...older];
  const ids = [...all.filter((id) => faded.has(id)), ...all.filter((id) => !faded.has(id))].slice(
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
export function foldTrades(given: Product, keep: number): Product {
  const count = countOf(given);
  if (count <= keep) return given;
  const product = withoutStaleFolds(given);
  const { trades = [] } = product;
  const gone = trades
    .filter((trade) => isFoldable(product, trade))
    .sort(inTradeOrder)
    .slice(0, count - keep);
  if (gone.length === 0) return given;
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
    ...newest(tradeFoldedIds, [...tradeFolded, ...entries], new Set(), product),
  };
}

/**
 * 自分の並びにある売買は、まだ合計に入っていないので、「まとめた」という印を外す。片方がまとめてから持ち分ごと消し、
 * もう片方の直しで並びの売買が戻ると、印だけが残る。残すと、次に重ねるときに、まとめたものとして並びから消える。
 * 合計のある `tradeFolded` は、合計に入っているので外さない
 */
export function withoutStaleFolds(product: Product): Product {
  const { trades = [], tradeFolded = [], tradeFoldedIds = [] } = product;
  const listed = new Set(trades.map(({ id }) => id));
  const strays = new Set(strayIdsOf(product));
  const entries = tradeFolded.filter(({ id }) => !strays.has(id) || !listed.has(id));
  const ids = tradeFoldedIds.filter((id) => !listed.has(id));
  if (entries.length === tradeFolded.length && ids.length === tradeFoldedIds.length) return product;
  return {
    ...without(product, ['tradeFolded', 'tradeFoldedIds']),
    ...(entries.length > 0 && { tradeFolded: entries }),
    ...(ids.length > 0 && { tradeFoldedIds: ids }),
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
/** 値はあるが、入れた合計が記録にないもの。前の版が残すことがある。値は使わず、まとめたことだけを覚えておく */
const strayIdsOf = ({ tradeSums = [], tradeFolded = [] }: Folded): string[] => {
  const sums = new Set(tradeSums.map(({ id }) => id));
  return tradeFolded.flatMap(({ id, sum }) => (sums.has(sum) ? [] : [id]));
};
const foldedIdsOf = ({ tradeFoldedIds = [] }: Folded) => tradeFoldedIds;
/** まとめたことは分かるが、値を使えないもの */
const valuelessIdsOf = (version: Folded): string[] => [
  ...foldedIdsOf(version),
  ...strayIdsOf(version),
];
const countIn = ({ sums }: LotFold): number => sums.reduce((all, { count }) => all + count, 0);

const isWithin = ({ from, to }: TradeSum, on: Trade['on']): boolean => from <= on && on <= to;

/**
 * 値の残っていない売買を入れたかもしれない合計。ありそうな順に並べる。日付を直してからまとめていれば、元の日付は
 * どの合計にも入らない
 */
function sumsFor(sums: readonly TradeSum[], { kind, on, weight }: Trade): readonly TradeSum[] {
  const same = sums.filter((each) => each.kind === kind);
  const alike = same.filter((each) => each.weight === weight);
  const found = alike.length > 0 ? alike : same;
  return [
    ...found.filter((each) => isWithin(each, on)),
    ...found.filter((each) => !isWithin(each, on)),
  ];
}

/** 値の残っていない、まとめた売買を、並びに残っていた値から作り直す */
function entryIn(sums: readonly TradeSum[], trade: Trade): FoldedTrade[] {
  const [sum] = sumsFor(sums, trade);
  return sum ? [foldedTrade(trade, sum.id)] : [];
}

/** 合計に入っている 1 つの売買。合計から引くときは、`value` のすべての項目を一緒に引く */
interface Counted {
  readonly id: string;
  readonly sum: string;
  readonly value: Amount;
}
const countedOf = (entry: FoldedTrade): Counted => ({
  ...{ id: entry.id, sum: entry.sum, value: amountOf(entry) },
});

/**
 * 値の残っていない売買が、どの合計に入っているかを決める。同じ日に合計が 2 つあると、日付だけでは決まらないので、
 * 合計の残り (元の合計と、値の分かる売買を引いたもの) に、すべての項目が収まる所を選ぶ
 */
function placedIn(
  after: LotFold,
  before: LotFold,
  fresh: readonly Counted[],
  trades: readonly Trade[],
): Counted[] {
  const left = new Map(after.sums.map((sum) => [sum.id, amountIn(sum)]));
  const take = (id: string, value: Amount) => {
    const rest = left.get(id);
    if (rest) left.set(id, plus(rest, value, -1));
  };
  for (const sum of before.sums) take(sum.id, amountIn(sum));
  for (const { sum, value } of fresh) take(sum, value);
  const placed = new Map<Trade, Counted>();
  const place = (trade: Trade, sum: string, value: Amount) => {
    take(sum, value);
    placed.set(trade, { id: trade.id, sum, value });
  };
  const restOf = ({ id }: TradeSum): Amount => left.get(id) ?? NONE;
  for (const trade of trades) {
    const value = amountOf(trade);
    const sum = sumsFor(after.sums, trade).find((each) =>
      isPossible(plus(restOf(each), value, -1)),
    );
    if (sum) place(trade, sum.id, value);
  }
  // どこにも収まらないものが残るのは、先に別の合計へ入れてしまったか、数か値段を直してからまとめたとき。同じことの
  // 残りを全部足しても収まらなければ、直したもので、合計の最後の 1 つなら、残りの全部がその売買の値
  const others = trades.filter((trade) => !placed.has(trade));
  const isEdited = (kind: Trade['kind']): boolean => {
    const rest = after.sums
      .filter((sum) => sum.kind === kind)
      .reduce((all, sum) => plus(all, restOf(sum), 1), NONE);
    const asked = others.filter((each) => each.kind === kind);
    return !isPossible(asked.reduce((all, each) => plus(all, amountOf(each), -1), rest));
  };
  const edited = new Set([...new Set(others.map(({ kind }) => kind))].filter(isEdited));
  for (const trade of others) {
    const sums = sumsFor(after.sums, trade);
    const sum = sums.find((each) => restOf(each).count > 0) ?? sums[0];
    if (!sum) continue;
    const rest = restOf(sum);
    place(trade, sum.id, edited.has(trade.kind) && rest.count === 1 ? rest : amountOf(trade));
  }
  return trades.flatMap((trade) => placed.get(trade) ?? []);
}

/** 元の記録より後に、1 台がまとめたもの。持ち分ごとに何度も使うので、版ごとに 1 度だけ求める */
interface Since {
  readonly lots: ReadonlyMap<string, readonly Counted[]>;
  /** 元の記録になかった売買で、まとめたと分かるが、値を使えないもの。元の並びにあったものは `lots` に入る */
  readonly valueless: ReadonlySet<string>;
}

/**
 * 元の記録より後にまとめたもの。30 個を超えてまとめると、古いものは ID しか残っていないので、値は元の並びから取る。
 * ID も残っていないほど多くまとめていれば、合計の数の増え方から、足りない分を、元の並びにあって、いまの並びにない
 * ものから、まとめた順に補う
 */
function sinceOf(base: WithTrades, version: WithTrades): Since {
  const known = foldedTradeIds(base);
  const ids = new Set(valuelessIdsOf(version));
  const listedBefore = new Set(base.trades?.map(({ id }) => id));
  const listed = new Set(version.trades?.map(({ id }) => id));
  const gone = (base.trades ?? [])
    .filter(({ id }) => !listed.has(id) && !known.has(id))
    .sort(inTradeOrder);
  const forgotten = isForgetful(version) ? forgottenSince(base, version) : new Set<string>();
  const foldedIn = (lotId: string): readonly Counted[] => {
    const [before, after] = [ofLot(base, lotId), ofLot(version, lotId)];
    const entries = after.entries.filter(({ id }) => !known.has(id)).map(countedOf);
    const lost = countIn(after) - countIn(before) - entries.length;
    // 合計の増えた数より多ければ、その分は、元の記録がまとめて忘れたものを、前の版が新しいものとして戻したもの
    const back = new Set(
      entries.filter(({ id }) => !listedBefore.has(id)).slice(0, Math.max(0, -lost)),
    );
    const fresh = entries.filter((entry) => !back.has(entry));
    if (lost <= 0) return fresh;
    const valued = new Set(fresh.map(({ id }) => id));
    const kinds = new Set(after.sums.map(({ kind }) => kind));
    const found = gone.filter(
      (trade) => trade.lotId === lotId && !valued.has(trade.id) && kinds.has(trade.kind),
    );
    const sure = found.filter(({ id }) => ids.has(id));
    const others = found.filter(({ id }) => !ids.has(id) && forgotten.has(id));
    const older = [...others.slice(0, Math.max(0, lost - sure.length)), ...sure];
    return [...placedIn(after, before, fresh, older), ...fresh];
  };
  return {
    lots: new Map([...lotIdsIn(version)].map((lotId) => [lotId, foldedIn(lotId)])),
    valueless: new Set([...ids].filter((id) => !known.has(id) && !listedBefore.has(id))),
  };
}
/** 相手の知らない売買を、値を残さずにまとめているか */
const hasOwnIds = ({ valueless }: Since, other: Folded): boolean => {
  const known = foldedTradeIds(other);
  return [...valueless].some((id) => !known.has(id));
};
const idsSince = ({ lots }: Since): string[] =>
  [...lots.values()].flatMap((each) => each.map(({ id }) => id));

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
  const counts = new Map(version.tradeSums?.map(({ id, count }) => [id, count]));
  // 持ち分ごと消していれば、その合計も消えているので、数を求められない。消してから戻したものも、合計が減っている
  const isWhole =
    (base.lots ?? []).every(({ id }) => lotIds.has(id)) &&
    (base.tradeSums ?? []).every(({ id, count }) => (counts.get(id) ?? 0) >= count);
  const known = [...after].filter((id) => !before.has(id)).length;
  const count = countOfSums(version) - countOfSums(base) - known;
  return new Set((isWhole ? gone.slice(0, Math.max(0, count)) : gone).map(({ id }) => id));
}

const lotIdsIn = (...versions: readonly Folded[]): ReadonlySet<string> =>
  new Set(versions.flatMap(({ tradeSums = [] }) => tradeSums.map(({ lotId }) => lotId)));

/**
 * まとめたことを、どちらかがもう忘れた ID。もう片方が覚えていても、いちばん古いものとして先に外す。新しいものとして
 * 残すと、次に重ねるときに、元の記録より後にまとめたものと取り違え、忘れた売買の数を少なく見積もる
 */
function fadedIn(
  base: WithTrades,
  sides: readonly (readonly [WithTrades, Since])[],
): ReadonlySet<string> {
  const known = [...foldedTradeIds(base)];
  return new Set(
    sides.flatMap(([side, since]) => {
      if (!isForgetful(side)) return [];
      const ids = foldedTradeIds(side);
      return [...known, ...idsSince(since)].filter((id) => !ids.has(id));
    }),
  );
}

/**
 * どちらかがまとめた売買の ID。もう片方が直すか消していても、合計に入っているほうを正とする。元の記録でまとめて
 * あったのに、いまの並びにあるものは、持ち分を消して戻したもの。元の合計を引くと、合計には残らないので、並びに残す
 */
export function foldedByEither({ base, mine, theirs }: TradeVersions): ReadonlySet<string> {
  const folded = foldedTradeIds(mine, theirs);
  if (!base) return folded;
  const since = [mine, theirs].flatMap((version) => idsSince(sinceOf(base, version)));
  const known = foldedTradeIds(base);
  const listed = new Set([mine, theirs].flatMap(({ trades = [] }) => trades.map(({ id }) => id)));
  return new Set([...folded, ...since].filter((id) => !known.has(id) || !listed.has(id)));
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
  const isMineInTheirs = base !== null && isCovered(base, mine, theirs);
  const isTheirsInMine = base !== null && isCovered(base, theirs, mine);
  const since = base && { base, mine: sinceOf(base, mine), theirs: sinceOf(base, theirs) };
  // 同じ数と値段の、別々の売買をまとめていれば、合計がぴったり同じでも、同じものではない
  const isApart = since !== null && hasOwnIds(since.mine, theirs) && hasOwnIds(since.theirs, mine);
  const folds = [...lotIdsIn(theirs, mine)].filter(isKept).map((lotId): LotFold => {
    const [own, other] = [ofLot(mine, lotId), ofLot(theirs, lotId)];
    const has = ({ lots = [] }: WithTrades) => lots.some(({ id }) => id === lotId);
    // 片方が持ち分ごと消していたら、残したほうの合計だけを使う
    if (has(mine) !== has(theirs)) return has(mine) ? own : other;
    if ((isEqual(own, other) && !isApart) || isMineInTheirs) return other;
    if (isTheirsInMine) return own;
    return since
      ? fromBase({ mine, theirs }, since, lotId, hasRates)
      : withoutBase({ mine, theirs }, lotId, hasRates);
  });
  const sums = ordered(folds.flatMap((fold) => fold.sums));
  if (sums.length === 0) return {};
  const known = foldedTradeIds(base ?? {});
  // `foldedByEither` が並びに残す売買の印も外す。残すと、次にまとめるときに、同じ ID の印が 2 つになる
  const listed = new Set([mine, theirs].flatMap(({ trades = [] }) => trades.map(({ id }) => id)));
  const entries = folds
    .flatMap((fold) => fold.entries)
    .filter(({ id }) => !known.has(id) || !listed.has(id));
  const faded = since
    ? fadedIn(since.base, [
        [mine, since.mine],
        [theirs, since.theirs],
      ])
    : new Set<string>();
  // 数を切るときに、新しくまとめたものを残すように、片方が忘れたもの、元からあるもの、新しいものの順に置く
  const rankOf = (id: string) => (faded.has(id) ? 0 : known.has(id) ? 1 : 2);
  const sorted = [...entries].sort((a, b) => rankOf(a.id) - rankOf(b.id));
  // 片方では値も残っているものは、値のほうで残す
  const named = new Set(entries.map(({ id }) => id));
  // なくなった持ち分の売買だと分かる ID は、もう合計にないので、残さない
  const gone = new Set(
    [base, mine, theirs].flatMap((each) =>
      (each?.trades ?? []).flatMap(({ id, lotId }) => (isKept(lotId) ? [] : [id])),
    ),
  );
  const ids = [theirs, mine]
    .flatMap((each) => valuelessIdsOf(each))
    .filter((id) => !named.has(id) && !gone.has(id));
  const kept = newest(
    [...new Set(ids)].sort((a, b) => rankOf(a) - rankOf(b)),
    sorted,
    faded,
    mine,
    theirs,
  );
  return { tradeSums: sums, ...kept };
}

/**
 * `version` が元の記録より後にまとめたものが、すべて `other` にも入っていて、`other` の合計をそのまま使うしかないか。
 * 送った後に返事が届かず、同じ元からもう 1 度重ねるときに起きる。両方に ID しか残っていない売買は、値が分からず引けない
 */
function isCovered(base: WithTrades, version: WithTrades, other: WithTrades): boolean {
  const known = foldedTradeIds(base);
  const since = [...foldedTradeIds(version)].filter((id) => !known.has(id));
  const others = foldedTradeIds(other);
  const listed = new Set(base.trades?.map(({ id }) => id));
  const [here, there] = [version, other].map((each) => new Set(valuelessIdsOf(each)));
  return (
    since.some((id) => here?.has(id) && there?.has(id) && !listed.has(id)) &&
    since.every((id) => others.has(id)) &&
    // 忘れたものがあれば、確かめられない
    countOfSums(version) - countOfSums(base) <= since.length
  );
}

function fromBase(
  sides: Omit<TradeVersions, 'base'>,
  since: { readonly base: WithTrades; readonly mine: Since; readonly theirs: Since },
  lotId: string,
  hasRates: boolean,
): LotFold {
  const base = ofLot(since.base, lotId);
  const [mine, theirs] = [ofLot(sides.mine, lotId), ofLot(sides.theirs, lotId)];
  const others = new Set(theirs.entries.map(({ id }) => id));
  const [own, other] = [since.mine.lots.get(lotId) ?? [], since.theirs.lots.get(lotId) ?? []];
  const [ownIds, otherIds] = [own, other].map((each) => new Set(each.map(({ id }) => id)));
  const twice = [
    ...own.filter(({ id }) => otherIds?.has(id) || since.theirs.valueless.has(id)),
    // 値が片方にしか残っていないもの。返事が届かず、同じ元からもう 1 度重ねるときに起きる
    ...other.filter(({ id }) => since.mine.valueless.has(id) && !ownIds?.has(id)),
  ];
  return summed(
    {
      sums: [...theirs.sums, ...mine.sums],
      entries: [...theirs.entries, ...mine.entries.filter(({ id }) => !others.has(id))],
    },
    twice,
    hasRates,
    base.sums,
  );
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
  const [ownIds, otherIds] = [new Set(valuelessIdsOf(mine)), new Set(valuelessIdsOf(theirs))];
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
  return summed(
    {
      sums: [...other.sums, ...own.sums],
      entries: [...other.entries, ...own.entries.filter(({ id }) => !known.has(id))],
    },
    twice.map(countedOf),
    hasRates,
  );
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
  const older = new Set(valuelessIdsOf(from));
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
  return summed(
    { sums: [...larger.sums, ...added], entries: [...larger.entries, ...left] },
    [],
    hasRates,
  );
}

interface Part {
  readonly sum: TradeSum;
  readonly value: Amount;
}
/** 1 つにしてよいか */
const isAlike = ({ sum: a }: Part, { sum: b }: Part): boolean =>
  a.kind === b.kind && a.weight === b.weight;
const spanning = (sum: TradeSum, other: TradeSum): TradeSum => ({
  ...sum,
  ...{ from: earlier(sum.from, other.from), to: later(sum.to, other.to) },
});

/**
 * ID ごとに足し引きし、何も残らないものは外す
 * @param before 両方に入っているので、1 度引く、元の合計
 */
function summed(
  { sums, entries }: LotFold,
  twice: readonly Counted[],
  hasRates: boolean,
  before: readonly TradeSum[] = [],
): LotFold {
  const parts = new Map<string, Part>();
  const add = (sum: TradeSum, sign: 1 | -1) => {
    const found = parts.get(sum.id);
    parts.set(sum.id, {
      sum: found && sign > 0 ? spanning({ ...sum, ...found.sum }, sum) : (found?.sum ?? sum),
      value: plus(found?.value ?? NONE, amountIn(sum), sign),
    });
  };
  for (const sum of sums) add(sum, 1);
  for (const sum of before) add(sum, -1);
  for (const { sum, value } of twice) {
    const found = parts.get(sum);
    if (found) parts.set(sum, { ...found, value: plus(found.value, value, -1) });
  }
  const { settled, placeOf } = settle([...parts.values()]);
  const left = settled.filter(({ value }) => value.count > 0);
  /** 売買の残らない合計を指していれば、同じことの、いちばん近い合計を指す。指す先がないと、まとめたことを忘れる */
  const targetOf = (id: string): string => {
    const placed = placeOf(id);
    const part = settled.find(({ sum }) => sum.id === placed);
    if (!part || part.value.count > 0) return placed;
    return (
      nearest(
        part,
        left.filter((each) => isAlike(part, each)),
      )?.sum.id ?? placed
    );
  };
  return {
    sums: left.map(({ sum, value }) => withAmount(sum, value, hasRates)),
    entries: entries.map((entry) => {
      const sum = targetOf(entry.sum);
      return sum === entry.sum ? entry : { ...entry, sum };
    }),
  };
}

/**
 * 値の残っていない売買を、別の合計から引いていれば、ありえない値になる。足りない項目だけを 0 にすると、その項目だけが
 * ずれるので、同じことの、いちばん近い合計と 1 つにして、すべての項目を一緒に合わせる。全部を合わせてもありえない値
 * なら、元の記録がおかしいので、そのまま残す
 */
function settle(all: readonly Part[]) {
  let settled = all;
  const moved = new Map<string, string>();
  for (const first of all) {
    const { sum } = first;
    let wrong = settled.find((each) => each.sum.id === sum.id);
    if (!wrong || isPossible(wrong.value)) continue;
    const total = settled
      .filter((each) => isAlike(first, each))
      .reduce((sofar, { value }) => plus(sofar, value, 1), NONE);
    if (!isPossible(total)) continue;
    while (!isPossible(wrong.value)) {
      const part: Part = wrong;
      const others = settled.filter((each) => each !== part && isAlike(part, each));
      const joinedWith = (near: Part): Part => ({
        // 売買の残らない合計の期間は、引き継がない
        sum: part.value.count > 0 ? spanning(near.sum, part.sum) : near.sum,
        value: plus(near.value, part.value, 1),
      });
      const near =
        nearest(
          part,
          others.filter((each) => isPossible(joinedWith(each).value)),
        ) ?? nearest(part, others);
      if (!near) break;
      wrong = joinedWith(near);
      const next = wrong;
      settled = settled.flatMap((each) => (each === part ? [] : each === near ? [next] : [each]));
      moved.set(part.sum.id, near.sum.id);
    }
  }
  const placeOf = (id: string): string => {
    const next = moved.get(id);
    return next === undefined ? id : placeOf(next);
  };
  return { settled, placeOf };
}

/** 期間がいちばん近い合計。同じ近さなら、どの端末でも同じになるように、並びの先のもの */
function nearest({ sum }: Part, parts: readonly Part[]): Part | undefined {
  const gapTo = ({ from, to }: TradeSum): number =>
    Math.max(0, daysBetween(sum.to, from), daysBetween(to, sum.from));
  const sorted = [...parts].sort(
    (a, b) => gapTo(a.sum) - gapTo(b.sum) || (a.sum.id < b.sum.id ? -1 : 1),
  );
  return sorted[0];
}
