// 定期メンテを壊しにいくテスト。2 台の重なり、上限、壊れた値、大きさの境目 (docs/care.md)。値は架空のもの
import { describe, expect, it } from 'vitest';
import { isReminderRange, MAX_REMINDER_DAYS, reminderDays } from '../reminder/index.ts';
import {
  addCareRecord,
  addCareTask,
  careOutlook,
  careSpending,
  removeCareRecord,
  removeCareTask,
  replaceCareRecord,
  replaceCareTask,
  shownCare,
} from './care.ts';
import { parseCalendarDate } from './calendar-date.ts';
import { careWithin } from './care-limit.ts';
import { mergeProducts, type ProductVersions, type Side } from './merge.ts';
import { odometerMismatch, steadyReadings } from './odometer.ts';
import {
  type CareRecord,
  type CareTask,
  MAX_CARE_RECORDS,
  MAX_LIVE_RECORD_BYTES,
  parseProduct,
  type Product,
} from './product.ts';
import { sealedBytes } from './record-input.ts';
import { careIdOf, date, product as plain, without } from './test-support.ts';
import { withVehicle, withVehicleNumbers } from './vehicle.ts';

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
type Random = ReturnType<typeof random>;
const pick = <T>(next: Random, list: readonly T[]): T => list[next(list.length)] as T;

const car = (fields: Partial<Product> = {}): Product => ({
  ...without(plain, 'purchasedOn'),
  ...{ kind: 'car', warranties: [], documents: [] },
  ...fields,
});
const DATES = [
  ...['2024-02-29', '2025-01-31', '2025-02-28', '2025-12-31', '2026-01-01', '2026-01-31'],
  ...['2026-03-31', '2026-08-31', '2026-12-28', '2027-02-28', '2028-02-29'],
].map(date);
const TODAY = date('2026-12-28');

let serial = 0;
/** ID の大小が、作った順と関係ないようにする */
const freshId = (next: Random) =>
  `${next(0x10000).toString(16).padStart(4, '0')}${String((serial += 1)).padStart(8, '0')}`;

const ok = (result: Product | string, before: Product) =>
  typeof result === 'string' ? before : result;

/** 1 台の上の、1 回の操作 */
function operate(next: Random, product: Product, now: number): Product {
  const { care = [], careLog = [] } = product;
  const task = care.length > 0 ? pick(next, care) : undefined;
  const record = careLog.length > 0 ? pick(next, careLog) : undefined;
  const entry = (id: string, taskId: string) => ({
    ...{ id, taskId, on: pick(next, DATES) },
    ...(next(2) && { price: next(10_000) }),
    ...(next(2) && { odometer: next(100_000) }),
  });
  const choice = next(20);
  if (choice < 9 && task)
    return ok(addCareRecord(product, entry(freshId(next), task.id), now), product);
  if (choice < 12 && record)
    return ok(replaceCareRecord(product, entry(record.id, record.taskId), now), product);
  if (choice < 15 && record) return removeCareRecord(product, record.id, now);
  if (choice < 16) {
    return ok(
      addCareTask(product, { id: freshId(next), name: 'やること', every: 1, unit: 'month' }, now),
      product,
    );
  }
  if (choice < 18 && task) {
    return ok(
      replaceCareTask(product, { id: task.id, name: `直した${String(next(1000))}` }, now),
      product,
    );
  }
  if (choice < 19 && task && care.length > 2) return removeCareTask(product, task.id, now);
  return product;
}

/** 人は、いつも同じ台の値を選ぶ */
function merge(versions: ProductVersions, side: Side): Product {
  let result = mergeProducts(versions);
  if (result.status === 'conflicted') {
    result = mergeProducts(
      versions,
      Object.fromEntries(result.conflicts.map(({ key }) => [key, side])),
    );
  }
  if (result.status !== 'merged') throw new Error(result.status);
  return result.product;
}

const sorted = <T extends { readonly id: string }>(list: readonly T[] = []) =>
  [...list].sort((a, b) => (a.id < b.id ? -1 : 1));
const contents = (product: Product) => ({
  care: sorted(product.care),
  careLog: sorted(product.careLog),
});
const idsOf = (list: readonly { readonly id: string }[] = []) => new Set(list.map(({ id }) => id));
const isLater = (a: CareRecord, b: CareRecord) => a.on > b.on || (a.on === b.on && a.id > b.id);
const latestByTask = (records: readonly CareRecord[]) => {
  const latest = new Map<string, CareRecord>();
  for (const record of records) {
    const found = latest.get(record.taskId);
    if (!found || isLater(record, found)) latest.set(record.taskId, record);
  }
  return latest;
};
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** 消した台が、やることごと消していて、そのやることが残ったか */
const isRevived = (base: Product, device: Product, merged: Product, { taskId }: CareRecord) =>
  idsOf(base.care).has(taskId) && !idsOf(device.care).has(taskId) && idsOf(merged.care).has(taskId);

/**
 * 2 台の分から、上限で外す前に残るはずのやった記録。片方が消して片方が直していれば、直したほう。
 * 片方がやることごと消しても、やることが残ったなら、一緒に消えた記録も残る
 */
function expectedRecords(
  { base, mine, theirs }: { readonly [Name in 'base' | 'mine' | 'theirs']: Product },
  side: Side,
  merged: Product,
): CareRecord[] {
  const maps = [base, mine, theirs].map(
    ({ careLog = [] }) => new Map(careLog.map((record) => [record.id, record])),
  );
  const [from, left, right] = maps as [(typeof maps)[0], (typeof maps)[0], (typeof maps)[0]];
  return [...new Set([...left.keys(), ...right.keys()])].flatMap((id) => {
    const [b, m, t] = [from.get(id), left.get(id), right.get(id)];
    if (b && !m && t && isRevived(base, mine, merged, t)) return [t];
    if (b && !t && m && isRevived(base, theirs, merged, m)) return [m];
    let chosen: CareRecord | undefined;
    if (equal(m, t) || equal(b, m)) chosen = t;
    else if (equal(b, t)) chosen = m;
    else if (!m) chosen = t;
    else if (!t) chosen = m;
    else chosen = side === 'mine' ? m : t;
    return chosen ? [chosen] : [];
  });
}

const tasks = (count: number): CareTask[] =>
  Array.from({ length: count }, (_, index) => ({
    ...{ id: careIdOf(index + 1), name: `やること${String(index + 1)}` },
    ...{ every: 6, unit: 'month' },
  }));
const startOf = (next: Random): Product => {
  const care = tasks(2 + next(8));
  const length = MAX_CARE_RECORDS - next(5);
  const careLog = Array.from({ length }, () => ({
    ...{ id: freshId(next), taskId: pick(next, care).id, on: pick(next, DATES) },
  }));
  return car({ care, careLog });
};

describe('2 台で何度も重ねる', () => {
  it.each(Array.from({ length: 60 }, (_, index) => index + 1))('種 %i', (seed) => {
    const next = random(seed);
    let server = startOf(next);
    let now = 10_000;
    for (let round = 0; round < 25; round += 1) {
      const base = server;
      let [mine, theirs] = [base, base];
      for (let step = next(6); step > 0; step -= 1) mine = operate(next, mine, (now += 1));
      for (let step = next(6); step > 0; step -= 1) theirs = operate(next, theirs, (now += 1));
      const side: Side = next(2) ? 'mine' : 'theirs';
      const merged = merge({ base, mine, theirs }, side);
      const where = `種 ${String(seed)}、${String(round)} 回目`;

      expect(parseProduct(JSON.stringify(merged)).status, where).toBe('editable');

      // どちらから見ても同じ集まり
      const flipped = merge(
        { base, mine: theirs, theirs: mine },
        side === 'mine' ? 'theirs' : 'mine',
      );
      expect(contents(flipped), where).toEqual(contents(merged));

      // 残るはずのものから、同じ決まりで外したものと一致する。外れるのは、上限を超えたときだけ
      const before = expectedRecords({ base, mine, theirs }, side, merged);
      const kept = careWithin(before, mine, theirs);
      expect(sorted(merged.careLog), where).toEqual(sorted(kept));
      expect((merged.careLog ?? []).length, where).toBeLessThanOrEqual(
        Math.max(MAX_CARE_RECORDS, before.length === kept.length ? before.length : 0),
      );
      // それぞれのやることの、最後の 1 回は外れない
      for (const last of latestByTask(before).values()) {
        expect(idsOf(merged.careLog).has(last.id), where).toBe(true);
      }
      // 記録のやることは、必ずある
      for (const { taskId } of merged.careLog ?? []) {
        expect(idsOf(merged.care).has(taskId), where).toBe(true);
      }
      // 片方が消し、もう片方が触っていない記録とやることは、戻らない
      for (const [item, device, other] of [
        ['careLog', mine, theirs],
        ['careLog', theirs, mine],
      ] as const) {
        for (const record of base[item] ?? []) {
          const isGone = !idsOf(device[item]).has(record.id);
          const isUntouched = (other[item] ?? []).some((each) => equal(each, record));
          if (isGone && isUntouched && !isRevived(base, device, merged, record))
            expect(idsOf(merged[item]).has(record.id), where).toBe(false);
        }
      }

      // 重ねた後の端末が、もう一度重ねても変わらない
      expect(contents(merge({ base: mine, mine, theirs: merged }, 'mine')), where).toEqual(
        contents(merged),
      );
      // 古い元を持ったままの端末 (中身を変えていない) と重ねても、外れたものと消えたものは戻らない
      expect(contents(merge({ base, mine: base, theirs: merged }, 'mine')), where).toEqual(
        contents(merged),
      );
      server = merged;
    }
  });
});

describe('上限とやること', () => {
  const full = () =>
    car({
      care: tasks(2),
      careLog: Array.from({ length: MAX_CARE_RECORDS }, (_, index) => ({
        ...{ id: careIdOf(100 + index), taskId: careIdOf(index === 0 ? 2 : 1), on: TODAY },
      })),
    });

  it('1 台が上限で外した記録を、もう 1 台が直して戻しても、増え続けない', () => {
    const base = full();
    const mine = ok(
      addCareRecord(base, { id: careIdOf(900), taskId: careIdOf(1), on: TODAY }, 2),
      base,
    );
    const [dropped] = (base.careLog ?? []).filter(({ id }) => !idsOf(mine.careLog).has(id));
    const theirs = ok(
      replaceCareRecord(base, { ...(dropped as CareRecord), note: '直した' }, 3),
      base,
    );
    const merged = merge({ base, mine, theirs }, 'mine');
    expect(merged.careLog).toHaveLength(MAX_CARE_RECORDS);
    expect(idsOf(merged.careLog).has(careIdOf(900))).toBe(true);
    expect(idsOf(merged.careLog).has(careIdOf(100))).toBe(true);
  });

  it('やることを消した台と、そのやることを「やった」台。戻した後にもう一度消せば、戻らない', () => {
    const base = car({ care: tasks(2), careLog: [] });
    const mine = removeCareTask(base, careIdOf(1), 2);
    const theirs = ok(
      addCareRecord(base, { id: careIdOf(900), taskId: careIdOf(1), on: TODAY }, 3),
      base,
    );
    const merged = merge({ base, mine, theirs }, 'mine');
    expect(idsOf(merged.care).has(careIdOf(1))).toBe(true);
    const removed = removeCareTask(merged, careIdOf(1), 4);
    const again = merge({ base: theirs, mine: theirs, theirs: removed }, 'mine');
    expect(idsOf(again.care).has(careIdOf(1))).toBe(false);
    expect(again.careLog ?? []).toEqual([]);
  });

  it('どのやることも 1 回ずつなら、上限を超えていても外さない (新しい画面が、やることを増やした)', () => {
    const care = tasks(31);
    const base = car({
      care,
      careLog: care.slice(1).map(({ id }, index) => ({
        ...{ id: careIdOf(200 + index), taskId: id, on: TODAY },
      })),
    });
    const added = addCareRecord(base, { id: careIdOf(900), taskId: careIdOf(1), on: TODAY }, 2);
    expect(typeof added === 'string' ? added : added.careLog?.length).toBe(31);
  });

  it('上限より多い記録を持つ記録に足しても、数は増えず、足したものは残る', () => {
    const base = car({
      care: tasks(1),
      careLog: Array.from({ length: 400 }, (_, index) => ({
        ...{ id: careIdOf(1000 + index), taskId: careIdOf(1), on: date('2025-01-31') },
      })),
    });
    const added = addCareRecord(base, { id: careIdOf(1), taskId: careIdOf(1), on: TODAY }, 2);
    expect(typeof added === 'string' ? added : added.careLog?.length).toBe(400);
  });
});

describe('目安は、どんな値でも例外を出さず、暦にある日を返す', () => {
  const EVERY = [-1, 0, 0.5, 1, 6, 120, 121, 520, 521, 1e300, undefined];
  const ODOMETER = [-5, 0, 0.5, 1, 999, 1000, 45_000, 9_999_999, 10_000_000, 1e308, undefined];
  const ON = [
    ...DATES,
    ...['1900-01-01', '2999-12-31', '2100-02-28', '2096-02-29'].map(date),
    TODAY,
    TODAY,
  ];

  it.each(Array.from({ length: 150 }, (_, index) => index + 1))('種 %i', (seed) => {
    const next = random(seed);
    const maybe = <T>(name: string, list: readonly (T | undefined)[]) => {
      const value = pick(next, list);
      return value === undefined ? {} : { [name]: value };
    };
    const care = Array.from({ length: 1 + next(5) }, (_, index) => ({
      ...{ id: careIdOf(index + 1), name: 'a' },
      ...maybe('every', EVERY),
      ...maybe('unit', ['week', 'month', 'day', 'constructor', undefined]),
      ...maybe('distance', ODOMETER),
      ...maybe('notice', [[], [7], [-1, 0.5, 1e9, 7, 7, 365], undefined]),
    }));
    const careLog = Array.from({ length: next(40) }, (_, index) => ({
      ...{ id: careIdOf(100 + index), taskId: pick(next, care).id, on: pick(next, ON) },
      ...maybe('odometer', ODOMETER),
      ...maybe('price', ODOMETER),
    }));
    const subject = car({
      ...{ care, careLog },
      ...maybe('purchasedOn', [...ON, undefined]),
      ...(next(2) && { vehicle: maybe('odometer', ODOMETER) }),
    });
    expect(parseProduct(JSON.stringify(subject)).status).toBe('editable');
    for (const today of [TODAY, date('2028-02-29'), date('1900-01-01')]) {
      for (const { outlook } of shownCare(subject, today)) {
        if (!('dueOn' in outlook)) continue;
        expect(parseCalendarDate(outlook.dueOn)).toBe(outlook.dueOn);
        expect(Number.isInteger(outlook.daysLeft)).toBe(true);
      }
      expect(() => careSpending([subject], today)).not.toThrow();
      expect(() => odometerMismatch(subject, { on: today, odometer: 1 })).not.toThrow();
      const readings = steadyReadings(subject, today);
      for (const [index, { on, odometer }] of readings.entries()) {
        expect(on <= today).toBe(true);
        expect(Number.isInteger(odometer) && odometer >= 0).toBe(true);
        expect(odometer).toBeGreaterThanOrEqual(readings[index - 1]?.odometer ?? 0);
      }
    }
    const now = Date.parse('2026-12-28T03:00:00Z');
    const days = reminderDays([subject], now);
    expect(days.length).toBeLessThanOrEqual(MAX_REMINDER_DAYS);
    expect(isReminderRange(days, now)).toBe(true);
  });

  it('戻った距離と打ちまちがいが混ざっても、残りで走り方を出す', () => {
    const at = (index: number, on: string, odometer: number) => ({
      ...{ id: careIdOf(index), taskId: careIdOf(1), on: date(on), odometer },
    });
    const subject = car({
      care: [{ id: careIdOf(1), name: 'a', distance: 5000 }],
      careLog: [
        at(1, '2026-01-01', 10_000),
        at(2, '2026-03-01', 1100),
        at(3, '2026-05-01', 12_000),
        at(4, '2026-07-01', 9_999_999),
        at(5, '2026-09-01', 14_000),
      ],
    });
    expect(steadyReadings(subject, TODAY).map(({ odometer }) => odometer)).toEqual([
      10_000, 12_000, 14_000,
    ]);
    expect(careOutlook(subject, subject.care?.[0] as CareTask, TODAY)).toMatchObject({
      by: 'distance',
    });
  });

  it('知らせる日は、期限の分にメンテの分が足されるだけ。期限で埋まっていても 731 を超えない', () => {
    const now = Date.parse('2026-12-28T03:00:00Z');
    const task = { id: careIdOf(1), name: 'a', every: 12, unit: 'month' };
    const cared = car({
      care: [task],
      careLog: [{ id: careIdOf(2), taskId: task.id, on: date('2026-12-01') }],
    });
    const dued = car({
      deadlines: [{ id: careIdOf(3), name: '車検', action: 'renew', dueOn: date('2027-06-30') }],
    });
    const both = [...reminderDays([cared], now), ...reminderDays([dued], now)];
    expect(reminderDays([cared], now)).toEqual(['2027-11-24']);
    expect(reminderDays([dued, cared], now)).toEqual([...new Set(both)].sort());
    const daily = car({
      deadlines: [
        {
          ...{ id: careIdOf(4), name: 'a', action: 'auto', dueOn: TODAY, months: 1 },
          notice: Array.from({ length: 400 }, (_, index) => index),
        },
      ],
    });
    const days = reminderDays([daily, cared], now);
    expect(days.length).toBeLessThanOrEqual(MAX_REMINDER_DAYS);
    expect(isReminderRange(days, now)).toBe(true);
  });

  it('上限を超えた数百件の記録を持つ車が 50 台あっても、知らせる日を出せる', () => {
    const care = tasks(12).map((task) => ({ ...task, distance: 5000 }));
    const subject = car({
      care,
      careLog: Array.from({ length: 400 }, (_, index) => ({
        ...{ id: careIdOf(1000 + index), taskId: care[index % 12]?.id ?? '' },
        ...{ on: DATES[index % DATES.length] ?? TODAY, odometer: index * 100 },
      })),
    });
    const now = Date.parse('2026-12-28T03:00:00Z');
    const days = reminderDays(
      Array.from({ length: 50 }, () => subject),
      now,
    );
    expect(isReminderRange(days, now)).toBe(true);
  });
});

describe('大きさの境目', () => {
  const base = car({
    care: tasks(2),
    careLog: [
      { id: careIdOf(100), taskId: careIdOf(1), on: TODAY, note: 'メモ'.repeat(20) },
      { id: careIdOf(101), taskId: careIdOf(2), on: TODAY },
    ],
    vehicle: { color: '白' },
    vehicleNumbers: { plate: '架空' },
  });
  const writes: readonly [string, (product: Product) => Product | string][] = [
    [
      'やった',
      (p) => addCareRecord(p, { id: careIdOf(900), taskId: careIdOf(1), on: TODAY }, 2000),
    ],
    ['やることを足す', (p) => addCareTask(p, { id: careIdOf(9), name: '洗車' }, 2000)],
    [
      '記録を直す',
      (p) =>
        replaceCareRecord(
          p,
          {
            ...{ id: careIdOf(101), taskId: careIdOf(2), on: TODAY },
            ...{ shop: '長'.repeat(40) },
          },
          2000,
        ),
    ],
    ['やることを直す', (p) => replaceCareTask(p, { id: careIdOf(1), name: '長'.repeat(40) }, 2000)],
    ['車両情報', (p) => withVehicle(p, { color: '白', tire: '長'.repeat(40) }, 2000)],
    ['番号', (p) => withVehicleNumbers(p, { plate: '架空', chassis: '長'.repeat(40) }, 2000)],
  ];
  /** 書いた後の大きさが、ちょうど `bytes` になる記録 */
  const sizedFor = (write: (product: Product) => Product | string, bytes: number): Product => {
    const probe = write({ ...base, note: '' });
    if (typeof probe === 'string') throw new Error(probe);
    return { ...base, note: 'a'.repeat(bytes - sealedBytes(probe)) };
  };

  it.each(writes)('%s。ちょうど 31 KiB は通し、1 バイト超えたら断る', (_, write) => {
    const fitting = write(sizedFor(write, MAX_LIVE_RECORD_BYTES));
    expect(typeof fitting === 'string' ? fitting : sealedBytes(fitting)).toBe(
      MAX_LIVE_RECORD_BYTES,
    );
    expect(write(sizedFor(write, MAX_LIVE_RECORD_BYTES + 1))).toBe('too-large');
  });

  it('超えていても、短くする・消すは断らない', () => {
    const large = { ...base, note: '長'.repeat(12_000) };
    expect(sealedBytes(large)).toBeGreaterThan(MAX_LIVE_RECORD_BYTES);
    const shorter = [
      replaceCareRecord(large, { id: careIdOf(100), taskId: careIdOf(1), on: TODAY }, 2000),
      replaceCareTask(large, { id: careIdOf(1), name: 'a' }, 2000),
      withVehicle(large, {}, 2000),
      withVehicleNumbers(large, {}, 2000),
    ];
    for (const result of shorter) expect(typeof result).toBe('object');
    expect(removeCareRecord(large, careIdOf(100), 2000).careLog).toHaveLength(1);
    expect(removeCareTask(large, careIdOf(1), 2000).care).toHaveLength(1);
  });
});
