import { type CalendarDate, daysBetween } from './calendar-date.ts';
import { accepts, kindOf } from './kinds.ts';
import { MAX_ODOMETER, type NewerProduct, type Product } from './product.ts';

// 走行距離から、最近の走り方を見積もる (docs/care.md)。やった記録と、給油の距離も使う

/** しきい値。仮の値なので、変えるときはここだけを直す */
const RULES = {
  /** ある日から days 日後までに走れる距離 (km)。これより増えていれば、どちらかが打ちまちがい */
  farthest: (days: number) => 1000 + 500 * days,
  /** 走り方を見るのに要る、2 つの記録の間の日数 */
  minDays: 30,
  /** 「最近」とみなす日数 */
  recentDays: 365,
} as const;

export interface OdometerReading {
  readonly on: CalendarDate;
  readonly odometer: number;
}

export const isOdometer = (odometer: number | undefined): odometer is number =>
  Number.isInteger(odometer) && Number(odometer) >= 0 && Number(odometer) <= MAX_ODOMETER;

/** 入っている走行距離。古い順で、同じ日なら小さい順。車でなければ空 */
function readingsOf(
  product: Product | NewerProduct,
  exceptId?: string,
): readonly OdometerReading[] {
  if (!accepts(kindOf(product), 'vehicle')) return [];
  const { purchasedOn, vehicle, careLog = [], fuel = [] } = product;
  return [
    { on: purchasedOn, odometer: vehicle?.odometer },
    ...[...careLog, ...fuel].filter(({ id }) => id !== exceptId),
  ]
    .flatMap(({ on, odometer }) =>
      on !== undefined && isOdometer(odometer) ? [{ on, odometer }] : [],
    )
    .sort((a, b) => (a.on < b.on ? -1 : a.on > b.on ? 1 : a.odometer - b.odometer));
}

/**
 * 今日までの走行距離のうち、つじつまの合うもの。距離が戻ったり、急に増えたりする打ちまちがいを除くため、
 * 日付の順に減らずに増えていく、いちばん長い並びを使う。同じ長さなら、新しいほう
 */
export function steadyReadings(
  product: Product | NewerProduct,
  today: CalendarDate,
): readonly OdometerReading[] {
  const readings = readingsOf(product).filter(({ on }) => on <= today);
  const chains: { readonly length: number; readonly previous: number }[] = [];
  let last = -1;
  for (const [index, reading] of readings.entries()) {
    let best = { length: 1, previous: -1 };
    for (const [before, chain] of chains.entries()) {
      const from = readings[before];
      if (from && chain.length >= best.length && follows(from, reading)) {
        best = { length: chain.length + 1, previous: before };
      }
    }
    chains.push(best);
    if (best.length >= (chains[last]?.length ?? 0)) last = index;
  }
  const steady: OdometerReading[] = [];
  for (let index = last; index >= 0; index = chains[index]?.previous ?? -1) {
    const reading = readings[index];
    if (reading) steady.unshift(reading);
  }
  return steady;
}

function follows(from: OdometerReading, to: OdometerReading): boolean {
  const distance = to.odometer - from.odometer;
  return distance >= 0 && distance <= RULES.farthest(daysBetween(from.on, to.on));
}

/**
 * 最近の、1 日に走る距離 (km)。いちばん新しい記録と、その前の 1 年の、いちばん古い記録から求める。
 * 1 年の間になければ、その前の、いちばん新しい記録を使う
 * @param readings `steadyReadings` の返したもの
 * @returns 30 日以上あいた 2 つがないか、走っていなければ undefined
 */
export function dailyDistance(readings: readonly OdometerReading[]): number | undefined {
  const newest = readings.at(-1);
  if (!newest) return undefined;
  const daysTo = ({ on }: OdometerReading) => daysBetween(on, newest.on);
  const apart = readings.filter((reading) => daysTo(reading) >= RULES.minDays);
  const from = apart.find((reading) => daysTo(reading) <= RULES.recentDays) ?? apart.at(-1);
  if (!from || newest.odometer === from.odometer) return undefined;
  return (newest.odometer - from.odometer) / daysTo(from);
}

/**
 * 入れようとしている走行距離と、つじつまの合わない記録。打ちまちがいかを、人に確かめるのに使う
 * @param entry `id` は、直している記録の ID。その記録とは比べない
 * @returns いちばん日付の近いもの。なければ undefined
 */
export function odometerMismatch(
  product: Product | NewerProduct,
  { id, on, odometer }: OdometerReading & { readonly id?: string | undefined },
): OdometerReading | undefined {
  const entry = { on, odometer };
  const wrong = readingsOf(product, id).filter((other) =>
    other.on === on
      ? !follows(entry, other) && !follows(other, entry)
      : other.on < on
        ? !follows(other, entry)
        : !follows(entry, other),
  );
  const distanceTo = (other: OdometerReading) => Math.abs(daysBetween(other.on, on));
  return wrong.sort((a, b) => distanceTo(a) - distanceTo(b))[0];
}
