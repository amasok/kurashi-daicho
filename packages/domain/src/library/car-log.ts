import {
  addMonths,
  calendarMonthsBetween,
  type CalendarDate,
  daysBetween,
} from './calendar-date.ts';
import { careLogOf } from './care.ts';
import { isPrice } from './estimate.ts';
import {
  type FuelEconomy,
  fuelEconomy,
  type FuelInterval,
  fuelIntervals,
  fillsOf,
  fuelYearsOf,
  literPrice,
} from './fuel.ts';
import { accepts, kindOf } from './kinds.ts';
import { oneLine } from './links.ts';
import { toYen } from './money.ts';
import { steadyReadings } from './odometer.ts';
import {
  type CareRecord,
  type Fill,
  MAX_CARE_RECORDS,
  type NewerProduct,
  type Product,
} from './product.ts';
import { nameKey } from './similar.ts';

// 給油とメンテを合わせて眺める「車の記録」のまとめ (docs/care.md の「車の記録」)。記録には何も書かない

type AnyProduct = Product | NewerProduct;

const RULES = {
  /** 「この 1 年」は、今月までの 12 か月。月の途中で切ると、はじめの月の合計が欠ける */
  yearMonths: 12,
  /** 1 km あたりを出すのに要る、はじめと終わりの給油の間の日数。短いと、1 回のメンテで大きく振れる */
  minDays: 30,
  /** 棒が細くなりすぎるので、これより長ければ、月ごとでなく年ごとにまとめる */
  maxMonthBars: 24,
} as const;
const DAYS_IN_MONTH = 365.25 / 12;

export type CarLogPeriod = 'year' | 'all';

/** 年表の 1 行。同じ日のメンテは、1 行にまとめる */
export type CarLogRow =
  | { readonly type: 'fuel'; readonly fill: Fill; readonly interval: FuelInterval | undefined }
  | {
      readonly type: 'care';
      readonly on: CalendarDate;
      readonly records: readonly [CareRecord, ...CareRecord[]];
      /** 金額が 1 つもなければ undefined */
      readonly price: number | undefined;
    };

export interface CarLogMonth {
  /** その月の 1 日 */
  readonly month: CalendarDate;
  /** 金額が 1 つもなければ undefined */
  readonly price: number | undefined;
  /** その月に終わった区間の燃費 (km/L) */
  readonly perLiter: number | undefined;
  /** 新しいものから */
  readonly rows: readonly CarLogRow[];
}

export interface CarLogBar {
  /** 月か年の、はじめの日 */
  readonly from: CalendarDate;
  readonly fuel: number;
  readonly care: number;
}

export interface CarLogShop {
  /** いちばん新しい書き方 */
  readonly name: string;
  readonly count: number;
  /** 1 L の値段 (円)。払った額の合計 ÷ 量の合計 */
  readonly perLiter: number;
}

export interface CarLog {
  /** かかった額 (円)。金額が 1 つもなければ undefined */
  readonly spent: { readonly fuel: number; readonly care: number } | undefined;
  /** 金額のない給油の数 */
  readonly unpriced: number;
  /** 走った距離 (km) */
  readonly distance: number | undefined;
  /** 1 km あたりの額 (円) */
  readonly perKm: number | undefined;
  /** 1 か月あたりの額 (円) */
  readonly monthly: number | undefined;
  readonly bars: { readonly unit: 'month' | 'year'; readonly list: readonly CarLogBar[] };
  /** 燃費の出る区間。古い順 */
  readonly intervals: readonly FuelInterval[];
  readonly economy: FuelEconomy | undefined;
  /** 1 L の値段。古い順 */
  readonly literPrices: readonly {
    readonly id: string;
    readonly on: CalendarDate;
    readonly price: number;
  }[];
  /** 安い順 */
  readonly shops: readonly CarLogShop[];
  /** 新しい月から */
  readonly months: readonly CarLogMonth[];
  /** 年ごとの合計にまとめてあって、上のどれにも入っていない給油の数 */
  readonly folded: number;
  /** やった記録が上限まであり、古いものが外れているかもしれない */
  readonly isCareFull: boolean;
  /** 先の日付なので、入れていない記録の数 */
  readonly future: number;
}

/** 記録のある車か。年ごとの合計だけが残っているときも、見せるものがある */
export const hasCarLog = (product: AnyProduct): boolean =>
  accepts(kindOf(product), 'fuel') &&
  [product.fuel, product.careLog, product.fuelYears].some((list) => (list ?? []).length > 0);

const firstOfMonth = (date: CalendarDate) => `${date.slice(0, 8)}01` as CalendarDate;
const firstOfYear = (date: CalendarDate) => `${date.slice(0, 5)}01-01` as CalendarDate;
const sumOf = (values: readonly number[]): number => values.reduce((sum, value) => sum + value, 0);
type Priced = { readonly price?: number };
const pricesOf = (list: readonly Priced[]): number[] =>
  list.map(({ price }) => price).filter(isPrice);
const totalOf = (list: readonly Priced[]): number | undefined => {
  const prices = pricesOf(list);
  return prices.length === 0 ? undefined : sumOf(prices);
};

export function carLog(product: AnyProduct, today: CalendarDate, period: CarLogPeriod): CarLog {
  const start =
    period === 'year' ? addMonths(firstOfMonth(today), 1 - RULES.yearMonths) : undefined;
  const isWithin = ({ on }: { readonly on: CalendarDate }) =>
    on <= today && (start === undefined || on >= start);
  const allFills = fillsOf(product);
  const allRecords = careLogOf(product);
  const [fills, records] = [allFills.filter(isWithin), allRecords.filter(isWithin)];
  const steady = steadyReadings(product, today);
  const readings = steady.filter(isWithin);
  const intervals = fuelIntervals(product, today).filter(({ to }) => isWithin({ on: to }));
  const [fuel, care] = [totalOf(fills), totalOf(records)];
  const distance = (readings.at(-1)?.odometer ?? 0) - (readings[0]?.odometer ?? 0);

  // 手放した車は、手放した日で数え終える
  const lastOn = [product.disposedOn, fills.at(-1)?.on, records.at(-1)?.on]
    .filter((on) => on !== undefined)
    .reduce<CalendarDate | undefined>((last, on) => (last && last > on ? last : on), undefined);
  const end = product.disposedOn === undefined || !lastOn || lastOn > today ? today : lastOn;

  const folded = fuelYearsOf(product).filter(
    // まとめるのは古い順なので、期間のはじめより前の給油が残っていれば、期間の中は欠けていない
    ({ year }) =>
      start === undefined ||
      (year >= Number(start.slice(0, 4)) && !allFills.some(({ on }) => on < start)),
  );
  return {
    spent:
      fuel === undefined && care === undefined ? undefined : { fuel: fuel ?? 0, care: care ?? 0 },
    unpriced: fills.length - pricesOf(fills).length,
    distance: distance > 0 ? distance : undefined,
    perKm: perKmOf(fills, records, steady),
    monthly: monthlyOf({ allFills, allRecords, fuel, care, start, end }),
    bars: barsOf(fills, records, end),
    intervals,
    economy: fuelEconomy(intervals),
    literPrices: fills.flatMap((fill) => {
      const price = literPrice(fill);
      return price === undefined ? [] : [{ id: fill.id, on: fill.on, price }];
    }),
    shops: shopsOf(fills),
    months: monthsOf(fills, records, intervals),
    folded: sumOf(folded.map(({ count }) => count)),
    isCareFull: allRecords.length >= MAX_CARE_RECORDS,
    future: [...allFills, ...allRecords].filter(({ on }) => on > today).length,
  };
}

/**
 * 1 km あたりの額。給油の分とメンテの分を、それぞれ同じ間の距離で割って足す。
 * - 間は、つじつまの合う距離の入った、はじめの給油から終わりの給油まで。はじめの給油は、その前に走った分なので
 *   入れない。買ったときの距離や、給油を付け始める前のメンテの距離から数えると、額だけが欠けて小さく出る
 * - 金額の欠けた給油は、その前後の給油の間ごと、額と距離の両方から外す
 */
function perKmOf(
  fills: readonly Fill[],
  records: readonly CareRecord[],
  steady: ReturnType<typeof steadyReadings>,
): number | undefined {
  const known = new Set(steady.map(({ on, odometer }) => `${on} ${String(odometer)}`));
  const marks = fills.flatMap(({ on, odometer }, index) =>
    odometer !== undefined && known.has(`${on} ${String(odometer)}`)
      ? [{ on, odometer, index }]
      : [],
  );
  const [first, last] = [marks[0], marks.at(-1)];
  if (!first || !last || daysBetween(first.on, last.on) < RULES.minDays) return undefined;
  let [paid, driven] = [0, 0];
  for (const [place, to] of marks.entries()) {
    const from = marks[place - 1];
    if (!from) continue;
    const between = fills.slice(from.index + 1, to.index + 1);
    const prices = pricesOf(between);
    if (prices.length < between.length) continue;
    paid += sumOf(prices);
    driven += to.odometer - from.odometer;
  }
  if (driven <= 0) return undefined;
  const cared = sumOf(pricesOf(records.filter(({ on }) => on > first.on && on <= last.on)));
  return paid / driven + cared / (last.odometer - first.odometer);
}

/**
 * 1 か月あたりの額。給油とメンテを、それぞれ記録のある月数で割って足す。まとめて外れた古い給油の間まで
 * 数えると小さく出るので、給油は、残っているいちばん古いものから数える。1 か月に満たなければ 1 か月とする
 */
function monthlyOf({
  allFills,
  allRecords,
  fuel,
  care,
  start,
  end,
}: {
  allFills: readonly Fill[];
  allRecords: readonly CareRecord[];
  fuel: number | undefined;
  care: number | undefined;
  start: CalendarDate | undefined;
  end: CalendarDate;
}): number | undefined {
  if (fuel === undefined && care === undefined) return undefined;
  const firstFill = allFills[0]?.on;
  const firstPaid = allRecords.find(({ price }) => isPrice(price))?.on;
  const monthsSince = (...firsts: (CalendarDate | undefined)[]) => {
    const [on = end] = firsts.filter((first) => first !== undefined).sort();
    const from = start !== undefined && on < start ? start : on;
    return Math.max(1, (daysBetween(from, end) + 1) / DAYS_IN_MONTH);
  };
  return toYen(
    (fuel ?? 0) / monthsSince(firstFill) + (care ?? 0) / monthsSince(firstFill, firstPaid),
  );
}

/** 金額のある、はじめの月から終わりまで。間の、何も払っていない月も入れる */
function barsOf(
  fills: readonly Fill[],
  records: readonly CareRecord[],
  end: CalendarDate,
): CarLog['bars'] {
  const paid = (list: readonly { readonly on: CalendarDate; readonly price?: number }[]) =>
    list.flatMap(({ on, price }) => (isPrice(price) ? [{ on, price }] : []));
  const [fuel, care] = [paid(fills), paid(records)];
  const [first] = [...fuel, ...care].map(({ on }) => on).sort();
  if (first === undefined) return { unit: 'month', list: [] };
  const isMonthly = calendarMonthsBetween(first, end) < RULES.maxMonthBars;
  const [floor, step] = isMonthly ? ([firstOfMonth, 1] as const) : ([firstOfYear, 12] as const);
  const sums = new Map<CalendarDate, { fuel: number; care: number }>();
  for (let from = floor(first); from <= end; from = addMonths(from, step)) {
    sums.set(from, { fuel: 0, care: 0 });
  }
  for (const [name, list] of [
    ['fuel', fuel],
    ['care', care],
  ] as const) {
    for (const { on, price } of list) {
      const sum = sums.get(floor(on));
      if (sum) sum[name] += price;
    }
  }
  return {
    unit: isMonthly ? 'month' : 'year',
    list: [...sums].map(([from, sum]) => ({ from, ...sum })),
  };
}

function shopsOf(fills: readonly Fill[]): CarLogShop[] {
  const shops = new Map<string, { name: string; count: number; price: number; quantity: number }>();
  for (const fill of fills) {
    const name = oneLine(fill.shop ?? '').trim();
    if (name === '' || literPrice(fill) === undefined) continue;
    const { price = 0, quantity = 0 } = fill;
    const key = nameKey(name);
    const shop = shops.get(key);
    shops.set(key, {
      name,
      count: (shop?.count ?? 0) + 1,
      price: (shop?.price ?? 0) + price,
      quantity: (shop?.quantity ?? 0) + quantity,
    });
  }
  return [...shops.values()]
    .map(({ name, count, price, quantity }) => ({ name, count, perLiter: price / quantity }))
    .sort((a, b) => a.perLiter - b.perLiter || b.count - a.count);
}

function monthsOf(
  fills: readonly Fill[],
  records: readonly CareRecord[],
  intervals: readonly FuelInterval[],
): CarLogMonth[] {
  const ended = new Map(intervals.map((interval) => [interval.id, interval]));
  const cared = new Map<CalendarDate, [CareRecord, ...CareRecord[]]>();
  for (const record of records) {
    const sameDay = cared.get(record.on);
    if (sameDay) sameDay.push(record);
    else cared.set(record.on, [record]);
  }
  const rows: (CarLogRow & { readonly on: CalendarDate })[] = [
    ...[...cared].map(([on, list]) => ({
      ...{ type: 'care' as const, on, records: list },
      price: totalOf(list),
    })),
    ...[...fills]
      .reverse()
      .map((fill) => ({ type: 'fuel' as const, on: fill.on, fill, interval: ended.get(fill.id) })),
  ].sort((a, b) => (a.on > b.on ? -1 : a.on < b.on ? 1 : 0));
  const months = new Map<CalendarDate, CarLogRow[]>();
  for (const { on, ...row } of rows) {
    // メンテの行の `on` は、画面でも使う
    const shown = row.type === 'care' ? { ...row, on } : row;
    const list = months.get(firstOfMonth(on));
    if (list) list.push(shown);
    else months.set(firstOfMonth(on), [shown]);
  }
  return [...months].map(([month, list]) => ({
    month,
    price: totalOf(
      list.flatMap((row): readonly Priced[] => (row.type === 'fuel' ? [row.fill] : row.records)),
    ),
    perLiter: fuelEconomy(
      list.flatMap((row) => (row.type === 'fuel' && row.interval ? [row.interval] : [])),
    )?.perLiter,
    rows: list,
  }));
}
