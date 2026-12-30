// 記録にないレートを補う計算 (docs/assets.md の「買った日のレート」)。値は架空のもの
import { describe, expect, it } from 'vitest';
import { rateGaps, type RateGuide, withAssumedRates } from './assumed-rates.ts';
import { heldLots, lotFigures, tradeRows } from './holding.ts';
import type { Lot, Product, Trade, TradeSum } from './product.ts';
import { careIdOf, date, dollar, stock, without } from './test-support.ts';

const NOW = 16_000;
const DAYS: Partial<Record<string, number>> = { '2025-01-06': 15_000, '2025-02-03': 15_500 };
const GUIDE: RateGuide = { on: (day) => DAYS[day], now: NOW };
const A = careIdOf(1);
const lot = (part: Partial<Lot> = {}): Lot => ({ id: A, quantity: 10, cost: 100, ...part });
const trade = (index: number, on: string, part: Partial<Trade> = {}): Trade => ({
  ...{ id: careIdOf(100 + index), lotId: A, on: date(on), kind: 'buy', quantity: 10, price: 100 },
  ...part,
});
const sum = (part: Partial<TradeSum> = {}): TradeSum => ({
  ...{ id: careIdOf(200), lotId: A, kind: 'buy', count: 2, quantity: '200000' },
  // 10 × 100 ドルと 10 × 300 ドル
  ...{ from: date('2025-01-06'), to: date('2025-02-03'), amount: '400000000000' },
  ...part,
});
const holding = (part: Partial<Product>): Product => ({
  ...without(dollar, 'lots', 'trades'),
  lots: [lot()],
  ...part,
});
const read = (product: Product, guide = GUIDE) => {
  const counted = withAssumedRates(product, guide);
  const [held] = heldLots(counted.product);
  if (!held) throw new Error('no lot');
  return {
    counted,
    cost: lotFigures(counted.product, held, 200, guide.now).cost,
    gaps: rateGaps(counted, held.start),
  };
};

describe('記録にないレートを補う', () => {
  it('買った日があれば、その日のレート。日付がないか、表にない日なら、いまのレート', () => {
    const dated = read(holding({ lots: [lot({ boughtOn: date('2025-01-06') })] }));
    expect(dated).toMatchObject({ cost: 150_000, gaps: [{ at: 'lot', by: 'day' }] });
    for (const undated of [lot(), lot({ boughtOn: date('1990-01-01') })]) {
      const found = read(holding({ lots: [undated] }));
      expect(found).toMatchObject({ cost: 160_000, gaps: [{ at: 'lot', by: 'now' }] });
    }
  });

  it('人が入れたレートは変えず、範囲の外のものは、ないものとして補う。渡した記録は書き換えない', () => {
    const typed = holding({ lots: [lot({ boughtOn: date('2025-01-06'), usdSen: 14_000 })] });
    expect(read(typed)).toMatchObject({ cost: 140_000, gaps: [] });
    expect(read(typed).counted.product).toBe(typed);
    const odd = holding({ lots: [lot({ boughtOn: date('2025-01-06'), usdSen: 1 })] });
    const before = JSON.stringify(odd);
    expect(read(odd).cost).toBe(150_000);
    expect(JSON.stringify(odd)).toBe(before);
  });

  it('いまのレートもなければ、補わず、直す所だけを返す', () => {
    const none = read(holding({}), { on: () => undefined, now: undefined });
    expect(none).toMatchObject({ cost: undefined, gaps: [{ at: 'lot', by: undefined }] });
  });

  it('円の資産には、何も補わない', () => {
    expect(withAssumedRates(stock, GUIDE)).toEqual({ product: stock, by: new Map() });
  });

  it('買い増しは買った日、売った分は売った日のレート。売ったときの差も出る', () => {
    const product = holding({
      lots: [lot({ usdSen: 15_000 })],
      trades: [
        trade(1, '2025-01-06', { price: 200 }),
        trade(2, '2025-02-03', { kind: 'sell', price: 300 }),
      ],
    });
    const { counted, cost, gaps } = read(product);
    // 平均は 150 ドル × 150 円
    expect(cost).toBe(225_000);
    expect(gaps).toEqual([{ at: { tradeId: careIdOf(101) }, by: 'day' }]);
    const rows = tradeRows(counted.product, counted.product.lots?.[0] ?? lot());
    expect(rows[0]?.gain).toBe(10 * 300 * 155 - 225_000);
  });

  it('平均の買値で合わせたものは、合わせた日でなく、いまのレート。前の分は、もう効かない', () => {
    const product = holding({
      trades: [
        trade(1, '2025-01-06'),
        { ...without(trade(2, '2025-02-03', { kind: 'adjust', cost: 100 }), 'price') },
      ],
    });
    expect(read(product)).toMatchObject({
      ...{ cost: 160_000, gaps: [{ at: { tradeId: careIdOf(102) }, by: 'now' }] },
    });
  });

  it('全部売った後に買い直せば、前の分の目安は残らない', () => {
    const product = holding({
      trades: [
        trade(1, '2025-01-06', { kind: 'sell' }),
        trade(2, '2025-02-03', { usdSen: 15_000 }),
      ],
    });
    expect(read(product)).toMatchObject({ cost: 150_000, gaps: [] });
  });
});

describe('いまの買値に効いている所', () => {
  const sell = (quantity: number) => trade(1, '2025-01-06', { kind: 'sell', quantity });
  const adjust = { ...without(trade(3, '2025-03-03', { kind: 'adjust', quantity: 5 }), 'price') };

  it('全部売った後に、買わずに数を合わせたら、引き継いだ買値の目安も残る', () => {
    expect(read(holding({ trades: [sell(10), adjust] }))).toMatchObject({
      ...{ cost: 80_000, gaps: [{ at: 'lot', by: 'now' }] },
    });
    expect(read(holding({ trades: [sell(10)] })).gaps).toEqual([]);
  });

  it('数が合わない間の買い増しは、買値に入らないので数えない', () => {
    const product = holding({
      lots: [lot({ usdSen: 15_000 })],
      trades: [sell(11), trade(2, '2025-02-03'), adjust],
    });
    expect(read(product)).toMatchObject({ cost: 75_000, gaps: [] });
  });
});

describe('まとめた合計のレートを補う', () => {
  const start = { lots: [lot({ quantity: 10, cost: 100, usdSen: 15_000 })] };
  /** 始まりの 10 × 100 × 150 円を除く */
  const costOf = (one: TradeSum, tradeFolded?: Product['tradeFolded']) =>
    (read(holding({ ...start, tradeSums: [one], ...(tradeFolded && { tradeFolded }) })).cost ?? 0) -
    150_000;

  it('どれも分からなければ、いまのレート。1 日の分なら、その日のレート', () => {
    expect(costOf(sum({ unrated: 2, yen: '0' }))).toBe(640_000);
    expect(costOf(sum())).toBe(640_000);
    expect(costOf(sum({ to: date('2025-01-06') }))).toBe(600_000);
  });

  it('分からない分が残っていれば、そこだけを補う。残っていなければ、全部をいまのレートにする', () => {
    // 10 × 100 ドルは 140 円と分かっている
    const mixed = sum({ unrated: 1, yen: (100_000_000_000n * 14_000n).toString() });
    const entry = { id: careIdOf(300), sum: careIdOf(200), quantity: 10, price: 300 };
    expect(costOf(mixed, [entry])).toBe(140_000 + 480_000);
    expect(costOf(mixed)).toBe(640_000);
    // 読めない大きさの値でも、止まらない
    expect(costOf(mixed, [{ ...entry, quantity: 1e30 }])).toBeGreaterThan(0);
  });

  it('売った分と、値段の分からない分と、全部分かる分は、そのまま', () => {
    for (const one of [
      sum({ kind: 'sell', quantity: '10000' }),
      sum({ unpriced: 1 }),
      sum({ yen: '1' }),
    ]) {
      const product = holding({ ...start, tradeSums: [one] });
      expect(withAssumedRates(product, GUIDE).product).toBe(product);
    }
  });
});
