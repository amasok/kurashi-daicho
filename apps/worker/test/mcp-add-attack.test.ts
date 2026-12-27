// add_product を壊しにいくテスト。製品は架空のもの
import { decryptRecord, importVaultKey, recordKeyFromVaultKey } from '@torisetsu/crypto';
import { parseProduct } from '@torisetsu/domain/library';
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AGENT_PAGE } from '../src/contexts/library/application/limits.ts';
import { type Account, count } from './support/client.ts';
import { expectExactUsage } from './support/library.ts';
import { addProduct, Agent, rpc, setUp } from './support/mcp.ts';

interface Added {
  readonly added: boolean;
  readonly product?: { readonly id: string };
  readonly cursor?: string;
}

beforeEach(() => {
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, level).mockImplementation(() => undefined);
  }
});

const agentWrites = async () =>
  (await env.DB.prepare('SELECT sum(writes) AS total FROM agent_tokens').first<{ total: number }>())
    ?.total;

/** 端末が開くのと同じに、書かれた記録を読む。暗号文のバイト数も返す */
async function stored({ vaultKey, request }: Account, id: string) {
  const row = await env.DB.prepare('SELECT version, record FROM products WHERE id = ?')
    .bind(id)
    .first<{ version: number; record: string }>();
  if (!row) throw new Error('製品がない');
  const context = {
    ...{ vault: request.vault.id, keyVersion: 1 },
    ...{ type: 'product', id, version: row.version },
  };
  const sealed = Uint8Array.fromBase64(row.record, { alphabet: 'base64url' });
  const plaintext = await decryptRecord(
    await recordKeyFromVaultKey(await importVaultKey(vaultKey)),
    context,
    sealed,
  );
  return { bytes: sealed.length, parsed: parseProduct(new TextDecoder().decode(plaintext)) };
}

describe('半端なものを残さない', () => {
  it('違うものを同時に送っても、足せた数だけが、回数・送信の記録・使用量に残る', async () => {
    const { agent } = await setUp();
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, index) =>
        agent.result('add_product', { name: `品${String(index)}号`, model: `M${String(index)}Z` }),
      ),
    );
    const added = results.filter(({ text }) => text.includes('"added":true')).length;
    expect(added).toBeGreaterThan(0);
    for (const { text } of results) expect(text).toMatch(/"added":true|もう一度呼んでください/);
    expect(await count('products')).toBe(added);
    expect(await count('product_writes')).toBe(added);
    expect(await agentWrites()).toBe(added);
    await expectExactUsage();
  });

  it('書く batch が失敗したら、呼んだ回数のほかは何も残らない', async () => {
    const { server, agent } = await setUp();
    const { DB } = server.env;
    const isWriting = new WeakSet<object>();
    server.env.DB = {
      prepare: (query: string) => {
        const statement = DB.prepare(query);
        if (!/insert into "?product_writes/i.test(query)) return statement;
        return {
          bind: (...values: unknown[]) => {
            const bound = statement.bind(...values);
            isWriting.add(bound);
            return bound;
          },
        };
      },
      batch: (statements: D1PreparedStatement[]) =>
        statements.some((statement) => isWriting.has(statement))
          ? Promise.reject(new Error('架空の失敗'))
          : DB.batch(statements),
    } as unknown as D1Database;
    const response = await agent.call('add_product', { name: '架空のひみつ' });
    const text = await response.text();
    expect(text).toContain('Internal error');
    expect(text).not.toMatch(/ひみつ|架空の失敗/);
    for (const table of ['products', 'product_writes', 'product_write_counts', 'product_counts']) {
      expect([table, await count(table)]).toEqual([table, 0]);
    }
    expect(await agentWrites()).toBe(0);
  });
});

describe('引数の境界', () => {
  const link = { type: 'other', name: '控え', url: 'https://example.com/' };

  it('境界ちょうどの値は足せて、端末で読める', async () => {
    const { account, agent } = await setUp();
    for (const input of [
      { name: 'あ'.repeat(100), note: 'い'.repeat(2000), price: 0 },
      { name: `${'😀'.repeat(49)}ab`, price: 999_999_999, purchasedOn: '2028-02-29' },
      {
        name: '架空の時計',
        warranties: Array(5).fill({ type: 'maker', months: 1200, startsOn: '2099-12-31' }),
      },
      { name: '架空の扇風機', warranties: [{ type: 'extended', endsOn: '2000-01-01' }] },
      {
        name: '架空の除湿機',
        links: [{ ...link, url: `https://example.com/${'a'.repeat(1980)}` }],
      },
      { name: '\u202E架空の\u0000照明\u2028', nickname: 'a\u200F\tb', links: [] },
      { name: '架空の掃除機', note: '1\u0000\u202E2', warranties: [] },
    ]) {
      const { added, product } = await agent.read<Added>('add_product', input);
      expect([input.name, added]).toEqual([input.name, true]);
      expect((await stored(account, product?.id ?? '')).parsed.status).toBe('editable');
    }
  });

  it('決まりを外れる値は、内部の失敗にせず断り、値を返さず、何も数えない', async () => {
    const { agent } = await setUp();
    for (const input of [
      { name: '\u202E\u200F\n' },
      { name: 'ひみつ'.repeat(34) },
      { name: 'a', links: [{ ...link, url: `https://example.com/${'ひみつ'.repeat(200)}` }] },
      { name: 'a', links: [{ ...link, name: '\ud800' }] },
      { name: 'a', warranties: 'ひみつ' },
      { name: 'a', warranties: [['ひみつ']] },
      { name: 'a', price: 1.5 },
      { name: 'a', price: 1e300 },
      { name: 'a', notDuplicateOf: Array(101).fill(crypto.randomUUID()) },
      { name: 'a', cursor: 'ひみつ'.repeat(200) },
    ]) {
      const { text, isError } = await agent.result('add_product', input);
      expect([input, isError]).toEqual([input, true]);
      expect(text).not.toMatch(/ひみつ|Internal|Invalid/);
    }
    expect(await count('products')).toBe(0);
    expect(await count('agent_tokens', 'calls > 0')).toBe(0);
  });

  it('__proto__ という引数は、記録に混ざらない', async () => {
    const { account, agent } = await setUp();
    const body = JSON.stringify(rpc('tools/call', { name: 'add_product', arguments: {} })).replace(
      '"arguments":{}',
      '"arguments":{"name":"a","__proto__":{"format":9,"note":"ひみつ"}}',
    );
    const text = await (await agent.send(body)).text();
    expect(text).not.toContain('ひみつ');
    const row = await env.DB.prepare('SELECT id FROM products').first<{ id: string }>();
    if (!row) return;
    const { parsed } = await stored(account, row.id);
    expect(parsed).toMatchObject({ status: 'editable', product: { format: 1 } });
    expect(JSON.stringify(parsed)).not.toContain('ひみつ');
  });

  it('notDuplicateOf は 100 個まで並べられる', async () => {
    const { agent } = await setUp();
    const input = { name: '架空のケトル', notDuplicateOf: Array(100).fill(crypto.randomUUID()) };
    expect((await agent.read<Added>('add_product', input)).added).toBe(true);
  });

  it('記録の大きさの境目でも、書けた記録は 31 KiB 以下で、超えるものは書かない', async () => {
    const { account, agent } = await setUp();
    // 本文の上限に収めるため、URL で 3 倍になる文字で大きくする
    const links = (tail: number) => [
      ...Array.from({ length: 14 }, () => ({
        ...link,
        url: `https://example.com/${'あ'.repeat(218)}`,
      })),
      { ...link, url: `https://example.com/${'a'.repeat(tail)}` },
    ];
    const attempt = async (tail: number) => {
      // 似たものにならないように、記号を含む別々の名前にする
      const input = { name: `品-${String(tail)}-`, model: `Z${String(tail)}Z`, links: links(tail) };
      let cursor: string | undefined;
      // 大きい記録が増えると、1 回では比べ終わらない
      for (;;) {
        const { text, isError } = await agent.result('add_product', { ...input, cursor });
        if (isError) {
          expect(text).toContain('内容が多すぎます');
          return undefined;
        }
        const result = JSON.parse(text.slice(text.indexOf('\n') + 1)) as Added;
        if (result.product) return (await stored(account, result.product.id)).bytes;
        expect(result.cursor).toBeDefined();
        ({ cursor } = result);
      }
    };
    let [low, high] = [1, 1970];
    expect(await attempt(low)).toBeLessThanOrEqual(31 * 1024);
    expect(await attempt(high)).toBeUndefined();
    let largest = 0;
    while (high - low > 1) {
      const middle = Math.floor((low + high) / 2);
      const bytes = await attempt(middle);
      if (bytes === undefined) high = middle;
      else [low, largest] = [middle, bytes];
    }
    expect(largest).toBeLessThanOrEqual(31 * 1024);
    expect(largest).toBeGreaterThan(31 * 1024 - 4);
  });
});

describe('cursor', () => {
  it('書き換えたものや途中で切ったものは断り、何も書かない', async () => {
    const { account, library, agent } = await setUp();
    for (let index = 0; index <= AGENT_PAGE.products; index += 1) {
      await addProduct(library, account, { name: `品${String(index)}号` });
    }
    const input = { name: '架空のケトル' };
    const { cursor = '' } = await agent.read<{ cursor?: string }>('add_product', input);
    expect(cursor).not.toBe('');
    const flipped = `${cursor.slice(0, 20)}${cursor[20] === 'A' ? 'B' : 'A'}${cursor.slice(21)}`;
    for (const broken of [flipped, cursor.slice(0, -4), `${cursor}AAAA`, 'A', '']) {
      const { text, isError } = await agent.result('add_product', { ...input, cursor: broken });
      expect([broken, isError, text.includes('Internal')]).toEqual([broken, true, false]);
    }
    expect(await count('products')).toBe(AGENT_PAGE.products + 1);
    // 使い終わった cursor をもう一度使っても、いま足したものは後ろにあるので、見つける
    const first = await new Agent(agent.server, agent.token).read<Added>('add_product', {
      ...input,
      cursor,
    });
    expect(first.added).toBe(true);
    expect(await agent.read('add_product', { ...input, cursor })).toMatchObject({
      added: false,
      similar: [{ id: first.product?.id }],
    });
  }, 60_000);
});
