// 使える国と使った記録を、壊しにいくテスト (docs/stage-4.md の「使える国と、使った記録」)。製品と場所は架空のもの
import { agentUsesResponseSchema } from '@torisetsu/contract/agent';
import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { changeToken, listTokens, stopToken, TOKENS } from './support/agent.ts';
import { addShared, setUpShared } from './support/agent-shared.ts';
import { type Browser, captureMail, count } from './support/client.ts';
import { addProduct, Agent, type Cf, connect, rpc, setUp } from './support/mcp.ts';
import { DAY, runDaily } from './support/reset.ts';
import { at, ON } from './support/signals.ts';

const JP: Cf = { country: 'JP', asn: 64_500, asOrganization: 'Kumonoue Net' };
const US: Cf = { country: 'US', asn: 64_501, asOrganization: 'Hoshizora Cloud' };
const AWAY = { text: expect.stringContaining('いつもと違う国') as string, isError: true };
const SUBJECT = 'くらし台帳のエージェントが、いつもと違う国から使われました';
const SECRET = 'ひみつ';

const run = (query: string, ...values: unknown[]) =>
  env.DB.prepare(query)
    .bind(...values)
    .run();
const all = async (query: string) => (await env.DB.prepare(query).all()).results;

/** 道具が書きうるもの。呼んだ回数と国は入れない */
async function written(): Promise<string> {
  const queries = [
    'SELECT * FROM products ORDER BY id',
    'SELECT * FROM product_writes',
    'SELECT * FROM reminder_signals ORDER BY record_id',
    'SELECT * FROM signal_counts',
    'SELECT * FROM household_events',
    'SELECT * FROM household_counts',
    'SELECT writes, deletes FROM agent_tokens',
  ];
  return JSON.stringify(await Promise.all(queries.map(all)));
}

const usesOf = async (browser: Browser, id: string) => {
  const response = await browser.get(`${TOKENS}/${id}/uses`);
  expect(response.status).toBe(200);
  return agentUsesResponseSchema.parse(await response.json()).uses;
};

const OIL = '00000000000a';
const STOCK = {
  kind: 'asset',
  asset: { type: 'stock-jp', code: '0000' },
  lots: [
    {
      ...{ id: '000000000001', holder: 'はると', account: 'ひかり証券' },
      ...{ quantity: 100, cost: 2000, boughtOn: '2024-02-03' },
    },
  ],
};
const FUND = {
  kind: 'asset',
  asset: { type: 'fund', per: 10_000 },
  lots: [{ id: '000000000001', holder: 'はると', quantity: 100_000, cost: 20_000 }],
};
const DAILY = { repeat: 'daily', time: '07:15' };

type Call = readonly [name: string, input: object, kind: 'read' | 'write' | 'delete'];

/** すべての道具の、成り立つ呼び出し。先に記録を用意する */
async function everyCall(
  agent: Agent,
  add: (fields: object) => Promise<string>,
  vault: object,
): Promise<Call[]> {
  const named = (name: string, fields: object) => add({ name: `${SECRET}の${name}`, ...fields });
  const plain = await named('加湿器', {});
  const removed = await named('扇風機', {});
  const supply = await named('洗剤', { kind: 'supply' });
  const battery = await named('電池', { kind: 'supply', standard: { quantity: 4, unit: '本' } });
  const care = await named('車', { kind: 'car', care: [{ id: OIL, name: 'オイル交換' }] });
  const stock = await named('自動車の株', STOCK);
  const fund = await named('投資信託', FUND);
  const reminder = async (name: string) => {
    const fields = { ...vault, ...DAILY, name: `${SECRET}の${name}` };
    const answer = await agent.read<{ reminder: { id: string } }>('add_reminder', fields);
    return answer.reminder.id;
  };
  const [edited, done] = [await reminder('水やり'), await reminder('薬')];
  const calls: Call[] = [
    ['find_products', { query: SECRET }, 'read'],
    ['get_product', { id: plain }, 'read'],
    ['list_stale_assets', {}, 'read'],
    ['find_reminders', {}, 'read'],
    ['add_product', { name: '架空の炊飯器' }, 'write'],
    ['record_purchase', { id: supply, price: 100 }, 'write'],
    ['record_stock', { id: battery, quantity: 2 }, 'write'],
    ['record_care', { id: care, taskId: OIL }, 'write'],
    ['record_fuel', { id: care, price: 3400, quantity: 20, odometer: 1300 }, 'write'],
    [
      'record_trade',
      { id: stock, kind: 'buy', holder: 'はると', on: '2026-12-01', quantity: 1, price: 2000 },
      'write',
    ],
    ['set_fund_plan', { id: fund, monthly: { amount: 30_000, day: 10 } }, 'write'],
    ['update_assets', { updates: [{ id: stock, price: 2700, priceOn: '2026-12-25' }] }, 'write'],
    ['update_prices', { prices: [{ id: stock, price: 2710, priceOn: '2026-12-25' }] }, 'write'],
    ['record_stock_split', { id: stock, on: '2027-01-15', from: 1, to: 2, checked: true }, 'write'],
    ['update_product', { id: plain, version: 1, maker: '架空電機' }, 'write'],
    ['add_reminder', { ...DAILY, name: '架空の掃除' }, 'write'],
    ['update_reminder', { id: edited, version: 1, name: '違う文' }, 'write'],
    ['complete_reminder', { id: done, round: '2026-12-27T07:15' }, 'write'],
    ['delete_product', { id: removed, version: 1, name: `${SECRET}の扇風機` }, 'delete'],
  ];
  return calls.map(([name, input, kind]) => [name, { ...vault, ...input }, kind]);
}

async function toolNames(agent: Agent): Promise<string[]> {
  const response = await agent.send(rpc('tools/list'));
  const { result } = await response.json<{ result: { tools: { name: string }[] } }>();
  return result.tools.map(({ name }) => name);
}

async function personal(overrides: object = {}) {
  const made = await setUp({ ...ON, ...overrides });
  const { server, account, library, browser } = made;
  const { text, body } = await connect(browser, account, { canDelete: true });
  const agent = new Agent(server, text, JP);
  const add = (fields: object) => addProduct(library, account, fields);
  return { server, browser, account, agent, id: body.id, add, vault: {} };
}

async function shared() {
  const made = await setUpShared({}, ON);
  const { server, owner, guest, agent } = made;
  agent.cf = JP;
  const [token] = (await listTokens(guest.browser)).tokens;
  const add = (fields: object) => addShared(owner, fields);
  const id = token?.id ?? '';
  return { server, browser: guest.browser, agent, id, add, vault: { vault: made.vault } };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe.each([
  ['自分の保管庫', personal],
  ['共有の保管庫', shared],
])('すべての道具 (%s)', (_, ready) => {
  it('違う国からと、数えた直後に国を外されたときは、何も返さず、書かない。いつもの国なら書いた回数になる', async () => {
    const { server, browser, agent, id, add, vault } = await ready();
    server.time = at('2026-12-26 12:00');
    const calls = await everyCall(agent, add, vault);
    server.time = at('2026-12-27 07:20');
    const names = new Set(calls.map(([name]) => name));
    expect((await toolNames(agent)).filter((name) => name !== 'list_vaults' && !names.has(name))) //
      .toEqual([]);
    const before = await written();
    const listed: Call[] = 'vault' in vault ? [['list_vaults', {}, 'read'], ...calls] : calls;

    agent.cf = US;
    for (const [name, input] of listed) {
      expect([name, await agent.result(name, input)]).toEqual([name, AWAY]);
    }
    expect(await written()).toBe(before);

    agent.cf = JP;
    await run(
      "CREATE TRIGGER moved AFTER UPDATE OF calls ON agent_tokens BEGIN UPDATE agent_tokens SET countries = 'US' WHERE id = NEW.id; END",
    );
    try {
      for (const [name, input, kind] of listed) {
        await run("UPDATE agent_tokens SET countries = 'JP'");
        const { text, isError } = await agent.result(name, input);
        expect([name, text.includes(SECRET), text.includes('架空の一家')]) //
          .toEqual([name, false, false]);
        if (kind !== 'read') expect([name, isError]).toEqual([name, true]);
      }
    } finally {
      await run('DROP TRIGGER moved');
    }
    expect(await written()).toBe(before);

    // 上の呼び出しが、引数の間違いで断られていたのではないこと。記録は次の日の分で数える
    await run("UPDATE agent_tokens SET countries = 'JP'");
    server.time += DAY;
    const done = { reads: 0, writes: 0, deletes: 0 };
    for (const [name, input, kind] of calls) {
      // 日を進めたので、済ませる回も次の日のもの
      const now = name === 'complete_reminder' ? { ...input, round: '2026-12-28T07:15' } : input;
      const answered = await agent.result(name, now);
      expect([name, answered.isError, answered.text]).toEqual([name, false, expect.any(String)]);
      done[kind === 'read' ? 'reads' : kind === 'write' ? 'writes' : 'deletes'] += 1;
    }
    const today = (await usesOf(browser, id)).filter(({ day }) => day === '2026-12-28');
    expect(today).toEqual([expect.objectContaining(done)]);
  });
});

const agentCalls = async () =>
  (await env.DB.prepare('SELECT sum(calls) AS calls FROM agent_tokens').first<number>('calls')) ??
  0;

describe('国を足す・外すと、呼び出しの競争', () => {
  async function ready() {
    const made = await personal();
    const { authKey } = made.account.request;
    const { browser, id } = made;
    const change = (body: object) => changeToken(browser, id, body);
    await made.agent.result('find_products');
    return {
      ...made,
      allow: (country: string) => change({ change: 'allow-country', country, authKey }),
      forbid: (country: string) => change({ change: 'forbid-country', country }),
      countries: async () =>
        (await listTokens(browser)).tokens.find((one) => one.id === id)?.places?.countries,
    };
  }

  it('同じ国を同時に足しても 1 つ。足すのと外すのが同時でも、どちらも残る', async () => {
    const { allow, forbid, countries } = await ready();
    await Promise.all([allow('US'), allow('US'), allow('US'), allow('US')]);
    expect(await countries()).toEqual(['JP', 'US']);
    await Promise.all([forbid('JP'), allow('FR')]);
    expect(await countries()).toEqual(['US', 'FR']);
    await Promise.all([forbid('US'), forbid('FR'), forbid('US')]);
    expect(await countries()).toEqual([]);
    await Promise.all(['JP', 'US', 'FR', 'DE', 'IT'].map(allow));
    const found = (await countries()) ?? [];
    expect(found).toHaveLength(3);
    expect(new Set(found).size).toBe(3);
  });

  it('外すのと道具の呼び出しが同時でも、外した後は断る。回数と記録は、答えた分だけ', async () => {
    const { agent, browser, id, forbid } = await ready();
    const [first, , second] = await Promise.all([
      agent.result('find_products'),
      forbid('JP'),
      agent.result('find_products'),
    ]);
    expect(await agent.result('find_products')).toEqual(AWAY);
    const answered = [first, second].filter(({ isError }) => !isError).length;
    for (const result of [first, second]) if (result.isError) expect(result).toEqual(AWAY);
    // 数えた直後に外された呼び出しは、断っても回数に残る。記録は、数えた回数と同じ
    const calls = await agentCalls();
    expect(calls).toBeGreaterThanOrEqual(1 + answered);
    expect(calls).toBeLessThanOrEqual(3);
    const [use] = await usesOf(browser, id);
    expect(use?.reads).toBe(calls);
  });

  it('多くの国から同時に来ても、残すのは 3 か国、メールは 1 通', async () => {
    const { agent } = await ready();
    const sent = captureMail();
    await Promise.all(
      ['US', 'FR', 'DE', 'IT', 'ES', 'RU', 'CN', 'BR'].map((country) =>
        new Agent(agent.server, agent.token, { country }).result('find_products'),
      ),
    );
    expect(await count('agent_blocks')).toBe(3);
    expect(sent.filter(({ body }) => body.subject === SUBJECT)).toHaveLength(1);
  });
});

describe('止まっているトークンとの組み合わせ', () => {
  async function ready() {
    const made = await personal();
    await made.agent.result('find_products');
    return made;
  }
  const untouched = async () => [await count('agent_blocks'), await count('notices')];

  it('違う国からの呼び出しは、使わない日を延ばさない。止まった後は一時停止と答え、再開しても断る', async () => {
    const { server, browser, account, agent, id } = await ready();
    const { authKey } = account.request;
    await run('UPDATE agent_tokens SET idle_days = 7');
    await run('UPDATE sessions SET expires_at = ?', server.time + 90 * DAY);
    agent.cf = US;
    for (let day = 0; day < 10; day += 1) {
      server.time += DAY;
      await agent.result('find_products');
    }
    expect((await agent.result('find_products')).text).toContain('一時停止');
    expect((await changeToken(browser, id, { change: 'resume', authKey })).status).toBe(204);
    expect(await agent.result('find_products')).toEqual(AWAY);
    agent.cf = JP;
    expect((await agent.result('find_products')).isError).toBe(false);
  });

  it.each([
    ['期限切れ', 'UPDATE agent_tokens SET expires_at = 1'],
    ['鍵の版替え', 'UPDATE vaults SET key_version = 9'],
    ['アカウントの無効', 'UPDATE accounts SET disabled_at = 1'],
  ])('%s のトークンは、違う国でも 401 で、何も残さない', async (_, breaking) => {
    const { agent } = await ready();
    const sent = captureMail();
    await run(breaking);
    agent.cf = US;
    expect((await agent.call('find_products')).status).toBe(401);
    expect(await untouched()).toEqual([0, 0]);
    expect(sent).toEqual([]);
  });

  it('「どの国からでも」でも、やめたトークンは使えない', async () => {
    const { browser, account, agent, id } = await ready();
    const { authKey } = account.request;
    expect((await changeToken(browser, id, { change: 'anywhere', authKey })).status).toBe(204);
    await stopToken(browser, id);
    agent.cf = US;
    expect((await agent.call('find_products')).status).toBe(401);
    expect((await changeToken(browser, id, { change: 'usual-countries' })).status).toBe(404);
  });

  it('列が空の前のトークンは、外す・戻すで何も書かず、一時停止の間は覚えない', async () => {
    const made = await personal();
    const { browser, agent, id, account } = made;
    const columns = () => all('SELECT countries, any_country, block_notified_at FROM agent_tokens');
    const before = await columns();
    for (const change of [
      { change: 'forbid-country', country: 'JP' },
      { change: 'usual-countries' },
    ]) {
      expect((await changeToken(browser, id, change)).status).toBe(204);
    }
    await changeToken(browser, id, { change: 'pause' });
    expect((await agent.result('find_products')).text).toContain('一時停止');
    expect(await columns()).toEqual(before);
    const { authKey } = account.request;
    await changeToken(browser, id, { change: 'resume', authKey });
    agent.cf = US;
    expect((await agent.result('find_products')).isError).toBe(false);
    agent.cf = JP;
    expect(await agent.result('find_products')).toEqual(AWAY);
  });
});

describe('日付の境', () => {
  it('断った国は UTC の日で、使った記録は日本の日で分ける', async () => {
    const { server, agent, browser, id } = await personal();
    server.time = Date.UTC(2026, 11, 26, 14, 59, 59, 999);
    await agent.result('find_products');
    server.time += 1;
    await agent.result('find_products');
    expect((await usesOf(browser, id)).map(({ day }) => day)).toEqual(['2026-12-27', '2026-12-26']);

    const at3 = async (countries: string[]) => {
      for (const country of countries) {
        await new Agent(server, agent.token, { country }).result('find_products');
      }
      return all('SELECT country FROM agent_blocks ORDER BY country');
    };
    server.time = Date.UTC(2026, 11, 26, 23, 59, 59, 999);
    expect(await at3(['US', 'FR', 'DE', 'IT'])).toHaveLength(3);
    server.time += 1;
    expect(await at3(['IT'])).toHaveLength(4);
  });

  it('30 日目の終わりまで見せ、次の日本の日の始まりに消す', async () => {
    const { server, agent, browser, id } = await personal();
    await run('UPDATE sessions SET expires_at = ?', server.time + 90 * DAY);
    await agent.result('find_products'); // 12/26 (日本)
    server.time = Date.parse('2027-01-24T23:59:59.999+09:00');
    await runDaily(server, server.time);
    expect(await usesOf(browser, id)).toHaveLength(1);
    server.time += 1;
    expect(await usesOf(browser, id)).toEqual([]);
    await runDaily(server, server.time);
    expect(await count('agent_uses')).toBe(0);
  });
});

describe('知らせのメールが送れないとき', () => {
  it('答えは変えず、7 日の数えは進む。送り直しで 1 通だけ届く', async () => {
    const { server, agent } = await personal();
    await agent.result('find_products');
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    captureMail(() => new Response(null, { status: 500 }));
    agent.cf = US;
    const start = server.time;
    expect(await agent.result('find_products')).toEqual(AWAY);
    expect(await count('notices', "kind = 'agent-blocked'")).toBe(1);
    expect(await all('SELECT block_notified_at AS at FROM agent_tokens WHERE at > 0')).toEqual([
      { at: start },
    ]);
    const sent = captureMail();
    server.time += DAY;
    expect(await agent.result('find_products')).toEqual(AWAY);
    expect(sent).toEqual([]);
    await runDaily(server, server.time);
    await runDaily(server, server.time + DAY);
    expect(sent.filter(({ body }) => body.subject === SUBJECT)).toHaveLength(1);
    expect(await count('notices')).toBe(0);
  });
});

describe('悪意のある request.cf', () => {
  it('大きすぎる名前や、数でない番号でも、答えて、決まった形で残す', async () => {
    const { agent, browser, id } = await personal();
    const hostile = [
      { asn: Number.NaN, asOrganization: 'あ'.repeat(100_000) },
      { asn: 1.5, asOrganization: `${'x'.repeat(99)}\u{1F600}` },
      { asn: 2 ** 60, asOrganization: '\u0000\u202e\u200b' },
      { asn: {}, asOrganization: ['<script>'] },
      { asn: 64_500, asOrganization: "'); DROP TABLE agent_uses; --" },
    ];
    for (const cf of hostile) {
      agent.cf = { country: 'JP', ...cf };
      expect((await agent.result('find_products')).isError).toBe(false);
    }
    const places = (await usesOf(browser, id)).map(({ place }) => place);
    expect(places.map((place) => place?.asn).sort()).toEqual([0, 64_500]);
    for (const place of places) expect(place?.network.length).toBeLessThanOrEqual(100);
    expect(await count('agent_uses')).toBe(2);
  });
});
