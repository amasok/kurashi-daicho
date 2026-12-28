import { addMonths, type CalendarDate } from './calendar-date.ts';
import { toYen } from './money.ts';
import { MAX_PRICE } from './product.ts';

// 消耗品と定期メンテで、同じに求めるもの。しきい値は仮の値なので、変えるときはここだけを直す

const RULES = {
  /** 「そろそろ」にするのは、目安の何日前からか */
  soonDays: 7,
  /** 間隔が短いものは、間隔をこれで割った日数の前から */
  soonDivisor: 5,
  /** 月の平均を出す、直近の月数 */
  months: 6,
} as const;

/** 見込みの日数の上限。日付のまちがいや極端な値で、暦に収まらない日を出さない */
const MAX_EXPECTED_DAYS = 3650;

/** 見込みの日数を、1 日から 10 年に収める */
export const withinDays = (days: number): number => Math.min(MAX_EXPECTED_DAYS, Math.max(1, days));

/** 「そろそろ」にするのは、目安の何日前からか */
export const soonLead = (expectedDays: number): number =>
  Math.min(RULES.soonDays, Math.floor(expectedDays / RULES.soonDivisor));

export const isPrice = (price: number | undefined): price is number =>
  Number.isInteger(price) && Number(price) >= 0 && Number(price) <= MAX_PRICE;

export interface Spending {
  /** 月の平均 (円) */
  readonly monthly: number;
  /** 何か月分の平均か。1 から 6 */
  readonly months: number;
}

/** 月の平均に入れるのは、この日より後 */
export const spendingAfter = (today: CalendarDate, months: number): CalendarDate =>
  addMonths(today, -months);

/**
 * 直近 6 か月に払った額の、月の平均。はじめの記録から 6 か月たっていなければ、たった月数で割り、
 * 1 か月に満たない分は 1 か月と数える
 * @param paid 今日までに払ったもの
 * @returns 1 つもなければ undefined
 */
export function recentSpending(
  paid: readonly { readonly on: CalendarDate; readonly price: number }[],
  today: CalendarDate,
): Spending | undefined {
  if (paid.length === 0) return undefined;
  const isAllWithin = (months: number) => {
    const from = spendingAfter(today, months);
    return paid.every(({ on }) => on > from);
  };
  let months = 1;
  while (months < RULES.months && !isAllWithin(months)) months += 1;
  const from = spendingAfter(today, months);
  const total = paid.reduce((sum, { on, price }) => (on > from ? sum + price : sum), 0);
  return { monthly: toYen(total / months), months };
}
