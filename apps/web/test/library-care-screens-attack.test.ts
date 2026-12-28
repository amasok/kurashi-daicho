// メンテと車両情報の画面の入力と保存を壊しにいく (docs/care.md の「記録の形」「画面」)。中身は架空のもの
import {
  type CalendarDate,
  type CareRecord,
  type CareTask,
  MAX_LIVE_RECORD_BYTES,
  type Product,
  uncheckedItems,
} from '@torisetsu/domain/library';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  careRecordFields,
  careTaskFields,
  careTaskMistake,
  doneFields,
  intervalTexts,
  seenCare,
  toCareRecord,
  toCareTask,
} from '../src/contexts/library/application/care-input.ts';
import { exportProducts } from '../src/contexts/library/application/export.ts';
import {
  hasNotice,
  listProducts,
  listSoon,
  search,
} from '../src/contexts/library/application/lists.ts';
import { newInput } from '../src/contexts/library/application/product-input.ts';
import {
  drivenSince,
  seenVehicle,
  toVehicle,
  vehicleFields,
  vehicleMistake,
  vehicleRows,
} from '../src/contexts/library/application/vehicle-input.ts';
import type { Library, LibraryAccount, ProductEntry } from '../src/contexts/library/index.ts';
import { sideText, uncheckedText } from '../src/contexts/library/ui/messages.ts';
import {
  exportedBy,
  FakeDevice,
  FakeLibraryServer,
  flush,
  newAccount,
  only,
  personalOnly,
} from './support/library.ts';

const day = (text: string) => text as CalendarDate;
const TODAY = day('2026-12-28');
const id = (number: number) => String(number).padStart(12, '0');
const LONG_ID = '00000001-3333-4333-8333-333333333333';
const task = (number: number, part: Partial<CareTask> = {}): CareTask => ({
  ...{ id: id(number), name: `やること ${String(number)}`, every: 1, unit: 'month' },
  ...part,
});
const done = (number: number, on: string, part: Partial<CareRecord> = {}): CareRecord => ({
  ...{ id: id(number), taskId: id(1), on: day(on) },
  ...part,
});
const car = (part: object = {}): Product => ({
  ...{ format: 1, kind: 'car', name: '架空の車', warranties: [], documents: [], editedAt: 1 },
  ...part,
});
const entry = (product: Product): ProductEntry => ({
  ...{ id: product.name, vaultId: 'mine', createdBy: null, version: 1, generation: 1 },
  ...{ locked: null, waiting: null, unsentFiles: [], expired: [], deletedAt: null, product },
});

describe('入力の読み方', () => {
  it.each([
    ['every', { every: '2週', unit: 'month' }],
    ['every', { every: '6か月', unit: 'week' }],
    ['every', { every: '5000km', unit: 'month' }],
    ['distance', { distance: '6か月' }],
  ])('欄と違う単位を打ったら、数だけを取り出して保存しない (%s: %o)', (mistake, part) => {
    const input = { ...careTaskFields(), name: '洗車', ...part };
    expect(careTaskMistake(input, TODAY)).toBe(mistake);
  });
});

describe('買ってからの距離', () => {
  const careLog = [done(11, '2026-12-01', { odometer: 46_530 })];

  it.each([-5000, 0.5])('買ったときの距離が範囲を外れていたら (%s)、計算に使わない', (odometer) => {
    const product = car({ vehicle: { odometer }, careLog });
    expect(drivenSince(product, TODAY)).toBeUndefined();
  });
});

describe('ほかの経路で入った、決まりを外れた値', () => {
  it.each(['constructor', 'toString', '__proto__', 'hasOwnProperty', 'fortnight', ''])(
    '知らない単位 %j は、中身を出さずに「分からない単位」とする',
    (unit) => {
      expect(intervalTexts({ id: 'a', name: 'a', every: 2, unit })).toEqual([
        '2 （分からない単位）ごと',
      ]);
    },
  );

  const broken = car({
    care: [
      task(1, { every: 1e21, unit: 'fortnight', distance: -5 }),
      { id: LONG_ID, name: '長い ID のやること', every: -1, unit: 'week', 後の版: 1 } as CareTask,
    ],
    careLog: [
      done(11, '2026-10-01', { price: -1, odometer: 1.5, 後の版: 2 } as Partial<CareRecord>),
      done(12, '2026-11-01', { taskId: id(99), price: 1e15, odometer: 99_999_999 }),
      { id: LONG_ID, taskId: LONG_ID, on: day('2026-12-01'), shop: 'あ'.repeat(500) },
    ],
    vehicle: { tank: -1, fuel: 'hydrogen', odometer: 1e12, tire: 'あ'.repeat(500), 後の版: 3 },
    vehicleNumbers: { plate: 'x'.repeat(500), 後の版: 4 },
  });

  let server: FakeLibraryServer;
  let account: LibraryAccount;
  let library: Library;
  let productId: string;
  const product = () => only(library).product as Product;

  beforeEach(async () => {
    server = new FakeLibraryServer();
    account = await newAccount('hanako');
    library = await new FakeDevice(server, ['hanako']).open(account);
    const saved = await library.edit().save({ ...newInput('car', TODAY), name: '架空の車' });
    if (saved.status !== 'saved') throw new Error(saved.status);
    productId = saved.id;
    await flush(library);
    await server.write(account, productId, 2, JSON.stringify(broken));
    await library.sync({ fresh: true });
  });

  it('画面の並びと文を作っても落ちない', async () => {
    const entries = library.state().entries;
    expect(() => listSoon(entries, TODAY)).not.toThrow();
    expect(() => hasNotice(entries)).not.toThrow();
    expect(() => search(listProducts(entries, TODAY), 'やること')).not.toThrow();
    expect(() => drivenSince(product(), TODAY)).not.toThrow();
    expect(() => vehicleRows(product().vehicle)).not.toThrow();
    for (const each of product().care ?? []) {
      expect(() => doneFields(product(), each.id, TODAY)).not.toThrow();
    }
    const { csv } = await exportedBy(
      exportProducts(personalOnly([{ id: productId, product: product() }]), 1, () => {
        throw new Error('ファイルはない');
      }),
    );
    expect(csv).toContain('消したやること');
    expect(csv).not.toContain('NaN');
    expect(csv).not.toContain('undefined');
  });

  it('やることの名前だけを直せる', async () => {
    for (const taskId of [id(1), LONG_ID]) {
      const seen = seenCare(product(), taskId);
      if (!seen) throw new Error('やることがない');
      const input = { ...careTaskFields(seen.task), name: '直した名前' };
      const changed = toCareTask(taskId, input, TODAY, seen.task);
      if (!changed) throw new Error('入力が断られた');
      expect(await library.entries.editCareTask(productId, seen, changed)).toBeNull();
    }
    expect(product().care?.[0]).toMatchObject({ every: 1e21, unit: 'fortnight', distance: -5 });
    expect(product().care?.[1]).toMatchObject({ every: -1, 後の版: 1 });
  });

  it('記録のメモだけを直せる。指すやることが消えていても直せる', async () => {
    for (const recordId of [id(11), id(12), LONG_ID]) {
      const seen = product().careLog?.find((each) => each.id === recordId);
      if (!seen) throw new Error('記録がない');
      const input = { ...careRecordFields(seen), note: '直したメモ' };
      const changed = toCareRecord(seen, input, TODAY, seen);
      if (!changed) throw new Error(`入力が断られた ${recordId}`);
      expect(await library.entries.editCareRecord(productId, seen, changed)).toBeNull();
    }
    expect(product().careLog?.[0]).toMatchObject({ price: -1, odometer: 1.5, 後の版: 2 });
    expect(product().careLog?.[1]).toMatchObject({ price: 1e15, odometer: 99_999_999 });
  });

  it('車両情報の 1 つの欄だけを直せる', async () => {
    const before = product();
    const input = { ...vehicleFields(before), oil: '0W-20' };
    expect(vehicleMistake(input, before)).toBeNull();
    const entered = toVehicle(input, before);
    if (!entered) throw new Error('入力が断られた');
    expect(await library.entries.editVehicle(productId, seenVehicle(before), entered)).toBeNull();
    expect(product().vehicle).toEqual({ ...before.vehicle, oil: '0W-20' });
    expect(product().vehicleNumbers).toEqual(before.vehicleNumbers);
  });

  it('壊れた値の記録も、消せる', async () => {
    const seen = seenCare(product(), LONG_ID);
    if (!seen) throw new Error('やることがない');
    expect(await library.entries.removeCareTask(productId, seen)).toBeNull();
    for (const each of product().careLog ?? []) {
      expect(await library.entries.removeCareRecord(productId, each)).toBeNull();
    }
    expect(product()).not.toHaveProperty('careLog');
  });
});

describe('同時に動かす・つながらない', () => {
  let server: FakeLibraryServer;
  let account: LibraryAccount;
  let device: FakeDevice;
  let library: Library;
  let productId: string;
  const product = (of = library) => only(of).product as Product;
  const seenOf = (of = library, taskId = id(1)) => {
    const seen = seenCare(product(of), taskId);
    if (!seen) throw new Error('やることがない');
    return seen;
  };

  beforeEach(async () => {
    server = new FakeLibraryServer();
    account = await newAccount('hanako');
    device = new FakeDevice(server, ['hanako']);
    library = await device.open(account);
    const saved = await library.edit().save({ ...newInput('car', TODAY), name: '架空の車' });
    if (saved.status !== 'saved') throw new Error(saved.status);
    productId = saved.id;
    expect(await library.entries.addCareTask(productId, task(1))).toBeNull();
    await flush(library);
  });

  async function tab() {
    const other = device.tab();
    other.open(account);
    await other.sync();
    await device.idle();
    return other;
  }

  it('2 つのタブが同時に「やった」を押しても、1 回分', async () => {
    const other = await tab();
    const seen = seenOf();
    const results = await Promise.all([
      library.entries.addCareRecord(productId, seen, done(11, '2026-12-28')),
      other.entries.addCareRecord(productId, seen, done(12, '2026-12-28')),
    ]);
    expect([...results].sort()).toEqual(['changed', null].sort());
    await flush(library);
    expect(product().careLog).toHaveLength(1);
  });

  it('「やった」と、やることを消すのが同時でも、片方だけになり、宙に浮いた記録はできない', async () => {
    const other = await tab();
    const seen = seenOf();
    const results = await Promise.all([
      library.entries.addCareRecord(productId, seen, done(11, '2026-12-28')),
      other.entries.removeCareTask(productId, seen),
    ]);
    expect(results.filter((each) => each === null)).toHaveLength(1);
    await device.idle();
    await flush(library);
    const tasks = new Set((product().care ?? []).map((each) => each.id));
    expect((product().careLog ?? []).every(({ taskId }) => tasks.has(taskId))).toBe(true);
  });

  it('オフラインで足す・やった・直す・消すを続けても、つなぐと 1 回ずつ届く', async () => {
    server.offline = true;
    expect(
      await library.entries.addCareTask(
        productId,
        task(2),
        done(20, '2026-11-01', { taskId: id(2) }),
      ),
    ).toBeNull();
    expect(
      await library.entries.addCareRecord(productId, seenOf(), done(11, '2026-12-28')),
    ).toBeNull();
    expect(
      await library.entries.editCareTask(productId, seenOf(), task(1, { name: '直した' })),
    ).toBeNull();
    const [record] = seenOf().records;
    if (!record) throw new Error('記録がない');
    expect(
      await library.entries.editCareRecord(productId, record, { ...record, price: 500 }),
    ).toBeNull();
    expect(await library.entries.removeCareTask(productId, seenOf(library, id(2)))).toBeNull();
    const before = product();
    const entered = toVehicle({ ...vehicleFields(before), plate: '架空 300' }, before);
    if (!entered) throw new Error('入力が断られた');
    expect(await library.entries.editVehicle(productId, seenVehicle(before), entered)).toBeNull();
    server.offline = false;
    await library.sync({ resend: true });
    await flush(library);
    expect(library.state().unsent).toBe(0);
    const other = await new FakeDevice(server, ['hanako']).open(account);
    expect(product(other).care).toEqual([task(1, { name: '直した' })]);
    expect(product(other).careLog).toEqual([done(11, '2026-12-28', { price: 500 })]);
    expect(product(other).vehicleNumbers).toEqual({ plate: '架空 300' });
  });

  it.each(['trouble', 'daily-limit', 'unreachable'] as const)(
    '送信が %s で失敗しても、「やった」は後で 1 回だけ送られる',
    async (code) => {
      server.fail('put', code);
      expect(
        await library.entries.addCareRecord(productId, seenOf(), done(11, '2026-12-28')),
      ).toBeNull();
      await library.flush();
      await library.sync({ resend: true });
      await flush(library);
      expect(library.state().unsent).toBe(0);
      expect(product().careLog).toHaveLength(1);
    },
  );

  it('応答だけを失っても、「やった」は 2 回にならない', async () => {
    server.lose('put');
    expect(
      await library.entries.addCareRecord(productId, seenOf(), done(11, '2026-12-28')),
    ).toBeNull();
    await library.flush();
    await library.sync({ resend: true });
    await flush(library);
    expect(library.state().unsent).toBe(0);
    expect(product().careLog).toHaveLength(1);
  });

  it('大きすぎる記録でも、消すことはできる。増やすのは断る', async () => {
    const json = JSON.stringify({
      ...product(),
      careLog: [done(11, '2026-12-01')],
      知らない項目: 'あ'.repeat(10_600),
    });
    expect(new TextEncoder().encode(json).length).toBeGreaterThan(MAX_LIVE_RECORD_BYTES);
    await server.write(account, productId, 2, json);
    await library.sync({ fresh: true });
    expect(await library.entries.addCareRecord(productId, seenOf(), done(12, '2026-12-28'))).toBe(
      'too-large',
    );
    expect(await library.entries.addCareTask(productId, task(3))).toBe('too-large');
    const [first] = product().careLog ?? [];
    expect(first && (await library.entries.removeCareRecord(productId, first))).toBeNull();
  });

  it('エージェントの印は、画面で直したメンテと車両情報の分だけ消える', async () => {
    const unchecked = [`care:${id(1)}`, `careLog:${id(11)}`, `careLog:${id(12)}`, 'vehicle'];
    const marked = {
      ...product(),
      careLog: [done(11, '2026-12-01'), done(12, '2026-12-02')],
      vehicle: { oil: '0W-20' },
      agent: { name: '架空のエージェント', at: 9, action: 'edited', unchecked },
    };
    await server.write(account, productId, 2, JSON.stringify(marked));
    await library.sync({ fresh: true });
    expect(uncheckedText(product())).toBe('車両情報、メンテ 1 つ、メンテの記録 2 つ');
    const [first] = product().careLog ?? [];
    expect(first && (await library.entries.editCareRecord(productId, first, first))).toBeNull();
    expect(uncheckedItems(product())).toEqual([`care:${id(1)}`, `careLog:${id(12)}`, 'vehicle']);
    const before = product();
    const entered = toVehicle({ ...vehicleFields(before), oil: '5W-30' }, before);
    if (!entered) throw new Error('入力が断られた');
    expect(await library.entries.editVehicle(productId, seenVehicle(before), entered)).toBeNull();
    expect(uncheckedItems(product())).toEqual([`care:${id(1)}`, `careLog:${id(12)}`]);
    expect(await library.confirm(only(library))).toBeNull();
    expect(uncheckedItems(product())).toEqual([]);
  });

  it('画面から入れた車両情報と記録が 2 台で重なると、値を文にして選べる', async () => {
    const second = new FakeDevice(server, ['hanako']);
    const other = await second.open(account);
    server.offline = true;
    for (const [each, oil, plate] of [
      [library, '0W-20', '架空 300'],
      [other, '5W-30', '架空 500'],
    ] as const) {
      const before = product(each);
      const entered = toVehicle({ ...vehicleFields(before), oil, plate }, before);
      if (!entered) throw new Error('入力が断られた');
      expect(await each.entries.editVehicle(productId, seenVehicle(before), entered)).toBeNull();
    }
    server.offline = false;
    for (const each of [library, other]) {
      await each.sync({ resend: true });
      await flush(each);
    }
    // 後から送ったほうに、重なりが出る
    const waiting = [library, other]
      .map((each) => only(each).waiting)
      .find((each) => each?.step === 'choose');
    if (waiting?.step !== 'choose') throw new Error('重なりがない');
    const texts = waiting.conflicts.flatMap((conflict) => [
      sideText(conflict, 'mine', waiting.mine, waiting.theirs),
      sideText(conflict, 'theirs', waiting.theirs, waiting.mine),
    ]);
    expect(texts.sort()).toEqual(
      ['オイルの粘度 0W-20', 'オイルの粘度 5W-30', 'ナンバー 架空 300', 'ナンバー 架空 500'].sort(),
    );
  });
});

describe('書き出しと検索', () => {
  const CSV_FORMULA = /(^|,)"?[=+\-@＝＋－＠\t\r]/;

  /** 引用符の中の区切りを読んで、CSV の欄に分ける */
  const cells = (csv: string): string[] =>
    [...csv.matchAll(/"((?:[^"]|"")*)"|([^,"\r\n]+)/g)].map((match) => match[1] ?? match[2] ?? '');

  it('式の形の名前・店・番号・車両情報は、欄の先頭で式にならない', async () => {
    const evil = '=HYPERLINK("http://example.invalid")';
    const product = car({
      care: [task(1, { name: evil })],
      careLog: [done(11, '2026-12-01', { shop: '+1+1', note: '@SUM(A1)' })],
      vehicle: { tire: '=1+1', color: '-1' },
      vehicleNumbers: { plate: '=cmd', chassis: '+81' },
    });
    const { csv } = await exportedBy(
      exportProducts(personalOnly([{ id: 'r1', product }]), 1, () => {
        throw new Error('ファイルはない');
      }),
    );
    for (const cell of cells(csv)) expect(cell).not.toMatch(CSV_FORMULA);
    expect(cells(csv)).toContain(`'=HYPERLINK(""http://example.invalid"") 1 か月ごと`);
  });

  it('名前と店の改行や向きを変える文字は、1 行にする', async () => {
    const product = car({
      care: [task(1, { name: '洗車\n=1\u202E' })],
      careLog: [done(11, '2026-12-01', { shop: '店\r\n二\u2028三' })],
      vehicle: { oil: 'a\nb' },
      vehicleNumbers: { plate: 'c\nd' },
    });
    const { csv } = await exportedBy(
      exportProducts(personalOnly([{ id: 'r1', product }]), 1, () => {
        throw new Error('ファイルはない');
      }),
    );
    for (const text of ['洗車 =1  1 か月ごと', '店 二 三', 'オイルの粘度 a b', 'ナンバー c d']) {
      expect(csv).toContain(text);
    }
  });

  it('番号は、一部でも全角でも、検索で見つからない', () => {
    const product = car({
      vehicleNumbers: { plate: '架空 300 あ 00-01', chassis: 'KAKU-0000001' },
    });
    const items = listProducts([entry(product)], TODAY);
    for (const word of ['kaku', 'ＫＡＫＵ', '0000001', '300 あ', 'ナンバー']) {
      expect(search(items, word), word).toHaveLength(0);
    }
  });
});
