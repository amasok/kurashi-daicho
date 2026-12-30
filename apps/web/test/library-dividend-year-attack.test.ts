// 配当の月ごとの額の、年の変わり目・二重の数え・満期の月。中身は架空のもの
import type { Asset, CalendarDate, Product } from '@torisetsu/domain/library';
import { describe, expect, it } from 'vitest';
import { keeperOf } from '../src/contexts/library/application/asset-filter.ts';
import { listAssets } from '../src/contexts/library/application/assets.ts';
import { dividendYear, listPaid } from '../src/contexts/library/application/dividend-year.ts';
import { dividendRows } from '../src/contexts/library/application/dividends.ts';
import type { ProductEntry } from '../src/contexts/library/index.ts';

const day = (text: string) => text as CalendarDate;
const entry = (part: Partial<Product>, asset: Partial<Asset> = {}): ProductEntry => ({
  ...{ id: 'a', vaultId: 'mine', createdBy: null, version: 1, generation: 1, locked: null },
  ...{ waiting: null, unsentFiles: [], expired: [], deletedAt: null },
  product: {
    ...{ format: 1, kind: 'asset', name: 'ほしぞら食品', asset: { type: 'stock-jp', ...asset } },
    ...{ warranties: [], documents: [], editedAt: 1 },
    lots: [{ id: '000000000001', quantity: 100, wrapper: 'nisa-growth' }],
    ...part,
  },
});
const plan = (month: number) => ({
  ...{ id: String(month).padStart(12, '0'), month, amount: 10, checkedAt: 1 },
});
const record = (on: string, received = 500) => ({
  ...{ id: on.replaceAll('-', '').padStart(12, '0'), on: day(on), amount: 10, received },
});
function monthsOf(shown: ProductEntry, today: string, year: number) {
  const at = day(today);
  const keeps = keeperOf({ filter: {}, query: '' });
  const rows = dividendRows(listAssets([shown], [], at, false, [], keeps));
  const paid = listPaid([shown], [], at, [], keeps);
  const { months } = dividendYear(rows, paid, year, at, false);
  const found = (name: 'paid' | 'planned') =>
    months.flatMap((each) => (each[name] ? [each.month] : []));
  return {
    paid: found('paid'),
    planned: found('planned'),
    unrecorded: months.flatMap((each) => (each.unrecorded.length > 0 ? [each.month] : [])),
  };
}

describe('年の変わり目', () => {
  const stock = entry({ dividends: [plan(1), plan(12)], dividendLog: [record('2026-12-31')] });

  it('大晦日は、今月に入っていれば予定に数えず、来年は全部の月を出す', () => {
    expect(monthsOf(stock, '2026-12-31', 2026)).toEqual({
      ...{ paid: [12], planned: [], unrecorded: [1] },
    });
    expect(monthsOf(stock, '2026-12-31', 2027)).toEqual({
      ...{ paid: [], planned: [1, 12], unrecorded: [] },
    });
  });

  it('元日には、前の年の記録が実績になり、その年の予定はこれからになる', () => {
    expect(monthsOf(stock, '2027-01-01', 2026)).toEqual({
      ...{ paid: [12], planned: [], unrecorded: [] },
    });
    expect(monthsOf(stock, '2027-01-01', 2027)).toEqual({
      ...{ paid: [], planned: [1, 12], unrecorded: [] },
    });
  });
});

describe('満期の月', () => {
  const bond = (maturesOn: string) =>
    entry(
      { lots: [{ id: '000000000001', quantity: 1_000_000, wrapper: 'specific' }] },
      { type: 'bond', bond: { rate: 1200, months: [3, 9], maturesOn: day(maturesOn) } },
    );

  it('満期の月の利子は出し、次の月からは出さない', () => {
    expect(monthsOf(bond('2027-03-01'), '2027-03-31', 2027).planned).toEqual([3]);
    expect(monthsOf(bond('2026-09-20'), '2026-06-15', 2026).planned).toEqual([9]);
    expect(monthsOf(bond('2026-09-20'), '2026-06-15', 2027).planned).toEqual([]);
  });

  it('来年が満期なら、来年の満期の月の利子まで出す', () => {
    expect(monthsOf(bond('2027-03-01'), '2026-06-15', 2027).planned).toEqual([3]);
  });

  it('満期を過ぎた後の月は、「記録なし」にもしない', () => {
    expect(monthsOf(bond('2026-03-20'), '2026-12-15', 2026)).toMatchObject({
      ...{ planned: [], unrecorded: [3] },
    });
  });
});

it('今月の先の日付の記録は、実績にせず、予定を消さない', () => {
  const stock = entry({ dividends: [plan(6)], dividendLog: [record('2026-06-30')] });
  expect(monthsOf(stock, '2026-06-15', 2026)).toMatchObject({ paid: [], planned: [6] });
});
