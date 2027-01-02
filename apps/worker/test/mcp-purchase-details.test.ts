// 購入先・注文番号・保証の条件・知らせる日と、消耗品の対象 (docs/contract-targets.md)。値は架空のもの
import { describe, expect, it } from 'vitest';
import { addProduct, Agent, connect, openRecord, setUp as setUpAgent } from './support/mcp.ts';

interface Item {
  readonly id: string;
  readonly noticeDays?: readonly number[];
  readonly covers?: string;
  readonly contact?: string;
}
interface Detail {
  readonly id: string;
  readonly shop?: string;
  readonly orderNumber?: string;
  readonly warranties: readonly Item[];
  readonly deadlines?: readonly Item[];
  readonly relatedContracts?: readonly Item[];
  readonly relatedSupplies?: readonly Item[];
  readonly relatedComplete?: boolean;
}
interface Written {
  readonly added?: boolean;
  readonly updated?: boolean;
  readonly message?: string;
  readonly product: Detail;
}

async function setUp() {
  const made = await setUpAgent();
  const { server, browser, account, library, agent } = made;
  const remover = new Agent(server, (await connect(browser, account, { canDelete: true })).text);
  const add = (fields: object) => addProduct(library, account, fields);
  const update = (input: object, by = agent) => by.read<Written>('update_product', input);
  return { account, agent, remover, add, update };
}
const DETAILS = { shop: 'ほしぞら電器', orderNumber: 'AB-7' };
const TERMS = { covers: '部品と出張費', contact: 'https://example.com/help' };
const DEADLINE = { name: '点検', action: 'renew', dueOn: '2027-06-01' };

describe('購入先と保証の条件', () => {
  it('登録して読め、探せ、印が付く。製品と車のほかには入れられない', async () => {
    const { account, agent } = await setUp();
    const { product } = await agent.read<Written>('add_product', {
      ...{ name: '架空の加湿器', ...DETAILS },
      warranties: [{ type: 'maker', months: 12, ...TERMS }],
    });
    expect(product).toMatchObject({ ...DETAILS, warranties: [TERMS] });
    const record = await openRecord(account, product.id);
    expect(record).toMatchObject({ ...DETAILS, warranties: [TERMS] });
    expect(record.agent?.unchecked).toEqual(expect.arrayContaining(['shop', 'orderNumber']));
    for (const query of ['ほしぞら', 'ab7', '出張費', 'example.com/help']) {
      const { products } = await agent.read('find_products', { query });
      expect([query, products.map(({ id }) => id)]).toEqual([query, [product.id]]);
    }
    for (const kind of ['home', 'contract', 'supply']) {
      const { isError, text } = await agent.result('add_product', { kind, name: 'x', shop: '店' });
      expect([isError, text]).toEqual([true, expect.stringContaining('shop は product・car')]);
    }
  });

  it('空にするには「削除」の許可が要る。買った記録の店とは別', async () => {
    const { account, agent, remover, add, update } = await setUp();
    const warranty = { id: crypto.randomUUID(), type: 'maker', months: 12, ...TERMS };
    const id = await add({ ...DETAILS, warranties: [warranty] });
    const empties = [
      { shop: null },
      { orderNumber: null },
      { warranties: [{ id: warranty.id, covers: null }] },
      { warranties: [{ id: warranty.id, contact: null }] },
    ];
    let version = 1;
    for (const empty of empties) {
      const refused = await agent.result('update_product', { id, version, ...empty });
      expect([refused.isError, refused.text]).toEqual([true, expect.stringContaining('「削除」')]);
      expect((await update({ id, version, ...empty }, remover)).updated).toBe(true);
      version += 1;
    }
    const record = await openRecord(account, id);
    expect([record.shop, record.orderNumber]).toEqual([undefined, undefined]);
    expect(record.warranties).toEqual([{ id: warranty.id, type: 'maker', months: 12 }]);
  });
});

describe('知らせる日', () => {
  it('決めていなければ決まりから出した日を返し、送り返しても変えない', async () => {
    const { add, agent, update, account } = await setUp();
    const warranty = { id: crypto.randomUUID(), type: 'maker', months: 12 };
    const deadline = { id: crypto.randomUUID(), ...DEADLINE, name: '車検' };
    const id = await add({
      ...{ kind: 'car', purchasedOn: '2026-12-01' },
      ...{ warranties: [warranty], deadlines: [deadline] },
    });
    const read = await agent.read<Detail>('get_product', { id });
    expect(read.deadlines?.[0]?.noticeDays).toEqual([180, 90, 30, 7]);
    expect(read.warranties[0]?.noticeDays).toEqual([90, 30, 7]);
    const same = await update({
      ...{ id, version: 1 },
      deadlines: [{ id: deadline.id, noticeDays: [7, 30, 90, 180] }],
      warranties: [{ id: warranty.id, noticeDays: [90, 30, 7] }],
    });
    expect(same.updated).toBe(false);
    const changed = await update({
      ...{ id, version: 1 },
      deadlines: [{ id: deadline.id, noticeDays: [7, 30] }],
      warranties: [{ id: warranty.id, noticeDays: [] }],
    });
    expect(changed.product.deadlines?.[0]?.noticeDays).toEqual([30, 7]);
    expect(changed.product.warranties[0]?.noticeDays).toEqual([]);
    const record = await openRecord(account, id);
    expect(record.deadlines).toEqual([{ ...deadline, notice: [30, 7] }]);
    expect(record.warranties).toEqual([{ ...warranty, notice: [] }]);
    expect(record.agent?.unchecked).toEqual(
      expect.arrayContaining([`deadline:${deadline.id}`, `warranty:${warranty.id}`]),
    );
    // 渡さなければ、決めた日のまま
    const kept = await update({
      ...{ id, version: 2 },
      deadlines: [{ id: deadline.id, dueOn: '2027-07-01' }],
    });
    expect(kept.product.deadlines?.[0]?.noticeDays).toEqual([30, 7]);
  });

  it('名前を替えて決まりの日が変わっても、渡した日になる', async () => {
    const { add, update } = await setUp();
    const deadline = { id: crypto.randomUUID(), ...DEADLINE };
    const id = await add({ kind: 'car', deadlines: [deadline] });
    const input = { id: deadline.id, name: '車検', noticeDays: [90, 30, 7] };
    const { product } = await update({ id, version: 1, deadlines: [input] });
    expect(product.deadlines?.[0]?.noticeDays).toEqual([90, 30, 7]);
  });

  it('足すときに決められ、送り直しても増えない', async () => {
    const { add, update, agent } = await setUp();
    const added = await agent.read<Written>('add_product', {
      ...{ kind: 'contract', name: '架空の回線' },
      deadlines: [
        { name: '更新', action: 'auto', dueOn: '2027-05-01', months: 12, noticeDays: [30] },
      ],
    });
    expect(added.product.deadlines?.[0]?.noticeDays).toEqual([30]);
    const id = await add({});
    const input = {
      deadlines: [{ ...DEADLINE, noticeDays: [30] }],
      warranties: [{ type: 'maker', months: 12, noticeDays: [30] }],
    };
    expect((await update({ id, version: 1, ...input })).updated).toBe(true);
    const again = await update({ id, version: 1, ...input });
    expect(again.updated).toBe(false);
    expect([again.product.deadlines?.length, again.product.warranties.length]).toEqual([1, 1]);
  });

  it.each([[[30, 30]], [[14]], [[0]], ['30'], [null]])(
    '選べない日は断る: %j',
    async (noticeDays) => {
      const { agent } = await setUp();
      const { isError, text } = await agent.result('add_product', {
        ...{ name: 'x', deadlines: [{ ...DEADLINE, noticeDays }] },
      });
      expect([isError, text]).toEqual([
        true,
        expect.stringContaining('noticeDays は 365・180・90・30・7・1 だけ'),
      ]);
    },
  );
});

it('消耗品に対象を付けられ、対象から契約と分けて見え、kind で分けて探せる', async () => {
  const { account, agent, add } = await setUp();
  const washer = await add({ name: '架空の洗濯機' });
  const contract = await add({
    kind: 'contract',
    name: '架空の延長保証',
    targets: [{ id: washer }],
  });
  const { product } = await agent.read<Written>('add_product', {
    ...{ kind: 'supply', name: '架空の洗剤', targetIds: [washer] },
  });
  expect((await openRecord(account, product.id)).targets).toEqual([{ id: washer }]);
  const found = await agent.read<Detail>('get_product', { id: washer });
  expect(found.relatedContracts?.map(({ id }) => id)).toEqual([contract]);
  expect(found.relatedSupplies?.map(({ id }) => id)).toEqual([product.id]);
  expect(found.relatedComplete).toBe(true);
  const idsOf = async (input: object) =>
    (await agent.read('find_products', { targetId: washer, ...input })).products.map(
      ({ id }) => id,
    );
  expect(await idsOf({})).toEqual([contract, product.id]);
  expect(await idsOf({ kind: 'supply' })).toEqual([product.id]);
});
