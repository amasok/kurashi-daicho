import { businessDaysBefore } from './business-day.ts';
import { type CalendarDate, daysBetween } from './calendar-date.ts';
import {
  type Asset,
  type CarriedFrom,
  type Lot,
  MAX_STOCK_SPLITS,
  type NewerProduct,
  type Product,
  type Quote,
  type StockSplit,
  type Trade,
} from './product.ts';

// 株式分割と併合の、読むときの決まり (docs/assets.md の「株式分割・併合」)。足す・直す・消すのは
// `stock-split-record.ts`。数に当てるのは `holding.ts`、値段に当てるのは `asset.ts`

type AnyProduct = Product | NewerProduct;

const SPLIT_TYPES: readonly string[] = ['stock-jp', 'stock-foreign', 'etf', 'fund'];
/** 分割と併合を入れられる種類か */
export const takesStockSplits = (asset: Pick<Asset, 'type'> | undefined): boolean =>
  asset !== undefined && SPLIT_TYPES.includes(asset.type);

/** 前の版のために書く、売買の写しの印。新しい版は計算に使わない */
export const SPLIT_COPY_ORIGIN = 'stock-split';
export const isSplitCopy = ({ from }: Pick<Trade, 'from'>): boolean => from === SPLIT_COPY_ORIGIN;

/** 前の版のために、分割の前の値段を直して書いたものか。後から入れ直したものは、本物 */
export const isCarriedQuote = ({
  carried,
  checkedAt,
}: {
  readonly carried?: CarriedFrom | undefined;
  readonly checkedAt: number;
}): boolean => carried !== undefined && carried.at === checkedAt;

/** 人かエージェントが入れた値段。入れたときの値のまま */
export const enteredQuotes = ({ quotes = [] }: Pick<AnyProduct, 'quotes'>): readonly Quote[] =>
  quotes.some(isCarriedQuote) ? quotes.filter((quote) => !isCarriedQuote(quote)) : quotes;

/** 古い順 */
export const stockSplitsOf = ({ stockSplits = [] }: Pick<AnyProduct, 'stockSplits'>) =>
  [...stockSplits].sort((a, b) => (a.on < b.on ? -1 : a.on > b.on ? 1 : a.id < b.id ? -1 : 1));

/** 計算に使う分割。共有の相手が、画面から入れられる数より多く書いても、計算を増やさない */
export const countedSplits = (product: Pick<AnyProduct, 'stockSplits'>): readonly StockSplit[] => {
  const { stockSplits = [] } = product;
  return stockSplits.length > MAX_STOCK_SPLITS
    ? stockSplitsOf(product).slice(0, MAX_STOCK_SPLITS)
    : stockSplits;
};

/** まだ来ていない予定 */
export const comingSplits = (product: Pick<AnyProduct, 'stockSplits'>): StockSplit[] =>
  stockSplitsOf(product).filter(({ done }) => !done);

/** 東京で取引するものは、効力が出る日の 2 営業日前の権利落ち日から、値段が分割の後になる */
const EX_DAYS = 2;
export const isInTokyo = (asset: Asset | undefined): boolean =>
  asset?.type === 'stock-jp' ||
  (asset?.type === 'etf' && asset.currency === undefined && !/^[a-z.\s]+$/i.test(asset.code ?? ''));

const MAX_KNOWN_DAYS = 500;
const knownDays = new Map<CalendarDate, CalendarDate>();
/** 同じ日を、値段と持ち分ごとに何度も聞かれるので、覚えておく */
function exDayOf(on: CalendarDate): CalendarDate {
  const known = knownDays.get(on);
  if (known) return known;
  const day = businessDaysBefore(on, EX_DAYS);
  if (knownDays.size >= MAX_KNOWN_DAYS) knownDays.clear();
  knownDays.set(on, day);
  return day;
}

/** 数・買値・値段の全部が、分割の後のものになる日。この日からの売買は、分割の後の数と値段で約定する */
export const splitPriceDay = (
  { asset }: Pick<AnyProduct, 'asset'>,
  { on }: Pick<StockSplit, 'on'>,
): CalendarDate => (isInTokyo(asset) ? exDayOf(on) : on);

/** 掛けて割る比率 */
export interface Ratio {
  readonly top: number;
  readonly bottom: number;
}

/**
 * ある日の値段を、いまの数に掛けられる値段にする比率
 * @param on 値段の日
 */
export function ratiosToHeld(
  product: Pick<AnyProduct, 'asset' | 'stockSplits'>,
  on: CalendarDate,
): Ratio[] {
  if (!takesStockSplits(product.asset)) return [];
  return countedSplits(product).flatMap((split): Ratio[] => {
    const isAfter = on >= splitPriceDay(product, split);
    if (isAfter === (split.done ?? false)) return [];
    return [
      isAfter ? { top: split.to, bottom: split.from } : { top: split.from, bottom: split.to },
    ];
  });
}

/** ある日の値段を、その後の日の値段と比べられるようにする比率 */
export const ratiosToDay = (
  product: Pick<AnyProduct, 'asset' | 'stockSplits'>,
  from: CalendarDate,
  to: CalendarDate,
): Ratio[] => {
  if (!takesStockSplits(product.asset)) return [];
  return countedSplits(product).flatMap((split): Ratio[] => {
    const day = splitPriceDay(product, split);
    if (from < day && day <= to) return [{ top: split.from, bottom: split.to }];
    if (to < day && day <= from) return [{ top: split.to, bottom: split.from }];
    return [];
  });
};

interface DoneSplit {
  readonly split: StockSplit;
  readonly lotIds: ReadonlySet<string>;
}
/** 持ち分ごとに並べ替えて探し直すと、持ち分の数の 2 乗で増える。記録は書き換えないので、覚えておける */
const doneSplits = new WeakMap<readonly StockSplit[], readonly DoneSplit[]>();
function doneSplitsOf(stockSplits: readonly StockSplit[]): readonly DoneSplit[] {
  const known = doneSplits.get(stockSplits);
  if (known) return known;
  const made = stockSplitsOf({ stockSplits: countedSplits({ stockSplits }) })
    .filter(({ done }) => done)
    .map((split) => ({ split, lotIds: new Set(split.lots?.map(({ id }) => id)) }));
  doneSplits.set(stockSplits, made);
  return made;
}

/** その持ち分に当てた分割。古い順 */
export const splitsOfLot = (
  product: Pick<AnyProduct, 'asset' | 'stockSplits'>,
  lot: Pick<Lot, 'id' | 'boughtOn'>,
): StockSplit[] =>
  product.stockSplits && takesStockSplits(product.asset)
    ? doneSplitsOf(product.stockSplits)
        // 買った日を、分割の後に直していれば、当てない
        .filter(({ split, lotIds }) => lotIds.has(lot.id) && isBeforeSplit(product, lot, split))
        .map(({ split }) => split)
    : [];

/** 買った日が分割より前か、分からない持ち分。いまの数が、分割の前のものとみなす */
export const isBeforeSplit = (
  product: Pick<AnyProduct, 'asset'>,
  { boughtOn }: Pick<Lot, 'boughtOn'>,
  split: Pick<StockSplit, 'on'>,
): boolean => boughtOn === undefined || boughtOn < splitPriceDay(product, split);

interface ComparedPrice {
  readonly on: CalendarDate;
  readonly price: number;
}

/** 1:2 か 2:1 に近いか。幅は、分割の日の値動きの分。1,000 円の株のストップ安 (700 円) は、2:3 に入れない */
const HALF = { low: 0.45, high: 0.55, days: 31 };
const TWO_THIRDS = { low: 0.632, high: 0.6999, days: 7 };
/** これより安い日本の株は、1 日に 30 % を超えて動ける */
const WIDE_MOVES_BELOW = 300;

/**
 * 記録していない、株式分割か併合かもしれないか。2 倍を超えるか半分に満たないものは、別に確かめている
 * @param last 前の値段。記録した分割で、`next` の日の値段にそろえてある
 */
export function mayBeSplit(
  asset: Asset | undefined,
  last: ComparedPrice,
  next: ComparedPrice,
): boolean {
  if (!takesStockSplits(asset) || last.price <= 0 || next.price <= 0) return false;
  const [low, high] = [Math.min(last.price, next.price), Math.max(last.price, next.price)];
  const days = Math.abs(daysBetween(last.on, next.on));
  const isNear = (each: typeof HALF) =>
    days <= each.days && low / high >= each.low && low / high <= each.high;
  const isWide = asset?.currency === undefined && last.price < WIDE_MOVES_BELOW;
  return isNear(HALF) || (!isWide && isNear(TWO_THIRDS));
}
