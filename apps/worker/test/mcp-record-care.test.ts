// 車と家の、やった記録を足す道具 (docs/stage-4.md の「やった記録を足す」)。中身は架空のもの
import type { CareRecord, CareTask } from '@torisetsu/domain/library';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { AGENT_PAGE } from '../src/contexts/library/application/limits.ts';
import { addShared, noticesOf, openShared, setUpShared } from './support/agent-shared.ts';
import {
  addProduct,
  Agent,
  beforeWrite,
  connect,
  newProduct,
  openRecord,
  sealProduct,
  setUp,
} from './support/mcp.ts';
import { meteredD1 } from './support/metered.ts';

// テストの「今日」は 2026-12-26 (日本の 12 時)
const TODAY = '2026-12-26';
const [OIL, WASH] = ['00000000000a', '00000000000b'];
const care: CareTask[] = [
  { id: OIL, name: 'オイル交換', every: 6, unit: 'month', distance: 5000 },
  { id: WASH, name: '洗車' },
];

interface Recorded {
  readonly recorded: boolean;
  readonly taskCreated?: boolean;
  readonly record: CareRecord;
  readonly task: CareTask & { readonly outlook: object };
  readonly tasks: CareTask[];
  readonly product: { readonly id: string; readonly version: number };
  readonly candidates: { readonly id: string }[];
  readonly duplicates: CareRecord[];
  readonly odometerMismatch: object;
  readonly message: string;
  readonly cursor?: string;
}

async function start(overrides?: Parameters<typeof setUp>[0]) {
  const made = await setUp(overrides);
  const { agent, account, library } = made;
  const add = (name: string, fields: object = {}) =>
    addProduct(library, account, { kind: 'car', name, care, ...fields });
  const record = (input: object) => agent.read<Recorded>('record_care', input);
  const refusalOf = async (input: object) => {
    const { text, isError } = await agent.result('record_care', input);
    expect(isError).toBe(true);
    return text;
  };
  const logOf = async (id: string) => (await openRecord(account, id)).careLog ?? [];
  return { ...made, add, record, refusalOf, logOf };
}
const dump = async () =>
  JSON.stringify((await env.DB.prepare('SELECT * FROM products ORDER BY id').all()).results);

describe('記録する', () => {
  it('車とやることを名前で指すと、今日の日付で記録し、次の目安を返して、印を付ける', async () => {
    const { account, add, record } = await start();
    const id = await add('架空の車');
    await add('架空の車', { kind: undefined, care: undefined });
    const found = await record({ name: '架空の 車', task: 'ｵｲﾙ交換', price: 5500 });
    expect(found).toMatchObject({
      ...{ recorded: true, taskCreated: false },
      product: { id, version: 2 },
      record: { taskId: OIL, on: TODAY, price: 5500 },
      task: { id: OIL, outlook: { status: 'later', dueOn: '2027-06-26', lastOn: TODAY } },
    });
    const saved = await openRecord(account, id);
    expect(saved.careLog).toEqual([found.record]);
    expect(saved.care).toEqual(care);
    expect(saved.agent).toMatchObject({
      action: 'edited',
      unchecked: [`careLog:${found.record.id}`],
    });
  });

  it('ID で指せ、日付・店・走行距離・メモを入れられる', async () => {
    const { add, record, logOf } = await start();
    const id = await add('架空の車');
    const rest = { on: '2026-12-01', shop: '架空の店', odometer: 12_000, note: '一緒に点検' };
    const { record: made } = await record({ id, taskId: OIL, ...rest });
    expect(made).toEqual({ id: made.id, taskId: OIL, ...rest });
    expect(await logOf(id)).toEqual([made]);
  });

  it('家にも記録できるが、走行距離と距離の間隔は断る', async () => {
    const { add, record, refusalOf, logOf } = await start();
    const id = await add('架空の家', { kind: 'home', care: [{ id: OIL, name: '換気扇' }] });
    expect(await refusalOf({ id, task: '換気扇', odometer: 1 })).toContain('distance と odometer');
    const createTask = { distance: 100 };
    expect(await refusalOf({ id, task: '床', createTask })).toContain('distance と odometer');
    expect(await logOf(id)).toEqual([]);
    expect((await record({ name: '架空の家', task: '換気扇' })).recorded).toBe(true);
  });

  it('先の日付、車でも家でもないもの、閲覧だけのトークンは断る', async () => {
    const { server, browser, account, add, agent, refusalOf } = await start();
    const id = await add('架空の車');
    expect(await refusalOf({ id, taskId: OIL, on: '2026-12-27' })).toContain('先の日付');
    const other = await add('架空の洗剤', { kind: 'supply', care: undefined });
    expect(await refusalOf({ id: other, task: '洗車' })).toContain('車でも家でもない');
    const reader = new Agent(server, (await connect(browser, account, { canAdd: false })).text);
    const response = await reader.call('record_care', { id, taskId: OIL });
    expect(await response.text()).toContain('error');
    const wrong = [{ id }, { task: 'a' }, { id, name: 'a', task: 'a' }];
    const both = { id, taskId: OIL, task: 'a' };
    const misused = { id, taskId: OIL, createTask: {} };
    const uneven = { id, task: 'a', createTask: { every: 1 } };
    const long = { id, task: 'a', createTask: { every: 121, unit: 'month' } };
    for (const input of [...wrong, both, misused, uneven, long]) {
      expect((await agent.result('record_care', input)).text).toContain('引数が違います');
    }
  });

  it('30 回を超えると、いちばん多いやることの古いものだけが外れ、印も増え続けない', async () => {
    const { server, browser, account, add } = await start();
    const deleter = new Agent(server, (await connect(browser, account, { canDelete: true })).text);
    const washes = Array.from({ length: 29 }, (_, index) => ({
      id: `1000000000${String(index + 10)}`,
      ...{ taskId: WASH, on: `2026-11-${String(index + 1).padStart(2, '0')}` },
    }));
    const oil = { id: '200000000000', taskId: OIL, on: '2020-01-01' };
    const id = await add('架空の車', { careLog: [oil, ...washes] });
    const { record: made } = await deleter.read<Recorded>('record_care', { id, taskId: WASH });
    const saved = await openRecord(account, id);
    expect(saved.careLog).toEqual([oil, ...washes.slice(1), made]);
    expect(saved.agent?.unchecked).toEqual([`careLog:${made.id}`]);
  });
});

describe('書かずに返す', () => {
  it('車が決まらなければ候補を、なければ「ない」を返し、車は作らない', async () => {
    const { add, record } = await start();
    const ids = [await add('架空の車'), await add('別の車', { nickname: '架空の車' })];
    const before = await dump();
    const input = { task: '洗車', createTask: {} };
    const both = await record({ name: '架空の車', ...input });
    expect([both.recorded, both.candidates.map(({ id }) => id)]).toEqual([false, ids]);
    const similar = await record({ name: '架空の', ...input });
    expect(similar.candidates.map(({ id }) => id)).toEqual(ids);
    const missing = await record({ name: '知らない乗り物', ...input });
    expect([missing.recorded, missing.message]).toEqual([
      false,
      expect.stringContaining('add_product'),
    ]);
    expect(await dump()).toBe(before);
  });

  it('やることが決まらなければ、似たものを返し、createTask があっても作らない', async () => {
    const { add, record } = await start();
    const twins = [
      { id: OIL, name: 'オイル交換' },
      { id: WASH, name: 'オイル 交換' },
    ];
    const id = await add('架空の車', { care: twins });
    const before = await dump();
    for (const task of ['オイル交換', 'オイル']) {
      const found = await record({ id, task, createTask: {} });
      expect([found.recorded, found.tasks]).toEqual([false, twins]);
    }
    expect(await dump()).toBe(before);
    expect((await record({ id, taskId: 'ffffffffffff' })).message).toContain('まだありません');
  });

  it('やることがなければ、いまあるものを返し、createTask を付けると、記録と一緒に 1 回で書く', async () => {
    const { account, add, record } = await start();
    const id = await add('架空の車');
    const input = { id, task: 'ワイパー', price: 1800 };
    const missing = await record(input);
    expect([missing.recorded, missing.tasks]).toEqual([false, care]);
    const createTask = { every: 12, unit: 'month' };
    const made = await record({ ...input, createTask });
    expect(made).toMatchObject({
      ...{ recorded: true, taskCreated: true, product: { version: 2 } },
      task: { name: 'ワイパー', ...createTask, outlook: { dueOn: '2027-12-26' } },
    });
    const saved = await openRecord(account, id);
    expect(saved.care).toEqual([...care, { id: made.task.id, name: 'ワイパー', ...createTask }]);
    expect(saved.agent?.unchecked).toEqual([`care:${made.task.id}`, `careLog:${made.record.id}`]);
    // 送り直しても、やることも記録も増えない
    const again = await record({ ...input, createTask });
    expect([again.recorded, again.duplicates]).toEqual([false, [made.record]]);
    expect(await openRecord(account, id)).toEqual(saved);
  });

  it('やることが 12 個あれば、作らずに断る', async () => {
    const { add, refusalOf } = await start();
    const many = Array.from({ length: 12 }, (_, index) => ({
      ...{ id: `1000000000${String(index + 10)}`, name: `項目${String(index + 10)}` },
    }));
    const id = await add('架空の車', { care: many });
    expect(await refusalOf({ id, task: '洗車', createTask: {} })).toContain('12 個まで');
  });

  it('同じ日の記録があれば返し、別の 1 回だと確かめた ID を渡すと足す。送り直すとまた止まる', async () => {
    const { server, add, record, logOf } = await start();
    server.time = Date.UTC(2026, 11, 26, 14, 50, 0);
    const id = await add('架空の車');
    const first = await record({ id, taskId: WASH, price: 500 });
    // 金額が違っても、同じ日の同じやることなら確かめる。ほかのやることは止めない
    expect((await record({ id, taskId: WASH, price: 700 })).duplicates).toEqual([first.record]);
    expect((await record({ id, taskId: OIL })).recorded).toBe(true);
    // 日付が変わってすぐの送り直し
    server.time += 20 * 60_000;
    expect((await record({ id, taskId: WASH, price: 500 })).duplicates).toEqual([first.record]);
    const other = { id, taskId: WASH, on: TODAY, notDuplicateOf: [first.record.id] };
    expect((await record(other)).recorded).toBe(true);
    expect((await record(other)).duplicates).toHaveLength(2);
    expect(await logOf(id)).toHaveLength(3);
  });

  it('つじつまの合わない走行距離は、確かめるまで書かない', async () => {
    const { add, record, logOf } = await start();
    const last = { id: '200000000000', taskId: OIL, on: '2026-12-01', odometer: 30_000 };
    const id = await add('架空の車', { careLog: [last] });
    for (const odometer of [3000, 300_000]) {
      const found = await record({ id, taskId: OIL, odometer });
      expect(found).toMatchObject({
        recorded: false,
        odometerMismatch: { on: '2026-12-01', odometer: 30_000 },
      });
    }
    expect(await logOf(id)).toEqual([last]);
    const checked = await record({ id, taskId: OIL, odometer: 3000, odometerChecked: true });
    expect([checked.recorded, await logOf(id)]).toEqual([true, [last, checked.record]]);
  });
});

describe('エージェントに見せない給油', () => {
  const fills = Array.from({ length: 12 }, (_, index) => ({
    ...{ id: `3000000000${String(index + 10)}`, quantity: 30 },
    on: `2026-${index < 2 ? '01' : '11'}-${String(index + 1).padStart(2, '0')}`,
    odometer: index < 2 ? 54_321 : 10_000 + index * 100,
  }));

  it('直近 10 回より古い給油とは比べず、日付と距離も返さない', async () => {
    const { agent, add } = await start();
    const id = await add('架空の車', { fuel: fills });
    const input = { id, taskId: OIL, odometer: 12_000 };
    const { text } = await agent.result('record_care', input);
    expect(text).not.toContain('54321');
    expect(text).toContain('"recorded":true');
  });

  it('直近の給油とは比べる', async () => {
    const { add, record } = await start();
    const id = await add('架空の車', { fuel: fills });
    expect(await record({ id, taskId: OIL, odometer: 9000 })).toMatchObject({
      recorded: false,
      odometerMismatch: { on: '2026-11-12', odometer: 11_100 },
    });
  });
});

describe('重なりと大きい保管庫', () => {
  it('読んだ後にほかで記録されたら、読み直して二重を止める', async () => {
    const { server, account, library, add, record, logOf } = await start();
    const id = await add('架空の車');
    const theirs = { id: '200000000000', taskId: WASH, on: TODAY };
    beforeWrite({ server }, async (attempt) => {
      if (attempt > 1) return;
      const changed = newProduct({ kind: 'car', name: '架空の車', care, careLog: [theirs] });
      await library.write(id, 1, { record: await sealProduct(account, id, changed, 2) });
    });
    const found = await record({ name: '架空の車', task: '洗車' });
    expect([found.recorded, found.duplicates]).toEqual([false, [theirs]]);
    expect(await logOf(id)).toEqual([theirs]);
  });

  it('1 回で読めなければ続きを返し、最後まで見てから書く。引数を変えた cursor は断る', async () => {
    const { add, record, refusalOf, logOf } = await start();
    const id = await add('架空の車');
    for (let index = 0; index < AGENT_PAGE.products; index += 1) {
      await add(`別のもの ${String(index)}`, { kind: undefined, care: undefined });
    }
    const input = { name: '架空の車', task: '洗車' };
    const { recorded, cursor, candidates } = await record(input);
    expect([recorded, candidates.map((found) => found.id)]).toEqual([false, [id]]);
    for (const changes of [{ price: 1 }, { odometer: 1 }, { task: 'オイル交換' }]) {
      expect(await refusalOf({ ...input, ...changes, cursor })).toContain('はじめから');
    }
    expect((await record({ ...input, cursor })).recorded).toBe(true);
    expect(await logOf(id)).toHaveLength(1);
  });
});

it('共有の保管庫に書くと、全員に知らせる。見るだけの人のトークンでは書けない', async () => {
  const { agent, owner, vault } = await setUpShared();
  const id = await addShared(owner, { kind: 'car', name: '架空の車', care });
  const before = (await noticesOf(owner)).length;
  const found = await agent.read<Recorded>('record_care', { vault, id, taskId: WASH });
  expect(found.recorded).toBe(true);
  expect((await openShared(owner, id)).careLog).toEqual([found.record]);
  expect(await noticesOf(owner)).toHaveLength(before + 1);
});

it('書く行は、直すのと同じ。書かずに返すときと上限の後は、道具を呼んだ 1 行だけ', async () => {
  const { server, agent, add, record } = await start({ AGENT_ACCOUNT_WRITE_DAILY_LIMIT: '4' });
  const id = await add('架空の車');
  const metered = meteredD1(server.env.DB);
  (server.env as { DB: D1Database }).DB = metered.DB;
  const rowsOf = async (action: () => Promise<unknown>) => {
    const before = metered.written();
    await action();
    return metered.written() - before;
  };
  // その日の 1 行目を書く分をそろえる
  await record({ id, taskId: OIL });
  const updating = await rowsOf(() => agent.read('update_product', { id, version: 2, note: 'a' }));
  expect(await rowsOf(() => record({ id, taskId: WASH }))).toBe(updating);
  expect(await rowsOf(() => record({ id, taskId: WASH }))).toBe(1);
  expect(await rowsOf(() => record({ id, task: 'ワイパー', createTask: {} }))).toBe(updating);
  const { text } = await agent.result('record_care', { id, taskId: OIL, on: '2026-01-01' });
  expect(text).toContain('足したり直したりできる回数');
  expect(await rowsOf(() => agent.result('record_care', { id }))).toBe(0);
});
