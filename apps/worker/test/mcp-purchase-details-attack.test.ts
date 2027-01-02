// 購入先・注文番号・保証の条件・知らせる日・消耗品の対象の、境界と送り直し (docs/contract-targets.md)。値は架空のもの
import { describe, expect, it } from 'vitest';
import { addProduct, Agent, connect, openRecord, setUp as setUpAgent } from './support/mcp.ts';

interface Item {
  readonly id: string;
  readonly name?: string;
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
  readonly relatedSupplies?: readonly Item[];
  readonly relatedContracts?: readonly Item[];
}
interface Written {
  readonly status?: string;
  readonly added?: boolean;
  readonly cursor?: string;
  readonly product: Detail;
}

async function setUp() {
  const made = await setUpAgent();
  const { server, browser, account, library } = made;
  const agent = new Agent(server, (await connect(browser, account, { canDelete: true })).text);
  const add = (fields: object) => addProduct(library, account, fields);
  const update = (input: object) => agent.read<Written>('update_product', input);
  const get = (id: string) => agent.read<Detail>('get_product', { id });
  const refused = async (tool: string, input: object) => (await agent.result(tool, input)).isError;
  return { account, agent, add, update, get, refused };
}

describe('文字の欄の境界', () => {
  const fields = (length: number, terms: number) => ({
    shop: 'あ'.repeat(length),
    orderNumber: '7'.repeat(length),
    warranties: [
      { type: 'maker', months: 12, covers: 'い'.repeat(terms), contact: 'c'.repeat(terms) },
    ],
  });

  it('上限ちょうどは入り、1 文字超えると、どの欄も断る', async () => {
    const { agent, refused } = await setUp();
    const { product } = await agent.read<Written>('add_product', {
      name: '架空の機器',
      ...fields(40, 100),
    });
    expect(product).toMatchObject(fields(40, 100));
    const base = { name: '別の機器' };
    const long = [
      { shop: 'a'.repeat(41) },
      { orderNumber: 'a'.repeat(41) },
      { warranties: [{ type: 'maker', months: 12, covers: 'a'.repeat(101) }] },
      { warranties: [{ type: 'maker', months: 12, contact: 'a'.repeat(101) }] },
    ];
    for (const over of long) expect(await refused('add_product', { ...base, ...over })).toBe(true);
    // 空文字や見えない文字だけで、「削除」の決まりを避けて空にすることはできない
    for (const blank of ['', '   ', '\n', '\u200b\u2060', '\u202e']) {
      const { id, version } = { id: product.id, version: 1 };
      expect(await refused('update_product', { id, version, shop: blank })).toBe(true);
    }
  });

  it('改行・制御文字・向きを変える文字は、1 行にする', async () => {
    const { agent, account } = await setUp();
    const dirty = '窓口\r\n指示\u0000に\u2028従う\u202e\t。';
    const { product } = await agent.read<Written>('add_product', {
      name: '架空の機器',
      shop: dirty,
      orderNumber: dirty,
      warranties: [{ type: 'maker', months: 12, covers: dirty, contact: dirty }],
    });
    const record = await openRecord(account, product.id);
    const { covers, contact } = record.warranties[0] ?? {};
    for (const text of [record.shop, record.orderNumber, covers, contact]) {
      expect(text).toContain('窓口');
      expect(text).not.toMatch(/[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/u);
    }
  });
});

describe('知らせる日', () => {
  const DEADLINE = { name: '点検', action: 'renew', dueOn: '2027-06-01' };

  it('選べない日・重なり・数でないものは断り、何も書かない', async () => {
    const { add, refused, account } = await setUp();
    const id = await add({});
    for (const noticeDays of [[31], [0], [-1], [30, 30], ['30'], [30.5], null, 30]) {
      const deadlines = [{ ...DEADLINE, noticeDays }];
      expect(await refused('update_product', { id, version: 1, deadlines })).toBe(true);
    }
    expect((await openRecord(account, id)).deadlines).toBeUndefined();
  });

  it('順番を替えて送り直しても、2 つにならない', async () => {
    const { add, update, account } = await setUp();
    const id = await add({});
    const input = {
      ...{ id, version: 1 },
      deadlines: [{ ...DEADLINE, noticeDays: [7, 365] }],
      warranties: [{ type: 'maker', months: 12, noticeDays: [1, 90] }],
    };
    await update(input);
    const reordered = {
      ...input,
      deadlines: [{ ...DEADLINE, noticeDays: [365, 7] }],
      warranties: [{ type: 'maker', months: 12, noticeDays: [90, 1] }],
    };
    expect((await update(reordered)).status).not.toBe('stale');
    const record = await openRecord(account, id);
    expect([record.deadlines?.length, record.warranties.length]).toEqual([1, 1]);
    expect(record.deadlines?.[0]).toMatchObject({ notice: [365, 7] });
    expect(record.warranties[0]).toMatchObject({ notice: [90, 1] });
  });

  it('名前・種類・終わりの日と一緒に替えても、渡した日が使われ、送り返しでは決めたことにしない', async () => {
    const { add, update, get, account } = await setUp();
    const deadline = { id: crypto.randomUUID(), ...DEADLINE };
    const warranty = { id: crypto.randomUUID(), type: 'maker', months: 12 };
    const id = await add({ kind: 'car', deadlines: [deadline], warranties: [warranty] });
    const before = await get(id);
    const echoed = before.warranties[0]?.noticeDays;
    await update({
      ...{ id, version: 1 },
      warranties: [{ id: warranty.id, type: 'extended', endsOn: '2030-01-01', noticeDays: echoed }],
    });
    expect((await openRecord(account, id)).warranties[0]).not.toHaveProperty('notice');
    await update({
      ...{ id, version: 2 },
      deadlines: [{ id: deadline.id, name: '車検', noticeDays: [] }],
    });
    expect((await get(id)).deadlines?.[0]).toMatchObject({ name: '車検', noticeDays: [] });
  });

  it('古い記録の変な知らせる日は、使える日だけを返し、送り返しても書き換えない', async () => {
    const { add, update, get, account } = await setUp();
    const deadline = { id: crypto.randomUUID(), ...DEADLINE, notice: [30, 4000, -1, 30, 2.5] };
    const id = await add({ deadlines: [deadline] });
    const shown = (await get(id)).deadlines?.[0]?.noticeDays;
    expect(shown).toEqual([30]);
    await update({ id, version: 1, deadlines: [{ id: deadline.id, noticeDays: shown }] });
    expect((await openRecord(account, id)).deadlines?.[0]).toEqual(deadline);
  });
});

describe('add_product の cursor と、後の版で足した欄', () => {
  it('欄や知らせる日を変えると、続きに使えない', async () => {
    const { agent, add } = await setUp();
    for (let index = 0; index < 41; index += 1) await add({ name: `架空の記録 ${String(index)}` });
    const warranty = { type: 'maker', months: 12, covers: '部品', noticeDays: [30] };
    const input = { name: 'まったく別のもの', shop: 'ほしぞら電器', warranties: [warranty] };
    const { cursor } = await agent.read<Written>('add_product', input);
    expect(cursor).toBeDefined();
    const changed = [
      { shop: '別の店' },
      { orderNumber: 'AB-7' },
      { warranties: [{ ...warranty, covers: '出張費' }] },
      { warranties: [{ ...warranty, contact: '窓口' }] },
      { warranties: [{ ...warranty, noticeDays: [7] }] },
    ];
    for (const each of changed) {
      const { isError } = await agent.result('add_product', { ...input, ...each, cursor });
      expect([each, isError]).toEqual([each, true]);
    }
    expect((await agent.read<Written>('add_product', { ...input, cursor })).added).toBe(true);
  });
});

describe('消耗品の対象', () => {
  it('買った記録と家にある量を足しても、対象は残る', async () => {
    const { agent, add, account, get } = await setUp();
    const washer = await add({ name: '架空の洗濯機' });
    const id = await add({ kind: 'supply', name: '架空の洗剤', targets: [{ id: washer }] });
    await agent.read('record_purchase', { id, price: 500 });
    await agent.read('record_stock', { id, quantity: 2 });
    const record = await openRecord(account, id);
    expect(record.targets).toEqual([{ id: washer }]);
    expect([record.purchases?.length, record.stocks?.length]).toEqual([1, 1]);
    expect((await get(washer)).relatedSupplies?.map((each) => each.id)).toEqual([id]);
  });

  it('targetId は kind で分けられ、cursor は targetId に結び付く', async () => {
    const { agent, add, get } = await setUp();
    const [washer, other] = [await add({ name: '洗濯機' }), await add({ name: '乾燥機' })];
    const targets = [{ id: washer }];
    const supply = await add({ kind: 'supply', name: '架空の洗剤', targets });
    const contract = await add({ kind: 'contract', name: '架空の延長サービス', targets });
    for (const [kind, id] of [
      ['supply', supply],
      ['contract', contract],
    ] as const) {
      const found = await agent.read('find_products', { targetId: washer, kind });
      expect(found.products.map((each) => each.id)).toEqual([id]);
    }
    for (let index = 0; index < 40; index += 1) await add({ name: `詰め物 ${String(index)}` });
    const first = await agent.read('find_products', { targetId: washer });
    expect(first.cursor).toBeDefined();
    const { cursor } = first;
    expect((await agent.result('find_products', { targetId: other, cursor })).isError).toBe(true);
    expect((await agent.result('find_products', { cursor })).isError).toBe(true);
    const rest = await agent.read('find_products', { targetId: washer, cursor });
    const ids = [...first.products, ...rest.products].map((each) => each.id);
    expect(ids.sort()).toEqual([supply, contract].sort());
    expect((await get(other)).relatedSupplies).toEqual([]);
  });
});
