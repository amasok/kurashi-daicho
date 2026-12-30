// 3 台が順に重ねても、まとめた売買をちょうど 1 度だけ数える (docs/assets.md の「まとめ方」)。
// まとめた ID を忘れるほど多い数も混ぜる。値は架空のもの
import * as fc from 'fast-check';
import { expect, it } from 'vitest';
import { addDays } from './calendar-date.ts';
import { mergeProducts } from './merge.ts';
import type { Product, Trade } from './product.ts';
import { careIdOf, date, stock } from './test-support.ts';
import { foldTrades } from './trade-fold.ts';

const LOT = careIdOf(1);
const base: Product = { ...stock, lots: [{ id: LOT, quantity: 1000, cost: 10 }] };
const dated = (first: number, count: number, from: string): Trade[] =>
  Array.from({ length: count }, (_, index) => ({
    ...{ id: careIdOf(100 + first + index), lotId: LOT, on: addDays(date(from), index) },
    ...{ kind: 'buy' as const, quantity: first + index, price: 100 },
  }));
const totals = ({ trades = [], tradeSums = [] }: Product) => ({
  count: trades.length + tradeSums.reduce((all, each) => all + each.count, 0),
  quantity:
    trades.reduce((all, each) => all + BigInt(each.quantity * 10_000), 0n) +
    tradeSums.reduce((all, each) => all + BigInt(each.quantity), 0n),
});
function merged(from: Product | null, mine: Product, theirs: Product) {
  const result = mergeProducts({ base: from, mine, theirs });
  if (result.status !== 'merged') return expect.fail(JSON.stringify(result));
  return result.product;
}

it('3 台が別々に足してまとめ、順に重ねても、どの売買もちょうど 1 度だけ数える', async () => {
  const sizes = fc.record({
    shared: fc.integer({ min: 0, max: 130 }),
    added: fc.tuple(fc.nat({ max: 70 }), fc.nat({ max: 70 }), fc.nat({ max: 70 })),
    keeps: fc.tuple(fc.nat({ max: 40 }), fc.nat({ max: 40 }), fc.nat({ max: 40 })),
    first: fc.nat({ max: 130 }),
  });
  await fc.assert(
    fc.property(sizes, ({ shared, added, keeps, first }) => {
      const start = dated(1, shared, '2024-01-01');
      const from = foldTrades({ ...base, trades: start }, Math.max(0, shared - first));
      const own = added.map((count, side) => dated(1000 * (side + 1), count, '2025-01-01'));
      const sides = own.map((trades, side) =>
        foldTrades({ ...from, trades: [...(from.trades ?? []), ...trades] }, keeps[side] ?? 0),
      );
      const [a, b, c] = sides as [Product, Product, Product];
      const all = totals({ ...base, trades: [...start, ...own.flat()] });
      const ab = merged(from, a, b);
      expect(totals(ab)).toEqual(
        totals({ ...base, trades: [...start, ...own.slice(0, 2).flat()] }),
      );
      expect(totals(merged(from, ab, c))).toEqual(all);
      expect(totals(merged(from, c, ab))).toEqual(all);
    }),
  );
});

interface Step {
  readonly device: number;
  readonly added: readonly Omit<Trade, 'id'>[];
  /** 残す数。まとめなければ null */
  readonly keep: number | null;
  readonly isSynced: boolean;
}
const LOTS = [LOT, careIdOf(2)];

/** 3 台が、足してまとめて、ばらばらの時に送る。元の記録は、台ごとに、最後に送ったときのもの */
function synced(steps: readonly Step[]) {
  const start: Product = { ...stock, lots: LOTS.map((id) => ({ id, quantity: 10_000, cost: 10 })) };
  const all: Trade[] = [];
  let server = start;
  const devices = [0, 1, 2].map(() => ({ from: start, mine: start }));
  const sync = (device: number) => {
    const { from, mine } = devices[device] ?? { from: start, mine: start };
    if (mine !== from) server = from === server ? mine : merged(from, mine, server);
    devices[device] = { from: server, mine: server };
  };
  for (const { device, added, keep, isSynced } of steps) {
    const trades = added.map((each, index) => ({
      ...each,
      id: careIdOf(100 + all.length + index),
    }));
    all.push(...trades);
    const { from, mine } = devices[device] ?? { from: start, mine: start };
    const next = { ...mine, trades: [...(mine.trades ?? []), ...trades] };
    const isChanged = trades.length > 0 || mine !== from;
    if (isChanged) devices[device] = { from, mine: keep === null ? next : foldTrades(next, keep) };
    if (isSynced) sync(device);
  }
  for (const device of [0, 1, 2]) sync(device);
  return { server, all: { ...start, trades: all } };
}
/** 持ち分と、買ったか売ったかごとの、件数・数・額 */
function totalsByKind({ trades = [], tradeSums = [] }: Product) {
  const found: Record<string, [number, bigint, bigint]> = {};
  const add = (key: string, count: number, quantity: bigint, amount: bigint) => {
    const [counted, units, paid] = found[key] ?? [0, 0n, 0n];
    found[key] = [counted + count, units + quantity, paid + amount];
  };
  for (const { lotId, kind, quantity, price = 0 } of trades) {
    const units = BigInt(quantity * 10_000);
    add(`${lotId} ${kind}`, 1, units, units * BigInt(price * 10_000));
  }
  for (const { lotId, kind, count, quantity, amount } of tradeSums) {
    add(`${lotId} ${kind}`, count, BigInt(quantity), BigInt(amount));
  }
  return found;
}

it('3 台がばらばらの時に何度も送っても、どの売買もちょうど 1 度だけ数える', async () => {
  const trade = fc.record({
    lotId: fc.constantFrom(...LOTS),
    on: fc.nat({ max: 700 }).map((day) => addDays(date('2024-01-01'), day)),
    kind: fc.constantFrom('buy' as const, 'sell' as const),
    quantity: fc.integer({ min: 1, max: 500 }),
    price: fc.integer({ min: 1, max: 900 }),
  });
  const step = fc.record({
    device: fc.nat({ max: 2 }),
    added: fc.array(trade, { maxLength: 60 }),
    keep: fc.option(fc.nat({ max: 12 })),
    isSynced: fc.boolean(),
  });
  await fc.assert(
    fc.property(fc.array(step, { minLength: 2, maxLength: 8 }), (steps) => {
      const { server, all } = synced(steps);
      expect(totalsByKind(server)).toEqual(totalsByKind(all));
    }),
  );
});

it.each([525_674_240, 1_999_811_584, 508_072_960])(
  '多く詰めた例で、件数がずれない (種 %i)',
  (seed) => {
    // 見つけたときの作り方のまま、同じ手順を作る
    let state = seed;
    const random = () => (state = (state * 1_103_515_245 + 12_345) & 0x7fffffff) / 0x7fffffff;
    const upTo = (max: number) => Math.floor(random() * (max + 1));
    const steps = Array.from({ length: 3 + upTo(6) }, (): Step => {
      const device = upTo(2);
      const added = Array.from({ length: upTo(70) }, () => {
        const on = addDays(date('2024-01-01'), upTo(700));
        const lotId = random() < 0.7 ? LOT : careIdOf(2);
        const kind = random() < 0.7 ? ('buy' as const) : ('sell' as const);
        const quantity = 1 + upTo(500);
        return { on, lotId, kind, quantity, ...(random() < 0.8 && { price: 1 + upTo(900) }) };
      });
      const keep = random() < 0.5 ? upTo(12) : null;
      return { device, added, keep, isSynced: random() < 0.4 };
    });
    const { server, all } = synced(steps);
    expect(totalsByKind(server)).toEqual(totalsByKind(all));
  },
);
