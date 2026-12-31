import { isUsdSen } from '../currency/index.ts';
import type { CalendarDate } from './calendar-date.ts';
import {
  type Asset,
  type Lot,
  MAX_BAR_WEIGHT,
  MAX_HOLDING,
  MAX_PRICE,
  type NewerProduct,
  type Product,
  type Quote,
} from './product.ts';
import { oneLine } from './links.ts';
import { nameKey } from './similar.ts';
import { enteredQuotes, type Ratio, ratiosToDay, ratiosToHeld } from './stock-split.ts';

// 資産の種類・値段・数の決まりと、額の合計 (docs/assets.md)。1 つの持ち分のいまの数と額は `holding.ts`、記録に
// 足す・直すのは `asset-record.ts`

type AnyProduct = Product | NewerProduct;

export const ASSET_TYPES = [
  'stock-jp',
  'stock-foreign',
  'etf',
  'fund',
  'bond',
  'gold',
  'crypto',
  'mmf',
  'cash',
  'other',
] as const;
export type AssetType = (typeof ASSET_TYPES)[number];
export const ASSET_TYPE_NAMES: Readonly<Record<AssetType, string>> = {
  'stock-jp': '日本株',
  'stock-foreign': '海外株',
  etf: 'ETF',
  fund: '投資信託',
  bond: '債券',
  gold: '金',
  crypto: '暗号資産',
  mmf: 'MMF',
  cash: '現金・預金',
  other: 'ほか',
};
export const isKnownAssetType = (type: string): type is AssetType =>
  ASSET_TYPES.some((known) => known === type);

/** 分ける前の画面で入れたので、海外株か ETF かが、まだ分からない */
export const isUnsorted = (asset: Pick<Asset, 'type' | 'typeChosen'> | undefined): boolean =>
  asset?.type === 'stock-foreign' && asset.typeChosen !== true;
/** 種類の名前。分け直していないものは、前のまま「海外株・ETF」と出す */
export const UNSORTED_NAME = '海外株・ETF';
export const assetTypeName = (asset: Pick<Asset, 'type' | 'typeChosen'>): string =>
  isUnsorted(asset)
    ? UNSORTED_NAME
    : isKnownAssetType(asset.type)
      ? ASSET_TYPE_NAMES[asset.type]
      : oneLine(asset.type);

/** 口座の区分 */
export const WRAPPERS = [
  'nisa-growth',
  'nisa-tsumitate',
  'specific',
  'general',
  'ideco',
  'nisa-old',
] as const;
export type Wrapper = (typeof WRAPPERS)[number];
export const WRAPPER_NAMES: Readonly<Record<Wrapper, string>> = {
  'nisa-growth': 'NISA 成長投資枠',
  'nisa-tsumitate': 'NISA つみたて投資枠',
  specific: '特定口座',
  general: '一般口座',
  ideco: 'iDeCo',
  'nisa-old': '旧 NISA',
};
export const isKnownWrapper = (wrapper: string): wrapper is Wrapper =>
  WRAPPERS.some((known) => known === wrapper);
/** 債券は、NISA と iDeCo では買えない */
const BOND_WRAPPERS: readonly Wrapper[] = ['specific', 'general'];
/** 選べる口座の区分。金と暗号資産と、残高で持つものにはない */
export const wrappersFor = (asset: Pick<Asset, 'type'> | undefined): readonly Wrapper[] =>
  isGold(asset) || isCrypto(asset) || keepsBalance(asset)
    ? []
    : isBond(asset)
      ? BOND_WRAPPERS
      : WRAPPERS;

export const isGold = (asset: Pick<Asset, 'type'> | undefined): boolean => asset?.type === 'gold';
export const isBond = (asset: Pick<Asset, 'type'> | undefined): boolean => asset?.type === 'bond';
/** 暗号資産。数と値段は、`coin.ts` を通して、1 枚を単位にして見せる */
export const isCrypto = (asset: Pick<Asset, 'type'> | undefined): boolean =>
  asset?.type === 'crypto';
/** 現金・預金。持ち分も値段も持たず、残高だけを持つ (`balance.ts`) */
export const isCash = (asset: Pick<Asset, 'type'> | undefined): boolean => asset?.type === 'cash';
/** MMF。残高と、分配金の記録を持つ (`mmf.ts`) */
export const isMmf = (asset: Pick<Asset, 'type'> | undefined): boolean => asset?.type === 'mmf';
/** 持ち分も値段も持たず、口座ごとの残高だけで額を決める種類か */
export const keepsBalance = (asset: Pick<Asset, 'type'> | undefined): boolean =>
  isCash(asset) || isMmf(asset);
/** 株主優待があるのは、株だけ。ETF にはない */
export const isStock = (asset: Pick<Asset, 'type'> | undefined): boolean =>
  asset?.type === 'stock-jp' || asset?.type === 'stock-foreign';
/** 個人向け国債。値段は動かず、評価額はいつも額面のまま */
export const isAtPar = (asset: Pick<Asset, 'type' | 'bond'> | undefined): boolean =>
  isBond(asset) && asset?.bond?.retail === true;

/** 投資信託の値段は、10,000 口あたり */
const FUND_UNITS = 10_000;
/** 暗号資産の数は 0.0001 枚を 1 とし、値段は 1 枚あたり。ほかの持ち方は `coin.ts` */
const COIN_UNITS = 10_000;
/** 債券の数は額面 (円) で、値段は額面 100 円あたり */
export const PAR = 100;
export const initialPer = (type: string): number =>
  type === 'fund' ? FUND_UNITS : type === 'crypto' ? COIN_UNITS : type === 'bond' ? PAR : 1;
/** 値段がいくつ分か */
export const perOf = (asset: Pick<Asset, 'type' | 'per'> | undefined): number =>
  asset?.per ?? initialPer(asset?.type ?? '');

/** 名前のそろえ方は、画面の検索と同じ。全角と半角、大文字と小文字、ひらがなとカタカナ、空白を区別しない */
export const isSameHolder = (a: string | undefined, b: string | undefined): boolean =>
  a === undefined || b === undefined ? a === b : nameKey(a) === nameKey(b);

/** そろえると同じになる名前を 1 つにする。はじめの書き方を使う */
export function namesOf(names: readonly (string | undefined)[]): string[] {
  const found = new Map<string, string>();
  for (const name of names) {
    if (name?.trim() && !found.has(nameKey(name))) found.set(nameKey(name), name.trim());
  }
  return [...found.values()];
}

/** 持ち主の名前。持ち主を入れていない持ち分は、数えない */
export const holdersOf = (lots: readonly Pick<Lot, 'holder'>[]): string[] =>
  namesOf(lots.map(({ holder }) => holder));

/** 値段と数に使える小数の桁。計算は、この桁までの整数にして行い、小数の誤差を出さない */
const DECIMALS = 4;
export const ONE = 10n ** BigInt(DECIMALS);
/** `ONE` を 1 とする整数にする */
export const scaled = (value: number): bigint =>
  // 文字列を通すのは遅い。ほとんどの値は整数なので、先に済ませる
  Number.isSafeInteger(value)
    ? BigInt(value) * ONE
    : BigInt(value.toFixed(DECIMALS).replace('.', ''));

const isDecimal = (value: number | undefined, max: number): value is number =>
  value !== undefined &&
  value >= 0 &&
  value <= max &&
  (Number.isInteger(value) || Number(value.toFixed(DECIMALS)) === value);
/** 1 株や 1 g の値段として、計算に使えるか */
export const isUnitPrice = (price: number | undefined): price is number =>
  isDecimal(price, MAX_PRICE);
/** 持っている数 */
export const isHolding = (quantity: number | undefined): quantity is number =>
  isDecimal(quantity, MAX_HOLDING) && quantity > 0;
/** 金の本数 */
export const isBarCount = (count: number | undefined): count is number =>
  isHolding(count) && Number.isInteger(count);
/** 金の 1 本の重さ */
export const isBarWeight = (weight: number | undefined): weight is number =>
  isDecimal(weight, MAX_BAR_WEIGHT) && weight > 0;

/** 丸める前の額。割り切れないことがあるので、分数のまま持つ */
export interface Fraction {
  readonly top: bigint;
  readonly bottom: bigint;
}

/** 掛けて割る。どれも 0 以上 */
export function ratioOf(factors: readonly number[], divisors: readonly number[]): Fraction {
  let [top, bottom] = [1n, 1n];
  for (const factor of factors) [top, bottom] = [top * scaled(factor), bottom * ONE];
  for (const divisor of divisors) [top, bottom] = [top * ONE, bottom * scaled(divisor)];
  return { top, bottom };
}

/** 掛けて割り、円に四捨五入する。どれも 0 以上。正しく表せないほど大きければ undefined */
export function yenOf(factors: readonly number[], divisors: readonly number[]): number | undefined {
  const { top, bottom } = ratioOf(factors, divisors);
  return roundedYen(top, bottom);
}

/** ドルの額を、1 ドルの銭 `usdSen` で円にして、四捨五入する。レートが分からないか、範囲の外なら undefined */
export const dollarsInYen = (
  { top, bottom }: Fraction,
  usdSen: number | undefined,
): number | undefined =>
  usdSen !== undefined && isUsdSen(usdSen)
    ? roundedYen(top * BigInt(usdSen), bottom * 100n)
    : undefined;
/** 入った配当のように、記録にあるままのドルの額を、その日のレートで円にする */
export const dollarAmountInYen = (
  dollars: number,
  usdSen: number | undefined,
): number | undefined => dollarsInYen(ratioOf([dollars], []), usdSen);
/** ドルの額を、セントに四捨五入する */
export const inCents = ({ top, bottom }: Fraction): number | undefined =>
  roundedYen(top * 100n, bottom);

/** 割って、円に四捨五入する。どちらも 0 以上 */
export function roundedYen(top: bigint, bottom: bigint): number | undefined {
  const yen = Number((top * 2n + bottom) / (bottom * 2n));
  return yen <= Number.MAX_SAFE_INTEGER ? yen : undefined;
}

/** 重さ × 本数 (g)。小数の誤差を出さない。範囲を外れた値は、そのまま掛ける */
export const totalWeight = (weight: number, count: number): number =>
  isBarWeight(weight) && isBarCount(count)
    ? Number(scaled(weight) * scaled(count)) / Number(ONE * ONE)
    : weight * count;

/** 比率を掛けて、小数 4 桁に四捨五入する。共有の相手が書いた、値段の範囲を外れた値は NaN にして、使わせない */
export function timesRatios(price: number, ratios: readonly Ratio[]): number {
  if (ratios.length === 0) return price;
  if (!isUnitPrice(price)) return Number.NaN;
  const { top, bottom } = ratios.reduce<Fraction>(
    (all, each) => ({
      top: all.top * BigInt(each.top),
      bottom: all.bottom * BigInt(each.bottom),
    }),
    { top: scaled(price), bottom: 1n },
  );
  return Number((top * 2n + bottom) / (bottom * 2n)) / Number(ONE);
}

type Priced = Pick<AnyProduct, 'asset' | 'quotes' | 'stockSplits'>;

const usableQuotes = (product: Priced, today: CalendarDate): Quote[] =>
  enteredQuotes(product)
    .filter(({ on, price }) => on <= today && isUnitPrice(price))
    .sort((a, b) => (a.on < b.on ? -1 : 1));

function inHeldUnits(product: Priced, quote: Quote): Quote {
  const ratios = ratiosToHeld(product, quote.on);
  return ratios.length === 0 ? quote : { ...quote, price: timesRatios(quote.price, ratios) };
}

/** 今日までの値段。古い順。範囲を外れたものは入れない。株式分割の前後の値段は、いまの数に掛けられるように直す */
export const quotesOf = (product: Priced, today: CalendarDate): Quote[] =>
  usableQuotes(product, today).map((quote) => inHeldUnits(product, quote));

/** いちばん新しい値段の、入れたときの値。株式分割で直さない。どの記録でも何度も呼ぶので、並べ替えずに探す */
export function enteredQuote(product: Priced, today: CalendarDate): Quote | undefined {
  let last: Quote | undefined;
  for (const quote of enteredQuotes(product)) {
    const isLater = quote.on <= today && (!last || quote.on >= last.on);
    if (isLater && isUnitPrice(quote.price)) last = quote;
  }
  return last;
}

/** いまの値段。一覧でも銘柄ごとに呼ぶので、使う 1 つだけを直す */
export function latestQuote(product: Priced, today: CalendarDate): Quote | undefined {
  const last = enteredQuote(product, today);
  return last && inHeldUnits(product, last);
}

/** いちばん新しい値段を、`on` の日に入れる値段と比べられるように直したもの */
export function quoteToCompare(
  product: Priced,
  on: CalendarDate,
  today: CalendarDate,
): Quote | undefined {
  const last = enteredQuote(product, today);
  return last && { ...last, price: timesRatios(last.price, ratiosToDay(product, last.on, on)) };
}

/** 評価額に使う、いまの値段。個人向け国債は、額面のまま */
export const assetPriceOf = (product: Priced, today: CalendarDate): number | undefined =>
  isAtPar(product.asset) ? PAR : latestQuote(product, today)?.price;

/**
 * 値段を、確かめてから古いとみなすまで (ミリ秒)。毎日同じころに更新するとき、前の日より少し早くても漏れないように、
 * 1 日より短くする
 */
const QUOTE_LIFETIME = 18 * 60 * 60 * 1000;
/** 債券の値段は、毎日はほとんど動かず、満期まで持てば額面で返る。30 日ごとの確かめに漏れないように、少し短くする */
const BOND_QUOTE_LIFETIME = (30 * 24 - 6) * 60 * 60 * 1000;

/**
 * もう一度、値段を確かめるか。日付ではなく、確かめた時刻で決める。
 * 時計の進んだ端末で入れたものが、いつまでも新しく見えないように、同じだけ先のものも古いとみなす
 */
export const isStaleQuote = (
  { checkedAt }: Pick<Quote, 'checkedAt'>,
  now: number,
  asset: Pick<Asset, 'type'> | undefined,
): boolean => Math.abs(now - checkedAt) >= (isBond(asset) ? BOND_QUOTE_LIFETIME : QUOTE_LIFETIME);

/** 1 つの持ち分の額 (円)。求められなければ undefined で、0 円とはみなさない */
export interface LotFigures {
  /** いまの評価額 */
  readonly value: number | undefined;
  /** 取得額 */
  readonly cost: number | undefined;
  /** ドル建てだけ。`value` と `cost` は、いまのレートと、買った日のレートで円にしたもの */
  readonly dollars?: DollarFigures;
  /** 全部売ったか分割したので、額のないもの。合計では、ないものとして扱う */
  readonly isEmpty?: boolean;
  /** 現金・預金のように、取得額というものがない。差には入れず、「買値が分からない」とも数えない */
  readonly isCostless?: boolean;
}

export interface DollarFigures {
  /** いまの評価額 (セント) */
  readonly value: number | undefined;
  /** 取得額 (セント) */
  readonly cost: number | undefined;
  /** 取得額を、いまのレートで円にしたもの。利回りの割り算だけに使う */
  readonly costNow: number | undefined;
}

/** 利回りを割る、取得額 (円)。ドル建ては、為替の動きで利回りが変わらないように、分子と同じいまのレートで円にする */
export const yieldCostOf = ({ cost, dollars }: LotFigures): number | undefined =>
  dollars ? dollars.costNow : cost;

export interface AssetTotal {
  /** 評価額の合計。1 つも求められなければ undefined */
  readonly value: number | undefined;
  /** 取得額の合計 */
  readonly cost: number | undefined;
  /** 評価額と取得額の、両方が分かる持ち分だけの差。`rate` は取得額との比で、取得額が 0 なら undefined */
  readonly gain: { readonly amount: number; readonly rate: number | undefined } | undefined;
  /** 評価額に入っていない持ち分の数 */
  readonly unvalued: number;
  /** 取得額が分からず、差に入っていない持ち分の数。`unrated` は数えない */
  readonly uncosted: number;
  /** ドルの取得額は分かるが、買った日のレートが分からず、円の差に入っていない持ち分の数 */
  readonly unrated: number;
}

/**
 * 渡した持ち分だけの合計。同じ銘柄を何人かで持っていても、選んだ人の分だけを数えられる。違う銘柄の分も、
 * `lotFigures` の結果を並べて渡せばよい。円にした額を足すので、どう分けて足しても、合計が合う
 */
export function assetTotal(all: readonly LotFigures[]): AssetTotal {
  const figures = all.filter(({ isEmpty }) => !isEmpty);
  const valued = figures.flatMap(({ value }) => (value === undefined ? [] : [value]));
  const costed = figures.flatMap(({ cost }) => (cost === undefined ? [] : [cost]));
  const both = figures.flatMap(({ value, cost }) =>
    value === undefined || cost === undefined ? [] : [{ value, cost }],
  );
  const unrated = figures.filter(
    ({ cost, dollars }) => cost === undefined && dollars?.cost !== undefined,
  ).length;
  const amount = sum(both.map(({ value, cost }) => value - cost));
  const spent = sum(both.map(({ cost }) => cost));
  return {
    value: valued.length > 0 ? sum(valued) : undefined,
    cost: costed.length > 0 ? sum(costed) : undefined,
    gain: both.length > 0 ? { amount, rate: spent > 0 ? amount / spent : undefined } : undefined,
    unvalued: figures.length - valued.length,
    uncosted: figures.filter((each) => !each.isCostless).length - costed.length - unrated,
    unrated,
  };
}

/** 1 つのドル建ての銘柄の、ドルの合計 (セント)。円の銘柄の分は入れない */
export const dollarTotal = (all: readonly LotFigures[]): AssetTotal =>
  assetTotal(
    all.flatMap(({ dollars, isEmpty = false, isCostless = false }) =>
      dollars ? [{ ...dollars, isEmpty, isCostless }] : [],
    ),
  );

const sum = (values: readonly number[]): number => values.reduce((total, each) => total + each, 0);
