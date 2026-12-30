// エージェントの一時停止を壊しにいく: 書く道具の割り込み、同時に動かす、境目、ほかの形の要求、前の版の文。
// 名前は架空のもの
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { changeToken, listTokens, newToken, TOKENS } from './support/agent.ts';
import { connectShared, noticesOf, setUpShared } from './support/agent-shared.ts';
import { base64Url, count, dump, expectError, ORIGIN } from './support/client.ts';
import { addProduct, Agent, beforeWrite, connect, rpc, setUp } from './support/mcp.ts';
import { meteredD1 } from './support/metered.ts';
import { DAY } from './support/reset.ts';
import { at, ON } from './support/signals.ts';

const PAUSED = {
  text: '持ち主が一時停止しています。アプリの設定で再開してもらってください。',
  isError: true,
};
const day = (time: number) => new Date(time).toISOString().slice(0, 10);
const run = (query: string, ...values: unknown[]) =>
  env.DB.prepare(query)
    .bind(...values)
    .run();
const pauseAll = () => run('UPDATE agent_tokens SET paused_at = 1');

/** 書いたら変わるもの */
async function written() {
  const queries = [
    'SELECT * FROM products ORDER BY vault_id, id',
    'SELECT * FROM product_writes ORDER BY vault_id, product_id, id',
    'SELECT * FROM reminder_signals ORDER BY vault_id, record_id',
    'SELECT coalesce(sum(writes), 0) AS w, coalesce(sum(dones), 0) AS d FROM signal_counts',
    "SELECT * FROM household_events WHERE kind IN ('agent-added', 'agent-edited', 'agent-deleted')",
    'SELECT coalesce(sum(agent_writes), 0) AS n FROM household_counts',
    'SELECT coalesce(sum(writes), 0) AS w, coalesce(sum(deletes), 0) AS d FROM agent_tokens',
    'SELECT * FROM storage_usage ORDER BY scope',
  ];
  const found = await Promise.all(queries.map((query) => env.DB.prepare(query).all()));
  return JSON.stringify(found.map(({ results }) => results));
}

async function ready(overrides: Parameters<typeof setUp>[0] = {}) {
  const made = await setUp(overrides);
  const { browser, account } = made;
  const { authKey } = account.request;
  const { id } = made.made.body;
  return {
    ...made,
    id,
    pause: (of = id) => changeToken(browser, of, { change: 'pause' }),
    resume: (of = id) => changeToken(browser, of, { change: 'resume', authKey }),
    shorten: (idleDays: number | null) => changeToken(browser, id, { change: 'idle', idleDays }),
    lengthen: (idleDays: number | null) =>
      changeToken(browser, id, { change: 'idle', idleDays, authKey }),
    rest: async () => (await listTokens(browser)).tokens.find((token) => token.id === id)?.rest,
  };
}

/** 「やった」を書く batch の直前に割り込む */
function beforeDone({ server }: Awaited<ReturnType<typeof ready>>, action: () => Promise<unknown>) {
  const { DB } = server.env;
  const isWriting = new WeakSet<object>();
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
      if (statements.some((statement) => isWriting.has(statement))) await action();
      return DB.batch(statements);
    },
  } as unknown as D1Database;
}

const OIL = '00000000000a';
const LOT = {
  ...{ id: '000000000001', holder: 'はると', account: 'ひかり証券' },
  ...{ quantity: 100, cost: 2000, boughtOn: '2024-02-03' },
};
const STOCK = {
  kind: 'asset',
  name: 'ほしぞら自動車',
  asset: { type: 'stock-jp', code: '0000' },
  lots: [LOT],
};

const FUND = {
  kind: 'asset',
  name: 'ほしぞら全世界株式',
  asset: { type: 'fund', per: 10_000 },
  lots: [{ id: '000000000001', holder: 'はると', quantity: 100_000, cost: 20_000 }],
};

const RECORDS: [string, object, (id: string) => object][] = [
  ['record_purchase', { kind: 'supply', name: '架空の洗剤' }, (id) => ({ id, price: 100 })],
  [
    'record_stock',
    { kind: 'supply', name: '架空の電池', standard: { quantity: 4, unit: '本' } },
    (id) => ({ id, quantity: 2 }),
  ],
  [
    'record_care',
    { kind: 'car', name: '架空の車', care: [{ id: OIL, name: 'オイル交換' }] },
    (id) => ({ id, taskId: OIL }),
  ],
  [
    'record_fuel',
    { kind: 'car', name: '架空の車' },
    (id) => ({ id, price: 3400, quantity: 20, odometer: 1300 }),
  ],
  [
    'record_trade',
    STOCK,
    (id) => ({ id, kind: 'buy', holder: 'はると', on: '2026-12-01', quantity: 1, price: 2000 }),
  ],
  ['record_stock_split', STOCK, (id) => ({ id, on: '2026-12-01', from: 1, to: 2, checked: true })],
  ['set_fund_plan', FUND, (id) => ({ id, monthly: { amount: 30_000, day: 10 } })],
  ['update_prices', STOCK, (id) => ({ prices: [{ id, price: 2700, priceOn: '2026-12-25' }] })],
  ['update_assets', STOCK, (id) => ({ updates: [{ id, price: 2700, priceOn: '2026-12-25' }] })],
];

describe('書く直前に止められる: 記録の道具', () => {
  it.each(RECORDS)('%s は、何も書かず、一時停止中と答える', async (name, fields, inputOf) => {
    const made = await ready();
    const id = await addProduct(made.library, made.account, fields);
    let interrupted = 0;
    let before = '';
    beforeWrite(made, async () => {
      interrupted += 1;
      await pauseAll();
      before = await written();
    });
    const answer = await made.agent.result(name, inputOf(id));
    expect(interrupted).toBe(1);
    expect(answer).toEqual(PAUSED);
    expect(await written()).toBe(before);
  });

  const DAILY = { name: '植木に水をやる', repeat: 'daily', time: '07:15' };

  it.each(['add_reminder', 'update_reminder', 'complete_reminder'])(
    '%s は、何も書かず、一時停止中と答える',
    async (name) => {
      const made = await ready(ON);
      const { reminder } = await made.agent.read<{ reminder: { id: string } }>(
        'add_reminder',
        DAILY,
      );
      made.server.time = at('2026-12-27 07:20');
      let interrupted = 0;
      let before = '';
      const interrupt = async () => {
        interrupted += 1;
        await pauseAll();
        before = await written();
      };
      if (name === 'complete_reminder') beforeDone(made, interrupt);
      else beforeWrite(made, interrupt);
      const input = {
        add_reminder: { ...DAILY, name: '架空の薬を飲む' },
        update_reminder: { id: reminder.id, version: 1, name: '違う文' },
        complete_reminder: { id: reminder.id, round: '2026-12-27T07:15' },
      }[name];
      const answer = await made.agent.result(name, input);
      expect(interrupted).toBe(1);
      expect(answer).toEqual(PAUSED);
      expect(await written()).toBe(before);
    },
  );
});

describe('共有の保管庫', () => {
  it('書く直前に止められたら、書かず、知らせも回数も残さない', async () => {
    const people = await setUpShared();
    const { agent, vault, owner, guest, server } = people;
    const [token] = (await listTokens(guest.browser)).tokens;
    let before = '';
    beforeWrite({ server }, async () => {
      const response = await changeToken(guest.browser, token?.id ?? '', { change: 'pause' });
      expect(response.status).toBe(204);
      before = await written();
    });
    expect(await agent.result('add_product', { vault, name: '架空の炊飯器' })).toEqual(PAUSED);
    expect(before).not.toBe('');
    expect(await written()).toBe(before);
    expect(await noticesOf(owner, 'agent-added')).toEqual([]);
  });

  it('止まっている間は、保管庫の名前も返さず、道具の一覧は同じ。オーナーは、人のトークンを再開できない', async () => {
    const { agent, vault, owner, guest } = await setUpShared();
    const other = await connectShared(guest);
    const list = async () => (await other.send(rpc('tools/list'))).text();
    const tools = await list();
    const { tokens } = await listTokens(guest.browser);
    for (const { id } of tokens) {
      expect((await changeToken(guest.browser, id, { change: 'pause' })).status).toBe(204);
      const change = { change: 'resume', authKey: owner.authKey };
      await expectError(await changeToken(owner.browser, id, change), 404, 'not_found');
    }
    expect(await list()).toBe(tools);
    for (const input of [{}, { vault }]) {
      for (const name of ['list_vaults', 'find_products']) {
        expect(await agent.result(name, input)).toEqual(PAUSED);
      }
    }
  });
});

describe('同時に動かす', () => {
  it('止まっている間に一度に何度使われても、書くのは 1 行', async () => {
    const { DB, written: rows } = meteredD1(env.DB);
    const { agent, pause } = await ready({ DB });
    await pause();
    const before = rows();
    const answers = await Promise.all(
      Array.from({ length: 12 }, () => agent.result('find_products')),
    );
    expect(answers).toEqual(Array.from({ length: 12 }, () => PAUSED));
    expect(rows() - before).toBe(1);
  });

  it('再開を一度に何度押しても、数えるのは 1 回', async () => {
    const { pause, resume } = await ready({ HOUSEHOLD_DAILY_LIMIT: '2' });
    const counts = () => env.DB.prepare('SELECT * FROM household_counts').all();
    await pause();
    const statuses = await Promise.all(Array.from({ length: 6 }, () => resume()));
    expect(statuses.map(({ status }) => status)).toEqual([204, 204, 204, 204, 204, 204]);
    const after = (await counts()).results;
    await pause();
    expect((await resume()).status).toBe(204);
    expect((await counts()).results).not.toEqual(after);
  });

  it('上限が残り 1 回なら、2 つを同時に再開しても、通るのは 1 つ', async () => {
    const { browser, account, id, pause, resume } = await ready({ HOUSEHOLD_DAILY_LIMIT: '1' });
    const other = (await connect(browser, account)).body.id;
    await pause();
    await pause(other);
    const answers = await Promise.all([resume(id), resume(other)]);
    expect(answers.map(({ status }) => status).sort()).toEqual([204, 429]);
    expect(await count('agent_tokens', 'paused_at IS NOT NULL')).toBe(1);
  });

  it('再開と停止を混ぜて送っても、どれも成功し、答えは行の状態と合う', async () => {
    const { agent, pause, resume, rest } = await ready();
    await pause();
    const answers = await Promise.all([resume(), pause(), resume(), pause(), resume(), pause()]);
    expect(answers.map(({ status }) => status)).toEqual([204, 204, 204, 204, 204, 204]);
    const isPaused = (await rest())?.paused !== null;
    expect((await agent.result('find_products')).isError).toBe(isPaused);
    expect((await pause()).status).toBe(204);
    expect(await agent.result('find_products')).toEqual(PAUSED);
  });
});

describe('境目と、遅れて届くもの', () => {
  it.each([30, null])('止まる 1 ミリ秒前に %s 日にすれば、続けて使える', async (idleDays) => {
    const { server, agent, shorten, lengthen, rest } = await ready();
    await shorten(3);
    server.time += 3 * DAY - 1;
    expect((await lengthen(idleDays)).status).toBe(204);
    server.time += 1;
    expect((await rest())?.paused).toBeNull();
    expect((await agent.result('find_products')).isError).toBe(false);
  });

  it.each([30, null])('止まる時刻ちょうどに %s 日にしても、止まったまま', async (idleDays) => {
    const { server, agent, shorten, lengthen } = await ready();
    await shorten(3);
    server.time += 3 * DAY;
    expect((await lengthen(idleDays)).status).toBe(204);
    expect(await agent.result('find_products')).toEqual(PAUSED);
  });

  it('前の日の要求が後から届いても、使おうとされた日は戻らず、書き足さない', async () => {
    const { DB, written: rows } = meteredD1(env.DB);
    const { server, agent, pause } = await ready({ DB });
    await pause();
    server.time += DAY;
    const later = day(server.time);
    await agent.result('find_products');
    const before = rows();
    server.time -= DAY;
    expect(await agent.result('find_products')).toEqual(PAUSED);
    expect(rows()).toBe(before);
    expect(await count('agent_tokens', `tried_day = '${later}'`)).toBe(1);
  });

  it('使わずに止まったものに、前の日の要求が届いても、再開した後の回数と日付は戻らない', async () => {
    const { server, agent, shorten, resume } = await ready();
    await shorten(3);
    server.time += 4 * DAY;
    await resume();
    await agent.result('find_products');
    const used = day(server.time);
    server.time -= DAY;
    expect((await agent.result('find_products')).isError).toBe(false);
    expect(await count('agent_tokens', `last_used_day = '${used}' AND calls = 2`)).toBe(1);
  });
});

describe('ほかの形の要求', () => {
  it('別のサイトから・JSON でない・Origin のない PUT は、何も変えない', async () => {
    const { browser, account, id, pause } = await ready();
    await pause();
    const before = await dump();
    const body = JSON.stringify({ change: 'resume', authKey: account.request.authKey });
    const json = { 'Content-Type': 'application/json' };
    for (const headers of [
      { ...json, Origin: 'https://evil.example' },
      { ...json, Origin: 'null' },
      json,
      { Origin: ORIGIN, 'Content-Type': 'text/plain' },
    ] as Record<string, string>[]) {
      const response = await browser.send(`${TOKENS}/${id}`, { method: 'PUT', headers, body });
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(response.status).toBeLessThan(500);
    }
    expect(await dump()).toBe(before);
  });

  it('余分な項目・型の違う値・別の変更の名前は、400 で、何も変えない', async () => {
    const { browser, account, id, pause } = await ready();
    await pause();
    const before = await dump();
    const { authKey } = account.request;
    for (const change of [
      {},
      [],
      [{ change: 'pause' }],
      { change: 'stop' },
      { change: ['pause'] },
      { change: 'pause', authKey },
      { change: 'pause', idleDays: 30 },
      { change: 'resume', authKey, idleDays: null },
      { change: 'resume', authKey: null },
      { change: 'resume', authKey: 1 },
      { change: 'resume', authKey: `${authKey}=` },
      { change: 'idle' },
      { change: 'idle', idleDays: '30', authKey },
      { change: 'idle', idleDays: 31, authKey },
      { change: 'idle', idleDays: 0 },
      { change: 'idle', idleDays: 3.5 },
      { change: 'idle', idleDays: 3, pausedAt: null },
      { change: 'idle', idleDays: 3, authKey: '' },
    ]) {
      await expectError(await changeToken(browser, id, change), 400, 'invalid_request');
    }
    expect(await dump()).toBe(before);
  });
});

describe('前の版と、鍵の版', () => {
  it('前の版の列だけを並べた INSERT と UPDATE が動き、そのトークンは止まらず、止めることはできる', async () => {
    const { server, browser, account, id } = await ready();
    const next = await newToken(account);
    const columns =
      'account_id, name, vault_id, key_version, can_add, can_delete, created_at, expires_at, stopped_at, last_used_day, calls, writes, deletes';
    await run(
      `INSERT INTO agent_tokens (id, lookup, ${columns}) SELECT ?, ?, ${columns} FROM agent_tokens WHERE id = ?`,
      next.body.id,
      next.body.lookup,
      id,
    );
    await run(
      'UPDATE agent_tokens SET last_used_day = ?, calls = calls + 1 WHERE id = ?',
      day(server.time - 40 * DAY),
      next.body.id,
    );
    const found = (await listTokens(browser)).tokens.find((token) => token.id === next.body.id);
    expect(found?.rest).toMatchObject({ paused: null, idleDays: null, triedOn: null });
    expect((await changeToken(browser, next.body.id, { change: 'pause' })).status).toBe(204);
    await expect(
      run('UPDATE agent_tokens SET idle_days = 5 WHERE id = ?', next.body.id),
    ).rejects.toThrow();
  });

  it('鍵の版が替わったものは、止まっていなくても再開できず、日数も長くできない。短くはできる', async () => {
    const { shorten, resume, lengthen } = await ready();
    await shorten(14);
    await run('UPDATE vaults SET key_version = 2');
    await run("UPDATE vault_key_wraps SET key_version = 2 WHERE holder_kind = 'account'");
    const before = await dump();
    await expectError(await resume(), 409, 'vault_key_changed');
    for (const idleDays of [30, null]) {
      await expectError(await lengthen(idleDays), 409, 'vault_key_changed');
    }
    expect(await dump()).toBe(before);
    expect((await shorten(3)).status).toBe(204);
  });

  it('再開の証しが違うまま何度送っても、止まったままで、知らないトークンには 401', async () => {
    const { server, browser, account, agent, id, pause } = await ready();
    await pause();
    const authKey = base64Url(new Uint8Array(32).fill(7));
    const answers = await Promise.all(
      Array.from({ length: 4 }, () => changeToken(browser, id, { change: 'resume', authKey })),
    );
    expect(answers.map(({ status }) => status)).toEqual([403, 403, 403, 403]);
    expect(await agent.result('find_products')).toEqual(PAUSED);
    const unknown = new Agent(server, (await newToken(account)).text);
    expect((await unknown.call('find_products')).status).toBe(401);
  });
});
