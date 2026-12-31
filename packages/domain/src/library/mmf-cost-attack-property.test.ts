// MMF の取得額を、いろいろな分配金の記録と残高で壊しにいく。中身もレートも架空のもの
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { CalendarDate } from './calendar-date.ts';
import { mmfCost } from './mmf-cost.ts';
import type { DividendRecord, Product } from './product.ts';
import { careIdOf, date, mmf } from './test-support.ts';

const PAID_ON = date('2026-11-01');
const END = date('2026-12-28');
const day = (offset: number) =>
  new Date(Date.UTC(2026, 10, 1 + offset)).toISOString().slice(0, 10) as CalendarDate;
/** 1 ドル 150 円ちょうど。円への直し方を、手で確かめられるようにする */
const SEN = 15_000;
const TAX_KEPT = 79_685n;

/** 税引き後が、許すずれより十分大きくなる額 (セントか円) */
const record = fc.record({
  offset: fc.integer({ min: 1, max: 57 }),
  gross: fc.integer({ min: 200, max: 5_000_000 }),
  received: fc.option(fc.integer({ min: 200, max: 5_000_000 }), { nil: undefined }),
});

const world = fc.record({
  isUsd: fc.boolean(),
  start: fc.integer({ min: 1, max: 100_000_000 }),
  paidYen: fc.integer({ min: 1, max: 9_999_999_999 }),
  records: fc.array(record, { maxLength: 10 }),
  which: fc.constantFrom('all', 'before-last', 'none' as const),
});

type World = typeof world extends fc.Arbitrary<infer T> ? T : never;

function made({ isUsd, start, paidYen, records }: World, last: number) {
  const amountOf = (units: number) => (isUsd ? units / 100 : units);
  const dividendLog: DividendRecord[] = records.map((each, index) => ({
    id: careIdOf(index + 1),
    on: day(each.offset),
    amount: amountOf(each.gross),
    ...(each.received !== undefined && { received: amountOf(each.received) }),
  }));
  const product: Product = {
    ...mmf,
    asset: {
      ...{ type: 'mmf', ...(isUsd && { currency: 'usd' as const }) },
      paid: { yen: paidYen, on: PAID_ON, balance: amountOf(start) },
    },
    balances: [
      { on: PAID_ON, amount: amountOf(start), checkedAt: 1 },
      { on: END, amount: amountOf(last), checkedAt: 2 },
    ],
    dividendLog,
  };
  return product;
}

const netOf = ({ gross, received }: World['records'][number]): number =>
  received ?? Number((BigInt(gross) * TAX_KEPT) / 100_000n);
const chosen = ({ records, which }: World) =>
  which === 'none' ? [] : records.filter(({ offset }) => which === 'all' || day(offset) < END);
const total = (numbers: readonly number[]) => numbers.reduce((sum, each) => sum + each, 0);
const costOf = (product: Product) => mmfCost(product, END, () => SEN);

describe('分配金の手取りだけで増えた残高', () => {
  it('全部・残高の日より前だけ・再投資なし のどれでも、取得額が分かり、その分だけ足す', async () => {
    await fc.assert(
      fc.property(world, (given) => {
        const added = chosen(given);
        const product = made(given, given.start + total(added.map(netOf)));
        const yen = total(
          added.map((each) =>
            given.isUsd ? Math.round((netOf(each) * SEN) / 10_000) : netOf(each),
          ),
        );
        expect(costOf(product)).toEqual({ state: 'known', yen: given.paidYen + yen });
      }),
    );
  });

  it('ほかの増減があれば、取得額を出さない', async () => {
    await fc.assert(
      fc.property(world, fc.integer({ min: -10_000_000, max: 10_000_000 }), (given, delta) => {
        const nets = given.records.map(netOf);
        const before = given.records.filter(({ offset }) => day(offset) < END);
        const last = given.start + total(chosen(given).map(netOf)) + delta;
        const fits = (list: readonly World['records'][number][]) => {
          const slack = 2 * list.filter(({ received }) => received === undefined).length;
          return Math.abs(last - given.start - total(list.map(netOf))) <= slack;
        };
        fc.pre(last >= 0 && nets.length >= 0);
        fc.pre(![given.records, before, []].some(fits));
        expect(costOf(made(given, last))).toEqual({ state: 'moved' });
      }),
    );
  });
});
