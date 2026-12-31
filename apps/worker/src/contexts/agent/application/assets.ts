import {
  type Asset,
  accepts,
  addDividendRecord,
  addLot,
  canChangeType,
  type ForeignType,
  isUnsorted,
  sortForeign,
  type AssetProblem,
  type AssetTotal,
  assetTotal,
  type AssetType,
  assetPriceOf,
  type BondInput,
  bondOf,
  type CalendarDate,
  dateInJapan,
  comingDividends,
  currencyOf,
  distributionOf,
  type Dividend,
  dollarTotal,
  earningsDayOf,
  dividendLogOf,
  type DividendProblem,
  dividendTotal,
  hasRounds,
  type HeldLot,
  heldLot,
  heldLots,
  isEqual,
  isBond,
  isMmf,
  latestBalance,
  keepsBalance,
  isCheapCoin,
  isCrypto,
  isDollar,
  isGold,
  isPastHold,
  isPayoutRatio,
  isSameHolder,
  isTraded,
  isTradeKind,
  kindOf,
  latestQuote,
  type Lot,
  lotDividend,
  lotFigures,
  type LotInput,
  percentOfRate,
  perOf,
  plansDividends,
  type Product,
  quotesOf,
  rateOfPercent,
  reinvestOf,
  runningPlanOf,
  removeDividendRecord,
  removeLot,
  removeTrade,
  replaceDividendRecord,
  replaceLot,
  replaceTrade,
  type RoundProblem,
  sameToAgent,
  setBalance,
  setDividends,
  shownPrice,
  shownQuantity,
  sortCrypto,
  splitLot,
  storedPrice,
  storedQuantity,
  type TradeProblem,
  withAsset,
  withHighDividend,
  withMmf,
  withProfile,
  yearlyDividend,
  lotsLeftOut,
  MAX_STOCK_SPLITS,
  needsBenefitCheck,
  removeStockSplit,
  type StockSplit,
  type StockSplitProblem,
  splitPriceDay,
  stockSplitsOf,
  paidDividendId,
} from '@torisetsu/domain/library';
import type { Currency, UsdRate } from '@torisetsu/domain/rates';
import { allRead } from './all-read.ts';
import {
  applyBenefits,
  type BenefitChanges,
  type BenefitRefusal,
  benefitsOf,
  isEmptyingBenefits,
} from './benefits.ts';
import {
  balanceOf,
  balanceSummary,
  expectedDistributionOf,
  type GivenBalance,
  hasAccountNumber,
} from './balances.ts';
import { changed, newCareId } from './care.ts';
import { compact } from './change-items.ts';
import { senOf, shownRate, usdSenFor, yenOfSen } from './rates.ts';
import type { AnyProduct } from './records.ts';
import { tradesOf } from './trades.ts';

// 資産の、銘柄のこと・持ち分・配当 (docs/assets.md の「エージェント」)。値段は `asset-updates.ts` で書く。
// 返す項目は 1 つずつ選ぶ。形と長さは、もう確かめてある

/** 1 度に返す数。上限を超えた記録も読めるので、共有の相手が何百個も入れると、計算が CPU の枠を超える */
const SHOWN = { lots: 40, quotes: 10, dividends: 24, log: 20 } as const;

export const holdsAsset = (product: AnyProduct): boolean => accepts(kindOf(product), 'asset');

const COUNTERS: Partial<Record<string, string>> = {
  'stock-jp': '株',
  'stock-foreign': '株',
  etf: '株',
  fund: '口',
  crypto: '枚',
};
/** 値段と買値と配当が、いくつ分か。「1 株」「10000 口」「1 g」「額面 100 円」「1 枚」 */
export function pricedPer(product: Pick<AnyProduct, 'asset'>): string {
  const { asset } = product;
  if (isGold(asset)) return '1 g';
  if (isBond(asset)) return `額面 ${String(perOf(asset))} 円`;
  // 暗号資産は、記録の `per` に関係なく、1 枚を単位にして見せる
  return `${isCrypto(asset) ? '1' : String(perOf(asset))} ${COUNTERS[asset?.type ?? ''] ?? 'つ'}`;
}

/** 海外株か ETF かを、まだ選んでいないもの。`update_product` で振り分けられる */
export const shownUnsorted = ({ asset }: Pick<AnyProduct, 'asset'>) =>
  isUnsorted(asset) ? { typeUnsorted: true } : {};

/** 記録の値段か買値を、見せる単位にする。どの道具も、値段をそのまま返さない */
export const priceShown = (
  asset: Asset | undefined,
  price: number | undefined,
): number | undefined => (price === undefined ? undefined : shownPrice(asset, price));

/** 数と値段のある、渡されたもの。`null` は「空にする」 */
interface Amounts {
  readonly quantity?: number | undefined;
  readonly price?: number | null | undefined;
  readonly cost?: number | null | undefined;
}
/** 渡された数と値段を、記録の単位にする。その資産には細かすぎるか、大きすぎれば断る */
export function inUnits<T extends Amounts>(
  { asset }: Pick<AnyProduct, 'asset'>,
  given: T,
): T | 'too-fine' {
  const { quantity, price, cost } = given;
  const units = {
    ...(quantity !== undefined && { quantity: storedQuantity(asset, quantity) }),
    ...(typeof price === 'number' && { price: storedPrice(asset, price) }),
    ...(typeof cost === 'number' && { cost: storedPrice(asset, cost) }),
  };
  return Object.values(units).includes(undefined) ? 'too-fine' : { ...given, ...units };
}

/** 債券の決まり。持っている額は入れない */
export function shownBond({ asset }: Pick<AnyProduct, 'asset'>) {
  const bond = bondOf(asset);
  return (
    bond && {
      ...{ ratePercent: percentOfRate(bond.rate), interestMonths: bond.months },
      ...{ maturesOn: bond.maturesOn, retail: bond.retail, floating: bond.floating },
    }
  );
}

export const shownQuote = (product: AnyProduct, today: CalendarDate) => {
  const quote = latestQuote(product, today);
  return quote && { price: shownPrice(product.asset, quote.price), on: quote.on };
};

/** 端数を落とした、% の数 */
const percent = (rate: number | undefined): number | undefined =>
  rate === undefined ? undefined : Number((rate * 100).toFixed(2));

const figuresOf = (product: AnyProduct, today: CalendarDate, rate: UsdRate | undefined) => {
  const price = assetPriceOf(product, today);
  return heldLots(product)
    .slice(0, SHOWN.lots)
    .map((lot) => ({ lot, figures: lotFigures(product, lot, price, rate?.sen) }));
};

/** @param unit いくつを 1 とするか。セントなら 100 */
const shownTotal = (
  { value, cost, gain, unvalued, uncosted, unrated }: AssetTotal,
  unit: number,
) => ({
  ...{ value: per(value, unit), cost: per(cost, unit) },
  ...{ gain: per(gain?.amount, unit), gainPercent: percent(gain?.rate) },
  // 合計に入っていない持ち分があることを、黙っていない
  ...(value !== undefined && unvalued > 0 && { unvalued }),
  ...(cost !== undefined && uncosted > 0 && { uncosted }),
  ...(unrated > 0 && { unrated }),
});
const per = (amount: number | undefined, unit: number): number | undefined =>
  amount === undefined ? undefined : amount / unit;
const inDollars = (cents: number | undefined): number | undefined => per(cents, 100);

/** ドル建ては、ドルの合計のほかに、円にした合計と、使ったレートも返す */
const totalOf = (
  { asset }: AnyProduct,
  lots: ReturnType<typeof figuresOf>,
  rate: UsdRate | undefined,
) => {
  const figures = lots.map((each) => each.figures);
  if (!isDollar(asset)) return { total: shownTotal(assetTotal(figures), 1) };
  return {
    total: shownTotal(dollarTotal(figures), 100),
    ...(rate && {
      totalInYen: {
        ...shownTotal(assetTotal(figures), 1),
        ...{ usdRate: yenOfSen(rate.sen), rateOn: rate.on },
      },
    }),
  };
};

/**
 * 一覧に出す分
 * @param rate ドル建てを円にする、いまのレート。なければ、円の額を返さない
 */
export function assetSummary(product: AnyProduct, today: CalendarDate, rate?: UsdRate) {
  const { asset } = product;
  if (!asset || !holdsAsset(product)) return {};
  if (keepsBalance(asset)) return balanceSummary(product, today, rate);
  const { type, code, highDividend } = asset;
  return {
    asset: {
      ...{ type, ...shownUnsorted(product), code, highDividend },
      ...{ currency: currencyOf(asset), pricedPer: pricedPer(product) },
    },
    quote: shownQuote(product, today),
    ...totalOf(product, figuresOf(product, today, rate), rate),
  };
}

export function assetOf(product: AnyProduct, today: CalendarDate, rate?: UsdRate) {
  const { asset } = product;
  if (!asset || !holdsAsset(product)) return {};
  if (keepsBalance(asset)) {
    return {
      ...balanceOf(product, today, rate),
      ...(isMmf(asset) && {
        expectedDistribution: expectedDistributionOf(product, today),
        dividendLog: shownLog(product),
      }),
    };
  }
  const { type, code, sector, region, purity, highDividend, payoutRatio, profile } = asset;
  const isUsd = isDollar(asset);
  const figures = figuresOf(product, today, rate);
  // 予定がとても多い記録では、持ち分ごとの計算をしない
  const canCount = (product.dividends ?? []).length <= SHOWN.dividends;
  const held = canCount
    ? figures.map((each) => ({
        ...each,
        dividend: lotDividend(product, each.lot, each.figures, today, rate?.sen),
      }))
    : null;
  const paid = held?.flatMap(({ dividend }) => dividend ?? []) ?? [];
  const coming = comingDividends(product, today);
  const yearly = paid.length > 0 ? dividendTotal(paid) : undefined;
  const yearlyYen = yearly && { gross: yearly.gross, net: yearly.net };
  return {
    asset: {
      ...{ type, ...shownUnsorted(product) },
      ...{ code, sector, region, purity, highDividend, payoutRatio },
      ...{ currency: currencyOf(asset), pricedPer: pricedPer(product) },
      ...(isCheapCoin(asset) && { cheapCoin: true }),
      ...shownSettlement(product),
      earningsOn: earningsDayOf(product),
      profile: profile && { text: profile.text, on: profile.on },
      bond: shownBond(product),
    },
    quote: shownQuote(product, today),
    quotes: quotesOf(product, today)
      .reverse()
      .slice(0, SHOWN.quotes)
      .map(({ on, price }) => ({ on, price: shownPrice(asset, price) })),
    lots: figures.map(({ lot, figures: { value, cost, dollars } }) => ({
      ...shownLot(product, lot),
      ...shownPlan(product, lot.start, today),
      ...(dollars
        ? {
            ...{ value: inDollars(dollars.value), paid: inDollars(dollars.cost) },
            ...{ valueInYen: value, paidInYen: cost },
          }
        : { value, paid: cost }),
    })),
    ...shownSplits(product),
    ...tradesOf(
      product,
      figures.map(({ lot }) => lot.start),
    ),
    ...totalOf(product, figures, rate),
    dividends: coming
      .slice(0, SHOWN.dividends)
      .map(({ month, amount, holdUntil }) => ({ month, amount, holdUntil })),
    // 満期までに利子の入らない債券では、返さない
    yearlyDividend:
      canCount && (!isBond(asset) || coming.length > 0) ? yearlyDividend(product) : undefined,
    dividendTotal: yearly && {
      ...(isUsd
        ? { gross: inDollars(paid.reduce((all, { dollars = 0 }) => all + dollars, 0)) }
        : yearlyYen),
      ...{ percentOnCost: percent(yearly.onCost), percentOnValue: percent(yearly.onValue) },
    },
    ...(isUsd && { dividendTotalInYen: yearlyYen }),
    dividendLog: shownLog(product),
    ...benefitsOf(product, held, percent),
  };
}

/** 株式分割と併合。古い順 */
function shownSplits(product: AnyProduct) {
  const splits = stockSplitsOf(product);
  if (splits.length === 0) return {};
  return {
    stockSplits: splits.slice(-MAX_STOCK_SPLITS).map((split) => {
      const changesOn = splitPriceDay(product, split);
      const leftOut = lotsLeftOut(product, split).map(({ id }) => id);
      return {
        ...shownSplit(split),
        // この日からの売買と値段は、分割の後のもの
        ...(changesOn !== split.on && { changesOn }),
        // 分割の前に買ったのに、数がもう分割の後のものだとした持ち分
        ...(leftOut.length > 0 && { excludedLotIds: leftOut.slice(0, SHOWN.lots) }),
      };
    }),
    ...(needsBenefitCheck(product) && { benefitsToCheck: true }),
  };
}
export const shownSplit = ({ id, on, from, to, done = false }: StockSplit) => ({
  ...{ id, on, from, to, applied: done },
});

/** 約定の日と決算日。銘柄の全部の持ち分に効く */
function shownSettlement(product: AnyProduct) {
  if (!hasRounds(product)) return {};
  const paid = distributionOf(product.asset);
  return {
    ...(product.asset?.settlesNextDay && { settlesNextDay: true }),
    ...(paid && { distributionDays: { day: paid.day, months: paid.months } }),
  };
}

/** 積立と再投資。アプリが記録するので、エージェントが売買として足さないように見せる */
function shownPlan(product: AnyProduct, lot: Lot, today: CalendarDate) {
  if (!hasRounds(product)) return {};
  const plan = runningPlanOf(product, lot, today);
  return {
    ...(plan && {
      monthlyPlan: {
        ...{ amount: plan.amount, day: plan.day, from: plan.from, until: plan.until },
      },
    }),
    ...(reinvestOf(lot) && { reinvestsDistributions: true }),
  };
}

/** `quantity` と `cost` は、売買を当てた、いまの数と平均の買値 */
export const shownLot = ({ asset }: Pick<AnyProduct, 'asset'>, lot: HeldLot) => {
  const { id, holder, account, wrapper, quantity, weight, average, boughtOn, shop, split } = lot;
  const shown = {
    quantity: quantity === undefined ? undefined : shownQuantity(asset, quantity),
    cost: priceShown(asset, average),
  };
  return {
    ...{ id, holder, account, ...(!isCrypto(asset) && { wrapper }) },
    ...{ ...shown, weight, boughtOn, shop },
    ...(lot.isTraded
      ? {
          startedWith: {
            quantity: shownQuantity(asset, lot.start.quantity),
            cost: priceShown(asset, lot.start.cost),
            ...shownRate(asset, lot.start),
          },
        }
      : shownRate(asset, lot.start)),
    // 数が合わないことを、黙っていない
    ...(quantity === undefined && { mismatched: true }),
    split: split && {
      ...{ on: split.on, weight: split.weight, quantity: split.quantity },
      ...{ into: split.into, shop: split.shop, fee: split.fee },
    },
  };
};
const shownRecord = ({
  id,
  on,
  amount,
  received,
}: NonNullable<AnyProduct['dividendLog']>[number]) => ({ id, on, amount, received });

const shownLog = (product: AnyProduct) =>
  product.dividendLog && dividendLogOf(product).slice(0, SHOWN.log).map(shownRecord);

/** 渡さなかった項目は変えない。null は「空にする」 */
type Given<T> = T | null | undefined;

/** 新しく足すときは、`retail` と `floating` のほかが、どれもある */
interface BondFacts {
  /** % */
  readonly ratePercent?: number | undefined;
  readonly interestMonths?: readonly number[] | undefined;
  readonly maturesOn?: string | undefined;
  readonly retail?: boolean | undefined;
  readonly floating?: boolean | undefined;
}

type SortedType = ForeignType | 'crypto';

interface AssetFacts {
  /** 分ける前の「海外株・ETF」を、どちらかに振り分けるか、「ほか」を暗号資産にするときだけ */
  readonly type?: SortedType | undefined;
  readonly code?: Given<string>;
  readonly sector?: Given<string>;
  readonly region?: Given<string>;
  readonly purity?: Given<string>;
  /** 現金・預金と MMF だけ。だれのものか */
  readonly holder?: Given<string>;
  /** MMF だけ。年の利回り (%) */
  readonly yieldPercent?: Given<number>;
  /** MMF だけ。いまの残高の分を、円で払った額 */
  readonly paidYen?: Given<number>;
  /** `paidYen` が、いつの残高の分か。直すときだけ渡す */
  readonly paidOn?: string | undefined;
  readonly highDividend?: boolean | undefined;
  /** % */
  readonly payoutRatio?: Given<number>;
  /** 会社のこと。書いた日は、今日になる */
  readonly profile?: Given<string>;
  readonly bond?: BondFacts | undefined;
}

/** 分割する前の、1 本の重さと本数 */
interface SplitToSet {
  readonly on: string;
  readonly weight: number;
  readonly quantity: number;
  /** 受け取った本数。一部を売っていなければ、いまの本数と同じ */
  readonly into?: number | undefined;
  readonly shop?: string | undefined;
  readonly fee?: number | undefined;
}

interface LotChange {
  /** なければ、新しく足す */
  readonly id?: string | undefined;
  readonly holder?: Given<string>;
  readonly account?: Given<string>;
  readonly wrapper?: Given<string>;
  readonly quantity?: number | undefined;
  readonly weight?: number | undefined;
  readonly cost?: Given<number>;
  /** ドル建てだけ。買った日の、1 ドルの円 */
  readonly usdRate?: Given<number>;
  readonly boughtOn?: Given<string>;
  readonly shop?: Given<string>;
  readonly split?: SplitToSet | undefined;
}

interface TradeChange {
  readonly id: string;
  readonly on?: string | undefined;
  readonly quantity?: number | undefined;
  readonly price?: Given<number>;
  readonly cost?: Given<number>;
  readonly usdRate?: Given<number>;
}

/** 配当の予定の 1 回。1 年分をまとめて渡す */
export interface DividendRound {
  readonly amount: number;
  readonly month: number;
  readonly holdUntil?: string | undefined;
}

interface RecordChange {
  readonly id?: string | undefined;
  readonly on?: string | undefined;
  readonly amount?: number | undefined;
  readonly received?: Given<number>;
}

export interface AssetChanges extends BenefitChanges {
  /** 渡した額の通貨。ドル建ての資産に額を渡すときは、必ず付けてもらう */
  readonly currency?: Currency | undefined;
  readonly asset?: AssetFacts | undefined;
  readonly lots?: readonly LotChange[] | undefined;
  /** 直すものだけ。足すのは `record_trade` */
  readonly trades?: readonly TradeChange[] | undefined;
  readonly dividends?: readonly DividendRound[] | undefined;
  readonly dividendLog?: readonly RecordChange[] | undefined;
  readonly removeLotIds?: readonly string[] | undefined;
  readonly removeTradeIds?: readonly string[] | undefined;
  readonly removeDividendLogIds?: readonly string[] | undefined;
  readonly removeStockSplitIds?: readonly string[] | undefined;
  /** 似ていても別のものだと、人に確かめた、持ち分か入った配当か優待の ID */
  readonly notDuplicateOf?: readonly string[] | undefined;
}

export interface AssetToAdd extends Omit<AssetChanges, 'asset' | 'currency'> {
  readonly asset?:
    | (Omit<AssetFacts, 'type'> &
        GivenBalance & {
          readonly type: AssetType;
          /** 値段・買値・配当の通貨。なければ円 */
          readonly currency?: Currency | undefined;
          /** 暗号資産だけ。1 枚の値段が安いので、値段を細かく持つ */
          readonly cheapCoin?: boolean | undefined;
        })
    | undefined;
}

export type AssetRefusal =
  | BenefitRefusal
  | 'unknown-item'
  | 'future-date'
  | 'too-old'
  | 'too-large'
  | 'too-many-lots'
  | CurrencyRefusal
  /** 種類と値の組み合わせが違う */
  | 'invalid-asset'
  /** 数か値段が、その資産では入れられないほど細かいか、大きい */
  | 'too-fine'
  /** 配当の記録があるので、暗号資産にできない */
  | 'dividends-on-crypto'
  /** 現金・預金か MMF に、残高のほかのことをしようとした */
  | 'only-balance'
  /** MMF の残高がないか 0 なのに、払った額を渡した */
  | 'paid-without-balance'
  /** 払った額の日が、いちばん新しい残高の日と違う */
  | 'paid-other-day'
  /** 現金・預金か MMF の名前・呼び名・メモに、口座番号らしい数字がある */
  | 'account-number'
  /** 振り分けのほかで、種類を変えようとした */
  | 'fixed-type'
  /** 株主優待があるので、ETF にできない */
  | 'benefits-on-etf'
  /** 同じ持ち分かもしれないものが、もうある */
  | 'same-lot'
  /** 同じ月の、入った配当の記録がもうある */
  | 'same-dividend'
  /** 売買のある持ち分の、いまの数か平均の買値を、じかに直そうとした */
  | 'traded-lot'
  /** 売買のある持ち分の、1 本の重さ */
  | 'traded-weight'
  /** 買った日が、売買より後になる */
  | 'traded-before'
  /** 持っている数より多く売ることになる */
  | 'not-enough'
  /** 決算日なのに、分配金の額がない */
  | 'needs-distribution'
  /** 積立の額で 1 口も買えない値段 */
  | 'no-units'
  /** それより前の日の値段が、まだ入っていない */
  | 'earlier-date-first'
  | 'before-start'
  | 'in-folded'
  | 'split-later'
  | 'adjusted-later'
  | 'split-lot'
  | 'other-weight'
  | StockSplitRefusal;

export type StockSplitRefusal =
  /** 種類か、比率か、当てる持ち分が、株式分割の決まりに合わない */
  | 'invalid-split'
  | 'unknown-split-lot'
  | 'split-exists'
  | 'split-too-close'
  | 'too-many-splits'
  | 'far-split-count'
  | 'split-not-enough'
  | 'split-in-folded';

const SPLIT_PROBLEMS = {
  ...{ invalid: 'invalid-split', changed: 'unknown-split-lot', exists: 'split-exists' },
  ...{ 'too-close': 'split-too-close', 'too-many': 'too-many-splits' },
  ...{ 'far-count': 'far-split-count', 'not-enough': 'split-not-enough' },
  ...{ 'in-folded': 'split-in-folded', 'too-large': 'too-large' },
} as const satisfies Record<StockSplitProblem, AssetRefusal>;

export const splitProblemOr = (result: Product | StockSplitProblem): Product | AssetRefusal =>
  typeof result === 'string' ? SPLIT_PROBLEMS[result] : result;

/** 渡した額の通貨が、資産の通貨と違うか、ドル建てなのに通貨を付けていない */
export type CurrencyRefusal = 'wrong-currency-usd' | 'wrong-currency-jpy';

/**
 * 円に直した値段をドル建てに入れる間違いは、桁を比べても防げないので、額の通貨を言ってもらう
 * @param hasAmounts 通貨で読む額を渡しているか
 */
export function currencyProblem(
  { asset }: Pick<Product, 'asset'>,
  currency: Currency | undefined,
  hasAmounts: boolean,
): CurrencyRefusal | undefined {
  if (!isDollar(asset)) return currency === 'usd' ? 'wrong-currency-jpy' : undefined;
  return currency === 'jpy' || (hasAmounts && currency === undefined)
    ? 'wrong-currency-usd'
    : undefined;
}

/** 資産の通貨で読む額を、1 つでも渡しているか。空にするだけなら、通貨は要らない。株主優待は、いつも円 */
export const hasAmounts = ({
  lots = [],
  trades = [],
  dividends = [],
  dividendLog = [],
}: Pick<AssetChanges, 'lots' | 'trades' | 'dividends' | 'dividendLog'>): boolean =>
  [
    ...[...lots, ...trades].map(({ cost, usdRate }) => cost ?? usdRate),
    ...trades.map(({ price }) => price),
    ...dividends.map(({ amount }) => amount),
    ...dividendLog.map(({ amount, received }) => amount ?? received),
  ].some((amount) => typeof amount === 'number');

type Problem = AssetProblem | DividendProblem | TradeProblem | RoundProblem;

const PROBLEMS = {
  invalid: 'invalid-asset',
  changed: 'unknown-item',
  'too-many': 'too-many-lots',
  'too-old': 'too-old',
  'too-large': 'too-large',
  'traded-weight': 'traded-weight',
  'traded-before': 'traded-before',
  'not-enough': 'not-enough',
  'before-start': 'before-start',
  'in-folded': 'in-folded',
  'split-later': 'split-later',
  'adjusted-later': 'adjusted-later',
  'split-lot': 'split-lot',
  'other-weight': 'other-weight',
  'needs-distribution': 'needs-distribution',
  'no-units': 'no-units',
  'earlier-first': 'earlier-date-first',
} as const satisfies Record<Problem, AssetRefusal>;

export const assetProblemOr = (result: Product | Problem): Product | AssetRefusal =>
  typeof result === 'string' ? PROBLEMS[result] : result;

/** 資産だけの引数を、1 つでも渡しているか */
export const touchesAsset = (change: AssetChanges): boolean =>
  [
    ...[change.asset, change.lots, change.trades, change.dividends, change.dividendLog],
    ...[change.currency, change.benefits, change.removeLotIds, change.removeTradeIds],
    ...[change.removeDividendLogIds, change.removeBenefitIds, change.removeStockSplitIds],
  ].some((value) => value !== undefined);

/** 空にするか、消す。もう空かどうかは見ない。配当の予定が減ることは、`losesDividends` で見る */
export const isEmptyingAsset = (change: AssetChanges): boolean =>
  isEmptyingFacts(change) || isEmptyingBenefits(change);

const isEmptyingFacts = ({
  asset = {},
  lots = [],
  trades = [],
  dividendLog = [],
  removeLotIds = [],
  removeTradeIds = [],
  removeDividendLogIds = [],
  removeStockSplitIds = [],
}: AssetChanges): boolean =>
  [removeLotIds, removeTradeIds, removeDividendLogIds, removeStockSplitIds].some(
    (ids) => ids.length > 0,
  ) ||
  [asset, ...lots, ...trades, ...dividendLog].some((change) =>
    Object.values(change).includes(null),
  );

/** 新しい記録に、銘柄のことと持ち分を入れる */
export function withNewAsset(
  product: Product,
  { asset, ...changes }: AssetToAdd,
  today: CalendarDate,
  at: number,
  usdSenOn: UsdSenOn = NO_RATES,
): Product | AssetRefusal {
  if (!asset) return 'invalid-asset';
  // 残りの `facts` と `changes` は、`applyAsset` が取り出す
  const { type, currency, cheapCoin, bond: given, balance, balanceOn, ...facts } = asset;
  const bond = bondInput(given, undefined);
  if (isBond({ type }) !== (bond !== undefined)) return 'invalid-asset';
  if (cheapCoin && !isCrypto({ type })) return 'invalid-asset';
  const { name, nickname, note, links = [] } = product;
  const texts = [name, nickname, note, ...links.map((link) => link.name)];
  if (hasAccountNumber({ type }, texts)) return 'account-number';
  const typed = assetProblemOr(withAsset(product, { type, currency, cheapCoin, bond }, at));
  if (typeof typed === 'string') return typed;
  const entered = withFirstBalance(typed, { balance, balanceOn }, today, at);
  return typeof entered === 'string'
    ? entered
    : applyAsset(entered, { asset: facts, ...changes }, today, at, usdSenOn);
}

function withFirstBalance(
  product: Product,
  { balance: amount, balanceOn }: GivenBalance,
  today: CalendarDate,
  at: number,
): Product | AssetRefusal {
  if (amount === undefined || balanceOn === undefined) return product;
  if (balanceOn > today) return 'future-date';
  return assetProblemOr(setBalance(product, { on: balanceOn as CalendarDate, amount }, at));
}

/**
 * 消す・銘柄のこと・持ち分・売買・配当の予定・入った配当・株主優待の順に重ねる。人が確かめたことにはしないので、印は変えない
 * @param at 配当の予定を確かめた時刻にする
 * @param usdSenOn ドル建ての、買ったか売った日のレートを引く
 */
export function applyAsset(
  product: Product,
  change: AssetChanges,
  today: CalendarDate,
  at: number,
  usdSenOn: UsdSenOn = NO_RATES,
): Product | AssetRefusal {
  const { agent } = product;
  // 通貨は、先に `currencyProblem` が確かめてある。優待は、`applyBenefits` が取り出す
  const own: Omit<AssetChanges, 'currency' | keyof BenefitChanges> = change;
  const { asset, lots = [], trades = [], dividends, dividendLog = [], ...others } = own;
  const { notDuplicateOf = [], ...removals } = others;
  const { removeLotIds = [], removeTradeIds = [], removeDividendLogIds = [], ...left } = removals;
  const { removeStockSplitIds = [], ...rest } = left;
  allRead(rest);
  let after = product;
  for (const id of removeLotIds) after = removeLot(after, id, at);
  for (const id of removeDividendLogIds) after = removeDividendRecord(after, id, at);

  const known = { product: after, allowed: new Set(notDuplicateOf), matched: new Set<string>() };
  const steps: ((now: Product) => Product | AssetRefusal)[] = [
    // もうないものは、送り直しなので、断らない
    ...removeStockSplitIds.map(
      (id) => (now: Product) =>
        now.stockSplits?.some((split) => split.id === id)
          ? splitProblemOr(removeStockSplit(now, id, { now: at }))
          : now,
    ),
    ...removeTradeIds.map(
      (id) => (now: Product) =>
        now.trades?.some((trade) => trade.id === id)
          ? assetProblemOr(removeTrade(now, id, at))
          : now,
    ),
    (now) => changedFacts(now, asset, today, at),
    // 足すものは、直した後の中身と比べる
    ...lots.filter(isEdit).map((lot) => (now: Product) => editedLot(now, lot, usdSenOn, today, at)),
    ...lots
      .filter((lot) => !isEdit(lot))
      .map((lot) => (now: Product) => addedLot(now, lot, { ...known, usdSenOn }, today, at)),
    ...trades.map((trade) => (now: Product) => editedTrade(now, trade, usdSenOn, today, at)),
    (now) => (dividends ? withDividends(now, dividends, at) : now),
    ...dividendLog.filter(isEdit).map((record) => (now: Product) => {
      return editedRecord(now, record, today, at);
    }),
    ...dividendLog
      .filter((record) => !isEdit(record))
      .map((record) => (now: Product) => addedRecord(now, record, known, today, at)),
    (now) => applyBenefits(now, change, known.allowed, at),
  ];
  for (const step of steps) {
    const next = step(after);
    if (typeof next === 'string') return next;
    after = next;
  }
  if (after === product) return product;
  return agent ? { ...after, agent } : after;
}

const isEdit = <T extends { readonly id?: string | undefined }>(
  change: T,
): change is T & { readonly id: string } => change.id !== undefined;

/** 渡さなかった項目は、前のまま。足りなければ undefined */
function bondInput(
  given: BondFacts | undefined,
  before: BondInput | undefined,
): BondInput | undefined {
  if (!given) return before;
  const { ratePercent, interestMonths, maturesOn: givenEnd, retail, floating, ...rest } = given;
  allRead(rest);
  const rate = ratePercent === undefined ? before?.rate : rateOfPercent(ratePercent);
  const months = interestMonths ?? before?.months;
  const maturesOn = (givenEnd as CalendarDate | undefined) ?? before?.maturesOn;
  if (rate === undefined || !months || !maturesOn) return undefined;
  return {
    ...{ rate, months, maturesOn, notice: before?.notice },
    retail: retail ?? before?.retail,
    floating: floating ?? before?.floating,
  };
}

/** 振り分けは 1 度だけ。もうその種類なら、送り直しなので、断らない */
function sortedType(
  product: Product,
  given: SortedType | undefined,
  at: number,
): Product | AssetRefusal {
  const { asset } = product;
  if (given === undefined) return product;
  if (given === 'crypto') {
    if (asset?.type !== 'other') return isCrypto(asset) ? product : 'fixed-type';
    const isSet = asset.payoutRatio !== undefined || asset.highDividend !== undefined;
    if (isSet || !canChangeType(product, given)) return 'dividends-on-crypto';
    return assetProblemOr(sortCrypto(product, at));
  }
  if (!isUnsorted(asset)) return asset?.type === given ? product : 'fixed-type';
  if (!canChangeType(product, given)) return 'benefits-on-etf';
  return assetProblemOr(sortForeign(product, given, at));
}

function changedFacts(
  before: Product,
  given: AssetFacts | undefined,
  today: CalendarDate,
  at: number,
): Product | AssetRefusal {
  const { type: sortsTo, ...facts } = given ?? {};
  const product = sortedType(before, sortsTo, at);
  if (typeof product === 'string') return product;
  if (Object.values(facts).every((value) => value === undefined)) return product;
  const { asset } = product;
  const { bond, highDividend, payoutRatio, profile, ...names } = facts;
  if (!asset || (bond && !isBond(asset))) return 'invalid-asset';
  const { type } = asset;
  const { code, sector, region, purity, holder, yieldPercent, paidYen, paidOn, ...rest } = names;
  allRead(rest);
  const texts = {
    code: changed(code, asset.code),
    sector: changed(sector, asset.sector),
    region: changed(region, asset.region),
    purity: changed(purity, asset.purity),
    holder: changed(holder, asset.holder),
    ...(bond && { bond: bondInput(bond, bondOf(asset)) }),
  };
  let after = assetProblemOr(withAsset(product, { type, ...texts }, at));
  if (typeof after === 'string') return after;
  // 入出金の前か後の額を、黙って、いまの残高に結び付けない
  if (isMmf(asset) && paidOn !== undefined) {
    const last = latestBalance(after, today);
    if (last && last.on !== paidOn) return 'paid-other-day';
  }
  if (yieldPercent !== undefined || paidYen !== undefined) {
    const yieldRate = typeof yieldPercent === 'number' ? rateOfPercent(yieldPercent) : yieldPercent;
    const entered = withMmf(after, { yieldRate, paidYen }, today, at);
    if (entered === 'no-balance') return 'paid-without-balance';
    after = assetProblemOr(entered);
    if (typeof after === 'string') return after;
  }
  if (highDividend !== undefined) {
    after = assetProblemOr(withHighDividend(after, highDividend, at));
    if (typeof after === 'string') return after;
  }
  after = withPayoutRatio(after, payoutRatio);
  if (typeof after === 'string') return after;
  return profile === undefined ? after : withProfileText(after, profile, today, at);
}

export function withPayoutRatio(product: Product, given: Given<number>): Product | 'invalid-asset' {
  const { asset } = product;
  if (given === undefined) return product;
  if (!asset || (given !== null && (!plansDividends(product) || !isPayoutRatio(given)))) {
    return 'invalid-asset';
  }
  return {
    ...product,
    asset: compact({ ...asset, payoutRatio: given ?? undefined }) as typeof asset,
  };
}

/** 同じ文でも、書いた日は今日になる */
export function withProfileText(
  product: Product,
  given: string | null,
  today: CalendarDate,
  at: number,
): Product | AssetRefusal {
  const text = sameToAgent(given, product.asset?.profile?.text) ?? '';
  return assetProblemOr(withProfile(product, { text, on: today }, at));
}

const isAhead = (
  given: string | null | undefined,
  today: CalendarDate,
  current?: string,
): boolean => typeof given === 'string' && given > today && given !== current;

/** 日付から、その日の 1 ドルの銭を引く。分からなければ undefined */
export type UsdSenOn = (on: string | undefined) => number | undefined;
const NO_RATES: UsdSenOn = () => undefined;

/** 直した後の、持ち分の項目 */
function lotInput(
  change: Omit<LotChange, 'id' | 'split'>,
  usdSenOn: UsdSenOn,
  found?: Lot,
): Omit<LotInput, 'split'> {
  const { holder, account, wrapper, quantity, weight, shop, ...amounts } = change;
  const { cost: paid, usdRate, boughtOn: givenOn, ...rest } = amounts;
  allRead(rest);
  const cost = changed(paid, found?.cost);
  const boughtOn = changed(givenOn, found?.boughtOn) as CalendarDate | undefined;
  const before = found && { cost: found.cost, usdSen: found.usdSen, on: found.boughtOn };
  return {
    id: found?.id ?? newCareId(),
    quantity: quantity ?? found?.quantity ?? 0,
    holder: changed(holder, found?.holder),
    account: changed(account, found?.account),
    wrapper: changed<string | undefined>(wrapper, found?.wrapper),
    weight: weight ?? found?.weight,
    ...{ cost, usdSen: usdSenFor({ usdRate }, { cost, on: boughtOn }, before, usdSenOn), boughtOn },
    shop: changed(shop, found?.shop),
  };
}

function splitInput({ on, weight, quantity, into, shop, fee, ...rest }: SplitToSet) {
  allRead(rest);
  return { on: on as CalendarDate, weight, quantity, into, shop, fee };
}

/** 渡さなかった項目は変えない */
function editedTrade(
  product: Product,
  given: TradeChange,
  usdSenOn: UsdSenOn,
  today: CalendarDate,
  at: number,
): Product | AssetRefusal {
  const found = product.trades?.find(({ id }) => id === given.id);
  if (!found) return 'unknown-item';
  const change = inUnits(product, given);
  if (typeof change === 'string') return change;
  const own: Omit<TradeChange, 'id'> = change;
  const { on: changedOn, quantity, price: tradedAt, cost: average, usdRate, ...rest } = own;
  allRead(rest);
  const { id, lotId, kind } = found;
  if (!isTradeKind(kind)) return 'invalid-asset';
  if (isAhead(changedOn, today, found.on)) return 'future-date';
  const on = (changedOn ?? found.on) as CalendarDate;
  const price = changed(tradedAt, found.price);
  const cost = changed(average, found.cost);
  const before = { cost: found.price ?? found.cost, usdSen: found.usdSen, on: found.on };
  const input = {
    ...{ id, lotId, kind, on, price, cost, from: found.from },
    quantity: quantity ?? found.quantity,
    usdSen:
      // 合わせた日のレートでなく、平均の買値と組の平均なので、日付からは入れない
      kind === 'adjust' && usdRate === undefined
        ? cost === undefined
          ? undefined
          : found.usdSen
        : usdSenFor({ usdRate }, { cost: price ?? cost, on }, before, usdSenOn),
  };
  return assetProblemOr(replaceTrade(product, input, at));
}

/**
 * 売買のある持ち分に見せる数と買値は、計算したもの。そのまま返されたら、始まりのものに読み替え、違う値なら断る
 * @param isSplitting まだ分割していないバーの、精錬分割か。数は、受け取った本数
 */
function withStart(
  product: Product,
  found: Lot,
  change: LotChange,
  isSplitting: boolean,
): LotChange | 'traded-lot' {
  if (!isTraded(product, found.id)) return change;
  const { quantity, average } = heldLot(product, found);
  const isSame =
    (isSplitting || change.quantity === undefined || change.quantity === quantity) &&
    (change.cost === undefined || change.cost === average);
  if (!isSame) return 'traded-lot';
  return { ...change, cost: undefined, ...(!isSplitting && { quantity: undefined }) };
}

function editedLot(
  product: Product,
  given: LotChange & { readonly id: string },
  usdSenOn: UsdSenOn,
  today: CalendarDate,
  at: number,
): Product | AssetRefusal {
  const found = product.lots?.find(({ id }) => id === given.id);
  if (!found) return 'unknown-item';
  const { split } = given;
  const entered = inUnits(product, given);
  if (typeof entered === 'string') return entered;
  const change = withStart(product, found, entered, split !== undefined && !found.split);
  if (typeof change === 'string') return change;
  if (isAhead(change.boughtOn, today, found.boughtOn) || isAhead(split?.on, today)) {
    return 'future-date';
  }
  const input = lotInput(change, usdSenOn, found);
  if (!split || found.split) {
    const divided = split && {
      ...found.split,
      ...compact(splitInput({ ...split, shop: sameToAgent(split.shop, found.split?.shop) })),
    };
    return assetProblemOr(
      replaceLot(product, { ...input, split: divided as LotInput['split'] }, at),
    );
  }
  // まだ分割していないバーの、精錬分割。渡された重さと本数は、受け取ったほう
  const { weight, quantity } = change;
  if (weight === undefined || quantity === undefined || split.weight !== found.weight) {
    return 'invalid-asset';
  }
  const before = { ...input, weight: found.weight, quantity: found.quantity };
  const bars = assetProblemOr(replaceLot(product, before, at));
  return typeof bars === 'string'
    ? bars
    : withSplit(bars, found.id, { weight, quantity, split }, at);
}

/** 分割して、受け取ったうちの一部を売っていれば、残りの本数にする */
function withSplit(
  product: Product,
  id: string,
  {
    weight,
    quantity,
    split,
  }: { readonly weight: number; readonly quantity: number; readonly split: SplitToSet },
  at: number,
): Product | AssetRefusal {
  const { on, quantity: count, into = quantity, shop, fee } = splitInput(split);
  const before = product.lots ?? [];
  const divided = splitLot(product, { id, count, weight, into, on, shop, fee }, at);
  if (typeof divided === 'string' || into === quantity) return assetProblemOr(divided);
  // 一部の本数だけを分けたときは、受け取った分が新しい持ち分になる
  const received =
    divided.lots?.find((lot) => !before.some((other) => other.id === lot.id)) ??
    divided.lots?.find((lot) => lot.id === id);
  if (!received) return 'unknown-item';
  return assetProblemOr(replaceLot(divided, { ...received, quantity, split: undefined }, at));
}

/** 1 度の呼び出しで足すものどうしは比べない。比べるのは、前からあるものだけ */
interface Known {
  readonly product: Product;
  readonly allowed: ReadonlySet<string>;
  /** 送り直しとみなしたもの。1 度に同じものを 2 つ渡されたら、2 つにする */
  readonly matched: Set<string>;
  readonly usdSenOn: UsdSenOn;
}

function addedLot(
  product: Product,
  given: LotChange,
  { product: before, allowed, matched, usdSenOn }: Known,
  today: CalendarDate,
  at: number,
): Product | AssetRefusal {
  const change = inUnits(product, given);
  if (typeof change === 'string') return change;
  const { split, weight, quantity } = change;
  if (isAhead(change.boughtOn, today) || isAhead(split?.on, today)) return 'future-date';
  const input = lotInput(change, usdSenOn);
  // 渡されなかったレートは、後から新しい日のものが取れると、送り直しで変わる
  const hasSameRate = (lot: Lot) =>
    typeof change.usdRate !== 'number' || senOf(change.usdRate) === lot.usdSen;
  const isKnown = ({ id }: Lot) => before.lots?.some((lot) => lot.id === id) ?? false;
  const known = (product.lots ?? []).filter(isKnown);
  const same = known.find(
    (lot) => !matched.has(lot.id) && hasSameRate(lot) && isResent(input, split, lot),
  );
  if (same) {
    matched.add(same.id);
    return product;
  }
  // 売買があれば、始まりの数でも、いまの数でも比べる
  const isAlike = (lot: Lot) => {
    const { quantity: held, average } = heldLot(before, lot);
    return (
      maybeSameLot(input, lot) ||
      (held !== undefined && maybeSameLot(input, { ...lot, quantity: held, cost: average }))
    );
  };
  if (known.some((lot) => !allowed.has(lot.id) && isAlike(lot))) return 'same-lot';
  if (!split) return assetProblemOr(addLot(product, input, at));
  if (weight === undefined || quantity === undefined) return 'invalid-asset';
  // 分割する前のバーとして足してから、全部を分割する。買った日・買値・店が、前のものとして残る
  const bars = { ...input, weight: split.weight, quantity: split.quantity };
  const entered = assetProblemOr(addLot(product, bars, at));
  return typeof entered === 'string'
    ? entered
    : withSplit(entered, input.id, { weight, quantity, split }, at);
}

const LOT_TEXTS = ['holder', 'account', 'shop'] as const;
const LOT_VALUES = ['wrapper', 'quantity', 'weight', 'cost', 'boughtOn'] as const;
const SPLIT_VALUES = ['on', 'weight', 'quantity', 'fee'] as const;

/** 応答が届かずに送り直されたもの。どの項目も同じ */
const isResent = (
  input: Omit<LotInput, 'split'>,
  split: SplitToSet | undefined,
  lot: Lot,
): boolean =>
  LOT_VALUES.every((name) => input[name] === lot[name]) &&
  LOT_TEXTS.every((name) => sameToAgent(input[name], lot[name]) === lot[name]) &&
  (split === undefined) === (lot.split === undefined) &&
  SPLIT_VALUES.every((name) => split?.[name] === lot.split?.[name]) &&
  sameToAgent(split?.shop, lot.split?.shop) === lot.split?.shop;

/**
 * 同じ持ち分を、直すつもりで足そうとしているかもしれないか。次のどちらか
 * - 持ち主・口座・区分が同じか、どちらかが入っていなくて、買った日か、数と重さと買値が同じ
 * - 持ち主か口座が違っても、買った日・数・重さ・買値が、どれも入っていて同じ
 */
function maybeSameLot(
  input: Omit<LotInput, 'split'>,
  lot: Omit<Lot, 'cost'> & { readonly cost?: number | undefined },
): boolean {
  const isAlike = <T>(a: T | undefined, b: T | undefined) =>
    a === undefined || b === undefined || a === b;
  const isPlace = (name: 'holder' | 'account') =>
    input[name] === undefined || lot[name] === undefined || isSameHolder(input[name], lot[name]);
  const isAmount = (['quantity', 'weight', 'cost'] as const).every(
    (name) => input[name] === lot[name],
  );
  return isPlace('holder') && isPlace('account') && isAlike(input.wrapper, lot.wrapper)
    ? isAlike(input.boughtOn, lot.boughtOn) || isAmount
    : isAmount &&
        input.cost !== undefined &&
        input.boughtOn !== undefined &&
        input.boughtOn === lot.boughtOn;
}

/** 渡された 1 年分に、いまある予定を割り当てる。月と額、月、残りの順に合うものを使う */
function matchedRounds(before: readonly Dividend[], rounds: readonly DividendRound[]) {
  const left = [...before];
  const found: (Dividend | undefined)[] = rounds.map(() => undefined);
  const passes: ((round: DividendRound, dividend: Dividend) => boolean)[] = [
    (round, { month, amount }) => month === round.month && amount === round.amount,
    (round, { month }) => month === round.month,
    () => true,
  ];
  for (const isMatch of passes) {
    rounds.forEach((round, index) => {
      if (found[index]) return;
      const at = left.findIndex((dividend) => isMatch(round, dividend));
      if (at >= 0) [found[index]] = left.splice(at, 1);
    });
  }
  return { left, found };
}

/**
 * 予定を入れ替えると、なくなるものがあるか。回が減るか、月を替えた回の「いつまで持つか」がなくなる。
 * 月が違えば、前の「いつまで持つか」は当てはまらないので、引き継がない
 */
export function losesDividends(
  { dividends: before = [] }: Pick<Product, 'dividends'>,
  rounds: readonly DividendRound[] | undefined,
): boolean {
  if (!rounds) return false;
  const { left, found } = matchedRounds(before, rounds);
  return (
    left.length > 0 ||
    rounds.some(({ month, holdUntil }, index) => {
      const dividend = found[index];
      return (
        dividend?.holdUntil !== undefined && dividend.month !== month && holdUntil === undefined
      );
    })
  );
}

/** 確かめ直したばかりのものは、書かない。送り直しで、書く回数と、共有の相手への知らせを増やさないため */
const JUST_CHECKED = 60 * 60 * 1000;
export const isJustChecked = (checkedAt: number | undefined, at: number): boolean =>
  checkedAt !== undefined && Math.abs(at - checkedAt) < JUST_CHECKED;

/** 1 年分の予定を入れ替える。1 つもなければ、配当がないと確かめたことにする */
export function withDividends(
  product: Product,
  rounds: readonly DividendRound[],
  at: number,
): Product | AssetRefusal {
  const { asset, dividends: before = [] } = product;
  const { found } = matchedRounds(before, rounds);
  const dividends = rounds.map(({ amount, month, holdUntil, ...rest }, index) => {
    allRead(rest);
    const dividend = found[index];
    const kept = dividend?.month === month ? dividend.holdUntil : undefined;
    return {
      ...{ id: dividend?.id, amount, month },
      holdUntil: holdUntil ?? kept,
      notice: dividend?.notice,
    };
  });
  const after = setDividends(product, { dividends, payoutRatio: asset?.payoutRatio }, at);
  if (typeof after === 'string') return PROBLEMS[after];
  const facts = (list: readonly Dividend[] = []) => list.map((each) => ({ ...each, checkedAt: 0 }));
  const checked =
    before.length > 0 ? before.map(({ checkedAt }) => checkedAt) : [asset?.dividendsCheckedAt];
  return isEqual(facts(before), facts(after.dividends)) &&
    checked.every((each) => isJustChecked(each, at)) &&
    // もらえる日の夜に確かめて、日付が変わってすぐ確かめ直したときも、時刻を進める
    !before.some((each) => isPastHold(each, dateInJapan(at)))
    ? product
    : after;
}

/** 入った日と、1 株あたりの額 */
export interface PaidDividend {
  readonly on: string;
  readonly amount: number;
}

/**
 * 入った配当を足す。決まりは `update_product` の `dividendLog` と同じ。同じ日と額の記録があれば、送り直しとみなす。
 * 人が手取りを足していても、増やさない
 */
export function withPaidDividends(
  product: Product,
  paid: readonly PaidDividend[],
  today: CalendarDate,
  at: number,
): Product | AssetRefusal {
  const known = { product, allowed: new Set<string>(), matched: new Set<string>() };
  let after = product;
  for (const { on, amount, ...rest } of paid) {
    allRead(rest);
    if (product.dividendLog?.some((record) => record.on === on && record.amount === amount)) {
      continue;
    }
    const id = paidDividendId({ on: on as CalendarDate, amount });
    // その ID のものを人が直していたら、乱数にして、確かめてもらう
    const isTaken = after.dividendLog?.some((record) => record.id === id) ?? false;
    const next = addedRecord(after, { on, amount }, known, today, at, isTaken ? undefined : id);
    if (typeof next === 'string') return next;
    after = next;
  }
  return after;
}

function editedRecord(
  product: Product,
  change: RecordChange & { readonly id: string },
  today: CalendarDate,
  at: number,
): Product | AssetRefusal {
  const { id: recordId, on, amount, received, ...rest } = change;
  allRead(rest);
  const found = product.dividendLog?.find(({ id }) => id === recordId);
  if (!found) return 'unknown-item';
  if (isAhead(on, today, found.on)) return 'future-date';
  const input = {
    id: found.id,
    on: (on ?? found.on) as CalendarDate,
    amount: amount ?? found.amount,
    received: changed(received, found.received),
  };
  return assetProblemOr(replaceDividendRecord(product, input, at));
}

function addedRecord(
  product: Product,
  { on, amount = 0, received, ...rest }: Omit<RecordChange, 'id'>,
  { product: before, allowed, matched }: Omit<Known, 'usdSenOn'>,
  today: CalendarDate,
  at: number,
  id = newCareId(),
): Product | AssetRefusal {
  allRead(rest);
  const day = (on ?? today) as CalendarDate;
  if (day > today) return 'future-date';
  const isKnown = (id: string) => before.dividendLog?.some((record) => record.id === id) ?? false;
  const known = (product.dividendLog ?? []).filter(({ id }) => isKnown(id));
  const same = known.find(
    (record) =>
      !matched.has(record.id) &&
      record.on === day &&
      record.amount === amount &&
      record.received === (received ?? undefined),
  );
  if (same) {
    matched.add(same.id);
    return product;
  }
  const isSameMonth = known.some(
    (record) => !allowed.has(record.id) && record.on.slice(0, 7) === day.slice(0, 7),
  );
  if (isSameMonth) return 'same-dividend';
  const input = { id, on: day, amount, received: received ?? undefined };
  return assetProblemOr(addDividendRecord(product, input, at));
}
