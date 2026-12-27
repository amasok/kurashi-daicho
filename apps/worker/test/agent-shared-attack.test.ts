// エージェントが共有の保管庫を使うところを、壊しにいく。名前は架空のもの
import { sharedEventsResponseSchema } from '@torisetsu/contract/household';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { AGENT_PAGE } from '../src/contexts/library/application/limits.ts';
import { NAME, newToken, TOKENS } from './support/agent.ts';
import {
  addShared,
  allowMember,
  allowVault,
  connectShared,
  newAllowance,
  newSetting,
  newSharedToken,
  noticesOf,
  sendAllowance,
  sendSetting,
  setUpShared,
  wrapFor,
} from './support/agent-shared.ts';
import { expectError } from './support/client.ts';
import { admit, type Person, seal, SHARED, setUp } from './support/household.ts';
import { Library } from './support/library.ts';
import { type Agent, beforeWrite, current, newProduct } from './support/mcp.ts';

const run = (statement: string, ...values: unknown[]) =>
  env.DB.prepare(statement)
    .bind(...values)
    .run();
const count = async (from: string) =>
  (await env.DB.prepare(`SELECT count(*) AS n FROM ${from}`).first<{ n: number }>())?.n;
/** 書いたら増えるもの。呼んだ回数は、断っても数えるので入れない */
const written = async () => {
  const queries = [
    'SELECT * FROM products ORDER BY vault_id, id',
    "SELECT * FROM household_events WHERE kind IN ('agent-added', 'agent-edited', 'agent-deleted')",
    'SELECT * FROM product_writes ORDER BY vault_id, product_id, id',
    'SELECT coalesce(sum(agent_writes), 0) AS n FROM household_counts',
    'SELECT coalesce(sum(writes), 0) AS w, coalesce(sum(deletes), 0) AS d FROM agent_tokens',
    'SELECT * FROM storage_usage ORDER BY scope',
  ];
  const found = await Promise.all(queries.map((query) => env.DB.prepare(query).all()));
  return JSON.stringify(found.map(({ results }) => results));
};
const toolNames = async (agent: Agent) => {
  const response = await agent.send(...current('tools/list'));
  const body = await response.json<{ result: { tools: { name: string }[] } }>();
  return body.result.tools.map(({ name }) => name);
};

/** 端末と同じに、共有の記録を書き直す */
async function rewrite(person: Person, id: string, version: number, fields: object) {
  const { id: vault, keyVersion } = await person.shared();
  const json = JSON.stringify(newProduct(fields));
  const next = version + 1;
  const key = await person.vaultKey();
  const record = await seal(key, vault, 'product', id, json, next, keyVersion);
  await new Library(person.browser, vault).write(id, version, { keyVersion, record });
}

type People = Awaited<ReturnType<typeof setUpShared>>;
const leave = async ({ guest }: People) => {
  expect((await guest.leave(await guest.newLeave())).status).toBe(204);
};

/** 読んだ後、書く文の直前に起きること */
const CHANGES: [string, (people: People) => Promise<unknown>][] = [
  ['保管庫で止める', ({ owner }) => allowVault(owner, false)],
  ['人を止める', ({ owner, guest }) => allowMember(owner, guest, false)],
  ['外す', ({ owner, guest }) => owner.remove(guest)],
  ['抜ける', leave],
  ['見るだけにする', ({ owner, guest }) => owner.setRole(guest, 'view')],
  [
    '確かめ直しが要る印',
    ({ owner }) => run('UPDATE households SET check_due = 1 WHERE vault_id = ?', owner.vault),
  ],
  [
    'オーナーの無効',
    ({ owner }) => run('UPDATE accounts SET disabled_at = 1 WHERE id = ?', owner.id),
  ],
  [
    '鍵の入れ替え',
    ({ owner }) => run('UPDATE vaults SET key_version = 9 WHERE id = ?', owner.vault),
  ],
  [
    'なくす',
    async (people) => {
      const { owner } = people;
      // ほかの人がいると、なくせない
      await leave(people);
      await run('DELETE FROM products WHERE vault_id = ?', owner.vault);
      expect((await owner.disband()).status).toBe(204);
    },
  ],
  [
    '共有の書き込みの上限',
    () => run('UPDATE household_counts SET agent_writes = 100000 WHERE agent_writes >= 0'),
  ],
];

describe('書く文の直前に、条件が外れる', () => {
  it.each(CHANGES)('「%s」では、足すものも知らせも残らない', async (_, change) => {
    const people = await setUpShared();
    let before = '';
    beforeWrite(people, async () => {
      await change(people);
      before = await written();
    });
    const input = { vault: people.vault, name: '架空の扇風機' };
    const { isError, text } = await people.agent.result('add_product', input);
    expect([isError, text]).toEqual([true, expect.stringContaining('まだ足していません')]);
    expect(before).not.toBe('');
    expect(await written()).toBe(before);
  });

  it.each(CHANGES)('「%s」では、消すことも知らせもできない', async (_, change) => {
    const people = await setUpShared();
    const id = await addShared(people.owner, { name: '共有の加湿器' });
    let before = '';
    beforeWrite(people, async () => {
      await change(people);
      before = await written();
    });
    const input = { vault: people.vault, id, version: 1, name: '共有の加湿器' };
    const { isError, text } = await people.agent.result('delete_product', input);
    expect([isError, text]).toEqual([true, expect.stringContaining('まだ消していません')]);
    expect(before).not.toBe('');
    expect(await written()).toBe(before);
  });
});

describe('確かめ直し・抜けた後・なくした後', () => {
  it('確かめ直しを待つ間は、オーナーのほかの人のエージェントは、何も使えない', async () => {
    const { owner, vault, agent } = await setUpShared();
    const id = await addShared(owner, { name: '共有の加湿器' });
    await allowVault(owner);
    const mine = await connectShared(owner);
    await run('UPDATE households SET check_due = 1');
    for (const [name, input] of [
      ['find_products', {}],
      ['get_product', { id }],
      ['add_product', { name: 'x' }],
    ] as const) {
      const { text } = await agent.result(name, { vault, ...input });
      expect(text).toContain('vault_unavailable');
      expect(text).not.toContain('加湿器');
    }
    expect((await agent.result('list_vaults')).text).not.toContain(vault);
    // オーナーは、確かめる側なので使える
    expect((await mine.read('find_products', { vault })).products).toHaveLength(1);
  });

  it('抜けて入り直し、また許されても、前のトークンでは使えない', async () => {
    const people = await setUpShared();
    const { owner, guest, vault, agent } = people;
    await leave(people);
    await admit(owner, guest);
    await allowMember(owner, guest);
    expect((await agent.result('find_products', { vault })).text).toContain('引数が違います');
    expect(await toolNames(agent)).not.toContain('list_vaults');
    expect(await count("vault_key_wraps WHERE holder_kind = 'agent' AND vault_id != ''")).toBe(1);
  });

  it('2 つのうち 1 つの鍵が替わっても、もう 1 つは使える。どちらも替われば、選ばなかったのと同じ', async () => {
    const { owner, guest } = await setUp(2);
    await owner.create();
    const first = owner.vault;
    await allowVault(owner);
    await owner.create();
    const second = owner.vault;
    await allowVault(owner);
    const agent = await connectShared(owner, {}, [first, second]);
    await run('UPDATE vaults SET key_version = 2 WHERE id = ?', first);
    expect((await agent.result('find_products', { vault: first })).text).toContain(
      'vault_unavailable',
    );
    expect((await agent.read('find_products', { vault: second })).products).toEqual([]);
    expect((await agent.result('list_vaults')).text).not.toContain(first);
    await run('UPDATE vaults SET key_version = 2 WHERE id = ?', second);
    expect(await toolNames(agent)).not.toContain('list_vaults');
    expect((await agent.result('find_products', { vault: second })).text).toContain(
      '引数が違います',
    );
    expect((await agent.read('find_products')).products).toEqual([]);
    expect(guest.vault).toBe('');
  });

  it('自分だけの保管庫を止めても、共有には書けて、知らせにエージェントの名前が出る', async () => {
    const { owner, guest, vault, agent } = await setUpShared();
    await run("UPDATE vaults SET agent_access = 0 WHERE kind = 'personal'");
    expect((await agent.result('find_products')).text).toContain('vault_unavailable');
    expect((await agent.result('add_product', { name: 'x' })).text).toContain('vault_unavailable');
    await agent.read('add_product', { vault, name: '共有の扇風機' });
    expect(await noticesOf(owner, 'agent-added')).toEqual([
      { kind: 'agent-added', accountId: guest.id, format: 1, agent: NAME, name: '共有の扇風機' },
    ]);
  });

  it('長い名前でも、知らせの一覧は端末が読める大きさに収まる', async () => {
    const { owner, vault, agent } = await setUpShared();
    for (const name of ['あ'.repeat(100), '\u{1F9CA}'.repeat(50), '"\\'.repeat(50)]) {
      await agent.read('add_product', { vault, name });
    }
    const response = await owner.browser.get(`${SHARED}/${vault}/events?since=0`);
    expect(sharedEventsResponseSchema.safeParse(await response.json()).success).toBe(true);
    for (const notice of await noticesOf(owner, 'agent-added')) {
      const { name } = notice as { name?: string };
      expect(name?.length).toBeLessThanOrEqual(40);
      expect(name?.isWellFormed()).toBe(true);
    }
  });
});

describe('許していない「人」', () => {
  const PERSON = { kind: 'person', name: '架空の花子', deadlines: [] };

  it('足す直前に「人」を止めたら、「人」も知らせも残らない', async () => {
    const people = await setUpShared();
    const { owner, vault, agent } = people;
    await allowVault(owner, true, 'people');
    beforeWrite(people, () => allowVault(owner, false, 'people'));
    const input = { vault, name: '架空の次郎', kind: 'person' };
    expect((await agent.result('add_product', input)).isError).toBe(true);
    expect(await count('products')).toBe(0);
    expect(await count("household_events WHERE kind = 'agent-added'")).toBe(0);
  });

  it('どの直し方・消し方でも、ない ID と同じ答え', async () => {
    const { owner, vault, agent } = await setUpShared();
    const id = await addShared(owner, PERSON);
    const absent = crypto.randomUUID();
    const calls: [string, object][] = [
      ['update_product', { version: 1, name: '架空の花子' }],
      ['update_product', { version: 99, price: 1 }],
      ['update_product', { version: 1, note: null }],
      ['update_product', { version: 1, removeWarrantyIds: [crypto.randomUUID()] }],
      ['update_product', { version: 1, manualUrl: 'https://example.com/a.pdf' }],
      ['delete_product', { version: 1, name: '架空の花子' }],
      ['delete_product', { version: 1, name: 'ちがう名前' }],
      ['delete_product', { version: 99, name: '架空の花子' }],
      ['get_product', {}],
    ];
    const before = await written();
    for (const [name, input] of calls) {
      const hidden = await agent.result(name, { vault, id, ...input });
      expect([name, input, hidden]).toEqual([
        name,
        input,
        await agent.result(name, { vault, id: absent, ...input }),
      ]);
      expect(hidden.text).not.toContain('花子');
    }
    expect(await written()).toBe(before);
  });

  it.each(['update_product', 'delete_product'])(
    '読んだ後に、端末が「人」に変えたら、%s は中身を返さず、ないものと同じ',
    async (tool) => {
      const people = await setUpShared();
      const { owner, vault, agent } = people;
      const id = await addShared(owner, { name: '共有の加湿器' });
      beforeWrite(people, () => rewrite(owner, id, 1, PERSON));
      const input = tool === 'update_product' ? { price: 1 } : { name: '共有の加湿器' };
      const { isError, text } = await agent.result(tool, { vault, id, version: 1, ...input });
      expect([isError, text]).toEqual([
        true,
        expect.stringContaining('この ID の製品はありません'),
      ]);
      expect(text).not.toContain('花子');
      expect(await noticesOf(owner, 'agent-e')).toEqual([]);
      expect(await noticesOf(owner, 'agent-d')).toEqual([]);
    },
  );

  it('端末が「人」から別の種類に変えた後は、見える', async () => {
    const { owner, vault, agent } = await setUpShared();
    const id = await addShared(owner, PERSON);
    expect((await agent.read('find_products', { vault })).products).toEqual([]);
    await rewrite(owner, id, 1, { name: '架空の扇風機' });
    const { products } = await agent.read('find_products', { vault });
    expect(products.map(({ name }) => name)).toEqual(['架空の扇風機']);
  });

  it('許している間の cursor を止めた後に使っても、「人」は出ない', async () => {
    const { owner, vault, agent } = await setUpShared();
    for (let index = 0; index < AGENT_PAGE.products; index += 1) await addShared(owner);
    await addShared(owner, PERSON);
    await allowVault(owner, true, 'people');
    const { cursor } = await agent.read('find_products', { vault });
    expect(cursor).toBeDefined();
    await allowVault(owner, false, 'people');
    const rest = await agent.result('find_products', { vault, cursor });
    expect(rest.isError).toBe(false);
    expect(rest.text).not.toContain('花子');
  });

  it('「人」を直したり消したりした知らせにも、名前は入らない', async () => {
    const { owner, vault, agent } = await setUpShared();
    const id = await addShared(owner, PERSON);
    await allowVault(owner, true, 'people');
    await agent.read('update_product', { vault, id, version: 1, nickname: 'はなちゃん' });
    await agent.read('delete_product', { vault, id, version: 2, name: '架空の花子' });
    const notices = [
      ...(await noticesOf(owner, 'agent-e')),
      ...(await noticesOf(owner, 'agent-d')),
    ];
    expect(notices).toHaveLength(2);
    expect(JSON.stringify(notices)).not.toMatch(/花子|はな/);
  });
});

describe('vault の引数', () => {
  it('変な値は、何も返さずに断る', async () => {
    const { owner, vault, agent } = await setUpShared();
    await addShared(owner, { name: '共有の加湿器' });
    const values = [
      null,
      '',
      0,
      true,
      [vault],
      { id: vault },
      vault.toUpperCase(),
      ` ${vault}`,
      `${vault}' OR '1'='1`,
      'x'.repeat(10_000),
    ];
    for (const value of values) {
      const { isError, text } = await agent.result('find_products', { vault: value });
      expect([value, isError]).toEqual([value, true]);
      expect(text).not.toContain('加湿器');
    }
  });

  it('ほかの保管庫の製品の ID と cursor は、使えない', async () => {
    const { owner, vault, agent } = await setUpShared();
    const id = await addShared(owner, { name: '共有の加湿器' });
    for (let index = 0; index < AGENT_PAGE.products; index += 1) await addShared(owner);
    const mine = await agent.read<{ product: { id: string } }>('add_product', {
      name: '自分の扇風機',
    });
    const own = mine.product.id;
    const before = await written();
    for (const input of [{ id }, { vault, id: own }]) {
      for (const [tool, rest] of [
        ['get_product', {}],
        ['update_product', { version: 1, price: 1 }],
        ['delete_product', { version: 1, name: '共有の加湿器' }],
      ] as const) {
        const { isError, text } = await agent.result(tool, { ...input, ...rest });
        expect([tool, isError, text]).toEqual([
          tool,
          true,
          expect.stringContaining('この ID の製品はありません'),
        ]);
      }
    }
    expect(await written()).toBe(before);
    const { cursor } = await agent.read('find_products', { vault });
    expect((await agent.result('find_products', { cursor })).text).toContain('cursor は使えません');
    const adding = await agent.read<{ cursor?: string }>('add_product', { vault, name: 'ぬ' });
    if (adding.cursor !== undefined) {
      const moved = await agent.result('add_product', { name: 'ぬ', cursor: adding.cursor });
      expect(moved.text).toContain('cursor は使えません');
    }
  });
});

describe('知らせは、書いた 1 回につき 1 つ', () => {
  it('同じ版への同時の直しと消しは、片方だけが書け、知らせも 1 つ', async () => {
    const { owner, vault, agent } = await setUpShared();
    const id = await addShared(owner, { name: '共有の加湿器' });
    const target = { vault, id, version: 1 };
    await Promise.all([
      agent.result('update_product', { ...target, price: 1 }),
      agent.result('update_product', { ...target, price: 2 }),
      agent.result('delete_product', { ...target, name: '共有の加湿器' }),
    ]);
    expect(await count("household_events WHERE kind IN ('agent-edited', 'agent-deleted')")).toBe(1);
    expect(await count('product_writes WHERE version = 2')).toBe(1);
    const { n } = (await env.DB.prepare(
      'SELECT sum(agent_writes) AS n FROM household_counts',
    ).first<{
      n: number;
    }>()) ?? { n: 0 };
    expect(n).toBe(1);
  });

  it('同じ呼び出しの送り直しは、知らせを増やさない', async () => {
    const { owner, vault, agent } = await setUpShared();
    const id = await addShared(owner, { name: '共有の加湿器' });
    const edit = { vault, id, version: 1, price: 1 };
    const gone = { vault, id, version: 2, name: '共有の加湿器' };
    for (const [name, input] of [
      ['update_product', edit],
      ['update_product', edit],
      ['delete_product', gone],
      ['delete_product', gone],
    ] as const) {
      expect((await agent.result(name, input)).isError).toBe(false);
    }
    await agent.read('add_product', { vault, name: '架空の扇風機' });
    await agent.read('add_product', { vault, name: '架空の扇風機' });
    expect(await count("household_events WHERE kind LIKE 'agent-%ed'")).toBe(4);
    // 人ごとの許し (agent-allowed) を除くと、足す・直す・消すの 1 つずつ
    expect(await count("household_events WHERE kind = 'agent-added'")).toBe(1);
  });

  it('共有の上限が残り 1 つで同時に足しても、超えない', async () => {
    const { vault, agent } = await setUpShared({}, { AGENT_SHARED_WRITE_DAILY_LIMIT: '1' });
    const answers = await Promise.all(
      ['架空の扇風機', '架空の冷蔵庫', '架空の洗濯機'].map((name) =>
        agent.result('add_product', { vault, name }),
      ),
    );
    expect(answers.filter(({ isError }) => !isError)).toHaveLength(1);
    expect(await count('products')).toBe(1);
    expect(await count("household_events WHERE kind = 'agent-added'")).toBe(1);
  });

  it.each([
    ['共有への書き込み', { AGENT_SHARED_WRITE_DAILY_LIMIT: '1' }],
    ['1 人の書き込み', { AGENT_ACCOUNT_WRITE_DAILY_LIMIT: '1' }],
  ])('「%s」の上限に達したら、直しも記録も知らせも残らない', async (_, limits) => {
    const { server, owner, vault, agent } = await setUpShared({}, limits);
    await agent.read('add_product', { vault, name: '架空の扇風機' });
    const id = await addShared(owner, { name: '共有の加湿器' });
    const before = await written();
    const input = { vault, id, version: 1, price: 1 };
    expect((await agent.result('update_product', input)).isError).toBe(true);
    expect((await agent.result('add_product', { vault, name: '架空の冷蔵庫' })).isError).toBe(true);
    expect(await written()).toBe(before);
    // 次の日には、また書ける
    server.time += 24 * 60 * 60_000;
    expect((await agent.result('update_product', input)).isError).toBe(false);
  });
});

describe('設定の API', () => {
  it('対象がオーナー・抜けた人・ほかの保管庫の人、保管庫が自分だけのものなら、何も変えない', async () => {
    const { owner, guest, others } = await setUp(3);
    const [other] = others;
    if (!other) throw new Error('unexpected');
    await owner.create();
    const vault = owner.vault;
    await admit(owner, guest);
    await other.create();
    const personal = owner.account.request.vault.id;
    const before = await count('household_events');
    for (const target of [owner, other]) {
      const body = await newAllowance(owner, target, true);
      await expectError(await sendAllowance(owner, target, body), 404, 'not_found');
    }
    const setting = await newSetting(owner, 'access', true);
    await expectError(await sendSetting(owner, setting, personal), 404, 'not_found');
    await expectError(await sendSetting(owner, setting, other.vault), 404, 'not_found');
    const allowance = await newAllowance(owner, guest, true);
    expect((await guest.leave(await guest.newLeave(vault))).status).toBe(204);
    await expectError(await sendAllowance(owner, guest, allowance), 404, 'not_found');
    expect(await count('household_events')).toBe((before ?? 0) + 1);
    expect(await count('household_members WHERE agent_allowed = 1')).toBe(0);
    expect(await count('vaults WHERE agent_access = 1')).toBe(0);
  });

  it('止めるのは authKey なしでできるが、オーナーのほかの人はできない', async () => {
    const { owner, guest, vault } = await setUpShared();
    const stop = await newSetting(owner, 'access', false);
    const stopGuest = await newAllowance(owner, guest, false);
    await expectError(await sendSetting(guest, stop), 403, 'forbidden');
    await expectError(await sendAllowance(guest, guest, stopGuest), 403, 'forbidden');
    expect((await owner.shared(vault)).agentAccess).toBe(true);
  });

  it('同じ要求を同時に送っても、知らせは 1 つ', async () => {
    const { owner, guest } = await setUp(2);
    await owner.create();
    await admit(owner, guest);
    const setting = await newSetting(owner, 'access', true);
    const allowance = await newAllowance(owner, guest, true);
    const answers = await Promise.all([
      sendSetting(owner, setting),
      sendSetting(owner, setting),
      sendAllowance(owner, guest, allowance),
      sendAllowance(owner, guest, allowance),
    ]);
    expect(answers.map(({ status }) => status)).toEqual([204, 204, 204, 204]);
    expect(await count("household_events WHERE kind = 'agents-changed'")).toBe(1);
    expect(await count("household_events WHERE kind = 'agent-allowed'")).toBe(1);
  });
});

describe('トークンを作る要求の shared', () => {
  const nothing = async () => {
    expect(await count('agent_tokens')).toBe(0);
    expect(await count("vault_key_wraps WHERE holder_kind = 'agent'")).toBe(0);
  };

  it('1 つでも悪いものが混ざれば、自分だけの分も含めて、何も残さない', async () => {
    const { owner, guest } = await setUp(2);
    await owner.create();
    const made = await newSharedToken(owner);
    const [good] = made.body.shared;
    if (!good) throw new Error('unexpected');
    await guest.create();
    const theirs = await wrapFor(made.token, guest);
    const post = (shared: unknown) => owner.browser.post(TOKENS, { ...made.body, shared });
    await expectError(await post([good, theirs]), 404, 'not_found');
    await expectError(
      await post([good, { ...good, vaultId: crypto.randomUUID() }]),
      404,
      'not_found',
    );
    for (const bad of [
      [good, { ...good, keyVersion: 2 }],
      [{ ...good, keyVersion: 0 }],
      [{ ...good, extra: 1 }],
      'all',
      null,
    ]) {
      expect((await post(bad)).status).toBe(400);
    }
    await nothing();
  });

  it('確かめ直しを待つ保管庫は、オーナーのほかの人は選べない', async () => {
    const { owner, guest } = await setUp(2);
    await owner.create();
    await admit(owner, guest);
    const made = await newSharedToken(guest);
    await run('UPDATE households SET check_due = 1');
    await expectError(await guest.browser.post(TOKENS, made.body), 404, 'not_found');
    await nothing();
  });

  it('送り直しで共有の保管庫を足すことは、できない', async () => {
    const { owner } = await setUp(2);
    await owner.create();
    const made = await newSharedToken(owner);
    const alone = { ...made.body, shared: [] };
    expect((await owner.browser.post(TOKENS, alone)).status).toBe(204);
    expect((await owner.browser.post(TOKENS, made.body)).status).not.toBe(204);
    expect(await count("vault_key_wraps WHERE holder_kind = 'agent'")).toBe(1);
  });

  it('同じ要求を同時に送っても、包みは 1 組', async () => {
    const { owner } = await setUp(2);
    await owner.create();
    const made = await newSharedToken(owner);
    const answers = await Promise.all([
      owner.browser.post(TOKENS, made.body),
      owner.browser.post(TOKENS, made.body),
    ]);
    expect(answers.map(({ status }) => status)).toEqual([204, 204]);
    expect(await count("vault_key_wraps WHERE holder_kind = 'agent'")).toBe(2);
  });

  it('ほかの人のトークンの ID と同じでは作れず、包みも足さない', async () => {
    const { owner, guest } = await setUp(2);
    await owner.create();
    const theirs = await newToken(guest.account);
    expect((await guest.browser.post(TOKENS, theirs.body)).status).toBe(204);
    const made = await newSharedToken(owner);
    const body = { ...made.body, id: theirs.body.id };
    expect((await owner.browser.post(TOKENS, body)).status).not.toBe(204);
    expect(await count("vault_key_wraps WHERE holder_kind = 'agent'")).toBe(1);
  });
});
