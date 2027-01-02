// 契約の対象を、壊しにいく (docs/contract-targets.md の「エージェント」)。値は架空のもの
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { addShared, allowVault, openShared, setUpShared } from './support/agent-shared.ts';
import { stopToken } from './support/agent.ts';
import { count } from './support/client.ts';
import { Library, recordOf } from './support/library.ts';
import {
  addProduct,
  Agent,
  beforeWrite,
  connect,
  openRecord,
  sealProduct,
  setUp as setUpAgent,
} from './support/mcp.ts';
import { meteredD1 } from './support/metered.ts';

interface Detail {
  readonly id: string;
  readonly version: number;
  readonly targetIds?: readonly string[];
  readonly targets?: readonly { readonly id: string; readonly [key: string]: unknown }[];
  readonly relatedContracts?: readonly { readonly id: string; readonly [key: string]: unknown }[];
  readonly relatedSupplies?: readonly { readonly id: string; readonly [key: string]: unknown }[];
  readonly relatedComplete?: boolean;
}
interface Written {
  readonly added?: boolean;
  readonly updated?: boolean;
  readonly cursor?: string;
  readonly similar?: readonly unknown[];
  readonly product: Detail;
}

const CONTRACT = { kind: 'contract', name: '遠隔操作アプリ' };
const CAR = { kind: 'car', name: 'ファミリーカー' };
const UNKNOWN_TARGET = '対象にできない id';

async function setUp(overrides: Parameters<typeof setUpAgent>[0] = {}) {
  const made = await setUpAgent(overrides);
  const { server, browser, account, library, agent: editor } = made;
  /** トークンの数には上限があるので、使い終わったら `stop` で止める */
  const agentWith = async (scope: Parameters<typeof connect>[2]) => {
    const { text, body } = await connect(browser, account, scope);
    const stop = async () => {
      expect((await stopToken(browser, body.id)).status).toBe(204);
    };
    return Object.assign(new Agent(server, text), { stop });
  };
  const remover = await agentWith({ canDelete: true });
  const add = (fields: object) => addProduct(library, account, fields);
  const link = (...ids: string[]) => ({ ...CONTRACT, targets: ids.map((id) => ({ id })) });
  /** 端末が書き直す */
  const rewrite = async (id: string, fields: object, version = 1) =>
    library.write(id, version, {
      record: await sealProduct(
        account,
        id,
        { format: 1, warranties: [], documents: [], editedAt: 1, ...fields },
        version + 1,
      ),
    });
  const targetsIn = async (id: string) => (await openRecord(account, id)).targets;
  return { ...made, editor, remover, agentWith, add, link, rewrite, targetsIn };
}

const rows = async () =>
  JSON.stringify(
    (await env.DB.prepare('SELECT * FROM products ORDER BY vault_id, id').all()).results,
  );

describe('共有の保管庫', () => {
  it('ほかの保管庫の ID は、どちら向きにも付けられず、ない ID と同じ文で断る', async () => {
    const { owner, guest, vault, agent } = await setUpShared();
    const mine = await addProduct(new Library(guest.browser, guest.account), guest.account, CAR);
    const shared = await addShared(owner, CAR);
    const sharedContract = await addShared(owner, CONTRACT);
    const ownContract = await addProduct(
      new Library(guest.browser, guest.account),
      guest.account,
      CONTRACT,
    );
    const before = await rows();
    for (const [place, id, other] of [
      [{ vault }, sharedContract, mine],
      [{}, ownContract, shared],
    ] as const) {
      const call = (target: string) =>
        agent.result('update_product', { ...place, id, version: 1, targetIds: [target] });
      const refused = await call(other);
      expect(refused).toEqual(await call(crypto.randomUUID()));
      expect(refused.text).toContain(UNKNOWN_TARGET);
      const added = await agent.result('add_product', {
        ...place,
        ...CONTRACT,
        name: '別の回線',
        targetIds: [other],
      });
      expect(added.text).toContain(UNKNOWN_TARGET);
    }
    expect(await rows()).toBe(before);
  });

  it('対象と契約は、同じ保管庫の中だけで見える。別の保管庫の名前は出さない', async () => {
    const { owner, guest, vault, agent } = await setUpShared();
    const own = new Library(guest.browser, guest.account);
    const shared = await addShared(owner, CAR);
    const secret = await addProduct(own, guest.account, { ...CAR, name: '自分だけの車' });
    const link = (...ids: string[]) => ({ ...CONTRACT, targets: ids.map((id) => ({ id })) });
    const contract = await addShared(owner, link(shared, secret));
    await addProduct(own, guest.account, { ...link(shared), name: '自分だけの契約' });

    const found = await agent.read<Detail>('get_product', { vault, id: contract });
    expect(found.targets).toEqual([
      { id: shared, kind: 'car', name: CAR.name },
      { id: secret, missing: true },
    ]);
    const car = await agent.read<Detail>('get_product', { vault, id: shared });
    expect(car.relatedContracts?.map(({ id }) => id)).toEqual([contract]);
    const { products } = await agent.read('find_products', { vault, targetId: shared });
    expect(products.map(({ id }) => id)).toEqual([contract]);
    expect(JSON.stringify([found, car, products])).not.toContain('自分だけ');
  });

  it('見るだけの人は、対象と契約を読めるが、付け外しはできない', async () => {
    const { owner, vault, agent } = await setUpShared({ role: 'view' });
    const car = await addShared(owner, CAR);
    const contract = await addShared(owner, { ...CONTRACT, targets: [{ id: car }] });
    const other = await addShared(owner, { name: '架空の給湯器' });
    expect(
      (await agent.read<Detail>('get_product', { vault, id: car })).relatedContracts,
    ).toHaveLength(1);
    const before = await rows();
    for (const input of [{ targetIds: [other] }, { removeTargetIds: [car] }]) {
      const { isError } = await agent.result('update_product', {
        ...{ vault, id: contract, version: 1 },
        ...input,
      });
      expect(isError).toBe(true);
    }
    expect(await rows()).toBe(before);
  });

  it('許していない「人」の記録は、対象にできず、名前も出さない', async () => {
    const { owner, vault, agent } = await setUpShared();
    await allowVault(owner);
    const person = await addShared(owner, { kind: 'person', name: '架空の花子' });
    const contract = await addShared(owner, { ...CONTRACT, targets: [{ id: person }] });
    const found = await agent.read<Detail>('get_product', { vault, id: contract });
    expect(found.targets).toEqual([{ id: person, missing: true }]);
    const fresh = await addShared(owner, { ...CONTRACT, name: '別の回線' });
    const call = (target: string) =>
      agent.result('update_product', { vault, id: fresh, version: 1, targetIds: [target] });
    const refused = await call(person);
    expect(refused).toEqual(await call(crypto.randomUUID()));
    expect(refused.text).not.toContain('花子');
    expect(await openShared(owner, fresh)).not.toHaveProperty('targets');
  });
});

describe('資産を見せる範囲', () => {
  const SCOPES = ['all', 'prices', 'none'] as const;

  it('どの範囲でも、資産の ID は、ない ID と同じに扱う', async () => {
    const { agentWith, add, link } = await setUp();
    const asset = await add({ kind: 'asset', name: 'みなも食品', asset: { type: 'stock-jp' } });
    const absent = crypto.randomUUID();
    const held = await add(link(asset, absent));
    const fresh = await add({ ...CONTRACT, name: '別の回線' });
    const before = await rows();
    for (const assetScope of SCOPES) {
      const agent = await agentWith({ assetScope });
      const found = await agent.read<Detail>('get_product', { id: held });
      expect(found.targets).toEqual([
        { id: asset, missing: true },
        { id: absent, missing: true },
      ]);
      const call = (target: string) =>
        agent.result('update_product', { id: fresh, version: 1, targetIds: [target] });
      expect(await call(asset)).toEqual(await call(absent));
      expect(JSON.stringify(found)).not.toContain('みなも');
      await agent.stop();
    }
    expect(await rows()).toBe(before);
  });

  it('開けない記録があるとき、すべてを見せる範囲だけが complete を false にする', async () => {
    const { agentWith, add, library } = await setUp();
    const car = await add(CAR);
    await library.add({ record: recordOf(200) });
    for (const assetScope of SCOPES) {
      const agent = await agentWith({ assetScope });
      expect(await agent.read<Detail>('get_product', { id: car })).toMatchObject({
        relatedContracts: [],
        relatedComplete: assetScope !== 'all',
      });
      await agent.stop();
    }
  });
});

describe('同時の書き込み', () => {
  it('確かめた後に対象が消えても、書けて、読むと「ない対象」になる', async () => {
    const made = await setUp();
    const { add, library, editor, targetsIn } = made;
    const car = await add(CAR);
    const id = await add(CONTRACT);
    beforeWrite(made, () => library.write(car, 1, { deleted: true }));
    const result = await editor.read<Written>('update_product', {
      ...{ id, version: 1 },
      targetIds: [car],
    });
    expect(result.updated).toBe(true);
    expect(await targetsIn(id)).toEqual([{ id: car }]);
    expect((await editor.read<Detail>('get_product', { id })).targets).toEqual([
      { id: car, missing: true },
    ]);
  });

  it('確かめた後に契約の版が変わったら、端末の書いた対象を上書きしない', async () => {
    const made = await setUp();
    const { add, rewrite, editor, targetsIn } = made;
    const [first, second] = [await add(CAR), await add({ name: '架空の給湯器' })];
    const id = await add(CONTRACT);
    beforeWrite(made, (attempt) =>
      attempt === 1 ? rewrite(id, { ...CONTRACT, targets: [{ id: second }] }) : Promise.resolve(),
    );
    const { text } = await editor.result('update_product', {
      ...{ id, version: 1 },
      targetIds: [first],
    });
    expect(text).not.toContain('"updated":true');
    expect(await targetsIn(id)).toEqual([{ id: second }]);
  });

  it.each(['add', 'update', 'remove'])(
    '確かめた後にトークンが消されたら書かない: %s',
    async (call) => {
      const made = await setUp();
      const { add, link, remover } = made;
      const [car, other] = [await add(CAR), await add({ name: '架空の給湯器' })];
      const id = await add(link(car));
      const before = await rows();
      beforeWrite(made, () => env.DB.prepare('DELETE FROM agent_tokens').run());
      const answer =
        call === 'add'
          ? await remover.call('add_product', { ...CONTRACT, name: '別の回線', targetIds: [car] })
          : await remover.call('update_product', {
              ...{ id, version: 1 },
              ...(call === 'update' ? { targetIds: [other] } : { removeTargetIds: [car] }),
            });
      const text = await answer.text();
      expect(text).toEqual(expect.not.stringMatching(/"(added|updated)\\?":true/));
      expect(await rows()).toBe(before);
    },
  );
});

describe('大きさと、混ぜた呼び出し', () => {
  it('足す対象の合計が 1 回に開ける大きさを超えたら断り、1 つずつなら付く', async () => {
    const { add, editor, targetsIn } = await setUp();
    // 1 つで 30 KB ほど。add_product が比べるために開いた最後のページの分を除いても、超える数にする
    const links = Array.from({ length: 20 }, () => ({
      ...{ id: crypto.randomUUID(), type: 'other', name: '書類' },
      url: `https://example.com/${'a'.repeat(1400)}`,
    }));
    const big: string[] = [];
    for (let index = 0; index < 8; index += 1) big.push(await add({ name: '大きい品', links }));
    const id = await add(CONTRACT);
    const before = await rows();
    const update = { id, version: 1, targetIds: big };
    expect((await editor.result('update_product', update)).text).toContain(UNKNOWN_TARGET);
    const added = { ...CONTRACT, name: '別の回線', targetIds: big };
    let answer = await editor.result('add_product', added);
    while (!answer.isError) {
      const { cursor } = JSON.parse(answer.text.slice(answer.text.indexOf('\n') + 1)) as Written;
      expect(cursor).toBeDefined();
      answer = await editor.result('add_product', { ...added, cursor });
    }
    expect(answer.text).toContain(UNKNOWN_TARGET);
    expect(await rows()).toBe(before);
    for (const [index, target] of big.entries()) {
      await editor.read('update_product', { id, version: index + 1, targetIds: [target] });
    }
    expect(await targetsIn(id)).toHaveLength(8);
  });

  it('1 つでも対象にできなければ、同じ呼び出しのほかの直しも外すのも書かない', async () => {
    const { add, link, remover } = await setUp();
    const car = await add(CAR);
    const id = await add(link(car));
    const before = await rows();
    const { text } = await remover.result('update_product', {
      ...{ id, version: 1, note: 'メモ' },
      removeTargetIds: [car],
      targetIds: [crypto.randomUUID()],
    });
    expect(text).toContain(UNKNOWN_TARGET);
    expect(await rows()).toBe(before);
  });

  it('「追加」だけでは、どんな渡し方でも外れない', async () => {
    const { add, link, editor } = await setUp();
    const [car, other] = [await add(CAR), await add({ name: '架空の給湯器' })];
    const id = await add(link(car));
    const before = await rows();
    for (const input of [
      { removeTargetIds: [car] },
      { removeTargetIds: [car, car] },
      { removeTargetIds: [car], targetIds: [other] },
      { removeTargetIds: [car], note: 'メモ' },
      { removeTargetIds: [crypto.randomUUID()] },
      { removeTargetIds: car },
      { targetIds: null },
      { targets: [] },
      { targets: null },
    ]) {
      const { isError } = await editor.result('update_product', { id, version: 1, ...input });
      expect([input, isError]).toEqual([input, true]);
    }
    // 空の指定は、何も外さない
    for (const input of [{ targetIds: [] }, { removeTargetIds: [] }]) {
      await editor.result('update_product', { id, version: 1, ...input });
    }
    expect(await rows()).toBe(before);
  });

  it('端末が中身を残して消した対象は、開けても付けず、名前を出さない', async () => {
    const { account, library, add, link, editor, targetsIn } = await setUp();
    const car = await add(CAR);
    const held = await add(link(car));
    const fresh = await add({ ...CONTRACT, name: '別の回線' });
    const content = { format: 1, ...CAR, warranties: [], documents: [], editedAt: 1 };
    const record = await sealProduct(account, car, { ...content, deletedAt: 1 }, 2);
    await library.write(car, 1, { deleted: true, record });
    expect((await editor.read<Detail>('get_product', { id: held })).targets).toEqual([
      { id: car, missing: true },
    ]);
    const { text } = await editor.result('update_product', {
      ...{ id: fresh, version: 1 },
      targetIds: [car],
    });
    expect(text).toContain(UNKNOWN_TARGET);
    expect(await targetsIn(fresh)).toBeUndefined();
  });

  it('消した契約は、対象から出ない', async () => {
    const { add, link, library, editor } = await setUp();
    const car = await add(CAR);
    const id = await add(link(car));
    await library.write(id, 1, { deleted: true });
    expect(await editor.read<Detail>('get_product', { id: car })).toMatchObject({
      relatedContracts: [],
      relatedComplete: true,
    });
    expect((await editor.read('find_products', { targetId: car })).products).toEqual([]);
  });
});

describe('add_product の cursor と targetIds', () => {
  it('順番が違っても続けられ、対象が違えば使えない。送り直しは 2 件にしない', async () => {
    const { add, editor } = await setUp();
    const [car, home] = [await add(CAR), await add({ kind: 'home', name: '自宅' })];
    for (let index = 0; index < 41; index += 1) await add({ name: `品 ${String(index)}` });
    const input = { ...CONTRACT, targetIds: [car, home] };
    const first = await editor.read<Written>('add_product', input);
    expect([first.added, typeof first.cursor]).toEqual([false, 'string']);
    const { cursor } = first;
    for (const targetIds of [[car], [car, crypto.randomUUID()], [], undefined]) {
      const { text, isError } = await editor.result('add_product', {
        ...CONTRACT,
        targetIds,
        cursor,
      });
      expect([isError, text]).toEqual([true, expect.stringContaining('cursor')]);
    }
    const products = await count('products');
    const done = await editor.read<Written>('add_product', {
      ...CONTRACT,
      targetIds: [home, car],
      cursor,
    });
    expect([done.added, done.product.targetIds]).toEqual([true, [home, car]]);
    expect(await count('products')).toBe(products + 1);

    // 送り直しは、似たものとして返る
    let again = await editor.read<Written>('add_product', input);
    while (again.cursor !== undefined) {
      again = await editor.read<Written>('add_product', { ...input, cursor: again.cursor });
    }
    expect([again.added, again.similar?.length]).toEqual([false, 1]);
    expect(await count('products')).toBe(products + 1);

    // 違うと言って足すときも、対象は確かめる
    const other = { ...input, targetIds: [crypto.randomUUID()], notDuplicateOf: [done.product.id] };
    let refused = await editor.result('add_product', other);
    while (!refused.isError) {
      const next = JSON.parse(refused.text.slice(refused.text.indexOf('\n') + 1)) as Written;
      refused = await editor.result('add_product', { ...other, cursor: next.cursor });
    }
    expect(refused.text).toContain(UNKNOWN_TARGET);
    expect(await count('products')).toBe(products + 1);
  });
});

describe('料金', () => {
  it('対象を足す・外すときに書く行は、ほかの直しと同じ', async () => {
    const { DB, written } = meteredD1(env.DB);
    const { add, remover } = await setUp({ DB });
    const [car, home] = [await add(CAR), await add({ kind: 'home', name: '自宅' })];
    const id = await add(CONTRACT);
    const rowsOf = async (name: string, input: object) => {
      const before = written();
      await remover.result(name, input);
      return written() - before;
    };
    const update = (version: number, change: object) =>
      rowsOf('update_product', { id, version, ...change });
    expect(await update(1, { targetIds: [car, home] })).toBe(9);
    // もう付いているものと、断るものは、呼んだ回数と使った記録の 2 行だけ
    expect(await update(2, { targetIds: [car] })).toBe(2);
    expect(await update(2, { targetIds: [crypto.randomUUID()] })).toBe(2);
    expect(await update(2, { removeTargetIds: [car] })).toBe(9);
    expect(
      await rowsOf('add_product', { ...CONTRACT, name: '架空の回線', targetIds: [home] }),
    ).toBe(10);
  });
});

describe('対象と契約の名前', () => {
  it('画面に出ない文は、targets にも relatedContracts にも入れない', async () => {
    const { add, link, editor } = await setUp();
    const car = await add({
      ...CAR,
      name: `架空の\u200B\u202E車`,
      nickname: `白い\u{E0041}車`,
    });
    const id = await add({ ...link(car), name: `架空の\u200B回線` });
    for (const target of [id, car]) {
      const { text } = await editor.result('get_product', { id: target });
      expect(text).not.toMatch(/[\p{Default_Ignorable_Code_Point}\p{Cf}]/u);
      expect(text).toContain('架空の回線');
    }
    expect((await editor.read<Detail>('get_product', { id })).targets).toEqual([
      { id: car, kind: 'car', name: '架空の車', nickname: '白い車' },
    ]);
  });
});
