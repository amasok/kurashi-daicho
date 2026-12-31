// 現金・預金を、前の版との混ざりから確かめる。中身は架空のもの
import { describe, expect, it } from 'vitest';
import { removeBalance, setBalance } from './balance.ts';
import type { CalendarDate } from './calendar-date.ts';
import { currencyOf, isDollar } from './currency.ts';
import { mergeProducts } from './merge.ts';
import { type NewerProduct, parseProduct, type Product } from './product.ts';

/** v0.7.1 の `isKnownFormat` の写し。直さない */
function isKnownByV071(product: Product | NewerProduct): boolean {
  const { asset, history = [], format } = product;
  if (currencyOf(asset) === undefined) return false;
  return format === 4
    ? history.every(({ currency }) => currency === undefined || currency === 'usd')
    : history.every(({ currency }) => currency === undefined) &&
        format === (isDollar(asset) ? 2 : 1);
}

const day = (text: string) => text as CalendarDate;
const CASH: Product = {
  ...{ format: 5, kind: 'asset', name: 'ゆきだるま口座', asset: { type: 'cash' } },
  ...{ warranties: [], documents: [], editedAt: 1 },
  balances: [{ on: day('2026-12-01'), amount: 100, checkedAt: 1 }],
};
const made = (product: Product | string): Product => {
  if (typeof product === 'string') throw new Error(product);
  return product;
};
const merged = (mine: Product, theirs: Product): Product => {
  const result = mergeProducts({ base: CASH, mine, theirs });
  if (result.status !== 'merged') throw new Error(result.status);
  return result.product;
};

describe('前の版 (v0.7.1) との混ざり', () => {
  const added = made(setBalance(CASH, { on: day('2026-12-02'), amount: 0 }, 2));
  const removed = removeBalance(CASH, day('2026-12-01'), 3);

  it.each([
    ['足した', added],
    ['全部消した', removed],
    ['手放した', { ...CASH, disposedOn: day('2026-12-02'), editedAt: 4 }],
    ['消した', { ...CASH, deletedAt: 5 }],
    ['2 台で足して消した', merged(added, removed)],
    ['名前と残高を別々に直した', merged({ ...CASH, name: '別の名前' }, added)],
  ])('%s後も、前の版は直せない記録として読む', (_, product) => {
    expect(isKnownByV071(product)).toBe(false);
    expect(parseProduct(JSON.stringify(product))).toEqual({ status: 'editable', product });
  });

  it.each([
    { ...CASH, format: 1 },
    { ...CASH, format: 2 },
    { ...CASH, format: 6 },
    { ...CASH, asset: { type: 'stock-jp' } },
    {
      ...CASH,
      history: [
        {
          ...{ id: '00000000-0000-4000-8000-000000000001', on: '2026-01-01' },
          paymentId: '00000000-0000-4000-8000-000000000002',
          ...{ amount: 1, every: 1, currency: 'usd' },
        },
      ],
    },
    { ...CASH, asset: { type: 'cash', currency: 'eur' } },
  ])('組み合わせの違う記録は、この版でも直さない: %j', (crafted) => {
    expect(parseProduct(JSON.stringify(crafted)).status).not.toBe('editable');
  });
});
