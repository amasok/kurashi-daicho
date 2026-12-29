// ローンの返済の目安を、壊しにいくテスト。別に書いた素朴な計算と突き合わせる。製品と金額は架空のもの
import { describe, expect, it, vi } from 'vitest';
import { addMonths, type CalendarDate } from './calendar-date.ts';
import { loanEstimate, type LoanEstimate, MAX_LOAN_ROUNDS } from './loan.ts';
import { paidEstimate, paymentDays } from './money.ts';
import type { HistoryEntry, Payment, Product } from './product.ts';
import { date, id, product } from './test-support.ts';

const calls = vi.hoisted(() => ({ addMonths: 0 }));
vi.mock('./calendar-date.ts', async (original) => {
  const real = await original<typeof import('./calendar-date.ts')>();
  return {
    ...real,
    addMonths: (from: CalendarDate, months: number) => {
      calls.addMonths += 1;
      return real.addMonths(from, months);
    },
  };
});

const PAY = id(51);
const DEADLINE = id(61);

/** `Date` で数える、月の足し算 */
function later(from: string, months: number): CalendarDate {
  const [year = 0, month = 0, day = 0] = from.split('-').map(Number);
  const last = new Date(Date.UTC(year, month + months, 0)).getUTCDate();
  return new Date(Date.UTC(year, month - 1 + months, Math.min(day, last)))
    .toISOString()
    .slice(0, 10) as CalendarDate;
}

describe('月の足し算', () => {
  it('うるう年・月末・100 年ごとの年で、`Date` と同じ', () => {
    const years = [1900, 1999, 2000, 2023, 2024, 2096, 2100, 2400, 2999];
    const wrong: string[] = [];
    for (const year of years) {
      for (let month = 1; month <= 12; month += 1) {
        for (const day of [1, 9, 10, 27, 28, 29, 30, 31]) {
          const made = new Date(Date.UTC(year, month - 1, day));
          if (made.getUTCMonth() !== month - 1) continue;
          const from = made.toISOString().slice(0, 10) as CalendarDate;
          for (const months of [0, 1, 2, 3, 11, 12, 13, 48, 1199, 1200, 2400]) {
            if (addMonths(from, months) !== later(from, months)) {
              wrong.push(`${from} + ${String(months)}`);
            }
          }
        }
      }
    }
    expect(wrong).toEqual([]);
  });
});

/** 払う日。決まりどおりに、1 回ずつ素朴に数える */
function* referenceDays(record: Product, payment: Payment, until: string) {
  const amounts = (record.history ?? [])
    .filter((entry) => entry.paymentId === payment.id)
    .toSorted((a, b) => a.on.localeCompare(b.on));
  const renewalKey = (entry: HistoryEntry) =>
    entry.deadlineId && entry.previousDueOn ? entry.previousDueOn : entry.id;
  const shown = amounts.filter((entry) =>
    amounts.every((other) => renewalKey(other) !== renewalKey(entry) || other.id >= entry.id),
  );
  for (const [index, entry] of shown.entries()) {
    const next = shown[index + 1];
    const { amount = 0, every = 1, on: from, previousDueOn } = entry;
    const isPaid = (on: string) =>
      on <= until &&
      (payment.stoppedOn === undefined || on < payment.stoppedOn) &&
      (record.disposedOn === undefined || on < record.disposedOn) &&
      (next === undefined || on < next.on);
    if (!isPaid(from)) continue;
    yield { on: from, amount, every };
    const isEarly =
      previousDueOn !== undefined && previousDueOn > from && previousDueOn <= later(from, every);
    const start = isEarly ? previousDueOn : from;
    let before = '';
    for (let round = 1; ; round += 1) {
      const on = later(start, round * every);
      if (!isPaid(on)) break;
      const due = next?.previousDueOn;
      const isLate = due !== undefined && on >= due && (round === 1 || before < due);
      before = on;
      if (!isLate) yield { on, amount, every };
    }
  }
}

function daysUntil(record: Product, payment: Payment, until: string) {
  return [...referenceDays(record, payment, until)];
}

type Repaying = Extract<LoanEstimate, { status: 'repaying' }>;

/** 返済の目安を、ふつうの BigInt で */
function referenceEstimate(record: Product, payment: Payment, today: string): LoanEstimate {
  const loan = payment.loan ?? expect.fail('ローンでない');
  if (loan.on > today) return { status: 'unknown', problem: 'future' };
  let balance = BigInt(loan.balance);
  if (balance === 0n) return { status: 'finished', endedOn: undefined };
  let coming: Pick<Repaying, 'balance' | 'next'> | undefined;
  const stuck = (problem: 'not-decreasing' | 'too-many-rounds'): LoanEstimate =>
    coming ? { status: 'repaying', ...coming, endsOn: undefined } : { status: 'unknown', problem };
  let index = -1;
  for (const { on, amount, every } of referenceDays(record, payment, '2999-12-31')) {
    if (on <= loan.on) continue;
    index += 1;
    if (index >= MAX_LOAN_ROUNDS) return stuck('too-many-rounds');
    const interest = (balance * BigInt(loan.rate) * BigInt(every)) / 1_200_000n;
    if (BigInt(amount) <= interest) return stuck('not-decreasing');
    let principal = BigInt(amount) - interest;
    if (principal > balance) principal = balance;
    if (on >= today && !coming) {
      coming = {
        balance: Number(balance),
        next: { on, principal: Number(principal), interest: Number(interest) },
      };
    }
    balance -= principal;
    if (balance === 0n) {
      return coming
        ? { status: 'repaying', ...coming, endsOn: on }
        : { status: 'finished', endedOn: on };
    }
  }
  if (coming) return { status: 'repaying', ...coming, endsOn: undefined };
  if (!record.history?.length) return { status: 'unknown', problem: 'no-price' };
  return { status: 'stopped', balance: Number(balance) };
}

/** 毎回同じ並びになる乱数 */
function randomFrom(seed: number) {
  let state = seed;
  const next = () => {
    state = (state * 48_271) % 2_147_483_647;
    return state / 2_147_483_647;
  };
  const below = (limit: number) => Math.floor(next() * limit);
  const pick = <T>(values: readonly T[]): T => values[below(values.length)] as T;
  return { next, below, pick };
}

const shift = (from: string, days: number) =>
  new Date(Date.parse(from) + days * 86_400_000).toISOString().slice(0, 10) as CalendarDate;

function scenario(seed: number) {
  const { next, below, pick } = randomFrom(seed);
  let on: string = `${String(2019 + below(8))}-${pick(['01', '02', '03', '08', '12'])}-${pick(['01', '15', '28'])}`;
  if (next() < 0.4) on = shift(`${on.slice(0, 7)}-28`, below(4));
  const history: HistoryEntry[] = [];
  const count = next() < 0.03 ? 0 : 1 + below(4);
  for (let index = 0; index < count; index += 1) {
    const renewal =
      next() < 0.35
        ? {
            deadlineId: DEADLINE,
            previousDueOn: shift(on, pick([-45, -10, -1, 0, 1, 10, 40, 400])),
          }
        : {};
    const entry = {
      ...{ id: id(1000 + below(1000) * 10 + index), on: date(on), paymentId: PAY },
      amount: pick([1, 500, 30_000, 80_000, 250_000, 2_000_000]) + index,
      every: pick([1, 1, 1, 2, 3, 6, 12]),
      ...renewal,
    };
    history.push(entry);
    // 同じ期限を、2 台が違う金額で更新した
    if ('previousDueOn' in renewal && next() < 0.2) {
      history.push({ ...entry, id: id(100 + index), amount: entry.amount + 7 });
    }
    on = shift(on, pick([0, 1, 30, 31, 59, 200, 700]));
  }
  const loanOn = shift(history[0]?.on ?? on, pick([-400, -1, 0, 1, 31, 60, 365, 1000]));
  let payment: Payment = {
    ...{ id: PAY, name: '住宅ローン' },
    loan: {
      balance: pick([0, 1, 1000, 100_000, 5_000_000, 30_000_000, 999_999_999]),
      rate: pick([0, 1, 475, 1235, 14_600, 100_000]),
      on: loanOn,
    },
  };
  let record: Product = { ...product, history };
  const days = daysUntil(record, payment, '2045-12-31');
  const near = () => shift(pick(days).on, pick([-1, 0, 0, 1]));
  if (days.length > 0 && next() < 0.3) payment = { ...payment, stoppedOn: near() };
  if (days.length > 0 && next() < 0.2) record = { ...record, disposedOn: near() };
  const today = pick([
    loanOn,
    shift(loanOn, below(800)),
    days.length > 0 ? near() : loanOn,
    date('2026-12-29'),
    date('2038-02-28'),
  ]);
  return { record: { ...record, payments: [payment] }, payment, today };
}

describe('素朴な計算との突き合わせ', () => {
  it('3,000 通りで、払う日と払った額の目安と返済の目安が同じ', () => {
    const seen = new Map<string, number>();
    for (let seed = 1; seed <= 3000; seed += 1) {
      const { record, payment, today } = scenario(seed * 7919);
      const days = daysUntil(record, payment, '2045-12-31');
      const found = [];
      for (const day of paymentDays(record, payment)) {
        if (day.on > '2045-12-31') break;
        found.push(day);
      }
      expect([seed, found]).toEqual([seed, days]);
      const after = payment.loan?.on ?? today;
      const rest = [];
      for (const day of paymentDays(record, payment, after)) {
        if (day.on > '2045-12-31') break;
        rest.push(day);
      }
      expect([seed, rest]).toEqual([seed, days.filter(({ on }) => on > after)]);
      const paid = days
        .filter(({ on }) => on <= today)
        .reduce((sum, { amount }) => sum + amount, 0);
      expect([seed, paidEstimate(record, payment, today)]).toEqual([seed, paid]);
      const estimate = loanEstimate(record, payment, today);
      const expected = referenceEstimate(record, payment, today);
      expect([seed, estimate]).toEqual([seed, expected]);
      const kind =
        expected.status === 'unknown'
          ? expected.problem
          : expected.status === 'repaying'
            ? `repaying${expected.endsOn ? '' : ' 終わりなし'}`
            : expected.status;
      seen.set(kind, (seen.get(kind) ?? 0) + 1);
    }
    // どの分かれ道も通っている (回数の上限は、下で別に見る)
    expect([...seen.keys()].sort()).toEqual([
      'finished',
      'future',
      'no-price',
      'not-decreasing',
      'repaying',
      'repaying 終わりなし',
      'stopped',
    ]);
  });
});

describe('当日の境界', () => {
  const history = [{ id: id(1), on: date('2024-01-31'), paymentId: PAY, amount: 10_000, every: 1 }];
  const loan = { balance: 100_000, on: date('2024-01-31'), rate: 0 };
  const payment: Payment = { id: PAY, name: 'ローン', loan };
  const at = (today: string, fields: Partial<Payment> = {}, others: Partial<Product> = {}) =>
    loanEstimate({ ...product, history, ...others }, { ...payment, ...fields }, date(today));

  it('残高の日 = 今日 = 返済の日なら、その回は済んだもの', () => {
    expect(at('2024-01-31')).toMatchObject({ balance: 100_000, next: { on: '2024-02-29' } });
  });

  it.each(['stoppedOn', 'disposedOn'] as const)('%s の当日の回は数えない', (name) => {
    const on = date('2024-02-29');
    const found = at(
      '2024-02-29',
      name === 'stoppedOn' ? { stoppedOn: on } : {},
      name === 'disposedOn' ? { disposedOn: on } : {},
    );
    expect(found).toEqual({ status: 'stopped', balance: 100_000 });
  });

  it('止める日が最後の返済の翌日なら、終わりの日を出し、当日なら出さない', () => {
    expect(at('2024-02-01', { stoppedOn: date('2024-12-01') })).toMatchObject({
      endsOn: '2024-11-30',
    });
    expect(at('2024-02-01', { stoppedOn: date('2024-11-30') })).toMatchObject({
      endsOn: undefined,
    });
  });

  it('最後の返済の日が今日なら、まだ返している途中', () => {
    expect(at('2024-11-30')).toEqual({
      status: 'repaying',
      balance: 10_000,
      next: { on: '2024-11-30', principal: 10_000, interest: 0 },
      endsOn: '2024-11-30',
    });
    expect(at('2024-12-01')).toEqual({ status: 'finished', endedOn: '2024-11-30' });
  });
});

describe('信用できない値', () => {
  const entry = (index: number, on: string, every: number, amount = 999_999_999): HistoryEntry => ({
    ...{ id: id(2000 + index), on: date(on), paymentId: PAY, amount, every },
  });

  it.each([
    -1,
    -0.5,
    0.1,
    1e300,
    Number.MAX_SAFE_INTEGER,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    100_001,
    1_000_000_000,
  ])('残高と金利が %s でも投げない', (value) => {
    const history = [entry(1, '2020-01-27', 1)];
    for (const fields of [{ balance: value }, { rate: value }]) {
      const loan = { balance: 1_000_000, on: date('2026-01-01'), rate: 1000, ...fields };
      const found = loanEstimate(
        { ...product, history },
        { id: PAY, name: 'a', loan },
        date('2026-12-29'),
      );
      // 上限の内側の値 (残高の 100_001 など) は、ふつうに計算する
      const max = 'rate' in fields ? 100_000 : 999_999_999;
      const isUsable = Number.isInteger(value) && value >= 0 && value <= max;
      expect(found?.status === 'unknown' && found.problem === 'broken').toBe(!isUsable);
    }
  });

  it.each([
    ['1900-01-01', 1],
    ['1900-01-31', 1200],
    ['2999-12-31', 1],
    ['2999-12-31', 1200],
    ['2026-02-28', Number.MAX_SAFE_INTEGER],
    ['2026-02-28', 0],
  ])('%s から %s か月ごとでも終わる', (on, every) => {
    const history = [entry(1, on, every, 1)];
    for (const loanOn of ['1900-01-01', '2026-12-29', '2999-12-31']) {
      const loan = { balance: 999_999_999, on: date(loanOn), rate: 0 };
      const payment = { id: PAY, name: 'a', loan };
      calls.addMonths = 0;
      expect(() =>
        loanEstimate({ ...product, history }, payment, date('2999-12-31')),
      ).not.toThrow();
      expect(calls.addMonths).toBeLessThan(3000);
    }
  });

  it('金額の記録 60 個と支払い 10 個でも、たどる回数は限られる', () => {
    const payments = Array.from({ length: 10 }, (_, index): Payment => ({
      ...{ id: id(300 + index), name: 'ローン' },
      loan: { balance: 999_999_999, on: date('1900-01-01'), rate: 0 },
    }));
    const history = payments.flatMap(({ id: paymentId }, number) =>
      Array.from({ length: 6 }, (_, index) => ({
        ...entry(number * 10 + index, `190${String(index)}-01-31`, 1, 1),
        paymentId,
      })),
    );
    const single = Array.from({ length: 60 }, (_, index) =>
      entry(index, `${String(1900 + index)}-01-31`, 1, 1),
    );
    const [first = expect.fail('なし')] = payments;
    calls.addMonths = 0;
    for (const payment of payments) {
      const found = loanEstimate({ ...product, payments, history }, payment, date('2999-12-31'));
      expect(found).toEqual({ status: 'unknown', problem: 'too-many-rounds' });
    }
    loanEstimate({ ...product, history: single }, { ...first, id: PAY }, date('2999-12-31'));
    expect(calls.addMonths).toBeLessThan(30_000);
  });
});
