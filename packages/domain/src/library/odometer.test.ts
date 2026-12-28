// つじつまの合う走行距離の並び (docs/care.md の「距離」)。前の、すべての組を比べる計算と、同じ結果になること
import { describe, expect, it, vi } from 'vitest';
import { addDays, daysBetween } from './calendar-date.ts';
import { shownCare } from './care.ts';
import { type OdometerReading, steadyReadings } from './odometer.ts';
import type { Product } from './product.ts';
import { careIdOf, date, product as plain, without } from './test-support.ts';

const TODAY = date('2026-12-28');

const carWith = (readings: readonly OdometerReading[], fields: Partial<Product> = {}): Product => ({
  ...without(plain, 'purchasedOn'),
  ...{ kind: 'car', warranties: [], documents: [] },
  fuel: readings.map((reading, index) => ({ id: careIdOf(index), ...reading })),
  ...fields,
});

/** 前の計算。古い順のすべての組を比べる */
function slowly(readings: readonly OdometerReading[]): readonly OdometerReading[] {
  const sorted = [...readings]
    .filter(({ on }) => on <= TODAY)
    .sort((a, b) => (a.on < b.on ? -1 : a.on > b.on ? 1 : a.odometer - b.odometer));
  const follows = (from: OdometerReading, to: OdometerReading) => {
    const distance = to.odometer - from.odometer;
    return distance >= 0 && distance <= 1000 + 500 * daysBetween(from.on, to.on);
  };
  const chains: { readonly length: number; readonly previous: number }[] = [];
  let last = -1;
  for (const [index, reading] of sorted.entries()) {
    let best = { length: 1, previous: -1 };
    for (const [before, chain] of chains.entries()) {
      const from = sorted[before];
      if (from && chain.length >= best.length && follows(from, reading)) {
        best = { length: chain.length + 1, previous: before };
      }
    }
    chains.push(best);
    if (best.length >= (chains[last]?.length ?? 0)) last = index;
  }
  const steady: OdometerReading[] = [];
  for (let index = last; index >= 0; index = chains[index]?.previous ?? -1) {
    const reading = sorted[index];
    if (reading) steady.unshift(reading);
  }
  return steady;
}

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

describe('steadyReadings', () => {
  it('どの並びでも、すべての組を比べるのと同じものを選ぶ', () => {
    for (let seed = 1; seed <= 4000; seed += 1) {
      const next = random(seed);
      // 同じ日・同じ距離・境目ちょうどが、よく出るようにする
      const [days, step] = [[3, 10, 60, 600][next(4)] ?? 3, [1, 250, 500][next(3)] ?? 1];
      const isDriven = next(2) === 0;
      const readings = Array.from({ length: next(40) }, () => {
        const ago = next(days) - 1;
        const noise = next(isDriven ? 8 : 60) * step;
        const odometer = isDriven && next(5) > 0 ? (days - ago) * 100 + noise : noise;
        return { on: addDays(TODAY, -ago), odometer };
      });
      expect(steadyReadings(carWith(readings), TODAY), `seed ${String(seed)}`).toEqual(
        slowly(readings),
      );
    }
  });

  /** 日付を読んだ回数。時間で測ると、ほかの負荷で揺れるため */
  function parsedIn(run: () => unknown): number {
    const parse = vi.spyOn(Date, 'parse');
    try {
      run();
      return parse.mock.calls.length;
    } finally {
      parse.mockRestore();
    }
  }
  const driven = (count: number): OdometerReading[] =>
    Array.from({ length: count }, (_, index) => ({
      on: addDays(TODAY, -index),
      odometer: 100_000 - index * 30,
    }));

  it('記録が増えても、日付を読むのは、記録の数に比例した回数だけ', () => {
    const car = carWith(driven(2000));
    expect(parsedIn(() => steadyReadings(car, TODAY))).toBeLessThanOrEqual(2 * 2000);
  });

  it('やることが増えても、走り方は 1 度だけ求める', () => {
    const tasks = Array.from({ length: 12 }, (_, index) => ({
      ...{ id: careIdOf(100 + index), name: `架空 ${String(index)}`, distance: 5000 },
    }));
    const careLog = tasks.map(({ id }, index) => ({
      ...{ id: careIdOf(200 + index), taskId: id, on: addDays(TODAY, -40), odometer: 98_800 },
    }));
    const car = carWith(driven(60), { care: tasks, careLog });
    expect(parsedIn(() => shownCare(car, TODAY))).toBeLessThanOrEqual(2 * 72 + 12 * 12);
  });
});
