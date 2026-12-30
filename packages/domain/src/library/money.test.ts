import { describe, expect, it } from 'vitest';
import {
  amountChanges,
  currentPrice,
  currentPriceEntry,
  hasPrice,
  paidEstimate,
  payingOf,
  sumOf,
  totalsOf,
  toYen,
  unknownPayments,
} from './money.ts';
import type { HistoryEntry, NewerProduct, Payment, Product } from './product.ts';
import { date, id, product } from './test-support.ts';

const today = date('2026-12-27');
const PAY = id(51);
const payment: Payment = { id: PAY, name: '月額' };
let count = 0;
const price = (on: string, amount: number, every = 1, fields: Partial<HistoryEntry> = {}) => ({
  ...{ id: id(1000 + ++count), on: date(on), paymentId: PAY, amount, every },
  ...fields,
});
const paying = (history: readonly HistoryEntry[], fields: Partial<Product> = {}): Product => ({
  ...product,
  payments: [payment],
  history,
  ...fields,
});

describe('1 つの記録の合計', () => {
  const sum = (...prices: (readonly [amount: number, every: number])[]) =>
    sumOf(prices.map(([amount, every]) => ({ payment, amount, every, monthly: amount / every })));

  it('払う間隔が全部同じなら、その間隔の合計も出す', () => {
    expect(sum([4560, 1], [3270, 1])).toEqual({
      monthly: 7830,
      price: { amount: 7830, every: 1 },
    });
    expect(sum([7000, 12], [5000, 12])).toEqual({
      monthly: 1000,
      price: { amount: 12_000, every: 12 },
    });
  });

  it('違う間隔が混じっていれば、月あたりだけ。途中では丸めない', () => {
    expect(sum([1000, 1], [6000, 12])).toEqual({ monthly: 1500, price: undefined });
    // 1 つずつ丸めると 0 + 0 + 1 円になる
    expect(toYen(sum([1, 3], [1, 3], [5, 6]).monthly ?? NaN)).toBe(2);
    // 足すときの小さなずれで、同じ額が違う額にならない
    expect(sum([1, 10], [2, 10], [0, 1]).monthly).toBe(0.3);
  });
});

describe('いまの金額', () => {
  it('今日までで新しいもの。同じ日なら、並びの後ろのもの', () => {
    const history = [price('2026-12-27', 900), price('2026-01-01', 700), price('2027-01-01', 1200)];
    expect(currentPrice(paying(history), PAY, today)).toEqual({ amount: 900, every: 1 });
    const same = [...history, price('2026-12-27', 950)];
    expect(currentPrice(paying(same), PAY, today)?.amount).toBe(950);
    expect(currentPrice(paying(history), PAY, date('2025-12-31'))).toBeUndefined();
  });

  it('直す記録は、いまの金額のもの。まだ始まっていなければ、いちばん先に始まるもの', () => {
    const [old, now, next] = [
      price('2026-01-01', 700),
      price('2026-12-27', 900),
      price('2027-01-01', 1200),
    ];
    const entryOf = (...history: HistoryEntry[]) => currentPriceEntry(paying(history), PAY, today);
    expect(entryOf(next, now, old)).toEqual(now);
    expect(entryOf(price('2027-02-01', 1300), next)).toEqual(next);
    expect(entryOf()).toBeUndefined();
  });

  it.each<[string, Partial<HistoryEntry>]>([
    ['周期が 0', { every: 0 }],
    ['周期が長すぎる', { every: 1201 }],
    ['周期が半端', { every: 0.5 }],
    ['金額が負の数', { amount: -1 }],
    ['金額が半端', { amount: 0.5 }],
    ['金額が大きすぎる', { amount: 1_000_000_000 }],
  ])('使えない金額は数えない: %s', (_name, fields) => {
    const record = paying([price('2026-01-01', 700, 1, fields)]);
    expect(payingOf(record, today)).toEqual([]);
    expect(paidEstimate(record, payment, today)).toBe(0);
  });

  it('続く支払いにつながらない金額と、金額のない支払いは、合計に入れない', () => {
    const once = { id: id(1), on: today, amount: 5000 };
    expect(totalsOf([paying([once])], today)).toEqual({ monthly: 0, yearly: 0 });
  });
});

it.each<[string, readonly HistoryEntry[], Partial<Product>, boolean]>([
  ['払っている', [price('2026-01-01', 700)], {}, true],
  ['これから払う', [price('2099-01-01', 700)], {}, true],
  ['止めた', [price('2026-01-01', 700)], { payments: [{ ...payment, stoppedOn: today }] }, true],
  ['金額がない', [], {}, false],
  ['使えない金額だけ', [price('2026-01-01', 700, 0)], {}, false],
  ['支払いを消した', [price('2026-01-01', 700)], { payments: [] }, false],
])('続く支払いの金額が入っているか: %s', (_name, history, fields, expected) => {
  expect(hasPrice(paying(history, fields))).toBe(expected);
});

describe('合計', () => {
  it('周期の違う金額を足し、最後にだけ丸める', () => {
    const products = [
      paying([price('2026-01-01', 980)]),
      paying([price('2026-01-01', 48_000, 12)]),
      paying([price('2026-01-01', 100, 3)]),
      paying([price('2026-01-01', 100, 3)]),
      paying([price('2026-01-01', 45_670, 24)]),
    ];
    // 980 + 4,000 + 33.33 + 33.33 + 1,902.92 = 6,949.58
    expect(totalsOf(products, today)).toEqual({ monthly: 6950, yearly: 83_395 });
  });

  it('ちょうど半分の額を、計算のずれで切り捨てない', () => {
    const products = Array.from({ length: 6 }, () => paying([price('2026-01-01', 1, 12)]));
    expect(totalsOf(products, today)?.monthly).toBe(1);
  });

  it('大きな金額でも、1 年あたりがずれない', () => {
    const products = [
      paying([price('2026-01-01', 816_515_686, 3)]),
      paying([price('2026-01-01', 589_255_148, 2)]),
      paying([price('2026-01-01', 1, 24)]),
    ];
    expect(totalsOf(products, today)?.yearly).toBe(6_801_593_633);
  });

  it('止めたもの・手放したもの・消したものは除く。止める日が先なら、まだ入る', () => {
    const history = [price('2026-01-01', 1000)];
    const total = (fields: Partial<Product>) => totalsOf([paying(history, fields)], today)?.monthly;
    expect(total({ payments: [{ ...payment, stoppedOn: today }] })).toBe(0);
    expect(total({ payments: [{ ...payment, stoppedOn: date('2026-12-28') }] })).toBe(1000);
    expect(total({ disposedOn: today })).toBe(0);
    expect(total({ deletedAt: 1 })).toBe(0);
  });
});

it('金額か周期が変わった所を、前との差と一緒に並べる', () => {
  const history = [
    price('2026-01-01', 1000),
    price('2026-04-01', 1200),
    price('2026-06-01', 1200),
    price('2026-08-01', 10_000, 12),
    price('2026-09-01', 9000, 12),
  ];
  expect(amountChanges(paying(history), PAY)).toEqual([
    {
      ...{ id: history[1]?.id, on: '2026-04-01', amount: 1200, every: 1, difference: 200 },
      previous: { amount: 1000, every: 1 },
    },
    {
      ...{ id: history[3]?.id, on: '2026-08-01', amount: 10_000, every: 12, difference: undefined },
      previous: { amount: 1200, every: 1 },
    },
    {
      ...{ id: history[4]?.id, on: '2026-09-01', amount: 9000, every: 12, difference: -1000 },
      previous: { amount: 10_000, every: 12 },
    },
  ]);
});

describe('払った額の目安', () => {
  const estimate = (history: HistoryEntry[], on = '2026-12-27', stoppedOn?: string) =>
    paidEstimate(
      paying(history),
      { ...payment, ...(stoppedOn !== undefined && { stoppedOn: date(stoppedOn) }) },
      date(on),
    );

  it('値上げをまたいで、それぞれの金額で数える', () => {
    const history = [price('2026-01-15', 1000), price('2026-04-15', 1200)];
    expect(estimate(history, '2026-06-14')).toBe(3 * 1000 + 2 * 1200);
    expect(estimate(history, '2026-06-15')).toBe(3 * 1000 + 3 * 1200);
    expect(estimate(history, '2026-01-14')).toBe(0);
  });

  it('月末の払いも、毎月 1 回と数える', () => {
    expect(estimate([price('2026-01-31', 100)], '2026-04-30')).toBe(400);
  });

  it('止めた日からは数えない', () => {
    expect(estimate([price('2026-01-15', 100)], '2026-12-27', '2026-03-15')).toBe(200);
  });

  it('手放した日からは数えない', () => {
    const history = [price('2022-04-01', 50_000, 12)];
    const total = (disposedOn: string) =>
      paidEstimate(paying(history, { disposedOn: date(disposedOn) }), payment, today);
    expect(total('2023-05-01')).toBe(100_000);
    expect(total('2023-04-01')).toBe(50_000);
  });

  const renewed = (on: string, previousDueOn: string, amount: number) =>
    price(on, amount, 12, { deadlineId: id(41), previousDueOn: date(previousDueOn) });

  it('期限を過ぎてから更新しても、早く更新しても、1 年に 1 回と数える', () => {
    const first = price('2024-04-01', 50_000, 12);
    const late = renewed('2025-04-10', '2025-04-01', 55_000);
    expect(estimate([first, late], '2025-12-31')).toBe(105_000);
    const early = renewed('2025-03-01', '2025-04-01', 55_000);
    expect(estimate([first, early], '2025-03-01')).toBe(105_000);
    const next = renewed('2026-04-01', '2026-04-01', 60_000);
    expect(estimate([first, early, next], '2026-04-01')).toBe(165_000);
  });

  it('更新を記録し忘れた年も数える', () => {
    const history = [price('2022-04-01', 100, 12), renewed('2025-04-10', '2025-04-01', 200)];
    expect(estimate(history, '2025-12-31')).toBe(3 * 100 + 200);
  });
});

describe('知らない format の記録', () => {
  const stopped: Payment = { id: id(52), name: 'やめた分', stoppedOn: date('2026-12-01') };
  const known = paying([price('2026-01-01', 10), price('2026-06-01', 12)], {
    kind: 'contract',
    payments: [payment, stopped],
  });
  const newer: NewerProduct = { ...known, format: 3 };

  it('額を円として読まない。合計にも、値上げにも、払った額の目安にも入れない', () => {
    expect(currentPrice(known, PAY, today)?.amount).toBe(12);
    // 2 は、ドル建ての資産だけの形
    for (const product of [newer, { ...known, format: 2 }]) {
      expect(currentPrice(product, PAY, today)).toBeUndefined();
      expect(currentPriceEntry(product, PAY, today)).toBeUndefined();
      expect(payingOf(product, today)).toEqual([]);
      expect(amountChanges(product, PAY)).toEqual([]);
      expect(paidEstimate(product, payment, today)).toBe(0);
    }
    expect(totalsOf([known, newer], today)).toEqual(totalsOf([known], today));
  });

  it('入れなかった支払いを数える。止めたものと、手放したか消したものは数えない', () => {
    expect(unknownPayments(newer, today)).toBe(1);
    expect(unknownPayments(newer, date('2026-11-30'))).toBe(2);
    expect(unknownPayments(known, today)).toBe(0);
    expect(unknownPayments({ ...newer, disposedOn: today }, today)).toBe(0);
    expect(unknownPayments({ ...newer, deletedAt: 1 }, today)).toBe(0);
    expect(hasPrice(newer)).toBe(true);
    expect(hasPrice({ ...newer, payments: [] })).toBe(false);
  });
});
