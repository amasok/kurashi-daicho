import { isUsdSen } from '../currency/index.ts';
import {
  dollarsInYen,
  type Fraction,
  inCents,
  isBarCount,
  isAtPar,
  isBarWeight,
  isGold,
  isHolding,
  isUnitPrice,
  type LotFigures,
  ONE,
  PAR,
  perOf,
  roundedYen,
  scaled,
  yenOf,
} from './asset.ts';
import type { CalendarDate } from './calendar-date.ts';
import { isDollar } from './currency.ts';
import type {
  Asset,
  Lot,
  NewerProduct,
  Product,
  Split,
  StockSplit,
  Trade,
  TradeSum,
} from './product.ts';
import { splitSourceOf } from './split-source.ts';
import {
  countedSplits,
  isSplitCopy,
  splitPriceDay,
  splitsOfLot,
  takesStockSplits,
} from './stock-split.ts';

// 持ち分の、いまの数・平均の買値・買った額 (docs/assets.md の「売買の記録」)。`Lot` の `quantity` と `cost` は
// 始まりのもので、いまの数ではない。いまの数を使う所は、どれも、ここの `HeldLot` を受け取る。`Lot` をそのまま
// 渡すと、型が合わない

type AnyProduct = Product | NewerProduct;
type Trading = Pick<AnyProduct, 'asset' | 'lots' | 'trades' | 'tradeSums' | 'stockSplits'>;

export const TRADE_KINDS = ['buy', 'sell', 'adjust'] as const;
export type TradeKind = (typeof TRADE_KINDS)[number];
export const isTradeKind = (kind: string): kind is TradeKind =>
  TRADE_KINDS.some((known) => known === kind);

/** 売買を順に当てた、いまの持ち分 */
export interface HeldLot extends Omit<Lot, 'quantity' | 'cost'> {
  /** 入れたままの、始まりの持ち分 */
  readonly start: Lot;
  /** いまの数。売買と数が合わなければ undefined で、0 とはみなさない */
  readonly quantity: number | undefined;
  /** 平均の買値。見せるために、小数 4 桁に丸めてある。額の計算には使わない */
  readonly average: number | undefined;
  /** 丸めていない、平均の買値。0.0001 円 (ドル建てなら 0.0001 ドル) を 1 とする */
  readonly unitCost: Fraction | undefined;
  /**
   * ドル建てだけ。買った日ごとのレートで円にした、平均の買値。0.0001 銭を 1 とする。レートの分からない買い増しが
   * 混ざれば undefined で、ほかの分のレートで埋めない
   */
  readonly yenCost: Fraction | undefined;
  /** 売買の記録か、まとめた合計がある */
  readonly isTraded: boolean;
}

/** ドル建ての、買ったときのレートの平均 (1 ドルの銭)。円かドルの平均の買値が分からないか、0 なら undefined */
export function averageSen({ unitCost, yenCost }: UnitCosts): number | undefined {
  if (!unitCost || !yenCost || unitCost.top <= 0n) return undefined;
  const [top, bottom] = [yenCost.top * unitCost.bottom, yenCost.bottom * unitCost.top];
  const sen = Number((2n * top + bottom) / (2n * bottom));
  return isUsdSen(sen) ? sen : undefined;
}

/** 並べて順に当てる、1 つの売買か、まとめた合計か、株式分割 */
interface Step {
  readonly item:
    { readonly trade: Trade } | { readonly sum: TradeSum } | { readonly split: StockSplit };
  readonly id: string;
  readonly on: CalendarDate;
  readonly kind: string;
  /** 0.0001 を 1 とする */
  readonly quantity: bigint;
  /** 数 × 値段。0.00000001 を 1 とする。値段が分からなければ undefined */
  readonly amount: bigint | undefined;
  /** ドル建てだけ。`amount` に、その日の 1 ドルの銭を掛けたもの。レートが分からなければ undefined */
  readonly yen: bigint | undefined;
  /** `adjust` の平均の買値 */
  readonly cost: number | undefined;
  /** `adjust` の平均の買値と組の、1 ドルの銭 */
  readonly usdSen: number | undefined;
  /** 計算に使えない値か、この版の知らない種類 */
  readonly isBad: boolean;
}

export type TradeItem = Step['item'];

type UnitCosts = Pick<HeldLot, 'unitCost' | 'yenCost'>;

/** 1 つ当てた後 */
interface Applied {
  readonly step: Step;
  /** 当てた後の数。合わなければ undefined */
  readonly quantity: number | undefined;
  /** 当てる前の、平均の買値。売っても変わらないので、売った分の買った額に使う */
  readonly before: UnitCosts;
  readonly after: UnitCosts;
}

/**
 * 同じ日なら、買った・売った・実際の数に合わせた、の順。まとめた合計は、買った分ははじめの日、売った分は終わりの
 * 日に置く。持っていないうちに売ったことにしないため。株式分割は、その日のはじめに当てる
 */
const SPLIT_KIND = 'stock-split';
const RANKS: Partial<Record<string, number>> = { [SPLIT_KIND]: -1, buy: 0, sell: 1, adjust: 2 };
const rankOf = (kind: string): number => RANKS[kind] ?? 3;
/** 当てる順 */
export const inTradeOrder = (
  a: Pick<Trade, 'id' | 'on' | 'kind'>,
  b: Pick<Trade, 'id' | 'on' | 'kind'>,
): number =>
  a.on === b.on
    ? rankOf(a.kind) - rankOf(b.kind) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    : a.on < b.on
      ? -1
      : 1;

/** 計算に使える売買か。金は、持ち分と同じ重さのものだけ */
const isUsableTrade = (asset: Asset | undefined, lot: Lot, trade: Trade): boolean =>
  (isGold(asset) ? isBarCount(trade.quantity) : isHolding(trade.quantity)) &&
  (trade.price === undefined || isUnitPrice(trade.price)) &&
  (trade.cost === undefined || isUnitPrice(trade.cost)) &&
  isSameWeight(asset, lot, trade);

const isSameWeight = (
  asset: Asset | undefined,
  { weight }: Lot,
  item: Pick<Trade, 'weight'>,
): boolean => !isGold(asset) || item.weight === weight;

function stepOf(asset: Asset | undefined, lot: Lot, trade: Trade): Step {
  const { id, on, kind, price, cost } = trade;
  const isUsable = isUsableTrade(asset, lot, trade);
  const quantity = isUsable ? scaled(trade.quantity) : 0n;
  const amount = isUsable && price !== undefined ? quantity * scaled(price) : undefined;
  const usdSen = rateIn(asset, trade);
  return {
    ...{ item: { trade }, id, on, kind, quantity, cost, amount, usdSen },
    yen: amount !== undefined && usdSen !== undefined ? amount * BigInt(usdSen) : undefined,
    // 精錬分割した持ち分には、買い足せない
    isBad: !isUsable || !isTradeKind(kind) || (kind === 'buy' && lot.split !== undefined),
  };
}

const sumStepOf = (asset: Asset | undefined, lot: Lot, sum: TradeSum): Step => ({
  ...{ item: { sum }, id: sum.id, kind: sum.kind, cost: undefined, usdSen: undefined },
  on: sum.kind === 'buy' ? sum.from : sum.to,
  quantity: BigInt(sum.quantity),
  amount: sum.unpriced ? undefined : BigInt(sum.amount),
  yen:
    !isDollar(asset) || sum.unpriced || sum.unrated || sum.yen === undefined
      ? undefined
      : BigInt(sum.yen),
  isBad:
    BigInt(sum.quantity) <= 0n ||
    !isSameWeight(asset, lot, sum) ||
    !(sum.kind === 'sell' || (sum.kind === 'buy' && lot.split === undefined)),
});

const splitStepOf = (split: StockSplit, on: CalendarDate, sums: readonly TradeSum[]): Step => ({
  ...{ item: { split }, id: split.id, on, kind: SPLIT_KIND, quantity: 0n },
  ...{ amount: undefined, yen: undefined, cost: undefined, usdSen: undefined },
  // まとめた合計を、分割の前の分と後の分に分けられない
  isBad: sums.some(({ from, to }) => from < on && on <= to),
});

/** 1 つの持ち分の売買と株式分割を、当てる順に並べる。前の版のための写しは入れない */
export function stepsOf(product: Trading, lot: Lot): Step[] {
  const { asset, trades = [], tradeSums = [] } = product;
  const sums = tradeSums.filter(({ lotId }) => lotId === lot.id);
  const steps = trades
    .filter((trade) => trade.lotId === lot.id && !isSplitCopy(trade))
    .map((trade) => {
      const step = stepOf(asset, lot, trade);
      // まとめた合計のどこに入るのか分からないので、前の分と後の分を分けられない
      return step.kind === 'adjust' && sums.some((sum) => isInside(sum, step.on, 'adjust'))
        ? { ...step, isBad: true }
        : step;
    });
  const splits = splitsOfLot(product, lot).map((split) =>
    splitStepOf(split, splitPriceDay(product, split), sums),
  );
  return [...sums.map((sum) => sumStepOf(asset, lot, sum)), ...steps, ...splits].sort(inTradeOrder);
}

/** まとめた合計の途中に入る日か。同じことどうしなら、順を替えても結果は変わらない */
export function isInside(
  { kind, from, to }: Pick<TradeSum, 'kind' | 'from' | 'to'>,
  on: CalendarDate,
  entered: string,
): boolean {
  if (kind === entered) return false;
  // 同じ日なら、買った分を先に当てる
  return entered === 'buy' ? from < on && on <= to : from <= on && on < to;
}

const WHOLE_PRICE = (price: number): Fraction => ({ top: scaled(price), bottom: 1n });

/** ドル建ての、計算に使えるレート。円の資産に入っていても、使わない */
const rateIn = (
  asset: Asset | undefined,
  { usdSen }: { readonly usdSen?: number | undefined },
): number | undefined =>
  isDollar(asset) && usdSen !== undefined && isUsdSen(usdSen) ? usdSen : undefined;

/** 買値と、それを買った日のレートで円にしたもの */
function unitCostsOf(cost: number | undefined, usdSen: number | undefined): UnitCosts {
  const unitCost = isUnitPrice(cost) ? WHOLE_PRICE(cost) : undefined;
  return {
    unitCost,
    yenCost: unitCost && usdSen !== undefined ? inSen(unitCost, usdSen) : undefined,
  };
}
const inSen = ({ top, bottom }: Fraction, usdSen: number): Fraction => ({
  top: top * BigInt(usdSen),
  bottom,
});

/** 数が整数なら 1 つまで、小数があれば小数 4 桁まで残して、切り捨てる */
export function splitCount(held: number, { from, to }: Pick<StockSplit, 'from' | 'to'>): number {
  return Number(splitQuantity(scaled(held), { from, to })) / Number(ONE);
}
/** 比率を掛けると、切り捨てる端数が出るか */
export const isCutBySplit = (held: number, { from, to }: Pick<StockSplit, 'from' | 'to'>) =>
  splitQuantity(scaled(held), { from, to }) * BigInt(from) !== scaled(held) * BigInt(to);
function splitQuantity(held: bigint, { from, to }: Pick<StockSplit, 'from' | 'to'>): bigint {
  const unit = held % ONE === 0n ? ONE : 1n;
  return ((held * BigInt(to)) / (BigInt(from) * unit)) * unit;
}

/** 人が実際の数を入れていて、その後に前の売買が変わっていなければ、その数 */
function splitTo(split: StockSplit, lotId: string, held: bigint): bigint {
  const { held: seen, quantity } = split.lots?.find(({ id }) => id === lotId) ?? {};
  const isUsable = quantity === 0 || isHolding(quantity);
  return isUsable && isHolding(seen) && scaled(seen) === held
    ? scaled(quantity)
    : splitQuantity(held, split);
}
/** 数を掛けた分だけ、買値を割る。分数のまま割るので、買った額は変わらない */
const splitCost = (cost: Fraction | undefined, { from, to }: StockSplit): Fraction | undefined =>
  cost && { top: cost.top * BigInt(from), bottom: cost.bottom * BigInt(to) };

/** 売買を、古い順に当てる。途中では丸めない */
function applied(product: Trading, lot: Lot, steps: readonly Step[]): Applied[] {
  const { asset } = product;
  const isKnown = isGold(asset) ? isBarCount(lot.quantity) : isHolding(lot.quantity);
  let quantity = isKnown ? scaled(lot.quantity) : 0n;
  let costs = unitCostsOf(lot.cost, rateIn(asset, lot));
  /** 持っている数より多く売ったか、使えない値があった。実際の数に合わせれば、直る */
  let isBroken = !isKnown;
  return steps.map((step) => {
    const before = costs;
    if ('split' in step.item) {
      const { split } = step.item;
      costs = {
        unitCost: splitCost(costs.unitCost, split),
        yenCost: splitCost(costs.yenCost, split),
      };
      if (step.isBad) isBroken = true;
      if (!isBroken) quantity = splitTo(split, lot.id, quantity);
    } else if (step.isBad) {
      isBroken = true;
    } else if (step.kind === 'adjust') {
      quantity = step.quantity;
      if (step.cost !== undefined) costs = unitCostsOf(step.cost, step.usdSen);
      isBroken = false;
    } else if (step.kind === 'sell') {
      quantity -= step.quantity;
      if (quantity < 0n) isBroken = true;
    } else {
      if (!isBroken) {
        costs = {
          unitCost: averageOf(quantity, costs.unitCost, step.quantity, step.amount),
          yenCost: averageOf(quantity, costs.yenCost, step.quantity, step.yen),
        };
      }
      quantity += step.quantity;
    }
    return {
      ...{ step, before, after: costs },
      quantity: isBroken ? undefined : Number(quantity) / Number(ONE),
    };
  });
}

/**
 * (前の買った額 + 今回の額) ÷ 合わせた数。1 つも持っていなければ、前の買値は残さない。約分は、桁の多い割り算を
 * 何百回も繰り返すので、しない。桁は、売買の数に比例して増えるだけ
 */
function averageOf(
  held: bigint,
  unitCost: Fraction | undefined,
  quantity: bigint,
  amount: bigint | undefined,
): Fraction | undefined {
  if (amount === undefined) return undefined;
  if (held === 0n) return { top: amount, bottom: quantity };
  if (!unitCost) return undefined;
  const { top, bottom } = unitCost;
  return { top: held * top + amount * bottom, bottom: bottom * (held + quantity) };
}

const roundedCost = ({ top, bottom }: Fraction): number =>
  Number((top * 2n + bottom) / (bottom * 2n)) / Number(ONE);

/** 持ち分ごとに 1 度だけ計算する。1 つの持ち分から何度も分割していると、同じ計算を繰り返すため */
function rowsIn(product: Trading): (lot: Lot) => readonly TradeRow[] {
  const found = new Map<Lot, readonly TradeRow[]>();
  return (lot) => {
    const rows = found.get(lot) ?? tradeRows(product, lot);
    found.set(lot, rows);
    return rows;
  };
}

/** 売買を当てた、いまの持ち分 */
export function heldLot(product: Trading, lot: Lot, rowsOf = rowsIn(product)): HeldLot {
  const { quantity, cost, ...others } = lot;
  const rest = {
    ...others,
    ...(others.split && { split: withPaid(product, lot.id, others.split, rowsOf) }),
  };
  const last = applied(product, lot, stepsOf(product, lot)).at(-1);
  if (!last) {
    const costs = unitCostsOf(cost, rateIn(product.asset, lot));
    return { ...rest, start: lot, quantity, average: cost, ...costs, isTraded: false };
  }
  return {
    ...{ ...rest, start: lot, isTraded: true, quantity: last.quantity },
    average: last.after.unitCost && roundedCost(last.after.unitCost),
    ...last.after,
  };
}

/**
 * 売買のある持ち分から分割したものの買った額は、元の持ち分から出した分と、いつも同じにする。ほかの端末が、分割より
 * 前の買い増しを足すと、平均の買値が変わるため。元の持ち分がなくなっていれば、分割したときの額を使う
 */
function withPaid(
  product: Trading,
  id: string,
  split: Split,
  rowsOf: ReturnType<typeof rowsIn>,
): Split {
  // 買値を人が直していれば、額は残っていない
  if (split.paid === undefined) return split;
  const source = splitSourceOf(product, id);
  const lot = source && product.lots?.find((each) => each.id === source.lotId);
  if (!lot || lot.id === id) return split;
  const row = rowsOf(lot).find(({ item }) => 'trade' in item && item.trade === source);
  return row?.cost === undefined ? split : { ...split, paid: row.cost };
}

/** 1 つの株式分割の、前と後 */
export interface SplitResult {
  readonly split: StockSplit;
  /** 直前の数。合わなければ undefined */
  readonly held: number | undefined;
  readonly quantity: number | undefined;
  /** 後の、平均の買値。小数 4 桁に丸めてある */
  readonly average: number | undefined;
  readonly usdSen: number | undefined;
}

/** 持ち分に当てた株式分割。古い順 */
export function splitResults(product: Trading, lot: Lot): SplitResult[] {
  if (splitsOfLot(product, lot).length === 0) return [];
  const steps = applied(product, lot, stepsOf(product, lot));
  return steps.flatMap(({ step: { item }, quantity, after }, index) =>
    'split' in item
      ? [
          {
            split: item.split,
            held: index === 0 ? lot.quantity : steps[index - 1]?.quantity,
            quantity,
            average: after.unitCost && roundedCost(after.unitCost),
            usdSen: averageSen(after),
          },
        ]
      : [],
  );
}

/** いまの持ち分。売り切ったものも、数が合わないものも入る */
export function heldLots(product: Trading): HeldLot[] {
  const rowsOf = rowsIn(product);
  return (product.lots ?? []).map((lot) => heldLot(product, lot, rowsOf));
}

/** 1 つの持ち分の、数の移り変わり */
interface History {
  readonly steps: readonly Applied[];
  readonly sums: readonly TradeSum[];
  /** 当てていない分割の、いちばん新しい日。それより前の数は、分からない */
  readonly knownFrom: CalendarDate | undefined;
}
/** 日を替えて何度も聞くときに、売買を当て直さない */
export function historiesIn(product: Trading): (lot: Lot) => History {
  const { asset, tradeSums = [] } = product;
  const splits = takesStockSplits(asset) ? countedSplits(product).filter(({ done }) => done) : [];
  const found = new Map<Lot, History>();
  return (lot) => {
    const known = found.get(lot);
    if (known) return known;
    const counted = new Set(splitsOfLot(product, lot));
    const history = {
      steps: applied(product, lot, stepsOf(product, lot)),
      sums: tradeSums.filter(({ lotId }) => lotId === lot.id),
      knownFrom: splits
        .filter((split) => !counted.has(split))
        .map((split) => splitPriceDay(product, split))
        .sort()
        .at(-1),
    };
    found.set(lot, history);
    return history;
  };
}

/**
 * その日の終わりに持っていた数。売買と株式分割の記録から戻す
 * @returns まだ買っていなければ 0。戻せなければ undefined で、いまの数では代えない。買った日のない持ち分は、
 * はじめから持っていたとみなす
 */
export function quantityOn(
  product: Trading,
  lot: Lot,
  on: CalendarDate,
  historyOf = historiesIn(product),
): number | undefined {
  if (lot.boughtOn !== undefined && lot.boughtOn > on) return 0;
  const { steps, sums, knownFrom } = historyOf(lot);
  // 分割の後の数で入れた持ち分は、前の数が分からない
  if (knownFrom !== undefined && knownFrom > on) return undefined;
  // まとめた合計の途中の日は、前の分と後の分を分けられない
  if (sums.some(({ from, to }) => from <= on && on < to)) return undefined;
  const start = isHolding(lot.quantity) ? lot.quantity : undefined;
  let [last, held] = [start, start];
  for (const { step, quantity } of steps) {
    if (step.on <= on) held = quantity;
    // 後で実際の数に合わせて変わったか、数が合わなくなったなら、その前の記録に抜けがある
    else if (quantity === undefined || (step.kind === 'adjust' && quantity !== last)) {
      return undefined;
    }
    last = quantity;
  }
  return held;
}

/** 数の分かる分を、いま持っているか */
export const isHeld = ({ quantity }: Pick<HeldLot, 'quantity'>): boolean => isHolding(quantity);
/** 数の分かる分を、1 つでも持っているか。どの記録でも何度も調べるので、数だけを、1 つ見つかるまで計算する */
export const holdsAny = (product: Trading): boolean =>
  (product.lots ?? []).some((lot) => {
    const last = applied(product, lot, stepsOf(product, lot)).at(-1);
    return isHeld(last ?? lot);
  });
/** その日の終わりに、数の分かる分を持っていたか。買った日が分からなければ、前から持っていたとみなす */
export function heldOn(product: Trading, lot: Lot, on: CalendarDate): boolean {
  if (lot.boughtOn !== undefined && lot.boughtOn > on) return false;
  const steps = stepsOf(product, lot).filter((step) => step.on <= on);
  return isHeld(applied(product, lot, steps).at(-1) ?? lot);
}
/** 全部売ったか、全部を精錬分割した */
export const isEmptied = ({ quantity, isTraded }: HeldLot): boolean => isTraded && quantity === 0;

/**
 * 1 つの持ち分の額
 * @param price いまの値段。なければ undefined
 * @param usdSen ドル建てを円にする、いまの 1 ドルの銭。なければ、ドル建ての円の評価額は undefined
 */
export function lotFigures(
  { asset }: Pick<AnyProduct, 'asset'>,
  lot: HeldLot,
  price: number | undefined,
  usdSen?: number,
): LotFigures {
  const isEmpty = isEmptied(lot);
  if (!isDollar(asset)) {
    return isEmpty
      ? { value: 0, cost: 0, isEmpty }
      : { value: valueOf(asset, lot, price), cost: costOf(asset, lot) };
  }
  if (isEmpty) {
    return { value: 0, cost: 0, isEmpty, dollars: { value: 0, cost: 0, costNow: 0 } };
  }
  const { value, cost, yen } = dollarAmounts(asset, lot, price);
  return {
    value: value && dollarsInYen(value, usdSen),
    cost: yen,
    dollars: {
      value: value && inCents(value),
      cost: cost && inCents(cost),
      costNow: cost && dollarsInYen(cost, usdSen),
    },
  };
}

/** ドル建ての、丸める前の評価額と買った額 (ドル) と、買った日ごとのレートで円にした買った額 */
function dollarAmounts(
  asset: Asset | undefined,
  { quantity, unitCost, yenCost }: Pick<HeldLot, 'quantity' | 'unitCost' | 'yenCost'>,
  price: number | undefined,
) {
  const per = perOf(asset);
  if (!isHolding(quantity) || !isHolding(per)) return {};
  const times = ({ top, bottom }: Fraction): Fraction => ({
    top: top * scaled(quantity),
    bottom: bottom * ONE * scaled(per),
  });
  const yen = yenCost && times(yenCost);
  return {
    value: isUnitPrice(price) ? times(WHOLE_PRICE(price)) : undefined,
    cost: unitCost && times(unitCost),
    yen: yen && roundedYen(yen.top, yen.bottom * 100n),
  };
}

function valueOf(
  asset: Asset | undefined,
  { quantity, weight }: Pick<HeldLot, 'quantity' | 'weight'>,
  price: number | undefined,
): number | undefined {
  if (!isUnitPrice(price)) return undefined;
  if (isGold(asset)) {
    return isBarCount(quantity) && isBarWeight(weight)
      ? yenOf([price, weight, quantity], [])
      : undefined;
  }
  const per = perOf(asset);
  return isHolding(quantity) && isHolding(per) ? yenOf([price, quantity], [per]) : undefined;
}

/**
 * 買った額。精錬分割したものは、分割する前の重さから求める。後の重さが少し減っても、買った額は変わらない。
 * 受け取ったうちの一部を売っていれば、残っている本数の分だけにする
 */
function costOf(
  asset: Asset | undefined,
  lot: Pick<HeldLot, 'quantity' | 'weight' | 'unitCost' | 'split' | 'start'>,
): number | undefined {
  const { quantity, weight, unitCost, split } = lot;
  if (split && isGold(asset)) {
    const { into = lot.start.quantity, paid } = split;
    const { cost } = lot.start;
    if (!isBarCount(quantity) || !isBarCount(into) || quantity > into) return undefined;
    if (paid !== undefined) {
      return Number.isSafeInteger(paid) && paid >= 0
        ? roundedYen(BigInt(paid) * scaled(quantity), scaled(into))
        : undefined;
    }
    return isUnitPrice(cost) && isBarWeight(split.weight) && isBarCount(split.quantity)
      ? yenOf([cost, split.weight, split.quantity, quantity], [into])
      : undefined;
  }
  // 個人向け国債は、いつも額面と同じ額で買う
  if (!unitCost) return isAtPar(asset) ? valueOf(asset, lot, PAR) : undefined;
  const { top, bottom } = unitCost;
  if (isGold(asset)) {
    return isBarCount(quantity) && isBarWeight(weight)
      ? roundedYen(top * scaled(quantity) * scaled(weight), bottom * ONE ** 3n)
      : undefined;
  }
  const per = perOf(asset);
  return isHolding(quantity) && isHolding(per)
    ? roundedYen(top * scaled(quantity), bottom * ONE * scaled(per))
    : undefined;
}

/** 金の、1 本だけの持ち分にする。1 本の評価額と買った額を出すのに使う */
export const oneBarOf = (lot: HeldLot): HeldLot => ({
  ...lot,
  quantity: 1,
  ...(lot.split && { split: { ...lot.split, into: lot.split.into ?? lot.start.quantity } }),
});

/** 売買の履歴の 1 行 */
export interface TradeRow {
  readonly item: TradeItem;
  /** その後の数。合わなければ undefined */
  readonly quantity: number | undefined;
  /** その後の、平均の買値 */
  readonly average: number | undefined;
  /** 売ったか、精錬分割に出した分の、買った額 (円) */
  readonly cost: number | undefined;
  /**
   * 売った額と、その分の買った額との差 (円)。どちらかが分からなければ undefined。ドル建ては、売った日と買った日の
   * レートで円にした差で、為替の分も入る
   */
  readonly gain: number | undefined;
  /** ドル建てだけ。ドルの差 (セント) */
  readonly dollarGain?: number | undefined;
  /** 後の「実際の数に合わせる」より前のもので、いまの数の計算には使わない */
  readonly isPast: boolean;
}

const differenceOf = (value: number | undefined, cost: number | undefined): number | undefined =>
  value === undefined || cost === undefined ? undefined : value - cost;

/** 1 つの持ち分の売買。新しい順 */
export function tradeRows(product: Trading, lot: Lot): TradeRow[] {
  const { asset } = product;
  const steps = applied(product, lot, stepsOf(product, lot));
  const last = steps.findLastIndex(({ step }) => step.kind === 'adjust' && !step.isBad);
  return steps
    .map(({ step: { item, kind, isBad }, quantity, before, after }, index): TradeRow => {
      const trade = 'trade' in item && kind === 'sell' && !isBad ? item.trade : undefined;
      const sold = trade && { ...lot, start: lot, quantity: trade.quantity, ...before };
      const average = after.unitCost && roundedCost(after.unitCost);
      const row = { item, quantity, average, isPast: index < last };
      if (isDollar(asset)) {
        const { value, cost, yen } = sold ? dollarAmounts(asset, sold, trade.price) : {};
        return {
          ...{ ...row, cost: yen },
          gain: differenceOf(value && dollarsInYen(value, trade?.usdSen), yen),
          dollarGain: differenceOf(value && inCents(value), cost && inCents(cost)),
        };
      }
      const cost = sold && costOf(asset, sold);
      return {
        ...{ ...row, cost },
        gain: differenceOf(sold && valueOf(asset, sold, trade.price), cost),
      };
    })
    .reverse();
}
