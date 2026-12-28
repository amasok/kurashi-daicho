// メンテと車両情報の画面の入力と並び (docs/care.md の C-2)。中身は架空のもの
import {
  type CalendarDate,
  type CareRecord,
  type CareTask,
  isEqual,
  type Product,
  type Purchase,
} from '@torisetsu/domain/library';
import { describe, expect, it } from 'vitest';
import {
  careExamples,
  careMismatch,
  careNoticeOf,
  careRecordFields,
  careRecordMistake,
  careTaskFields,
  careTaskMistake,
  doneFields,
  parseCount,
  seenCare,
  toCareRecord,
  toCareTask,
} from '../src/contexts/library/application/care-input.ts';
import { createEntries } from '../src/contexts/library/application/entries.ts';
import { exportProducts } from '../src/contexts/library/application/export.ts';
import {
  hasMoney,
  hasNotice,
  listDeadlines,
  listProducts,
  listSoon,
  search,
} from '../src/contexts/library/application/lists.ts';
import {
  drivenSince,
  parseLiters,
  parseMonth,
  seenVehicle,
  toVehicle,
  vehicleFields,
  vehicleMismatch,
  vehicleMistake,
  vehicleRows,
} from '../src/contexts/library/application/vehicle-input.ts';
import type { ProductEntry } from '../src/contexts/library/index.ts';
import { shorteningText } from '../src/contexts/library/ui/messages.ts';
import {
  carePath,
  careRecordPath,
  isForm,
  routeOf,
  vehiclePath,
} from '../src/contexts/library/ui/navigation.ts';
import { exportedBy, personalOnly } from './support/library.ts';

const day = (text: string) => text as CalendarDate;
const TODAY = day('2026-12-28');
const id = (number: number) => String(number).padStart(12, '0');
const task = (number: number, part: Partial<CareTask> = {}): CareTask => ({
  ...{ id: id(number), name: `やること ${String(number)}`, every: 1, unit: 'month' },
  ...part,
});
const done = (number: number, on: string, part: Partial<CareRecord> = {}): CareRecord => ({
  ...{ id: id(number), taskId: id(1), on: day(on) },
  ...part,
});
const car = (part: Partial<Product> = {}): Product => ({
  ...{ format: 1, kind: 'car', name: '架空の車', warranties: [], documents: [], editedAt: 1 },
  ...part,
});
const entry = (product: Product, key = product.name): ProductEntry => ({
  ...{ id: key, vaultId: 'mine', createdBy: null, version: 1, generation: 1, locked: null },
  ...{ waiting: null, unsentFiles: [], expired: [], deletedAt: null, product },
});

/** 1 つの記録だけを置いた端末 */
function device(start: Product) {
  const held = { product: start };
  const entries = createEntries({
    amend: (_id, decide) => {
      const decided = decide(held.product);
      if (typeof decided === 'string') return Promise.resolve(decided);
      held.product = decided;
      return Promise.resolve(null);
    },
    now: () => 5,
  });
  return { held, entries };
}
const seenOf = (product: Product, taskId = id(1)) => {
  const seen = seenCare(product, taskId);
  if (!seen) throw new Error('やることがない');
  return seen;
};

describe('やることの入力', () => {
  const blank = careTaskFields();

  it.each([
    ['name', { name: ' ' }],
    ['name', { name: 'あ'.repeat(41) }],
    ['every', { every: '0' }],
    ['every', { every: '121' }],
    ['every', { every: '1.5' }],
    ['distance', { distance: '0' }],
    ['distance', { distance: '1000000' }],
    ['lastOn', { lastOn: '2026-12-29' }],
    [null, { every: '５２０', unit: 'week' }],
    [null, { every: '2 週間', unit: 'week' }],
    [null, { every: '6ヶ月' }],
    [null, { every: '6ヵ月' }],
    [null, { distance: '5,000 km', lastOn: '2026-12-28' }],
    [null, {}],
  ] as const)('%s: %o', (mistake, part) => {
    const input = { ...blank, name: '洗車', ...part };
    expect(careTaskMistake(input, TODAY)).toBe(mistake);
    expect(toCareTask(id(1), input, TODAY) === null).toBe(mistake !== null);
  });

  it('知らせる日は、間隔から決まる初めの値と同じなら、記録に入れない', () => {
    const input = { ...blank, name: 'オイル交換', every: '6' };
    expect(careNoticeOf(input)).toEqual([7]);
    expect(toCareTask(id(1), { ...input, notice: [7] }, TODAY)?.notice).toBeUndefined();
    expect(toCareTask(id(1), { ...input, notice: [] }, TODAY)?.notice).toEqual([]);
    expect(careNoticeOf({ ...input, every: '1' })).toEqual([]);
    expect(careNoticeOf({ ...input, every: '' })).toBeUndefined();
  });

  it('範囲を外れた間隔と知らない単位があっても、名前だけを直せる', () => {
    const before = task(1, { every: 999, unit: 'year', distance: 2_000_000 });
    const input = { ...careTaskFields(before), name: '新しい名前' };
    expect(careTaskMistake(input, TODAY, before)).toBeNull();
    expect(toCareTask(before.id, input, TODAY, before)).toEqual({
      ...{ ...before, name: '新しい名前' },
      notice: undefined,
    });
  });

  it('もう入れた候補は出さない。家には距離のない候補だけを出す', () => {
    const names = careExamples(car({ care: [task(1, { name: '洗車' })] })).map(({ name }) => name);
    expect(names).toContain('オイル交換');
    expect(names).not.toContain('洗車');
    expect(careExamples(car({ kind: 'home' })).every(({ distance }) => !distance)).toBe(true);
    expect(careExamples(car({ kind: 'supply' }))).toEqual([]);
  });
});

describe('「やった」の入力', () => {
  const product = car({
    care: [task(1)],
    careLog: [
      done(11, '2026-10-01', { price: 5480, odometer: 45_210 }),
      done(12, '2027-01-01', { price: 1 }),
    ],
  });

  it('今日の日付と前回の額が入っていて、そのまま記録できる', () => {
    const fields = doneFields(product, id(1), TODAY);
    expect(fields).toEqual({ on: TODAY, price: '5480', odometer: '', shop: '', note: '' });
    expect(careRecordMistake(fields, TODAY)).toBeNull();
    const huge = car({ careLog: [done(11, '2026-10-01', { price: -1 })] });
    expect(doneFields(huge, id(1), TODAY).price).toBe('');
  });

  it.each([
    ['on', { on: '2026-12-29' }],
    ['on', { on: '' }],
    ['price', { price: '12,80' }],
    ['odometer', { odometer: '10000000' }],
    ['odometer', { odometer: '-1' }],
    ['shop', { shop: 'あ'.repeat(41) }],
    ['note', { note: 'あ'.repeat(101) }],
    [null, { price: '', odometer: '４５，２１０ｋｍ' }],
  ] as const)('%s: %o', (mistake, part) => {
    expect(careRecordMistake({ ...doneFields(product, id(1), TODAY), ...part }, TODAY)).toBe(
      mistake,
    );
  });

  it('前から入っている先の日付と範囲を外れた値は、ほかの欄を直しただけでは断らない', () => {
    const seen = done(11, '2027-01-01', { price: -5, odometer: 99_999_999 });
    const input = { ...careRecordFields(seen), note: '足したメモ' };
    expect(careRecordMistake(input, TODAY, seen)).toBeNull();
    expect(toCareRecord(seen, input, TODAY, seen)).toMatchObject({
      ...{ on: '2027-01-01', price: -5, odometer: 99_999_999, note: '足したメモ' },
    });
  });

  it('つじつまの合わない距離だけを確かめる。直していなければ確かめない', () => {
    const fields = doneFields(product, id(1), TODAY);
    expect(careMismatch(product, { ...fields, odometer: '4530' })?.odometer).toBe(45_210);
    expect(careMismatch(product, { ...fields, odometer: '46530' })).toBeUndefined();
    expect(careMismatch(product, fields)).toBeUndefined();
    const broken = car({
      careLog: [done(11, '2026-10-01', { odometer: 9 }), done(12, '2026-11-01', { odometer: 1 })],
    });
    const seen = done(12, '2026-11-01', { odometer: 1 });
    expect(careMismatch(broken, careRecordFields(seen), seen)).toBeUndefined();
    expect(careMismatch(broken, { ...careRecordFields(seen), odometer: '2' }, seen)?.on).toBe(
      '2026-10-01',
    );
  });

  it.each([
    ['45,210', 45_210],
    ['4万', undefined],
    ['45,21', undefined],
    ['', undefined],
    ['0', 0],
  ])('%s を読む', (text, count) => {
    expect(parseCount(text, 9_999_999)).toBe(count);
  });
});

describe('1 つずつ変える', () => {
  it('同じ画面から 2 回目を押しても、1 回分にする。ほかのやることの記録は妨げない', async () => {
    const { held, entries } = device(car({ care: [task(1), task(2)] }));
    const [first, second] = [seenOf(held.product), seenOf(held.product, id(2))];
    expect(await entries.addCareRecord('p', first, done(11, '2026-12-28'))).toBeNull();
    expect(await entries.addCareRecord('p', first, done(12, '2026-12-28'))).toBe('changed');
    expect(
      await entries.addCareRecord('p', second, done(13, '2026-12-28', { taskId: id(2) })),
    ).toBeNull();
    expect(held.product.careLog).toHaveLength(2);
  });

  it('見せた後に記録が増えていたら、やることを消さない', async () => {
    const { held, entries } = device(car({ care: [task(1)] }));
    const seen = seenOf(held.product);
    await entries.addCareRecord('p', seen, done(11, '2026-12-28'));
    expect(await entries.removeCareTask('p', seen)).toBe('changed');
    expect(await entries.removeCareTask('p', seenOf(held.product))).toBeNull();
    expect(held.product).not.toHaveProperty('care');
    expect(held.product).not.toHaveProperty('careLog');
  });

  it('前にやった日も、一緒に入れる。上限を超えたら、メンテの文で断る', async () => {
    const { held, entries } = device(car());
    for (let number = 1; number <= 12; number += 1) {
      const last = done(100 + number, '2026-12-01', { taskId: id(number) });
      expect(await entries.addCareTask('p', task(number), last)).toBeNull();
    }
    expect(held.product.careLog).toHaveLength(12);
    expect(await entries.addCareTask('p', task(13))).toBe('too-many-care');
    for (let number = 1; number <= 18; number += 1) {
      const record = done(200 + number, '2026-12-02');
      expect(await entries.addCareRecord('p', seenOf(held.product), record)).toBeNull();
    }
    const old = done(300, '2020-01-01');
    expect(await entries.addCareRecord('p', seenOf(held.product), old)).toBe('too-old-care');
  });

  it('車両情報と番号を一緒に替える。見せていたものから変わっていたら断る', async () => {
    const { held, entries } = device(car({ vehicle: { tank: 5000 } }));
    const seen = seenVehicle(held.product);
    const input = { ...vehicleFields(held.product), oil: '0W-20', plate: '架空 300' };
    const entered = toVehicle(input, held.product);
    if (!entered) throw new Error('入力が決まりに合わない');
    expect(await entries.editVehicle('p', seen, entered)).toBeNull();
    // 範囲を外れた前の値も残る
    expect(held.product.vehicle).toEqual({ tank: 5000, oil: '0W-20' });
    expect(held.product.vehicleNumbers).toEqual({ plate: '架空 300' });
    expect(await entries.editVehicle('p', seen, entered)).toBe('changed');
  });
});

describe('車両情報', () => {
  it.each([
    ['令和5年4月', '2023-04'],
    ['令和元年 5 月', '2019-05'],
    ['Ｈ30.12', '2018-12'],
    ['2023年4月', '2023-04'],
    ['2023/04', '2023-04'],
    ['2023-13', undefined],
    ['昭和64年1月', '1989-01'],
    ['平成99年4月', undefined],
    ['5年4月', undefined],
    ['令和2023年4月', undefined],
    ['きのう', undefined],
  ])('%s を読む', (text, month) => {
    expect(parseMonth(text)).toBe(month);
  });

  it('量を読む', () => {
    expect(['３．５ L', '42', '0', '1000', '-1', 'x'].map(parseLiters)).toEqual([
      ...[3.5, 42, undefined, undefined, undefined, undefined],
    ]);
  });

  it('決まりに合わない欄を返す', () => {
    const blank = vehicleFields(car());
    expect(vehicleMistake(blank, car())).toBeNull();
    expect(vehicleMistake({ ...blank, tank: '0' }, car())).toBe('tank');
    expect(vehicleMistake({ ...blank, chassis: 'A'.repeat(41) }, car())).toBe('chassis');
  });

  it('入っている項目だけを出す', () => {
    expect(vehicleRows({ firstRegistered: '2023-04', odometer: 12_000, fuel: 'hydrogen' })).toEqual(
      [
        ['初度登録', '2023年4月'],
        ['買ったときの走行距離', '12,000 km'],
        ['燃料', 'hydrogen'],
      ],
    );
    expect(vehicleRows()).toEqual([]);
  });

  it('買ってからの距離を、つじつまの合う記録だけから出す', () => {
    const careLog = [done(11, '2026-12-01', { odometer: 46_530 })];
    const [purchasedOn, vehicle] = [day('2026-01-01'), { odometer: 40_000 }];
    expect(drivenSince(car({ purchasedOn, vehicle, careLog }), TODAY)).toEqual({
      ...{ distance: 6530, on: '2026-12-01' },
    });
    expect(drivenSince(car({ vehicle, careLog }), TODAY)?.distance).toBe(6530);
    expect(drivenSince(car({ purchasedOn, vehicle }), TODAY)).toBeUndefined();
    expect(drivenSince(car({ purchasedOn, careLog }), TODAY)).toBeUndefined();
    const low = [done(11, '2026-12-01', { odometer: 10 })];
    expect(drivenSince(car({ purchasedOn, vehicle, careLog: low }), TODAY)).toBeUndefined();
  });

  it('買ったときの距離も、直したときだけ確かめる', () => {
    const product = car({
      ...{ purchasedOn: day('2026-01-01'), vehicle: { odometer: 40_000 } },
      careLog: [done(11, '2026-12-01', { odometer: 46_530 })],
    });
    const fields = vehicleFields(product);
    expect(vehicleMismatch(fields, product)).toBeUndefined();
    expect(vehicleMismatch({ ...fields, odometer: '50000' }, product)?.odometer).toBe(46_530);
    expect(vehicleMismatch({ ...fields, odometer: '39000' }, product)).toBeUndefined();
  });
});

describe('並びと集め方', () => {
  const purchase = (number: number, on: string): Purchase => ({ id: id(number), on: day(on) });
  const washed = (on: string, part: Partial<Product> = {}) =>
    car({ care: [task(1, { name: '洗車' })], careLog: [done(11, on)], ...part });

  it('買うものとメンテを、近い順に混ぜる。期限の並びと帯には入れない', () => {
    const entries = [
      entry(washed('2026-12-01', { name: '4 日後の車' })),
      entry(washed('2026-10-01', { name: '手放した車', disposedOn: TODAY })),
      entry(washed('2026-12-27', { name: 'まだ先の車' })),
      entry(washed('2026-11-20', { name: '過ぎた車' })),
      entry(
        car({
          ...{ kind: 'supply', name: '洗剤' },
          purchases: [purchase(1, '2026-11-01'), purchase(2, '2026-11-30')],
        }),
      ),
    ];
    const rows = listSoon(entries, TODAY);
    expect(rows.map((row) => [row.entry.id, row.task?.name, row.daysLeft])).toEqual([
      ['過ぎた車', '洗車', -8],
      ['洗剤', undefined, 1],
      ['4 日後の車', '洗車', 4],
    ]);
    const { urgent, overdue, within30Days } = listDeadlines(entries, TODAY);
    expect([urgent, overdue, within30Days]).toEqual([undefined, [], []]);
  });

  it('金額のある記録があれば「お金」を出す。知らせるメンテがあれば、お知らせを勧める', () => {
    const paid = car({ care: [task(1)], careLog: [done(11, '2020-01-01', { price: 1 })] });
    expect(hasMoney([entry(paid)])).toBe(true);
    expect(hasMoney([entry({ ...paid, disposedOn: TODAY })])).toBe(true);
    expect(hasMoney([entry({ ...paid, deletedAt: 1 })])).toBe(false);
    expect(hasMoney([entry(washed('2020-01-01'))])).toBe(false);
    const noticed = (part: Partial<CareTask>) => hasNotice([entry(car({ care: [task(1, part)] }))]);
    expect([noticed({}), noticed({ every: 6 }), noticed({ notice: [7] })]).toEqual([
      ...[false, true, true],
    ]);
    const unscheduled: CareTask = { id: id(1), name: '洗車', notice: [7] };
    expect(hasNotice([entry(car({ care: [unscheduled] }))])).toBe(false);
  });

  it('やることの名前・店・メモで探せる。番号では見つけない', () => {
    const product = washed('2026-12-01', {
      careLog: [done(11, '2026-12-01', { shop: 'ミドリ整備', note: '雨の前' })],
      vehicleNumbers: { plate: '架空 300 あ 00-01', chassis: 'KAKU-0000001' },
    });
    const items = listProducts([entry(product)], TODAY);
    for (const word of ['洗車 みどり', '雨の前']) expect(search(items, word)).toHaveLength(1);
    for (const word of ['KAKU', '00-01']) expect(search(items, word)).toHaveLength(0);
  });

  it('CSV の終わりに、メンテと車両情報と番号の列がある', async () => {
    const product = car({
      care: [task(1, { name: 'オイル交換', every: 6, distance: 5000 })],
      careLog: [done(11, '2026-12-01', { price: 5480, odometer: 45_210, note: '雨\nの日' })],
      ...{ vehicle: { oil: '0W-20' }, vehicleNumbers: { chassis: 'KAKU-0000001' } },
    });
    const { csv } = await exportedBy(
      exportProducts(personalOnly([{ id: 'r1', product }]), 1, () => {
        throw new Error('ファイルはない');
      }),
    );
    expect(csv).toContain('"買った記録","メンテ","メンテの記録","車両情報","ナンバーと車台番号"');
    expect(csv).toContain(
      '"オイル交換 6 か月ごと 5,000 km ごと","2026-12-01 オイル交換 5480 円 45210 km 雨 の日","オイルの粘度 0W-20","車台番号 KAKU-0000001"',
    );
  });

  it('大きすぎるときに、メンテを減らすよう伝える', () => {
    const careLog = Array.from({ length: 15 }, (_, number) =>
      done(number, '2026-12-01', { note: 'あ'.repeat(50) }),
    );
    expect(shorteningText(car({ careLog, note: 'あ' }))).toContain('メンテ');
    expect(shorteningText(car({ careLog, note: 'あ'.repeat(2000) }))).toContain('「メモ」');
  });
});

it('メンテと車両情報の場所は、入力の画面とみなす', () => {
  const product = '00000001-1111-4111-8111-111111111111';
  expect(routeOf(carePath(product))).toEqual({ screen: 'care', id: product, entryId: null });
  expect(routeOf(carePath(product, id(1)))).toEqual({
    ...{ screen: 'care', id: product, entryId: id(1) },
  });
  expect(routeOf(careRecordPath(product, id(2)))).toEqual({
    ...{ screen: 'care-record', id: product, entryId: id(2) },
  });
  expect(routeOf(careRecordPath(product, 'new'))).toBeNull();
  for (const path of [carePath(product), careRecordPath(product, id(2)), vehiclePath(product)]) {
    expect([path, isForm(path)]).toEqual([path, true]);
  }
  expect(isEqual(routeOf(vehiclePath(product)), { screen: 'vehicle', id: product })).toBe(true);
});
