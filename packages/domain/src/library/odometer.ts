import { addDays, type CalendarDate, daysBetween } from './calendar-date.ts';
import { accepts, kindOf } from './kinds.ts';
import { MAX_ODOMETER, type NewerProduct, type Product } from './product.ts';

// 走行距離から、最近の走り方を見積もる (docs/care.md)。やった記録と、給油の距離も使う

/** しきい値。仮の値なので、変えるときはここだけを直す */
const RULES = {
  /** n 日後までに走れる距離は、slack + perDay × n (km)。これより増えていれば、どちらかが打ちまちがい */
  slack: 1000,
  perDay: 500,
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
 * 日付の順に減らずに増えていく、いちばん長い並びを使う。同じ長さなら、新しいほう。
 * 上限を超えて入った数百回の記録でも重くならないように、すべての組は比べない
 */
export function steadyReadings(
  product: Product | NewerProduct,
  today: CalendarDate,
): readonly OdometerReading[] {
  const readings = readingsOf(product).filter(({ on }) => on <= today);
  const [first] = readings;
  if (!first) return [];
  const count = readings.length;
  const ends = new ChainEnds(readings.map(({ odometer }) => odometer));
  const previous: number[] = [];
  let last = { length: 0, index: -1 };
  for (const [index, { on, odometer }] of readings.entries()) {
    // つながるのは、距離が減らず、`lead` が slack より多く増えないもの
    const lead = odometer - RULES.perDay * daysBetween(first.on, on);
    const before = ends.best(odometer, lead - RULES.slack);
    const length = Math.floor(before / count) + 1;
    previous.push(before === 0 ? -1 : count - 1 - (before % count));
    // 長さと番号を 1 つの数にする。大きいほうが、長いか、同じ長さなら古い
    ends.add(odometer, { lead, rank: length * count + (count - 1 - index) });
    if (length >= last.length) last = { length, index };
  }
  const steady: OdometerReading[] = [];
  for (let { index } = last; index >= 0; index = previous[index] ?? -1) {
    const reading = readings[index];
    if (reading) steady.push(reading);
  }
  return steady.reverse();
}

interface ChainEnd {
  /** はじめの日から 1 日に perDay ずつ進む車より、どれだけ先か (km) */
  readonly lead: number;
  readonly rank: number;
}

/**
 * 並びの終わりを、距離と `lead` で引く。距離の順の Fenwick 木で、節ごとに、`lead` の大きい順に、
 * それより `rank` の大きいものだけを残す
 */
class ChainEnds {
  readonly #places: ReadonlyMap<number, number>;
  readonly #nodes: ChainEnd[][];

  constructor(odometers: readonly number[]) {
    const sorted = [...new Set(odometers)].sort((a, b) => a - b);
    this.#places = new Map(sorted.map((odometer, index) => [odometer, index + 1]));
    this.#nodes = Array.from({ length: sorted.length + 1 }, () => []);
  }

  add(odometer: number, end: ChainEnd): void {
    for (let at = this.#placeOf(odometer); at < this.#nodes.length; at += at & -at) {
      const ends = this.#nodes[at] ?? [];
      const from = countFrom(ends, end.lead);
      if ((ends[from - 1]?.rank ?? -1) > end.rank) continue;
      let to = from;
      while ((ends[to]?.rank ?? Infinity) < end.rank) to += 1;
      ends.splice(from, to - from, end);
    }
  }

  /** 距離が odometer までで、`lead` が least からのうち、いちばん大きい `rank`。なければ 0 */
  best(odometer: number, least: number): number {
    let best = 0;
    for (let at = this.#placeOf(odometer); at > 0; at -= at & -at) {
      const ends = this.#nodes[at] ?? [];
      best = Math.max(best, ends[countFrom(ends, least) - 1]?.rank ?? 0);
    }
    return best;
  }

  #placeOf(odometer: number): number {
    const place = this.#places.get(odometer);
    if (place === undefined) throw new Error('unknown odometer');
    return place;
  }
}

/** `lead` が least からのものの数。`ends` は、`lead` の大きい順 */
function countFrom(ends: readonly ChainEnd[], least: number): number {
  let [low, high] = [0, ends.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((ends[middle]?.lead ?? -Infinity) >= least) low = middle + 1;
    else high = middle;
  }
  return low;
}

function follows(from: OdometerReading, to: OdometerReading): boolean {
  const distance = to.odometer - from.odometer;
  return distance >= 0 && distance <= RULES.slack + RULES.perDay * daysBetween(from.on, to.on);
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
  const [recent, apartBy] = [
    addDays(newest.on, -RULES.recentDays),
    addDays(newest.on, -RULES.minDays),
  ];
  const apart = readings.filter(({ on }) => on <= apartBy);
  const from = apart.find(({ on }) => on >= recent) ?? apart.at(-1);
  if (!from || newest.odometer === from.odometer) return undefined;
  return (newest.odometer - from.odometer) / daysBetween(from.on, newest.on);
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
