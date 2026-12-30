import { describe, expect, it } from 'vitest';
import { loanEstimate, MAX_LOAN_ROUNDS } from './loan.ts';
import { mergeProducts } from './merge.ts';
import { paidEstimate, totalsOf } from './money.ts';
import {
  type HistoryEntry,
  type Loan,
  parseProduct,
  type Payment,
  type Product,
} from './product.ts';
import { parseProduct as parsePrevious } from './before-place.fixture.ts';
import { date, id, product } from './test-support.ts';

const PAY = id(51);
const today = date('2026-12-29');
const loan: Loan = { balance: 10_000_000, on: date('2026-12-27'), rate: 1000 };
let count = 0;
const price = (on: string, amount: number, every = 1, fields: Partial<HistoryEntry> = {}) => ({
  ...{ id: id(1000 + ++count), on: date(on), paymentId: PAY, amount, every },
  ...fields,
});
const paymentOf = (fields: Partial<Loan> = {}, others: Partial<Payment> = {}): Payment => ({
  ...{ id: PAY, name: '住宅ローン', loan: { ...loan, ...fields } },
  ...others,
});
const estimate = (
  history: readonly HistoryEntry[],
  payment = paymentOf(),
  fields: Partial<Product> = {},
  on = today,
) => loanEstimate({ ...product, payments: [payment], history, ...fields }, payment, on);
/** 1,000 万円、年 1 %、35 年。毎月の返済は 28,228 円 (元利均等の表の額) */
const monthly = [price('2020-01-27', 28_228)];

describe('元利均等の計算', () => {
  it('知られた例と合う: 1,000 万円・年 1 %・35 年の 1 回目は、利息 8,333 円と元金 19,895 円', () => {
    expect(estimate(monthly)).toEqual({
      status: 'repaying',
      balance: 10_000_000,
      next: { on: '2027-01-27', principal: 19_895, interest: 8333 },
      // 420 回目は 2061-12-27。返済額の円未満を切り捨てた分が残り、次の月になる
      endsOn: '2062-01-27',
    });
  });

  it('2 回目からは、減った残りに利息がかかる', () => {
    // 9,980,105 × 1 % ÷ 12 = 8,316.75… → 8,316
    expect(estimate(monthly, paymentOf(), {}, date('2027-01-28'))).toMatchObject({
      balance: 9_980_105,
      next: { on: '2027-02-27', principal: 19_912, interest: 8316 },
    });
  });

  it('10 年後の残りが、式で求めた値と、切り捨ての分しか違わない', () => {
    const growth = (1 + 0.01 / 12) ** 120;
    const expected = 10_000_000 * growth - (28_228 * (growth - 1)) / (0.01 / 12);
    const found = estimate(monthly, paymentOf(), {}, date('2036-12-28'));
    if (found?.status !== 'repaying') throw new Error('返している途中でない');
    // 切り捨ては 1 回に 1 円より小さく、残りを少なくする向きにだけ効く
    expect(found.balance).toBeLessThanOrEqual(expected);
    expect(found.balance).toBeGreaterThan(expected - 130);
  });

  it('半年ごとの返済なら、利息も 6 か月分', () => {
    const found = estimate([price('2026-06-27', 170_000, 6)], paymentOf({ rate: 1235 }));
    // 10,000,000 × 1.235 % ÷ 12 × 6 = 61,750
    expect(found).toMatchObject({
      next: { on: '2027-06-27', principal: 108_250, interest: 61_750 },
    });
  });

  it('大きな残高と金利と間隔でも、1 円もずれない', () => {
    const [balance, rate, every] = [999_999_999, 99_999, 1199];
    const found = estimate([price('2026-12-29', 999_999_999, every)], paymentOf({ balance, rate }));
    expect(found).toEqual({ status: 'unknown', problem: 'not-decreasing' });
    const small = estimate(
      [price('2026-12-29', 999_999_999, every)],
      paymentOf({ balance: 9_999_999, rate }),
    );
    const interest = Number((9_999_999n * 99_999n * 1199n) / 1_200_000n);
    expect(small).toMatchObject({ next: { principal: 999_999_999 - interest, interest } });
    // 掛けた値は 2 の 53 乗を超える
    const wide = estimate(
      [price('2026-12-29', 999_999_999, 11)],
      paymentOf({ balance: 999_999_989, rate: 90_001 }),
    );
    const exact = Number((999_999_989n * 90_001n * 11n) / 1_200_000n);
    expect(wide).toMatchObject({ next: { interest: exact, principal: 999_999_999 - exact } });
  });
});

describe('返済の日', () => {
  it('残高の日の返済は済んだものとし、今日が返済の日なら、その回を次の返済にする', () => {
    const payment = paymentOf({ on: date('2026-11-27') });
    const on = date('2026-12-27');
    expect(estimate(monthly, payment, {}, on)).toMatchObject({
      ...{ balance: 10_000_000, next: { on: '2026-12-27' } },
    });
    expect(estimate(monthly, payment, {}, date('2026-12-28'))).toMatchObject({
      ...{ balance: 9_980_105, next: { on: '2027-01-27' } },
    });
  });

  it('月末の日は、払った額の目安と同じ数え方にする', () => {
    const history = [price('2026-08-31', 28_228)];
    const payment = paymentOf({ on: date('2026-09-30') });
    const dates = ['2026-10-01', '2026-11-01', '2027-02-01', '2027-03-01'].map((on) => {
      const found = estimate(history, payment, {}, date(on));
      return found?.status === 'repaying' ? found.next.on : undefined;
    });
    expect(dates).toEqual(['2026-10-31', '2026-11-30', '2027-02-28', '2027-03-31']);
  });

  it('返済額が変わった日から、新しい額を使う', () => {
    const history = [...monthly, price('2027-02-27', 50_000)];
    const at = (on: string) => estimate(history, paymentOf(), {}, date(on));
    expect(at('2027-01-01')).toMatchObject({ next: { principal: 19_895, interest: 8333 } });
    expect(at('2027-02-01')).toMatchObject({ next: { principal: 41_684, interest: 8316 } });
  });

  it('返済がこれから始まるなら、はじめの返済まで残りは減らない', () => {
    expect(estimate([price('2027-04-27', 28_228)])).toMatchObject({
      ...{ balance: 10_000_000, next: { on: '2027-04-27', interest: 8333 } },
    });
  });

  it.each([
    ['止めた日', paymentOf({ on: date('2026-09-27') }, { stoppedOn: date('2026-11-27') }), {}],
    ['解約した日', paymentOf({ on: date('2026-09-27') }), { disposedOn: date('2026-11-27') }],
  ])('%s からは進めない', (_name, payment, fields) => {
    expect(estimate(monthly, payment, fields)).toEqual({ status: 'stopped', balance: 9_980_105 });
  });

  it('これから止めるなら、次の返済だけを返し、終わりは返さない', () => {
    const payment = paymentOf({}, { stoppedOn: date('2027-03-01') });
    expect(estimate(monthly, payment)).toMatchObject({
      ...{ status: 'repaying', next: { on: '2027-01-27' }, endsOn: undefined },
    });
  });
});

describe('終わりと、計算できないもの', () => {
  it('ローンでなければ undefined', () => {
    expect(estimate(monthly, { id: PAY, name: '月額' })).toBeUndefined();
  });

  it('返済額が残りより多ければ、残りまで', () => {
    expect(estimate(monthly, paymentOf({ balance: 1000, rate: 12_000 }))).toEqual({
      status: 'repaying',
      balance: 1000,
      next: { on: '2027-01-27', principal: 1000, interest: 10 },
      endsOn: '2027-01-27',
    });
  });

  it('金利 0 なら、利息はなく、返済額がそのまま元金になる', () => {
    expect(
      estimate([price('2026-01-10', 30_000)], paymentOf({ balance: 90_000, rate: 0 })),
    ).toMatchObject({ next: { principal: 30_000, interest: 0 }, endsOn: '2027-03-10' });
  });

  it('残高 0 と、計算の上で返し終えたもの', () => {
    expect(estimate(monthly, paymentOf({ balance: 0 }))).toEqual({
      ...{ status: 'finished', endedOn: undefined },
    });
    const payment = paymentOf({ balance: 40_000, on: date('2026-09-27') });
    expect(estimate(monthly, payment)).toEqual({ status: 'finished', endedOn: '2026-11-27' });
  });

  it.each<[string, HistoryEntry[], Partial<Loan>, string]>([
    ['残高の日が先', monthly, { on: date('2026-12-30') }, 'future'],
    ['金額の記録がない', [], {}, 'no-price'],
    ['使えない金額だけ', [price('2026-01-01', -1)], {}, 'no-price'],
    ['返済額が利息と同じ', [price('2026-01-27', 8333)], {}, 'not-decreasing'],
    ['返済額が利息より少ない', [price('2026-01-27', 1)], {}, 'not-decreasing'],
    ['返済額が 0', [price('2026-01-27', 0)], { rate: 0 }, 'not-decreasing'],
    ['残高が負', monthly, { balance: -1 }, 'broken'],
    ['残高が半端', monthly, { balance: 0.5 }, 'broken'],
    ['残高が大きすぎる', monthly, { balance: 1e300 }, 'broken'],
    ['金利が負', monthly, { rate: -1 }, 'broken'],
    ['金利が半端', monthly, { rate: 1.3 }, 'broken'],
    ['金利が大きすぎる', monthly, { rate: 100_001 }, 'broken'],
  ])('%s', (_name, history, fields, problem) => {
    expect(estimate(history, paymentOf(fields))).toEqual({ status: 'unknown', problem });
  });

  it('次の返済の後で減らなくなるなら、次の返済だけを返す', () => {
    expect(estimate([...monthly, price('2027-02-27', 100)])).toMatchObject({
      ...{ status: 'repaying', next: { on: '2027-01-27' }, endsOn: undefined },
    });
  });

  it('回数の上限で止まる', () => {
    const slow = [price('1900-01-31', 1)];
    const payment = paymentOf({ balance: 999_999_999, rate: 0 });
    expect(estimate(slow, payment)).toMatchObject({ status: 'repaying', endsOn: undefined });
    expect(
      estimate(slow, { ...payment, loan: { ...loan, rate: 0, on: date('1900-01-31') } }),
    ).toEqual({ status: 'unknown', problem: 'too-many-rounds' });
    const last = paymentOf({ balance: MAX_LOAN_ROUNDS, rate: 0 });
    expect(estimate([price('2026-12-27', 1)], last)).toMatchObject({ endsOn: '2086-12-27' });
  });
});

it('合計と、払った額の目安には、いままでどおり返済額だけを数える', () => {
  const [plain, withLoan] = [{ id: PAY, name: '月額' }, paymentOf()].map((payment) => {
    const record = { ...product, payments: [payment], history: monthly };
    return [totalsOf([record], today), paidEstimate(record, payment, today)];
  });
  expect(withLoan).toEqual(plain);
});

describe('記録', () => {
  const record: Product = {
    ...{ ...product, kind: 'home', payments: [paymentOf()], history: monthly },
  };

  it('公開済みの v0.1.0 が読め、直しても残る', () => {
    const read = parsePrevious(JSON.stringify(record));
    if (read.status !== 'editable') throw new Error('v0.1.0 で読めない');
    const renamed = { ...read.product, name: '新しい名前' };
    expect(parseProduct(JSON.stringify(renamed))).toEqual({
      ...{ status: 'editable', product: { ...record, name: '新しい名前' } },
    });
  });

  it('範囲を外れた値は残し、形の違うものだけを断る', () => {
    const statusOf = (value: unknown) =>
      parseProduct(JSON.stringify({ ...record, payments: [{ ...paymentOf(), loan: value }] }))
        .status;
    expect(statusOf({ ...loan, rate: 1e9, later: 1 })).toBe('editable');
    for (const broken of [null, [], 1, {}, { ...loan, on: '2026-02-30' }, { ...loan, rate: '1' }]) {
      expect(statusOf(broken)).toBe('invalid');
    }
  });

  it('2 台が違う残高にしたら選んでもらい、画面に出せない違いなら止める', () => {
    const withLoan = (fields: object): Product => ({
      ...record,
      payments: [{ ...paymentOf(), loan: { ...loan, ...fields } }],
    });
    const merged = (mine: object, theirs: object) =>
      mergeProducts({ base: record, mine: withLoan(mine), theirs: withLoan(theirs) });
    expect(merged({ balance: 1 }, { balance: 2 })).toMatchObject({
      ...{ status: 'conflicted', conflicts: [{ item: 'payment' }] },
    });
    expect(merged({ balance: 1 }, {})).toMatchObject({
      ...{ status: 'merged', product: { payments: [{ loan: { balance: 1 } }] } },
    });
    expect(merged({ balance: 1, bonus: 1 }, { balance: 2 }).status).toBe('update-required');
  });
});

it('知らない format の記録は、残高も返済額も円として計算しない', () => {
  const payment = paymentOf();
  const record = { ...product, payments: [payment], history: monthly };
  expect(loanEstimate(record, payment, today)?.status).toBe('repaying');
  expect(loanEstimate({ ...record, format: 3 }, payment, today)).toBeUndefined();
});
