// 給油を壊しにいくテスト。壊れた値・3 台の重なり・1 つ前の画面・燃費の端の条件。値は架空のもの
import { describe, expect, it } from 'vitest';
import { parseProduct as parsePrevious } from './before-care.fixture.ts';
import { addDays } from './calendar-date.ts';
import { addFill, fuelEconomy, fuelIntervals, removeFill, replaceFill } from './fuel.ts';
import { foldFills } from './fuel-fold.ts';
import { mergeProducts, type ProductVersions, type Side } from './merge.ts';
import { type Fill, MAX_FILLS, parseProduct, type Product } from './product.ts';
import { careIdOf, date } from './test-support.ts';

const car: Product = {
  ...{ format: 1, kind: 'car', name: '架空の車', warranties: [], documents: [], editedAt: 1 },
};
const fill = (number: number): Fill => ({
  ...{ id: careIdOf(number), on: date(`${String(2000 + number)}-01-01`) },
  ...{ price: 1000 + number, quantity: 10.1, odometer: 100 * number },
});
const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, index) => from + index);
const done = (result: Product | string): Product => {
  if (typeof result === 'string') throw new Error(result);
  return result;
};
/** 読める記録で、JSON に null が入っていないこと */
const readable = (product: Product): Product => {
  const json = JSON.stringify(product);
  expect(json).not.toContain('null');
  expect(parseProduct(json).status).toBe('editable');
  return product;
};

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

/**
 * 3 台か 4 台で、足す・直す・消す・まとめる・重ねる。まとめた数は 30 以下に抑える
 * (それより多いと、守れないことに当たる)
 * @param unknownBase 重ねるときに、ときどき元を分からなくする
 */
function overlapped(seed: number, unknownBase: boolean) {
  const next = random(seed);
  const FIRST = 24;
  let serial = FIRST;
  const removed = new Set<number>();
  let server: Product = { ...car, fuel: range(0, FIRST - 1).map(fill) };
  const count = 3 + (seed % 2);
  const devices = Array.from({ length: count }, () => ({ base: server, mine: server }));
  const snapshots: Product[] = [];
  const sent = new Set(range(0, FIRST - 1));
  const unsent = new Map(devices.map((device) => [device, [] as number[]]));
  const sync = (device: (typeof devices)[number]) => {
    const versions: ProductVersions = {
      base: unknownBase && next(3) === 0 ? null : device.base,
      mine: device.mine,
      theirs: server,
    };
    const result = mergeProducts(versions);
    const choices: Record<string, Side> = {};
    if (result.status === 'conflicted') {
      for (const { key } of result.conflicts) choices[key] = next(2) ? 'mine' : 'theirs';
    }
    const merged = mergeProducts(versions, choices);
    if (merged.status !== 'merged') throw new Error(merged.status);
    server = readable(merged.product);
    device.base = device.mine = server;
    for (const number of unsent.get(device) ?? []) sent.add(number);
    unsent.set(device, []);
    snapshots.push(server);
  };
  for (let step = 0; step < 60; step += 1) {
    const device = devices[next(count)];
    if (!device) continue;
    const listed = (device.mine.fuel ?? []).map(({ id }) => Number(id));
    const target = listed[next(5)];
    const action = next(10);
    if (action < 2 && serial < FIRST + 14) {
      device.mine = done(addFill(device.mine, fill(serial), 2));
      unsent.get(device)?.push(serial);
      serial += 1;
    } else if (action < 4 && target !== undefined) {
      const price = 5000 + step;
      device.mine = done(replaceFill(device.mine, { ...fill(target), price }, 2));
    } else if (action === 4 && next(2) === 0 && target !== undefined) {
      removed.add(target);
      device.mine = removeFill(device.mine, careIdOf(target), 2);
    } else if (action === 5 && next(3) === 0) {
      device.mine = foldFills(device.mine, Math.max(12, listed.length - 4));
    } else if (action > 5) {
      sync(device);
    }
  }
  for (const device of devices) sync(device);
  return { snapshots, removed, sent, last: server };
}

const placesOf = ({ fuel = [], fuelYears = [] }: Product) => {
  const places = new Map<number, number>();
  const add = (number: number, times: number) =>
    places.set(number, (places.get(number) ?? 0) + times);
  for (const { id } of fuel) add(Number(id), 1);
  for (const { year, count } of fuelYears) add(year - 2000, count);
  return places;
};

describe('3 台か 4 台の重なり', () => {
  it(
    'どの給油も、並びと合計で、2 度数えない。消していないものは欠けない',
    { timeout: 60_000 },
    () => {
      for (let seed = 1; seed <= 600; seed += 1) {
        const { snapshots, removed, sent, last } = overlapped(seed, false);
        for (const snapshot of snapshots) {
          for (const [number, times] of placesOf(snapshot)) {
            expect(times, `seed ${String(seed)} 給油 ${String(number)}`).toBe(1);
          }
        }
        const places = placesOf(last);
        for (const number of sent) {
          if (removed.has(number)) continue;
          expect(places.get(number), `seed ${String(seed)} 給油 ${String(number)}`).toBe(1);
        }
      }
    },
  );

  it('元が分からない重なりが混ざっても、2 度数えない', { timeout: 60_000 }, () => {
    for (let seed = 1; seed <= 600; seed += 1) {
      for (const snapshot of overlapped(seed, true).snapshots) {
        for (const [number, times] of placesOf(snapshot)) {
          expect(times, `seed ${String(seed)} 給油 ${String(number)}`).toBe(1);
        }
      }
    }
  });
});

describe('まとめた ID の残し方', () => {
  // 元の時点で、ID は 30 個まで埋まっている。並びは 100 から 129
  const base: Product = {
    ...car,
    fuel: range(100, 129).map(fill),
    fuelYears: [{ year: 2000, count: 30, price: 30_000, quantity: 303 }],
    fuelFolded: range(1, 30).map((number) => ({ id: careIdOf(number) })),
  };

  it('重ねた後も、元より後にまとめた ID は、30 個に収まる限り残る', () => {
    // 片方は大きさのために 20 個をまとめ、もう片方は 1 個だけまとめた
    const many = foldFills(base, 10);
    const one = foldFills(base, 29);
    const result = mergeProducts({ base, mine: one, theirs: many });
    if (result.status !== 'merged') throw new Error(result.status);
    const kept = new Set(result.product.fuelFolded?.map(({ id }) => Number(id)));
    expect(range(100, 119).filter((number) => !kept.has(number))).toEqual([]);
  });

  it('その後に、まとめる前の端末が重なっても、2 度数えない', () => {
    const merged = mergeProducts({ base, mine: foldFills(base, 29), theirs: foldFills(base, 10) });
    if (merged.status !== 'merged') throw new Error(merged.status);
    // 3 台目は、元の時点から、1 個だけまとめた
    const third = mergeProducts({ base, mine: foldFills(base, 29), theirs: merged.product });
    if (third.status !== 'merged') throw new Error(third.status);
    const count = (third.product.fuelYears ?? []).reduce((sum, each) => sum + each.count, 0);
    expect(count + (third.product.fuel?.length ?? 0)).toBe(60);
  });
});

describe('合計の、知らない項目', () => {
  it('両方が同じ値に直していれば、元の古い値に戻さない', () => {
    const version = (count: number, value: number, id: number): Product => ({
      ...car,
      fuelYears: [{ year: 2001, count, price: count, quantity: count, ...{ later: value } }],
      fuelFolded: [{ id: careIdOf(id) }],
    });
    const result = mergeProducts({
      base: version(1, 1, 1),
      mine: version(2, 2, 2),
      theirs: version(3, 2, 3),
    });
    if (result.status !== 'merged') throw new Error(result.status);
    expect(result.product.fuelYears?.[0]).toMatchObject({ count: 4, later: 2 });
  });
});

describe('壊れた値', () => {
  const huge = 1e308;
  const broken: Product = {
    ...car,
    fuel: range(0, MAX_FILLS - 1).map((number) => ({
      ...fill(number),
      ...{ price: number % 2 ? -5 : huge, quantity: number % 2 ? -huge : huge, odometer: huge },
    })),
    fuelYears: [
      { year: 2000.5, count: -3, price: -huge, quantity: huge, from: -huge, to: huge },
      { year: -1, count: huge, price: huge, quantity: -1 },
    ],
  };

  it('まとめて、重ねても、null の入らない読める記録のまま', () => {
    readable(broken);
    const mine = readable(foldFills(broken, 10));
    const theirs = readable(done(addFill(broken, fill(200), 2)));
    for (const base of [broken, null]) {
      const result = mergeProducts({ base, mine, theirs });
      if (result.status === 'update-required') throw new Error(result.status);
      if (result.status === 'merged') readable(result.product);
    }
    const result = mergeProducts({ base: broken, mine, theirs });
    expect(result.status).toBe('merged');
  });

  it('範囲を外れた値と、空の並びと合計でも、燃費を求められる', () => {
    expect(fuelIntervals(broken, date('2999-12-31'))).toEqual([]);
    const empty: Product = { ...car, fuel: [], fuelYears: [], fuelFolded: [] };
    readable(foldFills(empty, 10));
    expect(fuelEconomy(fuelIntervals(empty, date('2026-12-28')))).toBeUndefined();
  });
});

describe('まとめても収まらないとき', () => {
  it('重ねた結果が大きすぎても、給油はまとめない', () => {
    const base: Product = { ...car, fuel: range(0, MAX_FILLS - 1).map(fill) };
    const theirs: Product = { ...base, note: 'あ'.repeat(11_000), editedAt: 2 };
    const result = mergeProducts({ base, mine: done(addFill(base, fill(40), 3)), theirs });
    if (result.status !== 'merged') throw new Error(result.status);
    // 数の上限を超える 1 つだけがまとまる
    expect(result.product.fuel).toHaveLength(MAX_FILLS);
  });
});

describe('燃費の端の条件', () => {
  it('0.001 L より少ない量は、断り、入っていても燃費を無限大にしない', () => {
    const tiny = { ...fill(2), quantity: 0.0004 };
    expect(addFill(car, tiny, 2)).toBe('invalid');
    const filled = { ...car, fuel: [fill(1), { ...tiny, on: addDays(fill(1).on, 1) }] };
    expect(fuelIntervals(filled, date('2026-12-28'))).toEqual([]);
  });

  const at = (number: number, on: string, rest: Partial<Fill>): Fill => ({
    ...{ id: careIdOf(number), on: date(on) },
    ...rest,
  });
  const intervalsOf = (...fuel: Fill[]) =>
    fuelIntervals({ ...car, fuel }, date('2028-12-31')).map(({ distance, quantity }) => [
      distance,
      quantity,
    ]);

  it('うるう日と年をまたぐ区間', () => {
    expect(
      intervalsOf(
        at(1, '2027-12-31', { odometer: 100, quantity: 30 }),
        at(2, '2028-02-29', { odometer: 700, quantity: 40 }),
        at(3, '2028-03-01', { odometer: 800, quantity: 5 }),
      ),
    ).toEqual([
      [600, 40],
      [100, 5],
    ]);
  });

  it('同じ日の 3 回は、間の満タンでない分を足す', () => {
    expect(
      intervalsOf(
        at(3, '2026-10-01', { odometer: 1400, quantity: 20 }),
        at(2, '2026-10-01', { odometer: 1200, quantity: 10, partial: true }),
        at(1, '2026-10-01', { odometer: 1000, quantity: 30 }),
      ),
    ).toEqual([[400, 30]]);
  });

  it('戻った走行距離の給油が終わりにある区間は、出さない', () => {
    expect(
      intervalsOf(
        at(1, '2026-10-01', { odometer: 1000, quantity: 30 }),
        at(2, '2026-11-01', { odometer: 1600, quantity: 40 }),
        at(3, '2026-12-01', { odometer: 900, quantity: 40 }),
      ),
    ).toEqual([[600, 40]]);
  });

  it('けたを打ち間違えた走行距離の給油が終わりにある区間は、出さない', () => {
    expect(
      intervalsOf(
        at(1, '2026-10-01', { odometer: 1000, quantity: 30 }),
        at(2, '2026-11-01', { odometer: 1600, quantity: 40 }),
        at(3, '2026-11-02', { odometer: 90_000, quantity: 40 }),
        at(4, '2026-12-01', { odometer: 2200, quantity: 40 }),
      ),
    ).toEqual([[600, 40]]);
  });
});

describe('1 つ前の画面', () => {
  it('給油の、範囲を外れた値・知らない項目・多すぎる並びも、直した後に残る', () => {
    const stuffed = {
      ...car,
      fuel: Array.from({ length: 80 }, (_, index) => ({
        ...{ id: careIdOf(index), on: '2026-10-01', price: -1, quantity: 1e300, odometer: -0.5 },
        ...{ shop: '長'.repeat(200), later: { deep: [index] } },
      })),
      fuelYears: Array.from({ length: 60 }, (_, index) => ({
        ...{ year: 1990 + index + 0.5, count: -1, price: 1e300, quantity: -1, later: 'x' },
      })),
      fuelFolded: Array.from({ length: 90 }, (_, index) => ({
        ...{ id: careIdOf(500 + index), year: -1, later: true },
      })),
    };
    const read = parsePrevious(JSON.stringify(stuffed));
    if (read.status !== 'editable') throw new Error(read.status);
    const edited = { ...read.product, name: '新しい名前', editedAt: 2000 };
    expect(parseProduct(JSON.stringify(edited))).toEqual({
      status: 'editable',
      product: { ...stuffed, name: '新しい名前', editedAt: 2000 },
    });
  });

  it('前の画面が名前を直した版と、いまの画面の給油が、どちらも残る', () => {
    const base = done(addFill(car, fill(1), 2));
    const theirs: Product = { ...base, name: '相手が直した', editedAt: 3 };
    const mine = done(addFill(base, { ...fill(2), on: addDays(fill(1).on, 1) }, 4));
    const result = mergeProducts({ base, mine, theirs });
    expect(result).toMatchObject({
      status: 'merged',
      product: { name: '相手が直した', fuel: mine.fuel },
    });
  });
});
