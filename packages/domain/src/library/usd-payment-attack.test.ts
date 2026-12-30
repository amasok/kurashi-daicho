// ドルの支払いを、壊しにいく (docs/usd-contracts.md)。乱数は種から作るので、毎回同じ。値は架空のもの
import { describe, expect, it } from 'vitest';
import * as published from './before-usd-payments.fixture.ts';
import { formatOf, isKnownFormat, withFormat } from './currency.ts';
import { addEntry, removeHistory, removePayment, replaceEntry } from './entries.ts';
import { renewDeadline } from './history.ts';
import { loanEstimate } from './loan.ts';
import { mergeProducts } from './merge.ts';
import {
  amountChanges,
  isPaymentAmount,
  paidEstimate,
  paymentDays,
  payingOf,
  sumOf,
  totalsOf,
} from './money.ts';
import { type HistoryEntry, MAX_PRICE, parseProduct, type Product } from './product.ts';
import { date, id } from './test-support.ts';

const TODAY = date('2026-12-27');

/** mulberry32 */
function random(seed: number) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d_2b_79_f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
  const int = (min: number, max: number) => min + Math.floor(next() * (max - min + 1));
  const pick = <T>(items: readonly T[]): T => items[int(0, items.length - 1)] as T;
  return { int, pick };
}
type Random = ReturnType<typeof random>;

const EVERY = [1, 2, 3, 6, 7, 8, 11, 12, 24, 1200];
const PAYMENTS = [id(51), id(52), id(53)];
const DAYS = ['2025-01-31', '2026-02-28', '2026-07-01', '2026-12-27', '2027-03-01'];

const amountIn = (r: Random, isUsd: boolean, max: number) =>
  isUsd
    ? r.pick([0, 1, r.int(0, max * 100), max * 100, r.int(1, 99)]) / 100
    : r.pick([0, 1, r.int(0, max), max]);
const entryOf = (r: Random, number: number, paymentId: string, max: number): HistoryEntry => {
  const isUsd = r.int(0, 1) === 1;
  return {
    ...{ id: id(number), on: date(r.pick(DAYS)), paymentId },
    ...{ amount: amountIn(r, isUsd, max), every: r.pick(EVERY) },
    ...(isUsd && { currency: 'usd' }),
  };
};
const contract = (history: readonly HistoryEntry[], part: Partial<Product> = {}): Product =>
  withFormat({
    ...{ format: 1, kind: 'contract', name: 'ほしぞら文書', warranties: [], documents: [] },
    payments: PAYMENTS.map((paymentId, index) => ({
      id: paymentId,
      name: `支払い${String(index)}`,
    })),
    ...{ history, editedAt: 1, ...part },
  });

/** 分数。[分子, 分母] */
type Ratio = readonly [bigint, bigint];
const gcd = (a: bigint, b: bigint): bigint => (b === 0n ? a : gcd(b, a % b));
const plus = ([a, b]: Ratio, [c, d]: Ratio): Ratio => {
  const [over, under] = [a * d + c * b, b * d];
  const common = gcd(over, under);
  return [over / common, under / common];
};
/** 0 以上の分数の、四捨五入 */
const rounded = ([over, under]: Ratio) => Number((2n * over + under) / (2n * under));
const cents = (amount: number) => BigInt(Math.round(amount * 100));

function exactTotal(products: readonly Product[], sen: number, months: number): number {
  let sum: Ratio = [0n, 1n];
  for (const product of products) {
    for (const { amount, currency, every } of payingOf(product, TODAY)) {
      const rate = currency === 'usd' ? BigInt(sen) : 100n;
      sum = plus(sum, [cents(amount) * rate * BigInt(months), BigInt(every) * 10_000n]);
    }
  }
  return rounded(sum);
}

describe('額を、整数の計算と突き合わせる', () => {
  it.each([
    ['ふだんの額', 2000, 100_000],
    ['大きい額', 500, 10_000_000],
  ] as const)('毎月と 1 年の合計 (%s)', (_, rounds, max) => {
    const r = random(max);
    const wrong: unknown[] = [];
    for (let round = 0; round < rounds; round += 1) {
      const sen = r.pick([2000, 100_000, 15_025, r.int(2000, 100_000)]);
      const products = Array.from({ length: r.int(1, 4) }, () =>
        contract(PAYMENTS.map((paymentId, index) => entryOf(r, 60 + index, paymentId, max))),
      );
      const totals = totalsOf(products, TODAY, sen);
      const expected = {
        monthly: exactTotal(products, sen, 1),
        yearly: exactTotal(products, sen, 12),
      };
      if (totals?.monthly !== expected.monthly || totals.yearly !== expected.yearly) {
        wrong.push({ round, sen, totals, expected });
      }
      const hasDollar = products.some((one) => payingOf(one, TODAY).some((p) => p.currency));
      expect(totalsOf(products, TODAY) === undefined).toBe(hasDollar);
    }
    expect(wrong.slice(0, 3)).toEqual([]);
  });

  it('同じ通貨と間隔の合計、金額の差、払った目安は、セントの整数と同じ', () => {
    const r = random(7);
    for (let round = 0; round < 1500; round += 1) {
      const currency = r.pick(['usd', undefined] as const);
      const amount = () => amountIn(r, currency === 'usd', r.pick([10, 100_000, 9_999_999]));
      const price = (number: number, on: string, paymentId: string): HistoryEntry => ({
        ...{ id: id(number), on: date(on), paymentId, amount: amount(), every: 1 },
        ...(currency && { currency }),
      });
      const same = contract(PAYMENTS.map((paymentId, i) => price(60 + i, '2026-01-01', paymentId)));
      const paying = payingOf(same, TODAY);
      const sum = sumOf(paying, 15_000).price?.amount ?? -1;
      expect(sum).toBe(Number(paying.reduce((all, one) => all + cents(one.amount), 0n)) / 100);
      // 通貨が混じれば、同じ間隔でも、1 つの通貨の合計にしない
      const [head, ...rest] = paying;
      if (head) {
        const other = { ...head, currency: currency ? undefined : ('usd' as const) };
        expect(sumOf([other as typeof head, ...rest], 15_000).price).toBeUndefined();
      }

      const history = Array.from({ length: 6 }, (_, i) =>
        price(60 + i, `20${String(10 + i)}-01-15`, PAYMENTS[0] as string),
      );
      const product = contract(history);
      for (const change of amountChanges(product, PAYMENTS[0] as string)) {
        const difference = Number(cents(change.amount) - cents(change.previous.amount)) / 100;
        expect(change.difference).toBe(difference);
      }
      const payment = product.payments?.[0] as NonNullable<Product['payments']>[number];
      let paid = 0n;
      for (const day of paymentDays(product, payment)) {
        if (day.on > TODAY) break;
        paid += cents(day.amount);
      }
      expect(paidEstimate(product, payment, TODAY, currency ?? 'jpy')).toBe(Number(paid) / 100);
      expect(paidEstimate(product, payment, TODAY, currency ? 'jpy' : 'usd')).toBe(0);
    }
  });

  it('額の境界。円の整数とドルの小数 2 桁だけを数え、どのセントも落とさない', () => {
    const r = random(11);
    for (let round = 0; round < 50_000; round += 1) {
      const value = r.int(0, r.pick([100, 1_000_000, MAX_PRICE])) * r.pick([1, 100]);
      if (value / 100 > MAX_PRICE) continue;
      // 打った文字と同じ読み方で、数にする
      const text = `${String(Math.floor(value / 100))}.${String(value % 100).padStart(2, '0')}`;
      expect([text, isPaymentAmount(Number(text), 'usd')]).toEqual([text, true]);
      expect(isPaymentAmount(Number(`${text}5`), 'usd')).toBe(false);
    }
    for (const wrong of [-0.01, MAX_PRICE + 0.01, 0.001, 1e-7, Number.NaN, -Infinity]) {
      expect([wrong, isPaymentAmount(wrong, 'usd')]).toEqual([wrong, false]);
    }
    expect([isPaymentAmount(MAX_PRICE, 'usd'), isPaymentAmount(MAX_PRICE)]).toEqual([true, true]);
    expect(isPaymentAmount(0.01)).toBe(false);
  });
});

/** 1 台でする、1 つの編集 */
function edit(r: Random, product: Product, now: number, next: () => number): Product {
  const history = product.history ?? [];
  const payments = product.payments ?? [];
  const found = history.length > 0 ? r.pick(history) : undefined;
  switch (r.int(0, 6)) {
    case 0: {
      // 通貨はそのままで、額を直す
      if (!found) return product;
      const amount = amountIn(r, found.currency === 'usd', 100_000);
      return replaceEntry(product, 'history', { ...found, amount }, now);
    }
    case 1: {
      // 通貨を替える
      if (!found) return product;
      const { currency, ...rest } = found;
      const amount = amountIn(r, currency === undefined, 100_000);
      const changed = { ...rest, amount, ...(currency === undefined && { currency: 'usd' }) };
      return replaceEntry(product, 'history', changed as HistoryEntry, now);
    }
    case 2: {
      if (payments.length === 0) return product;
      const added = addEntry(
        product,
        'history',
        entryOf(r, next(), r.pick(payments).id, 100_000),
        now,
      );
      return typeof added === 'string' ? product : added;
    }
    case 3:
      return found ? removeHistory(product, found.id, now) : product;
    case 4:
      return payments.length > 0 ? removePayment(product, r.pick(payments).id, now) : product;
    case 5: {
      if (payments.length === 0) return product;
      const payment = r.pick(payments);
      const loan = { balance: 1_000_000, on: date('2026-01-01'), rate: 1000 };
      return replaceEntry(product, 'payment', { ...payment, loan }, now);
    }
    default: {
      const deadline = product.deadlines?.[0];
      if (!deadline || payments.length === 0) return product;
      const isUsd = r.int(0, 1) === 1;
      const renewed = renewDeadline(
        product,
        {
          ...{ id: id(next()), deadlineId: deadline.id, on: TODAY },
          ...{ dueOn: date('2028-01-31'), paymentId: r.pick(payments).id, every: 12 },
          ...{ amount: amountIn(r, isUsd, 100_000), ...(isUsd && { currency: 'usd' as const }) },
        },
        now,
      );
      return typeof renewed === 'string' ? product : renewed;
    }
  }
}

const reopened = (product: Product) => {
  const parsed = parseProduct(JSON.stringify(product));
  if (parsed.status !== 'editable') throw new Error(`${parsed.status} ${JSON.stringify(product)}`);
  return parsed.product;
};

describe('2 台の重なり (乱数)', () => {
  it('どう選んでも、額と通貨は 1 つの版のまま。format は中身と合い、直せる記録になる', () => {
    let merges = 0;
    let conflicted = 0;
    for (let seed = 1; seed <= 3000; seed += 1) {
      const r = random(seed);
      let number = 100;
      const next = () => (number += 1);
      const base = contract(
        Array.from({ length: r.int(1, 4) }, (_, i) =>
          entryOf(r, 60 + i, r.pick(PAYMENTS), 100_000),
        ),
        { deadlines: [{ id: id(41), name: '契約', action: 'renew', dueOn: date('2027-01-31') }] },
      );
      const side = (start: number) => {
        let product = base;
        for (let count = r.int(1, 3), step = 0; step < count; step += 1) {
          product = edit(r, product, start + step, next);
          expect(reopened(product).format).toBe(formatOf(product));
        }
        return product;
      };
      const [mine, theirs] = [side(10), side(20)];
      const choices: Record<string, 'mine' | 'theirs'> = {};
      let result = mergeProducts({ base, mine, theirs }, choices);
      for (let turn = 0; result.status === 'conflicted' && turn < 5; turn += 1) {
        conflicted += 1;
        for (const { key } of result.conflicts) choices[key] = r.pick(['mine', 'theirs'] as const);
        result = mergeProducts({ base, mine, theirs }, choices);
      }
      if (result.status !== 'merged') throw new Error(`seed ${String(seed)} ${result.status}`);
      merges += 1;
      const merged = reopened(result.product);
      expect([seed, merged.format]).toEqual([seed, formatOf(merged)]);
      for (const entry of merged.history ?? []) {
        const versions = [base, mine, theirs].flatMap((one) =>
          (one.history ?? []).filter((other) => other.id === entry.id),
        );
        // 支払いを消すと `paymentId` と `every` は外れるが、額と通貨は組のまま
        const pairs = versions.map((one) => JSON.stringify([one.amount, one.currency]));
        expect([seed, pairs]).toEqual([
          seed,
          expect.arrayContaining([JSON.stringify([entry.amount, entry.currency])]),
        ]);
        expect(isPaymentAmount(entry.amount, entry.currency)).toBe(true);
      }
      for (const payment of merged.payments ?? []) {
        const isDollar = merged.history?.some((e) => e.paymentId === payment.id && e.currency);
        if (payment.loan && isDollar) {
          expect(loanEstimate(merged, payment, TODAY)).toEqual({
            status: 'unknown',
            problem: 'dollars',
          });
        }
      }
    }
    expect(merges).toBe(3000);
    expect(conflicted).toBeGreaterThan(150);
  });
});

describe('公開済みの v0.6.0 (乱数)', () => {
  it('ドルが 1 つでもあれば、その記録の額は、どこにも出ず、合計にも入らない', () => {
    const r = random(23);
    let checked = 0;
    for (let round = 0; round < 600; round += 1) {
      const product = contract(
        Array.from({ length: r.int(1, 5) }, (_, i) =>
          entryOf(r, 60 + i, r.pick(PAYMENTS), 100_000),
        ),
      );
      if (product.format !== 4) continue;
      checked += 1;
      expect(published.totalsOf([product], TODAY)).toEqual({ monthly: 0, yearly: 0 });
      expect(published.payingOf(product, TODAY)).toEqual([]);
      for (const payment of product.payments ?? []) {
        expect(published.currentPrice(product, payment.id, TODAY)).toBeUndefined();
        expect(published.currentPriceEntry(product, payment.id, TODAY)).toBeUndefined();
        expect(published.amountChanges(product, payment.id)).toEqual([]);
        expect(published.paidEstimate(product, payment, TODAY)).toBe(0);
      }
      expect(isKnownFormat(product)).toBe(true);
    }
    expect(checked).toBeGreaterThan(400);
  });
});
