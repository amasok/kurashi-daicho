// 消耗品の買った記録を壊しにいく。上限の近くで複数の端末が重ねて書く乱数と、目安の境目と極端な値。
// 値は架空のもの
import { describe, expect, it } from 'vitest';
import { editedByAgent, uncheckedItems } from './agent-mark.ts';
import { addDays, type CalendarDate, parseCalendarDate } from './calendar-date.ts';
import { mergeProducts, type Side } from './merge.ts';
import { MAX_PURCHASES, parseProduct, type Product, type Purchase } from './product.ts';
import {
  addPurchase,
  priceRise,
  removePurchase,
  replacePurchase,
  supplyOutlook,
  supplySpending,
  unitPriceOf,
} from './purchases.ts';
import { date, id, supply, without } from './test-support.ts';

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

const START = date('2026-01-01');
const json = (value: unknown) => JSON.stringify(value);
const listOf = (product: Product): readonly Purchase[] => product.purchases ?? [];
const idsOf = (product: Product) =>
  listOf(product)
    .map((each) => each.id)
    .sort();
const byId = (product: Product) => new Map(listOf(product).map((each) => [each.id, each]));
const isBefore = (a: Purchase, b: Purchase) => a.on < b.on || (a.on === b.on && a.id < b.id);
const oldestIn = (product: Product) =>
  [...listOf(product)].sort((a, b) => (isBefore(a, b) ? -1 : 1))[0];
const marksOf = (product: Product) =>
  uncheckedItems(product)
    .filter((key) => key.startsWith('purchase:'))
    .map((key) => key.slice('purchase:'.length));

describe('上限の近くで、複数の端末とエージェントが足す・直す・消す・後から送る', () => {
  it.each([
    ['日付がばらばら', 400],
    ['同じ日ばかり', 3],
  ])(
    '%s: 新しい記録が消えず、外したものが生き返らず、印が残り続けない',
    (_, spread) => {
      const problems: string[] = [];
      const seen = { dropped: 0, merged: 0, agentRemoved: 0 };
      for (let seed = 1; seed <= 250 && problems.length < 5; seed += 1) {
        const next = random(seed);
        let serial = 0;
        let time = 1000;
        /** ID の大小と、足した順が揃わないようにする */
        const newId = () => id((++serial % 97) * 100_000 + serial);
        const newDay = () => addDays(START, next(spread));
        const agentRemoved = new Set<string>();
        let server: Product = {
          ...supply,
          purchases: Array.from({ length: 97 + next(4) }, () => ({
            id: newId(),
            on: newDay(),
            price: 100,
            quantity: 1,
            unit: '本',
          })),
        };
        const devices = [0, 1, 2].map(() => ({ base: server, mine: server }));
        const write = (product: Product): Product => {
          const operation = next(5);
          const list = listOf(product);
          const target = list[next(list.length || 1)];
          const added = { id: newId(), on: newDay(), price: 200, quantity: 2, unit: '本' };
          if (operation <= 1 || !target) {
            const result = addPurchase(product, added, ++time);
            return typeof result === 'string' ? product : result;
          }
          if (operation === 2) return removePurchase(product, target.id, ++time);
          // いちばん古いものを直すことを多めにする。外れたものが戻ってこないかを見る
          const found = next(2) ? (oldestIn(product) ?? target) : target;
          const result = replacePurchase(
            product,
            { ...found, on: next(3) ? found.on : newDay(), note: `直し ${String(++time)}` },
            time,
          );
          return typeof result === 'string' ? product : result;
        };
        for (let step = 0; step < 30; step += 1) {
          const at = `seed ${String(seed)} step ${String(step)}`;
          const device = devices[next(devices.length)];
          if (!device) continue;
          const action = next(5);
          if (action === 0) {
            const after = write(server);
            if (after === server) continue;
            const written = editedByAgent(server, after, 'お手伝い', ++time);
            const left = byId(after);
            const gone = listOf(server).filter((each) => !left.has(each.id));
            // 足さずに消しただけなら、本当に消したもの。印が残る
            if (listOf(after).length < listOf(server).length) {
              for (const { id: removed } of gone) {
                agentRemoved.add(removed);
                seen.agentRemoved += 1;
                if (!marksOf(written).includes(removed))
                  problems.push(`${at}: 消した印がない ${removed}`);
              }
            } else {
              for (const { id: removed } of gone) {
                if (marksOf(written).includes(removed)) problems.push(`${at}: 外れた印 ${removed}`);
              }
            }
            server = written;
            continue;
          }
          if (action <= 2) {
            device.mine = write(device.mine);
            continue;
          }
          const versions = { base: device.base, mine: device.mine, theirs: server };
          const reverse = { base: device.base, mine: server, theirs: device.mine };
          let result = mergeProducts(versions);
          const choices: Record<string, Side> = {};
          const swapped: Record<string, Side> = {};
          if (result.status === 'conflicted') {
            for (const { key } of result.conflicts) {
              const side = next(2) ? 'mine' : 'theirs';
              choices[key] = side;
              swapped[key] = side === 'mine' ? 'theirs' : 'mine';
            }
            result = mergeProducts(versions, choices);
          }
          const other = mergeProducts(reverse, swapped);
          if (result.status !== 'merged' || other.status !== 'merged') {
            problems.push(`${at}: ${result.status} ${other.status}`);
            break;
          }
          const merged = result.product;
          seen.merged += 1;
          if (json(idsOf(merged)) !== json(idsOf(other.product))) {
            problems.push(`${at}: 入れ替えると残るものが違う`);
          }
          if (parseProduct(json(merged)).status !== 'editable') problems.push(`${at}: 読めない`);
          if (listOf(merged).length > MAX_PURCHASES) problems.push(`${at}: 100 を超えた`);

          const [base, mine, theirs] = [device.base, device.mine, server].map(byId);
          const now = byId(merged);
          const oldest = oldestIn(merged);
          for (const found of new Set([...(mine?.keys() ?? []), ...(theirs?.keys() ?? [])])) {
            const [b, m, t] = [base?.get(found), mine?.get(found), theirs?.get(found)];
            const kept = m && t ? true : !b || json(m ?? t) !== json(b);
            const chosen = choices[`purchase:${found}`];
            // 選んでいなければ、直したほうの値が残る。日付を古く直したら、上限で外れることがある
            const changed = m && json(m) !== json(b) ? m : (t ?? m);
            const value = chosen ? (chosen === 'mine' ? m : t) : changed;
            if (now.has(found)) {
              if (!kept) problems.push(`${at}: 外したものが生き返った ${found}`);
              continue;
            }
            if (!kept || !value) continue;
            seen.dropped += 1;
            const isOld =
              listOf(merged).length === MAX_PURCHASES && oldest && value.on <= oldest.on;
            if (!isOld) problems.push(`${at}: 新しい記録が消えた ${found} ${value.on}`);
          }
          for (const found of now.keys()) {
            if (!mine?.has(found) && !theirs?.has(found)) problems.push(`${at}: 湧いた ${found}`);
          }
          for (const marked of marksOf(merged)) {
            if (!now.has(marked) && !agentRemoved.has(marked)) {
              problems.push(`${at}: 消していない ID の印が残る ${marked}`);
            }
          }
          server = merged;
          device.base = device.mine = merged;
        }
      }
      expect(problems).toEqual([]);
      for (const count of Object.values(seen)) expect(count).toBeGreaterThan(20);
    },
    120_000,
  );

  it('エージェントが上限まで入った記録に何百回足しても、印は 100 を超えず、記録に入る', () => {
    let product: Product = { ...without(supply, 'purchases') };
    for (let step = 0; step < 400; step += 1) {
      const result = addPurchase(
        product,
        { id: id(5000 + step), on: addDays(START, step), price: 100 },
        step,
      );
      if (typeof result === 'string') throw new Error(`${String(step)}: ${result}`);
      product = editedByAgent(product, result, 'お手伝い', step);
    }
    expect(listOf(product)).toHaveLength(MAX_PURCHASES);
    expect(marksOf(product).sort()).toEqual(idsOf(product));
  });
});

it.each([
  ['ID の順', [1, 2]],
  ['並びが逆', [2, 1]],
])('上限で、いちばん古い日と同じ日は足せて、ID が小さいものが外れる (%s)', (_, firsts) => {
  const full: Product = {
    ...supply,
    purchases: [
      ...firsts.map((number) => ({ id: id(number), on: START })),
      ...Array.from({ length: MAX_PURCHASES - 2 }, (_, day) => ({
        id: id(100 + day),
        on: addDays(START, day + 1),
      })),
    ],
  };
  const result = addPurchase(full, { id: id(3), on: START, price: 1 }, 2000);
  if (typeof result === 'string') throw new Error(result);
  expect(listOf(result)).toHaveLength(MAX_PURCHASES);
  expect(idsOf(result)).toContain(id(2));
  expect(idsOf(result)).toContain(id(3));
  expect(idsOf(result)).not.toContain(id(1));
  const early = { id: id(3), on: addDays(START, -1), price: 1 };
  expect(addPurchase(full, early, 2000)).toBe('too-old');
});

const TODAY = date('2026-12-28');
const supplyWith = (purchases: readonly Partial<Purchase>[]): Product => ({
  ...supply,
  purchases: purchases.map((each, index) => ({
    id: id(9000 + index),
    on: TODAY,
    price: 1000,
    ...each,
  })),
});
/** 間隔 `gap` 日で 2 回買い、最後が `ago` 日前 */
const spaced = (gap: number, ago: number) =>
  supplyWith([
    { on: addDays(TODAY, -ago - gap), quantity: 1 },
    { on: addDays(TODAY, -ago), quantity: 1 },
  ]);
const statusOf = (product: Product) => supplyOutlook(product, TODAY)?.status;

describe('目安の境目', () => {
  it.each([
    [35, 7],
    [34, 6],
    [30, 6],
    [100, 7],
    [10, 2],
    [5, 1],
    [4, 0],
    [1, 0],
  ])('見込み %i 日は、%i 日前から「そろそろ」', (expected, lead) => {
    expect(statusOf(spaced(expected, expected - lead))).toBe('soon');
    if (expected - lead - 1 >= 0) {
      expect(statusOf(spaced(expected, expected - lead - 1))).toBe('later');
    }
    expect(statusOf(spaced(expected, expected * 2 - 1))).toBe('soon');
    expect(statusOf(spaced(expected, expected * 2))).toBe('lapsed');
  });

  it('0 回・1 回・同じ日に 2 回・先の日付は、足りない数を返す', () => {
    const tomorrow = addDays(TODAY, 1);
    const needed = (purchases: Partial<Purchase>[]) => supplyOutlook(supplyWith(purchases), TODAY);
    expect(needed([])).toEqual({ status: 'too-few', needed: 2 });
    expect(needed([{ on: START }])).toEqual({ status: 'too-few', needed: 1 });
    expect(needed([{ on: START }, { on: START }])).toEqual({ status: 'too-few', needed: 1 });
    expect(needed([{ on: tomorrow }, { on: tomorrow }])).toEqual({ status: 'too-few', needed: 2 });
    expect(needed([{ on: START }, { on: tomorrow }])).toEqual({ status: 'too-few', needed: 1 });
  });

  it('月末とうるう日をまたいでも、暦にある日になる', () => {
    const leap = supplyWith([
      { on: date('2028-01-31'), quantity: 1 },
      { on: date('2028-02-29'), quantity: 1 },
    ]);
    expect(supplyOutlook(leap, date('2028-03-01'))).toMatchObject({
      expectedDays: 29,
      dueOn: '2028-03-29',
    });
    const year = supplyWith([
      { on: date('2027-11-30'), quantity: 1 },
      { on: date('2027-12-31'), quantity: 1 },
    ]);
    expect(supplyOutlook(year, date('2028-01-01'))).toMatchObject({ dueOn: '2028-01-31' });
  });

  it('まとめ買いは、量の分だけ先になり、外れ値 1 つでは動かない', () => {
    const days = [0, 30, 60, 90, 120, 320, 350];
    const purchases = days.map((day) => ({ on: addDays(START, day), quantity: 1.5 }));
    const bulk = [...purchases, { on: addDays(START, 380), quantity: 4.5 }];
    const today = addDays(START, 380);
    expect(supplyOutlook(supplyWith(purchases), today)).toMatchObject({ expectedDays: 30 });
    expect(supplyOutlook(supplyWith(bulk), today)).toMatchObject({ expectedDays: 90 });
  });

  it.each([
    [0.3, 100, 115],
    [0.001, 7, 8.05],
    [1.1, 2000, 2300],
    [999_999, 100, 115],
  ])('単価がちょうど 15%% (量 %f) の境目', (quantity, price, raised) => {
    const at = (day: number, amount: number) => ({
      on: addDays(START, day),
      quantity,
      unit: 'kg',
      price: Math.floor(amount),
    });
    const scale = Number.isInteger(raised) ? 1 : 100;
    const rose = (amount: number) =>
      priceRise(
        supplyWith([at(0, price * scale), at(1, price * scale), at(2, amount * scale)]),
        TODAY,
      );
    expect(rose(raised)).toBeDefined();
    expect(rose(raised - 1 / scale)).toBeUndefined();
  });

  it('値上がりは、単位を替えた直後と、前が 0 円のときは出さない', () => {
    const changed = supplyWith([
      { on: date('2026-01-01'), quantity: 1, unit: 'kg' },
      { on: date('2026-02-01'), quantity: 1, unit: 'kg' },
      { on: date('2026-03-01'), quantity: 1, unit: '本', price: 9999 },
    ]);
    expect(priceRise(changed, TODAY)).toBeUndefined();
    const free = supplyWith([{ price: 0 }, { price: 0 }, { price: 500 }]);
    expect(priceRise(free, TODAY)).toBeUndefined();
  });

  it('どんな値が入っていても、NaN・Infinity・0 日以下・暦にない日を出さない', () => {
    const numbers = [
      ...[undefined, 0, -1, -0, 0.000_9, 0.001, 0.3, 1, 1.5, 999_999, 1_000_000],
      ...[999_999_999, 1e12, 1e300, 5e-324, -1e300],
    ];
    const units = [undefined, 'kg', 'KG', 'ｋｇ', '本', '-', '　', '\ud800'];
    const dates = [
      '1900-01-01',
      '2024-02-29',
      '2026-01-31',
      '2026-02-28',
      '2026-12-27',
      '2026-12-28',
      '2026-12-29',
      '2999-12-31',
    ].map(date);
    const next = random(7);
    const pick = <T>(values: readonly T[]) => values[next(values.length)] as T;
    const calendar = (value: CalendarDate) => parseCalendarDate(value) !== undefined;
    let shown = 0;
    let rises = 0;
    for (let round = 0; round < 20_000; round += 1) {
      const product = supplyWith(
        Array.from({ length: next(9) }, () => {
          const purchase: Record<string, unknown> = {
            on: next(2) ? pick(dates) : addDays(TODAY, -next(2000)),
            price: pick(numbers),
            quantity: pick(numbers),
            unit: pick(units),
          };
          return Object.fromEntries(
            Object.entries(purchase).filter(([, value]) => value !== undefined),
          );
        }),
      );
      const at = `round ${String(round)}: ${json(product.purchases)}`;
      const outlook = supplyOutlook(product, TODAY);
      if (outlook && outlook.status !== 'too-few') {
        shown += 1;
        expect(Number.isInteger(outlook.expectedDays), at).toBe(true);
        expect(outlook.expectedDays, at).toBeGreaterThanOrEqual(1);
        expect(outlook.expectedDays, at).toBeLessThanOrEqual(3650);
        expect(Number.isInteger(outlook.daysLeft), at).toBe(true);
        expect(calendar(outlook.dueOn) && calendar(outlook.lastOn), at).toBe(true);
        expect(outlook.dueOn > outlook.lastOn, at).toBe(true);
      }
      const rise = priceRise(product, TODAY);
      if (rise) {
        rises += 1;
        expect([rise.latest, rise.usual, rise.rate].every(Number.isFinite), at).toBe(true);
        expect(rise.usual, at).toBeGreaterThan(0);
      }
      const spending = supplySpending([product], TODAY);
      if (spending) {
        expect(Number.isSafeInteger(spending.monthly) && spending.monthly >= 0, at).toBe(true);
        expect([1, 2, 3, 4, 5, 6], at).toContain(spending.months);
      }
      for (const purchase of listOf(product)) {
        const price = unitPriceOf(purchase);
        if (price) expect(Number.isFinite(price.amount) && price.amount >= 0, at).toBe(true);
      }
    }
    expect(shown).toBeGreaterThan(1000);
    expect(rises).toBeGreaterThan(5);
  });

  it('月の平均は、月末とうるう日でも、月の数を数え違えない', () => {
    const spending = (today: string, ...days: string[]) =>
      supplySpending([supplyWith(days.map((day) => ({ on: date(day), price: 600 })))], date(today));
    expect(spending('2028-02-29', '2028-02-29')).toEqual({ monthly: 600, months: 1, unpriced: 0 });
    expect(spending('2026-03-31', '2026-03-01')).toEqual({ monthly: 600, months: 1, unpriced: 0 });
    expect(spending('2026-12-28', '2025-01-01')).toEqual({ monthly: 0, months: 6, unpriced: 0 });
    expect(spending('2026-12-28', '2026-06-29', '2026-12-28')).toEqual({
      monthly: 200,
      months: 6,
      unpriced: 0,
    });
    expect(spending('2026-12-28', '2026-12-29')).toBeUndefined();
  });
});
