// 株式分割と併合を壊しにいくテスト (docs/assets.md の「株式分割・併合」)。値は架空のもの
import { describe, expect, it } from 'vitest';
import { latestQuote } from './asset.ts';
import { removeLot, replaceLot, setQuote } from './asset-record.ts';
import { addDays, daysBetween } from './calendar-date.ts';
import { heldLots, lotFigures } from './holding.ts';
import { mergeProducts } from './merge.ts';
import { parseProduct, type Product } from './product.ts';
import { settleSplits } from './stock-split-copy.ts';
import {
  isSplitCopy,
  mayBeSplit,
  ratiosToHeld,
  splitPriceDay,
  splitsOfLot,
} from './stock-split.ts';
import {
  addStockSplit,
  removeStockSplit,
  replaceStockSplit,
  SAME_SPLIT_DAYS,
  stockSplitIdOf,
  withDueSplits,
} from './stock-split-record.ts';
import { careIdOf, date, dollar, fund, stock, without } from './test-support.ts';
import { foldTrades } from './trade-fold.ts';
import { addTrade, removeTrade } from './trade-record.ts';

const TODAY = date('2026-12-30');
const at = { today: TODAY, now: Date.parse('2026-12-30T03:00:00Z') };
const ON = date('2026-12-15');

function done(changed: Product | string): Product {
  if (typeof changed === 'string') throw new Error(changed);
  return changed;
}
const numbers = (product: Product) =>
  heldLots(product).map(({ id, quantity, average }) => [id, quantity, average]);
const quantities = (product: Product) => heldLots(product).map(({ quantity }) => quantity);
/** v0.6.0 の読み方 */
const asBefore = (product: Product): Product => ({
  ...without(product, 'stockSplits'),
  ...(product.trades && {
    trades: product.trades.map((trade) => (isSplitCopy(trade) ? without(trade, 'from') : trade)),
  }),
});

/** 種を決めた乱数。落ちたら、同じ種で再現できる */
function randomFrom(seed: number) {
  let state = seed;
  return (below: number): number => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return Math.floor((state / 2_147_483_648) * below);
  };
}
type Random = ReturnType<typeof randomFrom>;
const RATIOS = [
  [1, 2],
  [1, 5],
  [2, 3],
  [10, 1],
  [3, 1],
] as const;

function operate(product: Product, random: Random, serial: { next: number }): Product {
  const { lots = [], trades = [], stockSplits = [] } = product;
  const lot = lots[random(lots.length || 1)];
  const [from, to] = RATIOS[random(RATIOS.length)] as readonly [number, number];
  const on = () => addDays(date('2025-01-10'), random(700));
  const split = stockSplits[0];
  let changed: Product | string = product;
  switch (random(9)) {
    case 0:
    case 1:
      changed = addStockSplit(product, { on: on(), from, to }, at);
      break;
    case 2:
      if (split) changed = removeStockSplit(product, split.id, at);
      break;
    case 3:
      if (split) {
        const day = random(2) === 0 ? split.on : addDays(split.on, random(90) - 45);
        changed = replaceStockSplit(product, split.id, { on: day, from, to }, at);
      }
      break;
    case 4:
    case 5: {
      if (!lot) break;
      const kind = (['buy', 'sell', 'adjust'] as const)[random(3)] ?? 'buy';
      const input = { id: careIdOf(serial.next++), lotId: lot.id, on: on(), kind };
      changed = addTrade(
        product,
        { ...input, quantity: 1 + random(200), price: 100 + random(3000) },
        at.now,
      );
      break;
    }
    case 6: {
      const own = trades.find((trade) => !isSplitCopy(trade));
      if (own) changed = removeTrade(product, own.id, at.now);
      break;
    }
    case 7:
      if (lot) {
        const quantity = lot.quantity + 1 + random(7);
        changed = replaceLot(product, { ...lot, quantity }, at.now);
      }
      break;
    default:
      if (lot && lots.length > 1 && random(3) === 0) changed = removeLot(product, lot.id, at.now);
      else {
        const quote = { on: on(), price: 100 + random(3000), checkedAt: serial.next++ };
        changed = setQuote(product, quote, at.now);
      }
  }
  return typeof changed === 'string' ? product : changed;
}

describe('乱数で混ぜる', () => {
  it('読み直し・写し・まとめの順で、数が変わらない', () => {
    const failures: string[] = [];
    const serial = { next: 1000 };
    for (let seed = 1; seed <= 1000; seed += 1) {
      const random = randomFrom(seed * 7919);
      const changedBy = (product: Product, times: number) =>
        Array.from({ length: times }).reduce<Product>(
          (each) => operate(each, random, serial),
          product,
        );
      const base = changedBy([stock, dollar, fund][random(3)] ?? stock, random(8));
      const mine = changedBy(base, 1 + random(3));
      const theirs = changedBy(base, 1 + random(3));
      const check = (label: string, isFine: boolean) => {
        if (!isFine) failures.push(`${String(seed)} ${label}`);
      };
      for (const each of [base, mine, theirs]) {
        check('parse', parseProduct(JSON.stringify(each)).status === 'editable');
        check('settle', settleSplits(each) === each);
        const isKnown = !quantities(each).includes(undefined);
        const same = (other: Product) =>
          JSON.stringify(quantities(other)) === JSON.stringify(quantities(each));
        check('v0.6.0', !isKnown || same(asBefore(each)));
        check('fold', same(foldTrades(each, 1)));
      }
      for (const [label, versions] of [
        ['片方だけ', { base, mine, theirs: base }],
        ['同じ直し', { base, mine, theirs: mine }],
      ] as const) {
        const result = mergeProducts(versions);
        check(
          label,
          result.status === 'merged' &&
            JSON.stringify(numbers(result.product)) === JSON.stringify(numbers(mine)),
        );
      }
      const [one, other] = [
        mergeProducts({ base, mine, theirs }),
        mergeProducts({ base, mine: theirs, theirs: mine }),
      ];
      check('順で聞き方が違う', one.status === other.status);
      for (const result of one.status === 'conflicted'
        ? (['mine', 'theirs'] as const).map((side) =>
            mergeProducts(
              { base, mine, theirs },
              Object.fromEntries(one.conflicts.map(({ key }) => [key, side])),
            ),
          )
        : [one]) {
        if (result.status !== 'merged') continue;
        const { stockSplits = [] } = result.product;
        const isClose = stockSplits.some((a) =>
          stockSplits.some((b) => a !== b && Math.abs(daysBetween(a.on, b.on)) <= SAME_SPLIT_DAYS),
        );
        check('近い分割が 2 つ', !isClose);
      }
      if (one.status === 'merged' && other.status === 'merged') {
        const sorted = (product: Product) => JSON.stringify(numbers(product).sort());
        check('順で数が違う', sorted(one.product) === sorted(other.product));
        check('parse', parseProduct(JSON.stringify(one.product)).status === 'editable');
      }
    }
    expect(failures).toEqual([]);
  });

  it('切り捨てが出なければ、足して消すと数と買値と買った額が元に戻る', () => {
    const before = stock;
    const costs = (product: Product) =>
      heldLots(product).map((lot) => lotFigures(product, lot, undefined).cost);
    for (const [from, to] of [
      [1, 2],
      [1, 3],
      [2, 3],
      [5, 1],
      [1, 10_000],
    ] as const) {
      const after = done(addStockSplit(before, { on: ON, from, to }, at));
      expect(costs(after)).toEqual(costs(before));
      const back = done(removeStockSplit(after, stockSplitIdOf(ON), at));
      expect(numbers(back)).toEqual(numbers(before));
      expect(back.trades).toBeUndefined();
      expect(back.quotes).toEqual(before.quotes);
    }
  });
});

describe('日付の境目', () => {
  it.each([
    // 年末年始 (12/31 から 1/3) は、営業日に数えない
    ['2027-01-01', '2026-12-29'],
    ['2027-01-04', '2026-12-29'],
    ['2027-01-05', '2026-12-30'],
    ['2027-01-06', '2027-01-04'],
    // 連休の後
    ['2027-05-06', '2027-04-28'],
  ])('%s が効力の日なら、後の値段は %s から', (on, expected) => {
    expect(splitPriceDay(stock, { on: date(on) })).toBe(expected);
  });

  it('前の日までは予定のままで、その日に当てる', () => {
    const day = date('2027-01-01');
    const planned = done(addStockSplit(stock, { on: day, from: 1, to: 2 }, at));
    expect(withDueSplits(planned, date('2026-12-31'))).toBe(planned);
    expect(quantities(withDueSplits(planned, day))).toEqual([2000, 1000]);
  });

  it('権利落ち日からの買いは、もう分割の後の数', () => {
    const split = done(addStockSplit(stock, { on: ON, from: 1, to: 2 }, at));
    const buy = (on: string) =>
      done(
        addTrade(
          split,
          {
            id: careIdOf(100),
            lotId: careIdOf(1),
            on: date(on),
            kind: 'buy',
            quantity: 10,
            price: 1,
          },
          at.now,
        ),
      );
    expect(quantities(buy('2026-12-11'))[0]).toBe(2010);
    expect(quantities(buy('2026-12-10'))[0]).toBe(2020);
  });

  it('効力の日に買った持ち分には当てない', () => {
    const lots = (stock.lots ?? []).map((lot, index) =>
      index === 0 ? { ...lot, boughtOn: ON } : lot,
    );
    const split = done(addStockSplit({ ...stock, lots }, { on: ON, from: 1, to: 2 }, at));
    expect(quantities(split)).toEqual([1000, 1000]);
  });

  it('人が入れた数は、前の売買が後から変わると使わない', () => {
    const input = { on: ON, from: 3, to: 1, lots: [{ id: careIdOf(1), quantity: 334 }] };
    const counted = done(addStockSplit(stock, input, at));
    expect(quantities(counted)[0]).toBe(334);
    const bought = addTrade(
      counted,
      {
        ...{ id: careIdOf(100), lotId: careIdOf(1), on: date('2026-11-02') },
        ...{ kind: 'buy', quantity: 500, price: 1 },
      },
      at.now,
    );
    expect(quantities(done(bought))[0]).toBe(500);
  });

  it('権利落ち日の値段は後のもの、その前の日は前のもの', () => {
    const priced: Product = {
      ...stock,
      quotes: [
        { on: date('2026-12-10'), price: 2500, checkedAt: 1 },
        { on: date('2026-12-11'), price: 510, checkedAt: 2 },
      ],
    };
    const split = done(addStockSplit(priced, { on: ON, from: 1, to: 5 }, at));
    expect(latestQuote(split, TODAY)?.price).toBe(510);
    expect(latestQuote(split, date('2026-12-10'))?.price).toBe(500);
  });
});

describe('分割かもしれない値段の境目', () => {
  const { asset } = stock;
  const doubtful = (lastPrice: number, price: number, days: number) =>
    mayBeSplit(
      asset,
      { on: date('2026-06-01'), price: lastPrice },
      { on: addDays(date('2026-06-01'), days), price },
    );

  it.each([
    [1000, 450, 31, true],
    [1000, 550, 31, true],
    [1000, 449, 31, false],
    [1000, 551, 31, false],
    [1000, 500, 32, false],
    [1000, 699, 7, true],
    // 1,000 円の株のストップ安
    [1000, 700, 1, false],
    [1000, 1580, 7, true],
    [1000, 667, 8, false],
    // 300 円以上は、値幅が 30 % まで。未満は、30 % を超えて動ける
    [300, 200, 1, true],
    [299, 199, 1, false],
    [1000, 0, 1, false],
    [0, 500, 1, false],
  ])('%d → %d (%d 日後) は %s', (last, price, days, expected) => {
    expect(doubtful(last, price, days)).toBe(expected);
  });
});

describe('壊れた記録', () => {
  const broken = (stockSplits: unknown) =>
    parseProduct(JSON.stringify({ ...stock, stockSplits })).status;
  const split = { id: careIdOf(9), on: ON, from: 1, to: 5 };

  it.each([
    [{ ...split, from: 0 }],
    [{ ...split, to: 10_001 }],
    [{ ...split, to: 1.5 }],
    [{ ...split, on: '2026-02-30' }],
    [{ ...split, done: 'yes' }],
    [{ ...split, lots: [{ id: careIdOf(1), quantity: '5' }] }],
  ])('%j は直せる記録にしない', (value) => {
    expect(broken([value])).not.toBe('editable');
  });

  it.each([1e21, 1e300, -1e21, 0.00001])(
    '配当の予定の額が %d でも、落ちずに分割を当てる',
    (amount) => {
      const dividends = [{ id: careIdOf(8), month: 6, amount, checkedAt: 1 }];
      const product: Product = { ...stock, dividends, stockSplits: [split] };
      const after = withDueSplits(product, TODAY);
      expect(quantities(after)[0]).toBe(5000);
      expect(after.dividends).toEqual(dividends);
    },
  );

  it.each(['bond', 'gold', 'crypto', 'other'])('%s に書かれた分割は、当てない', (type) => {
    const lots = [{ id: careIdOf(1) }];
    for (const each of [split, { ...split, done: true, lots }]) {
      const product: Product = { ...stock, asset: { type }, stockSplits: [each] };
      expect(withDueSplits(product, TODAY)).toBe(product);
      expect(splitsOfLot(product, { id: careIdOf(1) })).toEqual([]);
      expect(ratiosToHeld(product, date('2026-01-05'))).toEqual([]);
    }
  });

  it('いちばん古い日付の分割でも、読める記録になる', () => {
    const made = addStockSplit(stock, { on: date('1900-01-01'), from: 1, to: 5 }, at);
    if (typeof made !== 'string') {
      expect(parseProduct(JSON.stringify(settleSplits(made))).status).toBe('editable');
    }
    const lots = [{ id: careIdOf(1) }];
    const forged = {
      ...stock,
      stockSplits: [{ ...split, on: date('1900-01-01'), done: true, lots }],
    };
    const undated = { ...forged, lots: [{ id: careIdOf(1), quantity: 100 }] };
    expect(parseProduct(JSON.stringify(settleSplits(undated))).status).toBe('editable');
  });

  it('入れた数が範囲の外でも、比率で計算して落ちない', () => {
    const lots = [{ id: careIdOf(1), held: 1000, quantity: -3 }];
    const product: Product = { ...stock, stockSplits: [{ ...split, on: ON, done: true, lots }] };
    expect(quantities(product)[0]).toBe(5000);
  });
});

describe('片方が取り消し、もう片方が直す', () => {
  const base = done(addStockSplit(stock, { on: ON, from: 1, to: 5 }, at));
  const id = stockSplitIdOf(ON);

  it('取り消しと比率の変更は、ほかの並びと同じに、直したほうが残り、1 回分だけ当たる', () => {
    const mine = done(removeStockSplit(base, id, at));
    const theirs = done(replaceStockSplit(base, id, { on: ON, from: 1, to: 2 }, at));
    for (const versions of [
      { base, mine, theirs },
      { base, mine: theirs, theirs: mine },
    ]) {
      const result = mergeProducts(versions);
      if (result.status !== 'merged') throw new Error(result.status);
      expect(quantities(result.product)).toEqual([2000, 1000]);
    }
  });

  it('取り消しと持ち分を消すのが重なっても、残りは元に戻る', () => {
    const mine = done(removeStockSplit(base, id, at));
    const theirs = removeLot(base, careIdOf(2), at.now);
    if (typeof theirs === 'string') throw new Error(theirs);
    const result = mergeProducts({ base, mine, theirs });
    if (result.status !== 'merged') throw new Error(result.status);
    expect(quantities(result.product)).toEqual([1000]);
    expect(result.product.trades).toBeUndefined();
  });
});
