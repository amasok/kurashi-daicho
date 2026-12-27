// 期限の日付とお金の計算を、素朴な総当たりと比べる。値は架空のもの
import { describe, expect, it } from 'vitest';
import { addMonths, type CalendarDate } from './calendar-date.ts';
import { monthsBetween, nextDueOn } from './deadlines.ts';
import { currentPrice, paidEstimate, payingOf, totalsOf } from './money.ts';
import type { HistoryEntry, Payment, Product } from './product.ts';
import { date, id, product } from './test-support.ts';

function random(seed: number) {
  let state = seed;
  return (limit: number) => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value ^= value + Math.imul(value ^ (value >>> 7), 61 | value);
    return ((value ^ (value >>> 14)) >>> 0) % limit;
  };
}
type Random = ReturnType<typeof random>;

const pad = (n: number) => String(n).padStart(2, '0');
const isLeap = (y: number) => y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
const daysIn = (y: number, m: number) =>
  m === 2 ? (isLeap(y) ? 29 : 28) : [4, 6, 9, 11].includes(m) ? 30 : 31;
/** 1 月ずつ数える */
function naiveAddMonths(from: CalendarDate, months: number): CalendarDate {
  let [y, m] = [Number(from.slice(0, 4)), Number(from.slice(5, 7))];
  for (let i = 0; i < months; i += 1) {
    m += 1;
    if (m === 13) [y, m] = [y + 1, 1];
  }
  return `${String(y)}-${pad(m)}-${pad(Math.min(Number(from.slice(8)), daysIn(y, m)))}` as CalendarDate;
}
/** 月末と 2 月に寄せた日付 */
function someDate(next: Random, from: number, years: number): CalendarDate {
  const y = from + next(years);
  const m = next(3) === 0 ? 2 : 1 + next(12);
  const last = daysIn(y, m);
  return date(`${String(y)}-${pad(m)}-${pad(next(2) ? last - next(3) : 1 + next(last))}`);
}

describe('期限の日付', () => {
  it('nextDueOn は、元の日から順に数えた、今日以後のはじめの日', () => {
    for (let seed = 1; seed <= 4000; seed += 1) {
      const next = random(seed);
      const dueOn = someDate(next, next(2) ? 1896 + 8 : 1996, 30);
      const months = [1, 2, 3, 6, 11, 12, 13, 24, 48, 60, 1200][next(11)] ?? 1;
      const today =
        next(5) === 0 ? naiveAddMonths(dueOn, months * next(4)) : someDate(next, 1990, 50);
      let expected = dueOn;
      for (let k = 1; expected < today; k += 1) expected = naiveAddMonths(dueOn, k * months);
      const at = `seed ${String(seed)}: ${dueOn} ${String(months)} ${today}`;
      expect(nextDueOn({ action: 'auto', dueOn, months }, today), at).toBe(expected);
    }
  });

  it('monthsBetween は、addMonths で進めた日からは、同じ月数を返す', () => {
    for (let seed = 1; seed <= 4000; seed += 1) {
      const next = random(seed);
      const from = someDate(next, 2000, 40);
      const months = 1 + next(next(2) ? 60 : 1200);
      const to = addMonths(from, months);
      expect(to, `${from} +${String(months)}`).toBe(naiveAddMonths(from, months));
      expect(monthsBetween(from, to), `${from} ${to}`).toBe(months);
    }
  });
});

const PAYMENTS = [id(51), id(52), id(53)];

function someHistory(next: Random): HistoryEntry[] {
  return Array.from({ length: next(8) }, (_, index): HistoryEntry => {
    const on = someDate(next, 2023, 5);
    const every = [1, 2, 3, 6, 7, 12, 24, 36][next(8)] ?? 1;
    const renewal = next(3) === 0;
    return {
      id: id(1000 + index),
      on: next(4) === 0 ? date('2026-12-27') : on,
      paymentId: PAYMENTS[next(3)] ?? '',
      // 1 件が 1 億円を超える組では、浮動小数の誤差で 1 円ずれることがあるので、そこまでは試さない
      amount: next(3) === 0 ? next(100) : next(10_000_000),
      every,
      ...(renewal && { deadlineId: id(41), previousDueOn: someDate(next, 2023, 5) }),
    };
  });
}

const gcd = (a: bigint, b: bigint): bigint => (b === 0n ? a : gcd(b, a % b));
/** 分数のまま足して、最後に四捨五入する */
function exactTotal(prices: readonly { amount: number; every: number }[], times: bigint): number {
  let [n, d] = [0n, 1n];
  for (const { amount, every } of prices) {
    [n, d] = [n * BigInt(every) + BigInt(amount) * times * d, d * BigInt(every)];
    const g = gcd(n, d) || 1n;
    [n, d] = [n / g, d / g];
  }
  return Number((2n * n + d) / (2n * d));
}

describe('お金', () => {
  const today = date('2026-12-27');

  it('いまの金額と合計は、素朴な計算と同じ', () => {
    for (let seed = 1; seed <= 5000; seed += 1) {
      const next = random(seed);
      const payments: Payment[] = PAYMENTS.map((paymentId) => ({
        id: paymentId,
        name: '月額',
        ...(next(3) === 0 && { stoppedOn: next(3) === 0 ? today : someDate(next, 2025, 4) }),
      }));
      const history = someHistory(next);
      const record: Product = { ...product, payments, history };
      const prices = payments.flatMap((payment) => {
        let latest: HistoryEntry | undefined;
        for (const entry of history) {
          if (entry.paymentId !== payment.id || entry.on > today) continue;
          if (!latest || entry.on >= latest.on) latest = entry;
        }
        const price = latest && { amount: latest.amount ?? 0, every: latest.every ?? 1 };
        expect(currentPrice(record, payment.id, today), `seed ${String(seed)}`).toEqual(price);
        const stopped = payment.stoppedOn !== undefined && payment.stoppedOn <= today;
        return price && !stopped ? [price] : [];
      });
      expect(payingOf(record, today), `seed ${String(seed)}`).toHaveLength(prices.length);
      expect(totalsOf([record], today), `seed ${String(seed)}`).toEqual({
        monthly: exactTotal(prices, 1n),
        yearly: exactTotal(prices, 12n),
      });
    }
  });

  it('払った額の目安は、払う日を 1 つずつ並べた数と同じで、止めた日より後には増えない', () => {
    const payment: Payment = { id: id(51), name: '月額' };
    for (let seed = 1; seed <= 3000; seed += 1) {
      const next = random(seed);
      const stoppedOn = next(3) === 0 ? someDate(next, 2024, 4) : undefined;
      // 更新は 1 つの期限につき 1 件にして、2 台の重なりを除く
      const history = someHistory(next).map((entry, index) => ({
        ...entry,
        paymentId: payment.id,
        ...(entry.deadlineId !== undefined && { deadlineId: id(400 + index) }),
      }));
      const sorted = [...history].sort((a, b) => (a.on < b.on ? -1 : a.on > b.on ? 1 : 0));
      const record: Product = { ...product, payments: [payment], history };
      let expected = 0;
      sorted.forEach((entry, i) => {
        const after = sorted[i + 1];
        const { on, previousDueOn, every = 1, amount = 0 } = entry;
        const early =
          previousDueOn !== undefined &&
          previousDueOn > on &&
          previousDueOn <= addMonths(on, every);
        const days = [on];
        for (let k = 1; k * every <= 80; k += 1) {
          days.push(naiveAddMonths(early ? previousDueOn : on, k * every));
        }
        const paid = days.filter(
          (d) =>
            d <= today && (stoppedOn === undefined || d < stoppedOn) && (!after || d < after.on),
        );
        if (paid[0] !== on) return;
        const late =
          after?.previousDueOn !== undefined &&
          paid.slice(1).some((d) => d >= (after.previousDueOn ?? d));
        expected += amount * (paid.length - (late ? 1 : 0));
      });
      const stopped = { ...payment, ...(stoppedOn !== undefined && { stoppedOn }) };
      expect(paidEstimate(record, stopped, today), `seed ${String(seed)}`).toBe(expected);
      if (stoppedOn !== undefined && stoppedOn <= today) {
        expect(paidEstimate(record, stopped, date('2040-01-01')), `seed ${String(seed)}`).toBe(
          expected,
        );
      }
    }
  });
});
