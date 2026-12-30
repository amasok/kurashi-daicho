// ドルの支払いの、画面の側を壊しにいく (docs/usd-contracts.md)。中身は架空のもの
import type { CalendarDate, HistoryEntry, Payment, Product } from '@torisetsu/domain/library';
import { describe, expect, it } from 'vitest';
import {
  historyInput,
  toHistory,
  toPriceEntry,
} from '../src/contexts/library/application/entry-input.ts';
import {
  dollarPayments,
  listMoney,
  listProducts,
} from '../src/contexts/library/application/lists.ts';
import { parsePayment, paymentText } from '../src/contexts/library/application/price.ts';
import type { ProductEntry } from '../src/contexts/library/application/state.ts';
import { sideText } from '../src/contexts/library/ui/messages.ts';

const day = (text: string) => text as CalendarDate;
const TODAY = day('2026-12-27');
const uuid = (digit: number) => `${String(digit).repeat(8)}-1111-4111-8111-111111111111`;
const PAY: Payment = { id: uuid(1), name: '月額' };
const price = (digit: number, on: string, amount: number, part: object = {}): HistoryEntry => ({
  ...{ id: uuid(digit), on: day(on), paymentId: PAY.id, amount, every: 1, ...part },
});
const entry = (name: string, history: readonly HistoryEntry[]): ProductEntry => {
  const isUsd = history.some((one) => one.currency !== undefined);
  const product: Product = {
    ...{ format: isUsd ? 4 : 1, kind: 'contract', name, warranties: [], documents: [] },
    ...{ editedAt: 1, payments: [PAY], history },
  };
  return {
    ...{ id: name, vaultId: 'mine', createdBy: null, version: 1, generation: 1 },
    ...{ locked: null, waiting: null, unsentFiles: [], expired: [], deletedAt: null, product },
  };
};
const items = (...entries: ProductEntry[]) => listProducts(entries, TODAY);

describe('レートがないとき', () => {
  const yen = entry('円の契約', [price(2, '2026-01-01', 990)]);

  it('ドルが 1 つでもあれば、0 ドルでも、合計を出さず、円の分だけを合計にしない', () => {
    for (const amount of [0, 0.01, 999_999_999]) {
      const usd = entry('ドルの契約', [price(3, '2026-01-01', amount, { currency: 'usd' })]);
      const list = listMoney(items(yen, usd), TODAY);
      expect([amount, list.monthly, list.yearly, list.dollars]).toEqual([
        ...[amount, undefined, undefined, 1],
      ]);
      const row = list.paying.find(({ entry: one }) => one.id === 'ドルの契約');
      expect([row?.monthly, row?.share]).toEqual([undefined, undefined]);
      // 円にできないものは、割合の基準にしない
      expect(list.paying.find(({ entry: one }) => one.id === '円の契約')?.share).toBe(1);
      expect(list.paying.at(-1)).toBe(row);
    }
  });

  it('先の日のドルと、昔のドルは、いまの合計に関係しない', () => {
    const later = entry('これから', [
      price(3, '2026-01-01', 500),
      price(4, '2027-01-01', 20, { currency: 'usd' }),
    ]);
    const past = entry('円に戻した', [
      price(5, '2025-01-01', 20, { currency: 'usd' }),
      price(6, '2026-01-01', 3000),
    ]);
    const list = listMoney(items(later, past), TODAY);
    expect([list.monthly, list.yearly, list.dollars]).toEqual([3500, 42_000, 0]);
    expect(dollarPayments(items(later, past), TODAY)).toBe(0);
    // 通貨が替わった所は、値上げや値下げの数を出さない
    for (const change of list.changes) expect(change.difference).toBeUndefined();
  });
});

it('打つ欄の形と、読み取りは、どのセントでも行き来できる', () => {
  for (let step = 0; step <= 200_000; step += 1) {
    const cents = step < 100_000 ? step : step * 499_999;
    const amount = cents / 100;
    if (amount > 999_999_999) break;
    expect([cents, parsePayment(paymentText(amount), 'usd')]).toEqual([cents, amount]);
  }
});

it('ドルの欄は、打ち間違いと、ほかの通貨や大きすぎる数を読まない', () => {
  for (const text of [
    ...['1,2.50', '12.', '.5', '-1', '+1', '1e3', '0x10', 'Infinity', 'NaN'],
    ...['€20', '20 USD', '20円', '999999999.01', '1000000000', '12.345', '12..5', '1 2'],
  ]) {
    expect([text, parsePayment(text, 'usd')]).toEqual([text, undefined]);
  }
  for (const [text, currency] of [
    ['12.5', 'jpy'],
    ['$12', 'jpy'],
  ] as const) {
    expect(parsePayment(text, currency)).toBeUndefined();
  }
});

it('円とドルを行き来しても、前の通貨が記録に残らない', () => {
  const seen = price(2, '2026-01-01', 20, { currency: 'usd' });
  const back = toHistory(seen, { ...historyInput(seen), currency: 'jpy', amount: '3000' });
  expect(back).toEqual(price(2, '2026-01-01', 3000));
  expect(back).not.toHaveProperty('currency');
  const first = toPriceEntry(uuid(3), PAY.id, {
    ...{ amount: '980', currency: 'jpy', every: 1, on: '2026-01-01' },
  });
  expect(first).not.toHaveProperty('currency');
});

it('金額を隠すと、重なりの画面の金額は、ドルも円も数を出さない', () => {
  for (const [amount, currency] of [
    [12.34, 'usd'],
    [4567, undefined],
  ] as const) {
    const changed = price(2, '2026-01-01', amount, currency ? { currency } : {});
    const conflict = { key: 'history:x', item: 'history', mine: changed, theirs: undefined };
    const text = sideText(conflict as never, 'mine', {}, {}, true);
    expect(text).not.toMatch(/12\.34|4,567|4567/);
    expect(text).toContain(currency ? '•••ドル' : '•••円');
    expect(sideText(conflict as never, 'mine')).toContain(currency ? '12.34ドル' : '4,567円');
  }
});
