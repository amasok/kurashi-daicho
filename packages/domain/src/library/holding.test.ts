// 数の分からない持ち分の額と、当てる順の境目 (docs/assets.md の「売買の記録」)。値は架空のもの
import { describe, expect, it } from 'vitest';
import { heldLot, heldLots, isInside, lotFigures, tradeRows } from './holding.ts';
import type { Asset, Lot, Product, Trade } from './product.ts';
import { careIdOf, date, dollar, gold, stock } from './test-support.ts';

const LOT = careIdOf(1);
const trade = (number: number, on: string, part: Partial<Trade>): Trade => ({
  ...{ id: careIdOf(number), lotId: LOT, on: date(on), kind: 'buy', quantity: 1, price: 100 },
  ...part,
});
function figures(product: Product, price: number, usdSen?: number) {
  const [lot] = heldLots(product);
  if (!lot) throw new Error('持ち分がない');
  return lotFigures(product, lot, price, usdSen);
}

describe('ドル建ての額', () => {
  const lots: readonly Lot[] = [{ id: LOT, quantity: 10, cost: 100.5, usdSen: 15_000 }];
  const held = (part: Partial<Product>): Product => ({ ...dollar, lots, ...part });

  it('持っている数より多く売っていれば、0 とせず、分からないものにする', () => {
    const oversold = held({ trades: [trade(20, '2026-03-02', { kind: 'sell', quantity: 11 })] });
    expect(heldLots(oversold)[0]?.quantity).toBeUndefined();
    expect(figures(oversold, 150, 16_000)).toEqual({
      ...{ value: undefined, cost: undefined },
      dollars: { value: undefined, cost: undefined, costNow: undefined },
    });
    expect(figures(held({}), 150, 16_000)).toEqual({
      ...{ value: 240_000, cost: 150_750 },
      dollars: { value: 150_000, cost: 100_500, costNow: 160_800 },
    });
  });

  it.each([0, -1, 1e300])('細工した、値段の単位 (%d) では、例外を投げず、額を出さない', (per) => {
    const asset: Asset = { ...dollar.asset, type: 'stock-foreign', per };
    expect(figures(held({ asset }), 150, 16_000)).toMatchObject({
      ...{ value: undefined, cost: undefined },
      dollars: { value: undefined, cost: undefined },
    });
  });
});

describe('精錬分割した金の、買った額', () => {
  const bars = (part: Partial<Lot>, trades: readonly Trade[] = []): Product => ({
    ...gold,
    lots: [
      {
        ...{ id: LOT, quantity: 10, weight: 100, cost: 5000 },
        split: { on: date('2024-09-03'), weight: 1000, quantity: 1, into: 10, paid: 5_000_000 },
        ...part,
      },
    ],
    trades,
  });
  const costOf = (product: Product) => figures(product, 6000).cost;

  it('残っている本数の分だけにする', () => {
    expect(costOf(bars({}))).toBe(5_000_000);
    const sold = [trade(20, '2026-03-02', { kind: 'sell', quantity: 4, weight: 100 })];
    expect(costOf(bars({}, sold))).toBe(3_000_000);
    // もらったもの
    const split = { on: date('2024-09-03'), weight: 1000, quantity: 1, into: 10, paid: 0 };
    expect(costOf(bars({ split }))).toBe(0);
  });

  it('受け取った本数より多く持っていれば、数が合わないので出さない', () => {
    expect(costOf(bars({ quantity: 11 }))).toBeUndefined();
    const more = [trade(20, '2026-03-02', { kind: 'adjust', quantity: 11, weight: 100 })];
    expect(costOf(bars({}, more))).toBeUndefined();
  });

  it.each([-1, 0.5, 2 ** 60])('細工した額 (%d) は使わない', (paid) => {
    const split = { on: date('2024-09-03'), weight: 1000, quantity: 1, into: 10, paid };
    expect(costOf(bars({ split }))).toBeUndefined();
  });
});

it('同じ日なら、買った・売った・実際の数に合わせた、の順に当てる', () => {
  const on = '2026-03-02';
  const product: Product = {
    ...stock,
    lots: [{ id: LOT, quantity: 0.0001, cost: 100 }],
    trades: [
      trade(20, on, { kind: 'adjust', quantity: 7 }),
      trade(21, on, { kind: 'sell', quantity: 3 }),
      trade(22, on, { kind: 'buy', quantity: 5 }),
    ],
  };
  const [lot] = product.lots ?? [];
  if (!lot) throw new Error('持ち分がない');
  expect(heldLot(product, lot).quantity).toBe(7);
  // 履歴は新しい順
  expect(tradeRows(product, lot).map(({ quantity }) => quantity)).toEqual([7, 2.0001, 5.0001]);
});

it('まとめた合計の途中の日かは、同じ日なら買った分を先に当てることに合わせて決める', () => {
  const [from, middle, to] = [date('2026-01-05'), date('2026-02-05'), date('2026-03-05')];
  const inside = (kind: string, entered: string) =>
    [from, middle, to].map((on) => isInside({ kind, from, to }, on, entered));
  expect(inside('buy', 'buy')).toEqual([false, false, false]);
  expect(inside('sell', 'buy')).toEqual([false, true, true]);
  expect(inside('buy', 'sell')).toEqual([true, true, false]);
  expect(inside('buy', 'adjust')).toEqual([true, true, false]);
});
