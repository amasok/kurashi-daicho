// エージェントが共有の保管庫を使う (docs/stage-5.md の「エージェント」)。名前は架空のもの
import { listAgentTokensResponseSchema } from '@torisetsu/contract/agent';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { AGENT_PAGE } from '../src/contexts/library/application/limits.ts';
import { NAME, newToken, stopToken, TOKENS } from './support/agent.ts';
import {
  addShared,
  allowMember,
  allowVault,
  connectShared,
  newAllowance,
  newSetting,
  newSharedToken,
  noticesOf,
  openShared,
  sendAllowance,
  sendSetting,
  setUpShared,
} from './support/agent-shared.ts';
import { base64Url, expectError, ORIGIN } from './support/client.ts';
import { admit, type Person, setUp } from './support/household.ts';
import {
  Agent,
  beforeWrite,
  connect,
  addProduct,
  current,
  setUp as setUpAlone,
} from './support/mcp.ts';
import { meteredD1 } from './support/metered.ts';

const run = (statement: string, ...values: unknown[]) =>
  env.DB.prepare(statement)
    .bind(...values)
    .run();
const rows = async () => {
  const names = ['products', 'household_events', 'product_writes', 'household_counts'];
  const found = await Promise.all(
    names.map((name) => env.DB.prepare(`SELECT * FROM ${name}`).all()),
  );
  return JSON.stringify(found.map(({ results }) => results));
};
interface Tool {
  name: string;
  description: string;
  inputSchema: { properties: Record<string, { enum?: string[] }> };
}
const toolsOf = async (agent: Agent) => {
  const response = await agent.send(...current('tools/list'));
  return (await response.json<{ result: { tools: Tool[] } }>()).result.tools;
};
const UNAVAILABLE = /^(?:まだ[^。]+。)?vault_unavailable/;
const VIEW_ONLY = /^(?:まだ[^。]+。)?view_only/;

/** 5 つの道具のすべてを、その保管庫で呼ぶ */
const callAll = async (agent: Agent, vault: string, id: string) => {
  const calls = [
    ['find_products', {}],
    ['get_product', { id }],
    ['add_product', { name: '新しいもの', maker: '架空社' }],
    ['update_product', { id, version: 1, price: 1 }],
    ['delete_product', { id, version: 1, name: '共有の加湿器' }],
  ] as const;
  const found = [];
  for (const [name, input] of calls) found.push(await agent.result(name, { vault, ...input }));
  return found;
};

describe('使えるための条件', () => {
  it('許された人のエージェントは、探す・読む・足す・直す・消すができる', async () => {
    const { owner, vault, agent } = await setUpShared();
    const id = await addShared(owner, { name: '共有の加湿器' });
    const { vaults } = await agent.read<{ vaults: object[] }>('list_vaults');
    expect(vaults).toEqual([
      expect.objectContaining({ shared: false, canAdd: true, canDelete: true }),
      { id: vault, name: '架空の一家', shared: true, canAdd: true, canDelete: true },
    ]);
    const { products } = await agent.read('find_products', { vault });
    expect(products.map(({ name }) => name)).toEqual(['共有の加湿器']);
    const answers = await callAll(agent, vault, id);
    expect(answers.map(({ isError }) => isError)).toEqual(Array(5).fill(false));
    // 直したので、前の版では消せない
    expect(answers.at(-1)?.text).toContain('"deleted":false');
    const last = { vault, id, version: 2, name: '共有の加湿器' };
    expect((await agent.result('delete_product', last)).text).toContain('"deleted":true');
    // 自分だけの保管庫には、何も入っていない
    expect((await agent.read('find_products')).products).toEqual([]);
  });

  const missing: [string, (people: { owner: Person; guest: Person }) => Promise<unknown>][] = [
    ['保管庫で許す', ({ owner }) => allowVault(owner, false)],
    ['人ごとに許す', ({ owner, guest }) => allowMember(owner, guest, false)],
    [
      'オーナーが無効でない',
      ({ owner }) => run('UPDATE accounts SET disabled_at = 1 WHERE id = ?', owner.id),
    ],
    [
      'オーナーが切り離しでない',
      ({ owner }) =>
        run("UPDATE accounts SET detached_at = 9e15, detached_by = 'reset' WHERE id = ?", owner.id),
    ],
    [
      'オーナーがいる',
      ({ owner }) => run('UPDATE households SET manager_id = NULL WHERE vault_id = ?', owner.vault),
    ],
    ['いまもメンバー', ({ owner, guest }) => owner.remove(guest)],
    [
      '抜けていない',
      async ({ guest }) => {
        expect((await guest.leave(await guest.newLeave())).status).toBe(204);
      },
    ],
    [
      'いまの版の鍵',
      ({ owner }) => run('UPDATE vaults SET key_version = 9 WHERE id = ?', owner.vault),
    ],
    [
      'トークンの包み',
      ({ owner }) =>
        run(
          "DELETE FROM vault_key_wraps WHERE holder_kind = 'agent' AND vault_id = ?",
          owner.vault,
        ),
    ],
  ];
  it.each(missing)('「%s」を外すと、読むことも書くこともできない', async (_, remove) => {
    const { owner, guest, vault, agent } = await setUpShared();
    const id = await addShared(owner, { name: '共有の加湿器' });
    await remove({ owner, guest });
    const before = await rows();
    for (const { text, isError } of await callAll(agent, vault, id)) {
      expect([isError, text]).toEqual([
        true,
        expect.stringMatching(/vault_unavailable|引数が違います/),
      ]);
      expect(text).not.toContain('加湿器');
    }
    expect(await rows()).toBe(before);
    // 自分だけの保管庫は、使えるまま
    expect((await agent.read('find_products')).products).toEqual([]);
  });

  it.each(missing)('読んだ後に「%s」が外れても、書けない', async (_, remove) => {
    const { server, owner, guest, vault, agent } = await setUpShared();
    const id = await addShared(owner, { name: '共有の加湿器' });
    beforeWrite({ server }, () => remove({ owner, guest }));
    const input = { vault, id, version: 1, price: 1 };
    const { text, isError } = await agent.result('update_product', input);
    expect([isError, text]).toEqual([true, expect.stringMatching(UNAVAILABLE)]);
    const products = await env.DB.prepare('SELECT version FROM products').all();
    expect(products.results.every(({ version }) => version === 1)).toBe(true);
  });

  it('無効にした人のトークンは、どの保管庫も使えない', async () => {
    const { guest, vault, agent } = await setUpShared();
    await run('UPDATE accounts SET disabled_at = 1 WHERE id = ?', guest.id);
    expect((await agent.call('find_products', { vault })).status).toBe(401);
  });

  it('選んでいない保管庫と、ほかの人の保管庫と、ない保管庫は、同じ答え', async () => {
    const { owner, guest, agent } = await setUpShared();
    await owner.create();
    await admit(owner, guest);
    await allowVault(owner);
    await allowMember(owner, guest);
    const texts = [];
    for (const vault of [owner.vault, owner.account.request.vault.id, crypto.randomUUID()]) {
      texts.push((await agent.result('find_products', { vault })).text);
    }
    expect(texts[0]).toMatch(UNAVAILABLE);
    expect(new Set(texts).size).toBe(1);
    expect((await agent.read<{ vaults: object[] }>('list_vaults')).vaults).toHaveLength(2);
  });

  it('使えない間は、一覧にも出ない', async () => {
    const { owner, agent } = await setUpShared();
    await allowVault(owner, false);
    const { text } = await agent.result('list_vaults');
    expect(text).not.toContain('架空の一家');
    expect(text).not.toContain(owner.vault);
    await allowVault(owner);
    expect((await agent.result('list_vaults')).text).toContain('架空の一家');
  });

  it('オーナー自身は、保管庫で許すだけで使える', async () => {
    const { owner } = await setUp(2);
    await owner.create();
    const agent = await connectShared(owner);
    expect((await agent.result('find_products', { vault: owner.vault })).text).toMatch(UNAVAILABLE);
    await allowVault(owner);
    expect((await agent.read('find_products', { vault: owner.vault })).products).toEqual([]);
  });

  it('「見るだけ」の人のエージェントは、読むだけ。下げると、すぐ書けなくなる', async () => {
    const { server, owner, guest, vault, agent } = await setUpShared();
    const id = await addShared(owner, { name: '共有の加湿器' });
    beforeWrite({ server }, () => owner.setRole(guest, 'view'));
    const input = { vault, id, version: 1, price: 1 };
    expect((await agent.result('update_product', input)).text).toMatch(VIEW_ONLY);
    const answers = await callAll(agent, vault, id);
    expect(answers.map(({ isError }) => isError)).toEqual([false, false, true, true, true]);
    for (const { text } of answers.slice(2)) expect(text).toMatch(VIEW_ONLY);
    expect((await agent.result('list_vaults')).text).toContain('"canAdd":false');
    expect(await noticesOf(owner, 'agent-e')).toEqual([]);
  });

  it('トークンで選んだ範囲も超えない', async () => {
    const { owner, vault, agent } = await setUpShared({ canAdd: false, canDelete: false });
    const id = await addShared(owner);
    expect((await toolsOf(agent)).map(({ name }) => name)).toEqual([
      ...['list_vaults', 'find_products', 'get_product'],
    ]);
    const response = await agent.call('update_product', { vault, id, version: 1, price: 1 });
    expect(await response.json()).toHaveProperty('error');
  });

  it('途中で許しを止めると、続きも読めない', async () => {
    const { owner, vault, agent } = await setUpShared();
    for (let index = 0; index <= AGENT_PAGE.products; index += 1) await addShared(owner);
    const { cursor } = await agent.read('find_products', { vault });
    expect(cursor).toBeDefined();
    // ほかの保管庫では使えない
    expect((await agent.result('find_products', { cursor })).isError).toBe(true);
    expect((await agent.read('find_products', { vault, cursor })).products).toHaveLength(1);
    await allowVault(owner, false);
    expect((await agent.result('find_products', { vault, cursor })).text).toMatch(UNAVAILABLE);
  });
});

describe('今までのトークン', () => {
  it('共有の保管庫が付かず、道具の形も、応答も、今までと同じ', async () => {
    const { owner } = await setUp(2);
    await owner.create();
    await allowVault(owner);
    const { text } = await connect(owner.browser, owner.account);
    const agent = new Agent(owner.browser.server, text);
    const tools = await toolsOf(agent);
    expect(tools.map(({ name }) => name)).toEqual([
      ...[
        'find_products',
        'get_product',
        'add_product',
        'record_purchase',
        'record_stock',
        'record_care',
        'record_fuel',
        'record_trade',
        'record_stock_split',
        'set_fund_plan',
        'update_product',
        'list_stale_assets',
        'update_assets',
        'update_prices',
      ],
    ]);
    expect(JSON.stringify(tools)).not.toMatch(/"vault"|list_vaults|person|ほかの保管庫/);
    const denied = await agent.result('find_products', { vault: owner.vault });
    expect([denied.isError, denied.text]).toEqual([
      true,
      expect.stringContaining('引数が違います'),
    ]);
    expect(denied.text).not.toContain('使える引数は vault');
    expect(await (await agent.call('list_vaults')).json()).toHaveProperty('error');
  });

  it('共有を使うトークンには、vault と list_vaults が見える', async () => {
    const { agent } = await setUpShared();
    const tools = await toolsOf(agent);
    expect(tools.map(({ name }) => name)[0]).toBe('list_vaults');
    for (const { name, inputSchema } of tools) {
      expect([name, 'vault' in inputSchema.properties]).toEqual([name, name !== 'list_vaults']);
    }
    expect((await agent.result('find_products', { vault: 1 })).text).toContain('引数が違います');
    expect((await agent.result('list_vaults', { vault: 1 })).text).toContain('引数が違います');
  });

  it('自分だけの保管庫の設定を切ると、その保管庫だけ使えない。ほかの人には変えられない', async () => {
    const { browser, account, library, agent } = await setUpAlone();
    await addProduct(library, account);
    const { authKey } = account.request;
    const setting = async () => (await browser.get('/api/agent/vault')).json();
    expect(await setting()).toEqual({ access: true, people: false });
    const send = (body: object) =>
      browser.send('/api/agent/vault', {
        method: 'PUT',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    expect((await send({ setting: 'access', allowed: false })).status).toBe(204);
    expect((await agent.result('find_products')).text).toMatch(UNAVAILABLE);
    await expectError(await send({ setting: 'access', allowed: true }), 400, 'invalid_request');
    const wrong = base64Url(new Uint8Array(32));
    expect((await send({ setting: 'access', allowed: true, authKey: wrong })).status).not.toBe(204);
    expect(await setting()).toEqual({ access: false, people: false });
    expect((await send({ setting: 'access', allowed: true, authKey })).status).toBe(204);
    expect((await agent.read('find_products')).products).toHaveLength(1);
  });
});

describe('種類「人」', () => {
  const PERSON = { kind: 'person', name: '架空の花子', deadlines: [] };
  const HIDDEN = /花子|person/;

  it('許していない間は、探す・読む・似たもの・数・消したもののどこにも出ない', async () => {
    const { owner, vault, agent } = await setUpShared();
    const plain = await addShared(owner, { name: '共有の加湿器' });
    const before = {
      found: await agent.result('find_products', { vault }),
      unknown: await agent.result('get_product', { vault, id: crypto.randomUUID() }),
    };
    const id = await addShared(owner, PERSON);
    expect(await agent.result('find_products', { vault })).toEqual(before.found);
    expect((await agent.result('find_products', { vault, query: '花子' })).text).not.toMatch(
      HIDDEN,
    );
    expect(await agent.result('get_product', { vault, id })).toEqual(before.unknown);
    const change = { vault, version: 1, price: 1 };
    const absent = await agent.result('update_product', { ...change, id: crypto.randomUUID() });
    expect(await agent.result('update_product', { ...change, id })).toEqual(absent);
    // 似たものにも出さず、足せる
    const added = await agent.result('add_product', { vault, name: '架空の花子' });
    expect(added.isError).toBe(false);
    expect(added.text).not.toContain(id);
    expect(JSON.stringify(await toolsOf(agent))).not.toContain('person');
    const refused = await agent.result('add_product', { vault, name: 'x', kind: 'person' });
    expect(refused.isError).toBe(true);
    // 消してあっても、ないものと同じ。人でなければ「消えています」
    await run('UPDATE products SET deleted_at = 1 WHERE id IN (?, ?)', id, plain);
    expect(await agent.result('update_product', { ...change, id })).toEqual(absent);
    const gone = await agent.result('update_product', { ...change, id: plain });
    expect(gone.text).toContain('消えています');
  });

  it('許すと見えて足せる。番号の入りうるメモは見せず、受けない。止めるとまた見えない', async () => {
    const { owner, vault, agent } = await setUpShared();
    const id = await addShared(owner, { ...PERSON, note: 'ひみつの番号' });
    await allowVault(owner, true, 'people');
    const { products } = await agent.read('find_products', { vault, kind: 'person' });
    expect(products.map(({ name }) => name)).toEqual(['架空の花子']);
    const read = await agent.result('get_product', { vault, id });
    expect(read.isError).toBe(false);
    expect(read.text).not.toContain('ひみつの番号');
    expect(JSON.stringify(await toolsOf(agent))).toContain('person');
    for (const change of [
      { note: '番号' },
      { price: 1 },
      { links: [{ url: 'https://example.com/' }] },
    ]) {
      const { isError } = await agent.result('update_product', {
        vault,
        id,
        version: 1,
        ...change,
      });
      expect([change, isError]).toEqual([change, true]);
    }
    const added = await agent.result('add_product', { vault, name: '架空の次郎', kind: 'person' });
    expect(added.isError).toBe(false);
    // 知らせには、人の名前を残さない
    expect(await noticesOf(owner, 'agent-added')).toEqual([
      { kind: 'agent-added', accountId: expect.any(String) as string, format: 1, agent: NAME },
    ]);
    // 自分だけの保管庫では、まだ許していない
    expect((await agent.result('add_product', { name: 'x', kind: 'person' })).isError).toBe(true);
    await allowVault(owner, false, 'people');
    expect((await agent.result('find_products', { vault })).text).not.toMatch(HIDDEN);
  });

  it('読んだ後に「人」を止めると、書けない', async () => {
    const { server, owner, vault, agent } = await setUpShared();
    const id = await addShared(owner, PERSON);
    await allowVault(owner, true, 'people');
    beforeWrite({ server }, () => allowVault(owner, false, 'people'));
    const input = { vault, id, version: 1, nickname: 'はなちゃん' };
    expect((await agent.result('update_product', input)).text).toMatch(UNAVAILABLE);
  });
});

describe('知らせと記録', () => {
  it('足す・直す・消すが、1 回につき 1 つだけ知らせになり、だれのエージェントかが残る', async () => {
    const { server, owner, guest, vault, agent } = await setUpShared();
    await agent.read('add_product', { vault, name: '共有の扇風機' });
    const [{ id } = { id: '' }] = (await agent.read('find_products', { vault })).products;
    expect((await openShared(owner, id)).agent).toMatchObject({ name: NAME, by: guest.id });
    server.time += 1_000;
    await agent.read('update_product', { vault, id, version: 1, price: 100 });
    server.time += 1_000;
    // 変わりなしと、断ったときは、知らせない
    await agent.read('update_product', { vault, id, version: 2, price: 100 });
    await agent.result('update_product', { vault, id, version: 1, price: 300 });
    await agent.read('delete_product', { vault, id, version: 2, name: '共有の扇風機' });
    const about = { accountId: guest.id, format: 1, agent: NAME, name: '共有の扇風機' };
    const written = (await noticesOf(owner)).filter(({ kind }) => !/allowed|changed/.test(kind));
    expect(written).toEqual([
      { kind: 'agent-added', ...about },
      { kind: 'agent-edited', ...about },
      { kind: 'agent-deleted', ...about },
    ]);
  });

  it('自分だけの保管庫に書いても、知らせも、だれかの印も残さない', async () => {
    const { owner, agent } = await setUpShared();
    await agent.read('add_product', { name: '自分の扇風機' });
    expect(await noticesOf(owner, 'agent-a')).toHaveLength(1); // 人ごとの許しだけ
  });

  it('共有への書き込みは、アプリ全体の 1 日の上限で止まる。自分だけの保管庫には書ける', async () => {
    const { vault, agent } = await setUpShared({}, { AGENT_SHARED_WRITE_DAILY_LIMIT: '1' });
    await agent.read('add_product', { vault, name: 'あ' });
    const refused = await agent.result('add_product', { vault, name: 'い' });
    expect([refused.isError, refused.text]).toEqual([
      true,
      expect.stringContaining('回数に達しました'),
    ]);
    expect((await agent.result('add_product', { name: 'い' })).isError).toBe(false);
  });

  it('前の版の鍵の記録も読めて、直すといまの版になる。名前も、今の版で開く', async () => {
    const { owner, guest, vault } = await setUpShared();
    const id = await addShared(owner, { name: '共有の加湿器' });
    await owner.remove(guest);
    const agent = await connectShared(owner);
    const { products } = await agent.read('find_products', { vault });
    expect(products.map(({ name }) => name)).toEqual(['共有の加湿器']);
    await agent.read('update_product', { vault, id, version: 1, price: 5 });
    expect(await openShared(owner, id)).toMatchObject({ price: 5 });
    const row = await env.DB.prepare('SELECT key_version AS v FROM products WHERE id = ?')
      .bind(id)
      .first();
    expect(row).toEqual({ v: 2 });
  });
});

describe('設定', () => {
  it('オーナーだけが変えられ、許すほうには鍵の証しが要る', async () => {
    const { server, owner, guest, others } = await setUp(3);
    const [stranger] = others;
    if (!stranger) throw new Error('unexpected');
    await owner.create();
    await admit(owner, guest);
    const setting = await newSetting(owner, 'access', true);
    const allowance = await newAllowance(owner, guest, true);
    await expectError(
      await sendSetting(guest, { ...setting, authKey: guest.authKey }),
      403,
      'forbidden',
    );
    await expectError(
      await sendAllowance(guest, guest, { ...allowance, authKey: guest.authKey }),
      403,
      'forbidden',
    );
    await expectError(
      await sendSetting(stranger, { ...setting, authKey: stranger.authKey }, owner.vault),
      404,
      'not_found',
    );
    await expectError(
      await sendSetting(owner, { ...setting, authKey: guest.authKey }),
      403,
      'proof_rejected',
    );
    await expectError(
      await sendSetting(owner, { ...setting, authKey: undefined }),
      400,
      'invalid_request',
    );
    await expectError(await sendAllowance(owner, stranger, allowance), 404, 'not_found');
    const { event, ...rest } = setting;
    await expectError(
      await sendSetting(owner, { ...rest, event: { ...event, keyVersion: 2 } }),
      409,
      'vault_key_changed',
    );
    expect(await owner.shared()).toMatchObject({ agentAccess: false, agentPeople: false });
    // 送り直しても、知らせは 1 つ
    for (let attempt = 0; attempt < 2; attempt += 1) {
      server.time += 1_000;
      expect((await sendSetting(owner, setting)).status).toBe(204);
      server.time += 1_000;
      expect((await sendAllowance(owner, guest, allowance)).status).toBe(204);
    }
    const found = await guest.shared();
    expect(found.agentAccess).toBe(true);
    const allowed = found.members.filter(({ agentAllowed }) => agentAllowed);
    expect(allowed.map(({ accountId }) => accountId)).toEqual([guest.id]);
    expect(await noticesOf(guest)).toEqual([
      { kind: 'agents-changed', accountId: owner.id, format: 1, setting: 'access', allowed: true },
      { kind: 'agent-allowed', accountId: guest.id, format: 1, name: guest.name, allowed: true },
    ]);
  });

  it('機能を切っている間と、上限に達した後は、許せないが、止められる', async () => {
    const { server, owner, guest } = await setUpShared();
    const allow = await newSetting(owner, 'people', true);
    const stop = await newSetting(owner, 'access', false);
    const stopGuest = await newAllowance(owner, guest, false);
    server.env.HOUSEHOLD_ENABLED = 'false';
    expect((await sendSetting(owner, allow)).status).toBe(404);
    expect((await sendSetting(owner, stop)).status).toBe(204);
    server.env.HOUSEHOLD_ENABLED = 'true';
    Object.assign(server.env, { HOUSEHOLD_DAILY_LIMIT: '1' });
    await expectError(await sendSetting(owner, allow), 429, 'daily_limit_reached');
    expect((await sendAllowance(owner, guest, stopGuest)).status).toBe(204);
  });

  it('外して入り直した人は、また「不可」から', async () => {
    const { owner, guest } = await setUpShared();
    await owner.remove(guest);
    await admit(owner, guest);
    const { members } = await owner.shared();
    expect(members.map(({ agentAllowed }) => agentAllowed)).toEqual([false, false]);
  });

  it('招待を開いた人と、名前で招かれた人には、許してあるかを見せる', async () => {
    const { owner, guest } = await setUp(2);
    await owner.create();
    await allowVault(owner);
    const invite = await owner.invite();
    expect((await guest.opened(invite.lookup)).agentAccess).toBe(true);
    await owner.inviteDirectly(guest);
    expect((await guest.list()).received[0]?.agentAccess).toBe(true);
  });
});

describe('トークンを作る', () => {
  it('入っていない・前の鍵の・自分だけの・重なった保管庫では作れず、何も残さない', async () => {
    const { owner, guest } = await setUp(2);
    await owner.create();
    const made = await newSharedToken(owner);
    const [wrap] = made.body.shared;
    if (!wrap) throw new Error('unexpected');
    const post = (person: Person, body: object) => person.browser.post(TOKENS, body);
    const theirs = await newToken(guest.account);
    await expectError(await post(guest, { ...theirs.body, shared: [wrap] }), 404, 'not_found');
    const old = { ...made.body, shared: [{ ...wrap, keyVersion: 2 }] };
    await expectError(await post(owner, old), 409, 'vault_key_changed');
    const own = { ...wrap, vaultId: owner.account.request.vault.id };
    for (const shared of [
      [own],
      [wrap, wrap],
      Array.from({ length: 11 }, () => ({ ...wrap, vaultId: crypto.randomUUID() })),
    ]) {
      expect((await post(owner, { ...made.body, shared })).status).toBe(400);
    }
    const wraps = await env.DB.prepare(
      "SELECT count(*) AS n FROM vault_key_wraps WHERE holder_kind = 'agent'",
    ).first();
    expect(wraps).toEqual({ n: 0 });
    // 送り直しても 1 つ。中身が違えば断る
    expect((await post(owner, made.body)).status).toBe(204);
    expect((await post(owner, made.body)).status).toBe(204);
    expect((await post(owner, { ...made.body, shared: [] })).status).not.toBe(204);
  });

  it('一覧は、頼んだときだけ使う保管庫を返し、鍵が替わると外れる。止めると包みも消える', async () => {
    const { owner, guest, vault, others } = await setUpShared({}, {}, 3);
    const [third] = others;
    if (!third) throw new Error('unexpected');
    await admit(owner, third);
    const list = async (query = '') =>
      (await guest.browser.get(TOKENS + query)).json<{ tokens: { id: string }[] }>();
    expect(JSON.stringify(await list())).not.toContain('sharedVaultIds');
    const parsed = async () =>
      listAgentTokensResponseSchema.parse(await list('?shared=1')).tokens[0];
    expect((await parsed())?.sharedVaultIds).toEqual([vault]);
    await owner.remove(third);
    const token = await parsed();
    expect(token?.sharedVaultIds).toEqual([]);
    expect((await stopToken(guest.browser, token?.id ?? '')).status).toBe(204);
    const left = await env.DB.prepare(
      "SELECT count(*) AS n FROM vault_key_wraps WHERE holder_kind = 'agent'",
    ).first();
    expect(left).toEqual({ n: 0 });
  });
});

describe('費用', () => {
  it('共有への書き込みは 3 行増え、共有の包みは 1 つ 2 行。1 つの文に渡す値は 100 個まで', async () => {
    const { DB, written, mostValues } = meteredD1(env.DB);
    const { owner, vault, agent } = await setUpShared({}, { DB });
    await allowVault(owner, true, 'people');
    const measure = async (work: () => Promise<unknown>) => {
      const before = written();
      await work();
      return written() - before;
    };
    // はじめの 1 回で、日ごとの行を作っておく
    await agent.read('add_product', { vault, name: 'は' });
    await agent.read('add_product', { name: 'は' });
    const input = { note: 'メモ', price: 1 };
    const own = await measure(() => agent.read('add_product', { ...input, name: 'に' }));
    const shared = await measure(() => agent.read('add_product', { ...input, name: 'に', vault }));
    // 知らせを後で消す 1 行を、別に見込む
    expect(shared - own).toBeLessThanOrEqual(3 - 1);
    const id = await addShared(owner, { name: 'ほ' });
    const edit = await measure(() =>
      agent.read('update_product', { vault, id, version: 1, ...input }),
    );
    // 記録 8 行、トークンの回数 2 行、使った記録 1 行、共有への書き込み 3 行
    expect(edit).toBeLessThanOrEqual(8 + 2 + 1 + 3 - 1);
    expect(mostValues()).toBeLessThanOrEqual(100);

    const post = async (person: Person, vaults: string[]) => {
      expect(
        (await person.browser.post(TOKENS, (await newSharedToken(person, {}, vaults)).body)).status,
      ).toBe(204);
    };
    const vaults: string[] = [];
    for (let index = 0; index < 9; index += 1) vaults.push((await owner.create()).id);
    const alone = await measure(() => post(owner, []));
    // 包みを後で消す 1 行ずつを、別に見込む
    expect((await measure(() => post(owner, vaults))) - alone).toBeLessThanOrEqual(vaults.length);
    expect(mostValues()).toBeLessThanOrEqual(100);
  });
});
