// 売買を当てたいまの数・平均の買値・売ったときの差と、足す・直す・消す決まり (docs/assets.md)。値は架空のもの
import { describe, expect, it } from 'vitest';
import { uncheckedItems, addedByAgent } from './agent-mark.ts';
import { assetTotal } from './asset.ts';
import {
  canChangeType,
  removeLot,
  replaceLot,
  splitLot,
  undoSplit,
  type SplitPlan,
} from './asset-record.ts';
import { heldLot, heldLots, isEmptied, lotFigures, oneBarOf, tradeRows } from './holding.ts';
import { holdDays, lotDividend } from './dividend.ts';
import { parseProduct, type Product } from './product.ts';
import { staleItemsOf } from './stale-asset.ts';
import { careIdOf, date, gold, stock } from './test-support.ts';
import {
  addTrade,
  removeTrade,
  replaceTrade,
  type TradeInput,
  type TradeProblem,
} from './trade-record.ts';

const NOW = 2000;
const LOT = careIdOf(1);

function done(changed: Product | string): Product {
  if (typeof changed === 'string') throw new Error(changed);
  expect(parseProduct(JSON.stringify(changed)).status).toBe('editable');
  return changed;
}
type Given = Partial<TradeInput> & Pick<TradeInput, 'quantity'>;
let next = 100;
const entered = (part: Given): TradeInput => ({
  ...{ id: careIdOf((next += 1)), lotId: LOT, on: date('2026-01-10'), kind: 'buy', ...part },
});
const add = (product: Product, part: Given): Product | TradeProblem =>
  addTrade(product, entered(part), NOW);
const having = (from: Product, ...parts: Given[]): Product =>
  parts.reduce((product, part) => done(add(product, part)), from);
const held = (product: Product, id = LOT) => {
  const lot = product.lots?.find((each) => each.id === id);
  if (!lot) throw new Error('持ち分がない');
  return heldLot(product, lot);
};
const figures = (product: Product, price?: number) =>
  assetTotal(heldLots(product).map((lot) => lotFigures(product, lot, price)));
const only = (lot: object, type = 'stock-jp'): Product => ({
  ...stock,
  ...{ asset: { type }, lots: [{ id: LOT, quantity: 100, ...lot }] },
});

describe('いまの数と、平均の買値', () => {
  it('買うと平均が変わり、売っても平均は変わらない', () => {
    const bought = having(only({ cost: 1000 }), { quantity: 100, price: 2000 });
    expect(held(bought)).toMatchObject({ quantity: 200, average: 1500 });
    const sold = having(bought, {
      kind: 'sell',
      on: date('2026-02-01'),
      quantity: 50,
      price: 1800,
    });
    expect(held(sold)).toMatchObject({ quantity: 150, average: 1500, start: { quantity: 100 } });
    expect(figures(sold, 2000)).toMatchObject({ value: 300_000, cost: 225_000 });
    const lot = sold.lots?.[0];
    if (!lot) throw new Error('持ち分がない');
    expect(tradeRows(sold, lot)).toMatchObject([
      { quantity: 150, average: 1500, cost: 75_000, gain: 15_000, isPast: false },
      { quantity: 200, average: 1500, gain: undefined },
    ]);
  });

  it('途中では丸めない。割り切れない平均でも、買った額は合う', () => {
    const three = having(
      only({ quantity: 1, cost: 100 }),
      { quantity: 1, price: 100 },
      { quantity: 1, price: 101 },
    );
    expect(held(three).average).toBe(100.3333);
    expect(figures(three).cost).toBe(301);
    const many = having(
      only({ quantity: 0.1, cost: 0.1 }, 'fund'),
      ...Array.from({ length: 30 }, () => ({ quantity: 0.1, price: 0.1 })),
    );
    expect(held(many)).toMatchObject({ quantity: 3.1, average: 0.1 });
    // 7 つを 13 に割ってから戻しても、元と同じ
    const back = having(
      only({ quantity: 7, cost: 10_000.0001 }),
      { quantity: 6, price: 3 },
      { kind: 'sell', on: date('2026-01-11'), quantity: 12 },
    );
    expect(held(back).average).toBe(Number(((7 * 10_000.0001 + 18) / 13).toFixed(4)));
  });

  it('同じ日なら、買った・売った・実際の数に合わせた、の順に当てる', () => {
    const day = having(only({ cost: 1000 }), { kind: 'adjust', quantity: 7 }, { quantity: 50 });
    const sold = having(day, { kind: 'sell', quantity: 150 });
    expect(held(sold).quantity).toBe(7);
  });

  it('実際の数に合わせると、前の記録は数えない。買値を入れなければ、平均はそのまま', () => {
    const before = having(only({ cost: 1000 }), { quantity: 100, price: 2000 });
    const on = date('2026-02-01');
    const adjusted = having(before, { kind: 'adjust', on, quantity: 199.5 });
    expect(held(adjusted)).toMatchObject({ quantity: 199.5, average: 1500 });
    const costed = having(before, { kind: 'adjust', on, quantity: 199.5, cost: 1510.5 });
    expect(held(costed)).toMatchObject({ quantity: 199.5, average: 1510.5 });
    const lot = costed.lots?.[0];
    expect(lot && tradeRows(costed, lot).map(({ isPast }) => isPast)).toEqual([false, true]);
    // 前の日の買い増しは、履歴に残るだけ
    expect(held(having(costed, { quantity: 1000, price: 1 }))).toEqual(held(costed));
  });

  it('買値が分からない買い増しがあると、平均は分からない。売り切ってから買い直せば、また分かる', () => {
    const unknown = having(only({ cost: 1000 }), { quantity: 100 });
    expect(held(unknown)).toMatchObject({ quantity: 200, average: undefined });
    expect(figures(unknown, 1000)).toMatchObject({ value: 200_000, cost: undefined, uncosted: 1 });
    const again = having(
      unknown,
      { kind: 'sell', on: date('2026-02-01'), quantity: 200, price: 1 },
      { on: date('2026-03-01'), quantity: 10, price: 500 },
    );
    expect(held(again)).toMatchObject({ quantity: 10, average: 500 });
  });

  it('全部売った持ち分は、合計にも、値段の分からない数にも入れない。更新も頼まない', () => {
    const sold = having(only({ cost: 1000 }), { kind: 'sell', quantity: 100, price: 1200 });
    expect(isEmptied(held(sold))).toBe(true);
    for (const price of [undefined, 1500]) {
      expect(figures(sold, price)).toEqual({
        ...{
          value: undefined,
          cost: undefined,
          gain: undefined,
          unvalued: 0,
          uncosted: 0,
          unrated: 0,
        },
      });
    }
    expect(staleItemsOf(sold, NOW, date('2026-12-28'))).toEqual([]);
    const paying: Product = {
      ...sold,
      dividends: [{ id: careIdOf(5), amount: 10, month: 6, holdUntil: '03-29', checkedAt: 1 }],
    };
    expect(holdDays(paying)).toEqual([]);
    expect(
      lotDividend(paying, held(paying), { value: 0, cost: 0 }, date('2026-12-28')),
    ).toBeUndefined();
  });

  it('多く売ったことになった持ち分は、0 とみなさず、合計から外す。実際の数に合わせると直る', () => {
    const sale = { id: careIdOf(9), lotId: LOT, on: date('2026-01-10'), kind: 'sell' };
    const wrong: Product = { ...only({ cost: 1000 }), trades: [{ ...sale, quantity: 101 }] };
    expect(held(wrong)).toMatchObject({ quantity: undefined, average: 1000 });
    expect(figures(wrong, 1000)).toMatchObject({ value: undefined, cost: undefined, unvalued: 1 });
    const later = having(wrong, { on: date('2026-01-11'), quantity: 50, price: 1000 });
    expect(held(later).quantity).toBeUndefined();
    const fixed = having(later, { kind: 'adjust', on: date('2026-02-01'), quantity: 10 });
    expect(held(fixed)).toMatchObject({ quantity: 10, average: 1000 });
    // 知らない種類と、範囲を外れた値も、数えずに伝える
    for (const part of [{ kind: 'later' }, { quantity: -1 }, { quantity: 1, price: -1 }]) {
      const odd: Product = { ...wrong, trades: [{ ...sale, quantity: 1, ...part }] };
      expect(held(odd).quantity, JSON.stringify(part)).toBeUndefined();
    }
  });
});

describe('足す・直す・消す', () => {
  const base = only({ cost: 1000, boughtOn: date('2026-01-05') });

  it('決まりに合わないものは断る', () => {
    const cases: [Given, TradeProblem][] = [
      [{ quantity: 0 }, 'invalid'],
      [{ quantity: 1.00001 }, 'invalid'],
      [{ quantity: 1, price: -1 }, 'invalid'],
      [{ quantity: 1, cost: 1 }, 'invalid'],
      [{ kind: 'adjust', quantity: 1, price: 1 }, 'invalid'],
      [{ quantity: 9_999_999_999 }, 'invalid'],
      [{ quantity: 1, lotId: careIdOf(77) }, 'changed'],
      [{ quantity: 1, on: date('2026-01-04') }, 'before-start'],
      [{ kind: 'sell', quantity: 100.0001 }, 'not-enough'],
    ];
    for (const [part, problem] of cases) expect(add(base, part), problem).toBe(problem);
    const input = entered({ quantity: 1 });
    expect(addTrade(done(addTrade(base, input, NOW)), input, NOW)).toBe('changed');
    expect(done(add(base, { quantity: 1, on: date('2026-01-05') })).editedAt).toBe(NOW);
  });

  it('前の日付の売りや、買い増しを消すことで、後の売りに足りなくなるなら断る', () => {
    const [buy, sell] = [
      entered({ quantity: 50, price: 1100 }),
      entered({ kind: 'sell', on: date('2026-02-01'), quantity: 140 }),
    ];
    const both = done(addTrade(done(addTrade(base, buy, NOW)), sell, NOW));
    expect(add(both, { kind: 'sell', quantity: 11 })).toBe('not-enough');
    expect(removeTrade(both, buy.id, NOW)).toBe('not-enough');
    expect(replaceTrade(both, { ...buy, quantity: 39 }, NOW)).toBe('not-enough');
    expect(replaceTrade(both, { ...buy, kind: 'sell' }, NOW)).toBe('invalid');
    const lot = both.lots?.[0];
    if (!lot) throw new Error('持ち分がない');
    expect(replaceLot(both, { ...lot, quantity: 89 }, NOW)).toBe('not-enough');
    expect(replaceLot(both, { ...lot, boughtOn: date('2026-01-11') }, NOW)).toBe('traded-before');
    expect(held(done(replaceTrade(both, { ...buy, quantity: 60 }, NOW))).quantity).toBe(20);
    expect(held(done(removeTrade(both, sell.id, NOW))).quantity).toBe(150);
    expect(done(removeTrade(done(removeTrade(both, sell.id, NOW)), buy.id, NOW))).toEqual({
      ...base,
      editedAt: NOW,
    });
  });

  it('直しても知らない項目は残り、確かめたことになる。持ち分を消すと、売買も消える', () => {
    const input = entered({ quantity: 50, price: 1100 });
    const added = done(addTrade(base, input, NOW));
    const marked = addedByAgent(
      { ...added, trades: (added.trades ?? []).map((trade) => ({ ...trade, later: 1 })) },
      '架空',
      5,
    );
    expect(uncheckedItems(marked)).toContain(`trade:${input.id}`);
    const changed = done(replaceTrade(marked, { ...input, price: undefined }, NOW));
    expect(changed.trades).toEqual([
      { id: input.id, lotId: LOT, on: '2026-01-10', kind: 'buy', quantity: 50, later: 1 },
    ]);
    expect(uncheckedItems(changed)).not.toContain(`trade:${input.id}`);
    const removed = removeLot(marked, LOT, NOW);
    expect(removed).not.toHaveProperty('trades');
    expect(uncheckedItems(removed)).not.toContain(`trade:${input.id}`);
  });

  it('売買があれば、数の意味が変わる種類には替えられない', () => {
    expect(canChangeType({ ...having(base, { quantity: 1 }), lots: [], quotes: [] }, 'gold')).toBe(
      false,
    );
  });
});

describe('金', () => {
  // 1 kg を 3 本、1 g 4300.5 円
  const plan = (part: Partial<SplitPlan>): SplitPlan => ({
    ...{ id: LOT, on: date('2024-09-03'), count: 3, weight: 100, into: 30, ...part },
  });
  const bar = (part: Given): Given => ({ on: date('2020-01-10'), ...part });
  const grams = (product: Product) =>
    heldLots(product).reduce((all, { quantity = NaN, weight = 0 }) => all + quantity * weight, 0);
  const costOf = (product: Product) => figures(product).cost;

  it('重さが違うバーは足せず、売買のある持ち分の重さは替えられない', () => {
    expect(add(gold, bar({ quantity: 1, weight: 500 }))).toBe('other-weight');
    expect(add(gold, bar({ quantity: 1.5 }))).toBe('invalid');
    const bought = having(gold, bar({ quantity: 1, price: 6000 }));
    expect(bought.trades).toMatchObject([{ weight: 1000 }]);
    expect(costOf(bought)).toBe(3 * 4_300_500 + 6_000_000);
    const lot = bought.lots?.[0];
    if (!lot) throw new Error('持ち分がない');
    expect(replaceLot(bought, { ...lot, weight: 500 }, NOW)).toBe('traded-weight');
    // ほかの端末が、重さを替えていた
    expect(held({ ...bought, lots: [{ ...lot, weight: 500 }] }).quantity).toBeUndefined();
  });

  it('精錬分割した持ち分には買い足せず、一部を売ることはできる', () => {
    const divided = done(splitLot(gold, plan({}), NOW));
    const after = { on: date('2025-01-10') };
    expect(add(divided, { ...after, quantity: 1, price: 1 })).toBe('split-lot');
    expect(add(divided, { kind: 'sell', quantity: 1, on: date('2024-09-02') })).toBe(
      'before-start',
    );
    expect(add(divided, { ...after, kind: 'adjust', quantity: 31 })).toBe('invalid');
    expect(add(divided, { ...after, kind: 'adjust', quantity: 3, cost: 1 })).toBe('invalid');
    const sold = having(divided, { ...after, kind: 'sell', quantity: 10, price: 20_000 });
    expect(costOf(sold)).toBe((3 * 4_300_500 * 20) / 30);
    const lot = sold.lots?.[0];
    expect(lot && tradeRows(sold, lot)[0]).toMatchObject({
      ...{ quantity: 20, cost: 4_300_500, gain: 20_000_000 - 4_300_500 },
    });
    // 分割を取り消すと、分けたバーを売った記録も消えて、前のバーに戻る
    const undone = done(undoSplit(sold, LOT, NOW));
    expect(undone).toEqual({ ...gold, editedAt: NOW });
  });

  it.each([
    [1, 10],
    [4, 40],
  ])(
    '売買のある持ち分から %i 本を分割しても、金の量と買った額は変わらず、取り消すと戻る',
    (count, into) => {
      const bought = having(
        { ...gold, lots: (gold.lots ?? []).map((lot) => ({ ...lot, cost: 4300.0001 })) },
        bar({ quantity: 3, price: 6000.3333 }),
        bar({ kind: 'sell', on: date('2021-01-10'), quantity: 2, price: 7000 }),
      );
      const divided = done(splitLot(bought, plan({ count, into }), NOW));
      expect(grams(divided)).toBe(4000);
      expect(Math.abs((costOf(divided) ?? 0) - (costOf(bought) ?? 0))).toBeLessThanOrEqual(1);
      expect(divided.lots).toHaveLength(2);
      const received = divided.lots?.[1];
      if (!received) throw new Error('分けた分がない');
      expect(received).toMatchObject({ quantity: into, weight: 100, boughtOn: '2012-05-18' });
      const one = lotFigures(divided, oneBarOf(heldLot(divided, received)), undefined).cost;
      expect(one).toBe(Math.round(((3 * 4300.0001 + 3 * 6000.3333) / 6) * 100));
      // 元の履歴から、分割に出した分だけを消すことはできない
      expect(removeTrade(divided, divided.trades?.at(-1)?.id ?? '', NOW)).toBe('changed');
      // 分割より前の買値を直すと、分けた分の買った額とずれるので断る
      const [buy] = divided.trades ?? [];
      if (!buy) throw new Error('買い増しがない');
      expect(replaceTrade(divided, { ...buy, kind: 'buy', price: 1 }, NOW)).toBe('split-later');
      expect(done(undoSplit(divided, received.id, NOW))).toEqual({ ...bought, editedAt: NOW });
    },
  );

  it('分割した日に足りない本数は、分割できない。買値を直すと、残した額は使わない', () => {
    const bought = having(gold, { on: date('2025-01-10'), quantity: 2, price: 6000 });
    expect(splitLot(bought, plan({ count: 4, into: 40 }), NOW)).toBe('not-enough');
    const divided = done(splitLot(bought, plan({ count: 3, into: 30 }), NOW));
    const received = divided.lots?.[1];
    if (!received) throw new Error('分けた分がない');
    expect(received.split?.paid).toBe(3 * 4_300_500);
    expect(replaceLot(divided, { ...received, account: '自宅' }, NOW)).toMatchObject({
      lots: [{}, { split: { paid: 3 * 4_300_500 } }],
    });
    const cheaper = done(replaceLot(divided, { ...received, cost: 4000 }, NOW));
    expect(cheaper.lots?.[1]?.split).not.toHaveProperty('paid');
    expect(costOf(cheaper)).toBe(2 * 6_000_000 + 3 * 4_000_000);
  });
});
