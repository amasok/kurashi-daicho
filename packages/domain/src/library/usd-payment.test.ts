// ドルの支払い (docs/usd-contracts.md)。値は架空のもの
import { describe, expect, it } from 'vitest';
import * as published from './before-usd-payments.fixture.ts';
import { withFormat } from './currency.ts';
import { addEntry, removeHistory, removePayment, replaceEntry } from './entries.ts';
import { historyOf, renewDeadline } from './history.ts';
import { loanEstimate } from './loan.ts';
import { mergeProducts } from './merge.ts';
import {
  amountChanges,
  currentPrice,
  inYen,
  isPaymentAmount,
  paidEstimate,
  payingOf,
  sumOf,
  totalsOf,
  unknownPayments,
} from './money.ts';
import { type HistoryEntry, parseProduct, type Payment, type Product } from './product.ts';
import { date, id, without } from './test-support.ts';

const TODAY = date('2026-12-27');
/** 1 ドル 150.25 円 */
const SEN = 15_025;
const PAY: Payment = { id: id(51), name: '月額' };
const OTHER: Payment = { id: id(52), name: '追加の席' };
const price = (
  number: number,
  on: string,
  amount: number,
  part: Partial<HistoryEntry> = {},
): HistoryEntry => ({ id: id(number), on: date(on), paymentId: PAY.id, amount, every: 1, ...part });
const usd = { currency: 'usd' } as const;
const contract = (history: readonly HistoryEntry[], part: Partial<Product> = {}): Product =>
  withFormat({
    ...{ format: 1, kind: 'contract', name: 'ほしぞら文書', warranties: [], documents: [] },
    ...{ payments: [PAY, OTHER], history, editedAt: 1, ...part },
  });
const inYenToo = price(62, '2026-01-01', 500, { paymentId: OTHER.id });
const dollars = contract([price(61, '2026-01-01', 20.5, usd), inYenToo]);
const reopened = (product: Product) => {
  const parsed = parseProduct(JSON.stringify(product));
  if (parsed.status !== 'editable') throw new Error(parsed.status);
  return parsed.product;
};

describe('記録の形', () => {
  it('ドルがあるときだけ format を 4 にし、円に戻すか、支払いか記録を消すと 1 に戻る', () => {
    const yen = contract([inYenToo]);
    expect(yen.format).toBe(1);
    const added = addEntry(yen, 'history', price(61, '2026-02-01', 20.5, usd), 2) as Product;
    expect(reopened(added).format).toBe(4);
    const back = replaceEntry(added, 'history', price(61, '2026-02-01', 3000), 3);
    expect(back.format).toBe(1);
    expect(back.history?.[1]).not.toHaveProperty('currency');
    expect(removeHistory(added, id(61), 3).format).toBe(1);
    expect(removePayment(added, PAY.id, 3).format).toBe(1);
    expect(removePayment(added, OTHER.id, 3).format).toBe(4);
  });

  it('更新と一緒に払ったドルは、支払いを消しても、ドルのまま残る', () => {
    const deadline = { id: id(41), name: '契約', action: 'renew', dueOn: date('2027-01-01') };
    const renewal = { id: id(63), deadlineId: id(41), dueOn: date('2028-01-01'), on: TODAY };
    const renewed = renewDeadline(
      contract([], { deadlines: [deadline] }),
      { ...renewal, paymentId: PAY.id, amount: 99.99, every: 12, ...usd },
      2,
    ) as Product;
    expect(reopened(renewed).format).toBe(4);
    const left = removePayment(renewed, PAY.id, 3);
    expect(left).toMatchObject({ format: 4, history: [{ amount: 99.99, currency: 'usd' }] });
    expect(left.history?.[0]).not.toHaveProperty('paymentId');
  });

  it('知らない通貨と、ドルなのに format が 4 でないものは、直せる記録として読まず、額も出さない', () => {
    for (const wrong of [
      { ...dollars, history: [{ ...price(61, '2026-01-01', 20), currency: 'eur' }] },
      { ...dollars, format: 1 },
      { ...dollars, format: 2 },
      { ...dollars, format: 3 },
      { ...dollars, format: 5 },
    ]) {
      const parsed = parseProduct(JSON.stringify(wrong));
      expect(parsed.status).toBe('newer');
      if (parsed.status !== 'newer' || !parsed.product) throw new Error('読めない');
      expect(payingOf(parsed.product, TODAY)).toEqual([]);
      expect(unknownPayments(parsed.product, TODAY)).toBe(2);
    }
  });
});

describe('公開済みの v0.6.0 が読んだとき', () => {
  const plain = contract([price(61, '2026-01-01', 1000)]);
  // 整数のドルは、通貨を見ないと、円と同じ形に見える
  const whole = contract([price(61, '2026-01-01', 20, usd), price(62, '2026-06-01', 30, usd)]);

  it('ドルを円として出さず、合計・値上げ・払った目安が、円の分だけのときと変わらない', () => {
    for (const newer of [whole, dollars]) {
      expect(published.currentPrice(newer, PAY.id, TODAY)).toBeUndefined();
      expect(published.currentPriceEntry(newer, PAY.id, TODAY)).toBeUndefined();
      expect(published.payingOf(newer, TODAY)).toEqual([]);
      expect(published.amountChanges(newer, PAY.id)).toEqual([]);
      expect(published.paidEstimate(newer, PAY, TODAY)).toBe(0);
      expect(published.unknownPayments(newer, TODAY)).toBe(2);
      expect(published.totalsOf([plain, newer], TODAY)).toEqual({ monthly: 1000, yearly: 12_000 });
    }
    // format を上げていなければ、20 円として足してしまう
    expect(published.totalsOf([plain, { ...whole, format: 1 }], TODAY).monthly).toBe(1030);
  });

  it('全部円に戻せば、また読める', () => {
    const back = whole.history?.reduce(
      (product, entry) =>
        replaceEntry(product, 'history', { ...without(entry, 'currency'), amount: 3000 }, 2),
      whole,
    );
    expect(back && published.currentPrice(back, PAY.id, TODAY)?.amount).toBe(3000);
  });
});

describe('額', () => {
  it('ドルは小数 2 桁まで、円は整数だけを数える', () => {
    const amounts = [0, 0.01, 19.99, 1.005, -1, 1_000_000_000, NaN, Infinity, undefined];
    expect(amounts.map((amount) => isPaymentAmount(amount, 'usd'))).toEqual([
      ...[true, true, true, false, false, false, false, false, false],
    ]);
    expect(isPaymentAmount(19.99)).toBe(false);
    expect(isPaymentAmount(999_999_999.99, 'usd')).toBe(false);
    expect(isPaymentAmount(99_999_999.99, 'usd')).toBe(true);
    const wrong = contract([price(61, '2026-01-01', 1.005, usd)]);
    expect(currentPrice(wrong, PAY.id, TODAY)).toBeUndefined();
  });

  it('いまの金額に通貨が付き、円にするのはレートがあるときだけ', () => {
    expect(currentPrice(dollars, PAY.id, TODAY)).toEqual({
      amount: 20.5,
      currency: 'usd',
      every: 1,
    });
    expect(currentPrice(dollars, OTHER.id, TODAY)).toEqual({ amount: 500, every: 1 });
    expect(inYen(20.5, usd, SEN)).toBeCloseTo(3080.125, 6);
    expect(inYen(20.5, usd, undefined)).toBeUndefined();
    expect(inYen(500, {}, undefined)).toBe(500);
  });

  it('合計は、最後にだけ丸めた円。レートがなければ、円の分だけを返さない', () => {
    // 20.5 × 150.25 + 500 = 3,580.125。1 年は 42,961.5
    expect(totalsOf([dollars], TODAY, SEN)).toEqual({ monthly: 3580, yearly: 42_962 });
    expect(totalsOf([dollars], TODAY)).toBeUndefined();
    expect(totalsOf([contract([inYenToo])], TODAY)).toEqual({ monthly: 500, yearly: 6000 });
  });

  it('同じ通貨と間隔なら、その通貨の合計も出す。通貨が混じれば、円の月あたりだけ', () => {
    const both = contract([
      price(61, '2026-01-01', 0.1, usd),
      price(62, '2026-01-01', 0.2, { ...usd, paymentId: OTHER.id }),
    ]);
    expect(sumOf(payingOf(both, TODAY))).toEqual({
      monthly: undefined,
      price: { amount: 0.3, currency: 'usd', every: 1 },
    });
    const mixed = sumOf(payingOf(dollars, TODAY), SEN);
    expect(mixed).toEqual({ monthly: 3580.125, price: undefined });
    expect(sumOf(payingOf(dollars, TODAY)).monthly).toBeUndefined();
  });

  it('払った目安は、通貨ごとに分ける', () => {
    const switched = contract([price(61, '2026-09-27', 1000), price(62, '2026-11-27', 10.1, usd)]);
    expect(paidEstimate(switched, PAY, TODAY)).toBe(2000);
    expect(paidEstimate(switched, PAY, TODAY, 'usd')).toBe(20.2);
  });
});

it('値上げは同じ通貨どうしだけで比べる。同じ数のまま通貨が替わっても、替わったことが分かる', () => {
  const changes = amountChanges(
    contract([
      price(61, '2026-01-01', 20),
      price(62, '2026-02-01', 20, usd),
      price(63, '2026-03-01', 20, usd),
      price(64, '2026-04-01', 22.1, usd),
      price(65, '2026-05-01', 3000),
    ]),
    PAY.id,
  );
  expect(
    changes.map(({ previous, currency, difference }) => [previous.currency, currency, difference]),
  ).toEqual([
    [undefined, 'usd', undefined],
    ['usd', 'usd', 2.1],
    ['usd', undefined, undefined],
  ]);
});

it('同じ日の同じ数でも、通貨が違えば、同じ記録とみなして隠さない', () => {
  const twice = contract([price(61, '2026-01-01', 20), price(62, '2026-01-01', 20, usd)]);
  expect(historyOf(twice)).toHaveLength(2);
});

it('ローンの計算に、ドルの金額を使わない', () => {
  const loan = { balance: 1_000_000, on: date('2026-01-01'), rate: 1000 };
  const payment = { ...PAY, loan };
  const mixed = contract([price(61, '2026-01-01', 50_000, usd)], { payments: [payment] });
  expect(loanEstimate(mixed, payment, TODAY)).toEqual({ status: 'unknown', problem: 'dollars' });
});

describe('2 台での重なり', () => {
  const base = contract([price(61, '2026-01-01', 1000)]);
  const edit = (entry: HistoryEntry, now: number) => replaceEntry(base, 'history', entry, now);

  it('片方がドルに替え、もう片方が円の額を直していたら、どちらかの記録を丸ごと選ぶ', () => {
    const mine = edit(price(61, '2026-01-01', 20, usd), 2);
    const theirs = edit(price(61, '2026-01-01', 1200), 3);
    const asked = mergeProducts({ base, mine, theirs });
    expect(asked).toMatchObject({ status: 'conflicted', conflicts: [{ item: 'history' }] });
    if (asked.status !== 'conflicted') return;
    const [key = ''] = asked.conflicts.map((conflict) => conflict.key);
    for (const [side, format, expected] of [
      ['mine', 4, price(61, '2026-01-01', 20, usd)],
      ['theirs', 1, price(61, '2026-01-01', 1200)],
    ] as const) {
      const merged = mergeProducts({ base, mine, theirs }, { [key]: side });
      expect(merged).toMatchObject({ status: 'merged', product: { format } });
      expect(merged.status === 'merged' && merged.product.history).toEqual([expected]);
    }
  });

  it('片方だけがドルを足しても、最後のドルを消しても、まとめた中身に format が合う', () => {
    const mine = addEntry(base, 'history', price(62, '2026-06-01', 20, usd), 2) as Product;
    const theirs = { ...base, name: 'あおぞら文書', editedAt: 3 };
    for (const [versions, format] of [
      [{ base, mine, theirs }, 4],
      [{ base, mine: theirs, theirs: mine }, 4],
      [{ base: mine, mine: base, theirs: { ...mine, name: 'あおぞら文書', editedAt: 3 } }, 1],
    ] as const) {
      const merged = mergeProducts(versions);
      expect(merged).toMatchObject({ status: 'merged', product: { format, name: 'あおぞら文書' } });
      if (merged.status === 'merged') reopened(merged.product);
    }
  });
});
