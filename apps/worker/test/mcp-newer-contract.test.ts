// 新しい版が書いた契約の額を、エージェントに円として渡さないこと (docs/stage-6.md の「お金」)。中身は架空のもの
import { expect, it } from 'vitest';
import { addProduct, Agent, connect, setUp } from './support/mcp.ts';

const PAY = '00000000-0000-4000-8000-000000000001';
const DUE = '00000000-0000-4000-8000-000000000002';
const CONTRACT = {
  ...{ kind: 'contract', name: '架空の動画', note: '家族で使う' },
  deadlines: [{ id: DUE, name: '更新', action: 'renew', dueOn: '2099-01-10', months: 12 }],
  payments: [
    { id: PAY, name: '月額', loan: { balance: 777_001, on: '2026-01-01', rate: 1000 } },
    { id: '00000000-0000-4000-8000-000000000003', name: '追加分' },
  ],
  history: [
    {
      id: '00000000-0000-4000-8000-000000000004',
      on: '2026-01-01',
      paymentId: PAY,
      amount: 777_002,
      every: 1,
    },
    {
      id: '00000000-0000-4000-8000-000000000005',
      on: '2026-02-01',
      deadlineId: DUE,
      amount: 777_003,
      note: '値上げ',
    },
  ],
};

async function read(format: number, fields: object = {}) {
  const { server, browser, account, library } = await setUp();
  const agent = new Agent(server, (await connect(browser, account)).text);
  const id = await addProduct(library, account, { ...CONTRACT, format, ...fields });
  const found = await agent.result('find_products', {});
  const got = await agent.result('get_product', { id });
  expect([found.isError, got.isError, got.isError && got.text]).toEqual([false, false, false]);
  return { found: found.text, got: got.text };
}

it('額もローンも返さず、分からないと伝える。名前・期限・メモと、記録の日付は返す', async () => {
  const { found, got } = await read(3);
  for (const text of [found, got]) {
    expect(text).not.toMatch(/77700[123]|"amount"|"every"|"loan"/);
    expect(text).toContain('"amountsUnknown":true');
    expect(text).toContain('架空の動画');
    expect(text).toContain('2099-01-10');
  }
  for (const shown of ['家族で使う', '月額', '追加分', '2026-02-01', '値上げ']) {
    expect(got).toContain(shown);
  }
});

it('いまの形の契約は、今までどおり額を返し、印を付けない', async () => {
  const { found, got } = await read(1);
  expect(found).toContain('"amount":777002');
  for (const shown of ['777001', '777002', '777003', '"estimate"']) expect(got).toContain(shown);
  expect(found + got).not.toContain('amountsUnknown');
});

it.each([
  ['解約した', { disposedOn: '2026-03-01' }, true],
  ['支払いを消した', { payments: [] }, true],
  ['額が 1 つもない', { payments: [], history: [] }, false],
])('%s契約は、一覧に印を付けない。詳細は、額を外したときだけ付ける', async (_, fields, marked) => {
  const { found, got } = await read(3, fields);
  expect(found).not.toContain('amountsUnknown');
  expect(got.includes('"amountsUnknown":true')).toBe(marked);
  expect(got).not.toMatch(/77700[123]/);
});
