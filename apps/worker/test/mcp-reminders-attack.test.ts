// リマインダーの 4 つの道具を、壊しにいく。はじめの時刻は、日本の 2026-12-26 (土) 12:00。名前は架空のもの
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { newToken, stopToken, TOKENS } from './support/agent.ts';
import {
  addShared,
  allowMember,
  allowVault,
  connectShared,
  setUpShared,
} from './support/agent-shared.ts';
import {
  Agent,
  beforeWrite,
  connect,
  newProduct,
  openRecord,
  sealProduct,
  setUp as setUpAccount,
} from './support/mcp.ts';
import type { Server } from './support/client.ts';
import { at, newSchedule, ON, rowOf } from './support/signals.ts';

const DAILY = { name: '植木に水をやる', repeat: 'daily', time: '07:15' };
const ROUND = '2026-12-27T07:15';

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
}

async function setUp(overrides: object = {}) {
  const made = await setUpAccount({ ...ON, ...overrides });
  const { server, browser, account } = made;
  const token = await connect(browser, account, { canAdd: true, canDelete: true });
  const agent = new Agent(server, token.text);
  return { ...made, agent, token, vault: account.request.vault.id };
}

const read = (agent: Agent, tool: string, input: object = {}) => agent.read<Answer>(tool, input);
const add = async (agent: Agent, fields: object = {}) => {
  const answer = await read(agent, 'add_reminder', { ...DAILY, ...fields });
  expect(answer.added).toBe(true);
  return answer.reminder;
};
const find = async (agent: Agent, input: object = {}) =>
  (await read(agent, 'find_reminders', input)).reminders;
const refused = async (agent: Agent, tool: string, input: object) => {
  const { text, isError } = await agent.result(tool, input);
  expect([text, isError]).toEqual([expect.any(String), true]);
  return text;
};
/** 断られたか。トークンが使えなければ 401、ほかは道具の結果の失敗 */
const attempt = async (agent: Agent, tool: string, input: object) => {
  const response = await agent.call(tool, input);
  const text = await response.text();
  return { ok: response.status === 200 && !/"isError":true|"error":/.test(text), text };
};
const run = (statement: string, ...values: unknown[]) =>
  env.DB.prepare(statement)
    .bind(...values)
    .run();
const rows = async (from: string) =>
  (await env.DB.prepare(`SELECT count(*) AS n FROM ${from}`).first<{ n: number }>())?.n;
/** 書いたら変わるもの。呼んだ回数は、断っても数えるので入れない */
const written = async () => {
  const queries = [
    'SELECT * FROM products ORDER BY vault_id, id',
    'SELECT * FROM reminder_signals ORDER BY vault_id, record_id',
    'SELECT coalesce(sum(writes), 0) AS w, coalesce(sum(dones), 0) AS d FROM signal_counts',
    "SELECT * FROM household_events WHERE kind IN ('agent-added', 'agent-edited', 'agent-deleted')",
    'SELECT * FROM product_writes ORDER BY vault_id, product_id, id',
    'SELECT coalesce(sum(agent_writes), 0) AS n FROM household_counts',
    'SELECT coalesce(sum(writes), 0) AS w, coalesce(sum(deletes), 0) AS d FROM agent_tokens',
    'SELECT * FROM storage_usage ORDER BY scope',
  ];
  const found = await Promise.all(queries.map((query) => env.DB.prepare(query).all()));
  return JSON.stringify(found.map(({ results }) => results));
};

/** 「やった」を書く batch の直前に、1 度だけ割り込む */
function beforeDone({ server }: { readonly server: Server }, action: () => Promise<unknown>) {
  const { DB } = server.env;
  const isWriting = new WeakSet<object>();
  let isDone = false;
  server.env.DB = {
    prepare: (query: string) => {
      const statement = DB.prepare(query);
      if (!/insert into "?signal_counts/i.test(query)) return statement;
      return {
        bind: (...values: unknown[]) => {
          const bound = statement.bind(...values);
          isWriting.add(bound);
          return bound;
        },
      };
    },
    batch: async (statements: D1PreparedStatement[]) => {
      if (!isDone && statements.some((statement) => isWriting.has(statement))) {
        isDone = true;
        await action();
      }
      return DB.batch(statements);
    },
  } as unknown as D1Database;
}

type Personal = Awaited<ReturnType<typeof setUp>>;
const OWN_CHANGES: [string, (made: Personal) => Promise<unknown>][] = [
  [
    'トークンを止める',
    async ({ browser, token }) => {
      expect((await stopToken(browser, token.body.id)).status).toBe(204);
    },
  ],
  ['期限が切れる', () => run('UPDATE agent_tokens SET expires_at = 1')],
  ['「追加」の許可がなくなる', () => run('UPDATE agent_tokens SET can_add = 0')],
  ['保管庫を使えなくする', () => run('UPDATE vaults SET agent_access = 0')],
  ['アカウントの無効', () => run('UPDATE accounts SET disabled_at = 1')],
];

type People = Awaited<ReturnType<typeof setUpShared>>;
const SHARED_CHANGES: [string, (people: People) => Promise<unknown>][] = [
  ['保管庫で止める', ({ owner }) => allowVault(owner, false)],
  ['人を止める', ({ owner, guest }) => allowMember(owner, guest, false)],
  ['外す', ({ owner, guest }) => owner.remove(guest)],
  [
    '抜ける',
    async ({ guest }) => {
      expect((await guest.leave(await guest.newLeave())).status).toBe(204);
    },
  ],
  ['見るだけにする', ({ owner, guest }) => owner.setRole(guest, 'view')],
  ['鍵の入れ替え', ({ vault }) => run('UPDATE vaults SET key_version = 9 WHERE id = ?', vault)],
];

/** 読んだ後、書く直前に変わったとき。何も書かれないことを確かめる */
async function writesNothing(
  agent: Agent,
  hook: (action: () => Promise<unknown>) => void,
  change: () => Promise<unknown>,
  tool: string,
  input: object,
) {
  let before = '';
  hook(async () => {
    if (before !== '') return;
    await change();
    before = await written();
  });
  const { ok, text } = await attempt(agent, tool, input);
  expect(before, '割り込めていない').not.toBe('');
  expect([ok, text]).toEqual([false, expect.any(String)]);
  // 断りであって、落ちたのではない
  expect(text).not.toContain('Internal error');
  expect(await written()).toBe(before);
}

/** 時刻を過ぎた回があるようにしてから、3 つの道具の引数を組み立てる */
const CALLS: [string, (id: string) => object][] = [
  ['add_reminder', () => ({ ...DAILY, name: '架空の薬を飲む' })],
  ['update_reminder', (id) => ({ id, version: 1, name: '違う文', time: '08:00' })],
  ['complete_reminder', (id) => ({ id, round: ROUND })],
];

describe('書く直前に、条件が外れる', () => {
  const cases = CALLS.flatMap(([tool, inputOf]) =>
    OWN_CHANGES.map(([label, change]) => [tool, label, inputOf, change] as const),
  );
  it.each(cases)('%s: 「%s」では、何も書かない', async (tool, _, inputOf, change) => {
    const made = await setUp();
    const { id } = await add(made.agent);
    made.server.time = at('2026-12-27 07:20');
    const hook = tool === 'complete_reminder' ? beforeDone : beforeWrite;
    await writesNothing(
      made.agent,
      (action) => {
        hook(made, action);
      },
      () => change(made),
      tool,
      inputOf(id),
    );
  });

  const shared = CALLS.flatMap(([tool, inputOf]) =>
    SHARED_CHANGES.map(([label, change]) => [tool, label, inputOf, change] as const),
  );
  it.each(shared)('共有の %s: 「%s」では、何も書かない', async (tool, _, inputOf, change) => {
    const people = await setUpShared({}, ON);
    const { agent, vault } = people;
    const { id } = (await read(agent, 'add_reminder', { ...DAILY, vault })).reminder;
    agent.server.time = at('2026-12-27 07:20');
    const hook = tool === 'complete_reminder' ? beforeDone : beforeWrite;
    await writesNothing(
      agent,
      (action) => {
        hook(people, action);
      },
      () => change(people),
      tool,
      { ...inputOf(id), vault },
    );
  });

  it('「やった」の直前に、時刻が変わったら、前の回は済ませない', async () => {
    const made = await setUp();
    const { id } = await add(made.agent);
    made.server.time = at('2026-12-27 07:20');
    const moved = newSchedule({ time: '08:00', from: made.server.time });
    await writesNothing(
      made.agent,
      (action) => {
        beforeDone(made, action);
      },
      () =>
        run(
          'UPDATE reminder_signals SET schedule = ?, next_at = ?',
          JSON.stringify(moved),
          at('2026-12-27 08:00'),
        ),
      'complete_reminder',
      { id, round: ROUND },
    );
  });

  it('「やった」の直前に消されたら、ないと答える', async () => {
    const made = await setUp();
    const { id } = await add(made.agent);
    made.server.time = at('2026-12-27 07:20');
    beforeDone(made, () => made.agent.read('delete_product', { id, version: 1, name: DAILY.name }));
    const text = await refused(made.agent, 'complete_reminder', { id, round: ROUND });
    expect(text).toContain('リマインダーはありません');
    expect(await rows('signal_counts WHERE dones > 0')).toBe(0);
  });

  it('100 個目を、ほかで足された直後には、足さない', async () => {
    const made = await setUp();
    const { agent, vault, library, account } = made;
    await fill(vault, 99);
    beforeWrite(made, async (turn) => {
      if (turn !== 1) return;
      const id = crypto.randomUUID();
      const record = await sealProduct(account, id, newProduct());
      await library.write(id, 0, { record, signal: newSchedule() });
    });
    expect(await refused(agent, 'add_reminder', DAILY)).toContain('いっぱい');
    expect(await rows('reminder_signals')).toBe(100);
    expect(await rows('products')).toBe(1);
  });
});

/** 合図の行だけを、まとめて置く */
const fill = (vault: string, count: number) =>
  run(
    `INSERT INTO reminder_signals WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${String(count)}) SELECT ?, printf('10000000-0000-4000-8000-%012d', i), ?, NULL, NULL, 0, NULL FROM n`,
    vault,
    JSON.stringify(newSchedule()),
  );

describe('100 個の上限', () => {
  it('いっぱいでも直せて、1 つ消すと足せる', async () => {
    const { agent, vault } = await setUp();
    const { id } = await add(agent);
    await fill(vault, 99);
    const change = { id, version: 1, time: '08:00' };
    expect((await read(agent, 'update_reminder', change)).updated).toBe(true);
    const other = { ...DAILY, name: '架空の薬' };
    expect(await refused(agent, 'add_reminder', other)).toContain('いっぱい');
    await agent.read('delete_product', { id, version: 2, name: DAILY.name });
    await add(agent, other);
    expect(await rows('reminder_signals')).toBe(100);
  });

  it('合図のない記録の時刻を直して、101 個目にはしない', async () => {
    const { agent, vault, account, library } = await setUp();
    const id = crypto.randomUUID();
    const fields = { kind: 'todo', name: '合図なし', schedule: newSchedule() };
    await library.write(id, 0, {
      record: await sealProduct(account, id, newProduct(fields)),
    });
    await fill(vault, 100);
    const before = await written();
    const text = await refused(agent, 'update_reminder', { id, version: 1, time: '08:00' });
    expect(text).toContain('いっぱい');
    expect(await written()).toBe(before);
  });
});

describe('送り直しと、同時の呼び出し', () => {
  it('同じ足し方を 4 つ同時に呼んでも、1 つしかできない', async () => {
    const { agent } = await setUp();
    const results = await Promise.all(
      [0, 1, 2, 3].map(() => attempt(agent, 'add_reminder', DAILY)),
    );
    expect(results.filter(({ text }) => text.includes('\\"added\\":true'))).toHaveLength(1);
    expect(await rows('products')).toBe(1);
    expect(await rows('reminder_signals')).toBe(1);
  });

  it.each(['★', '〜〜', '!!', '🌱', '１２：００のくすり', ' 水 を\tやる ', 'か\u3099くしゅう'])(
    '名前が %j でも、送り直しで 2 つにならない',
    async (name) => {
      const { agent } = await setUp();
      await add(agent, { name });
      const again = await read(agent, 'add_reminder', { ...DAILY, name });
      expect(again.added).toBe(false);
      expect(await rows('products')).toBe(1);
    },
  );

  it('1 回だけのものの送り直しは、時刻を過ぎた後でも、足さない', async () => {
    const { server, agent } = await setUp();
    const once = { repeat: 'once', date: '2026-12-26', time: '12:15' };
    await add(agent, once);
    expect((await read(agent, 'add_reminder', { ...DAILY, ...once })).added).toBe(false);
    server.time = at('2026-12-26 12:15');
    expect(await refused(agent, 'add_reminder', { ...DAILY, ...once })).toContain('過ぎています');
    expect(await rows('products')).toBe(1);
  });

  it('同じ直し方が同時に 2 つ来ても、1 度だけ書く', async () => {
    const made = await setUp();
    const { server, agent } = made;
    const { id } = await add(agent);
    const change = { id, version: 1, time: '08:00', again: 2 };
    let inner: Answer | undefined;
    beforeWrite(made, async (turn) => {
      if (turn !== 1) return;
      inner = await read(agent, 'update_reminder', change);
      server.time += 1000;
    });
    const outer = await read(agent, 'update_reminder', change);
    expect([inner?.updated, outer.updated, outer.reminder.version]).toEqual([true, false, 2]);
    expect((await openRecord(made.account, id)).schedule).toMatchObject({
      from: at('2026-12-26 12:00'),
    });
  });

  it('違う直し方が同時に来たら、後のほうは書かない', async () => {
    const made = await setUp();
    const { agent } = made;
    const { id } = await add(agent);
    beforeWrite(made, async (turn) => {
      if (turn === 1) await read(agent, 'update_reminder', { id, version: 1, time: '09:00' });
    });
    const outer = await read(agent, 'update_reminder', { id, version: 1, time: '08:00' });
    expect(outer).toMatchObject({ updated: false, reminder: { version: 2, time: '09:00' } });
    expect((await rowOf(id))?.next_at).toBe(at('2026-12-27 09:00'));
  });

  it('送り直した直し方は、回数も版も進めない', async () => {
    const { agent } = await setUp();
    const { id } = await add(agent, { note: '裏庭' });
    const change = {
      ...{ id, version: 1, name: '水やり', note: null, again: 3, to: 'everyone' },
      ...{ repeat: 'weekly', weekdays: [6, 1], time: '08:00', hidesText: true },
    };
    expect((await read(agent, 'update_reminder', change)).updated).toBe(true);
    const before = await written();
    expect((await read(agent, 'update_reminder', change)).updated).toBe(false);
    expect(await written()).toBe(before);
  });

  it('同じ回の「やった」が 5 つ同時に来ても、1 回だけ数える', async () => {
    const { server, agent } = await setUp();
    const { id } = await add(agent);
    server.time = at('2026-12-27 07:20');
    const answers = await Promise.all(
      [0, 1, 2, 3, 4].map(() => read(agent, 'complete_reminder', { id, round: ROUND })),
    );
    expect(answers.map(({ completed }) => completed)).toEqual([true, true, true, true, true]);
    expect(await env.DB.prepare('SELECT sum(dones) AS n FROM signal_counts').first('n')).toBe(1);
  });

  it('1 日の回数を使い切った後でも、済んだ回の送り直しは、済んでいると答える', async () => {
    const { server, agent } = await setUp({ SIGNAL_DONE_DAILY_LIMIT: '1' });
    const { id } = await add(agent);
    server.time = at('2026-12-27 07:20');
    for (let turn = 0; turn < 2; turn += 1) {
      expect((await read(agent, 'complete_reminder', { id, round: ROUND })).completed).toBe(true);
    }
  });
});

describe('ここでは使えない ID', () => {
  it('人・製品・消した記録・ない ID は、直せず、「やった」も押せない。中身も出ない', async () => {
    const { agent, account, library } = await setUp();
    const write = async (fields: object) => {
      const id = crypto.randomUUID();
      await library.write(id, 0, {
        record: await sealProduct(account, id, newProduct(fields)),
      });
      return id;
    };
    const ids = [
      await write({ name: '架空の秘密の製品' }),
      await write({ kind: 'person', name: '架空の秘密の人' }),
      crypto.randomUUID(),
    ];
    const gone = (await add(agent)).id;
    await agent.read('delete_product', { id: gone, version: 1, name: DAILY.name });
    const before = await written();
    for (const id of [...ids, gone]) {
      const update = await refused(agent, 'update_reminder', { id, version: 1, name: 'x' });
      const done = await refused(agent, 'complete_reminder', { id, round: '2026-12-26T07:15' });
      expect(update + done).not.toContain('秘密');
      expect(done).toContain('リマインダーはありません');
    }
    expect((await read(agent, 'find_reminders')).reminders).toEqual([]);
    expect(await written()).toBe(before);
  });

  it('片付けで行が消えた 1 回だけのものは、押せない。日を直すと、また知らせる', async () => {
    const { server, agent } = await setUp();
    const { id } = await add(agent, { repeat: 'once', date: '2026-12-27' });
    await run('DELETE FROM reminder_signals');
    server.time = at('2027-02-01 09:00');
    expect(await find(agent)).toEqual([]);
    const round = { id, round: ROUND };
    expect(await refused(agent, 'complete_reminder', round)).toContain('ありません');
    // 文だけなら、行は戻らない
    await read(agent, 'update_reminder', { id, version: 1, name: '水やり' });
    expect(await rows('reminder_signals')).toBe(0);
    const change = { id, version: 2, repeat: 'once', date: '2027-02-02' };
    const { reminder } = await read(agent, 'update_reminder', change);
    expect(reminder.next).toBe('2027-02-02T07:15');
    expect((await find(agent))[0]).toMatchObject({ id, next: '2027-02-02T07:15' });
  });

  it('ほかのトークンや、ほかの道具の cursor は使えない', async () => {
    const { server, browser, account, agent } = await setUp();
    for (let index = 0; index < 41; index += 1) {
      await add(agent, { name: `用事${String(index)}番`, time: index % 2 ? '08:00' : '09:00' });
    }
    const { cursor } = await read(agent, 'find_reminders');
    expect(cursor).toBeDefined();
    const other = new Agent(server, (await connect(browser, account)).text);
    expect(await refused(other, 'find_reminders', { cursor })).toContain('cursor');
    expect(await refused(agent, 'add_reminder', { ...DAILY, cursor })).toContain('cursor');
    expect(await refused(agent, 'find_products', { cursor })).toContain('cursor');
  });
});

describe('日付と時刻の境界', () => {
  it('済んだことにできるのは、日本の今日の回まで。年またぎで切り替わる', async () => {
    const { server, agent } = await setUp();
    const { id } = await add(agent, { time: '00:00' });
    server.time = at('2026-12-31 23:59');
    const round = { id, round: '2027-01-01T00:00' };
    expect(await refused(agent, 'complete_reminder', round)).toContain('明日より先');
    expect((await find(agent))[0]).toMatchObject({
      ...{ pending: '2026-12-31T00:00', next: '2027-01-01T00:00' },
    });
    server.time = at('2027-01-01 00:00');
    expect((await find(agent))[0]).toMatchObject({
      ...{ pending: '2027-01-01T00:00', next: '2027-01-02T00:00' },
    });
    expect((await read(agent, 'complete_reminder', round)).completed).toBe(true);
  });

  it('31 日の毎月は、月の終わりの日になり、その日だけを済ませられる', async () => {
    const { server, agent } = await setUp();
    const { id } = await add(agent, { repeat: 'monthly', day: 31 });
    await run('UPDATE agent_tokens SET expires_at = ?', at('2030-01-01 00:00'));
    server.time = at('2027-02-28 07:15');
    expect((await find(agent))[0]).toMatchObject({
      ...{ day: 31, pending: '2027-02-28T07:15', next: '2027-03-31T07:15' },
    });
    const wrong = { id, round: '2027-02-27T07:15' };
    expect(await refused(agent, 'complete_reminder', wrong)).toContain('この日時の回は');
    await read(agent, 'complete_reminder', { id, round: '2027-02-28T07:15' });
    server.time = at('2028-02-29 07:15');
    expect((await find(agent))[0]).toMatchObject({ pending: '2028-02-29T07:15' });
  });

  it('30 日ちょうどの回はまだ済んでいない。1 ミリ秒過ぎたら、済んだとみなす', async () => {
    const { server, agent } = await setUp();
    await add(agent, { repeat: 'once', date: '2026-12-27' });
    server.time = at(ROUND.replace('T', ' ')) + 30 * 24 * 60 * 60_000;
    expect((await find(agent))[0]).toHaveProperty('pending', ROUND);
    server.time += 1;
    expect((await find(agent))[0]).not.toHaveProperty('pending');
  });

  it('扱える最後の日は返り、その先の年は断る', async () => {
    const { agent } = await setUp();
    const far = await add(agent, { repeat: 'once', date: '2999-12-31', time: '23:45' });
    expect(far.next).toBe('2999-12-31T23:45');
    const beyond = { ...DAILY, repeat: 'once', date: '3000-01-01' };
    expect(await refused(agent, 'add_reminder', beyond)).toContain('引数が違います');
  });
});

describe('「やった」の後に、時刻を変える', () => {
  it('後の時刻にすれば、同じ日のうちにまた知らせる', async () => {
    const { agent } = await setUp();
    const { id } = await add(agent, { time: '13:00' });
    await read(agent, 'complete_reminder', { id, round: '2026-12-26T13:00' });
    const { reminder } = await read(agent, 'update_reminder', { id, version: 1, time: '19:00' });
    expect(reminder.next).toBe('2026-12-26T19:00');
    expect((await rowOf(id))?.next_at).toBe(at('2026-12-26 19:00'));
  });

  it('前の時刻にしたら、済んだ日の分は知らせず、返す next は翌日の回', async () => {
    const { agent } = await setUp();
    const { id } = await add(agent, { time: '19:00' });
    await read(agent, 'complete_reminder', { id, round: '2026-12-26T19:00' });
    const { reminder } = await read(agent, 'update_reminder', { id, version: 1, time: '13:00' });
    expect(reminder.next).toBe('2026-12-27T13:00');
    // 知らせない回を「やった」にしても、済んだ回は戻らない
    await read(agent, 'complete_reminder', { id, round: '2026-12-26T13:00' });
    expect((await rowOf(id))?.done_through).toBe(at('2026-12-26 19:00'));
  });
});

describe('1 回だけのものを、先に済ませた後で、前の時刻にする', () => {
  it('もう知らせることがないので、断って書かない。後の時刻なら直せる', async () => {
    const { agent } = await setUp();
    const { id } = await add(agent, { repeat: 'once', date: '2026-12-26', time: '19:00' });
    await read(agent, 'complete_reminder', { id, round: '2026-12-26T19:00' });
    const row = await rowOf(id);
    const earlier = { id, version: 1, time: '13:00' };
    expect(await refused(agent, 'update_reminder', earlier)).toContain('もう済んだこと');
    expect(await rowOf(id)).toEqual(row);
    const later = await read(agent, 'update_reminder', { id, version: 1, time: '20:00' });
    expect(later.reminder.next).toBe('2026-12-26T20:00');
  });
});

describe('知らない項目', () => {
  it('直しても、知らない項目は残る。知らない繰り返しのものは、書き換えない', async () => {
    const { agent, account, library } = await setUp();
    const write = async (schedule: object) => {
      const id = crypto.randomUUID();
      const fields = { kind: 'todo', name: '用事', schedule, futureTop: { a: [1] } };
      const record = await sealProduct(account, id, newProduct(fields));
      await library.write(id, 0, { record, signal: newSchedule() });
      return id;
    };
    const known = await write({ ...newSchedule(), futureRule: { skip: ['2027-01-01'] } });
    let version = 1;
    for (const change of [{ name: '別の用事' }, { again: 2 }, { time: '08:00' }]) {
      await read(agent, 'update_reminder', { id: known, version, ...change });
      version += 1;
      expect(await openRecord(account, known)).toMatchObject({
        futureTop: { a: [1] },
        schedule: { futureRule: { skip: ['2027-01-01'] } },
      });
    }
    const change = { id: known, version, repeat: 'weekly', weekdays: [1] };
    await read(agent, 'update_reminder', change);
    expect((await openRecord(account, known)).schedule).toHaveProperty('futureRule');
    const unknown = await write({ ...newSchedule(), repeat: 'yearly', month: 3 });
    const before = await written();
    for (const input of [{ time: '08:00' }, { name: '違う文' }, { repeat: 'daily' }]) {
      const text = await refused(agent, 'update_reminder', { id: unknown, version: 1, ...input });
      expect(text).toContain('読めません');
    }
    expect(await written()).toBe(before);
  });
});

describe('人の ID と名前', () => {
  it('断り・似たもの・版の違いの、どれにも出ない', async () => {
    const { owner, guest, vault, agent } = await setUpShared({}, ON);
    const to = [owner.id, guest.id].sort();
    const schedule = newSchedule({ to, time: '09:00' });
    const id = await addShared(owner, { kind: 'todo', name: '二人で', schedule }, schedule);
    const calls: [string, object][] = [
      ['add_reminder', { ...DAILY, name: '二人で', time: '09:00' }],
      ['update_reminder', { id, version: 9, name: '違う文' }],
      ['update_reminder', { id, version: 1, repeat: 'once', date: '2020-01-01' }],
      ['complete_reminder', { id, round: '2026-12-26T09:15' }],
      ['complete_reminder', { id: crypto.randomUUID(), round: '2026-12-26T09:00' }],
      ['find_reminders', {}],
    ];
    for (const [tool, input] of calls) {
      const { text } = await agent.result(tool, { ...input, vault });
      for (const secret of [owner.id, guest.id, owner.name, guest.name]) {
        expect(text, tool).not.toContain(secret);
      }
    }
  });

  it('画面で入れた見えない文字は返さず、返した文で直しても、書き換えない', async () => {
    const { agent, account, library } = await setUp();
    const id = crypto.randomUUID();
    const name = '水\u{e0041}やり\u202e';
    const fields = { kind: 'todo', name, schedule: newSchedule() };
    await library.write(id, 0, {
      record: await sealProduct(account, id, newProduct(fields)),
      signal: newSchedule(),
    });
    const [found] = await find(agent);
    expect(found?.name).toBe('水やり');
    const answer = await read(agent, 'update_reminder', { id, version: 1, name: '水やり' });
    expect(answer.updated).toBe(false);
    expect((await openRecord(account, id)).name).toBe(name);
  });
});

describe('スイッチと、断った後', () => {
  it.each([{ TODO_ENABLED: 'false' }, { REMINDER_ENABLED: 'false' }, { TODO_ENABLED: 'TRUE ' }])(
    '%j では、4 つとも呼べず、何も書かない',
    async (flags) => {
      const { server, agent } = await setUp();
      const { id } = await add(agent);
      server.time = at('2026-12-27 07:20');
      Object.assign(server.env, flags);
      const before = await written();
      for (const [tool, inputOf] of CALLS) {
        expect((await attempt(agent, tool, inputOf(id))).text).toContain('Invalid params');
      }
      expect((await attempt(agent, 'find_reminders', {})).text).toContain('Invalid params');
      expect(await written()).toBe(before);
    },
  );

  it('1 日に書ける回数で断られたら、記録も合図も数も書かない', async () => {
    const { agent } = await setUp({ SIGNAL_WRITE_DAILY_LIMIT: '1' });
    const { id } = await add(agent);
    const before = await written();
    for (const [tool, input] of [
      ['add_reminder', { ...DAILY, time: '08:00' }],
      ['update_reminder', { id, version: 1, name: '違う文', time: '08:00' }],
    ] as const) {
      expect(await refused(agent, tool, input)).toContain('朝 9 時');
    }
    expect(await written()).toBe(before);
  });

  it('「追加」のないトークンを作っても、直す道具は呼べない', async () => {
    const { server, browser, account, agent } = await setUp();
    const { id } = await add(agent);
    const made = await newToken(account, { canAdd: false, canDelete: true });
    expect((await browser.post(TOKENS, made.body)).status).toBe(204);
    const reader = new Agent(server, made.text);
    const before = await written();
    const change = { id, version: 1, note: null };
    expect((await attempt(reader, 'update_reminder', change)).ok).toBe(false);
    expect(await written()).toBe(before);
  });

  it('保管庫を選ばずに、共有の ID を渡しても、何も起きない', async () => {
    const { owner, agent } = await setUpShared({}, ON);
    const own = await connectShared(owner, { canAdd: true });
    const schedule = newSchedule();
    const id = await addShared(owner, { kind: 'todo', name: '二人で', schedule }, schedule);
    const before = await written();
    for (const each of [agent, own]) {
      const round = { id, round: '2026-12-26T07:15' };
      expect((await attempt(each, 'complete_reminder', round)).ok).toBe(false);
      expect((await attempt(each, 'update_reminder', { id, version: 1, name: 'x' })).ok).toBe(
        false,
      );
    }
    expect(await written()).toBe(before);
  });
});
