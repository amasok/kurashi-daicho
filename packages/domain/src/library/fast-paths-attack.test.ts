// 速くした計算を、壊しにいくテスト。種の決まった乱数で作った架空の記録で、素直に書いた前の決まりと同じ答えになること
import { describe, expect, it } from 'vitest';
import { enteredQuote, isBarWeight, isHolding, isUnitPrice, latestQuote } from './asset.ts';
import { quotesOf, scaled } from './asset.ts';
import { needsRate } from './bond.ts';
import { addDays, type CalendarDate } from './calendar-date.ts';
import { dividendsOf, holdDayOf, holdDays } from './dividend.ts';
import { heldLots, holdsAny, isHeld } from './holding.ts';
import { PRICE_SHEET_KIND, type PriceSheet, withSheets } from './price-sheet.ts';
import { MAX_BAR_WEIGHT, MAX_HOLDING, MAX_PRICE, type Product } from './product.ts';
import { isKeptPriced, needsQuotes, staleItemsOf } from './stale-asset.ts';
import { enteredQuotes } from './stock-split.ts';

/** 同じ並びになる乱数 (mulberry32) */
function random(seed: number) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  const below = (n: number) => Math.floor(next() * n);
  const pick = <T>(all: readonly T[]) => all[below(all.length)] as T;
  return { next, below, pick, maybe: (p = 0.5) => next() < p };
}
type Random = ReturnType<typeof random>;

const DAY = 86_400_000;
const TODAY = '2026-12-28' as CalendarDate;
const NOW = Date.parse('2026-12-28T12:00:00+09:00');
const DATES = ['2026-01-05', '2026-06-30', '2026-09-28', '2026-09-30', '2026-12-28', '2027-02-01'];
const NUMBERS = [
  ...[0, -0, 1, -1, 2, 3, 100, 0.5, 1.5, 0.0001, 0.00001, 0.12345, 1.00005, 137.2501],
  ...[99_999, 100_000, 999_999_999, 1_000_000_000, 9_999_999_999, 10_000_000_000],
  ...[Number.MAX_SAFE_INTEGER, 2 ** 53, 1e21, 1e300, Number.NaN, Infinity, -Infinity],
];

const date = (r: Random) => r.pick(DATES) as CalendarDate;
/** ふつうは小さい数。ときどき、壊れた値 */
const amount = (r: Random) => (r.maybe(0.8) ? r.pick([1, 2, 10, 100, 0.5]) : r.pick(NUMBERS));

function productOf(r: Random): Product {
  const type = r.pick(['stock-jp', 'stock-foreign', 'etf', 'fund', 'gold', 'crypto', 'bond']);
  const ids = ['a', 'b', 'c'].slice(0, r.below(4));
  const lotId = () => r.pick(['a', 'b', 'c']);
  const list = <T>(n: number, make: (index: number) => T) =>
    Array.from({ length: r.below(n) }, (_, index) => make(index));
  const gold = type === 'gold' && { weight: r.pick([100, 500]) };
  return {
    kind: 'asset',
    format: 1,
    name: '架空の銘柄',
    warranties: [],
    asset: {
      type,
      ...(r.maybe(0.3) && { currency: 'USD' }),
      ...(r.maybe(0.3) && { dividendsCheckedAt: NOW - r.below(60) * DAY }),
      ...(r.maybe(0.3) && { profile: { on: date(r), text: '架空' } }),
      ...(type === 'bond' && {
        bond: {
          ...{ rate: 500, months: [3, 9], maturesOn: r.pick([date(r), '2030-03-20']) },
          ...{ floating: r.maybe(), retail: r.maybe(0.3) },
        },
      }),
    },
    lots: ids.map((id) => ({ id, quantity: amount(r), ...gold, ...(r.maybe() && { cost: 100 }) })),
    trades: list(8, (index) => ({
      ...{ id: `t${String(index)}`, lotId: lotId(), on: date(r), quantity: amount(r), ...gold },
      kind: r.pick(['buy', 'sell', 'sell', 'adjust', 'future']),
      ...(r.maybe() && { price: amount(r) }),
      ...(r.maybe(0.1) && { from: 'stock-split' }),
    })),
    tradeSums: list(3, (index) => ({
      ...{ id: `s${String(index)}`, lotId: lotId(), kind: r.pick(['buy', 'sell']), ...gold },
      ...{ from: '2026-01-05' as CalendarDate, to: date(r), count: 2 },
      ...{ quantity: r.pick(['0', '10000', '1000000', '-10000']), amount: '1000000' },
    })),
    stockSplits: list(3, (index) => ({
      ...{ id: `p${String(index)}`, on: date(r), done: r.maybe(0.8) },
      ...r.pick([
        { from: 1, to: 2 },
        { from: 1000, to: 1 },
        { from: 3, to: 7 },
      ]),
      ...(r.maybe(0.3) && { lots: [{ id: lotId(), held: amount(r), quantity: amount(r) }] }),
    })),
    quotes: list(40, () => ({
      ...{ on: date(r), price: amount(r), checkedAt: NOW - r.below(40) * DAY },
    })),
    dividends: list(3, (index) => ({
      ...{ id: `d${String(index)}`, amount: 10, month: 3, checkedAt: NOW - r.below(60) * DAY },
      ...(r.maybe() && { holdUntil: r.pick(['03-29', '13-40']) }),
    })),
    ...(r.maybe(0.1) && { disposedOn: date(r) }),
  } as unknown as Product;
}

describe('架空の記録をたくさん作って、素直な決まりと比べる', () => {
  const r = random(20261230);
  const products = Array.from({ length: 6000 }, () => productOf(r));
  const held = products.map((product) => heldLots(product).some(isHeld));
  const plainLots = [{ id: 'z', quantity: 1 }];

  it('持ち分があるかは、すべての持ち分を作って調べたのと同じ', () => {
    // どちらの答えも、たくさん出ていること
    expect(held.filter(Boolean).length).toBeGreaterThan(1000);
    expect(held.filter((each) => !each).length).toBeGreaterThan(1000);
    expect(products.map(holdsAny)).toEqual(held);
  });

  it('いまの値段は、並べ替えて最後を取ったのと同じ 1 件', () => {
    for (const product of products) {
      const expected = enteredQuotes(product)
        .filter(({ on, price }) => on <= TODAY && isUnitPrice(price))
        .sort((a, b) => (a.on < b.on ? -1 : 1))
        .at(-1);
      expect(enteredQuote(product, TODAY)).toBe(expected);
      expect(latestQuote(product, TODAY)).toEqual(quotesOf(product, TODAY).at(-1));
    }
  });

  it('値段と利率の要るもの・調べ直すもの・いつまで持つか', () => {
    let rates = 0;
    products.forEach((product, at) => {
      const { asset, disposedOn } = product;
      const bond = asset?.type === 'bond' ? asset.bond : undefined;
      const isQuoted = bond?.retail !== true && !(bond && bond.maturesOn <= TODAY);
      const has = held[at] === true;
      expect(needsQuotes(product, TODAY)).toBe(isQuoted && has);
      expect(isKeptPriced(product)).toBe(has && disposedOn === undefined);
      const plain = { ...product, lots: plainLots, trades: [], tradeSums: [], stockSplits: [] };
      expect(needsRate(product, NOW, TODAY)).toBe(has && needsRate(plain, NOW, TODAY));
      if (!has && needsRate(plain, NOW, TODAY)) rates += 1;
      const quote = quotesOf(product, TODAY).at(-1);
      const isStale =
        !quote || Math.abs(NOW - quote.checkedAt) >= (asset?.type === 'bond' ? 30 : 1) * DAY;
      const items = staleItemsOf(product, NOW, TODAY);
      expect(items.includes('price')).toBe(has && disposedOn === undefined && isQuoted && isStale);
      const days = dividendsOf(product).flatMap((dividend) => {
        const day = holdDayOf(dividend.holdUntil);
        return day ? [dividend] : [];
      });
      expect(holdDays(product).map(({ dividend }) => dividend)).toEqual(has ? days : []);
    });
    // 持っていないので利率が要らない、という例も出ていること
    expect(rates).toBeGreaterThan(10);
  });
});

describe('数と日付の近道', () => {
  const r = random(7);
  const values = [
    ...NUMBERS,
    ...NUMBERS.map((each) => -each),
    ...Array.from({ length: 20_000 }, () => {
      const whole = r.below(10 ** r.below(11));
      return r.maybe(0.3) ? whole : whole / 10 ** r.below(8);
    }),
  ];
  const outcome = (run: () => unknown) => {
    try {
      return run();
    } catch {
      return 'threw';
    }
  };

  it('整数にするのは、toFixed を通したのと同じ。できない値は、同じように例外', () => {
    for (const value of values) {
      const expected = outcome(() => BigInt(value.toFixed(4).replace('.', '')));
      expect([value, outcome(() => scaled(value))]).toEqual([value, expected]);
    }
  });

  it('使える値かは、toFixed で確かめたのと同じ', () => {
    const fits = (value: number, max: number) =>
      value >= 0 && value <= max && Number(value.toFixed(4)) === value;
    for (const value of values) {
      expect([value, isUnitPrice(value)]).toEqual([value, fits(value, MAX_PRICE)]);
      expect([value, isHolding(value)]).toEqual([value, fits(value, MAX_HOLDING) && value > 0]);
      expect([value, isBarWeight(value)]).toEqual([
        ...[value, fits(value, MAX_BAR_WEIGHT) && value > 0],
      ]);
    }
  });

  it('日を足すのは、Date で数えたのと同じ。大きい日数と、半端な日数も', () => {
    const first = Date.UTC(1900, 0, 1);
    const offsets = [0, -0, 0.5, -0.5, 27, 28, -28, 365, -365, 146_097, Number.NaN, 1e12];
    for (let at = 0; at < 5000; at += 1) {
      const from = new Date(first + r.below(400_000) * DAY).toISOString().slice(0, 10);
      const days = r.maybe(0.3) ? r.pick(offsets) : r.below(81) - 40;
      const expected = outcome(() =>
        new Date(Date.parse(from) + days * DAY).toISOString().slice(0, 10),
      );
      const got = outcome(() => addDays(from as CalendarDate, days));
      expect([from, days, got]).toEqual([from, days, expected]);
    }
  });
});

describe('値段の記録を合わせる', () => {
  const sheetOf = (id: string, entries: readonly (readonly number[])[]): PriceSheet =>
    ({
      ...{ format: 3, kind: PRICE_SHEET_KIND, name: '架空', warranties: [], agents: [] },
      prices: { [id]: { unit: 'jpy 1', quotes: entries } },
    }) as unknown as PriceSheet;
  const product = { kind: 'asset', asset: { type: 'stock-jp' }, quotes: [] } as unknown as Product;

  it('確かめた時刻は、日本の 0 時から数える。2000 年からの 100 年のどの日でも', () => {
    const r = random(99);
    for (let at = 0; at < 1000; at += 1) {
      const on = new Date(Date.UTC(2000, 0, 1) + r.below(36_525) * DAY).toISOString().slice(0, 10);
      const seconds = r.below(1_000_000);
      const day = Number(on.slice(2).replaceAll('-', ''));
      const [quote] = withSheets(product, ['x'], [sheetOf('x', [[day, 5, seconds]])]).quotes ?? [];
      const start = Date.parse(`${on}T00:00:00+09:00`) / 1000;
      expect(quote).toEqual({ on, price: 5, checkedAt: (start + seconds) * 1000 });
    }
  });

  it('どの記録にも銘柄がなければ、そのまま返す。前の ID が 1 つだけ当たれば合わせる', () => {
    const other = sheetOf('other', [[260_105, 5, 0]]);
    for (const ids of [[], ['x'], ['toString', '__proto__', 'constructor']]) {
      expect(withSheets(product, ids, [other, other])).toBe(product);
    }
    const old = sheetOf('old', [[260_105, 8, 0]]);
    const merged = withSheets(product, ['new', 'old'], [other, old, other]);
    expect(merged.quotes?.map(({ price }) => price)).toEqual([8]);
  });
});
