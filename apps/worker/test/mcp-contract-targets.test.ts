// 契約と消耗品を、製品・車・家・人にひも付ける (docs/contract-targets.md の「エージェント」)。値は架空のもの
import { importVaultKey, recordKeyFromVaultKey } from '@torisetsu/crypto';
import { describe, expect, it, vi } from 'vitest';
import { sealCursor } from '../src/contexts/agent/application/cursor.ts';
import type { AgentSession } from '../src/contexts/agent/application/ports.ts';
import { count, OTHER_ALLOWED, register } from './support/client.ts';
import { addShared, setUpShared } from './support/agent-shared.ts';
import { Library } from './support/library.ts';
import { addProduct, Agent, connect, openRecord, setUp as setUpAgent } from './support/mcp.ts';
import { ON } from './support/signals.ts';

interface Detail {
  readonly id: string;
  readonly version: number;
  readonly message?: string;
  readonly targetIds?: readonly string[];
  readonly targets?: readonly { readonly id: string; readonly [key: string]: unknown }[];
  readonly relatedContracts?: readonly { readonly id: string; readonly [key: string]: unknown }[];
  readonly relatedSupplies?: readonly { readonly id: string; readonly [key: string]: unknown }[];
  readonly relatedComplete?: boolean;
}
interface Written {
  readonly added?: boolean;
  readonly updated?: boolean;
  readonly message?: string;
  readonly product: Detail;
}

const CONTRACT = { kind: 'contract', name: '遠隔操作アプリ' };
const CAR = { kind: 'car', name: 'ファミリーカー', nickname: '白い車' };

/** `editor` は「追加」だけ、`remover` は「追加」と「削除」 */
async function setUp(overrides: Parameters<typeof setUpAgent>[0] = {}) {
  const made = await setUpAgent(overrides);
  const { server, browser, account, library, agent: editor } = made;
  const remover = new Agent(server, (await connect(browser, account, { canDelete: true })).text);
  const add = (fields: object) => addProduct(library, account, fields);
  const link = (...ids: string[]) => ({ ...CONTRACT, targets: ids.map((id) => ({ id })) });
  const erase = (id: string) => library.write(id, 1, { deleted: true });
  const detail = (id: string) => editor.read<Detail>('get_product', { id });
  const targetsIn = async (id: string) => (await openRecord(account, id)).targets;
  return { ...made, editor, remover, add, link, erase, detail, targetsIn };
}
const update = (agent: Agent, input: object) => agent.read<Written>('update_product', input);

describe('付ける', () => {
  it('登録するときに付けられ、契約からも対象からも見える', async () => {
    const { account, editor, add, detail } = await setUp();
    const [car, home] = [await add(CAR), await add({ kind: 'home', name: '自宅' })];
    const { added, product } = await editor.read<Written>('add_product', {
      ...CONTRACT,
      payments: [{ name: '月額', amount: 220, every: 1 }],
      deadlines: [{ name: '更新', action: 'auto', dueOn: '2027-01-31', months: 1 }],
      targetIds: [car, home, car],
    });
    expect(added).toBe(true);
    expect(product.targetIds).toEqual([car, home]);
    const record = await openRecord(account, product.id);
    expect(record.targets).toEqual([{ id: car }, { id: home }]);
    expect(record.agent?.unchecked).toEqual(
      expect.arrayContaining([`target:${car}`, `target:${home}`]),
    );
    const contract = await detail(product.id);
    expect(contract.targets).toEqual([
      { id: car, kind: 'car', name: 'ファミリーカー', nickname: '白い車' },
      { id: home, kind: 'home', name: '自宅' },
    ]);
    expect(contract).not.toHaveProperty('relatedContracts');
    expect(contract).not.toHaveProperty('targetIds');
    const { relatedContracts, ...rest } = await detail(car);
    expect(rest).not.toHaveProperty('message');
    expect(rest).toMatchObject({ relatedSupplies: [], relatedComplete: true });
    expect(relatedContracts).toEqual([
      expect.objectContaining({
        ...{ id: product.id, kind: 'contract', name: CONTRACT.name },
        payments: [expect.objectContaining({ amount: 220, every: 1 })],
        nextDeadline: expect.objectContaining({ name: '更新' }) as unknown,
      }),
    ]);
    expect((await detail(home)).relatedContracts).toHaveLength(1);
  });

  it('足すだけで、いまの対象は外さない。もう付いていれば書かない', async () => {
    const { editor, add, link, targetsIn } = await setUp();
    const [first, second] = [await add(CAR), await add({ name: '架空の給湯器' })];
    const id = await add(link(first));
    const input = { id, version: 1, targetIds: [second] };
    expect((await update(editor, input)).updated).toBe(true);
    expect(await targetsIn(id)).toEqual([{ id: first }, { id: second }]);
    const again = await update(editor, input);
    expect([again.updated, again.message]).toEqual([false, expect.stringContaining('変わりなし')]);
    expect(again.product).toMatchObject({ version: 2, targetIds: [first, second] });
  });

  it('付いている対象が消えていても、ほかの対象を足せる', async () => {
    const { editor, add, link, erase, targetsIn } = await setUp();
    const [gone, car] = [await add({ name: '架空の給湯器' }), await add(CAR)];
    const id = await add(link(gone));
    await erase(gone);
    const result = await update(editor, { id, version: 1, targetIds: [gone, car] });
    expect(result.updated).toBe(true);
    expect(await targetsIn(id)).toEqual([{ id: gone }, { id: car }]);
  });

  it('10 個を超えず、契約と消耗品のほかには付けられない', async () => {
    const { editor, add, link, targetsIn } = await setUp();
    const ids = [];
    for (let index = 0; index < 11; index += 1)
      ids.push(await add({ name: `品 ${String(index)}` }));
    const id = await add(link(...ids.slice(0, 10)));
    const over = await editor.result('update_product', { id, version: 1, targetIds: [ids[10]] });
    expect([over.isError, over.text]).toEqual([true, expect.stringContaining('10 個まで')]);
    expect(await targetsIn(id)).toHaveLength(10);
    for (const [name, input] of [
      ['add_product', { kind: 'car', name: '別の車', targetIds: [ids[0]] }],
      ['add_product', { name: '別の品', targetIds: [ids[0]] }],
      ['update_product', { id: ids[1], version: 1, targetIds: [ids[0]] }],
    ] as const) {
      const { text, isError } = await editor.result(name, input);
      expect([isError, text]).toEqual([
        true,
        expect.stringContaining('targetIds は contract・supply'),
      ]);
    }
  });

  it('対象にできない ID は、どれも同じ文で断り、1 行も書かない', async () => {
    const made = await setUp(ON);
    const { sent, server, browser, account, add, erase } = made;
    const other = await register(server, sent, OTHER_ALLOWED);
    const narrow = new Agent(
      server,
      (await connect(browser, account, { canDelete: true, assetScope: 'none' })).text,
    );
    const erased = await add({ name: '架空の給湯器' });
    await erase(erased);
    const car = await add(CAR);
    const id = await add(CONTRACT);
    const ids = [
      crypto.randomUUID(),
      erased,
      await addProduct(new Library(other.browser, other.account), other.account, CAR),
      await add({ ...CONTRACT, name: '別の契約' }),
      await add({ kind: 'supply', name: '架空の洗剤' }),
      await add({ kind: 'person', name: 'はると' }),
      await add({ kind: 'asset', name: 'みなも食品', asset: { type: 'stock-jp' } }),
      await add({ kind: 'todo', name: '架空の用事' }),
      // 自分
      id,
    ];
    const rows = await count('products');
    for (const agent of [made.remover, narrow]) {
      const answers = [];
      for (const bad of ids) {
        for (const targetIds of [[bad], [car, bad]]) {
          answers.push(await agent.result('update_product', { id, version: 1, targetIds }));
        }
      }
      expect(new Set(answers.map(({ text }) => text)).size).toBe(1);
      expect(answers[0]).toEqual({
        isError: true,
        text: expect.stringContaining('対象にできない id') as unknown,
      });
    }
    const added = [];
    for (const bad of ids) {
      added.push(
        await narrow.result('add_product', { ...CONTRACT, name: '新しい契約', targetIds: [bad] }),
      );
    }
    expect(new Set(added.map(({ text }) => text)).size).toBe(1);
    expect(added[0]?.text).toContain('対象にできない id');
    expect(await count('products')).toBe(rows);
    expect((await openRecord(account, id)).targets).toBeUndefined();
  });
});

describe('外す', () => {
  it('「削除」の許可が要る', async () => {
    const { editor, remover, add, link, targetsIn, account } = await setUp();
    const car = await add(CAR);
    const id = await add(link(car));
    const input = { id, version: 1, removeTargetIds: [car] };
    const refused = await editor.result('update_product', input);
    expect([refused.isError, refused.text]).toEqual([true, expect.stringContaining('「削除」')]);
    expect(await targetsIn(id)).toEqual([{ id: car }]);
    expect((await update(remover, input)).updated).toBe(true);
    const record = await openRecord(account, id);
    expect(record.targets).toBeUndefined();
    expect(record.agent?.unchecked).toEqual([`target:${car}`]);
  });

  it('付いていないものと、足すものと同じものは断る', async () => {
    const { remover, add, link } = await setUp();
    const car = await add(CAR);
    const id = await add(link(car));
    for (const [input, expected] of [
      [{ removeTargetIds: [crypto.randomUUID()] }, 'removeTargetIds'],
      [{ targetIds: [car], removeTargetIds: [car] }, '1 回だけ'],
    ] as const) {
      const { text, isError } = await remover.result('update_product', {
        id,
        version: 1,
        ...input,
      });
      expect([isError, text]).toEqual([true, expect.stringContaining(expected)]);
    }
  });

  it('消したか見つからないか、対象になれない対象は、ID だけを返し、外せる', async () => {
    const { remover, add, link, erase, detail } = await setUp();
    const gone = await add({ name: '消した品' });
    const unknown = crypto.randomUUID();
    const person = await add({ kind: 'person', name: 'はると' });
    const sold = await add({ ...CAR, disposedOn: '2026-12-01' });
    const id = await add(link(gone, unknown, person, sold));
    await erase(gone);
    expect((await detail(id)).targets).toEqual([
      { id: gone, missing: true },
      { id: unknown, missing: true },
      { id: person, missing: true },
      { id: sold, kind: 'car', name: CAR.name, nickname: CAR.nickname, disposedOn: '2026-12-01' },
    ]);
    const removeTargetIds = [gone, unknown, person];
    expect((await update(remover, { id, version: 1, removeTargetIds })).updated).toBe(true);
    expect((await detail(id)).targets).toHaveLength(1);
  });

  it('上限を超えた分と、大きくて開かない分は、読んでいないと分かる', async () => {
    const { add, link, detail } = await setUp();
    // 1 つで 30 KB ほど
    const links = Array.from({ length: 20 }, () => ({
      ...{ id: crypto.randomUUID(), type: 'other', name: '書類' },
      url: `https://example.com/${'a'.repeat(1400)}`,
    }));
    const big = [];
    for (let index = 0; index < 5; index += 1) big.push(await add({ name: '大きい品', links }));
    const large = (await detail(await add(link(...big)))).targets ?? [];
    expect(large[0]).toMatchObject({ name: '大きい品' });
    expect(large.at(-1)).toEqual({ id: big.at(-1), notRead: true });

    const car = await add(CAR);
    const unknown = Array.from({ length: 10 }, () => crypto.randomUUID());
    const over = (await detail(await add(link(...unknown, car)))).targets ?? [];
    expect(over).toHaveLength(11);
    expect(over[9]).toEqual({ id: unknown[9], missing: true });
    expect(over[10]).toEqual({ id: car, notRead: true });
  });
});

describe('対象から契約を探す', () => {
  it('1 ページで見終わらなければ complete が false になり、cursor で全部見つかる', async () => {
    const { editor, add, link, detail } = await setUp();
    const car = await add(CAR);
    const made = [await add(link(car))];
    for (let index = 0; index < 41; index += 1) await add({ name: `品 ${String(index)}` });
    made.push(await add({ ...link(car), name: '解約した保険', disposedOn: '2026-12-01' }));
    await add({ ...CONTRACT, name: '関係のない契約' });

    const { relatedContracts, relatedComplete, message } = await detail(car);
    expect(relatedComplete).toBe(false);
    expect(relatedContracts?.map(({ id }) => id)).toEqual(made.slice(0, 1));
    expect(message).toContain('targetId');

    const found: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = await editor.read('find_products', { targetId: car, ...(cursor && { cursor }) });
      found.push(...page.products.map(({ id }) => id));
      ({ cursor } = page);
      pages += 1;
      if (pages === 1) {
        // 別の対象の続きには使えない
        const other = await editor.result('find_products', { targetId: made[0], cursor });
        expect([other.isError, other.text]).toEqual([true, expect.stringContaining('cursor')]);
      }
    } while (cursor !== undefined);
    expect(found).toEqual(made);
    expect(pages).toBe(2);
  });

  it('共有の保管庫でも、案内どおりに続きを読める。vault を忘れても、契約がないとは読めない', async () => {
    const { owner, vault, agent } = await setUpShared();
    const car = await addShared(owner, CAR);
    for (let index = 0; index < 41; index += 1) await addShared(owner, { name: '品' });
    const contract = await addShared(owner, { ...CONTRACT, targets: [{ id: car }] });
    const found = await agent.read<Detail>('get_product', { vault, id: car });
    const { message } = found;
    expect(found).toMatchObject({ relatedContracts: [], relatedComplete: false });
    expect(message).toContain('同じ vault');
    const first = await agent.read('find_products', { vault, targetId: car });
    const { cursor } = first;
    expect(first.products).toEqual([]);
    const next = await agent.read('find_products', { vault, targetId: car, cursor });
    expect(next.products.map(({ id }) => id)).toEqual([contract]);

    const wrong = await agent.read('find_products', { targetId: car });
    expect(wrong).toEqual({
      products: [],
      message: expect.stringContaining('同じ vault') as unknown,
    });
    // ない ID でも同じ答え
    expect(await agent.read('find_products', { targetId: crypto.randomUUID() })).toEqual(wrong);
  });

  it('登録するときは、似たものと比べて開いた記録を、もう一度開かない', async () => {
    const { editor, add } = await setUp();
    const ids = [await add(CAR), await add({ name: '架空の給湯器' })];
    const decrypt = vi.spyOn(crypto.subtle, 'decrypt');
    const cost = async (input: object) => {
      decrypt.mockClear();
      expect((await editor.read<Written>('add_product', input)).added).toBe(true);
      return decrypt.mock.calls.length;
    };
    const plain = await cost({ ...CONTRACT, name: '架空の保険' });
    // 先に足した 1 つの分だけ増える
    expect(await cost({ ...CONTRACT, targetIds: ids })).toBe(plain + 1);
    decrypt.mockRestore();
  });

  it('ほかの条件と一緒に使える', async () => {
    const { editor, add, link } = await setUp();
    const car = await add(CAR);
    await add(link(car));
    const insurance = await add({ ...link(car), name: '架空の保険' });
    await add({ kind: 'supply', name: '保険の封筒' });
    const { products } = await editor.read('find_products', { targetId: car, query: '保険' });
    expect(products.map(({ id }) => id)).toEqual([insurance]);
    const { products: cars } = await editor.read('find_products', { targetId: car, kind: 'car' });
    expect(cars).toEqual([]);
  });

  it('開けない記録があれば、全部を見たと言わない。見せない種類の記録があることは伝えない', async () => {
    const { server, browser, account, library, add, detail } = await setUp();
    const car = await add(CAR);
    await add({ kind: 'person', name: 'はると' });
    await add({ kind: 'asset', name: 'みなも食品', asset: { type: 'stock-jp' } });
    await add({ kind: 'todo', name: '架空の用事' });
    const none = { relatedContracts: [], relatedSupplies: [] };
    expect(await detail(car)).toMatchObject({ ...none, relatedComplete: true });
    // 形の合わない暗号文
    await library.add();
    expect(await detail(car)).toMatchObject({ ...none, relatedComplete: false });
    const narrow = new Agent(
      server,
      (await connect(browser, account, { assetScope: 'none' })).text,
    );
    expect(await narrow.read<Detail>('get_product', { id: car })).toMatchObject({
      ...none,
      relatedComplete: true,
    });
  });

  it('消耗品・資産・契約には付けない', async () => {
    const { add, detail } = await setUp();
    for (const fields of [
      CONTRACT,
      { kind: 'supply', name: '架空の洗剤' },
      { kind: 'asset', name: 'みなも食品', asset: { type: 'stock-jp' } },
    ]) {
      const found = await detail(await add(fields));
      expect(found).not.toHaveProperty('relatedContracts');
      expect(found).not.toHaveProperty('targets');
    }
  });
});

describe('前の版が渡した cursor', () => {
  it('新しい引数を渡していなければ、そのまま使える', async () => {
    const { account, made, editor, add } = await setUp();
    await add({ name: '架空の給湯器' });
    const last = await add({ name: '架空の扇風機' });
    const key = await recordKeyFromVaultKey(await importVaultKey(account.vaultKey));
    const session = {
      ...{ id: made.body.id, vaultId: account.request.vault.id, keyVersion: 1 },
    } as AgentSession;
    // 前の版の並びを、ここに書き写してある。作る関数を使うと、並びが変わっても気づかない
    const none = undefined;
    const find = ['find_products', none, none, none, 'product', none, none];
    const seen = await editor.read('find_products', {
      kind: 'product',
      cursor: await sealCursor(session, key, 1, find),
    });
    expect(seen.products.map(({ id }) => id)).toEqual([last]);
    const added = [
      ...['add_product', '新しい契約', none, none, none, none, none, none, none],
      ...[[], [], none, [], 'contract', [], []],
      ...[[none, none, none, none, none], [none, none], [], {}, [none, none, none], none],
    ];
    const result = await editor.read<Written>('add_product', {
      ...{ kind: 'contract', name: '新しい契約' },
      cursor: await sealCursor(session, key, 2, added),
    });
    expect(result.added).toBe(true);
  });
});
