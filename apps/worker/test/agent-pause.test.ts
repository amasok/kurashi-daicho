// エージェントの一時停止 (docs/stage-4.md の「一時停止」)
import { AGENT_IDLE_DAYS, agentPauseOf } from '@torisetsu/domain/agent';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { changeToken, listTokens, newToken, stopToken, TOKENS } from './support/agent.ts';
import { setUpShared } from './support/agent-shared.ts';
import {
  base64Url,
  type Browser,
  count,
  dump,
  expectError,
  OTHER_ALLOWED,
  register,
} from './support/client.ts';
import { addProduct, Agent, beforeWrite, connect, current, rpc, setUp } from './support/mcp.ts';
import { meteredD1 } from './support/metered.ts';
import { comeBack, DAY, remake, RESTORE } from './support/reset.ts';
import { captureMail, Server } from './support/client.ts';

const MESSAGE = '持ち主が一時停止しています。アプリの設定で再開してもらってください。';
const PAUSED = { text: MESSAGE, isError: true };
const HOUR = 60 * 60_000;
const day = (time: number) => new Date(time).toISOString().slice(0, 10);
const run = (query: string, ...values: unknown[]) =>
  env.DB.prepare(query)
    .bind(...values)
    .run();

async function ready(overrides: Parameters<typeof setUp>[0] = {}) {
  const made = await setUp(overrides);
  const { authKey } = made.account.request;
  const { id } = made.made.body;
  const { browser } = made;
  return {
    ...made,
    id,
    pause: () => changeToken(browser, id, { change: 'pause' }),
    resume: () => changeToken(browser, id, { change: 'resume', authKey }),
    /** 証しなし */
    shorten: (idleDays: number | null) => changeToken(browser, id, { change: 'idle', idleDays }),
    lengthen: (idleDays: number | null) =>
      changeToken(browser, id, { change: 'idle', idleDays, authKey }),
    rest: async () => (await listTokens(browser)).tokens.find((token) => token.id === id)?.rest,
  };
}

const row = (id: string) =>
  env.DB.prepare('SELECT * FROM agent_tokens WHERE id = ?').bind(id).first();

describe('人が止める・再開する', () => {
  it('証しなしですぐ止まり、証しを出すと、同じ文字列のまま、また使える', async () => {
    const { server, account, library, agent, pause, resume, rest } = await ready();
    await addProduct(library, account);
    expect((await pause()).status).toBe(204);
    expect(await agent.result('find_products')).toEqual(PAUSED);
    expect(await rest()).toEqual({
      ...{ paused: 'person', idleDays: null, isOutdated: false },
      triedOn: day(server.time),
    });
    expect((await resume()).status).toBe(204);
    expect((await agent.read('find_products')).products).toHaveLength(1);
    expect(await rest()).toEqual({
      ...{ paused: null, idleDays: null, triedOn: null, isOutdated: false },
    });
  });

  it('止まっている間は、どの道具も同じ結果で、中身を返さず、使おうとした日のほかは何も書かない', async () => {
    const { server, browser, account, library } = await ready();
    const id = await addProduct(library, account, { name: 'ひみつの製品' });
    const made = await connect(browser, account, { canDelete: true });
    const agent = new Agent(server, made.text);
    const toolsOf = async () => {
      const { result } = await (
        await agent.send(rpc('tools/list'))
      ).json<{
        result: { tools: { name: string }[] };
      }>();
      return result.tools;
    };
    const tools = await toolsOf();
    expect(tools.length).toBeGreaterThan(10);
    await changeToken(browser, made.body.id, { change: 'pause' });
    const before = await dump();
    for (const { name } of tools) {
      for (const input of [{}, { id, query: 'ひみつ', name: '足すもの', version: 1 }]) {
        expect(await agent.result(name, input)).toEqual(PAUSED);
      }
    }
    // つないだアプリが外さないように、つなぐことと道具の一覧は、使える間と同じに答える
    expect(await toolsOf()).toEqual(tools);
    for (const request of [
      agent.send(
        rpc('initialize', {
          protocolVersion: '2025-11-25',
          capabilities: {},
          clientInfo: { name: 'x', version: '1' },
        }),
      ),
      agent.send(rpc('ping')),
      agent.send(...current('server/discover')),
      agent.send(...current('tools/list')),
    ]) {
      const response = await request;
      expect(response.status).toBe(200);
      expect(await response.text()).not.toContain('ひみつ');
    }
    await run('UPDATE agent_tokens SET tried_day = NULL');
    expect(await dump()).toBe(before);
  });

  it('いまの版の要求にも、同じ結果を返す。ない道具は、ないと答える', async () => {
    const { agent, pause } = await ready();
    await pause();
    const response = await agent.send(
      ...current('tools/call', { name: 'find_products', arguments: {} }),
    );
    expect([response.status, await response.text()]).toEqual([
      200,
      expect.stringContaining(MESSAGE),
    ]);
    expect(await (await agent.call('no_such_tool')).json()).toMatchObject({
      error: { code: -32602 },
    });
  });

  it('知らない・やめた・切れたトークンは、止まっていても、今までどおり同じ 401', async () => {
    const { server, browser, account, agent, id, pause } = await ready();
    const stopped = await connect(browser, account);
    await pause();
    await changeToken(browser, stopped.body.id, { change: 'pause' });
    await stopToken(browser, stopped.body.id);
    const answers = [
      await new Agent(server, stopped.text).call('find_products'),
      await new Agent(server, (await newToken(account)).text).call('find_products'),
    ];
    await run('UPDATE agent_tokens SET expires_at = ? WHERE id = ?', server.time, id);
    answers.push(await agent.call('find_products'));
    for (const answer of answers) {
      expect([answer.status, await answer.text()]).toEqual([401, '{"error":"unauthenticated"}']);
    }
    expect(await count('agent_tokens', 'tried_day IS NOT NULL')).toBe(0);
  });

  it.each([1, 2])('確かめた後の、%i 回目の batch の前に止められても、読めない', async (nth) => {
    const { server, account, library, agent, pause } = await ready();
    await addProduct(library, account, { name: 'ひみつの製品' });
    const { DB } = server.env;
    let batches = 0;
    server.env.DB = {
      prepare: DB.prepare.bind(DB),
      batch: async (statements: D1PreparedStatement[]) => {
        batches += 1;
        if (batches === nth) await run('UPDATE agent_tokens SET paused_at = 1');
        return DB.batch(statements);
      },
    } as unknown as D1Database;
    expect(await agent.result('find_products')).toEqual(PAUSED);
    expect(await count('agent_tokens', 'calls > 0')).toBe(nth - 1);
    expect((await pause()).status).toBe(204);
  });

  it('保管庫の一覧を読む直前か、共有の保管庫を選ぶ直前に止められても、止まっていると伝える', async () => {
    const { agent, vault } = await setUpShared();
    const { server } = agent;
    const { DB } = server.env;
    const pauseNow = () => run('UPDATE agent_tokens SET paused_at = 1');
    let batches = 0;
    server.env.DB = {
      prepare: DB.prepare.bind(DB),
      batch: async (statements: D1PreparedStatement[]) => {
        batches += 1;
        if (batches === 2) await pauseNow();
        return DB.batch(statements);
      },
    } as unknown as D1Database;
    expect(await agent.result('list_vaults')).toEqual(PAUSED);

    await run('UPDATE agent_tokens SET paused_at = NULL, tried_day = NULL');
    let reads = 0;
    server.env.DB = {
      prepare: (query: string) => ({
        bind: (...values: unknown[]) => {
          const bound = DB.prepare(query).bind(...values);
          return {
            raw: async () => {
              reads += 1;
              // 1 回目はトークンを探す文、2 回目は保管庫を選ぶ文
              if (reads === 2) await pauseNow();
              return bound.raw();
            },
            run: () => bound.run(),
          };
        },
      }),
    } as unknown as D1Database;
    expect(await agent.result('find_products', { vault })).toEqual(PAUSED);
    server.env.DB = DB;
    expect(await count('agent_tokens', 'tried_day IS NOT NULL')).toBe(1);
  });

  it.each(['add_product', 'update_product', 'delete_product'])(
    '%s の書く直前に止められたら、書かない',
    async (name) => {
      const made = await ready();
      const { server, browser, account, library } = made;
      const id = await addProduct(library, account);
      const { text } = await connect(browser, account, { canDelete: true });
      const agent = new Agent(server, text);
      const products = () => env.DB.prepare('SELECT * FROM products ORDER BY id').all();
      const before = (await products()).results;
      let interrupted = 0;
      beforeWrite(made, () => {
        interrupted += 1;
        return run('UPDATE agent_tokens SET paused_at = 1');
      });
      const input = {
        add_product: { name: '架空の炊飯器' },
        update_product: { id, version: 1, maker: '架空電機' },
        delete_product: { id, version: 1, name: '架空の加湿器' },
      }[name];
      const answer = await agent.result(name, input);
      expect(interrupted).toBe(1);
      expect(answer).toEqual(PAUSED);
      expect((await products()).results).toEqual(before);
      expect(await count('agent_tokens', 'writes > 0 OR deletes > 0')).toBe(0);
    },
  );
});

describe('使わなければ止まる', () => {
  it.each(AGENT_IDLE_DAYS)(
    '%i 日の境目が、画面の計算とそろう。作った日・使った日・再開した日の新しいものから数える',
    async (idleDays) => {
      const { server, agent, id, shorten } = await ready();
      expect((await shorten(idleDays)).status).toBe(204);
      const start = server.time;
      for (const [changes, since] of [
        [{}, start],
        [{ last_used_day: day(start + DAY) }, Date.parse(day(start + 2 * DAY))],
        [{ last_used_day: day(start), resumed_at: start + 5 * DAY }, start + 5 * DAY],
      ] as const) {
        const values = { last_used_day: null, resumed_at: null, ...changes };
        const set = () =>
          run(
            'UPDATE agent_tokens SET last_used_day = ?, resumed_at = ?, calls = 0 WHERE id = ?',
            values.last_used_day,
            values.resumed_at,
            id,
          );
        const at = since + idleDays * DAY;
        const pauseAt = (now: number) =>
          agentPauseOf(
            {
              ...{ createdAt: start, lastUsedOn: values.last_used_day, idleDays },
              ...{ resumedAt: values.resumed_at, pausedAt: null },
            },
            now,
          );
        await set();
        server.time = at;
        expect(await agent.result('find_products')).toEqual(PAUSED);
        expect(pauseAt(at)?.by).toBe('idle');
        // 止まった後の要求で、使った日は進まない
        expect(await row(id)).toMatchObject(values);
        server.time = at - 1;
        expect((await agent.result('find_products')).isError).toBe(false);
        expect(pauseAt(at - 1)).toBeNull();
      }
    },
  );

  it('使い続けていれば止まらず、止まった後は、何度使おうとしても、日がたっても、勝手に再開しない', async () => {
    const { server, agent, id, shorten, resume, rest } = await ready();
    await shorten(3);
    for (let index = 0; index < 2; index += 1) {
      expect((await agent.result('find_products')).isError).toBe(false);
      server.time += 3 * DAY;
    }
    expect((await agent.result('find_products')).isError).toBe(false);
    const used = day(server.time);
    for (let index = 0; index < 2; index += 1) {
      server.time += 4 * DAY;
      expect(await agent.result('find_products')).toEqual(PAUSED);
      expect(await row(id)).toMatchObject({ last_used_day: used, paused_at: null });
    }
    expect(await rest()).toMatchObject({ paused: 'idle', triedOn: day(server.time) });
    expect((await resume()).status).toBe(204);
    expect((await agent.result('find_products')).isError).toBe(false);
    // 再開した日から数え直す
    await run('UPDATE agent_tokens SET last_used_day = ? WHERE id = ?', used, id);
    server.time += 3 * DAY - 1;
    expect((await rest())?.paused).toBeNull();
    server.time += 1;
    expect((await rest())?.paused).toBe('idle');
  });

  it.each([30, null])('止まった後に %s 日に変えても、再開しない', async (idleDays) => {
    const { server, agent, shorten, lengthen, resume, rest } = await ready();
    await shorten(3);
    server.time += 3 * DAY;
    expect((await rest())?.paused).toBe('idle');
    expect((await lengthen(idleDays)).status).toBe(204);
    expect(await agent.result('find_products')).toEqual(PAUSED);
    expect(await rest()).toMatchObject({ paused: 'person', idleDays });
    expect((await resume()).status).toBe(204);
    expect((await agent.result('find_products')).isError).toBe(false);
  });

  it('前からあるトークンと、前の画面が作ったトークンは、いつまでも止まらない', async () => {
    const { server, agent, id } = await ready();
    expect(await row(id)).toMatchObject({
      ...{ paused_at: null, idle_days: null, resumed_at: null, tried_day: null },
    });
    server.time += 89 * DAY;
    expect((await agent.result('find_products')).isError).toBe(false);
    await run('UPDATE agent_tokens SET last_used_day = NULL');
    expect((await agent.result('find_products')).isError).toBe(false);
    expect(await count('agent_tokens', 'tried_day IS NOT NULL')).toBe(0);
  });

  it('作るときに日数を選べる。送り直しは、日数が違えば断る', async () => {
    const { server, browser, account } = await ready();
    const { text, body } = await connect(browser, account, { idleDays: 14 });
    expect((await browser.post(TOKENS, body)).status).toBe(204);
    await expectError(
      await browser.post(TOKENS, { ...body, idleDays: 30 }),
      400,
      'invalid_request',
    );
    for (const idleDays of [0, 5, 15, '14', -3]) {
      const next = { ...(await newToken(account)).body, idleDays };
      await expectError(await browser.post(TOKENS, next), 400, 'invalid_request');
    }
    server.time += 14 * DAY;
    expect(await new Agent(server, text).result('find_products')).toEqual(PAUSED);
  });
});

describe('証し', () => {
  const wrong = base64Url(new Uint8Array(32).fill(9));

  it('再開・長くする・自動で止めなくするのは、証しがないか違えば断り、何も書かない', async () => {
    const { browser, id, pause, shorten } = await ready();
    await shorten(7);
    await pause();
    const before = await dump();
    await expectError(await changeToken(browser, id, { change: 'resume' }), 400, 'invalid_request');
    for (const change of [
      { change: 'resume', authKey: wrong },
      { change: 'idle', idleDays: 14 },
      { change: 'idle', idleDays: null },
      { change: 'idle', idleDays: 14, authKey: wrong },
      { change: 'idle', idleDays: null, authKey: wrong },
    ]) {
      await expectError(await changeToken(browser, id, change), 403, 'proof_rejected');
    }
    expect(await dump()).toBe(before);
  });

  it('止めることと短くすることは、証しなしでできる。もうそうなっていれば、書かずに成功にする', async () => {
    const { pause, shorten, lengthen, rest } = await ready();
    for (const idleDays of [30, 14, 7, 3]) {
      expect((await shorten(idleDays)).status).toBe(204);
      expect((await rest())?.idleDays).toBe(idleDays);
    }
    expect((await lengthen(14)).status).toBe(204);
    expect((await pause()).status).toBe(204);
    const before = await dump();
    for (const again of [pause, () => shorten(14), () => lengthen(14)]) {
      expect((await again()).status).toBe(204);
    }
    expect(await dump()).toBe(before);
  });

  it('ほかの人のトークンは、止めることも、再開も、日数の変更もできない', async () => {
    const { sent, server, browser, id, pause } = await ready();
    const other = await register(server, sent, OTHER_ALLOWED);
    const { authKey } = other.account.request;
    const all = [
      { change: 'pause' },
      { change: 'resume', authKey },
      { change: 'idle', idleDays: 3 },
      { change: 'idle', idleDays: 3, authKey },
    ];
    const refusedBy = async (who: Browser, tokenId: string) => {
      const before = await dump();
      for (const change of all) {
        await expectError(await changeToken(who, tokenId, change), 404, 'not_found');
      }
      expect(await dump()).toBe(before);
    };
    await refusedBy(other.browser, id);
    await pause();
    await refusedBy(other.browser, id);
    await refusedBy(browser, crypto.randomUUID());
    await refusedBy(browser, 'x');
  });

  it('やめたものと切れたものは、再開できない', async () => {
    const { server, browser, id, pause, resume } = await ready();
    await pause();
    await run('UPDATE agent_tokens SET expires_at = ?', server.time);
    await expectError(await resume(), 404, 'not_found');
    await run('UPDATE agent_tokens SET expires_at = ?', server.time + DAY);
    await stopToken(browser, id);
    await expectError(await resume(), 404, 'not_found');
  });

  it('鍵の版が替わったものは、そう伝え、再開を断る', async () => {
    const { agent, pause, resume, rest } = await ready();
    await pause();
    await run('UPDATE vaults SET key_version = 2');
    await run("UPDATE vault_key_wraps SET key_version = 2 WHERE holder_kind = 'account'");
    expect((await rest())?.isOutdated).toBe(true);
    await expectError(await resume(), 409, 'vault_key_changed');
    expect((await agent.call('find_products')).status).toBe(401);
  });

  it('切り離されたアカウントでは、止められるが、再開できない', async () => {
    const sent = captureMail();
    const server = new Server();
    const { before, after } = await remake(server, sent);
    const { id } = (await connect(after.browser, after.account)).body;
    const returned = await comeBack(server, sent, before.account);
    const { authKey } = before.account.request;
    expect((await returned.post(RESTORE, { authKey })).status).toBe(204);
    expect((await changeToken(after.browser, id, { change: 'pause' })).status).toBe(204);
    const resume = { change: 'resume', authKey: after.account.request.authKey };
    await expectError(await changeToken(after.browser, id, resume), 403, 'forbidden');
  });

  it('止めているものも、5 個に数え、「ほかをすべてログアウト」で止まる', async () => {
    const { browser, account, pause } = await ready();
    for (let index = 0; index < 4; index += 1) await connect(browser, account);
    await pause();
    await expectError(
      await browser.post(TOKENS, (await newToken(account)).body),
      409,
      'agent_token_limit_reached',
    );
    const { authKey } = account.request;
    expect((await browser.post('/api/identity/sessions/end-others', { authKey })).status).toBe(204);
    expect((await listTokens(browser)).tokens).toEqual([]);
  });
});

describe('止まっている間に使おうとされたこと', () => {
  it('前に止まっていた間のことは、次に止めたときに出さない', async () => {
    const { server, agent, pause, resume, rest } = await ready();
    await pause();
    await agent.result('find_products');
    expect((await rest())?.triedOn).toBe(day(server.time));
    await resume();
    server.time += DAY;
    await pause();
    expect((await rest())?.triedOn).toBeNull();
    await agent.result('find_products');
    expect((await rest())?.triedOn).toBe(day(server.time));
  });

  it('残せなくても、同じ答えを返す', async () => {
    const { agent, pause } = await ready();
    await pause();
    await run(
      "CREATE TRIGGER broken BEFORE UPDATE ON agent_tokens BEGIN SELECT RAISE(ABORT, 'broken'); END",
    );
    try {
      expect(await agent.result('find_products')).toEqual(PAUSED);
    } finally {
      await run('DROP TRIGGER broken');
    }
  });
});

describe('D1 に書く行', () => {
  // docs/cost.md と tools/deploy/config.test.ts が、この数で見込む
  it('使おうとされたことは 1 日 1 行、止めるほうは 1 行、許すほうは数える分を入れて 2 行まで', async () => {
    const { DB, written } = meteredD1(env.DB);
    const { server, agent, pause, resume, shorten, lengthen } = await ready({ DB });
    const rowsOf = async (action: () => Promise<unknown>) => {
      const before = written();
      await action();
      return written() - before;
    };
    expect(await rowsOf(() => shorten(3))).toBe(1);
    expect(await rowsOf(() => lengthen(30))).toBeLessThanOrEqual(2);
    expect(await rowsOf(pause)).toBe(1);
    expect(await rowsOf(pause)).toBe(0);
    expect(await rowsOf(() => agent.result('find_products'))).toBe(1);
    expect(
      await rowsOf(async () => {
        for (let index = 0; index < 5; index += 1) await agent.result('find_products');
        await agent.send(rpc('tools/list'));
      }),
    ).toBe(0);
    server.time += 24 * HOUR;
    expect(await rowsOf(() => agent.result('find_products'))).toBe(1);
    expect(await rowsOf(resume)).toBeLessThanOrEqual(2);
    expect(await rowsOf(resume)).toBe(0);
  });

  it('許すほうは、アプリ全体の 1 日の上限に数える。達しても、止めることはできる', async () => {
    const { pause, resume, shorten } = await ready({ HOUSEHOLD_DAILY_LIMIT: '1' });
    await pause();
    expect((await resume()).status).toBe(204);
    expect((await pause()).status).toBe(204);
    expect((await shorten(3)).status).toBe(204);
    await expectError(await resume(), 429, 'daily_limit_reached');
  });
});
