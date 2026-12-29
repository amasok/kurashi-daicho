// 積立と再投資を、壊しにいく。順番、2 台、まとめた後、消した後、端の値。値は架空のもの
import { describe, expect, it } from 'vitest';
import { heldLot } from './holding.ts';
import { mergeProducts } from './merge.ts';
import { parseProduct, type Product } from './product.ts';
import { fillRounds, setPlan, skipRound } from './round-record.ts';
import { dueRounds, nextRound, pastDates } from './round.ts';
import { careIdOf, date, fund } from './test-support.ts';
import { addTrade, removeTrade } from './trade-record.ts';

const [ONE_LOT, TWO_LOT] = [careIdOf(1), careIdOf(2)];
const TODAY = date('2026-12-28');

const ok = <T>(value: T | string): T => {
  if (typeof value === 'string') throw new Error(value);
  return value;
};
const fill = (product: Product, on: string, today = TODAY): Product => {
  const filled = fillRounds(
    product,
    [{ on: date(on), price: priceOf(on), distribution: 100 }],
    today,
    2,
  );
  if ('problem' in filled) throw new Error(`${on} ${filled.problem}`);
  expect(parseProduct(JSON.stringify(filled.product)).status).toBe('editable');
  return filled.product;
};
/** 日ごとに決まる、架空の基準価額 */
const priceOf = (on: string) => 20_000 + Number(on.slice(5, 7)) * 100 + Number(on.slice(8));

/** 同じ乱数の並びで、いつも同じ順にする */
function random(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (state * 48_271) % 2_147_483_647;
    return state % below;
  };
}
/** 値段を頼まれた日から、好きな順で、いくつか入れる */
function fillSome(product: Product, next: (below: number) => number, times: number): Product {
  let after = product;
  for (let count = 0; count < times; count += 1) {
    const asked = pastDates(after, TODAY);
    // 決算日は、前の日の分が済んでからでないと入らない
    const ready = asked.filter(({ needsDistribution }, index) => !needsDistribution || index === 0);
    const chosen = ready[next(ready.length || 1)];
    if (!chosen) break;
    after = fill(after, chosen.on);
  }
  return after;
}
const fillAll = (product: Product, seed = 1) => fillSome(product, random(seed), 500);

const quantities = (product: Product) =>
  (product.lots ?? []).map((lot) => heldLot(product, lot).quantity);
const merged = (base: Product, mine: Product, theirs: Product): Product => {
  const result = mergeProducts({ base, mine, theirs });
  if (result.status !== 'merged') throw new Error(JSON.stringify(result));
  return result.product;
};
const byLot = ({ rounds = [] }: Product) => [...rounds].sort((a, b) => (a.id < b.id ? -1 : 1));
/** 持ち分と月の組が、2 度出てこない */
const monthsOf = ({ trades = [] }: Product) =>
  trades.map(({ lotId, on, from }) => `${lotId} ${from ?? ''} ${on.slice(0, 7)}`);

const backlog = (from: string): Product => ({
  ...fund,
  asset: { type: 'fund', per: 10_000, distribution: { day: 20, months: [6, 12] } },
  lots: [
    { id: ONE_LOT, quantity: 100_000, plans: [{ amount: 50_000, day: 10, from }] },
    {
      id: TWO_LOT,
      quantity: 200_000,
      plans: [{ amount: 30_000, day: 25, from }],
      reinvests: [{ from }],
    },
  ],
});

describe('何か月もためた後', () => {
  it('どの順で入れても、1 か月に 1 つで、最後の口数は同じ', () => {
    const start = backlog('2026-01');
    const expected = fillAll(start);
    expect(pastDates(expected, TODAY)).toEqual([]);
    expect(new Set(monthsOf(expected)).size).toBe(monthsOf(expected).length);
    for (const seed of [7, 99, 1234, 4321]) {
      const after = fillAll(start, seed);
      expect(quantities(after)).toEqual(quantities(expected));
      expect(new Set(monthsOf(after)).size).toBe(monthsOf(after).length);
    }
  });

  it('1 度に頼む数より長くためても、古い日から入れれば、全部の月が 1 つずつ入る', () => {
    let after = backlog('2024-01');
    for (let [oldest] = pastDates(after, TODAY); oldest; [oldest] = pastDates(after, TODAY)) {
      after = fill(after, oldest.on);
    }
    expect(dueRounds(after, TODAY)).toEqual([]);
    // 36 か月分の積立が 2 人と、6 月と 12 月の再投資
    const counted = (after.tradeSums ?? []).reduce((all, { count }) => all + count, 0);
    expect(counted + (after.trades?.length ?? 0)).toBe(36 * 2 + 6);
  });

  it('前の積立が残っている決算日は、同じ日の値段をいくつ持っていても入らない', () => {
    const answer = { on: date('2026-12-21'), price: 20_000, distribution: 100 };
    expect(fillRounds(backlog('2026-01'), [answer], TODAY, 2)).toEqual({
      problem: 'earlier-first',
      on: '2026-12-21',
    });
  });

  it('2 台で別々に一部を入れて、どちらの順で何度合わせても、同じになる', () => {
    const base = backlog('2026-01');
    const expected = quantities(fillAll(base));
    for (const seed of [11, 222, 3333, 44_444, 555_555]) {
      const next = random(seed);
      const mine = fillSome(base, next, 3 + next(15));
      const theirs = fillSome(base, next, 3 + next(15));
      const one = merged(base, mine, theirs);
      const other = merged(base, theirs, mine);
      expect(quantities(one)).toEqual(quantities(other));
      expect(byLot(one)).toEqual(byLot(other));
      // もう 1 度、片方の古い記録と合わせても、増えない
      expect(quantities(merged(theirs, one, theirs))).toEqual(quantities(one));
      const done = fillAll(one, seed);
      expect(quantities(done)).toEqual(expected);
      expect(new Set(monthsOf(done)).size).toBe(monthsOf(done).length);
    }
  });

  it('片方が、売買がまとまるほど入れた月を、もう片方も入れていても、1 度だけ数える', () => {
    const plans = [{ amount: 10_000, day: 10, from: '2019-01' }];
    const base: Product = { ...backlog('2019-01'), lots: [{ id: ONE_LOT, quantity: 1, plans }] };
    const mine = fillAll(base);
    expect(mine.tradeSums?.length).toBeGreaterThan(0);
    const theirs = fillSome(base, () => 0, 4);
    for (const one of [merged(base, mine, theirs), merged(base, theirs, mine)]) {
      expect(quantities(one)).toEqual(quantities(mine));
      expect(pastDates(one, TODAY)).toEqual([]);
    }
  });

  it('飛ばした月と、入れた月を合わせると、入れた分が残る', () => {
    const base = backlog('2026-10');
    const [first] = dueRounds(base, TODAY);
    if (!first) throw new Error('回がない');
    const skipped = ok(skipRound(base, first, 3));
    const filled = fill(base, first.on);
    for (const one of [merged(base, skipped, filled), merged(base, filled, skipped)]) {
      expect(quantities(one)).toEqual(quantities(filled));
      expect(pastDates(one, TODAY)).toEqual(pastDates(filled, TODAY));
    }
  });
});

describe('入れた後に、消す・合わせる・売る', () => {
  it('買い増しを消しても、また頼まない', () => {
    const filled = fillAll(backlog('2026-09'));
    let after = filled;
    for (const { id } of filled.trades ?? []) after = ok(removeTrade(after, id, 3));
    expect(after.trades).toBeUndefined();
    expect(pastDates(after, TODAY)).toEqual([]);
  });

  it('実際の数に合わせた日より前の月を後から入れても、口数は増えない', () => {
    const start = backlog('2026-09');
    const adjusted = ok(
      addTrade(
        start,
        { id: careIdOf(90), lotId: ONE_LOT, on: date('2026-12-28'), kind: 'adjust', quantity: 7 },
        3,
      ),
    );
    expect(quantities(fillAll(adjusted))[0]).toBe(7);
  });

  it('全部売った日より前の月を後から入れると、その月の分だけが残る', () => {
    const plans = [{ amount: 10_000, day: 10, from: '2026-11' }];
    const start: Product = {
      ...backlog('2026-11'),
      lots: [{ id: ONE_LOT, quantity: 100, plans }],
    };
    const sold = ok(
      addTrade(
        start,
        { id: careIdOf(90), lotId: ONE_LOT, on: date('2026-12-28'), kind: 'sell', quantity: 100 },
        3,
      ),
    );
    const after = fillAll(sold);
    // 10,000 ÷ 21,110 と 10,000 ÷ 21,210
    expect(quantities(after)).toEqual([4737 + 4714]);
  });
});

describe('設定を何度も替える', () => {
  it('替える・やめる・再開するを繰り返しても、済んだ月は頼まず、待っている月は前の額で残る', () => {
    const plans = [{ amount: 1000, day: 10, from: '2026-07' }];
    let product: Product = { ...backlog('2026-07'), lots: [{ id: ONE_LOT, quantity: 1, plans }] };
    product = fill(product, '2026-08-10');
    const change = (plan: Parameters<typeof setPlan>[2]['plan']) => {
      product = ok(setPlan(product, ONE_LOT, { plan, settlesNextDay: false }, 3));
    };
    change({ amount: 2000, day: 10, from: '2026-10' });
    change({ stopsAt: '2026-11' });
    change({ amount: 3000, day: 10, from: '2026-12' });
    change({ amount: 4000, day: 10, from: '2026-12' });
    const due = dueRounds(product, TODAY).map(({ month, amount }) => [month, amount]);
    expect(due).toEqual([
      ['2026-07', 1000],
      ['2026-09', 1000],
      ['2026-10', 2000],
      ['2026-12', 4000],
    ]);
    const done = fillAll(product);
    expect(monthsOf(done)).toHaveLength(5);
    expect(pastDates(done, TODAY)).toEqual([]);
  });
});

describe('端の値', () => {
  it('ずっと昔から、ずっと先まで済んでいても、止まる', () => {
    const plans = [{ amount: 1, day: 31, from: '1900-01' }];
    const product: Product = {
      ...backlog('1900-01'),
      lots: [{ id: ONE_LOT, quantity: 1, plans }],
      rounds: [{ id: ONE_LOT, plan: { until: '2999-12' } }],
    };
    expect(parseProduct(JSON.stringify(product)).status).toBe('editable');
    expect(dueRounds(product, TODAY)).toEqual([]);
    const [lot] = product.lots ?? [];
    if (!lot) throw new Error('持ち分がない');
    expect(nextRound(product, lot, 'plan', TODAY)?.month).toBe('3000-01');
  });

  it('per が 0 の記録では、書かずに断る', () => {
    const product = { ...backlog('2026-11'), asset: { type: 'fund', per: 0 } };
    expect(fillRounds(product, [{ on: date('2026-11-10'), price: 1 }], TODAY, 2)).toMatchObject({
      problem: 'invalid',
    });
  });

  it('口数が上限を超える値段は、断る', () => {
    const plans = [{ amount: 999_999_999, day: 10, from: '2026-11' }];
    const product: Product = { ...backlog('2026-11'), lots: [{ id: ONE_LOT, quantity: 1, plans }] };
    const result = fillRounds(product, [{ on: date('2026-11-10'), price: 0.0001 }], TODAY, 2);
    expect(result).toHaveProperty('problem');
  });
});
