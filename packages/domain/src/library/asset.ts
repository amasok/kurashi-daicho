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
import { nameKey } from './similar.ts';

// 資産の種類と、評価額・買った額・差の計算 (docs/assets.md)。記録に足す・直すのは `asset-record.ts`

type AnyProduct = Product | NewerProduct;

export const ASSET_TYPES = ['stock-jp', 'stock-foreign', 'fund', 'gold', 'other'] as const;
export type AssetType = (typeof ASSET_TYPES)[number];
export const ASSET_TYPE_NAMES: Readonly<Record<AssetType, string>> = {
  'stock-jp': '日本株',
  'stock-foreign': '海外株・ETF',
  fund: '投資信託',
  gold: '金',
  other: 'ほか',
};
export const isKnownAssetType = (type: string): type is AssetType =>
  ASSET_TYPES.some((known) => known === type);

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

export const isGold = (asset: Pick<Asset, 'type'> | undefined): boolean => asset?.type === 'gold';

/** 投資信託の値段は、10,000 口あたり */
const FUND_UNITS = 10_000;
export const initialPer = (type: string): number => (type === 'fund' ? FUND_UNITS : 1);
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
const ONE = 10n ** BigInt(DECIMALS);
const scaled = (value: number): bigint => BigInt(value.toFixed(DECIMALS).replace('.', ''));

const isDecimal = (value: number | undefined, max: number): value is number =>
  value !== undefined && value >= 0 && value <= max && Number(value.toFixed(DECIMALS)) === value;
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

/** 掛けて割り、円に四捨五入する。どれも 0 以上。正しく表せないほど大きければ undefined */
export function yenOf(factors: readonly number[], divisors: readonly number[]): number | undefined {
  let [top, bottom] = [1n, 1n];
  for (const factor of factors) [top, bottom] = [top * scaled(factor), bottom * ONE];
  for (const divisor of divisors) [top, bottom] = [top * ONE, bottom * scaled(divisor)];
  const yen = Number((top * 2n + bottom) / (bottom * 2n));
  return yen <= Number.MAX_SAFE_INTEGER ? yen : undefined;
}

/** 重さ × 本数 (g)。小数の誤差を出さない。範囲を外れた値は、そのまま掛ける */
export const totalWeight = (weight: number, count: number): number =>
  isBarWeight(weight) && isBarCount(count)
    ? Number(scaled(weight) * scaled(count)) / Number(ONE * ONE)
    : weight * count;

/** 今日までの値段。古い順。範囲を外れたものは入れない */
export const quotesOf = ({ quotes = [] }: Pick<AnyProduct, 'quotes'>, today: CalendarDate) =>
  quotes
    .filter(({ on, price }) => on <= today && isUnitPrice(price))
    .sort((a, b) => (a.on < b.on ? -1 : 1));

/** いまの値段 */
export const latestQuote = (
  product: Pick<AnyProduct, 'quotes'>,
  today: CalendarDate,
): Quote | undefined => quotesOf(product, today).at(-1);

/** 値段を、確かめてから古いとみなすまで (ミリ秒) */
const QUOTE_LIFETIME = 24 * 60 * 60 * 1000;

/**
 * もう一度、値段を確かめるか。日付ではなく、確かめた時刻で決める。
 * 時計の進んだ端末で入れたものが、いつまでも新しく見えないように、1 日以上先のものも古いとみなす
 */
export const isStaleQuote = ({ checkedAt }: Pick<Quote, 'checkedAt'>, now: number): boolean =>
  Math.abs(now - checkedAt) >= QUOTE_LIFETIME;

/** 1 つの持ち分の額 (円)。求められなければ undefined で、0 円とはみなさない */
export interface LotFigures {
  /** いまの評価額 */
  readonly value: number | undefined;
  /** 買った額 */
  readonly cost: number | undefined;
}

/** @param price いまの値段。なければ undefined */
export const lotFigures = (
  { asset }: Pick<AnyProduct, 'asset'>,
  lot: Lot,
  price: number | undefined,
): LotFigures => ({ value: valueOf(asset, lot, price), cost: costOf(asset, lot) });

function valueOf(
  asset: Asset | undefined,
  { quantity, weight }: Lot,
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
 * 精錬分割したものは、分割する前の重さから求める。後の重さが少し減っても、買った額は変わらない。
 * 受け取ったうちの一部を売っていれば、残っている本数の分だけにする
 */
function costOf(asset: Asset | undefined, lot: Lot): number | undefined {
  const { quantity, cost, split } = lot;
  if (!split || !isGold(asset)) return valueOf(asset, lot, cost);
  const { into = quantity } = split;
  return isUnitPrice(cost) &&
    isBarCount(quantity) &&
    isBarCount(into) &&
    quantity <= into &&
    isBarWeight(split.weight) &&
    isBarCount(split.quantity)
    ? yenOf([cost, split.weight, split.quantity, quantity], [into])
    : undefined;
}

/** 金の、1 本だけの持ち分にする。1 本の評価額と買った額を出すのに使う */
export const oneBarOf = (lot: Lot): Lot => ({
  ...lot,
  quantity: 1,
  ...(lot.split && { split: { ...lot.split, into: lot.split.into ?? lot.quantity } }),
});

export interface AssetTotal {
  /** 評価額の合計。1 つも求められなければ undefined */
  readonly value: number | undefined;
  /** 買った額の合計 */
  readonly cost: number | undefined;
  /** 評価額と買った額の、両方が分かる持ち分だけの差。`rate` は買った額との比で、買った額が 0 なら undefined */
  readonly gain: { readonly amount: number; readonly rate: number | undefined } | undefined;
  /** 評価額に入っていない持ち分の数 */
  readonly unvalued: number;
  /** 買った額が分からず、差に入っていない持ち分の数 */
  readonly uncosted: number;
}

/**
 * 渡した持ち分だけの合計。同じ銘柄を何人かで持っていても、選んだ人の分だけを数えられる。違う銘柄の分も、
 * `lotFigures` の結果を並べて渡せばよい。円にした額を足すので、どう分けて足しても、合計が合う
 */
export function assetTotal(figures: readonly LotFigures[]): AssetTotal {
  const valued = figures.flatMap(({ value }) => (value === undefined ? [] : [value]));
  const costed = figures.flatMap(({ cost }) => (cost === undefined ? [] : [cost]));
  const both = figures.flatMap(({ value, cost }) =>
    value === undefined || cost === undefined ? [] : [{ value, cost }],
  );
  const amount = sum(both.map(({ value, cost }) => value - cost));
  const spent = sum(both.map(({ cost }) => cost));
  return {
    value: valued.length > 0 ? sum(valued) : undefined,
    cost: costed.length > 0 ? sum(costed) : undefined,
    gain: both.length > 0 ? { amount, rate: spent > 0 ? amount / spent : undefined } : undefined,
    unvalued: figures.length - valued.length,
    uncosted: figures.length - costed.length,
  };
}

const sum = (values: readonly number[]): number => values.reduce((total, each) => total + each, 0);
