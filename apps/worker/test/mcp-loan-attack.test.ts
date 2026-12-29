// エージェントの道具の、ローンを壊しにいくテスト。名前は架空のもの。テストの今日は 2026-12-26
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { addProduct, Agent, connect, openRecord, setUp as setUpAgent } from './support/mcp.ts';

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

const TODAY = '2026-12-26';
const uuid = (number: number) => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
const [P1, H1] = [uuid(11), uuid(21)];
const LOAN = { balance: 10_000_000, on: TODAY, ratePercent: 1 };
const HOME = {
  kind: 'home',
  name: '架空の家',
  payments: [{ id: P1, name: '住宅ローン' }],
  history: [{ id: H1, on: '2020-01-27', paymentId: P1, amount: 28_228, every: 1 }],
};
const stored = (balance: number, on: string, rate: number) => ({
  ...HOME,
  payments: [{ id: P1, name: '住宅ローン', loan: { balance, on, rate } }],
});

interface Written {
  readonly updated: boolean;
  readonly product: { readonly id: string; readonly version: number };
}

async function setUp() {
  const made = await setUpAgent();
  const { server, browser, account, library } = made;
  const remover = new Agent(server, (await connect(browser, account, { canDelete: true })).text);
  return {
    ...{ editor: made.agent, remover },
    register: (fields: object) => addProduct(library, account, fields),
    record: (id: string) => openRecord(account, id),
  };
}

describe('ローンの道具', () => {
  it('人と消耗品には入れられない。渡した値は、エラーに出さない', async () => {
    const { editor, remover, register, record } = await setUp();
    const supply = await register({ kind: 'supply', name: '架空の洗剤' });
    const person = await register({ kind: 'person', name: '架空の人' });
    const payment = { name: 'ひみつの支払い', amount: 7_777_777, every: 1, loan: LOAN };
    for (const agent of [editor, remover]) {
      for (const id of [supply, person]) {
        const { text, isError } = await agent.result('update_product', {
          ...{ id, version: 1, payments: [payment] },
        });
        expect([id, isError]).toEqual([id, true]);
        expect(text).not.toMatch(/ひみつ|7777777|10000000/);
      }
    }
    for (const kind of ['supply', 'person']) {
      const { isError, text } = await editor.result('add_product', {
        ...{ kind, name: '架空', payments: [payment] },
      });
      expect([kind, isError]).toEqual([kind, true]);
      expect(text).not.toMatch(/ひみつ|7777777|10000000/);
    }
    expect((await record(supply)).payments).toBeUndefined();
  });

  it('決まりに合わない値は、直すときも断り、値を出さず、何も書かない', async () => {
    const { editor, remover, register, record } = await setUp();
    const id = await register(HOME);
    const loans: unknown[] = [
      { ...LOAN, balance: -7_654_321 },
      { ...LOAN, balance: 7_654_321.5 },
      { ...LOAN, balance: 1e300 },
      { ...LOAN, balance: '7654321' },
      { ...LOAN, on: '2026-12-27' },
      { ...LOAN, on: '1899-12-31' },
      { ...LOAN, ratePercent: 1e300 },
      { ...LOAN, ratePercent: 7.65432 },
      { ...LOAN, ratePercent: -0.001 },
      { ...LOAN, himitsu7654321: 1 },
      { balance: 7_654_321 },
      {},
      [],
      7_654_321,
    ];
    for (const loan of loans) {
      for (const agent of [editor, remover]) {
        const { text, isError } = await agent.result('update_product', {
          ...{ id, version: 1, payments: [{ id: P1, loan }] },
        });
        expect([loan, isError]).toEqual([loan, true]);
        expect(text).not.toMatch(/7654321|7\.65432|himitsu|Invalid/);
      }
    }
    expect(await record(id)).toMatchObject({ editedAt: 0, payments: HOME.payments });
  });

  it('足す支払いに null は渡せない。空にするのは、同じ呼び出しのほかの直しごと断る', async () => {
    const { editor, register, record } = await setUp();
    const id = await register(stored(5, TODAY, 0));
    const added = { name: '別', amount: 1, every: 1, loan: null };
    expect(
      await editor.result('update_product', { id, version: 1, payments: [added] }),
    ).toMatchObject({ isError: true });
    const mixed = { name: '新しい名前', payments: [{ id: P1, loan: null }] };
    expect(await editor.result('update_product', { id, version: 1, ...mixed })).toMatchObject({
      isError: true,
    });
    expect(await record(id)).toMatchObject({ name: '架空の家', editedAt: 0 });
  });

  it('同じ直しと、ローン付きの支払いの追加は、送り直しても変わらない。残高が違えば、同じ名前では足せない', async () => {
    const { editor, register, record } = await setUp();
    const id = await register(HOME);
    const update = { payments: [{ id: P1, loan: LOAN }] };
    const first = await editor.read<Written>('update_product', { id, version: 1, ...update });
    const { version } = first.product;
    expect((await editor.read<Written>('update_product', { id, version, ...update })).updated).toBe(
      false,
    );
    const payment = { name: '車のローン', amount: 30_000, every: 1, loan: LOAN };
    const add = { payments: [payment] };
    const second = await editor.read<Written>('update_product', { id, version, ...add });
    const again = await editor.read<Written>('update_product', {
      ...{ id, version: second.product.version, ...add },
    });
    expect([second.updated, again.updated]).toEqual([true, false]);
    expect((await record(id)).payments).toHaveLength(2);
    const other = { payments: [{ ...payment, loan: { ...LOAN, balance: 1 } }] };
    const refused = await editor.result('update_product', {
      ...{ id, version: second.product.version, ...other },
    });
    expect([refused.isError, refused.text]).toEqual([
      true,
      expect.stringContaining('同じ名前の支払いが、もうあります'),
    ]);
    expect((await record(id)).payments).toHaveLength(2);
  });

  it('前から入っている先の日は、そのままなら直せる。別の先の日は断る', async () => {
    const { editor, register, record } = await setUp();
    const id = await register(stored(5, '2027-01-01', 0));
    const at = (on: string) => ({ payments: [{ id: P1, loan: { ...LOAN, on } }] });
    expect(
      await editor.result('update_product', { id, version: 1, ...at('2027-01-02') }),
    ).toMatchObject({ isError: true });
    await editor.read('update_product', { id, version: 1, ...at('2027-01-01') });
    expect((await record(id)).payments?.[0]?.loan).toEqual({
      ...{ balance: 10_000_000, on: '2027-01-01', rate: 1000 },
    });
  });

  it('壊れた値の入った記録も読めて、計算できないと返す。支払いが 10 個でも返る', async () => {
    const { editor, register } = await setUp();
    const payments = Array.from({ length: 10 }, (_, index) => ({
      id: uuid(100 + index),
      name: `架空のローン ${String(index)}`,
      loan:
        index % 2 === 0
          ? { balance: 1e300, on: '1900-01-01', rate: -1.5 }
          : { balance: 999_999_999, on: '1900-01-01', rate: 0 },
    }));
    const history = payments.flatMap(({ id: paymentId }, number) =>
      Array.from({ length: 6 }, (_, index) => ({
        id: uuid(1000 + number * 10 + index),
        on: `190${String(index)}-01-31`,
        ...{ paymentId, amount: 1, every: 1 },
      })),
    );
    const id = await register({ kind: 'home', name: '架空の家', payments, history });
    const read = await editor.read<{
      product?: unknown;
      payments: { loan: { estimate: unknown } }[];
    }>('get_product', { id });
    expect(read.payments.map(({ loan }) => loan.estimate)).toEqual(
      payments.map((_, index) => ({
        status: 'unknown',
        problem: index % 2 === 0 ? 'broken' : 'too-many-rounds',
      })),
    );
  });
});
