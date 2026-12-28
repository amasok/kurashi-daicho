// リマインダーの 4 つの道具 (docs/stage-8.md の「権限」)。はじめの時刻は、日本の 2026-12-26 (土) 12:00
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import {
  addShared,
  connectShared,
  noticesOf,
  openShared,
  setUpShared,
} from './support/agent-shared.ts';
import { count } from './support/client.ts';
import {
  Agent,
  beforeWrite,
  connect,
  newProduct,
  openRecord,
  rpc,
  sealProduct,
  setUp as setUpAccount,
} from './support/mcp.ts';
import { meteredD1 } from './support/metered.ts';
import { at, complete, newSchedule, ON, rowOf, tick } from './support/signals.ts';

const NAMES = ['find_reminders', 'add_reminder', 'update_reminder', 'complete_reminder'];
const DAILY = { name: '植木に水をやる', repeat: 'daily', time: '07:15' };

interface Shown {
  readonly id: string;
  readonly version: number;
  readonly name: string;
  readonly to: string;
  readonly pending?: string;
  readonly next?: string;
  readonly [key: string]: unknown;
}
interface Answer {
  readonly reminders: Shown[];
  readonly reminder: Shown;
  readonly similar?: Shown[];
  readonly added?: boolean;
  readonly updated?: boolean;
  readonly completed?: boolean;
  readonly unreadable?: number;
  readonly cursor?: string;
  readonly message?: string;
}

async function setUp(overrides: object = {}) {
  const made = await setUpAccount({ ...ON, ...overrides });
  const { server, browser, account } = made;
  const agent = new Agent(
    server,
    (await connect(browser, account, { canAdd: true, canDelete: true })).text,
  );
  return { ...made, agent, vault: account.request.vault.id };
}

const read = (agent: Agent, tool: string, input: object = {}) => agent.read<Answer>(tool, input);
const add = async (agent: Agent, fields: object = {}) => {
  const answer = await read(agent, 'add_reminder', { ...DAILY, ...fields });
  expect(answer.added).toBe(true);
  return answer.reminder;
};
const find = async (agent: Agent, input: object = {}) =>
  (await read(agent, 'find_reminders', input)).reminders;
/** 断られた文 */
const refused = async (agent: Agent, tool: string, input: object) => {
  const { text, isError } = await agent.result(tool, input);
  expect([text, isError]).toEqual([expect.any(String), true]);
  return text;
};
const toolsOf = async (agent: Agent) => {
  const { result } = await (
    await agent.send(rpc('tools/list'))
  ).json<{ result: { tools: { name: string }[] } }>();
  return result.tools;
};

describe('見せる道具', () => {
  it('切なら、一覧に出さず、呼ばれても断る。ほかの道具は、入のときと同じ', async () => {
    const { server, agent } = await setUp();
    const { id } = await add(agent);
    const on = await toolsOf(agent);
    Object.assign(server.env, { TODO_ENABLED: 'false' });
    const off = await toolsOf(agent);
    expect(off).toEqual(on.filter(({ name }) => !NAMES.includes(name)));
    expect(on.length - off.length).toBe(4);
    const calls = {
      find_reminders: {},
      add_reminder: DAILY,
      update_reminder: { id, version: 1, name: '違う文' },
      complete_reminder: { id, round: '2026-12-26T07:15' },
    };
    for (const [name, input] of Object.entries(calls)) {
      const answer = await (await agent.call(name, input)).json<{ error: { message: string } }>();
      expect(answer.error.message).toBe('Invalid params');
    }
    expect(await rowOf(id)).toMatchObject({ done_through: null });
    expect(await count('products')).toBe(1);
    // 消すことはできる
    const gone = { id, version: 1, name: DAILY.name };
    expect(await agent.read('delete_product', gone)).toMatchObject({ deleted: true });
    expect(await rowOf(id)).toBeNull();
  });

  it('見るだけのトークンには、探す道具だけを出す', async () => {
    const { server, browser, account, agent } = await setUp();
    const limits = { canAdd: false, canDelete: false };
    const reader = new Agent(server, (await connect(browser, account, limits)).text);
    const { id } = await add(agent);
    expect(
      (await toolsOf(reader)).map(({ name }) => name).filter((n) => NAMES.includes(n)),
    ).toEqual(['find_reminders']);
    const round = { id, round: '2026-12-26T07:15' };
    expect(await (await reader.call('complete_reminder', round)).json()).toHaveProperty('error');
    expect(await find(reader)).toHaveLength(1);
  });
});

describe('足す', () => {
  it('記録と合図を一緒に書き、エージェントの印を付ける', async () => {
    const { agent, account } = await setUp();
    const shown = await add(agent, { note: '裏庭も', again: 2, hidesText: true });
    expect(shown).toEqual({
      ...{ id: expect.any(String) as string, version: 1, ...DAILY, note: '裏庭も' },
      ...{ again: 2, to: 'me', hidesText: true, next: '2026-12-27T07:15' },
    });
    const record = await openRecord(account, shown.id);
    const from = Date.UTC(2026, 11, 26, 3);
    const schedule = { repeat: 'daily', time: '07:15', from, again: 2, to: 'all' };
    expect(record).toMatchObject({ kind: 'todo', schedule: { ...schedule, hidesText: true } });
    expect(record.agent).toMatchObject({ action: 'added' });
    const row = await rowOf(shown.id);
    expect(JSON.parse(row?.schedule ?? '')).toEqual(schedule);
    expect(row?.next_at).toBe(at('2026-12-27 07:15'));
    expect(await find(agent)).toEqual([shown]);
  });

  it.each([
    [{ repeat: 'once', date: '2026-12-26', time: '12:15' }, '2026-12-26T12:15'],
    [{ repeat: 'weekly', weekdays: [6, 1] }, '2026-12-28T07:15'],
    [{ repeat: 'monthly', day: 31 }, '2026-12-31T07:15'],
  ])('%j の次は %s', async (fields, next) => {
    const { agent } = await setUp();
    expect((await add(agent, fields)).next).toBe(next);
  });

  it('送り直しと、同じ時刻の似た文は、書かずに返す。別のものなら足せる', async () => {
    const { agent } = await setUp();
    const { id } = await add(agent);
    const again = await read(agent, 'add_reminder', { ...DAILY, name: '植木 に水' });
    expect(again).toMatchObject({ added: false, similar: [{ id }] });
    const known = { name: '植木に水', notDuplicateOf: [id] };
    const second = await add(agent, known);
    const resent = await read(agent, 'add_reminder', { ...DAILY, ...known });
    expect(resent).toMatchObject({ added: false, similar: [{ id: second.id }] });
    await add(agent, { time: '19:15' });
    expect(await count('products')).toBe(3);
  });

  it('1 回だけのものは、日が違えば足せる', async () => {
    const { agent } = await setUp();
    await add(agent, { repeat: 'once', date: '2026-12-27' });
    await add(agent, { repeat: 'once', date: '2026-12-28' });
    expect(await count('products')).toBe(2);
  });

  it('同時に 2 つ呼ばれても、1 つだけ足す', async () => {
    const made = await setUp();
    let second: Answer | undefined;
    beforeWrite(made, async (attempt) => {
      if (attempt === 1) second = await read(made.agent, 'add_reminder', DAILY);
    });
    const first = await read(made.agent, 'add_reminder', DAILY);
    expect([first.added, second?.added]).toEqual([false, true]);
    expect(await count('reminder_signals')).toBe(1);
  });

  it.each([
    { repeat: 'once', date: '2026-12-26', time: '12:00' },
    { repeat: 'once', date: '2020-01-01' },
  ])('過ぎた日時は、数えずに断る (%j)', async (fields) => {
    const { agent } = await setUp();
    expect(await refused(agent, 'add_reminder', { ...DAILY, ...fields })).toContain('過ぎています');
    expect(await count('agent_tokens', 'calls > 0')).toBe(0);
  });

  it.each([
    { time: '07:10' },
    { time: '24:00' },
    { time: '7:15' },
    { time: '07:15\n' },
    { repeat: 'yearly' },
    { repeat: 'once' },
    { repeat: 'once', date: '2027-02-29' },
    { repeat: 'daily', date: '2027-01-01' },
    { repeat: 'weekly', weekdays: [] },
    { repeat: 'weekly', weekdays: [7] },
    { repeat: 'weekly', weekdays: [1, 1] },
    { repeat: 'weekly', weekdays: [1], day: 1 },
    { repeat: 'monthly', day: 32 },
    { repeat: 'monthly', day: 1.5 },
    { again: 4 },
    { again: -1 },
    { to: 'all' },
    { to: ['10000000-0000-4000-8000-000000000001'] },
    { name: '' },
    { name: '\u200b' },
    { name: 'あ'.repeat(201) },
    { note: 'あ'.repeat(5001) },
    { from: 0 },
    { kind: 'product' },
  ])('形の違うものは、数えずに断る (%j)', async (fields) => {
    const { agent } = await setUp();
    expect(await refused(agent, 'add_reminder', { ...DAILY, ...fields })).toContain(
      '引数が違います',
    );
    expect(await count('agent_tokens', 'calls > 0')).toBe(0);
    expect(await count('products')).toBe(0);
  });

  it('改行と見えない文字は、落としてから書く', async () => {
    const { agent, account } = await setUp();
    const { id } = await add(agent, { name: '水\u0000を\nやる\u202e\u{e0041}' });
    expect((await openRecord(account, id)).name).toBe('水 を やる');
  });

  it('100 個を超えれば断り、記録も書かない', async () => {
    const { agent, vault } = await setUp();
    await env.DB.prepare(
      "INSERT INTO reminder_signals WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 100) SELECT ?, printf('10000000-0000-4000-8000-%012d', i), ?, NULL, NULL, 0, NULL FROM n",
    )
      .bind(vault, JSON.stringify(newSchedule()))
      .run();
    expect(await refused(agent, 'add_reminder', DAILY)).toContain('いっぱい');
    expect(await count('products')).toBe(0);
  });

  it('合図を書ける 1 日の回数に達していれば断る', async () => {
    const { agent } = await setUp({ SIGNAL_WRITE_DAILY_LIMIT: '1' });
    const { id } = await add(agent);
    expect(await refused(agent, 'add_reminder', { ...DAILY, time: '08:00' })).toContain('朝 9 時');
    // 文だけなら、合図を書かないので直せる
    const renamed = { id, version: 1, name: '水やり' };
    expect((await read(agent, 'update_reminder', renamed)).updated).toBe(true);
  });
});

describe('探す', () => {
  it('済んでいない回と次の回を返す。30 日より前の回は、済んだとみなす', async () => {
    const { server, agent } = await setUp();
    const daily = await add(agent);
    await add(agent, { name: '薬', repeat: 'once', date: '2026-12-27' });
    server.time = at('2026-12-27 09:00');
    expect(await find(agent, { query: '水 植木' })).toEqual([
      { ...daily, pending: '2026-12-27T07:15', next: '2026-12-28T07:15' },
    ]);
    const [medicine] = await find(agent, { query: '薬' });
    expect(medicine).toMatchObject({ pending: '2026-12-27T07:15' });
    expect(medicine).not.toHaveProperty('next');
    server.time = at('2027-01-27 09:00');
    expect((await find(agent, { query: '薬' }))[0]).not.toHaveProperty('pending');
  });

  it('製品と、合図のない記録は出ない。読めないものは、数だけを返す', async () => {
    const { agent, account, library } = await setUp();
    const write = async (fields: object, signal = true) => {
      const id = crypto.randomUUID();
      const record = await sealProduct(account, id, newProduct(fields));
      await library.write(id, 0, { record, ...(signal && { signal: newSchedule() }) });
    };
    const schedule = newSchedule();
    await write({ name: '製品' });
    await write({ kind: 'person', name: '架空の人' });
    await write({ kind: 'todo', name: '合図なし', schedule }, false);
    await write({
      kind: 'todo',
      name: '新しい決まり',
      schedule: { ...schedule, repeat: 'yearly' },
    });
    await write({ kind: 'todo', name: '読める', schedule });
    const found = await read(agent, 'find_reminders');
    expect(found.reminders.map(({ name }) => name)).toEqual(['読める']);
    expect(found.unreadable).toBe(1);
  });

  it('40 個ずつ読み、足すときも最後まで比べる。引数の違う cursor は断る', async () => {
    const { agent, account, library } = await setUp();
    for (let index = 0; index < 45; index += 1) {
      const id = crypto.randomUUID();
      const name = index === 44 ? DAILY.name : `用事 ${String(index)}`;
      const record = await sealProduct(
        account,
        id,
        newProduct({ kind: 'todo', name, schedule: newSchedule() }),
      );
      await library.write(id, 0, { record, signal: newSchedule() });
    }
    const first = await read(agent, 'find_reminders');
    expect(first.reminders).toHaveLength(40);
    const { cursor } = first;
    expect((await read(agent, 'find_reminders', { cursor })).reminders).toHaveLength(5);
    expect(await refused(agent, 'find_reminders', { cursor, query: '用事' })).toContain('cursor');
    const adding = await read(agent, 'add_reminder', DAILY);
    expect(adding).toMatchObject({ added: false, cursor: expect.any(String) as string });
    expect(await refused(agent, 'add_reminder', { ...DAILY, to: 'me', cursor })).toContain(
      'cursor',
    );
    const compared = await read(agent, 'add_reminder', { ...DAILY, cursor: adding.cursor });
    expect(compared).toMatchObject({ added: false, similar: [{ name: DAILY.name }] });
  });

  it('合図が 100 個と製品が 1,000 個あっても、1 回で読む行は、文書の計算に収まる', async () => {
    const metered = meteredD1(env.DB);
    const { agent, account, vault } = await setUp({ DB: metered.DB });
    const made = crypto.randomUUID();
    const todo = newProduct({ kind: 'todo', name: '用事', schedule: newSchedule() });
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO products WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1100) SELECT ?, printf('10000000-0000-4000-8000-%012d', i), 1, 1, 'x', i, 0, NULL, ? FROM n",
      ).bind(vault, await sealProduct(account, made, todo)),
      env.DB.prepare(
        'INSERT INTO reminder_signals SELECT vault_id, id, ?, NULL, NULL, 0, NULL FROM products WHERE change % 11 = 0',
      ).bind(JSON.stringify(newSchedule())),
    ]);
    const measure = async (tool: string, input: object) => {
      const before = metered.read();
      const answer = await read(agent, tool, input);
      return { answer, rows: metered.read() - before };
    };
    const pages: number[] = [];
    let cursor: string | undefined;
    do {
      const { answer, rows } = await measure(
        'find_reminders',
        cursor === undefined ? {} : { cursor },
      );
      pages.push(rows);
      ({ cursor } = answer);
    } while (cursor !== undefined);
    expect(pages).toHaveLength(3);
    // 足すときも、比べるために同じだけ読む
    pages.push((await measure('add_reminder', DAILY)).rows);
    expect(Math.max(...pages)).toBeLessThan(500);
  });

  it('大きいものは、100 KiB で切って、続きに回す', async () => {
    const { agent, account, library } = await setUp();
    for (let index = 0; index < 6; index += 1) {
      const id = crypto.randomUUID();
      const fields = { kind: 'todo', name: '用事', note: '架空のメモ' };
      const todo = newProduct({ ...fields, schedule: newSchedule(), later: 'x'.repeat(29_000) });
      const record = await sealProduct(account, id, todo);
      await library.write(id, 0, { record, signal: newSchedule() });
    }
    const first = await read(agent, 'find_reminders');
    expect(first.reminders).toHaveLength(3);
    const rest = await read(agent, 'find_reminders', { cursor: first.cursor });
    expect(rest.reminders).toHaveLength(3);
    expect(rest.cursor).toBeUndefined();
  });

  it('合図が記録とずれていれば、日時を出さずに止まっていると伝え、直すと戻る', async () => {
    const { agent, account, library } = await setUp();
    const id = crypto.randomUUID();
    const todo = newProduct({
      kind: 'todo',
      name: '用事',
      schedule: newSchedule({ time: '19:15' }),
    });
    await library.write(id, 0, {
      ...{ record: await sealProduct(account, id, todo), signal: newSchedule() },
    });
    const [found] = await find(agent);
    expect(found).toMatchObject({ time: '19:15', stopped: true });
    expect(found).not.toHaveProperty('next');
    const change = { id, version: 1, time: '19:15' };
    const { updated, reminder } = await read(agent, 'update_reminder', change);
    expect([updated, reminder.next]).toEqual([true, '2026-12-26T19:15']);
    expect(reminder).not.toHaveProperty('stopped');
    expect(await find(agent)).toEqual([reminder]);
    expect((await read(agent, 'update_reminder', change)).updated).toBe(false);
  });

  it('止まっていたものを同じ時刻で書き直すと、止まっていた間の回は、済んでいないことにならない', async () => {
    const { server, agent, account, library } = await setUp();
    const id = crypto.randomUUID();
    const schedule = newSchedule({ from: at('2026-12-20 00:00') });
    const todo = newProduct({ kind: 'todo', name: '用事', schedule });
    const signal = newSchedule({ time: '19:15' });
    await library.write(id, 0, { record: await sealProduct(account, id, todo), signal });
    const { reminder } = await read(agent, 'update_reminder', { id, version: 1, time: '07:15' });
    expect(reminder).toMatchObject({ version: 2, next: '2026-12-27T07:15' });
    expect(reminder).not.toHaveProperty('pending');
    expect((await openRecord(account, id)).schedule).toMatchObject({ from: server.time });
  });

  it('過ぎた 1 回だけのものも、合図がずれていて済んでいなければ、止まっていると伝える', async () => {
    const { server, agent, account, library } = await setUp();
    const id = crypto.randomUUID();
    const from = at('2026-12-20 00:00');
    const once = (date: string) => newSchedule({ from, repeat: 'once', date });
    const todo = newProduct({
      ...{ kind: 'todo', name: '用事', schedule: once('2026-12-26') },
    });
    const signal = once('2026-12-25');
    await library.write(id, 0, { record: await sealProduct(account, id, todo), signal });
    const [found] = await find(agent);
    expect(found).toMatchObject({ stopped: true });
    const change = { id, version: 1, time: '07:15' };
    const { updated, reminder } = await read(agent, 'update_reminder', change);
    expect(updated).toBe(true);
    expect(reminder).toMatchObject({ pending: '2026-12-26T07:15' });
    expect(reminder).not.toHaveProperty('stopped');
    // 30 日たてば、済んだとみなす
    server.time = at('2027-01-26 12:00');
    expect((await find(agent))[0]).not.toHaveProperty('pending');
  });
});

describe('直す', () => {
  it('文だけなら、合図も済んだ回も変えない', async () => {
    const { server, agent, browser, vault, account } = await setUp();
    const { id } = await add(agent);
    server.time = at('2026-12-27 07:20');
    await complete(browser, vault, id, server.time);
    const row = await rowOf(id);
    const { updated, reminder } = await read(agent, 'update_reminder', {
      ...{ id, version: 1, name: '水やり', hidesText: true },
    });
    expect([updated, reminder]).toEqual([
      true,
      {
        ...{ id, version: 2, name: '水やり', repeat: 'daily', time: '07:15', again: 1 },
        ...{ to: 'me', hidesText: true, next: '2026-12-28T07:15' },
      },
    ]);
    expect(await rowOf(id)).toEqual(row);
    expect((await openRecord(account, id)).agent?.unchecked).toContain('schedule');
  });

  it('時刻を変えたら、いまから先の回だけにする。送り直しは「変わりなし」', async () => {
    const { server, agent, account } = await setUp();
    const { id } = await add(agent);
    server.time = at('2026-12-28 12:00');
    const change = { id, version: 1, repeat: 'weekly', weekdays: [1], time: '08:00' };
    const { reminder } = await read(agent, 'update_reminder', change);
    expect(reminder).toMatchObject({ weekdays: [1], next: '2027-01-04T08:00' });
    expect(reminder).not.toHaveProperty('pending');
    expect((await openRecord(account, id)).schedule).toEqual({
      ...{ repeat: 'weekly', weekdays: [1], time: '08:00' },
      ...{ from: server.time, again: 1, to: 'all' },
    });
    expect((await rowOf(id))?.next_at).toBe(at('2027-01-04 08:00'));
    server.time += 1000;
    const resent = await read(agent, 'update_reminder', change);
    expect(resent).toMatchObject({ updated: false, reminder: { version: 2 } });
    expect(resent.message).toContain('変わりなし');
  });

  it('知らせ直す回数だけなら、始まりを変えない', async () => {
    const { server, agent } = await setUp();
    const { id } = await add(agent);
    const from = server.time;
    server.time = at('2026-12-27 07:20');
    const change = { id, version: 1, again: 3, time: '07:15' };
    const { reminder } = await read(agent, 'update_reminder', change);
    expect(reminder.pending).toBe('2026-12-27T07:15');
    expect(JSON.parse((await rowOf(id))?.schedule ?? '')).toMatchObject({ from, again: 3 });
  });

  it('版が違えば、いまの中身を返して書かない。書く直前に変わったときも同じ', async () => {
    const made = await setUp();
    const { agent, account, library } = made;
    const { id } = await add(agent);
    const stale = await read(agent, 'update_reminder', { id, version: 2, name: '違う文' });
    expect(stale).toMatchObject({ updated: false, reminder: { version: 1, name: DAILY.name } });
    const theirs = newProduct({ kind: 'todo', name: '人が直した', schedule: newSchedule() });
    beforeWrite(made, async () => {
      await library.write(id, 1, { record: await sealProduct(account, id, theirs, 2) });
    });
    const late = await read(agent, 'update_reminder', { id, version: 1, name: '違う文' });
    expect(late).toMatchObject({ updated: false, reminder: { version: 2, name: '人が直した' } });
  });

  it('メモを空にするには「削除」の許可が要る', async () => {
    const { server, browser, account, agent } = await setUp();
    const { id } = await add(agent, { note: '裏庭も' });
    const adder = new Agent(server, (await connect(browser, account, { canAdd: true })).text);
    const change = { id, version: 1, note: null };
    expect(await refused(adder, 'update_reminder', change)).toContain('「削除」の許可がありません');
    const { reminder } = await read(agent, 'update_reminder', change);
    expect(reminder).not.toHaveProperty('note');
  });

  it('製品・ない ID・消したもの・過ぎた日時は断る', async () => {
    const { agent, account, library } = await setUp();
    const product = crypto.randomUUID();
    await library.write(product, 0, { record: await sealProduct(account, product, newProduct()) });
    for (const id of [product, crypto.randomUUID()]) {
      const text = await refused(agent, 'update_reminder', { id, version: 1, name: '違う文' });
      expect(text).toContain('リマインダーはありません');
      expect(text).not.toContain('加湿器');
    }
    const { id } = await add(agent);
    const past = { id, version: 1, repeat: 'once', date: '2026-12-25' };
    expect(await refused(agent, 'update_reminder', past)).toContain('過ぎています');
    expect(await refused(agent, 'update_reminder', { id, version: 1, day: 3 })).toContain('repeat');
    await agent.read('delete_product', { id, version: 1, name: DAILY.name });
    expect(await refused(agent, 'update_reminder', { id, version: 1, name: '違う文' })).toContain(
      '消えています',
    );
    expect(await rowOf(id)).toBeNull();
  });
});

describe('「やった」', () => {
  it('その回を済ませ、記録は書かない。2 度目は 1 行も書かない', async () => {
    const { server, agent } = await setUp();
    const { id } = await add(agent);
    await tick(server, '2026-12-27 07:16');
    const [{ pending } = { pending: '' }] = await find(agent);
    const input = { id, round: pending };
    for (let turn = 0; turn < 2; turn += 1) {
      expect((await read(agent, 'complete_reminder', input)).completed).toBe(true);
    }
    expect(await rowOf(id)).toMatchObject({
      ...{ done_through: at('2026-12-27 07:15'), next_at: at('2026-12-28 07:15') },
    });
    const [found] = await find(agent);
    expect(found).toMatchObject({ version: 1, next: '2026-12-28T07:15' });
    expect(found).not.toHaveProperty('pending');
    expect(await env.DB.prepare('SELECT dones FROM signal_counts').first('dones')).toBe(1);
  });

  it('今日のこれからの回は先に押せるが、明日の回と、ない回は断る', async () => {
    const { agent } = await setUp();
    const { id } = await add(agent, { time: '19:15' });
    const done = (round: string) => refused(agent, 'complete_reminder', { id, round });
    expect(await done('2026-12-27T19:15')).toContain('明日より先');
    expect(await done('2026-12-26T19:00')).toContain('この日時の回は');
    expect(await done('2026-12-25T19:15')).toContain('この日時の回は');
    expect(await done('2026-12-26')).toContain('引数が違います');
    expect(await done('2026-02-30T19:15')).toContain('引数が違います');
    expect(await rowOf(id)).toMatchObject({ done_through: null });
    const early = { id, round: '2026-12-26T19:15' };
    expect((await read(agent, 'complete_reminder', early)).completed).toBe(true);
    expect((await find(agent))[0]?.next).toBe('2026-12-27T19:15');
  });

  it('1 日の回数に達していれば断る', async () => {
    const { server, agent } = await setUp({ SIGNAL_DONE_DAILY_LIMIT: '1' });
    const ids = [(await add(agent)).id, (await add(agent, { name: '薬' })).id];
    server.time = at('2026-12-27 07:20');
    const round = '2026-12-27T07:15';
    expect((await read(agent, 'complete_reminder', { id: ids[0], round })).completed).toBe(true);
    const text = await refused(agent, 'complete_reminder', { id: ids[1], round });
    expect(text).toContain('済んだことにできる回数');
  });
});

it('ためた古い回は 1 つずつ済ませられず、いちばん新しい回で、まとめて済む', async () => {
  const { server, agent } = await setUp();
  const { id } = await add(agent);
  server.time = at('2026-12-30 09:00');
  const old = { id, round: '2026-12-28T07:15' };
  expect(await refused(agent, 'complete_reminder', old)).toContain('もっと新しい回');
  const latest = { id, round: '2026-12-30T07:15' };
  expect((await read(agent, 'complete_reminder', latest)).completed).toBe(true);
  expect((await find(agent))[0]).not.toHaveProperty('pending');
});

describe('共有の保管庫', () => {
  it('相手は me・everyone・some だけで見せ、人の ID も名前も出さない', async () => {
    const { agent, vault, owner, guest } = await setUpShared({}, ON);
    const mine = await read(agent, 'add_reminder', { ...DAILY, vault });
    expect(mine.reminder.to).toBe('me');
    expect(JSON.parse((await rowOf(mine.reminder.id))?.schedule ?? '')).toMatchObject({
      to: [guest.id],
    });
    await read(agent, 'add_reminder', { ...DAILY, vault, time: '08:00', to: 'everyone' });
    const to = [owner.id, guest.id].sort();
    const schedule = newSchedule({ to, time: '09:00' });
    const id = await addShared(owner, { kind: 'todo', name: '二人で', schedule }, schedule);
    const { text } = await agent.result('find_reminders', { vault });
    expect(text).toMatch(/"to":"me".*"to":"everyone".*"to":"some"/s);
    for (const secret of [owner.id, guest.id, owner.name, guest.name]) {
      expect(text).not.toContain(secret);
    }
    // 渡さなければ、選んだ人のまま
    const change = { vault, id, version: 1, time: '16:00' };
    const { text: updated } = await agent.result('update_reminder', change);
    expect(updated).toContain('"to":"some"');
    expect(updated).not.toContain(owner.id);
    expect((await openShared(owner, id)).schedule).toMatchObject({ to, time: '16:00' });
    // 足す・直すは知らせ、「やった」は知らせない
    const kinds = (await noticesOf(owner)).map(({ kind }) => kind);
    expect(kinds.filter((kind) => kind === 'agent-added')).toHaveLength(2);
    expect(kinds.filter((kind) => kind === 'agent-edited')).toHaveLength(1);
    await read(agent, 'complete_reminder', { vault, id, round: '2026-12-26T16:00' });
    expect((await rowOf(id))?.done_through).toBe(at('2026-12-26 16:00'));
    expect(await noticesOf(owner)).toHaveLength(kinds.length);
  });

  it('見るだけの人のエージェントは、読めるが、自分あてでも書けず、「やった」も押せない', async () => {
    const { server, agent, vault, owner, guest } = await setUpShared({ role: 'view' }, ON);
    const schedule = newSchedule({ to: [guest.id] });
    const id = await addShared(owner, { kind: 'todo', name: '二人で', schedule }, schedule);
    server.time = at('2026-12-27 07:20');
    expect((await find(agent, { vault }))[0]).toMatchObject({ id, to: 'me' });
    const inputs = {
      add_reminder: { ...DAILY },
      update_reminder: { id, version: 1, name: '違う文' },
      complete_reminder: { id, round: '2026-12-27T07:15' },
    };
    for (const [tool, input] of Object.entries(inputs)) {
      expect(await refused(agent, tool, { ...input, vault })).toContain('view_only');
    }
    expect((await rowOf(id))?.done_through).toBeNull();
  });

  it('ほかの保管庫のものは、ID を知っていても、読めず、直せず、押せない', async () => {
    const { server, agent, owner, guest } = await setUpShared({}, ON);
    const ownAgent = await connectShared(owner, { canAdd: true, canDelete: true });
    const { id } = await add(ownAgent);
    server.time = at('2026-12-27 07:20');
    expect(await find(agent)).toEqual([]);
    const round = { id, round: '2026-12-27T07:15' };
    for (const vault of [guest.account.request.vault.id, owner.vault]) {
      expect(await refused(agent, 'complete_reminder', { ...round, vault })).toContain(
        'リマインダーはありません',
      );
      expect(
        await refused(agent, 'update_reminder', { id, version: 1, name: 'x', vault }),
      ).toContain('リマインダーはありません');
    }
    const theirs = { ...round, vault: owner.account.request.vault.id };
    expect(await refused(agent, 'complete_reminder', theirs)).toContain('vault_unavailable');
    expect((await rowOf(id))?.done_through).toBeNull();
  });

  it('書く文に渡す値は、100 個を超えない', async () => {
    const metered = meteredD1(env.DB);
    const { agent, vault } = await setUpShared({}, { ...ON, DB: metered.DB });
    const weekdays = [0, 1, 2, 3, 4, 5, 6];
    const { reminder } = await read(agent, 'add_reminder', {
      ...{ ...DAILY, vault, repeat: 'weekly', weekdays, to: 'everyone' },
    });
    const { id } = reminder;
    await read(agent, 'update_reminder', { vault, id, version: 1, time: '19:15', to: 'me' });
    await read(agent, 'complete_reminder', { vault, id, round: '2026-12-26T19:15' });
    expect(metered.mostValues()).toBeLessThanOrEqual(100);
  });
});
