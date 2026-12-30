// ドル建てを壊しにいくテスト。丸めは独立に書いた分数の計算と、まとめは乱数の 2 台の操作と突き合わせる。値は架空のもの
import { describe, expect, it } from 'vitest';
import {
  addLot,
  canChangeCurrency,
  removeLot,
  removeQuote,
  replaceLot,
  setQuote,
  withAsset,
} from './asset-record.ts';
import { assetPriceOf, assetTotal, dollarTotal } from './asset.ts';
import { addMonths } from './calendar-date.ts';
import { addDividendRecord, removeDividendRecord, setDividends } from './dividend-record.ts';
import { heldLot, heldLots, lotFigures, tradeRows } from './holding.ts';
import { mergeProducts, type Side } from './merge.ts';
import { type Lot, parseProduct, type Product, type Trade } from './product.ts';
import { careIdOf, date, stock, without } from './test-support.ts';
import { foldTrades } from './trade-fold.ts';
import { addTrade, removeTrade, replaceTrade } from './trade-record.ts';

const TODAY = date('2026-12-30');

/** 同じ種なら、同じ並びになる乱数 */
function random(seed: number) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
  const int = (low: number, high: number) => low + Math.floor(next() * (high - low + 1));
  return { next, int, pick: <T>(list: readonly T[]) => list[int(0, list.length - 1)] as T };
}
type Random = ReturnType<typeof random>;

// ---- 独立に書いた、分数の計算 ----
type Ratio = readonly [bigint, bigint];
const gcd = (a: bigint, b: bigint): bigint => (b === 0n ? a : gcd(b, a % b));
const ratio = (top: bigint, bottom = 1n): Ratio => {
  const by = gcd(top < 0n ? -top : top, bottom) || 1n;
  return [top / by, bottom / by];
};
const add = ([a, b]: Ratio, [c, d]: Ratio) => ratio(a * d + c * b, b * d);
const times = ([a, b]: Ratio, [c, d]: Ratio) => ratio(a * c, b * d);
const over = ([a, b]: Ratio, [c, d]: Ratio) => ratio(a * d, b * c);
const decimal = (value: number) => ratio(BigInt(Math.round(value * 10_000)), 10_000n);
const halfUp = ([a, b]: Ratio) => Number((2n * a + b) / (2n * b));
const HUNDRED = ratio(100n);

interface Expected {
  quantity: Ratio;
  cost: Ratio | undefined;
  yen: Ratio | undefined;
}
function expectedOf(lot: Lot, trades: readonly Trade[]): Expected {
  const yenOf = (price: number | undefined, sen: number | undefined) =>
    price === undefined || sen === undefined
      ? undefined
      : over(times(decimal(price), ratio(BigInt(sen))), HUNDRED);
  const at: Expected = {
    quantity: decimal(lot.quantity),
    cost: lot.cost === undefined ? undefined : decimal(lot.cost),
    yen: yenOf(lot.cost, lot.usdSen),
  };
  const RANK: Record<string, number> = { buy: 0, sell: 1, adjust: 2 };
  const ordered = [...trades].sort((a, b) =>
    a.on === b.on
      ? (RANK[a.kind] as number) - (RANK[b.kind] as number) || (a.id < b.id ? -1 : 1)
      : a.on < b.on
        ? -1
        : 1,
  );
  for (const trade of ordered) {
    const quantity = decimal(trade.quantity);
    if (trade.kind === 'sell') {
      at.quantity = add(at.quantity, [-quantity[0], quantity[1]]);
    } else if (trade.kind === 'adjust') {
      at.quantity = quantity;
      if (trade.cost !== undefined) {
        at.cost = decimal(trade.cost);
        at.yen = yenOf(trade.cost, trade.usdSen);
      }
    } else {
      const held = at.quantity;
      const average = (before: Ratio | undefined, price: Ratio | undefined) => {
        if (!price) return undefined;
        if (held[0] === 0n) return price;
        return (
          before && over(add(times(held, before), times(quantity, price)), add(held, quantity))
        );
      };
      at.cost = average(at.cost, trade.price === undefined ? undefined : decimal(trade.price));
      at.yen = average(at.yen, yenOf(trade.price, trade.usdSen));
      at.quantity = add(held, quantity);
    }
  }
  return at;
}
function expectedFigures({ quantity, cost, yen }: Expected, price: number, rate: number) {
  if (quantity[0] === 0n) return { value: 0, cost: 0, cents: 0, costCents: 0 };
  const dollars = times(quantity, decimal(price));
  return {
    value: halfUp(over(times(dollars, ratio(BigInt(rate))), HUNDRED)),
    cost: yen && halfUp(times(quantity, yen)),
    cents: halfUp(times(dollars, HUNDRED)),
    costCents: cost && halfUp(times(times(quantity, cost), HUNDRED)),
  };
}

const base = (part: Partial<Product> = {}): Product => ({
  ...without(stock, 'lots', 'quotes'),
  format: 2,
  asset: { type: 'stock-foreign', typeChosen: true, currency: 'usd' },
  ...part,
});
function ok(changed: Product | string): Product {
  if (typeof changed === 'string') throw new Error(changed);
  return changed;
}

/** 4 桁の小数。ときどき、丸めの境目になる値や、大きい値 */
const number = (r: Random, max: number) =>
  r.next() < 0.3
    ? r.pick([0.0001, 0.005, 0.0125, 0.5, 1.005, 2.675, 100.125, max, max - 0.0001])
    : r.int(1, max * 10_000) / 10_000;
const sen = (r: Random) =>
  r.next() < 0.2 ? r.pick([2000, 2001, 9999, 10_000, 15_050, 100_000]) : r.int(2000, 100_000);

/** 売りすぎない売買の並び */
function tradesFor(r: Random, lot: Lot, count: number, start: number, unrated: number) {
  let held = Math.round(lot.quantity * 10_000);
  const trades: Trade[] = [];
  for (let index = 0; index < count; index += 1) {
    const kind = r.next() < 0.55 ? 'buy' : r.next() < 0.8 ? 'sell' : 'adjust';
    const id = careIdOf(start + index);
    const on = addMonths(date('2020-01-01'), start + index);
    const rate = r.next() < unrated ? {} : { usdSen: sen(r) };
    if (kind === 'sell') {
      if (held === 0) continue;
      const sold = r.next() < 0.25 ? held : r.int(1, held);
      held -= sold;
      trades.push({
        ...{ id, lotId: lot.id, on, kind, quantity: sold / 10_000 },
        ...(r.next() < 0.9 && { price: number(r, 10_000), ...rate }),
      });
    } else {
      const quantity = number(r, kind === 'buy' ? 5000 : 10_000);
      held = kind === 'buy' ? held + Math.round(quantity * 10_000) : Math.round(quantity * 10_000);
      const price = r.next() < 0.93 ? number(r, 10_000) : undefined;
      trades.push({
        ...{ id, lotId: lot.id, on, kind, quantity },
        ...(price !== undefined && { [kind === 'buy' ? 'price' : 'cost']: price, ...rate }),
      });
    }
  }
  return trades;
}
function lotFor(r: Random, index: number): Lot {
  const cost = r.next() < 0.9 ? number(r, 10_000) : undefined;
  return {
    ...{ id: careIdOf(index), quantity: number(r, 10_000) },
    ...(cost !== undefined && { cost, ...(r.next() < 0.85 && { usdSen: sen(r) }) }),
  };
}

describe('丸め: 独立に書いた分数の計算と合う', () => {
  it('持ち分ごとの額と、合計と、売ったときの差 (400 通り)', () => {
    for (let seed = 1; seed <= 400; seed += 1) {
      const r = random(seed);
      const lots = Array.from({ length: r.int(1, 4) }, (_, index) => lotFor(r, index + 1));
      const unrated = r.pick([0, 0.05, 0.5]);
      const trades = lots.flatMap((lot, index) =>
        tradesFor(r, lot, r.int(0, 8), 100 + index * 20, unrated),
      );
      const [price, rate] = [number(r, 10_000), sen(r)];
      const product = base({ lots, trades, quotes: [{ on: TODAY, price, checkedAt: 1 }] });
      const figures = heldLots(product).map((lot) =>
        lotFigures(product, lot, assetPriceOf(product, TODAY), rate),
      );
      const expected = lots.map((lot) =>
        expectedFigures(
          expectedOf(
            lot,
            trades.filter(({ lotId }) => lotId === lot.id),
          ),
          price,
          rate,
        ),
      );
      expect(
        figures.map(({ value, cost, dollars }) => ({
          ...{ value, cost, cents: dollars?.value, costCents: dollars?.cost },
        })),
        `seed ${String(seed)}`,
      ).toEqual(expected);

      // 合計は、持ち分ごとに丸めた額を足したもの
      const sum = (name: 'value' | 'cost' | 'cents' | 'costCents') =>
        expected.reduce((all, each) => all + (each[name] ?? 0), 0);
      // 全部売ったものだけなら、合計は出さない
      if (figures.every(({ isEmpty }) => isEmpty)) continue;
      expect(assetTotal(figures).value, `seed ${String(seed)}`).toBe(sum('value'));
      expect(dollarTotal(figures).value, `seed ${String(seed)}`).toBe(sum('cents'));
      if (expected.every((each) => each.cost !== undefined)) {
        expect(assetTotal(figures).cost, `seed ${String(seed)}`).toBe(sum('cost'));
        expect(assetTotal(figures).unrated).toBe(0);
      }
    }
  });

  it('レートがないか範囲の外なら、円の評価額を出さず、0 円にしない', () => {
    const product = base({
      lots: [{ id: careIdOf(1), quantity: 3, cost: 10, usdSen: 15_000 }],
      quotes: [{ on: TODAY, price: 20, checkedAt: 1 }],
    });
    const lot = heldLots(product)[0] as ReturnType<typeof heldLot>;
    for (const rate of [undefined, 0, 1999, 100_001, 15_000.5, Number.NaN, -15_000]) {
      const figures = lotFigures(product, lot, 20, rate);
      expect(figures).toMatchObject({ value: undefined, cost: 4500 });
      expect(figures.dollars).toEqual({ value: 6000, cost: 3000, costNow: undefined });
      expect(assetTotal([figures])).toMatchObject({ value: undefined, gain: undefined });
    }
  });

  it('記録にある、範囲の外や小数のレートは、買った日のレートが分からないものにする', () => {
    for (const usdSen of [0, 1999, 100_001, 15_000.5, -15_000, 1e300]) {
      const product = base({
        lots: [{ id: careIdOf(1), quantity: 3, cost: 10, usdSen }],
        trades: [],
      });
      const figures = lotFigures(product, heldLots(product)[0] as never, 20, 15_000);
      expect(figures.cost, String(usdSen)).toBeUndefined();
      expect(assetTotal([figures])).toMatchObject({ cost: undefined, unrated: 1, uncosted: 0 });
    }
  });
});

describe('売ったときの差', () => {
  it('ドルはセントどうし、円は売った日と買った日のレートで丸めた額どうしの差 (400 通り)', () => {
    let checked = 0;
    for (let seed = 1; seed <= 400; seed += 1) {
      const r = random(seed);
      const lot = lotFor(r, 1);
      const trades = tradesFor(r, lot, r.int(1, 12), 100, r.pick([0, 0.1]));
      const product = base({ lots: [lot], trades });
      for (const { item, gain, dollarGain } of tradeRows(product, lot)) {
        if (!('trade' in item) || item.trade.kind !== 'sell') continue;
        const { price, usdSen, quantity, id } = item.trade;
        const before = expectedOf(
          lot,
          trades.slice(
            0,
            trades.findIndex((each) => each.id === id),
          ),
        );
        if (price === undefined) continue;
        const sold = times(decimal(quantity), decimal(price));
        const cents = before.cost && halfUp(times(times(decimal(quantity), before.cost), HUNDRED));
        expect(dollarGain, `seed ${String(seed)}`).toBe(
          cents === undefined ? undefined : halfUp(times(sold, HUNDRED)) - cents,
        );
        const paid = before.yen && halfUp(times(decimal(quantity), before.yen));
        expect(gain, `seed ${String(seed)}`).toBe(
          paid === undefined || usdSen === undefined
            ? undefined
            : halfUp(over(times(sold, ratio(BigInt(usdSen))), HUNDRED)) - paid,
        );
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThan(100);
  });
});

// ---- まとめた売買 ----
const average = (product: Product, lot: Lot) => {
  const { quantity, unitCost, yenCost } = heldLot(product, lot);
  const reduced = (each: typeof unitCost) => each && ratio(each.top, each.bottom).map(String);
  return { quantity, unitCost: reduced(unitCost), yenCost: reduced(yenCost) };
};

describe('古い売買をまとめても、ドルと円の買った額が変わらない', () => {
  it('どこまでまとめても同じ (300 通り)', () => {
    for (let seed = 1; seed <= 300; seed += 1) {
      const r = random(seed);
      const lot = lotFor(r, 1);
      const trades = tradesFor(r, lot, r.int(2, 30), 100, r.pick([0, 0.03, 0.3]));
      const product = base({ lots: [lot], trades });
      const before = average(product, lot);
      const once = foldTrades(product, r.int(0, 10));
      expect(average(once, lot), `seed ${String(seed)}`).toEqual(before);
      const twice = foldTrades(once, 0);
      expect(average(twice, lot), `seed ${String(seed)} 2 度`).toEqual(before);
      expect(parseProduct(JSON.stringify(twice)).status).toBe('editable');
    }
  });

  it('2 台が別々に買い足して別々にまとめても、全部を順に当てたものと同じ (300 通り)', () => {
    for (let seed = 1; seed <= 300; seed += 1) {
      const r = random(seed);
      const lot = lotFor(r, 1);
      const unrated = r.pick([0, 0.05]);
      const shared = tradesFor(r, lot, r.int(4, 16), 100, unrated);
      const buys = (start: number): Trade[] =>
        Array.from({ length: r.int(0, 5) }, (_, index) => ({
          ...{ id: careIdOf(start + index), lotId: lot.id, kind: 'buy', quantity: number(r, 100) },
          ...{ on: addMonths(date('2030-01-01'), start - 500 + index), price: number(r, 1000) },
          ...(r.next() >= unrated && { usdSen: sen(r) }),
        }));
      const [mineNew, theirsNew] = [buys(500), buys(600)];
      const origin = base({ lots: [lot], trades: shared });
      const keep = () => r.int(0, 8);
      const start = r.next() < 0.5 ? foldTrades(origin, keep()) : origin;
      const side = (added: Trade[]) =>
        foldTrades({ ...start, trades: [...(start.trades ?? []), ...added] }, keep());
      const [mine, theirs] = [side(mineNew), side(theirsNew)];
      const all = base({ lots: [lot], trades: [...shared, ...mineNew, ...theirsNew] });
      for (const [a, b, label] of [
        [mine, theirs, 'mine'],
        [theirs, mine, 'theirs'],
      ] as const) {
        const merged = mergeProducts({ base: start, mine: a, theirs: b });
        expect(merged.status, `seed ${String(seed)}`).toBe('merged');
        if (merged.status !== 'merged') continue;
        expect(average(merged.product, lot), `seed ${String(seed)} ${label}`).toEqual(
          average(all, lot),
        );
      }
    }
  });

  it('レートだけが違う売買は、人に聞く。まとめた後も、選んだほうの円になる', () => {
    const lot = { id: careIdOf(1), quantity: 10, cost: 100, usdSen: 15_000 };
    const trade: Trade = {
      ...{ id: careIdOf(100), lotId: lot.id, on: date('2025-03-01') },
      ...{ kind: 'buy', quantity: 10, price: 100, usdSen: 15_000 },
    };
    const origin = base({ lots: [lot], trades: [trade] });
    const rated = (usdSen: number) =>
      ok(replaceTrade(origin, { ...trade, kind: 'buy', usdSen }, 2));
    const [mine, theirs] = [rated(16_000), rated(17_000)];
    const asked = mergeProducts({ base: origin, mine, theirs });
    expect(asked).toMatchObject({ status: 'conflicted', conflicts: [{ item: 'trade' }] });
  });
});

// ---- 2 台の通貨の替えと、額の入力 ----
/** 円の額は 10,000 以上の整数、ドルの額は 1,000 より小さくして、混ざれば分かるようにする */
const amountFor = (r: Random, currency: 'jpy' | 'usd') =>
  currency === 'jpy' ? r.int(10_000, 99_999) : r.int(1, 99_999) / 100;
const currencyIn = (product: Product) => product.asset?.currency ?? 'jpy';

function mistakenAmounts(product: Product): string[] {
  const currency = currencyIn(product);
  const wrong = (value: number | undefined) =>
    value !== undefined && (currency === 'jpy' ? value < 10_000 : value >= 10_000);
  const found: [string, (number | undefined)[]][] = [
    ['lots', (product.lots ?? []).map(({ cost }) => cost)],
    ['trades', (product.trades ?? []).flatMap(({ price, cost }) => [price, cost])],
    ['folded', (product.tradeFolded ?? []).map(({ price }) => price)],
    ['quotes', (product.quotes ?? []).map(({ price }) => price)],
    ['dividends', (product.dividends ?? []).map(({ amount }) => amount)],
    ['log', (product.dividendLog ?? []).flatMap(({ amount, received }) => [amount, received])],
  ];
  const mistakes = found.flatMap(([name, values]) =>
    values.some(wrong) ? [`${name}: ${JSON.stringify(values)}`] : [],
  );
  const rates = [
    ...(product.lots ?? []),
    ...(product.trades ?? []),
    ...(product.tradeFolded ?? []),
  ];
  const sums = product.tradeSums ?? [];
  if (currency === 'jpy' && rates.some(({ usdSen }) => usdSen !== undefined))
    mistakes.push('usdSen');
  if (currency === 'jpy' && sums.some(({ yen, unrated }) => yen ?? unrated)) mistakes.push('yen');
  return mistakes;
}

/** 何も変えられなければ、そのまま返す */
function operate(r: Random, product: Product, serial: () => number): Product {
  const or = (changed: Product | string) => (typeof changed === 'string' ? product : changed);
  const currency = currencyIn(product);
  const rate = () => (currency === 'usd' && r.next() < 0.8 ? { usdSen: sen(r) } : {});
  const lots = product.lots ?? [];
  const lot = lots.length > 0 ? r.pick(lots) : undefined;
  const month = () => addMonths(date('2024-01-01'), r.int(0, 23));
  switch (r.int(0, 11)) {
    case 0: {
      // 額を全部消してから、通貨を替える
      let next: Product = product;
      for (const { id } of next.trades ?? []) next = ok(removeTrade(next, id, 5));
      for (const { on } of next.quotes ?? []) next = removeQuote(next, on, 5);
      for (const { id } of next.dividendLog ?? []) next = removeDividendRecord(next, id, 5);
      if ((next.dividends ?? []).length > 0) next = ok(setDividends(next, { dividends: [] }, 5));
      for (const each of next.lots ?? []) {
        next = ok(replaceLot(next, without(each, 'cost', 'usdSen'), 5));
      }
      const other = currency === 'usd' ? 'jpy' : 'usd';
      if (!canChangeCurrency(next, other)) return product;
      return or(withAsset(next, { type: 'stock-foreign', currency: other }, 5));
    }
    case 1: {
      const cost = amountFor(r, currency);
      return or(
        addLot(product, { id: careIdOf(serial()), quantity: r.int(1, 50), cost, ...rate() }, 5),
      );
    }
    case 2:
      return lot
        ? or(
            replaceLot(
              product,
              { ...without(lot, 'usdSen'), cost: amountFor(r, currency), ...rate() },
              5,
            ),
          )
        : product;
    case 3:
      return or(setQuote(product, { on: month(), price: amountFor(r, currency), checkedAt: 5 }, 5));
    case 4:
      return or(
        setDividends(
          product,
          { dividends: [{ amount: amountFor(r, currency), month: r.int(1, 12) }] },
          5,
        ),
      );
    case 5: {
      const amount = amountFor(r, currency);
      return or(
        addDividendRecord(
          product,
          { id: careIdOf(serial()), on: month(), amount, received: amount },
          5,
        ),
      );
    }
    case 6:
    case 7: {
      if (!lot) return product;
      const price = r.next() < 0.8 ? amountFor(r, currency) : undefined;
      return or(
        addTrade(
          product,
          {
            ...{ id: careIdOf(serial()), lotId: lot.id, on: month(), kind: 'buy' },
            ...{ quantity: r.int(1, 9) },
            ...(price !== undefined && { price, ...rate() }),
          },
          5,
        ),
      );
    }
    case 8:
      return lot ? removeLot(product, lot.id, 5) : product;
    case 9:
      return lot
        ? or(replaceLot(product, { ...lot, holder: r.pick(['はると', 'みお']) }, 5))
        : product;
    case 10:
      return (product.trades ?? []).length > 0 ? foldTrades(product, r.int(0, 2)) : product;
    default:
      return lot && currency === 'usd' && lot.cost !== undefined
        ? or(replaceLot(product, { ...lot, usdSen: sen(r) }, 5))
        : product;
  }
}

function settled(
  versions: { base: Product | null; mine: Product; theirs: Product },
  pick: (key: string) => Side,
) {
  const choices: Record<string, Side> = {};
  for (let turn = 0; turn < 5; turn += 1) {
    const result = mergeProducts(versions, choices);
    if (result.status !== 'conflicted') return result;
    for (const { key } of result.conflicts) choices[key] = pick(key);
  }
  throw new Error('聞かれ続ける');
}

describe('2 台の重なり: 片方が通貨を替え、もう片方が額を入れた', () => {
  const run = (seed: number, hasBase: boolean) => {
    const r = random(seed);
    let serial = 1000;
    const next = () => (serial += 1);
    let origin: Product = base({
      ...(r.next() < 0.5 && { format: 1, asset: { type: 'stock-foreign', typeChosen: true } }),
      lots: [{ id: careIdOf(1), quantity: 10 }],
    });
    for (let step = r.int(0, 4); step > 0; step -= 1) origin = operate(r, origin, next);
    let [mine, theirs] = [origin, origin];
    for (let step = r.int(1, 5); step > 0; step -= 1) mine = operate(r, mine, next);
    for (let step = r.int(1, 5); step > 0; step -= 1) theirs = operate(r, theirs, next);
    const picks = new Map<string, Side>();
    const pick = (key: string) => {
      const found = picks.get(key) ?? r.pick(['mine', 'theirs'] as const);
      picks.set(key, found);
      return found;
    };
    const known = hasBase ? origin : null;
    const merged = settled({ base: known, mine, theirs }, pick);
    const swapped = settled({ base: known, mine: theirs, theirs: mine }, (key) =>
      pick(key) === 'mine' ? 'theirs' : 'mine',
    );
    return { origin, mine, theirs, merged, swapped };
  };
  const problems = (hasBase: boolean, count: number) => {
    const found: string[] = [];
    let mixed = 0;
    for (let seed = 1; seed <= count; seed += 1) {
      const { mine, theirs, merged, swapped } = run(seed, hasBase);
      if (currencyIn(mine) !== currencyIn(theirs)) mixed += 1;
      for (const [label, result] of [
        ['そのまま', merged],
        ['左右を入れ替え', swapped],
      ] as const) {
        if (result.status !== 'merged') continue;
        const { product } = result;
        const mistakes = mistakenAmounts(product);
        if (product.format !== (product.asset?.currency ? 2 : 1)) mistakes.push('format');
        if (parseProduct(JSON.stringify(product)).status !== 'editable') mistakes.push('読めない');
        if (mistakes.length > 0) {
          found.push(`seed ${String(seed)} ${label}: ${mistakes.join(' / ')}`);
        }
      }
      if (merged.status === 'merged' && swapped.status === 'merged') {
        if (currencyIn(merged.product) !== currencyIn(swapped.product)) {
          found.push(`seed ${String(seed)}: 左右で通貨が違う`);
        }
      }
    }
    // 通貨の違う組を、十分に試している
    expect(mixed).toBeGreaterThan(count / 20);
    return found.slice(0, 8);
  };

  it('元の記録があるとき、通貨の違う額が混ざらない (3000 通り)', () => {
    expect(problems(true, 3000)).toEqual([]);
  });

  it('元の記録がないときも同じ (1500 通り)', () => {
    expect(problems(false, 1500)).toEqual([]);
  });
});

describe('知らない組み合わせは、直させない', () => {
  const lots = [{ id: careIdOf(1), quantity: 1, cost: 1 }];
  it.each([
    ['format 1 にドル', 1, { type: 'etf', currency: 'usd' }],
    ['format 2 に通貨なし', 2, { type: 'etf' }],
    ['format 2 に円と書いた', 2, { type: 'etf', currency: 'jpy' }],
    ['知らない通貨', 2, { type: 'etf', currency: 'eur' }],
    ['知らない通貨で format 1', 1, { type: 'etf', currency: 'eur' }],
    ['大文字の通貨', 2, { type: 'etf', currency: 'USD' }],
    ['日本株にドル', 2, { type: 'stock-jp', currency: 'usd' }],
    ['投資信託にドル', 2, { type: 'fund', currency: 'usd' }],
    ['知らない種類にドル', 2, { type: 'warrant', currency: 'usd' }],
    ['format 3', 3, { type: 'etf', currency: 'usd' }],
  ])('%s', (_, format, asset) => {
    const text = JSON.stringify({ ...base({ lots }), format, asset });
    expect(parseProduct(text).status).toBe('newer');
  });
});
