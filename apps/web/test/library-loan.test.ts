// ローンの残高と金利の入力。名前と金額は架空のもの
import { parseCalendarDate, type Payment } from '@torisetsu/domain/library';
import { describe, expect, it } from 'vitest';
import {
  type LoanInput,
  paymentInput,
  paymentMistake,
  toPayment,
} from '../src/contexts/library/application/entry-input.ts';
import { parseRate, rateText } from '../src/contexts/library/application/price.ts';

const date = (text: string) => {
  const found = parseCalendarDate(text);
  if (!found) throw new Error(text);
  return found;
};
const TODAY = date('2026-12-29');
const ID = '00000000-0000-4000-8000-000000000001';
const seen: Payment = {
  ...{ id: ID, name: '住宅ローン' },
  loan: { balance: 25_000_000, on: date('2026-12-27'), rate: 1235 },
};
const full: LoanInput = { balance: '25,000,000円', on: '2026-12-27', rate: '１.２３５％' };
const inputOf = (loan: Partial<LoanInput>, payment?: Payment) => {
  const input = { ...paymentInput(payment), name: '住宅ローン' };
  return { ...input, loan: { ...input.loan, ...loan } };
};

it.each([
  ['1.3', 1300],
  ['0', 0],
  ['0.475', 475],
  ['1.005 %', 1005],
  ['１．２％', 1200],
  ['100', 100_000],
  ['', undefined],
  ['.5', undefined],
  ['1.', undefined],
  ['1.2345', undefined],
  ['100.001', undefined],
  ['-1', undefined],
  ['1,3', undefined],
  ['1e2', undefined],
])('金利「%s」を %s と読む', (text, rate) => {
  expect(parseRate(text)).toBe(rate);
});

it('読んだ金利を欄に戻しても、同じ値になる', () => {
  for (let rate = 0; rate <= 100_000; rate += 1) {
    if (parseRate(rateText(rate)) !== rate) throw new Error(String(rate));
  }
});

describe('支払いの入力', () => {
  it('3 つそろえば入れ、すべて空ならローンにしない', () => {
    expect(toPayment(ID, inputOf(full), TODAY)).toEqual(seen);
    expect(toPayment(ID, inputOf({}), TODAY)).toEqual({ id: ID, name: '住宅ローン' });
  });

  it.each<[Partial<LoanInput>, string]>([
    [{ balance: '' }, 'balance'],
    [{ balance: '2500万' }, 'balance'],
    [{ balance: '1000000000' }, 'balance'],
    [{ on: '' }, 'balanceOn'],
    [{ on: '2026-12-30' }, 'balanceOn'],
    [{ rate: '' }, 'rate'],
    [{ rate: '1.2345' }, 'rate'],
  ])('足りないか読めなければ、その欄を直してもらう: %j', (part, mistake) => {
    const input = inputOf({ ...full, ...part });
    expect(paymentMistake(input, TODAY)).toBe(mistake);
    expect(toPayment(ID, input, TODAY)).toBeNull();
  });

  it('空にすれば消える', () => {
    const input = inputOf({ balance: '', on: '', rate: '' }, seen);
    expect(toPayment(ID, input, TODAY, seen)).not.toHaveProperty('loan');
  });

  it('触っていなければ、範囲を外れた値も知らない項目も、そのまま残す。直しても、知らない項目は残す', () => {
    const loan = { balance: 0.5, on: date('2027-01-01'), rate: 1.5, later: 1 };
    const odd: Payment = { ...seen, loan };
    expect(toPayment(ID, { ...inputOf({}, odd), name: '別の名前' }, TODAY, odd)).toEqual({
      ...{ ...odd, name: '別の名前' },
    });
    expect(toPayment(ID, inputOf(full, odd), TODAY, odd)?.loan).toEqual({ ...seen.loan, later: 1 });
  });
});
