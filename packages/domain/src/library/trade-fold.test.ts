// 古い売買のまとめと、2 台の重なり (docs/assets.md の「古い売買をまとめる」)。値は架空のもの
import { describe, expect, it } from 'vitest';
import { removeLot, replaceLot, splitLot, undoSplit } from './asset-record.ts';
import { addDays, addMonths, type CalendarDate } from './calendar-date.ts';
import { heldLot } from './holding.ts';
import { mergeProducts, type Side } from './merge.ts';
import {
  type FoldedTrade,
  MAX_FOLDED_TRADE_IDS,
  MAX_TRADES,
  parseProduct,
  type Product,
  type Trade,
} from './product.ts';
import { careIdOf, date, gold, stock } from './test-support.ts';
import { foldTrades, withinTrades } from './trade-fold.ts';
import { addTrade, removeTrade, replaceTrade } from './trade-record.ts';

const LOT = careIdOf(1);
const OTHER = careIdOf(2);
const START = date('2020-01-10');

function done(changed: Product | string): Product {
  if (typeof changed === 'string') throw new Error(changed);
  expect(parseProduct(JSON.stringify(changed)).status).toBe('editable');
  return changed;
}
const base: Product = {
  ...stock,
  lots: [
    { id: LOT, quantity: 1000, cost: 1500.5 },
    { id: OTHER, quantity: 1000, cost: 10 },
  ],
};
const trade = (index: number, part: Partial<Trade> = {}): Trade => ({
  ...{ id: careIdOf(100 + index), lotId: LOT, on: addMonths(START, index), kind: 'buy' },
  ...{ quantity: 1.2345, price: 1000.0001 + index, ...part },
});
const adding = (product: Product, each: Trade, now = 2000): Product =>
  done(addTrade(product, { ...each, kind: each.kind as 'buy' }, now));
const divisorOf = (a: bigint, b: bigint): bigint => (b === 0n ? a : divisorOf(b, a % b));
/** 丸めていない平均まで比べる */
const holdings = (product: Product) =>
  (product.lots ?? []).map((lot) => {
    const { quantity, unitCost } = heldLot(product, lot);
    if (!unitCost) return { id: lot.id, quantity, cost: undefined };
    const divisor = divisorOf(unitCost.top, unitCost.bottom);
    return {
      ...{ id: lot.id, quantity },
      cost: `${String(unitCost.top / divisor)}/${String(unitCost.bottom / divisor)}`,
    };
  });
function merged(from: Product | null, mine: Product, theirs: Product): Product {
  const result = mergeProducts({ base: from, mine, theirs });
  if (result.status !== 'merged') throw new Error(JSON.stringify(result));
  expect(parseProduct(JSON.stringify(result.product)).status).toBe('editable');
  return result.product;
}
const countOf = ({ trades = [], tradeSums = [] }: Product) =>
  trades.length + tradeSums.reduce((all, { count }) => all + count, 0);

/** ないと困るもの */
function must<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('missing');
  return value;
}
const range = (first: number, last: number): number[] =>
  Array.from({ length: last - first + 1 }, (_, index) => first + index);

/** 種を固定した乱数 */
function randomOf(seed: number) {
  let state = seed;
  return (limit: number): number => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return Math.floor((state / 2_147_483_648) * limit);
  };
}

describe('まとめる前と後', () => {
  it('数も平均の買値も変わらない', () => {
    const random = randomOf(7);
    for (let turn = 0; turn < 60; turn += 1) {
      const trades = Array.from({ length: 30 }, (_, index) => {
        const kind = ['buy', 'buy', 'buy', 'sell', 'adjust'][random(5)] ?? 'buy';
        const { price, ...each } = trade(random(20), {
          ...{ id: careIdOf(100 + index), kind, lotId: random(3) ? LOT : OTHER },
          quantity: (random(400_000) + 1) / 10_000,
        });
        const isPriced = kind !== 'adjust' && random(12) > 0;
        return { ...each, ...(isPriced && price !== undefined && { price }) };
      });
      const product = { ...base, trades };
      for (const keep of [25, 12, 0]) {
        const folded = foldTrades(product, keep);
        expect(countOf(folded)).toBe(30);
        expect(holdings(folded), `${String(turn)} ${String(keep)}`).toEqual(holdings(product));
        expect(holdings(foldTrades(folded, 0))).toEqual(holdings(product));
        expect(parseProduct(JSON.stringify(folded)).status).toBe('editable');
      }
    }
  });

  it('上限を超えたら、古いものからまとめる。続けて買った分は、1 つになる', () => {
    let product = base;
    for (let index = 0; index < MAX_TRADES + 5; index += 1) product = adding(product, trade(index));
    expect(product.trades).toHaveLength(MAX_TRADES);
    expect(product.tradeSums).toMatchObject([{ count: 5, from: '2020-01-10', to: '2020-05-10' }]);
    // まとめたものを、もう一度は足せない。いちばん古いものを足すと、すぐに合計に入る
    expect(addTrade(product, { ...trade(3), kind: 'buy' }, 2000)).toBe('changed');
    const older = adding(product, trade(90, { on: date('2020-02-20') }));
    expect(older.tradeSums).toMatchObject([{ count: 6 }]);
    // まとめた分の途中には、売った記録を入れられない
    const sell = { ...trade(91, { on: date('2020-02-20') }), kind: 'sell' as const };
    expect(addTrade(product, sell, 2000)).toBe('in-folded');
  });
});

describe('2 台の重なり', () => {
  it('別々に買い増すと、両方が残る', () => {
    const mine = adding(base, trade(1, { quantity: 10 }));
    const theirs = adding(base, trade(2, { quantity: 20 }), 3000);
    expect(
      heldLot(merged(base, mine, theirs), base.lots?.[0] ?? { id: LOT, quantity: 0 }),
    ).toMatchObject({ quantity: 1030 });
  });

  it('同じ売買を別々に直したら、選んでもらう。片方が消して片方が直したら、直したほうを残す', () => {
    const from = adding(base, trade(1));
    const edit = (price: number) =>
      done(replaceTrade(from, { ...trade(1), kind: 'buy', price }, 3000));
    expect(mergeProducts({ base: from, mine: edit(1), theirs: edit(2) })).toMatchObject({
      conflicts: [{ key: `trade:${careIdOf(101)}` }],
    });
    const removed = done(removeTrade(from, careIdOf(101), 3000));
    expect(merged(from, removed, edit(2)).trades).toMatchObject([{ price: 2 }]);
  });

  it('片方が持ち分を消し、もう片方が買い増すと、持ち分も一緒に消えた売買も戻る。消し直せば、どちらも消える', () => {
    const full = Array.from({ length: MAX_TRADES + 3 }, (_, index) => trade(index));
    const from = done(withinTrades({ ...base, trades: full }));
    expect(from.tradeSums).toMatchObject([{ count: 3 }]);
    const kept = done(removeTrade(from, careIdOf(110), 2500));
    const mine = removeLot(kept, LOT, 3000);
    const theirs = adding(from, trade(70));
    for (const both of [merged(kept, mine, adding(kept, trade(70))), merged(from, mine, theirs)]) {
      expect(both.lots?.map(({ id }) => id).sort()).toEqual([LOT, OTHER]);
      expect(both.tradeSums?.[0]?.count).toBeGreaterThanOrEqual(3);
      expect(
        holdings(both)[both.lots?.findIndex(({ id }) => id === LOT) ?? 0]?.quantity,
      ).toBeDefined();
    }
    expect(holdings(merged(from, mine, theirs)).sort((a, b) => (a.id < b.id ? -1 : 1))).toEqual(
      holdings(theirs),
    );
    const gone = removeLot(theirs, LOT, 4000);
    expect(merged(theirs, gone, theirs)).not.toHaveProperty('tradeSums');
    // 持ち分を消しただけなら、そのまま消える
    expect(countOf(merged(from, mine, { ...from, note: '相手' }))).toBe(0);
  });

  it('足す・直す・消す・まとめるを 2 台で重ねても、どの売買も、ちょうど 1 度だけ数える', () => {
    const random = randomOf(11);
    for (let turn = 0; turn < 300; turn += 1) {
      const first = Array.from({ length: 12 }, (_, index) =>
        trade(index, { lotId: random(2) ? LOT : OTHER, kind: random(4) ? 'buy' : 'sell' }),
      );
      const from = foldTrades({ ...base, trades: first }, 12 - random(6));
      const edit = (side: number) => {
        let product = from;
        /** まとめたか消した売買 */
        const [gone, changed] = [new Set<string>(), new Map<string, Trade>()];
        for (let step = 0; step < 6; step += 1) {
          const { trades = [] } = product;
          const found = trades[random(trades.length)];
          const what = random(4);
          if (what === 0) {
            const added = trade(random(12), {
              ...{ id: careIdOf(1000 * side + step), lotId: random(2) ? LOT : OTHER },
            });
            product = { ...product, trades: [...trades, added] };
            changed.set(added.id, added);
          } else if (what === 1 && found) {
            const other = { ...found, quantity: side + step / 10, price: 5 * side };
            product = { ...product, trades: trades.map((each) => (each === found ? other : each)) };
            changed.set(found.id, other);
          } else if (what === 2 && found) {
            product = { ...product, trades: trades.filter((each) => each !== found) };
            gone.add(found.id);
          } else {
            product = foldTrades(product, Math.max(0, trades.length - random(3)));
          }
        }
        return { product, gone, changed };
      };
      const [mine, theirs] = [edit(1), edit(2)];
      const folded = (product: Product) =>
        new Map((product.tradeFolded ?? []).map((entry) => [entry.id, entry]));
      const [own, other, old] = [mine.product, theirs.product, from].map(folded);
      if (!own || !other || !old) throw new Error('ない');
      const choices: Record<string, Side> = {};
      for (const id of mine.changed.keys()) choices[`trade:${id}`] = 'theirs';
      const versions = { base: from, mine: mine.product, theirs: theirs.product };
      const result = mergeProducts(versions, choices);
      if (result.status !== 'merged') throw new Error(JSON.stringify(result));

      /** まとめ方とは別に、1 つずつ、どの値で 1 度数えるかを決める */
      const expected = new Map<string, Pick<FoldedTrade, 'quantity' | 'price'>>();
      const ids = [...first, ...mine.changed.values(), ...theirs.changed.values()];
      for (const { id } of ids) {
        const start = first.find((each) => each.id === id);
        const value =
          old.get(id) ??
          other.get(id) ??
          own.get(id) ??
          (theirs.gone.has(id) && mine.gone.has(id)
            ? undefined
            : theirs.gone.has(id)
              ? mine.changed.get(id)
              : mine.gone.has(id)
                ? theirs.changed.get(id)
                : (theirs.changed.get(id) ?? mine.changed.get(id) ?? start));
        if (value) expected.set(id, value);
      }
      const { trades = [], tradeSums = [] } = result.product;
      const units = (value: number) => BigInt(Math.round(value * 10_000));
      const sums = (list: readonly Pick<FoldedTrade, 'quantity' | 'price'>[]) => ({
        count: list.length,
        quantity: list.reduce((all, { quantity }) => all + units(quantity), 0n),
        amount: list.reduce(
          (all, { quantity, price = 0 }) => all + units(quantity) * units(price),
          0n,
        ),
      });
      const listed = sums(trades);
      expect(
        {
          count: listed.count + tradeSums.reduce((all, { count }) => all + count, 0),
          quantity: tradeSums.reduce((all, each) => all + BigInt(each.quantity), listed.quantity),
          amount: tradeSums.reduce((all, each) => all + BigInt(each.amount), listed.amount),
        },
        String(turn),
      ).toEqual(sums([...expected.values()]));
    }
  });

  it('元が分からないとき、片方だけがまとめていても、2 度は数えない', () => {
    const trades = Array.from({ length: 8 }, (_, index) => trade(index));
    const all = { ...base, trades };
    const both = merged(null, foldTrades(all, 5), all);
    expect(countOf(both)).toBe(8);
    expect(holdings(both)).toEqual(holdings(all));
    const more = merged(null, foldTrades(all, 5), foldTrades(all, 3));
    expect(holdings(more)).toEqual(holdings(all));
  });
});

describe('まとめた ID も値も、残る数には上限がある', () => {
  /** 日付の古い順に、`count` 個 */
  const dated = (first: number, count: number, from: string): Trade[] =>
    Array.from({ length: count }, (_, index) =>
      trade(first + index, { on: addDays(date(from), index), quantity: first + index }),
    );
  const quantityOf = (product: Product) => heldLot(product, must(product.lots?.[0])).quantity;
  const numbers = (product: Product) => ({
    count: countOf(product),
    quantity: quantityOf(product),
  });

  it('多くまとめたほうが、まとめた ID を忘れていても、片方が消した売買と取り違えない', () => {
    const [first, more] = [dated(1, 60, '2024-01-01'), dated(200, 40, '2024-06-01')];
    const from = { ...base, trades: first };
    // 100 個のうち 1 つを消し、96 個をまとめる。値が 30 個、ID が 60 個まで残り、6 個は何も残らない
    const removed = done(removeTrade(from, careIdOf(150), 3000));
    const theirs = foldTrades({ ...removed, trades: [...(removed.trades ?? []), ...more] }, 3);
    expect(theirs).toMatchObject({ tradeFolded: { length: 30 }, tradeFoldedIds: { length: 60 } });
    const mine = foldTrades(from, 0);
    const all = { ...base, trades: [...first, ...more] };
    expect(numbers(merged(from, mine, theirs))).toEqual(numbers(all));
    expect(numbers(merged(from, theirs, mine))).toEqual(numbers(all));
  });

  it('元が分からず、別々の売買を多くまとめていても、両方の合計を足す', () => {
    const [own, others] = [dated(1, 40, '2024-01-01'), dated(200, 35, '2024-03-01')];
    // 5 個は、両方がまとめたもの。片方には ID しか残っていない
    const shared = own.slice(0, 5);
    const mine = foldTrades({ ...base, trades: own }, 0);
    const theirs = foldTrades({ ...base, trades: [...shared, ...others] }, 10);
    expect(mine.tradeFoldedIds).toEqual(expect.arrayContaining(shared.map(({ id }) => id)));
    const all = numbers({ ...base, trades: [...own, ...others] });
    const pick = (side: Side) =>
      Object.fromEntries((theirs.trades ?? []).map(({ id }) => [`trade:${id}`, side]));
    for (const [left, right, side] of [
      [mine, theirs, 'theirs'],
      [theirs, mine, 'mine'],
    ] as const) {
      const result = mergeProducts({ base: null, mine: left, theirs: right }, pick(side));
      expect(result.status === 'merged' && numbers(result.product)).toEqual(all);
    }
  });

  it('元が分からず、同じ売買を別々に直してからまとめていれば、合計と、残した値がそろう', () => {
    const folded = (quantity: number) =>
      foldTrades({ ...base, trades: [trade(1, { quantity }), trade(2, { quantity: 1 })] }, 0);
    for (const [mine, theirs] of [
      [folded(5), folded(7)],
      [folded(7), folded(5)],
    ] as const) {
      const { tradeSums, tradeFolded = [] } = merged(null, mine, theirs);
      const all = tradeFolded.reduce((total, { quantity }) => total + quantity, 0);
      expect(tradeSums).toMatchObject([{ count: 2, quantity: String(all * 10_000) }]);
    }
  });

  it('元が分からず、まだ並びにあるほうが ID を忘れていても、片方に ID だけがある売買を抜かさない', () => {
    const [old, shared] = [dated(1, 100, '2024-01-01'), dated(200, 35, '2024-12-01')];
    const all = { ...base, trades: [...old, ...shared] };
    const theirs = foldTrades(all, 35);
    const mine = foldTrades({ ...base, trades: shared }, 0);
    expect(theirs.tradeFoldedIds).toHaveLength(MAX_FOLDED_TRADE_IDS);
    expect(mine.tradeFoldedIds).toHaveLength(5);
    expect(numbers(merged(null, mine, theirs))).toEqual(numbers(all));
    expect(numbers(merged(null, theirs, mine))).toEqual(numbers(all));
  });

  it('片方が持ち分ごと消していても、もう 1 つの持ち分の、忘れた売買を 2 度数えない', () => {
    const [first, more] = [dated(1, 60, '2024-01-01'), dated(200, 40, '2024-06-01')];
    const own = dated(300, 12, '2023-01-01').map((each) => ({ ...each, lotId: OTHER }));
    // もう 1 つの持ち分の分は、元の記録でもうまとめてある
    const from = { ...foldTrades({ ...base, trades: own }, 0), trades: first };
    const theirs = foldTrades({ ...removeLot(from, OTHER, 3000), trades: [...first, ...more] }, 0);
    const mine = foldTrades(from, 0);
    const all = numbers({ ...base, trades: [...first, ...more] });
    for (const [left, right, side] of [
      [mine, theirs, 'theirs'],
      [theirs, mine, 'mine'],
    ] as const) {
      const result = mergeProducts(
        { base: from, mine: left, theirs: right },
        { [`lot:${OTHER}`]: side },
      );
      if (result.status !== 'merged') throw new Error(JSON.stringify(result));
      expect(
        numbers({
          ...result.product,
          tradeSums: result.product.tradeSums?.filter(({ lotId }) => lotId === LOT) ?? [],
        }),
      ).toEqual(all);
    }
  });

  it('いちばん古い売買を消してから、ID を忘れるほど多くまとめても、消したものと取り違えない', () => {
    const [first, more] = [dated(1, 60, '2024-01-01'), dated(200, 40, '2024-06-01')];
    const from = { ...base, trades: first };
    const removed = done(removeTrade(from, must(first[0]).id, 3000));
    const theirs = foldTrades({ ...removed, trades: [...(removed.trades ?? []), ...more] }, 3);
    const mine = foldTrades(from, 0);
    // 消した売買は、まとめたほうを正とするので残る
    const all = { ...base, trades: [...first, ...more] };
    expect(numbers(merged(from, mine, theirs))).toEqual(numbers(all));
    expect(numbers(merged(from, theirs, mine))).toEqual(numbers(all));
  });

  it('元が分からず、片方に ID しか残っていない売買は、まだ並びにあるほうの値で数える', () => {
    const [shared, own] = [dated(1, 35, '2024-06-01'), dated(200, 40, '2024-01-01')];
    const mine = foldTrades({ ...base, trades: [...shared, ...own] }, 35);
    const theirs = foldTrades({ ...base, trades: shared }, 0);
    expect(theirs.tradeFoldedIds).toHaveLength(5);
    const all = { ...base, trades: [...shared, ...own] };
    expect(numbers(merged(null, mine, theirs))).toEqual(numbers(all));
    expect(numbers(merged(null, theirs, mine))).toEqual(numbers(all));
  });

  it('元が分からず、多くまとめたほうが ID を忘れていれば、もう数えたかもしれないものは足さない', () => {
    const trades = dated(1, 100, '2024-01-01');
    const [mine, theirs] = [
      foldTrades({ ...base, trades }, 1),
      foldTrades({ ...base, trades: trades.slice(0, 2) }, 0),
    ];
    expect(mine.tradeFoldedIds).toHaveLength(MAX_FOLDED_TRADE_IDS);
    const versions = { base: null, mine, theirs };
    const last = `trade:${must(mine.trades?.[0]).id}`;
    const result = mergeProducts(versions, { [last]: 'mine' });
    if (result.status !== 'merged') throw new Error(result.status);
    expect(numbers(result.product)).toEqual(numbers({ ...base, trades }));
  });

  describe('買いと売りを繰り返した 2 つの持ち分を、2 台が別々に全部まとめる', () => {
    /** 買い 8・売り 4 の繰り返し。間に、もう 1 つの持ち分の買いを挟む */
    const shared = dated(1, 48, '2024-01-01').map((each, index): Trade => {
      const price = 100 + index * index;
      if (index % 6 === 5) return { ...each, lotId: OTHER, price };
      return index % 12 < 8
        ? { ...each, quantity: 50 + index, price }
        : {
            // 売り始めは、最後の買いと同じ日
            ...{ ...each, kind: 'sell', quantity: 1 + index / 10, price },
            on: addDays(each.on, index % 12 === 8 ? -1 : 0),
          };
    });
    const late = (index: number, part: Partial<Trade> = {}) =>
      trade(200 + index, { on: date('2024-08-01'), quantity: 7 + index, price: 900, ...part });
    const from: Product = { ...base, trades: shared };
    const folded = (...more: Trade[]) => foldTrades({ ...from, trades: [...shared, ...more] }, 0);
    const whole = (...more: Trade[]) => ({ ...from, trades: [...shared, ...more] });

    it.each<[string, Product | null]>([
      ['元が分かる', from],
      ['元が分からない', null],
    ])('持ち分ごとの数と平均の買値が、まとめる前と同じ (%s)', (_, known) => {
      const [mine, theirs] = [folded(), folded(late(1), late(2, { lotId: OTHER, kind: 'sell' }))];
      const all = holdings(whole(late(1), late(2, { lotId: OTHER, kind: 'sell' })));
      for (const [own, other] of [
        [mine, theirs],
        [theirs, mine],
      ] as const) {
        expect(holdings(merged(known, own, other))).toEqual(all);
      }
    });

    it('両方が違う売買を足していても同じ', () => {
      const [mine, theirs] = [folded(late(1)), folded(late(2, { lotId: OTHER }))];
      const all = holdings(whole(late(1), late(2, { lotId: OTHER })));
      expect(holdings(merged(from, mine, theirs))).toEqual(all);
      expect(holdings(merged(from, theirs, mine))).toEqual(all);
    });

    it('片方が、値の残らない古い売買を消してからまとめても、消した分だけが、もう片方の合計に残る', () => {
      const removed = done(removeTrade(from, must(shared[0]).id, 3000));
      const [mine, theirs] = [foldTrades(removed, 0), folded(late(1))];
      // まとめたほうを正とするので、消した売買も数える
      const all = holdings(whole(late(1)));
      expect(holdings(merged(from, mine, theirs))).toEqual(all);
      expect(holdings(merged(from, theirs, mine))).toEqual(all);
    });
  });

  it('いちばん多く残る数は、値が 30 個、ID が 60 個', () => {
    const product = foldTrades({ ...base, trades: dated(1, 120, '2024-01-01') }, 0);
    // 新しいほうを残す
    expect(product.tradeFolded?.map(({ quantity }) => quantity)).toEqual(range(91, 120));
    expect(product.tradeFoldedIds).toEqual(range(31, 90).map((each) => careIdOf(100 + each)));
  });
});

it('まとめた合計は、はじめの日の順、同じ日なら ID の順に並べる', () => {
  const trades = [
    trade(4, { on: date('2024-03-01'), lotId: OTHER }),
    trade(9, { on: date('2024-02-01') }),
    trade(3, { on: date('2024-02-01'), lotId: OTHER, kind: 'sell' }),
    trade(6, { on: date('2024-02-20'), kind: 'sell' }),
  ];
  const ids = [103, 109, 106, 104].map(careIdOf);
  for (const each of [trades, [...trades].reverse()]) {
    const folded = foldTrades({ ...base, trades: each }, 0);
    expect(folded.tradeSums?.map(({ id }) => id)).toEqual(ids);
  }
});

describe('精錬分割との重なり', () => {
  const bars = (part: Partial<Trade>): Trade =>
    trade(0, { on: date('2023-01-10'), quantity: 1, price: 6000, ...part });
  const plan = { id: LOT, on: date('2024-09-03'), count: 1, weight: 100, into: 10 };
  const grams = (product: Product) =>
    (product.lots ?? []).reduce((all, lot) => {
      const { quantity, weight = 0 } = heldLot(product, lot);
      return all + (quantity ?? NaN) * weight;
    }, 0);
  const from = adding(gold, bars({}));

  it('片方が分割し、もう片方が買い増しても、金の量は合う', () => {
    const mine = done(splitLot(from, { ...plan, count: 4, into: 40 }, 3000));
    const theirs = adding(from, bars({ id: careIdOf(201), on: date('2025-01-10') }));
    expect(grams(merged(from, mine, theirs))).toBe(5000);
    expect(grams(merged(from, theirs, mine))).toBe(5000);
    // 2 台で同じ分割を入れても、増えない
    expect(
      grams(merged(from, mine, done(splitLot(from, { ...plan, count: 4, into: 40 }, 3500)))),
    ).toBe(4000);
  });

  it('売買のない持ち分を片方が全部分割し、もう片方が売買を足したら、数が合わないと分かる', () => {
    const mine = done(splitLot(gold, { ...plan, count: 3, into: 30 }, 3000));
    for (const kind of ['buy', 'sell']) {
      const theirs = adding(gold, bars({ kind, on: date('2025-01-10') }));
      expect(grams(merged(gold, mine, theirs))).toBeNaN();
    }
  });

  it('片方が分割を取り消し、もう片方が分けた分を売ったら、選んでもらう', () => {
    for (const start of [from, gold]) {
      const divided = done(splitLot(start, plan, 3000));
      const received = divided.lots?.[1];
      if (!received) throw new Error('分けた分がない');
      const undone = done(undoSplit(divided, received.id, 4000));
      const sale = { id: careIdOf(202), lotId: received.id, kind: 'sell', on: date('2025-01-10') };
      const sold = adding(divided, trade(0, { ...sale, quantity: 3 }));
      const key = `lot:${received.id}`;
      const versions = { base: divided, mine: undone, theirs: sold };
      expect(mergeProducts(versions)).toMatchObject({ conflicts: [{ key }] });
      const back = mergeProducts(versions, { [key]: 'mine' });
      if (back.status !== 'merged') throw new Error(back.status);
      expect(grams(back.product)).toBe(grams(start));
      expect(back.product.lots).toHaveLength(1);
      if (start === gold) continue;
      const kept = mergeProducts(versions, { [key]: 'theirs' });
      if (kept.status !== 'merged') throw new Error(kept.status);
      expect(grams(kept.product)).toBe(grams(sold));
    }
  });

  it('片方が持ち分を直し、もう片方が消しても、分けた分と元の両方で数えない', () => {
    const divided = done(splitLot(from, plan, 3000));
    const received = divided.lots?.[1];
    if (!received) throw new Error('分けた分がない');
    const undone = done(undoSplit(divided, received.id, 4000));
    const changed = done(replaceLot(divided, { ...received, account: '自宅' }, 4000));
    const key = `lot:${received.id}`;
    const versions = { base: divided, mine: undone, theirs: changed };
    expect(mergeProducts(versions)).toMatchObject({ conflicts: [{ key }] });
    const kept = mergeProducts(versions, { [key]: 'theirs' });
    if (kept.status !== 'merged') throw new Error(kept.status);
    expect(grams(kept.product)).toBe(4000);
  });
});

it('日付の順だけでなく、同じ日の順でも、まとめる前と後が合う', () => {
  const on: CalendarDate = START;
  const day = (id: number, kind: string, quantity: number) =>
    trade(id, { on, kind, quantity, price: 100 * id });
  const product = {
    ...base,
    trades: [day(3, 'sell', 900), day(5, 'buy', 700), day(1, 'sell', 100), day(9, 'buy', 3)],
  };
  for (const keep of [3, 2, 1, 0]) {
    expect(holdings(foldTrades(product, keep))).toEqual(holdings(product));
  }
});
