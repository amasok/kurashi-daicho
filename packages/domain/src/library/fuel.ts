import { markItemChecked } from './agent-mark.ts';
import type { CalendarDate } from './calendar-date.ts';
import { without } from './entries.ts';
import { isPrice, recentSpending, type Spending } from './estimate.ts';
import { foldedIds, isLiters, rounded, withinFills } from './fuel-fold.ts';
import { itemKey } from './items.ts';
import { accepts, kindOf } from './kinds.ts';
import { oneLine } from './links.ts';
import { isOdometer, steadyReadings } from './odometer.ts';
import {
  type Fill,
  type FuelYear,
  MAX_PURCHASE_NOTE_LENGTH,
  MAX_SHOP_LENGTH,
  type NewerProduct,
  type Product,
} from './product.ts';
import { type PriceRise, priceRise } from './purchases.ts';
import { fits, sized } from './record-input.ts';

// 給油の記録と、そこから求める燃費と値段 (docs/care.md の「給油」)。まとめる所は `fuel-fold.ts`

type AnyProduct = Product | NewerProduct;

/** 給油。古い順で、同じ日なら走行距離の小さい順。距離のないものは後ろ。範囲を外れた値も、そのまま返す */
export const fillsOf = ({ fuel = [] }: Pick<AnyProduct, 'fuel'>): Fill[] => {
  const distanceOf = ({ odometer }: Fill) => (isOdometer(odometer) ? odometer : Infinity);
  return [...fuel].sort((a, b) => {
    if (a.on !== b.on) return a.on < b.on ? -1 : 1;
    const [left, right] = [distanceOf(a), distanceOf(b)];
    return left === right ? 0 : left - right;
  });
};

/** まとめた分の、年ごとの合計。新しい年から */
export const fuelYearsOf = ({ fuelYears = [] }: Pick<AnyProduct, 'fuelYears'>): FuelYear[] =>
  [...fuelYears].sort((a, b) => b.year - a.year);

/** 画面と道具で入れるもの。まだ確かめていない。直すときに省いた項目は、なくす */
export type FillInput = Pick<Fill, 'id' | 'on'> & {
  readonly [Name in Exclude<keyof Fill, 'id' | 'on' | 'edited'>]?: Fill[Name] | undefined;
};

export type FillProblem =
  /** 種類か、値の決まりに合わない */
  | 'invalid'
  /** 足す ID がもうあるか、もうまとめてある。または、直す記録がない */
  | 'changed'
  /** 古い給油をまとめても、記録の大きさの上限を超える */
  | 'too-large';

/** 給油を足す。上限を超えるなら、いちばん古いものをまとめる。足したものがいちばん古ければ、すぐに合計に入る */
export function addFill(product: Product, input: FillInput, now: number): Product | FillProblem {
  const { fuel = [] } = product;
  if (!accepts(kindOf(product), 'fuel')) return 'invalid';
  if (fuel.some(({ id }) => id === input.id) || foldedIds(product).has(input.id)) return 'changed';
  const fill = toFill(input, undefined);
  if (!fill) return 'invalid';
  return sized(product, withinFills({ ...product, fuel: [...fuel, fill], editedAt: now }, product));
}

/** 給油を直す。まとめたものは直せない。知らない項目は残す */
export function replaceFill(
  product: Product,
  input: FillInput,
  now: number,
): Product | FillProblem {
  const { fuel = [] } = product;
  const found = fuel.find(({ id }) => id === input.id);
  if (!found) return 'changed';
  const fill = toFill(input, found);
  if (!fill) return 'invalid';
  const isSameAmount =
    fill.on === found.on && fill.price === found.price && fill.quantity === found.quantity;
  const replaced: Fill = {
    ...without(found, ['price', 'quantity', 'odometer', 'partial', 'shop', 'note']),
    ...fill,
    ...(!isSameAmount && { edited: true }),
  };
  return sized(product, {
    ...markItemChecked(product, itemKey('fuel', input.id)),
    fuel: fuel.map((each) => (each === found ? replaced : each)),
    editedAt: now,
  });
}

/** 給油を消す。1 つもなくなったら、項目ごと外す */
export function removeFill(product: Product, id: string, now: number): Product {
  const fuel = (product.fuel ?? []).filter((fill) => fill.id !== id);
  return {
    ...without(markItemChecked(product, itemKey('fuel', id)), ['fuel']),
    ...(fuel.length > 0 && { fuel }),
    editedAt: now,
  };
}

/** @returns 決まりに合わなければ undefined。前から入っている値は、範囲を外れていても断らない */
function toFill(input: FillInput, found: Fill | undefined): Fill | undefined {
  const { id, on, price, quantity, odometer, partial } = input;
  const [shop, note] = [oneLine(input.shop ?? '').trim(), (input.note ?? '').trim()];
  const isValid = (name: 'price' | 'quantity' | 'odometer', isWithin: boolean) =>
    input[name] === undefined || isWithin || (found && input[name] === found[name]);
  if (
    !isValid('price', isPrice(price)) ||
    !isValid('quantity', isLiters(quantity)) ||
    !isValid('odometer', isOdometer(odometer)) ||
    !fits(shop, MAX_SHOP_LENGTH, found?.shop) ||
    !fits(note, MAX_PURCHASE_NOTE_LENGTH, found?.note)
  ) {
    return undefined;
  }
  return {
    ...{ id, on },
    ...(price !== undefined && { price }),
    ...(quantity !== undefined && { quantity }),
    ...(odometer !== undefined && { odometer }),
    ...(partial && { partial }),
    ...(shop && { shop }),
    ...(note && { note }),
  };
}

/** 今日までの分。先の日付は、まだ入れていないものとして、計算に入れない */
const filledBy = (product: AnyProduct, today: CalendarDate): Fill[] =>
  accepts(kindOf(product), 'fuel') ? fillsOf(product).filter(({ on }) => on <= today) : [];

/** 満タンから、次の満タンまで */
export interface FuelInterval {
  /** 終わりの、満タンの給油の ID */
  readonly id: string;
  readonly from: CalendarDate;
  readonly to: CalendarDate;
  /** km */
  readonly distance: number;
  /** その間に入れた量 (L) */
  readonly quantity: number;
  /** 燃費 (km/L)。丸めていない */
  readonly perLiter: number;
  /** その間に払った額 (円)。1 つでも金額が欠けていれば undefined */
  readonly price: number | undefined;
}

/**
 * 燃費の出る区間。古い順。間に量の欠けた給油があるか、両端の走行距離が欠けているか、つじつまが合わなければ、
 * その区間は出さない
 */
export function fuelIntervals(product: AnyProduct, today: CalendarDate): FuelInterval[] {
  const steady = new Set(
    steadyReadings(product, today).map(({ on, odometer }) => `${on} ${String(odometer)}`),
  );
  const intervals: FuelInterval[] = [];
  let start: Fill | undefined;
  let between: Fill[] = [];
  for (const fill of filledBy(product, today)) {
    between.push(fill);
    if (fill.partial) continue;
    const interval = start && intervalOf(start, between, fill);
    if (interval) intervals.push(interval);
    [start, between] = [fill, []];
  }
  return intervals;

  function intervalOf(from: Fill, filled: readonly Fill[], to: Fill): FuelInterval | undefined {
    const isSteady = ({ on, odometer }: Fill) => steady.has(`${on} ${String(odometer)}`);
    if (!isSteady(from) || !isSteady(to)) return undefined;
    const distance = Number(to.odometer) - Number(from.odometer);
    const quantities = filled.map((fill) => fill.quantity).filter(isLiters);
    if (distance <= 0 || quantities.length < filled.length) return undefined;
    const quantity = rounded(sumOf(quantities));
    const prices = filled.map((fill) => fill.price).filter(isPrice);
    return {
      ...{ id: to.id, from: from.on, to: to.on, distance, quantity },
      perLiter: distance / quantity,
      price: prices.length < filled.length ? undefined : sumOf(prices),
    };
  }
}

export interface FuelEconomy {
  /** 燃費の平均 (km/L)。出る区間の距離の合計 ÷ 量の合計 */
  readonly perLiter: number;
  /** 1 km あたりの額 (円)。金額のそろった区間だけから求める。なければ undefined */
  readonly pricePerKm: number | undefined;
}

/** @returns 燃費の出る区間が 1 つもなければ undefined */
export function fuelEconomy(intervals: readonly FuelInterval[]): FuelEconomy | undefined {
  if (intervals.length === 0) return undefined;
  const priced = intervals.flatMap(({ price, distance }) =>
    price === undefined ? [] : [{ price, distance }],
  );
  const distanceOf = (list: readonly { readonly distance: number }[]) =>
    sumOf(list.map(({ distance }) => distance));
  return {
    perLiter: distanceOf(intervals) / sumOf(intervals.map(({ quantity }) => quantity)),
    pricePerKm:
      priced.length === 0
        ? undefined
        : sumOf(priced.map(({ price }) => price)) / distanceOf(priced),
  };
}

/** 1 L の値段 (円)。丸めていない。金額か量が欠けているか、範囲を外れていれば undefined */
export const literPrice = ({ price, quantity }: Fill): number | undefined =>
  isPrice(price) && isLiters(quantity) ? price / quantity : undefined;

/** 直近の 1 L の値段が、その前より上がっていれば返す。しきい値は、消耗品と同じ */
export const fuelPriceRise = (product: AnyProduct, today: CalendarDate): PriceRise | undefined =>
  priceRise(
    {
      ...product,
      purchases: filledBy(product, today)
        .filter((fill) => literPrice(fill) !== undefined)
        .map(({ id, on, price = 0, quantity = 0 }) => ({ id, on, price, quantity, unit: 'L' })),
    },
    today,
  );

/**
 * 給油に払った額の、月の平均。毎月・1 年の合計には足さない。手放したものの分も入れ、消したものの分は入れない。
 * 年ごとの合計にまとめた分は、日付がないので入らない
 * @returns 金額のある記録が 1 つもなければ undefined
 */
export const fuelSpending = (
  products: readonly AnyProduct[],
  today: CalendarDate,
): Spending | undefined =>
  recentSpending(
    products
      .filter(({ deletedAt }) => deletedAt === undefined)
      .flatMap((product) => filledBy(product, today))
      .flatMap(({ on, price }) => (isPrice(price) ? [{ on, price }] : [])),
    today,
  );

const sumOf = (values: readonly number[]): number => values.reduce((sum, value) => sum + value, 0);
