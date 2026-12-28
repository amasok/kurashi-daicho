import { describe, expect, it } from 'vitest';
import { addedByAgent, editedByAgent, uncheckedItems } from './agent-mark.ts';
import {
  addCareRecord,
  addCareTask,
  careId,
  careLogOf,
  careNoticeDaysOf,
  careOutlook,
  type CareRecordInput,
  careSpending,
  removeCareRecord,
  removeCareTask,
  replaceCareRecord,
  replaceCareTask,
  shownCare,
} from './care.ts';
import { CARE_EXAMPLES, careInterval } from './care-interval.ts';
import { nearestDeadline, shownDeadlines } from './deadlines.ts';
import { mergeProducts } from './merge.ts';
import { totalsOf } from './money.ts';
import {
  type CareRecord,
  type CareTask,
  MAX_CARE_RECORDS,
  MAX_CARE_TASKS,
  parseProduct,
  type Product,
} from './product.ts';
import { careIdOf, date, product as plain, without } from './test-support.ts';

const [OIL, WASH, BATTERY] = [careIdOf(1), careIdOf(2), careIdOf(3)];
const car = (fields: Partial<Product> = {}): Product => ({
  ...without(plain, 'purchasedOn'),
  ...{ kind: 'car', warranties: [], documents: [] },
  ...fields,
});
let serial = 100;
const done = (taskId: string, on: string, more: Partial<CareRecord> = {}): CareRecord => ({
  ...{ id: careIdOf((serial += 1)), taskId, on: date(on) },
  ...more,
});
const task = (fields: Partial<CareTask> = {}): CareTask => ({ id: OIL, name: 'オイル', ...fields });
const ok = (result: Product | string): Product => {
  if (typeof result === 'string') throw new Error(result);
  expect(parseProduct(JSON.stringify(result))).toEqual({ status: 'editable', product: result });
  return result;
};
const outlookOf = (fields: Partial<CareTask>, log: CareRecord[], today: string, more = {}) =>
  careOutlook(car({ care: [task(fields)], careLog: log, ...more }), task(fields), date(today));

describe('日付の目安', () => {
  it.each([
    ['2026-01-31', 1, 'month', '2026-02-28'],
    ['2028-01-31', 1, 'month', '2028-02-29'],
    ['2028-02-29', 12, 'month', '2029-02-28'],
    ['2026-12-20', 2, 'week', '2027-01-03'],
    ['2026-12-01', 120, 'month', '2036-12-01'],
  ] as const)('%s にやって %i %s ごとなら %s', (on, every, unit, dueOn) => {
    expect(outlookOf({ every, unit }, [done(OIL, on)], on)).toMatchObject({
      ...{ dueOn, by: 'date', lastOn: on },
    });
  });

  it('前の目安ではなく、最後にやった日から数える。並びの順と、ほかのやることは関係ない', () => {
    const log = [done(OIL, '2026-08-20'), done(OIL, '2026-01-10'), done(WASH, '2026-12-01')];
    expect(outlookOf({ every: 6, unit: 'month' }, log, '2026-12-10')).toEqual({
      ...{ status: 'later', dueOn: '2027-02-20', daysLeft: 72, by: 'date', lastOn: '2026-08-20' },
    });
  });

  it.each([
    [{ every: 6, unit: 'month' }, '2027-06-23', 'later'],
    [{ every: 6, unit: 'month' }, '2027-06-24', 'soon'],
    [{ every: 6, unit: 'month' }, '2029-01-01', 'soon'],
    // 14 日の 2 割は 2 日
    [{ every: 2, unit: 'week' }, '2027-01-12', 'later'],
    [{ every: 2, unit: 'week' }, '2027-01-13', 'soon'],
  ])('%j で 2027-01-01 にやり、今日が %s なら %s', (fields, today, status) => {
    expect(outlookOf(fields, [done(OIL, '2027-01-01')], today)).toMatchObject({ status });
  });

  it('先の日付の記録は、その日が来るまで入れない', () => {
    const log = [done(OIL, '2026-06-01'), done(OIL, '2027-06-01')];
    const of = (today: string) => outlookOf({ every: 12, unit: 'month' }, log, today);
    expect(of('2026-12-28')).toMatchObject({ dueOn: '2027-06-01' });
    expect(of('2027-06-01')).toMatchObject({ dueOn: '2028-06-01' });
  });

  it('1 度もやっていないか、間隔がないか壊れていれば、日を出さない', () => {
    const month = { every: 6, unit: 'month' };
    expect(outlookOf(month, [], '2026-12-28')).toEqual({ status: 'unrecorded' });
    expect(outlookOf(month, [done(OIL, '2027-01-01')], '2026-12-28')).toEqual({
      status: 'unrecorded',
    });
    for (const broken of [
      ...[{}, { every: 6 }, { unit: 'month' }, { every: 1, unit: 'day' }],
      ...[0, -1, 1.5, 121, 1e300].map((every) => ({ every, unit: 'month' })),
      ...[0, -5000, 0.5, 1e300].map((distance) => ({ distance })),
    ]) {
      expect(outlookOf(broken, [done(OIL, '2026-12-01')], '2026-12-28')).toEqual({
        ...{ status: 'unscheduled', lastOn: '2026-12-01' },
      });
    }
  });

  it('手放したもの・消したもの・車と家のほかには出さない。家では距離を見ない', () => {
    const fields = { every: 1, unit: 'month', distance: 1 };
    const log = [
      done(OIL, '2026-11-01', { odometer: 1 }),
      done(OIL, '2026-12-01', { odometer: 9 }),
    ];
    const of = (more: object) => outlookOf(fields, log, '2026-12-28', more);
    expect(of({})).toMatchObject({ by: 'distance' });
    expect(of({ kind: 'home' })).toMatchObject({ by: 'date', dueOn: '2027-01-01' });
    for (const more of [
      { kind: 'product' },
      { disposedOn: date('2026-12-02') },
      { deletedAt: 5 },
    ]) {
      expect(of(more)).toBeUndefined();
      expect(
        shownCare({ ...car({ care: [task(fields)], careLog: log }), ...more }, date('2026-12-28')),
      ).toEqual([]);
    }
  });

  it('近い順に並べ、目安のないものは後ろに置く', () => {
    const care = [
      task({ id: careIdOf(9), name: '記録なし', every: 1, unit: 'month' }),
      task({ every: 6, unit: 'month' }),
      task({ id: WASH, name: '洗車', every: 1, unit: 'week' }),
    ];
    const careLog = [done(OIL, '2026-12-01'), done(WASH, '2026-12-01')];
    const shown = shownCare(car({ care, careLog }), date('2026-12-28'));
    expect(shown.map((each) => each.task.name)).toEqual(['洗車', 'オイル', '記録なし']);
  });
});

describe('距離の目安', () => {
  const far = { every: 24, unit: 'month', distance: 5000 };

  it('最近の走り方から、5,000 km に届く日を求め、日付の間隔と早いほうを取る', () => {
    // 100 日で 2,000 km。残りの 3,000 km は 150 日
    const log = [
      done(OIL, '2026-01-01', { odometer: 10_000 }),
      done(WASH, '2026-04-11', { odometer: 12_000 }),
    ];
    expect(outlookOf(far, log, '2026-04-11')).toMatchObject({
      by: 'distance',
      dueOn: '2026-09-08',
    });
    expect(outlookOf({ ...far, every: 3 }, log, '2026-04-11')).toMatchObject({
      ...{ by: 'date', dueOn: '2026-04-01' },
    });
  });

  it('もう 5,000 km 走っていれば、それが分かった日にする', () => {
    const log = [
      done(OIL, '2026-01-01', { odometer: 10_000 }),
      done(WASH, '2026-02-01', { odometer: 15_000 }),
      done(WASH, '2026-03-01', { odometer: 18_000 }),
    ];
    expect(outlookOf(far, log, '2026-03-01')).toMatchObject({
      ...{ status: 'soon', by: 'distance', dueOn: '2026-02-01', daysLeft: -28 },
    });
  });

  it('買ったときの走行距離も使う', () => {
    const log = [done(OIL, '2026-04-11', { odometer: 2_010 })];
    const more = { purchasedOn: date('2026-01-01'), vehicle: { odometer: 10 } };
    expect(outlookOf({ distance: 5000 }, log, '2026-04-11', more)).toMatchObject({
      ...{ by: 'distance', dueOn: '2026-12-17' },
    });
  });

  it('やったときの距離を入れていなくても、走り方が分かれば出す', () => {
    const log = [
      done(WASH, '2026-01-01', { odometer: 0 }),
      done(WASH, '2026-04-11', { odometer: 2_000 }),
      done(OIL, '2026-04-11'),
    ];
    expect(outlookOf(far, log, '2026-04-11')).toMatchObject({
      by: 'distance',
      dueOn: '2026-12-17',
    });
  });

  it.each([
    ['1 つしかない', []],
    ['間が 30 日より短い', [done(WASH, '2026-05-30', { odometer: 9_000 })]],
    ['走っていない', [done(WASH, '2026-01-01', { odometer: 10_000 })]],
    ['距離が戻った', [done(WASH, '2026-01-01', { odometer: 90_000 })]],
    ['1 桁多い', [done(WASH, '2026-08-01', { odometer: 1_000_000 })]],
    ['負の数', [done(WASH, '2026-01-01', { odometer: -500 })]],
    [
      '端数と極端な値',
      [done(WASH, '2026-01-01', { odometer: 1e300 }), done(WASH, '2026-01-02', { odometer: 0.5 })],
    ],
  ])('材料が足りなければ、日付の間隔だけで出す: %s', (_name, others) => {
    const log = [done(OIL, '2026-06-01', { odometer: 10_000 }), ...others];
    expect(outlookOf(far, log, '2026-12-28')).toMatchObject({ by: 'date', dueOn: '2028-06-01' });
    expect(outlookOf({ distance: 5000 }, log, '2026-12-28')).toEqual({
      ...{ status: 'unknown-pace', lastOn: '2026-06-01' },
    });
  });

  it('打ちまちがいが 1 つ混ざっても、残りから同じ日を出す', () => {
    const steady = [
      done(OIL, '2026-01-01', { odometer: 10_000 }),
      done(WASH, '2026-02-20', { odometer: 11_000 }),
      done(WASH, '2026-04-11', { odometer: 12_000 }),
    ];
    const expected = outlookOf(far, steady, '2026-06-01');
    expect(expected).toMatchObject({ by: 'distance', dueOn: '2026-09-08' });
    for (const odometer of [1_100, 110_000, 9_999_999, 0]) {
      for (const on of ['2025-12-01', '2026-03-01', '2026-05-01']) {
        if (on === '2025-12-01' && odometer < 10_000) continue;
        const log = [...steady, done(WASH, on, { odometer })];
        expect(outlookOf(far, log, '2026-06-01'), `${on} ${String(odometer)}`).toEqual(expected);
      }
    }
  });

  it('割り算のずれで、1 日早くならない', () => {
    const log = [
      done(WASH, '2026-01-01', { odometer: 0 }),
      done(OIL, '2026-02-12', { odometer: 7500 }),
    ];
    expect(outlookOf({ distance: 5000 }, log, '2026-02-12')).toMatchObject({ dueOn: '2026-03-12' });
  });

  it('ほとんど走らなくても、暦に収まる日にする', () => {
    const log = [
      done(OIL, '2020-01-01', { odometer: 0 }),
      done(OIL, '2026-01-01', { odometer: 1 }),
    ];
    expect(outlookOf({ distance: 999_999 }, log, '2026-12-28')).toMatchObject({
      ...{ status: 'later', dueOn: '2035-12-30' },
    });
  });
});

describe('足す・直す・消す', () => {
  const base = car({ care: [task({ every: 6, unit: 'month' })] });
  const add = (from: Product, input: Partial<CareRecordInput> = {}) =>
    addCareRecord(
      from,
      { ...{ id: careIdOf(50), taskId: OIL, on: date('2026-12-01') }, ...input },
      5,
    );

  it('候補は、どれもそのまま足せる', () => {
    for (const kind of ['car', 'home'] as const) {
      const all = CARE_EXAMPLES[kind].reduce(
        (from, example, index) => ok(addCareTask(from, { id: careIdOf(index), ...example }, 5)),
        car({ kind }),
      );
      expect(all.care?.every((each) => careInterval(each).date)).toBe(true);
    }
  });

  it('決まりに合わないものを断る', () => {
    const input = { id: WASH, name: '洗車' };
    for (const wrong of [
      ...[{ name: ' ' }, { name: '長'.repeat(41) }, { every: 1 }, { unit: 'week' }],
      ...[
        { every: 0, unit: 'week' },
        { every: 521, unit: 'week' },
        { every: 1, unit: 'day' },
      ],
      ...[{ distance: 0 }, { distance: -1 }, { distance: 1_000_000 }],
    ]) {
      expect(addCareTask(base, { ...input, ...wrong }, 5), JSON.stringify(wrong)).toBe('invalid');
    }
    expect(addCareTask(car({ kind: 'home' }), { ...input, distance: 100 }, 5)).toBe('invalid');
    expect(addCareTask(car({ kind: 'supply' }), input, 5)).toBe('invalid');
    expect(addCareTask(base, { ...input, id: OIL }, 5)).toBe('changed');
    const full = car({
      care: Array.from({ length: MAX_CARE_TASKS }, (_, index) => task({ id: careIdOf(index) })),
    });
    expect(addCareTask(full, { ...input, id: careIdOf(99) }, 5)).toBe('too-many');

    for (const wrong of [
      ...[{ price: -1 }, { price: 1.5 }, { odometer: -1 }, { odometer: 1.5 }],
      ...[{ odometer: 10_000_000 }, { shop: '長'.repeat(41) }, { note: '長'.repeat(101) }],
    ]) {
      expect(add(base, wrong), JSON.stringify(wrong)).toBe('invalid');
    }
    expect(add({ ...base, kind: 'home' }, { odometer: 5 })).toBe('invalid');
    expect(add(base, { taskId: WASH })).toBe('changed');
    expect(add(ok(add(base)))).toBe('changed');
  });

  it('1 件ずつ直せて、省いた項目はなくなり、知らない項目は残る', () => {
    const odd = { ...done(OIL, '2026-12-01', { price: -5, shop: '店' }), later: 1 };
    const from = car({
      care: [{ ...task({ every: 0.5, unit: 'x' }), later: 2 } as CareTask],
      careLog: [odd],
    });
    const { id, taskId, on } = odd;
    expect(
      ok(replaceCareRecord(from, { id, taskId, on, price: -5, note: '直した' }, 5)).careLog,
    ).toEqual([{ id, taskId, on, price: -5, note: '直した', later: 1 }]);
    expect(replaceCareRecord(from, { id, taskId, on, price: -6 }, 5)).toBe('invalid');
    expect(replaceCareRecord(from, { id: careIdOf(9), taskId, on }, 5)).toBe('changed');
    expect(
      ok(replaceCareTask(from, { id: OIL, name: '別', every: 0.5, unit: 'x' }, 5)).care,
    ).toEqual([{ id: OIL, name: '別', every: 0.5, unit: 'x', later: 2 }]);
    expect(ok(replaceCareTask(from, { id: OIL, name: '別' }, 5)).care).toEqual([
      { id: OIL, name: '別', later: 2 },
    ]);
    expect(removeCareRecord(from, id, 5)).not.toHaveProperty('careLog');
  });

  it('やることを消すと、その記録も消え、印も外れる', () => {
    const from = addedByAgent(
      car({
        care: [task(), task({ id: WASH, name: '洗車' })],
        careLog: [done(OIL, '2026-12-01'), done(WASH, '2026-12-02')],
      }),
      ...(['架空', 1000] as const),
    );
    const removed = ok(removeCareTask(from, OIL, 5));
    expect([removed.care?.length, removed.careLog?.length]).toEqual([1, 1]);
    expect(uncheckedItems(removed)).toEqual([
      ...['name', 'maker', 'model', `care:${WASH}`],
      `careLog:${removed.careLog?.[0]?.id ?? ''}`,
    ]);
  });
});

describe('数の上限', () => {
  const care = [task(), task({ id: WASH, name: '洗車' }), task({ id: BATTERY, name: '電池' })];
  const washes = (count: number, from = '2026') =>
    Array.from({ length: count }, (_, index) =>
      done(
        WASH,
        `${from}-${String(1 + (index % 12)).padStart(2, '0')}-${String(1 + index).padStart(2, '0')}`,
      ),
    );
  const battery = done(BATTERY, '2022-01-01');
  const full = car({ care, careLog: [battery, ...washes(MAX_CARE_RECORDS - 1)] });

  it('いっぱいなら、いちばん多いやることの古いものを外し、数年前の 1 回は残す', () => {
    const [oldest] = careLogOf(full, WASH);
    const after = ok(
      addCareRecord(full, { id: careIdOf(1), taskId: OIL, on: date('2026-12-28') }, 5),
    );
    expect(after.careLog).toHaveLength(MAX_CARE_RECORDS);
    expect(after.careLog).toContainEqual(battery);
    expect(after.careLog?.some(({ id }) => id === oldest?.id)).toBe(false);
    const early = { id: careIdOf(1), taskId: WASH, on: date('2020-01-01') };
    expect(addCareRecord(full, early, 5)).toBe('too-old');
  });

  it('エージェントが足して外れたものに、消した印を付けない。自分で消したものには付ける', () => {
    const record = { id: careIdOf(1), taskId: OIL, on: date('2026-12-28') };
    const after = ok(addCareRecord(full, record, 5));
    expect(uncheckedItems(editedByAgent(full, after, '架空', 9))).toEqual([`careLog:${record.id}`]);
    const swapped = {
      ...full,
      careLog: [...(full.careLog ?? []).filter(({ id }) => id !== battery.id), record],
    };
    expect(new Set(uncheckedItems(editedByAgent(full, swapped, '架空', 9)))).toEqual(
      new Set([`careLog:${battery.id}`, `careLog:${record.id}`]),
    );
  });

  it('2 台でまとめても、新しいものは消えず、外したものは戻り続けず、どちらからまとめても同じ', () => {
    const [oldest] = careLogOf(full, WASH);
    if (!oldest) throw new Error('記録がない');
    const mine = ok(
      addCareRecord(full, { id: careIdOf(1), taskId: OIL, on: date('2026-12-28') }, 5),
    );
    // 片方で外れたものを、もう片方が直していた
    const theirs = ok(replaceCareRecord(full, { ...oldest, note: '直した' }, 6));
    const merge = (a: Product, b: Product, base = full) => {
      const result = mergeProducts({ base, mine: a, theirs: b });
      if (result.status !== 'merged') throw new Error(result.status);
      return result.product;
    };
    const merged = merge(mine, theirs);
    const idsOf = (product: Product) => product.careLog?.map(({ id }) => id).sort();
    expect(idsOf(merged)).toEqual(idsOf(mine));
    expect(idsOf(merge(theirs, mine))).toEqual(idsOf(mine));
    expect(idsOf(merge(merged, theirs, theirs))).toEqual(idsOf(mine));

    const other = washes(5, '2027');
    const left = (full.careLog ?? []).filter((_, index) => index === 0 || index > 5);
    const both = merge(mine, { ...full, careLog: [...left, ...other] });
    expect(both.careLog).toHaveLength(MAX_CARE_RECORDS);
    expect(both.careLog).toEqual(expect.arrayContaining([battery, ...other]));
    expect(idsOf(both)).toContain(careIdOf(1));
  });
});

it('片方がやることを消し、もう片方がやっていたら、やることも残る。もう一度消せば消える', () => {
  const before = done(OIL, '2026-01-01');
  const base = car({ care: [task()], careLog: [before] });
  const removed = { ...removeCareTask(base, OIL, 5), name: '名前' };
  const record = { id: careIdOf(50), taskId: OIL, on: date('2026-12-01') };
  const recorded = ok(addCareRecord(base, record, 6));
  for (const [mine, theirs] of [
    [removed, recorded],
    [recorded, removed],
  ] as const) {
    const result = mergeProducts({ base, mine, theirs });
    if (result.status !== 'merged') throw new Error(result.status);
    expect(result.product.care).toEqual([task()]);
    expect(new Set(result.product.careLog)).toEqual(new Set([before, record]));
    const again = mergeProducts({
      base: result.product,
      mine: removeCareTask(result.product, OIL, 7),
      theirs: result.product,
    });
    if (again.status !== 'merged') throw new Error(again.status);
    expect(again.product).not.toHaveProperty('care');
    expect(again.product).not.toHaveProperty('careLog');
  }
});

it('片方がやることを消し、もう片方が間隔だけを直したら、記録も残る。1 つずつ消した記録は戻らない', () => {
  const [first, second] = [done(OIL, '2026-01-01'), done(OIL, '2026-06-01')];
  const base = car({ care: [task()], careLog: [first, second] });
  const removed = removeCareTask(base, OIL, 5);
  const edited = ok(
    replaceCareTask(
      removeCareRecord(base, first.id, 6),
      { ...task(), every: 12, unit: 'month' },
      6,
    ),
  );
  for (const [mine, theirs] of [
    [removed, edited],
    [edited, removed],
  ] as const) {
    const result = mergeProducts({ base, mine, theirs });
    if (result.status !== 'merged') throw new Error(result.status);
    expect(result.product.care).toEqual(edited.care);
    expect(result.product.careLog).toEqual([second]);
  }
  const untouched = mergeProducts({ base, mine: removed, theirs: { ...base, name: '別' } });
  expect(untouched).toMatchObject({ status: 'merged' });
  expect(untouched).not.toHaveProperty('product.careLog');
});

it('初めから知らせるのは、6 か月以上の間隔か、距離だけのもの', () => {
  const of = (fields: Partial<CareTask>) => careNoticeDaysOf(task(fields));
  expect(of({ every: 1, unit: 'month', distance: 5000 })).toEqual([]);
  expect(of({ every: 25, unit: 'week' })).toEqual([]);
  expect(of({ every: 26, unit: 'week' })).toEqual([7]);
  expect(of({ every: 6, unit: 'month' })).toEqual([7]);
  expect(of({ distance: 5000 })).toEqual([7]);
  expect(of({})).toEqual([]);
  expect(of({ every: 6, unit: 'month', notice: [] })).toEqual([]);
  expect(of({ every: 1, unit: 'week', notice: [1, 7, 7, -1] })).toEqual([7, 1]);
});

it('期限にも、毎月の合計にも入らない。払った額は、月の平均にする', () => {
  const today = date('2026-12-28');
  const careLog = [
    done(OIL, '2026-12-01', { price: 5000 }),
    done(OIL, '2026-07-01', { price: 7000 }),
    done(OIL, '2026-01-01', { price: 90_000 }),
    done(OIL, '2027-01-01', { price: 90_000 }),
    done(OIL, '2026-12-02', { price: -1 }),
  ];
  const cared = car({ care: [task({ every: 1, unit: 'week' })], careLog });
  expect(nearestDeadline(cared, today)).toBeUndefined();
  expect(shownDeadlines(cared, today)).toEqual([]);
  expect(totalsOf([cared], today)).toEqual({ monthly: 0, yearly: 0 });
  expect(
    careSpending([cared, { ...cared, deletedAt: 5 }, { ...cared, kind: 'supply' }], today),
  ).toEqual({
    ...{ monthly: 2000, months: 6 },
  });
  expect(careSpending([car({ care: [task()] })], today)).toBeUndefined();
});

it('短い ID は、記録の形に合う', () => {
  expect(careId('0b6a1e3c-1c1e-4b5a-9d56-0123456789ab')).toBe('0123456789ab');
});
