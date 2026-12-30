// エージェントが、ドルの支払いを、通貨を言わずに直したり、入れられない所に入れたりしようとする
// (docs/usd-contracts.md)。中身は架空のもの。テストの今日は 2026-12-26
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { addProduct, Agent, connect, openRecord, setUp as setUpAgent } from './support/mcp.ts';

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

const uuid = (number: number) => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
const [D1, P1, H1, H2] = [1, 11, 21, 22].map(uuid) as [...[string, string, string, string]];
const usd = { currency: 'usd' };
const dollar = (id: string, on: string, amount = 20) => ({
  ...{ id, on, paymentId: P1, amount, currency: 'usd', every: 1 },
});
const yen = (id: string, on: string, amount = 3000) => ({
  ...{ id, on, paymentId: P1, amount, every: 1 },
});
const contract = (history: readonly object[], part: object = {}) => ({
  ...{ format: 4, kind: 'contract', name: 'ほしぞら文書', warranties: [], documents: [] },
  deadlines: [{ id: D1, name: '契約', action: 'renew', dueOn: '2027-01-31', months: 12 }],
  payments: [{ id: P1, name: '月額', deadlineId: D1 }],
  ...{ history, ...part },
});
const loan = { balance: 1000, on: '2026-12-01', ratePercent: 1 };

async function setUp() {
  const made = await setUpAgent();
  const { server, browser, account, library } = made;
  const agent = new Agent(server, (await connect(browser, account, { canDelete: true })).text);
  const register = (fields: object) => addProduct(library, account, fields);
  const record = (id: string) => openRecord(account, id);
  /** 断られて、記録が 1 つも変わらない */
  const refused = async (id: string, input: object) => {
    const before = await record(id);
    const { isError, text } = await agent.result('update_product', { id, version: 1, ...input });
    expect([input, isError]).toEqual([input, true]);
    expect([input, await record(id)]).toEqual([input, before]);
    return text;
  };
  return { agent, register, record, refused };
}

describe('通貨を言わずに、ドルの額を直す抜け道', () => {
  it('同じ数の送り直しや、1 回の呼び出しでの組み合わせでも、何も書かない', async () => {
    const { register, refused } = await setUp();
    const id = await register(contract([dollar(H1, '2026-01-31')]));
    const same = { name: '月額', amount: 20, every: 1, deadlineId: D1 };
    for (const input of [
      { payments: [{ id: P1, amount: 20 }] },
      { payments: [{ id: P1, amount: 20, every: 12 }] },
      { payments: [{ id: P1, amount: 21, startsOn: '2025-01-01' }] },
      { payments: [{ id: P1, amount: 21, startsOn: '2027-06-01' }] },
      { payments: [same] },
      { history: [{ id: H1, amount: 20 }] },
      { history: [{ id: H1, amount: 20, on: '2026-02-01' }] },
      { renew: { deadlineId: D1, dueOn: '2028-01-31', amount: 20 } },
      // 前の手順で、通貨を言った直し方をしてから、言わずに直す
      {
        payments: [{ id: P1, amount: 25, ...usd }],
        renew: { deadlineId: D1, dueOn: '2028-01-31', amount: 25 },
      },
      {
        payments: [
          { id: P1, amount: 25, ...usd },
          { id: P1, amount: 2600 },
        ],
      },
      {
        history: [
          { id: H1, amount: 3000, currency: 'jpy' },
          { id: H1, amount: 9, ...usd },
          { id: H1, amount: 9 },
        ],
      },
      { name: '別の名前', payments: [{ id: P1, amount: 2600 }] },
    ]) {
      await refused(id, input);
    }
  });

  it('先の日の金額がドルでも、その時期の額は、通貨なしでは直せない', async () => {
    const { register, refused } = await setUp();
    const id = await register(contract([yen(H1, '2026-01-31'), dollar(H2, '2027-03-01', 30)]));
    await refused(id, { payments: [{ id: P1, amount: 31, startsOn: '2027-03-01' }] });
    await refused(id, { payments: [{ id: P1, amount: 31, startsOn: '2027-05-01' }] });
    await refused(id, { history: [{ id: H2, amount: 31 }] });
  });

  it('更新の送り直しは 2 重にならず、通貨のない同じ数は断る', async () => {
    const { agent, register, record } = await setUp();
    const id = await register(contract([dollar(H1, '2026-01-31')]));
    const renew = { deadlineId: D1, dueOn: '2028-01-31', amount: 22, ...usd };
    await agent.read('update_product', { id, version: 1, renew });
    const saved = await record(id);
    expect(saved.history).toHaveLength(2);
    const again = await agent.result('update_product', { id, version: 2, renew });
    expect(again.isError).toBeFalsy();
    expect((await record(id)).history).toHaveLength(2);
    const bare = await agent.result('update_product', {
      id,
      version: 2,
      renew: { deadlineId: D1, dueOn: '2028-01-31', amount: 22 },
    });
    expect(bare.isError).toBe(true);
    expect((await record(id)).history).toHaveLength(2);
  });
});

describe('入れられない所のドル', () => {
  it('ローンのある支払いには、どの道からも入れられない', async () => {
    const { register, refused } = await setUp();
    const id = await register(
      contract([yen(H1, '2026-01-31')], {
        format: 1,
        payments: [
          {
            id: P1,
            name: '月額',
            deadlineId: D1,
            loan: { balance: 1000, on: '2026-12-01', rate: 1000 },
          },
        ],
      }),
    );
    for (const input of [
      { payments: [{ id: P1, amount: 20, ...usd }] },
      { history: [{ id: H1, amount: 20, ...usd }] },
      { payments: [{ name: '2 本目', amount: 20, every: 1, loan, ...usd }] },
    ]) {
      expect(await refused(id, input)).toContain('ローンの計算は円だけ');
    }
  });

  it('昔ドルだった支払いと、同じ呼び出しで足すドルにも、ローンは付けられない', async () => {
    const { register, refused } = await setUp();
    const id = await register(contract([dollar(H1, '2025-01-31'), yen(H2, '2026-01-31')]));
    await refused(id, { payments: [{ id: P1, loan }] });
    await refused(id, { payments: [{ id: P1, loan, amount: 3000 }] });
    const plain = await register(
      contract([yen(H1, '2026-01-31')], { format: 1, name: '円の契約' }),
    );
    await refused(plain, { payments: [{ id: P1, loan, amount: 20, ...usd }] });
    await refused(plain, {
      payments: [{ id: P1, loan }],
      history: [{ id: H1, amount: 20, ...usd }],
    });
  });

  it('契約でないものは、支払いを足しても、直しても、更新でも、ドルにできない', async () => {
    const { register, refused } = await setUp();
    for (const kind of ['car', 'home']) {
      const id = await register(
        contract([yen(H1, '2026-01-31')], { format: 1, kind, name: `架空の${kind}` }),
      );
      for (const input of [
        { payments: [{ id: P1, amount: 20, ...usd }] },
        { payments: [{ name: '別', amount: 20, every: 1, ...usd }] },
        { history: [{ id: H1, amount: 20, ...usd }] },
        { renew: { deadlineId: D1, dueOn: '2028-01-31', amount: 20, ...usd } },
      ]) {
        await refused(id, input);
      }
    }
  });

  it('壊れた引数は断り、何も書かない', async () => {
    const { agent, register, refused } = await setUp();
    const id = await register(contract([dollar(H1, '2026-01-31')]));
    for (const part of [
      { currency: 'usd' },
      { amount: 20, currency: 'USD' },
      { amount: 20, currency: null },
      { amount: '20', currency: 'usd' },
      { amount: -0.01, currency: 'usd' },
      { amount: 999_999_999.01, currency: 'usd' },
      { amount: 1e-7, currency: 'usd' },
      { amount: 20.5, currency: 'jpy' },
    ]) {
      await refused(id, { payments: [{ id: P1, ...part }] });
      await refused(id, { history: [{ id: H1, ...part }] });
      await refused(id, { renew: { deadlineId: D1, dueOn: '2028-01-31', ...part } });
      const added = await agent.result('add_product', {
        ...{ kind: 'contract', name: 'あおぞら動画' },
        payments: [{ name: '月額', every: 1, amount: 1, ...part }],
      });
      // currency だけのものは、amount が 1 になるので、通る
      if (Object.keys(part).join() !== 'currency')
        expect([part, added.isError]).toEqual([part, true]);
    }
  });
});
