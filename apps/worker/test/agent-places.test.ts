// エージェントの使える国と、使った記録 (docs/stage-4.md の「使える国と、使った記録」)。
// 番号とネットワークの名前は、文書用のものと架空のもの
import { agentUsesResponseSchema } from '@torisetsu/contract/agent';
import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { agentUseLog } from '../src/contexts/agent/infrastructure/use-store.ts';
import { changeToken, listTokens, newToken, stopToken, TOKENS } from './support/agent.ts';
import {
  addPasskey,
  ALLOWED,
  base64Url,
  type Browser,
  count,
  dump,
  expectError,
  OTHER_ALLOWED,
  register,
} from './support/client.ts';
import { addProduct, Agent, beforeWrite, type Cf, connect, rpc, setUp } from './support/mcp.ts';
import { meteredD1 } from './support/metered.ts';
import { DAY, runDaily } from './support/reset.ts';

const MESSAGE =
  'いつもと違う国から使われたので止めました。心当たりがあれば、持ち主がアプリの設定で許可してください。';
const AWAY = { text: MESSAGE, isError: true };
const JP: Cf = { country: 'JP', asn: 64_500, asOrganization: 'Kumonoue Net' };
const US: Cf = { country: 'US', asn: 64_501, asOrganization: 'Hoshizora Cloud' };
const RU: Cf = { country: 'RU', asn: 64_502, asOrganization: 'Fictional Telecom' };
const SUBJECT = 'くらし台帳のエージェントが、いつもと違う国から使われました';

const run = (query: string, ...values: unknown[]) =>
  env.DB.prepare(query)
    .bind(...values)
    .run();
const all = async (query: string) => (await env.DB.prepare(query).all()).results;

async function ready(overrides: Parameters<typeof setUp>[0] = {}) {
  const made = await setUp(overrides);
  const { browser, server, sent } = made;
  const { authKey } = made.account.request;
  const { id } = made.made.body;
  const from = (cf: Cf | undefined) => new Agent(server, made.agent.token, cf);
  const token = async (who = id) =>
    (await listTokens(browser)).tokens.find((one) => one.id === who);
  return {
    ...made,
    id,
    from,
    find: (cf: Cf | undefined) => from(cf).result('find_products'),
    allow: (country: string) =>
      changeToken(browser, id, { change: 'allow-country', country, authKey }),
    forbid: (country: string) => changeToken(browser, id, { change: 'forbid-country', country }),
    anywhere: () => changeToken(browser, id, { change: 'anywhere', authKey }),
    usual: () => changeToken(browser, id, { change: 'usual-countries' }),
    places: async () => (await token())?.places,
    uses: () => usesOf(browser, id),
    mails: () => sent.filter(({ body }) => body.subject === SUBJECT),
  };
}

const usesOf = async (browser: Browser, id: string) => {
  const response = await browser.get(`${TOKENS}/${id}/uses`);
  expect(response.status).toBe(200);
  return agentUsesResponseSchema.parse(await response.json()).uses;
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('いつもの国', () => {
  it('はじめに使えた国を覚え、違う国からは、どの道具でも、中身を返さず、回数も増やさない', async () => {
    const { server, account, library, browser } = await ready();
    const product = await addProduct(library, account, { name: 'ひみつの製品' });
    const { text, body } = await connect(browser, account, { canDelete: true });
    const [home, away] = [new Agent(server, text, JP), new Agent(server, text, US)];
    expect((await home.result('find_products')).text).toContain('ひみつの製品');
    expect((await listTokens(browser)).tokens.find(({ id }) => id === body.id)?.places).toEqual({
      ...{ anywhere: false, countries: ['JP'], blocked: [] },
    });

    const toolsOf = async (agent: Agent) => (await agent.send(rpc('tools/list'))).json();
    const tools = (await toolsOf(home)) as { result: { tools: { name: string }[] } };
    expect(tools.result.tools.length).toBeGreaterThan(10);
    const state = () =>
      all('SELECT last_used_day, calls, writes, deletes, countries FROM agent_tokens');
    const before = [
      await state(),
      await all('SELECT * FROM products'),
      await all('SELECT * FROM agent_uses'),
    ];
    for (const { name } of tools.result.tools) {
      for (const input of [{}, { id: product, query: 'ひみつ', name: '足すもの', version: 1 }]) {
        expect(await away.result(name, input)).toEqual(AWAY);
      }
    }
    expect([
      await state(),
      await all('SELECT * FROM products'),
      await all('SELECT * FROM agent_uses'),
    ]).toEqual(before);
    // 一時停止と同じに、つないだアプリが外さないよう、一覧は使える間と同じに答える
    expect(await toolsOf(away)).toEqual(tools);
    expect((await home.result('find_products')).isError).toBe(false);
  });

  it('2 つの国から同時に来ても、覚えるのは 1 つだけで、もう 1 つは断る', async () => {
    const { find, places } = await ready();
    const results = await Promise.all([find(JP), find(US), find(JP), find(US)]);
    const [country] = (await places())?.countries ?? [];
    expect(['JP', 'US']).toContain(country);
    expect((await places())?.countries).toHaveLength(1);
    const isJapan = country === 'JP';
    expect(results.map(({ isError }) => isError)).toEqual([
      ...[!isJapan, isJapan, !isJapan, isJapan],
    ]);
    expect(await all('SELECT calls FROM agent_tokens')).toEqual([{ calls: 2 }]);
    for (const result of results.filter(({ isError }) => isError)) expect(result).toEqual(AWAY);
  });

  it('確かめた後、数える前に、ほかの国が先に覚えられたら、断る', async () => {
    const { server, find, places } = await ready();
    const { DB } = server.env;
    server.env.DB = {
      prepare: DB.prepare.bind(DB),
      batch: async (statements: D1PreparedStatement[]) => {
        server.env.DB = DB;
        await run("UPDATE agent_tokens SET countries = 'JP'");
        return DB.batch(statements);
      },
    } as unknown as D1Database;
    expect(await find(US)).toEqual(AWAY);
    expect(await places()).toMatchObject({ countries: ['JP'], blocked: [{ country: 'US' }] });
    expect(await count('agent_tokens', 'calls > 0')).toBe(0);
  });

  it('前からあるトークンは、次に使えた国を覚える。使えなかった国は覚えない', async () => {
    const { from, find, places } = await ready({ AGENT_ACCOUNT_CALL_DAILY_LIMIT: '1' });
    await run("UPDATE agent_tokens SET last_used_day = '2026-12-26', calls = 1");
    // 1 日の回数に達しているか、引数を間違えている
    expect((await find(US)).isError).toBe(true);
    await run('UPDATE agent_tokens SET calls = 0');
    expect((await from(US).result('get_product', {})).isError).toBe(true);
    await from(US).send(rpc('tools/list'));
    expect((await places())?.countries).toBeNull();
    expect((await find(JP)).isError).toBe(false);
    expect((await places())?.countries).toEqual(['JP']);
  });

  it.each([
    ['XX', { country: 'XX' }],
    ['XX', {}],
    ['XX', { country: '' }],
    ['XX', { country: 'jp' }],
    ['XX', { country: 'JP,US' }],
    ['XX', { country: 1 }],
    ['T1', { country: 'T1' }],
  ])('分からない国と Tor (%s) は、はじめてでも覚えず、断る: %j', async (country, cf) => {
    const { find, places, anywhere } = await ready();
    expect(await find(cf)).toEqual(AWAY);
    expect(await places()).toMatchObject({ countries: null, blocked: [{ country }] });
    expect((await find(JP)).isError).toBe(false);
    expect(await find(cf)).toEqual(AWAY);
    expect((await anywhere()).status).toBe(204);
    expect((await find(cf)).isError).toBe(false);
    expect((await places())?.countries).toEqual(['JP']);
  });

  it('request.cf がないのは、手元だけ日本とし、ほかの環境では断る', async () => {
    const { server, find, places } = await ready();
    server.env.APP_ENV = 'production';
    expect(await find(undefined)).toEqual(AWAY);
    server.env.APP_ENV = 'local';
    expect((await find(undefined)).isError).toBe(false);
    expect((await places())?.countries).toEqual(['JP']);
  });

  it('送り手が付けたヘッダの国は、信用しない', async () => {
    const { from, find } = await ready();
    await find(JP);
    const response = await from(US).send(
      rpc('tools/call', { name: 'find_products', arguments: {} }),
      { 'CF-IPCountry': 'JP', 'X-Country': 'JP', 'X-Forwarded-For': '192.0.2.1' },
    );
    expect(await response.text()).toContain(MESSAGE);
  });

  it.each(['add_product', 'update_product', 'delete_product'])(
    '%s の書く直前に国を外されたら、書かない',
    async (name) => {
      const made = await ready();
      const { server, browser, account, library } = made;
      const id = await addProduct(library, account);
      const { text } = await connect(browser, account, { canDelete: true });
      const agent = new Agent(server, text, US);
      const products = () => all('SELECT * FROM products ORDER BY id');
      const before = await products();
      beforeWrite(made, () => run("UPDATE agent_tokens SET countries = 'JP'"));
      const input = {
        add_product: { name: '架空の炊飯器' },
        update_product: { id, version: 1, maker: '架空電機' },
        delete_product: { id, version: 1, name: '架空の加湿器' },
      }[name];
      expect(await agent.result(name, input)).toEqual(AWAY);
      expect(await products()).toEqual(before);
      expect(await count('agent_tokens', 'writes > 0 OR deletes > 0')).toBe(0);
    },
  );

  it('一時停止していれば、違う国からでも、一時停止とだけ伝える', async () => {
    const { browser, id, find, mails, places } = await ready();
    await find(JP);
    await changeToken(browser, id, { change: 'pause' });
    expect((await find(US)).text).toContain('一時停止');
    expect((await places())?.blocked).toEqual([]);
    expect(mails()).toHaveLength(0);
  });

  it('知らないトークンは、どの国からでも、今までどおり 401 で、何も残さない', async () => {
    const { server, browser, account, id } = await ready();
    await stopToken(browser, id);
    const before = await dump();
    for (const token of [(await newToken(account)).text, 'trs_x']) {
      expect((await new Agent(server, token, US).call('find_products')).status).toBe(401);
    }
    expect(await dump()).toBe(before);
  });
});

describe('国を足す・外す', () => {
  it('足すのと、どの国からでもにするのは、証しがないか違えば断り、何も書かない', async () => {
    const { browser, id, find } = await ready();
    await find(JP);
    await find(US);
    const before = await dump();
    const wrong = base64Url(new Uint8Array(32).fill(9));
    for (const change of [{ change: 'allow-country', country: 'US' }, { change: 'anywhere' }]) {
      await expectError(await changeToken(browser, id, change), 400, 'invalid_request');
      await expectError(
        await changeToken(browser, id, { ...change, authKey: wrong }),
        403,
        'proof_rejected',
      );
    }
    expect(await dump()).toBe(before);
    expect(await find(US)).toEqual(AWAY);
  });

  it('証しを出して足すと使え、外すとすぐに使えない。外すのに証しは要らない', async () => {
    const { find, allow, forbid, places } = await ready();
    await find(JP);
    await find(US);
    expect((await places())?.blocked).toHaveLength(1);
    expect((await allow('US')).status).toBe(204);
    expect(await places()).toEqual({ anywhere: false, countries: ['JP', 'US'], blocked: [] });
    expect((await find(US)).isError).toBe(false);
    expect((await find(JP)).isError).toBe(false);
    expect((await forbid('JP')).status).toBe(204);
    expect((await places())?.countries).toEqual(['US']);
    expect(await find(JP)).toEqual(AWAY);
    expect((await find(US)).isError).toBe(false);
  });

  it('すべて外すと、どの国からも使えない。次に使った国を、証しなしで覚えさせない', async () => {
    const { find, allow, forbid, places } = await ready();
    await find(JP);
    expect((await forbid('JP')).status).toBe(204);
    expect(await find(US)).toEqual(AWAY);
    expect(await find(JP)).toEqual(AWAY);
    expect((await places())?.countries).toEqual([]);
    expect((await allow('US')).status).toBe(204);
    expect((await places())?.countries).toEqual(['US']);
  });

  it('どの国からでもにした後は、証しなしで元に戻せ、覚えた国だけに戻る', async () => {
    const { find, anywhere, usual, places } = await ready();
    await find(JP);
    await find(RU);
    expect((await anywhere()).status).toBe(204);
    expect((await find(US)).isError).toBe(false);
    expect(await places()).toEqual({ anywhere: true, countries: ['JP'], blocked: [] });
    expect((await usual()).status).toBe(204);
    expect(await find(US)).toEqual(AWAY);
    expect((await find(JP)).isError).toBe(false);
  });

  it('覚えるのは 3 つまで。もうある国は、書かずに成功にする', async () => {
    const { find, allow, forbid, places } = await ready();
    await find(JP);
    for (const country of ['US', 'FR']) expect((await allow(country)).status).toBe(204);
    const before = await dump();
    await expectError(await allow('DE'), 409, 'agent_country_limit_reached');
    expect((await allow('FR')).status).toBe(204);
    expect((await forbid('DE')).status).toBe(204);
    expect(await dump()).toBe(before);
    expect((await forbid('US')).status).toBe(204);
    expect((await allow('DE')).status).toBe(204);
    expect((await places())?.countries).toEqual(['JP', 'FR', 'DE']);
    // 同時に足しても超えない
    await forbid('FR');
    await Promise.all([allow('IT'), allow('ES')]);
    expect((await places())?.countries).toHaveLength(3);
  });

  it.each(['XX', 'T1', 'us', 'USA', '', 'U,', 1])(
    '国でないもの (%j) は、足せない',
    async (country) => {
      const { browser, id, account } = await ready();
      const { authKey } = account.request;
      for (const change of ['allow-country', 'forbid-country']) {
        const body = { change, country, ...(change === 'allow-country' && { authKey }) };
        await expectError(await changeToken(browser, id, body), 400, 'invalid_request');
      }
    },
  );

  it('ほかの人のトークンは、国も変えられず、記録も見えない', async () => {
    const { sent, server, browser, id, find } = await ready();
    await find(JP);
    const other = await register(server, sent, OTHER_ALLOWED);
    const { authKey } = other.account.request;
    const before = await dump();
    for (const change of [
      { change: 'allow-country', country: 'US', authKey },
      { change: 'anywhere', authKey },
      { change: 'forbid-country', country: 'JP' },
      { change: 'usual-countries' },
    ]) {
      await expectError(await changeToken(other.browser, id, change), 404, 'not_found');
    }
    for (const wanted of [id, crypto.randomUUID(), 'x']) {
      await expectError(await other.browser.get(`${TOKENS}/${wanted}/uses`), 404, 'not_found');
    }
    expect(await dump()).toBe(before);
    expect(await usesOf(browser, id)).toHaveLength(1);
  });
});

describe('違う国を断ったこと', () => {
  it('国ごとに、その日のはじめの 1 回を残す。1 日に 3 か国まで', async () => {
    const { server, find, places } = await ready();
    await find(JP);
    const first = server.time;
    for (const country of ['US', 'RU', 'US', 'FR', 'DE']) {
      server.time += 1000;
      expect(await find({ country })).toEqual(AWAY);
    }
    expect(await places()).toMatchObject({
      blocked: [
        { country: 'FR', at: first + 4000 },
        { country: 'RU', at: first + 2000 },
        { country: 'US', at: first + 1000 },
      ],
    });
    server.time += DAY;
    await find({ country: 'US' });
    expect((await places())?.blocked[0]).toEqual({ country: 'US', at: server.time });
  });

  it('メールは、1 つのトークンにつき 7 日に 1 通。国も名前も書かない', async () => {
    const { server, find, mails } = await ready();
    await find(JP);
    const start = server.time;
    for (const [after, sent] of [
      [0, 1],
      [1000, 1],
      [6 * DAY, 1],
      [7 * DAY - 1, 1],
      [7 * DAY, 2],
      [7 * DAY + 1000, 2],
    ] as const) {
      server.time = start + after;
      await Promise.all([find(US), find(RU)]);
      expect([after, mails().length]).toEqual([after, sent]);
    }
    const [mail] = mails();
    expect(mail?.to).toBe(ALLOWED);
    expect(JSON.stringify(mail?.body)).not.toMatch(/アメリカ|ロシア|US|RU|お手伝い|Cloud/);
    expect(await count('notices')).toBe(0);
  });

  it('残せなくても、同じ答えを返す', async () => {
    const { find, mails } = await ready();
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await find(JP);
    await run(
      "CREATE TRIGGER broken BEFORE INSERT ON agent_blocks BEGIN SELECT RAISE(ABORT, 'broken'); END",
    );
    try {
      expect(await find(US)).toEqual(AWAY);
      expect(mails()).toHaveLength(0);
      expect(logged.mock.calls).toEqual([['unhandled_error']]);
    } finally {
      await run('DROP TRIGGER broken');
    }
  });

  it('ほかの知らせの数を使わず、枠が少なければ、ほかの知らせに残す', async () => {
    const { server, browser, account, find, mails, sent } = await ready({
      EMAIL_NOTICE_DAILY_LIMIT: '8',
      EMAIL_NOTICE_MONTHLY_LIMIT: '240',
    });
    // 2 つ目のトークンの分は、その日には送らない
    const second = new Agent(server, (await connect(browser, account)).text, JP);
    await second.result('find_products');
    second.cf = US;
    server.time += DAY;
    await find(JP);
    await find(US);
    await second.result('find_products');
    expect(mails()).toHaveLength(1);
    expect(await count('notices', "kind = 'agent-blocked'")).toBe(1);
    for (let index = 0; index < 3; index += 1) await addPasskey(browser, account);
    expect(
      sent.filter(({ body }) => body.subject === 'くらし台帳にパスキーを追加しました'),
    ).toHaveLength(3);
    // 送り直しでも、枠の半分をほかの知らせに残す
    await runDaily(server, server.time + 60 * 60_000);
    expect(mails()).toHaveLength(1);
    await runDaily(server, server.time + DAY);
    expect(mails()).toHaveLength(2);
  });

  it('送り直しは、ほかの人のどの知らせよりも後にする', async () => {
    const { server, sent, account } = await ready({
      EMAIL_NOTICE_DAILY_LIMIT: '4',
      EMAIL_NOTICE_MONTHLY_LIMIT: '240',
    });
    const other = await register(server, sent, OTHER_ALLOWED);
    const now = server.time + DAY;
    const put = (accountId: string, kind: string, at: number) =>
      run(
        'INSERT INTO notices VALUES (?, ?, ?, ?, ?, NULL, NULL)',
        crypto.randomUUID(),
        ...[accountId, kind, at, now + 7 * DAY],
      );
    await put(account.request.accountId, 'agent-blocked', now - 20 * 60 * 60_000);
    for (let index = 0; index < 3; index += 1) {
      await put(other.account.request.accountId, 'passkey-added', now - 19 * 60 * 60_000 + index);
    }
    const before = sent.length;
    await runDaily(server, now);
    expect(sent.slice(before).map(({ to }) => to)).toEqual(Array(3).fill(OTHER_ALLOWED));
    expect(await count('notices', "kind = 'agent-blocked'")).toBe(1);
  });
});

describe('使った記録', () => {
  it('日・国・ネットワークごとに、読む・足す直す・消すの回数と、最後の時刻を足していく', async () => {
    const { server, browser, account, library } = await ready();
    const product = await addProduct(library, account);
    const { text, body } = await connect(browser, account, { canDelete: true });
    const agent = new Agent(server, text, JP);
    // 日本の日付で分ける。UTC では同じ日
    server.time = Date.UTC(2026, 11, 26, 14, 59);
    await agent.result('find_products');
    // 断られて書かなかったものは、読んだ回数に入れる
    await agent.result('delete_product', { id: product, version: 9, name: '架空の加湿器' });
    const evening = server.time;
    server.time += 60_000;
    await agent.read('add_product', { name: '架空の炊飯器' });
    await agent.read('update_product', { id: product, version: 1, maker: '架空電機' });
    await agent.result('delete_product', { id: product, version: 2, name: '架空の加湿器' });
    agent.cf = { ...JP, asn: 64_510, asOrganization: 'Mori Mobile' };
    server.time += 1;
    await agent.result('find_products');
    const place = { country: 'JP', asn: 64_500, network: 'Kumonoue Net' };
    expect(await usesOf(browser, body.id)).toEqual([
      {
        ...{ day: '2026-12-27', reads: 1, writes: 0, deletes: 0, lastAt: server.time },
        place: { country: 'JP', asn: 64_510, network: 'Mori Mobile', isNew: true },
      },
      {
        ...{ day: '2026-12-27', reads: 0, writes: 2, deletes: 1, lastAt: server.time - 1 },
        place: { ...place, isNew: false },
      },
      {
        ...{ day: '2026-12-26', reads: 2, writes: 0, deletes: 0, lastAt: evening },
        place: { ...place, isNew: true },
      },
    ]);
  });

  it('1 日に分けて残すのは 5 つまで。超えた分は「そのほか」の 1 行にまとめ、次の日はまた分ける', async () => {
    const { server, find, uses } = await ready();
    const go = (asn: number) => find({ country: 'JP', asn, asOrganization: `Net ${String(asn)}` });
    for (let asn = 1; asn <= 9; asn += 1) await go(asn);
    await go(1);
    const today = await uses();
    expect(today).toHaveLength(6);
    expect(today.find(({ place }) => place === null)).toMatchObject({ reads: 4 });
    expect(today.find(({ place }) => place?.asn === 1)).toMatchObject({ reads: 2 });
    server.time += DAY;
    await go(9);
    await go(1);
    expect((await uses()).slice(0, 2).map(({ place }) => place)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ asn: 9, isNew: true }),
        expect.objectContaining({ asn: 1, isNew: false }),
      ]),
    );
  });

  it('同時に来ても、回数を落とさず、行の上限も超えない', async () => {
    const { find, uses } = await ready();
    await Promise.all(
      Array.from({ length: 16 }, (_, index) => find({ country: 'JP', asn: 1 + (index % 8) })),
    );
    const found = await uses();
    expect(found).toHaveLength(6);
    expect(found.reduce((sum, { reads }) => sum + reads, 0)).toBe(16);
  });

  it('30 日の分だけを見せ、片付けで消す。トークンをなくすと、一緒に消える', async () => {
    const { server, browser, id, find, uses } = await ready();
    await find(JP);
    await find(US);
    await run('UPDATE sessions SET expires_at = ?', server.time + 90 * DAY);
    server.time += 29 * DAY;
    expect(await uses()).toHaveLength(1);
    await runDaily(server, server.time);
    expect([await count('agent_uses'), await count('agent_blocks')]).toEqual([1, 1]);
    server.time += DAY;
    expect(await uses()).toEqual([]);
    await runDaily(server, server.time);
    expect([await count('agent_uses'), await count('agent_blocks')]).toEqual([0, 0]);
    await find(JP);
    await find(US);
    await stopToken(browser, id);
    await expectError(await browser.get(`${TOKENS}/${id}/uses`), 404, 'not_found');
    await runDaily(server, server.time + DAY);
    expect(await count('agent_tokens')).toBe(0);
    expect([await count('agent_uses'), await count('agent_blocks')]).toEqual([0, 0]);
  });

  it('残せなくても、道具の答えは変えない', async () => {
    const { account, library, find, uses } = await ready();
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await addProduct(library, account);
    await run(
      "CREATE TRIGGER broken BEFORE INSERT ON agent_uses BEGIN SELECT RAISE(ABORT, 'broken'); END",
    );
    try {
      expect(await find(JP)).toMatchObject({ isError: false });
    } finally {
      await run('DROP TRIGGER broken');
    }
    expect(logged.mock.calls).toEqual([['unhandled_error']]);
    expect(await uses()).toEqual([]);
  });

  it('番号と名前が変な値でも、決まった形にして残す', async () => {
    const { find, uses } = await ready();
    const name = `Net\u0000\u202e\n  ${'長'.repeat(200)}`;
    await find({ country: 'JP', asn: '64500', asOrganization: name });
    await find({ country: 'JP', asn: -1, asOrganization: 5 });
    const [use, ...rest] = await uses();
    expect(rest).toEqual([]);
    expect(use?.place).toMatchObject({ asn: 0, network: `Net ${'長'.repeat(96)}` });
  });

  it('IP アドレスを D1 に残さない。国もネットワークも、ログに出さない', async () => {
    const { from } = await ready();
    const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map((name) =>
      vi.spyOn(console, name).mockImplementation(() => undefined),
    );
    const address = '192.0.2.123';
    const headers = { 'CF-Connecting-IP': address, 'X-Real-IP': address };
    const call = rpc('tools/call', { name: 'find_products', arguments: { query: 'ひみつの問い' } });
    await from({ ...JP, clientIp: address } as Cf).send(call, headers);
    await from(US).send(call, headers);
    await run(
      "CREATE TRIGGER broken BEFORE UPDATE ON agent_uses BEGIN SELECT RAISE(ABORT, 'broken'); END",
    );
    try {
      await from(JP).send(call, headers);
    } finally {
      await run('DROP TRIGGER broken');
    }
    const whole = await dump();
    expect(whole).toContain('Kumonoue Net');
    expect(whole).not.toContain(address);
    expect(whole).not.toContain('ひみつの問い');
    const text = JSON.stringify(logs.map(({ mock }) => mock.calls));
    expect(text).toContain('unhandled_error');
    expect(text).not.toMatch(/JP|US|Kumonoue|Hoshizora|64500|192\.0/);
  });
});

describe('D1 に書く行', () => {
  // docs/cost.md と tools/deploy/config.test.ts が、この数で見込む
  it('使うと、回数と記録の 2 行。断ると、国ごとに 1 日 1 行と、7 日に 1 度の知らせの分だけ', async () => {
    const { DB, written, read } = meteredD1(env.DB);
    const { server, id, find, allow, forbid, anywhere, usual } = await ready({ DB });
    const cost = async (action: () => Promise<unknown>) => {
      const before = written();
      await action();
      return written() - before;
    };
    expect(await cost(() => find(JP))).toBe(2);
    expect(await cost(() => find(JP))).toBe(2);
    // 断った国の 1 行、知らせを置く・印・消すの 3 行、送った数の 3 行
    expect(await cost(() => find(US))).toBe(1 + 3 + 3);
    expect(await cost(() => find(RU))).toBe(1);
    expect(await cost(() => find({ country: 'FR' }))).toBe(1);
    for (const cf of [US, RU, { country: 'DE' }]) expect(await cost(() => find(cf))).toBe(0);
    expect(await cost(() => allow('US'))).toBeLessThanOrEqual(2);
    expect(await cost(() => forbid('US'))).toBe(1);
    expect(await cost(() => forbid('US'))).toBe(0);
    expect(await cost(() => anywhere())).toBeLessThanOrEqual(2);
    expect(await cost(() => usual())).toBe(1);
    expect(await cost(() => usual())).toBe(0);

    // 断られ続けても、読む行は、残っている断った記録の数で増えない
    await run(
      `INSERT INTO agent_blocks WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 80)
       SELECT id, char(65 + i / 26, 65 + i % 26), 1 FROM agent_tokens, n`,
    );
    const seen = read();
    await find(RU);
    expect(read() - seen).toBeLessThan(40);

    // 残っている 30 日分を読むのは、その日にはじめての場所のときだけ
    await run(
      `INSERT INTO agent_uses WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 139)
       SELECT id, date('2026-11-27', (i / 5) || ' days'), 'JP', i % 5 + 1, '', 0, 1, 0, 0, 1 FROM agent_tokens, n`,
    );
    server.time += DAY;
    await find(JP);
    const note = async () => {
      const before = read();
      await agentUseLog(
        DB,
        { country: 'JP', asn: 64_500, network: '' },
        // 使わない
        () => expect.fail(),
      ).note(id, { reads: 1, writes: 0, deletes: 0 }, server.time);
      return read() - before;
    };
    expect(await note()).toBeLessThan(20);
  });
});
