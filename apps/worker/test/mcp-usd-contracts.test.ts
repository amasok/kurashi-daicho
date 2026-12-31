// 契約のドルの支払いを、エージェントの道具で読み書きする (docs/usd-contracts.md)。中身は架空のもの。
// テストの今日は 2026-12-26
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { addProduct, Agent, connect, openRecord, setUp as setUpAgent } from './support/mcp.ts';

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

const uuid = (number: number) => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
const [D1, P1, P2, H1, H2] = [1, 11, 12, 21, 22].map(uuid) as [
  ...[string, string, string, string, string],
];
/** ドルの月額と、円の年額 */
const MIXED = {
  ...{ format: 4, kind: 'contract', name: 'ほしぞら文書', warranties: [], documents: [] },
  deadlines: [{ id: D1, name: '契約', action: 'renew', dueOn: '2027-01-31', months: 12 }],
  payments: [
    { id: P1, name: '月額', deadlineId: D1 },
    { id: P2, name: '追加の席' },
  ],
  history: [
    { id: H1, on: '2026-01-31', paymentId: P1, amount: 20, currency: 'usd', every: 1 },
    { id: H2, on: '2026-02-01', paymentId: P2, amount: 9000, every: 12 },
  ],
};
const usd = { currency: 'usd' };

interface Written {
  readonly product: { readonly id: string; readonly version: number };
}
async function setUp() {
  const made = await setUpAgent();
  const { server, browser, account, library, agent } = made;
  const remover = new Agent(server, (await connect(browser, account, { canDelete: true })).text);
  return {
    ...{ agent, remover },
    register: (fields: object) => addProduct(library, account, fields),
    record: (id: string) => openRecord(account, id),
    edit: (id: string, version: number, input: object) =>
      agent.read<Written>('update_product', { id, version, ...input }),
    refuse: async (id: string, version: number, input: object) => {
      const { isError, text } = await agent.result('update_product', { id, version, ...input });
      expect(isError).toBe(true);
      return text;
    },
  };
}

describe('読む', () => {
  it('どの額にも通貨を付け、ドルはドルのまま返す', async () => {
    const { agent, register } = await setUp();
    const id = await register(MIXED);
    const { products } = await agent.read<{ products: object[] }>('find_products', {});
    expect(products).toMatchObject([
      {
        payments: [
          { name: '月額', amount: 20, currency: 'usd', every: 1 },
          { name: '追加の席', amount: 9000, currency: 'jpy', every: 12 },
        ],
      },
    ]);
    expect(products[0]).not.toHaveProperty('amountsUnknown');
    expect(await agent.read('get_product', { id })).toMatchObject({
      payments: [
        { amount: 20, currency: 'usd' },
        { amount: 9000, currency: 'jpy' },
      ],
      history: [
        { id: H2, amount: 9000, currency: 'jpy' },
        { id: H1, amount: 20, currency: 'usd' },
      ],
    });
  });
});

describe('足す', () => {
  const add = (payment: object, part: object = {}) => ({
    ...{
      kind: 'contract',
      name: 'あおぞら動画',
      payments: [{ name: '月額', every: 1, ...payment }],
    },
    ...part,
  });

  it('ドルの契約を足すと format が 4 になり、円だけなら 1 のまま、通貨も入れない', async () => {
    const { agent, record } = await setUp();
    const made = await agent.read<Written>('add_product', add({ amount: 12.99, ...usd }));
    expect(await record(made.product.id)).toMatchObject({
      format: 4,
      history: [{ amount: 12.99, currency: 'usd', every: 1 }],
    });
    const yen = await agent.read<Written>(
      'add_product',
      add({ amount: 980, currency: 'jpy' }, { name: 'ゆうやけ音楽' }),
    );
    const saved = await record(yen.product.id);
    expect(saved).toMatchObject({ format: 1, history: [{ amount: 980 }] });
    expect(JSON.stringify(saved)).not.toContain('currency');
  });

  it('契約でないもの・ローン・通貨のない小数・3 桁の小数は断る', async () => {
    const { agent } = await setUp();
    const loan = { balance: 1000, on: '2026-12-01', ratePercent: 1 };
    for (const [input, expected] of [
      [add({ amount: 20, ...usd }, { kind: 'car' }), '契約 (kind が contract) だけ'],
      [add({ amount: 20, ...usd, loan }), 'ローンの計算は円だけ'],
      [add({ amount: 12.99 }), 'currency に usd を付けます'],
      [add({ amount: 12.999, ...usd }), '小数 2 桁まで'],
      [add({ amount: 20, currency: 'eur' }), 'currency は jpy・usd'],
    ] as const) {
      const { isError, text } = await agent.result('add_product', input);
      expect([input, isError, text]).toEqual([input, true, expect.stringContaining(expected)]);
    }
  });
});

describe('直す', () => {
  it('ドルの支払いの額を、通貨を付けずに渡したら断り、付ければドルで記録する', async () => {
    const { register, record, edit, refuse } = await setUp();
    const id = await register(MIXED);
    for (const input of [
      { payments: [{ id: P1, amount: 3500 }] },
      { history: [{ id: H1, amount: 3500 }] },
      { renew: { deadlineId: D1, dueOn: '2028-01-31', amount: 3500 } },
    ]) {
      expect(await refuse(id, 1, input)).toContain('wrong-currency');
    }
    const { product } = await edit(id, 1, { payments: [{ id: P1, amount: 22.5, ...usd }] });
    expect(product).toMatchObject({ payments: [{ amount: 22.5, currency: 'usd' }, {}] });
    // 額を渡さなければ、通貨は前のまま
    await edit(id, product.version, { payments: [{ id: P1, every: 12, name: '年額' }] });
    const { history } = await record(id);
    expect(history?.slice(2)).toMatchObject([
      { amount: 22.5, currency: 'usd', every: 1 },
      { amount: 22.5, currency: 'usd', every: 12 },
    ]);
  });

  it('通貨を言えば替えられる。ドルがなくなれば format を戻す', async () => {
    const { register, record, edit } = await setUp();
    const id = await register(MIXED);
    await edit(id, 1, { history: [{ id: H1, amount: 3000, currency: 'jpy' }] });
    const yen = await record(id);
    expect(yen).toMatchObject({ format: 1, history: [{ amount: 3000 }, { amount: 9000 }] });
    // 前の内容 (`agent` の中) は、ドルのまま
    expect(JSON.stringify(yen.history)).not.toContain('currency');
    await edit(id, 2, { payments: [{ id: P2, amount: 60, ...usd }] });
    expect(await record(id)).toMatchObject({
      format: 4,
      history: [{}, { amount: 9000 }, { amount: 60, currency: 'usd', every: 12 }],
    });
  });

  it('同じ額でも通貨が違えば、送り直しとみなさない。同じものなら 2 重にしない', async () => {
    const { register, record, edit, refuse } = await setUp();
    const id = await register(MIXED);
    const same = { name: '月額', amount: 20, every: 1, deadlineId: D1 };
    expect(await refuse(id, 1, { payments: [same] })).toContain('同じ名前の支払い');
    await edit(id, 1, { payments: [{ ...same, ...usd }] });
    expect((await record(id)).history).toHaveLength(2);
  });

  it('更新は、支払いの通貨で記録する。違う通貨と、ローンのある支払いのドルは断る', async () => {
    const { register, record, edit, refuse } = await setUp();
    const id = await register(MIXED);
    const renew = { deadlineId: D1, dueOn: '2028-01-31' };
    expect(await refuse(id, 1, { renew: { ...renew, amount: 1, currency: 'jpy' } })).toContain(
      'renew の amount の通貨',
    );
    const loan = { balance: 1000, on: '2026-12-01', ratePercent: 1 };
    expect(await refuse(id, 1, { payments: [{ id: P1, loan }] })).toContain('ローンの計算は円だけ');
    await edit(id, 1, { renew });
    expect(await record(id)).toMatchObject({
      history: [{}, {}, { amount: 20, currency: 'usd', every: 1, paymentId: P1 }],
    });
  });

  it('続く支払いでない金額は、円だけ。契約でないものにも、ドルを入れない', async () => {
    const { register, refuse } = await setUp();
    const once = { id: H1, on: '2026-01-31', deadlineId: D1, previousDueOn: '2026-01-31' };
    const id = await register({ ...MIXED, format: 1, history: [{ ...once, amount: 100 }] });
    expect(await refuse(id, 1, { history: [{ id: H1, amount: 1, ...usd }] })).toContain(
      'history の amount は',
    );
    const car = await register({
      ...{ ...MIXED, format: 1, kind: 'car', name: '架空の車' },
      history: [{ ...MIXED.history[1] }],
    });
    expect(await refuse(car, 1, { payments: [{ id: P2, amount: 1, ...usd }] })).toContain(
      '契約 (kind が contract) だけ',
    );
  });

  /** はじめは円だけの、更新と一緒に払う年額 */
  const YEN = {
    ...{ ...MIXED, format: 1, payments: [MIXED.payments[0]] },
    history: [{ id: H1, on: '2026-01-31', paymentId: P1, amount: 3000, every: 12 }],
  };
  const renew = { deadlineId: D1, dueOn: '2028-01-31' };

  it('円だけの記録をドルに替えるのと同じ 1 回で更新しても、払った額が落ちない', async () => {
    const paid = { paymentId: P1, amount: 20, currency: 'usd', every: 12, deadlineId: D1 };
    const { register, record, edit } = await setUp();
    for (const change of [
      { payments: [{ id: P1, amount: 20, ...usd }] },
      { history: [{ id: H1, amount: 20, ...usd }] },
    ]) {
      for (const given of [renew, { ...renew, amount: 20, ...usd }]) {
        const id = await register(YEN);
        await edit(id, 1, { ...change, renew: given });
        const { format, history } = await record(id);
        expect([format, history?.at(-1)]).toEqual([4, expect.objectContaining(paid)]);
      }
    }
  });

  it('同じ 1 回で記録をドルに直しても、支払いの額は通貨なしでは断り、間隔だけなら通る', async () => {
    const { register, record, edit, refuse } = await setUp();
    const id = await register({ ...YEN, payments: MIXED.payments });
    const history = [{ id: H1, amount: 20, ...usd }];
    expect(await refuse(id, 1, { history, payments: [{ id: P1, amount: 25 }] })).toContain(
      'wrong-currency',
    );
    await edit(id, 1, { history, payments: [{ id: P1, every: 1 }] });
    expect((await record(id)).history).toMatchObject([
      { amount: 20, currency: 'usd', every: 12 },
      { amount: 20, currency: 'usd', every: 1 },
    ]);
  });

  it('いまドルなら、円だったころの日からの額も、通貨なしでは断る。円と言えば入る', async () => {
    const { register, record, edit, refuse } = await setUp();
    const dollar = { id: H2, on: '2026-10-01', paymentId: P1, amount: 20, ...usd, every: 12 };
    const id = await register({ ...YEN, format: 4, history: [...YEN.history, dollar] });
    const change = { id: P1, amount: 2500, startsOn: '2026-06-01' };
    expect(await refuse(id, 1, { payments: [change] })).toContain('wrong-currency');
    await edit(id, 1, { payments: [{ ...change, currency: 'jpy' }] });
    expect((await record(id)).history?.at(-1)).toMatchObject({ on: '2026-06-01', amount: 2500 });
  });

  it('前の重なりでドルとローンの両方があっても、ほかの支払いには重ねられない', async () => {
    const { register, edit, refuse } = await setUp();
    const loan = { balance: 1000, on: '2026-12-01', rate: 1000 };
    const id = await register({
      ...MIXED,
      payments: [{ ...MIXED.payments[0], loan }, MIXED.payments[1]],
      history: [MIXED.history[0], { ...MIXED.history[1], ...usd }],
    });
    const added = { balance: 1000, on: '2026-12-01', ratePercent: 1 };
    expect(await refuse(id, 1, { payments: [{ id: P2, loan: added }] })).toContain(
      'ローンの計算は円だけ',
    );
    await edit(id, 1, { payments: [{ id: P1, name: '基本' }] });
  });
});
