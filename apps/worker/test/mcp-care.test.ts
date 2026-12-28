// 定期メンテと車両情報を、読む・探す・足す・直す道具 (docs/care.md の「エージェント」)。中身は架空のもの
import type { CalendarDate, CareRecord, CareTask, Vehicle } from '@torisetsu/domain/library';
import { describe, expect, it } from 'vitest';
import {
  addProduct,
  Agent,
  connect,
  type Found,
  newProduct,
  openRecord,
  setUp,
} from './support/mcp.ts';

// テストの「今日」は 2026-12-26 (日本の 12 時)
const [OIL, WASH, WIPER] = ['00000000000a', '00000000000b', '00000000000c'];
const [FIRST, SECOND] = ['10000000000a', '10000000000b'];
const care: CareTask[] = [
  { id: OIL, name: 'オイル交換', every: 6, unit: 'month', distance: 5000, notice: [30] },
  { id: WASH, name: '洗車', every: 1, unit: 'week' },
  { id: WIPER, name: 'ワイパー' },
];
const day = (on: string) => on as CalendarDate;
const careLog: CareRecord[] = [
  {
    id: FIRST,
    taskId: OIL,
    on: day('2026-06-30'),
    price: 5500,
    shop: '架空の店',
    odometer: 10_000,
  },
  { id: SECOND, taskId: WASH, on: day('2026-12-25'), note: '手洗い' },
];
const vehicle: Vehicle = { color: '白', tire: '155/65R14', tank: 30, odometer: 50 };
const car = { kind: 'car', name: '架空の車', care, careLog, vehicle };

interface Changed {
  readonly updated: boolean;
  readonly added: boolean;
  readonly message?: string;
  readonly product: Found['products'][number] & { readonly version: number };
}

async function start(fields: object = {}) {
  const made = await setUp();
  const { server, browser, account, library, agent } = made;
  const deleter = new Agent(server, (await connect(browser, account, { canDelete: true })).text);
  const add = (more: object = {}) => addProduct(library, account, { ...car, ...fields, ...more });
  const id = await add();
  const update = (input: object, by = deleter) =>
    by.read<Changed>('update_product', { id, version: 1, ...input });
  const refusalOf = async (input: object, by = deleter, name = 'update_product') => {
    const target = name === 'update_product' ? { id, version: 1 } : {};
    const { text, isError } = await by.result(name, { ...target, ...input });
    expect(isError).toBe(true);
    return text;
  };
  return { ...made, agent, deleter, add, id, update, refusalOf };
}

describe('読む・探す', () => {
  it('やること・目安・最後にやった日・記録・車両情報を返す。知らせる日は返さない', async () => {
    const { agent, id } = await start();
    const found = await agent.read<Record<string, unknown>>('get_product', { id });
    const [oil, wash, wiper] = care.map(({ id: taskId, name, every, unit, distance }) => ({
      ...{ id: taskId, name },
      ...(every !== undefined && { every, unit }),
      ...(distance !== undefined && { distance }),
    }));
    expect(found.care).toEqual([
      {
        ...oil,
        outlook: {
          ...{ status: 'soon', dueOn: '2026-12-30', daysLeft: 4 },
          ...{ by: 'date', lastOn: '2026-06-30' },
        },
      },
      {
        ...wash,
        outlook: {
          ...{ status: 'later', dueOn: '2027-01-01', daysLeft: 6 },
          ...{ by: 'date', lastOn: '2026-12-25' },
        },
      },
      { ...wiper, outlook: { status: 'unscheduled' } },
    ]);
    expect(found.careLog).toEqual([...careLog].reverse());
    expect(found.vehicle).toEqual(vehicle);
  });

  it('記録は、新しいものから 20 個だけ返す', async () => {
    const many = Array.from({ length: 25 }, (_, index) => ({
      ...{ id: `1000000000${String(index + 10)}`, taskId: WASH },
      on: `2026-10-${String(index + 1).padStart(2, '0')}`,
    }));
    const { agent, id } = await start({ careLog: many });
    const found = await agent.read<{ careLog: CareRecord[] }>('get_product', { id });
    expect(found.careLog).toEqual([...many].reverse().slice(0, 20));
  });

  it('知らない項目は返さず、手放したものには目安が付かない', async () => {
    const { agent, id } = await start({
      disposedOn: '2026-12-01',
      care: [{ ...care[0], later: 'QQ' }],
      careLog: [{ ...careLog[0], later: 'QQ' }],
      vehicle: { ...vehicle, later: 'QQ' },
    });
    const { text } = await agent.result('get_product', { id });
    expect(text).not.toMatch(/QQ|outlook/);
    expect(text).toContain('オイル交換');
    expect((await agent.read('find_products', { careSoon: true })).products).toEqual([]);
  });

  it('「そろそろやること」のあるものだけに絞れ、近い順に付く', async () => {
    const { agent, id, add } = await start({
      careLog: [{ ...careLog[0] }, { ...careLog[1], on: '2026-12-01' }],
    });
    const expected = [
      { id: WASH, name: '洗車', dueOn: '2026-12-08' },
      { id: OIL, name: 'オイル交換', dueOn: '2026-12-30' },
    ];
    await add({ name: 'まだ', careLog: [careLog[1]] });
    await add({ name: '記録がない', careLog: undefined });
    const { products } = await agent.read('find_products', { careSoon: true });
    expect(products.map((each) => [each.id, each.careSoon])).toEqual([[id, expected]]);
    expect((await agent.read('find_products', {})).products).toHaveLength(3);
  });
});

it('上限を超えて記録の入った車でも、新しい 60 個だけで目安を出す', async () => {
  const at = (index: number) =>
    day(new Date(Date.UTC(2025, 0, 1 + index)).toISOString().slice(0, 10));
  // 古いほうの 1 つだけが、距離の間隔のあるやることの記録
  const many = Array.from({ length: 200 }, (_, index) => ({
    ...{ id: String(index).padStart(12, '0'), taskId: index === 0 ? OIL : WASH },
    ...{ on: at(index), odometer: index * 40 },
  }));
  const { agent, id } = await start({ careLog: many });
  const { products } = await agent.read('find_products', { careSoon: true });
  expect(products[0]?.careSoon).toEqual([{ id: WASH, name: '洗車', dueOn: '2025-07-26' }]);
  const found = await agent.read<{ care: unknown[] }>('get_product', { id });
  expect(found.care).toHaveLength(3);
});

it('上限を超えて給油の入った車でも、新しい 60 個だけで目安を出す', async () => {
  const at = (index: number) =>
    day(new Date(Date.UTC(2025, 0, 1 + index)).toISOString().slice(0, 10));
  const fuel = Array.from({ length: 200 }, (_, index) => ({
    ...{ id: String(index).padStart(12, '0'), on: at(index), odometer: index * 40 },
  })).reverse();
  const done = { id: FIRST, taskId: OIL, on: at(0), odometer: 0 };
  const { agent } = await start({ care: care.slice(0, 1), careLog: [done], fuel });
  const { products } = await agent.read('find_products', { careSoon: true });
  // 5,000 km は 125 日目だが、残るのは 140 日目から
  expect(products[0]?.careSoon).toEqual([{ id: OIL, name: 'オイル交換', dueOn: '2025-05-21' }]);
});

describe('足す', () => {
  it('やることと車両情報を入れて登録でき、印が付く。大きさは変えない', async () => {
    const { account, agent } = await start();
    const tasks = [{ name: 'オイル交換', every: 6, unit: 'month', distance: 5000 }];
    const { product } = await agent.read<Changed>('add_product', {
      ...{ kind: 'car', name: '新しい乗り物', care: tasks, vehicle: { fuel: 'regular' } },
    });
    const saved = await openRecord(account, product.id);
    const [task] = saved.care ?? [];
    expect(task?.id).toMatch(/^[0-9a-f]{12}$/);
    expect(saved).toMatchObject({ care: tasks, vehicle: { fuel: 'regular' } });
    expect(saved.agent?.unchecked).toEqual(['name', 'vehicle', `care:${String(task?.id)}`]);
    expect(product).toMatchObject({ care: [{ outlook: { status: 'unrecorded' } }] });
  });

  it('種類に合わない項目・同じ名前・片方だけの間隔・空の値は断る', async () => {
    const { agent, refusalOf } = await start();
    const wrong: readonly (readonly [object, string])[] = [
      [{ kind: 'home', vehicle: { color: '白' } }, 'この kind には'],
      [{ kind: 'home', care: [{ name: '床', distance: 1 }] }, 'この kind には'],
      [{ care: [{ name: '洗車' }] }, 'この kind には'],
      [{ kind: 'car', care: [{ name: '洗車' }, { name: '洗 車' }] }, '同じ名前'],
      [{ kind: 'car', care: [{ name: '洗車', every: 1 }] }, 'every と unit は一緒に'],
      [{ kind: 'car', care: [{ name: '洗車', every: 121, unit: 'month' }] }, 'まで'],
      [{ kind: 'car', vehicle: { tank: 0 } }, 'tank'],
      [{ kind: 'car', vehicle: { firstRegistered: '2026-13' } }, 'firstRegistered'],
      [{ kind: 'car', vehicle: { fuel: 'water' } }, 'fuel'],
      [{ kind: 'car', vehicle: { color: ' ' } }, 'color'],
      [{ kind: 'car', vehicle: { note: 'a' } }, 'vehicle は'],
    ];
    for (const [input, problem] of wrong) {
      expect(await refusalOf({ name: '新しい', ...input }, agent, 'add_product')).toContain(
        problem,
      );
    }
  });
});

describe('直す', () => {
  it('やることを直し、足す。知らせる日・記録・知らない項目は残り、変えた所だけに印が付く', async () => {
    const [oil, ...rest] = care;
    const { account, agent, id, update } = await start({ care: [{ ...oil, later: 1 }, ...rest] });
    const changes = [
      { id: OIL, every: 12, unit: 'month' },
      { name: 'バッテリー', every: 36, unit: 'month' },
    ];
    expect((await update({ care: changes }, agent)).updated).toBe(true);
    const saved = await openRecord(account, id);
    const battery = saved.care?.at(-1);
    expect(saved.care).toEqual([
      { ...oil, later: 1, every: 12 },
      ...rest,
      { ...changes[1], id: battery?.id },
    ]);
    expect(saved.careLog).toEqual(careLog);
    expect(saved.agent?.unchecked).toEqual([`care:${OIL}`, `care:${String(battery?.id)}`]);
    // 送り直しても増えない
    expect((await update({ care: changes }, agent)).message).toContain('変わりなし');
  });

  it('同じ名前のやることは、足すのも、名前を変えるのも断る', async () => {
    const { refusalOf } = await start();
    for (const change of [{ name: '洗 車' }, { id: OIL, name: '洗車' }]) {
      expect(await refusalOf({ care: [change] })).toContain('同じ名前のやること');
    }
  });

  it('記録を直す。先の日付と、ない ID と、家の走行距離は断る', async () => {
    const { account, id, add, update, refusalOf } = await start();
    const change = { id: SECOND, taskId: WIPER, on: '2026-12-20', price: 800, note: null };
    await update({ careLog: [change] });
    const saved = await openRecord(account, id);
    expect(saved.careLog).toEqual([
      careLog[0],
      { id: SECOND, taskId: WIPER, on: '2026-12-20', price: 800 },
    ]);
    expect(saved.agent?.unchecked).toEqual([`careLog:${SECOND}`]);
    const missing = 'ffffffffffff';
    const at2 = { version: 2 };
    expect(await refusalOf({ ...at2, careLog: [{ id: SECOND, on: '2026-12-27' }] })).toContain(
      '先の日付',
    );
    for (const input of [
      { careLog: [{ id: missing, price: 1 }] },
      { careLog: [{ id: SECOND, taskId: missing }] },
      { care: [{ id: missing, name: 'a' }] },
    ]) {
      expect(await refusalOf({ ...at2, ...input })).toContain('この製品にない id');
    }
    const home = await add({ kind: 'home', vehicle: undefined });
    const odometer = { id: home, careLog: [{ id: SECOND, odometer: 1 }] };
    expect(await refusalOf(odometer)).toContain('distance と odometer');
  });

  it('消すことと空にすることには「削除」が要り、やることを消すと記録も消える', async () => {
    const { account, agent, id, update, refusalOf } = await start();
    const emptying = [
      { removeCareIds: [OIL] },
      { removeCareLogIds: [FIRST] },
      { care: [{ id: OIL, every: null, unit: null }] },
      { careLog: [{ id: FIRST, shop: null }] },
      { vehicle: null },
      { vehicle: { color: null } },
    ];
    for (const input of emptying) {
      expect(await refusalOf(input, agent)).toContain('「削除」の許可がありません');
    }
    await update({ removeCareIds: [OIL], vehicle: { color: null, oil: '0W-20' } });
    const saved = await openRecord(account, id);
    expect([saved.care, saved.careLog]).toEqual([care.slice(1), careLog.slice(1)]);
    expect(saved.vehicle).toEqual({ tire: '155/65R14', tank: 30, odometer: 50, oil: '0W-20' });
    await update({
      ...{ version: 2, vehicle: null, removeCareLogIds: [SECOND] },
      care: [{ id: WASH, every: null, unit: null }],
    });
    const last = await openRecord(account, id);
    expect(last).not.toHaveProperty('vehicle');
    expect(last).not.toHaveProperty('careLog');
    expect(last.care).toEqual([{ id: WASH, name: '洗車' }, care[2]]);
  });

  it('上限いっぱいの車でも、記録を短くしながらやることを足して、差し引きで小さくなれば書ける', async () => {
    const { account, add, deleter } = await start();
    const fields = { careLog: [{ ...careLog[0], note: '長'.repeat(100) }] };
    const json = JSON.stringify(newProduct({ ...car, ...fields, future: '' }));
    const room = 31 * 1024 - 29 - new TextEncoder().encode(json).length;
    const id = await add({ ...fields, future: 'x'.repeat(room) });
    const { updated } = await deleter.read<Changed>('update_product', {
      ...{ id, version: 1 },
      careLog: [{ id: FIRST, note: '短' }],
      care: [{ name: '床みがき' }],
    });
    expect(updated).toBe(true);
    expect((await openRecord(account, id)).care).toHaveLength(4);
  });

  it('1 度に直せるのは 5 個まで。同じ ID は 2 度使えない', async () => {
    const { refusalOf } = await start();
    const six = Array.from({ length: 6 }, (_, index) => ({ name: `項目 ${String(index)}` }));
    expect(await refusalOf({ care: six })).toContain('5 個まで');
    const twice = { id: FIRST, price: 1 };
    expect(await refusalOf({ careLog: [twice, twice] })).toContain('1 回だけ');
    expect(await refusalOf({ careLog: [twice], removeCareLogIds: [FIRST] })).toContain('1 回だけ');
  });
});

it('見えない文字は、返すときも入れるときも落とす', async () => {
  const hidden = 'オイル\u200B交換\u{E0041}';
  const { agent, id, update } = await start({ care: [{ id: OIL, name: hidden }] });
  expect((await agent.result('get_product', { id })).text).toContain('"オイル交換"');
  // 見せた形のまま送り返されても、変えない
  expect((await update({ care: [{ id: OIL, name: 'オイル交換' }] })).message).toContain(
    '変わりなし',
  );
  const made = await agent.read<{ record: CareRecord }>('record_care', {
    ...{ id, taskId: OIL, shop: '架空\u202Eの\u200B店' },
  });
  expect(made.record.shop).toBe('架空 の店');
});
