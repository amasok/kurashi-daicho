// 2 台がそれぞれ給油をまとめても、二重にならず、欠けないこと (docs/care.md の「古い分をまとめる」)
import { describe, expect, it } from 'vitest';
import { addDays, type CalendarDate } from './calendar-date.ts';
import { addFill, removeFill, replaceFill } from './fuel.ts';
import { foldFills } from './fuel-fold.ts';
import { mergeProducts, type ProductVersions, type Side } from './merge.ts';
import {
  type Fill,
  MAX_FILLS,
  MAX_FOLDED_FILLS,
  MAX_LIVE_RECORD_BYTES,
  parseProduct,
  type Product,
} from './product.ts';
import { sealedBytes } from './record-input.ts';
import { careIdOf, date } from './test-support.ts';

const car: Product = {
  ...{ format: 1, kind: 'car', name: '架空の車', warranties: [], documents: [], editedAt: 1 },
};
const start = date('2026-01-01');
/** 番号の順に新しい */
const fill = (number: number): Fill => ({
  ...{ id: careIdOf(number), on: addDays(start, number), price: 1000 + number, quantity: 10.1 },
  odometer: 100 * number,
});
const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, index) => from + index);
const done = (result: Product | string): Product => {
  if (typeof result === 'string') throw new Error(result);
  return result;
};
const add = (product: Product, ...numbers: number[]) =>
  numbers.reduce((each, number) => done(addFill(each, fill(number), 2)), product);
const reprice = (product: Product, number: number, price: number) =>
  done(replaceFill(product, { ...fill(number), price }, 2));
const merged = (versions: ProductVersions, choices: Record<string, Side> = {}): Product => {
  const result = mergeProducts(versions, choices);
  if (result.status !== 'merged') throw new Error(result.status);
  expect(parseProduct(JSON.stringify(result.product)).status).toBe('editable');
  return result.product;
};
const listed = ({ fuel = [] }: Product) => fuel.map(({ id }) => Number(id)).sort((a, b) => a - b);
const totals = ({ fuelYears = [] }: Product) => ({
  count: fuelYears.reduce((sum, { count }) => sum + count, 0),
  price: fuelYears.reduce((sum, { price }) => sum + price, 0),
});
/** どちらの端末がまとめても、同じ結論になる */
const both = (versions: ProductVersions, check: (product: Product) => void) => {
  check(merged(versions));
  check(merged({ ...versions, mine: versions.theirs, theirs: versions.mine }));
};

describe('2 台の重なり', () => {
  const base: Product = { ...car, fuel: range(0, MAX_FILLS - 1).map(fill) };

  it('両方が同じ給油をまとめても、1 度だけ数える', () => {
    const [mine, theirs] = [add(base, 100, 101), add(base, 200)];
    both({ base, mine, theirs }, (product) => {
      expect(listed(product)).toEqual([...range(3, 29), 100, 101, 200]);
      expect(totals(product)).toEqual({ count: 3, price: 3003 });
      expect(product.fuelYears).toMatchObject([{ quantity: 30.3, from: 0, to: 200 }]);
      expect(product.fuelFolded?.map(({ id }) => Number(id)).sort()).toEqual([0, 1, 2]);
    });
  });

  it('片方が消し、それより新しいものをまとめた。もう片方が直していれば、並びに残り、合計は減らない', () => {
    const mine = foldFills(add(removeFill(base, careIdOf(5), 2), 100, 101), 28);
    const theirs = reprice(base, 5, 5);
    expect(totals(mine)).toEqual({ count: 3, price: 3003 });
    both({ base, mine, theirs }, (product) => {
      expect(product.fuel?.find(({ id }) => id === careIdOf(5))?.price).toBe(5);
      expect(listed(product)).toEqual([...range(3, 29), 100, 101]);
      expect(totals(product)).toEqual({ count: 3, price: 3003 });
    });
  });

  it('片方が直してからまとめ、もう片方も直した。並びから外れ、合計には 1 度だけ入る', () => {
    const mine = add(reprice(base, 0, 5), 100);
    const theirs = reprice(base, 0, 7);
    both({ base, mine, theirs }, (product) => {
      expect(listed(product)).toEqual([...range(1, 29), 100]);
      expect(totals(product)).toEqual({ count: 1, price: 5 });
    });
  });

  it('元が分からず、片方だけがまとめていた。並びと合計の両方には残らない', () => {
    const mine = add(base, 100);
    const key = `fuel:${careIdOf(100)}`;
    const result = mergeProducts({ base: null, mine, theirs: base });
    if (result.status !== 'conflicted') throw new Error(result.status);
    // 聞くのは、片方にしかない給油だけ。まとめたものは聞かない
    expect(result.conflicts.map((conflict) => conflict.key)).toEqual([key]);
    const product = merged({ base: null, mine, theirs: base }, { [key]: 'mine' });
    expect(listed(product)).toEqual([...range(1, 29), 100]);
    expect(totals(product)).toEqual({ count: 1, price: 1000 });
  });

  it('元が分からず、片方がまとめたものが、もう片方の並びにあれば、合計に足す', () => {
    // 古いほうの 2 つだけをまとめたものと、新しいほうの 3 つをまとめたもの
    const older = foldFills(base, 28);
    const newer: Product = {
      ...base,
      fuel: base.fuel?.filter(({ id }) => ![2, 3, 4].includes(Number(id))) ?? [],
      fuelYears: [{ year: 2026, count: 3, price: 3009, quantity: 30.3, from: 200, to: 400 }],
      fuelFolded: [2, 3, 4].map((number) => ({ id: careIdOf(number) })),
    };
    both({ base: null, mine: older, theirs: newer }, (product) => {
      expect(listed(product)).toEqual(range(5, 29));
      expect(totals(product)).toEqual({ count: 5, price: 5010 });
      expect(product.fuelYears).toMatchObject([{ from: 0, to: 400 }]);
    });
  });

  it('2 台が同じ給油を直してから、両方がまとめた。片方の値で、1 度だけ入る', () => {
    const mine = add(reprice(base, 0, 5), 100);
    const theirs = add(reprice(base, 0, 7), 200);
    const product = merged({ base, mine, theirs });
    // 直した値は、相手のもの。合わせると 30 を超えるので、次に古い給油も入る
    expect(totals(product)).toEqual({ count: 2, price: 7 + 1001 });
    expect(product.fuelFolded?.[0]).toEqual({
      ...{ id: careIdOf(0), year: 2026, price: 7, quantity: 10.1 },
    });
  });

  it('片方だけが直していれば、両方がまとめても、直した値で入る。年が変わっても', () => {
    const input = { ...fill(0), on: date('2025-12-31'), price: 5, quantity: 1 };
    const [mine, theirs] = [add(done(replaceFill(base, input, 2)), 100), add(base, 200)];
    both({ base, mine, theirs }, ({ fuelYears }) => {
      expect(fuelYears).toMatchObject([
        { year: 2025, count: 1, price: 5, quantity: 1 },
        { year: 2026, count: 1, price: 1001, quantity: 10.1 },
      ]);
    });
  });

  it('直していないほうを選んでも、直したことを残し、次に重なっても 1 度だけ数える', () => {
    const noted = done(replaceFill(base, { ...fill(0), note: 'メモ' }, 2));
    const theirs = reprice(base, 0, 7);
    const chosen = merged({ base, mine: noted, theirs }, { [`fuel:${careIdOf(0)}`]: 'mine' });
    // もう片方は、選ぶ前の値を受け取っていて、そこから直してまとめた
    const mine = add(reprice(theirs, 0, 9), 100);
    const product = merged({ base: theirs, mine, theirs: add(chosen, 200) });
    expect(totals(product)).toEqual({ count: 2, price: 1000 + 1001 });
  });

  it('直しを捨てた給油を、直した値から始めた端末がまとめても、1 度だけ数える', () => {
    const edited = reprice(base, 0, 7);
    const server = merged({ base, mine: add(base, 100), theirs: edited });
    expect(totals(server)).toEqual({ count: 1, price: 1000 });
    const mine = add(reprice(edited, 0, 9), 200);
    const product = merged({ base: edited, mine, theirs: server });
    expect(totals(product)).toEqual({ count: 2, price: 1000 + 1001 });
  });

  it('合計に、両方が違う知らない項目を持っていれば、作り直さずに更新を促す', () => {
    const later = (product: Product, value: number): Product => ({
      ...product,
      fuelYears: (product.fuelYears ?? []).map((each) => ({ ...each, later: value })),
    });
    const [mine, theirs] = [add(base, 100), add(base, 200)];
    const versions = { base, mine: later(mine, 1), theirs: later(theirs, 2) };
    expect(mergeProducts(versions)).toEqual({ status: 'update-required' });
    const kept = merged({ base, mine: later(mine, 1), theirs: base });
    expect(kept.fuelYears).toMatchObject([{ later: 1 }]);
  });

  it('壊れた大きな数が入っていても、読める記録のままにする', () => {
    const huge = { year: 2026, count: 1e308, price: 1e308, quantity: 1e308 };
    const broken: Product = { ...base, fuelYears: [huge] };
    both({ base: broken, mine: add(broken, 100), theirs: add(broken, 200) }, ({ fuelYears }) => {
      expect(fuelYears).toHaveLength(1);
    });
  });

  it('まとめた給油の ID は、新しいものから 30 個だけ残す', () => {
    const product = foldFills(add(base, ...range(100, 129)), 25);
    expect(product.fuelFolded).toHaveLength(MAX_FOLDED_FILLS);
    expect(totals(product).count).toBe(35);
    expect(product.fuelFolded?.[0]?.id).toBe(careIdOf(5));
  });
});

/** 種を固定した乱数 (mulberry32) */
function random(seed: number) {
  let state = seed;
  return (limit: number) => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value ^= value + Math.imul(value ^ (value >>> 7), 61 | value);
    return ((value ^ (value >>> 14)) >>> 0) % limit;
  };
}

const FIRST = 28;

/** 2 台で、足す・直す・消す・まとめるを重ね、合わせるたびの記録を返す */
function overlapped(seed: number, dateOf: (number: number) => CalendarDate) {
  const next = random(seed);
  let serial = FIRST;
  let price = 0;
  let bothEdited = 0;
  const removed = new Set<number>();
  /** 給油ごとの、これまでに入れた金額。どれも違う額 */
  const prices = new Map<number, Set<number>>();
  const make = (number: number) => {
    price += 1;
    prices.set(number, (prices.get(number) ?? new Set<number>()).add(price));
    return { id: careIdOf(number), on: dateOf(number), price, quantity: price / 100 };
  };
  let server: Product = { ...car, fuel: range(0, FIRST - 1).map(make) };
  const snapshots: Product[] = [];
  const devices = [0, 1].map(() => ({ base: server, mine: server, added: new Set<number>() }));
  const sent = new Set(range(0, FIRST - 1));
  for (let step = 0; step < 40; step += 1) {
    const device = devices[next(2)];
    if (!device) continue;
    const { base, mine } = device;
    const oldest = listed(mine)[next(4)] ?? 0;
    const action = next(9);
    if (action < 3) {
      device.mine = done(addFill(mine, make(serial), 2));
      device.added.add(serial);
      serial += 1;
    } else if (action < 5) {
      device.mine = done(replaceFill(mine, make(oldest), 2));
    } else if (action === 5 && next(3) === 0) {
      removed.add(oldest);
      device.mine = removeFill(mine, careIdOf(oldest), 2);
    } else if (action === 6 && next(4) === 0) {
      device.mine = foldFills(mine, Math.max(10, listed(mine).length - 5));
    } else if (action > 6) {
      const editedIn = ({ fuelFolded = [] }: Product) =>
        fuelFolded.flatMap(({ id, year }) => (year === undefined ? [] : [id]));
      const known = [...editedIn(base), ...(base.fuelFolded ?? []).map(({ id }) => id)];
      const theirs = editedIn(server);
      if (editedIn(mine).some((id) => theirs.includes(id) && !known.includes(id))) bothEdited += 1;
      const versions = { base, mine, theirs: server };
      const result = mergeProducts(versions);
      const choices: Record<string, Side> = {};
      if (result.status === 'conflicted') {
        for (const { key } of result.conflicts) choices[key] = next(2) ? 'mine' : 'theirs';
      }
      server = merged(versions, choices);
      for (const number of device.added) sent.add(number);
      device.added.clear();
      device.base = device.mine = server;
      snapshots.push(server);
      // 消していないものは、並びか合計の、どちらか一方にだけある
      const at = `seed ${String(seed)} step ${String(step)}`;
      const kept = listed(server);
      expect(kept.length, at).toBeLessThanOrEqual(MAX_FILLS);
      expect(sealedBytes(server), at).toBeLessThanOrEqual(MAX_LIVE_RECORD_BYTES);
      const present = [...sent].filter((number) => !removed.has(number)).length;
      const all = kept.length + totals(server).count;
      expect(all, at).toBeGreaterThanOrEqual(present);
      expect(all, at).toBeLessThanOrEqual(sent.size);
    }
  }
  return { snapshots, prices, removed, bothEdited };
}

describe('足す・直す・消す・まとめるを、2 台で重ねる', () => {
  const SEEDS = 400;
  // 1 年に 1 回ずつにすると、どの給油が何度数えられたかが、年ごとの合計から分かる
  const yearly = (number: number) => date(`${String(2000 + number)}-01-01`);

  it('どの給油も、ちょうど 1 度ずつ、入れたことのある値で数える', { timeout: 60_000 }, () => {
    let folded = 0;
    let bothEdited = 0;
    for (let seed = 1; seed <= SEEDS; seed += 1) {
      const run = overlapped(seed, yearly);
      bothEdited += run.bothEdited;
      for (const product of run.snapshots) {
        const at = `seed ${String(seed)}`;
        const kept = listed(product);
        const counted = new Set<number>();
        for (const { year, count, price, quantity } of product.fuelYears ?? []) {
          const number = year - 2000;
          expect(count, `${at} ${String(number)}`).toBe(1);
          expect(kept, `${at} ${String(number)}`).not.toContain(number);
          expect(run.prices.get(number)?.has(price), `${at} ${String(number)}`).toBe(true);
          expect(quantity, `${at} ${String(number)}`).toBe(price / 100);
          counted.add(number);
        }
        folded += counted.size;
        for (const number of range(0, FIRST - 1)) {
          if (run.removed.has(number)) continue;
          expect(kept.includes(number) || counted.has(number), `${at} ${String(number)}`).toBe(
            true,
          );
        }
      }
    }
    expect(folded).toBeGreaterThan(1000);
    expect(bothEdited).toBeGreaterThan(20);
  });

  it('同じ年にまとめても、合計は、1 つずつ分けたときと同じ', { timeout: 60_000 }, () => {
    const daily = (number: number) => addDays(start, number);
    for (let seed = 1; seed <= SEEDS; seed += 1) {
      const [apart, together] = [overlapped(seed, yearly), overlapped(seed, daily)];
      expect(together.snapshots.map(totals), `seed ${String(seed)}`).toEqual(
        apart.snapshots.map(totals),
      );
      expect(together.snapshots.map(listed)).toEqual(apart.snapshots.map(listed));
    }
  });
});
