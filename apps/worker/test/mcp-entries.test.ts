// エージェントの道具の、種類・期限・支払い・記録・解約・「更新した」 (docs/stage-6.md の 6-6)。
// 名前は架空のもの。テストの今日は 2026-12-26
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AGENT_PAGE } from '../src/contexts/library/application/limits.ts';
import { count } from './support/client.ts';
import { addProduct, Agent, connect, openRecord, setUp as setUpAgent } from './support/mcp.ts';

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

const TODAY = '2026-12-26';
const uuid = (number: number) => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
const [D1, D2, D3, P1, P2, H1, H2, W1] = [1, 2, 3, 11, 12, 21, 22, 31].map(uuid) as [
  ...[string, string, string, string, string, string, string, string],
];
const CAR = {
  kind: 'car',
  name: '架空の車',
  warranties: [{ id: W1, type: 'extended', endsOn: '2027-06-30' }],
  deadlines: [
    { id: D1, name: '車検', action: 'renew', dueOn: '2027-01-31', months: 24, notice: [30], x: 1 },
    { id: D2, name: '駐車場', action: 'auto', dueOn: '2026-01-31', months: 1 },
  ],
  payments: [
    { id: P1, name: '任意保険', deadlineId: D1, x: 1 },
    { id: P2, name: '駐車場代' },
  ],
  history: [
    { id: H1, on: '2026-01-31', paymentId: P1, amount: 48_000, every: 12 },
    { id: H2, on: '2026-02-01', paymentId: P2, amount: 9000, every: 1 },
  ],
};
const CONTRACT = {
  kind: 'contract',
  name: '架空の回線',
  cancellation: { web: true, phone: '0000', fee: 'なし', x: 1 },
};

const LOAN = { balance: 10_000_000, on: TODAY, ratePercent: 1 };

interface Written {
  readonly updated?: boolean;
  readonly added?: boolean;
  readonly product: {
    readonly id: string;
    readonly version: number;
    readonly [key: string]: unknown;
  };
}

/** `editor` は「追加」だけ、`remover` は「追加」と「削除」 */
async function setUp() {
  const made = await setUpAgent();
  const { server, browser, account, library } = made;
  const remover = new Agent(server, (await connect(browser, account, { canDelete: true })).text);
  const change = (agent: Agent, id: string, version: number, input: object) =>
    agent.read<Written>('update_product', { id, version, ...input });
  return {
    ...made,
    ...{ editor: made.agent, remover, change },
    register: (fields: object) => addProduct(library, account, fields),
    record: (id: string) => openRecord(account, id),
  };
}
const stored = async () =>
  JSON.stringify((await env.DB.prepare('SELECT * FROM products ORDER BY id').all()).results);

describe('探す', () => {
  it('種類、いちばん近い期限、いまの金額を返し、種類で絞れる', async () => {
    const { agent, register } = await setUp();
    await register(CAR);
    await register(CONTRACT);
    await register({ name: '架空の炊飯器' });
    // 後の版が足した種類は、製品として扱う
    await register({ name: '架空の船', kind: 'ship' });
    const { products } = await agent.read('find_products', { kind: 'car' });
    expect(products).toEqual([
      expect.objectContaining({
        ...{ kind: 'car', name: CAR.name, warrantyExpiresOn: '2027-06-30' },
        nextDeadline: { name: '駐車場', dueOn: '2026-12-31', action: 'auto' },
        payments: [
          { name: '任意保険', amount: 48_000, currency: 'jpy', every: 12 },
          { name: '駐車場代', amount: 9000, currency: 'jpy', every: 1 },
        ],
      }),
    ]);
    const others = await agent.read('find_products', { kind: 'product' });
    expect(others.products.map(({ name }) => name).sort()).toEqual(['架空の炊飯器', '架空の船']);
    for (const product of others.products) {
      expect(product).not.toHaveProperty('kind');
      expect(product).not.toHaveProperty('nextDeadline');
      expect(product).not.toHaveProperty('payments');
    }
  });

  it('何日以内かは、保証・期限・自動で続くものの次の日で見る。過ぎた手続きは残り、終わったものは入らない', async () => {
    const { agent, register } = await setUp();
    const due = (name: string, action: string, dueOn: string, fields: object = {}) =>
      register({ name, deadlines: [{ id: D1, name: 'a', action, dueOn, ...fields }] });
    await due('過ぎた手続き', 'renew', '2020-01-01');
    await due('終わったもの', 'end', '2026-12-25');
    await due('今日まで', 'end', TODAY);
    await due('自動', 'auto', '2020-01-28', { months: 1 });
    await due('先', 'renew', '2027-01-26');
    await due('今日の手続き', 'renew', TODAY);
    await register({ ...CAR, name: '手放した車', disposedOn: '2026-05-01' });
    const within = async (expiresWithinDays: number) =>
      (await agent.read('find_products', { expiresWithinDays })).products
        .map(({ name }) => name)
        .sort();
    const now = ['今日まで', '今日の手続き', '過ぎた手続き'];
    expect(await within(0)).toEqual(now.sort());
    expect(await within(2)).toEqual([...now, '自動'].sort());
    expect(await within(30)).toEqual([...now, '自動'].sort());
    expect(await within(31)).toEqual([...now, '自動', '先'].sort());
  });

  it('cursor は、kind を変えると使えない', async () => {
    const { agent, library, account } = await setUp();
    for (let index = 0; index <= AGENT_PAGE.products; index += 1)
      await addProduct(library, account);
    const { cursor } = await agent.read('find_products');
    expect(cursor).toBeDefined();
    const { text, isError } = await agent.result('find_products', { kind: 'car', cursor });
    expect([isError, text]).toEqual([true, expect.stringContaining('cursor は使えません')]);
  });
});

describe('読む', () => {
  it('期限・支払い・記録・解約・手放した記録を、項目を選んで返す', async () => {
    const { agent, register } = await setUp();
    const id = await register({
      ...CAR,
      cancellation: CONTRACT.cancellation,
      disposal: { how: 'sold', amount: 1, to: '架空の店', x: 1 },
      disposedOn: '2026-12-20',
    });
    expect(await agent.read('get_product', { id })).toMatchObject({
      kind: 'car',
      deadlines: [
        { id: D1, name: '車検', action: 'renew', dueOn: '2027-01-31', months: 24 },
        { id: D2, action: 'auto', dueOn: '2026-01-31', months: 1, nextDueOn: '2026-12-31' },
      ],
      payments: [
        { id: P1, name: '任意保険', amount: 48_000, every: 12, deadlineId: D1 },
        { id: P2, name: '駐車場代', amount: 9000, every: 1 },
      ],
      history: [CAR.history[1], CAR.history[0]],
      cancellation: { web: true, phone: '0000', fee: 'なし' },
      disposal: { how: 'sold', amount: 1, to: '架空の店' },
    });
    expect((await agent.result('get_product', { id })).text).not.toContain('"x"');
  });

  it('1 度に同じ支払いを 2 つ足せば 2 つになり、送り直しても増えない', async () => {
    const { account, agent, register } = await setUp();
    const id = await register({ kind: 'home', name: '架空の部屋' });
    const payment = { name: '駐車場代', amount: 5000, every: 1, startsOn: '2026-12-01' };
    const input = { id, payments: [payment, payment] };
    expect(await agent.read('update_product', { ...input, version: 1 })).toMatchObject({
      updated: true,
    });
    const { payments, history } = await openRecord(account, id);
    expect(payments?.map(({ name }) => name)).toEqual(['駐車場代', '駐車場代']);
    expect(new Set(history?.map(({ paymentId }) => paymentId)).size).toBe(2);
    expect(await agent.read('update_product', { ...input, version: 2 })).toMatchObject({
      updated: false,
    });
  });

  it('記録は、新しいものから 20 個', async () => {
    const { agent, register } = await setUp();
    const history = Array.from({ length: 25 }, (_, index) => ({
      ...{ id: uuid(100 + index), paymentId: P1, amount: index, every: 1 },
      on: `2026-01-${String(index + 1).padStart(2, '0')}`,
    }));
    const id = await register({ payments: [{ id: P1, name: 'a' }], history });
    const read = await agent.read<{ history: { amount: number }[] }>('get_product', { id });
    expect(read.history.map(({ amount }) => amount)).toEqual(
      Array.from({ length: 20 }, (_, index) => 24 - index),
    );
  });

  it('前からある形の記録には、関連する契約のほかに、足した項目が出ない', async () => {
    const { agent, register } = await setUp();
    const id = await register({});
    expect(Object.keys(await agent.read('get_product', { id })).sort()).toEqual(
      [
        ...['documents', 'id', 'links', 'manual', 'name', 'picture'],
        ...['relatedComplete', 'relatedContracts', 'relatedSupplies'],
        ...['version', 'warranties'],
      ].sort(),
    );
  });
});

describe('足す', () => {
  it('種類・期限・支払い・解約を、端末で読める形で書き、印を付ける', async () => {
    const { editor, record } = await setUp();
    const { product } = await editor.read<Written>('add_product', {
      kind: 'contract',
      name: '架空の配信',
      deadlines: [
        { name: '契約の更新', action: 'renew', dueOn: '2027-03-31' },
        { name: '月の更新', action: 'auto', dueOn: '2027-01-31', months: 1 },
        { name: 'お試し', action: 'end', dueOn: '2027-01-10' },
      ],
      payments: [
        { name: '月額', amount: 980, every: 1 },
        { name: '年額', amount: 5000, every: 12, startsOn: '2026-04-01' },
      ],
      cancellation: { web: false, url: 'HTTPS://Example.com/bye', note: ' 月末\nまで ' },
    });
    const written = await record(product.id);
    const id = expect.any(String) as string;
    expect(written).toMatchObject({
      kind: 'contract',
      deadlines: [
        // 契約の長さは、画面と同じ初めの値
        { id, name: '契約の更新', action: 'renew', dueOn: '2027-03-31', months: 12 },
        { id, name: '月の更新', action: 'auto', dueOn: '2027-01-31', months: 1 },
        { id, name: 'お試し', action: 'end', dueOn: '2027-01-10' },
      ],
      payments: [
        { id, name: '月額' },
        { id, name: '年額' },
      ],
      history: [
        { id, on: TODAY, paymentId: written.payments?.[0]?.id, amount: 980, every: 1 },
        { id, on: '2026-04-01', paymentId: written.payments?.[1]?.id, amount: 5000, every: 12 },
      ],
      cancellation: { web: false, url: 'https://example.com/bye', note: '月末 まで' },
    });
    expect(written.deadlines?.[2]).not.toHaveProperty('months');
    expect([...(written.agent?.unchecked ?? [])].sort()).toEqual(
      [
        ...['name', 'cancellation'],
        ...(written.deadlines ?? []).map((item) => `deadline:${item.id}`),
        ...(written.payments ?? []).map((item) => `payment:${item.id}`),
        ...(written.history ?? []).map((item) => `history:${item.id}`),
      ].sort(),
    );
    expect(await editor.read('get_product', { id: product.id })).toEqual(product);
  });

  it('kind が product か、空の並びなら、渡さないのと同じ記録になる', async () => {
    const { editor, record } = await setUp();
    const { product } = await editor.read<Written>('add_product', {
      ...{ kind: 'product', name: 'a', deadlines: [], payments: [] },
    });
    expect(Object.keys(await record(product.id)).sort()).toEqual(
      ['agent', 'documents', 'editedAt', 'format', 'manual', 'name', 'warranties'].sort(),
    );
  });

  it('種類に合わない項目と、決まりに合わない値は、書かず、数えず、渡された値を返さない', async () => {
    const { editor } = await setUp();
    const deadline = { name: 'ひみつ', action: 'renew', dueOn: '2027-01-01' };
    const payment = { name: 'ひみつ', amount: 1, every: 1 };
    for (const [input, expected] of [
      [{ kind: 'person' }, 'product・car・home・contract'],
      [{ kind: 'ひみつ' }, 'kind は'],
      [
        { kind: 'home', siteUrl: 'https://example.com/ひみつ' },
        'siteUrl は product・car・contract',
      ],
      [{ kind: 'home', maker: 'ひみつ' }, 'maker は product・car'],
      [{ kind: 'contract', price: 1 }, 'price は product・car・home'],
      [{ kind: 'contract', warranties: [{ type: 'maker', months: 1 }] }, 'warranties は'],
      [{ cancellation: { phone: 'ひみつ' } }, 'cancellation は contract'],
      [{ deadlines: [{ ...deadline, action: 'ひみつ' }] }, 'renew・auto・end'],
      [{ deadlines: [{ ...deadline, action: 'auto' }] }, 'auto なら必ず'],
      [{ deadlines: [{ ...deadline, action: 'end', months: 1 }] }, 'end なら渡さない'],
      [{ deadlines: [{ ...deadline, months: 1201 }] }, 'months'],
      [{ deadlines: [{ ...deadline, name: '' }] }, 'deadlines の name'],
      [{ deadlines: [{ ...deadline, name: 'ひ'.repeat(101) }] }, 'deadlines の name'],
      [{ deadlines: [{ ...deadline, dueOn: '2027-02-29' }] }, 'deadlines の dueOn'],
      [
        { deadlines: [{ ...deadline, notice: [] }] },
        'name・action・dueOn・months・noticeDays だけ',
      ],
      [{ deadlines: Array(21).fill(deadline) }, '20 個'],
      [{ payments: [{ ...payment, amount: 1.5 }] }, 'payments の amount'],
      [{ payments: [{ ...payment, amount: 1_000_000_000 }] }, 'payments の amount'],
      [{ payments: [{ ...payment, every: 0 }] }, 'payments の every'],
      [{ payments: [{ name: 'ひみつ', amount: 1 }] }, 'payments の every'],
      [{ payments: [{ ...payment, name: '\u200B' }] }, 'payments の name'],
      [{ payments: Array(11).fill(payment) }, '10 個'],
      ...(
        [
          [{ ...LOAN, balance: undefined }, 'loan の balance'],
          [{ ...LOAN, balance: 1_000_000_000 }, 'loan の balance'],
          [{ ...LOAN, on: '2026-02-29' }, 'loan の on'],
          [{ ...LOAN, on: '2026-12-27' }, 'ローンの残高の日'],
          [{ ...LOAN, ratePercent: -1 }, 'ratePercent'],
          [{ ...LOAN, ratePercent: 100.001 }, 'ratePercent'],
          [{ ...LOAN, ratePercent: 1.2345 }, 'ratePercent'],
          [{ ...LOAN, ratePercent: 'ひみつ' }, 'ratePercent'],
          [{ ...LOAN, rate: 1 }, '3 つとも'],
          [null, '3 つとも'],
        ] as const
      ).map(([loan, expected]) => [{ payments: [{ ...payment, loan }] }, expected] as const),
      [{ kind: 'contract', cancellation: { phone: '' } }, 'cancellation の phone'],
      [{ kind: 'contract', cancellation: { fee: 'ひ'.repeat(201) } }, '200 文字'],
      [{ kind: 'contract', cancellation: { url: 'javascript:ひみつ' } }, 'cancellation の url'],
      [{ history: [] }, '使える引数'],
      [{ disposal: { how: 'sold' } }, '使える引数'],
    ] as const) {
      const { text, isError } = await editor.result('add_product', { name: 'a', ...input });
      expect([input, isError, text]).toEqual([input, true, expect.stringContaining(expected)]);
      expect(text).not.toMatch(/ひみつ|Invalid|undefined|person/);
    }
    expect(await count('products')).toBe(0);
    expect(await count('agent_tokens', 'calls > 0')).toBe(0);
  });
});

describe('直す', () => {
  it('渡した所だけを変え、知らせる時期と知らない項目は残す', async () => {
    const { editor, change, register, record } = await setUp();
    const id = await register(CAR);
    const { updated } = await change(editor, id, 1, {
      deadlines: [
        { id: D1, name: '次の車検' },
        { id: D2, action: 'end' },
        { name: '点検', action: 'renew', dueOn: '2027-05-01' },
      ],
      payments: [{ id: P2, stoppedOn: '2026-12-31', deadlineId: D2 }],
    });
    expect(updated).toBe(true);
    const written = await record(id);
    const added = written.deadlines?.[2]?.id;
    expect(written.deadlines).toEqual([
      { ...CAR.deadlines[0], name: '次の車検' },
      { id: D2, name: '駐車場', action: 'end', dueOn: '2026-01-31' },
      { id: added, name: '点検', action: 'renew', dueOn: '2027-05-01', months: 12 },
    ]);
    expect(written.payments).toEqual([
      CAR.payments[0],
      { ...CAR.payments[1], stoppedOn: '2026-12-31', deadlineId: D2 },
    ]);
    expect(written.history).toEqual(CAR.history);
    expect([...(written.agent?.unchecked ?? [])].sort()).toEqual(
      [`deadline:${D1}`, `deadline:${D2}`, `deadline:${String(added)}`, `payment:${P2}`].sort(),
    );
  });

  it('金額を直すと記録に足し、前の金額は残る。片方だけなら、もう片方はそのまま', async () => {
    const { editor, change, register, record } = await setUp();
    const id = await register(CAR);
    const { product } = await change(editor, id, 1, {
      payments: [
        { id: P1, amount: 52_000 },
        { id: P2, amount: 10_000, startsOn: '2027-04-01' },
      ],
    });
    // 先の日からの金額は、まだ「いまの金額」ではない
    expect(product.payments).toMatchObject([{ amount: 52_000, every: 12 }, { amount: 9000 }]);
    const written = await record(id);
    expect(written.history).toEqual([
      ...CAR.history,
      { id: written.history?.[2]?.id, on: TODAY, paymentId: P1, amount: 52_000, every: 12 },
      { id: written.history?.[3]?.id, on: '2027-04-01', paymentId: P2, amount: 10_000, every: 1 },
    ]);
    expect(written.agent?.unchecked).toEqual([
      `history:${String(written.history?.[2]?.id)}`,
      `history:${String(written.history?.[3]?.id)}`,
    ]);
  });

  it('入れ間違えた記録の、日・金額・周期を直せる。記録は増えず、送り直しは「変わりなし」', async () => {
    const { editor, change, register, record } = await setUp();
    const id = await register(CAR);
    const input = { history: [{ id: H1, on: '2026-02-28', amount: 4800, every: 1 }] };
    const { updated, product } = await change(editor, id, 1, input);
    expect(updated).toBe(true);
    expect(product.payments).toMatchObject([{ id: P1, amount: 4800, every: 1 }, { id: P2 }]);
    const written = await record(id);
    expect(written.history).toEqual([
      { id: H1, on: '2026-02-28', paymentId: P1, amount: 4800, every: 1 },
      CAR.history[1],
    ]);
    expect(written.agent?.unchecked).toEqual([`history:${H1}`]);
    expect((await change(editor, id, 2, input)).updated).toBe(false);
    // 直した記録を見てから、いまの金額を足す
    const both = {
      history: [{ id: H1, amount: 5000 }],
      payments: [{ id: P1, amount: 5000 }],
    };
    const { product: after } = await change(editor, id, 2, both);
    expect(after.payments).toMatchObject([{ id: P1, amount: 5000 }, { id: P2 }]);
    expect((await record(id)).history).toHaveLength(2);
  });

  it('同じ金額で startsOn だけが違えば、黙って捨てず、記録も増やさずに断り、history を示す', async () => {
    const { editor, change, register, record } = await setUp();
    const id = await register({
      ...CAR,
      history: [
        ...CAR.history,
        { id: uuid(23), on: '2026-06-01', paymentId: P2, amount: 9500, every: 1 },
      ],
    });
    const before = await stored();
    for (const payment of [
      { id: P1, amount: 48_000, every: 12, startsOn: '2026-02-10' },
      { id: P1, amount: 48_000, every: 12, startsOn: '2026-01-10' },
      { id: P1, amount: 48_000, startsOn: '2026-01-10' },
      { id: P1, every: 12, startsOn: '2026-02-10', name: '別の名前' },
      // 前に違う金額があっても、次の記録と同じなら、その日付を直すつもりとみなす
      { id: P2, amount: 9500, startsOn: '2026-05-01' },
      { name: '駐車場代', amount: 9500, every: 1, startsOn: '2026-07-01' },
    ]) {
      const { isError, text } = await editor.result('update_product', {
        ...{ id, version: 1, payments: [payment] },
      });
      expect([payment, isError, text]).toEqual([
        ...[payment, true],
        expect.stringMatching(
          /history で.*id と、正しい日 \(on\).*amount・every・startsOn のどれも渡さないで/,
        ),
      ]);
    }
    expect(await stored()).toBe(before);
    // 日が同じ送り直しと、日を渡さないものは、今までどおり何も足さない
    for (const payment of [
      { id: P1, amount: 48_000, every: 12, startsOn: '2026-01-31' },
      { id: P1, amount: 48_000, every: 12 },
    ]) {
      expect((await change(editor, id, 1, { payments: [payment] })).updated).toBe(false);
    }
    // 記録の日を一緒に直していれば、通る
    const { updated } = await change(editor, id, 1, {
      history: [{ id: H1, on: '2026-02-10' }],
      payments: [{ id: P1, amount: 48_000, every: 12, startsOn: '2026-02-10' }],
    });
    expect(updated).toBe(true);
    expect((await record(id)).history).toHaveLength(3);
  });

  it('更新の記録より前の、同じ金額の時期は足せる', async () => {
    const { editor, change, register, record } = await setUp();
    const renewal = { id: H1, on: '2026-06-01', deadlineId: D1, previousDueOn: '2026-06-10' };
    const id = await register({
      ...CAR,
      history: [{ ...renewal, paymentId: P1, amount: 48_000, every: 12 }],
    });
    await change(editor, id, 1, {
      payments: [{ id: P1, amount: 48_000, every: 12, startsOn: '2025-06-10' }],
    });
    expect((await record(id)).history).toHaveLength(2);
  });

  it('払っている同じ名前の支払いがあれば、id のないものは足さずに断る', async () => {
    const { editor, change, register, record } = await setUp();
    const id = await register(CAR);
    const before = await stored();
    const parking = { name: '駐車場代', amount: 9000, every: 1, startsOn: '2026-02-01' };
    for (const input of [
      { payments: [{ ...parking, amount: 9500 }] },
      { payments: [{ ...parking, startsOn: '2026-01-01' }] },
      { payments: [{ ...parking, loan: LOAN }] },
      { payments: [{ ...parking, name: '駐車場代 ', amount: 9500 }] },
      { payments: [parking, { ...parking, amount: 9500 }] },
      // やめる日が、新しいものが始まるより後
      {
        payments: [
          { id: P2, stoppedOn: '2027-03-31' },
          { ...parking, startsOn: '2027-03-01' },
        ],
      },
    ]) {
      const { isError, text } = await editor.result('update_product', { id, version: 1, ...input });
      expect([input, isError, text]).toEqual([
        ...[input, true],
        expect.stringMatching(/同じ名前の支払い.*id を付けて.*違う名前に/),
      ]);
    }
    expect(await stored()).toBe(before);
    expect((await change(editor, id, 1, { payments: [parking] })).updated).toBe(false);
    // やめる日からの新しいものと、違う名前のものは足せる
    const { updated } = await change(editor, id, 1, {
      payments: [
        { id: P2, stoppedOn: '2027-03-31' },
        { ...parking, amount: 9500, startsOn: '2027-03-31' },
        { ...parking, name: '駐車場代 (2 台目)' },
      ],
    });
    expect(updated).toBe(true);
    expect((await record(id)).payments).toHaveLength(4);
  });

  it('同じ中身で日だけが違う 2 つがあっても、片方の送り直しは「変わりなし」', async () => {
    const { editor, change, register } = await setUp();
    const id = await register({
      payments: [
        { id: P1, name: '月額' },
        { id: P2, name: '月額' },
      ],
      history: [
        { id: H1, on: '2026-01-01', paymentId: P1, amount: 980, every: 1 },
        { id: H2, on: '2026-02-01', paymentId: P2, amount: 980, every: 1 },
      ],
    });
    const payment = { name: '月額', amount: 980, every: 1, startsOn: '2026-02-01' };
    expect((await change(editor, id, 1, { payments: [payment] })).updated).toBe(false);
  });

  it('隠れている同じ記録も、一緒に直す', async () => {
    const { editor, change, register, record } = await setUp();
    const [first, second] = CAR.history;
    const id = await register({ ...CAR, history: [first, { ...first, id: uuid(23) }, second] });
    await change(editor, id, 1, { history: [{ id: H1, amount: 50_000 }] });
    expect((await record(id)).history).toEqual([{ ...first, amount: 50_000 }, second]);
  });

  it('ほかの記録と同じになる直し方は断る。「削除」の許可なしで、記録は減らない', async () => {
    const { editor, change, register, record } = await setUp();
    const [first, second] = CAR.history;
    const [middle, last] = [uuid(23), uuid(24)];
    const history = [
      { ...first, amount: 800 },
      { ...first, id: middle, amount: 900 },
      { ...first, id: last, amount: 800 },
      { ...first, id: uuid(25), on: '2026-03-01', amount: 1000 },
      second,
    ];
    const id = await register({ ...CAR, history });
    const before = await stored();
    for (const changes of [
      [{ id: middle, amount: 800 }],
      [{ id: uuid(25), on: first?.on, amount: 800 }],
      // 間の記録がなくなって、残りの 2 つが同じになる
      [{ id: middle, on: '2026-04-01' }],
    ]) {
      const { isError, text } = await editor.result('update_product', {
        ...{ id, version: 1, history: changes },
      });
      expect([changes, isError, text]).toEqual([
        changes,
        true,
        expect.stringContaining('ほかの更新と金額の記録と同じになります'),
      ]);
    }
    expect(await stored()).toBe(before);
    // 1 度に入れ替えるのは、途中で同じになっても、どちらも残る
    await change(editor, id, 1, {
      history: [
        { id: middle, on: '2026-03-01', amount: 1000 },
        { id: uuid(25), on: '2026-05-01', amount: 900 },
        { id: last, amount: 850 },
      ],
    });
    expect((await record(id)).history).toHaveLength(history.length);
  });

  it('隠れていた記録が見えるようになっても、ほかの 2 つを同じにする直し方は断る', async () => {
    const { editor, register } = await setUp();
    const entry = (n: number, on: string, amount: number) => ({
      ...{ id: uuid(n), on, paymentId: P1, amount, every: 1 },
    });
    const id = await register({
      ...CAR,
      history: [
        entry(40, '2026-01-01', 700),
        entry(41, '2026-03-01', 900),
        entry(42, '2026-01-01', 700),
        entry(50, '2026-05-01', 1000),
        entry(51, '2026-06-01', 1100),
      ],
    });
    const { isError, text } = await editor.result('update_product', {
      ...{ id, version: 1 },
      history: [
        { id: uuid(41), on: '2026-01-01' },
        { id: uuid(50), on: '2026-06-01', amount: 1100 },
      ],
    });
    expect([isError, text]).toEqual([
      true,
      expect.stringContaining('ほかの更新と金額の記録と同じになります'),
    ]);
  });

  it('記録は、直すだけで足せない。金額のない記録の金額と、続く支払いでない記録の周期は断る', async () => {
    const { editor, register } = await setUp();
    const renewal = { id: uuid(23), on: '2026-06-01', deadlineId: D1, previousDueOn: '2025-01-31' };
    const paid = { ...renewal, id: uuid(24), previousDueOn: '2023-01-31', amount: 100 };
    const id = await register({ ...CAR, history: [...CAR.history, renewal, paid] });
    const before = await stored();
    for (const [history, expected] of [
      [[{ amount: 1 }], 'id は必ず'],
      [[{ id: uuid(99), amount: 1 }], 'この製品にない id'],
      [[{ id: renewal.id, amount: 1 }], 'history の amount は、金額のある記録だけ'],
      [[{ id: paid.id, every: 12 }], 'every は、続く支払い'],
      [[{ id: H1, every: 0 }], 'history の every は 1 から'],
      [[{ id: H1, every: 1201 }], 'history の every は 1 から'],
      [[{ id: H1, amount: -1 }], 'history の amount は、0 から'],
      [[{ id: H1, amount: null }], 'history の amount は、0 から'],
      [[{ id: H1, on: '2026-02-30' }], 'history の on'],
      [[{ id: H1, note: 'a' }], 'id・on・amount・currency・every だけ'],
      [Array.from({ length: 6 }, (_, index) => ({ id: uuid(index + 40) })), '5 個まで'],
      [
        [
          { id: H1, amount: 1 },
          { id: H1, amount: 2 },
        ],
        '同じ id',
      ],
    ] as const) {
      const { isError, text } = await editor.result('update_product', { id, version: 1, history });
      expect([history, isError, text]).toEqual([history, true, expect.stringContaining(expected)]);
    }
    expect(await stored()).toBe(before);
  });

  it('同じ日に前の金額へ戻しても、戻したほうが「いまの金額」になる', async () => {
    const { editor, change, register } = await setUp();
    const id = await register(CAR);
    let version = 1;
    // 記録の ID は、でたらめなので、何度か往復させる
    for (const amount of [1, 2, 1, 2, 1, 2, 1, 2]) {
      const { product } = await change(editor, id, version, { payments: [{ id: P1, amount }] });
      expect(product.payments).toMatchObject([{ amount }, {}]);
      version = product.version;
    }
  });

  it('同じものを送り直しても「変わりなし」で、2 重にならない', async () => {
    const { editor, change, register, record } = await setUp();
    const id = await register(CAR);
    const input = {
      deadlines: [{ name: '点検', action: 'renew', dueOn: '2027-05-01' }],
      payments: [
        { name: '洗車', amount: 500, every: 1, startsOn: '2026-10-01' },
        { id: P1, amount: 1 },
      ],
      renew: { deadlineId: D1, dueOn: '2029-01-31', note: '済み' },
    };
    expect((await change(editor, id, 1, input)).updated).toBe(true);
    const before = await record(id);
    for (const version of [1, 2]) {
      expect(await change(editor, id, version, input)).toMatchObject({
        ...{ updated: false, message: expect.stringContaining('変わりなし') as unknown },
      });
    }
    expect(await record(id)).toEqual(before);
    expect(before).toMatchObject({ deadlines: { length: 3 }, payments: { length: 3 } });
  });

  it('止めた支払いと同じ名前と金額でも、また払い始めたものとして足せる', async () => {
    const { editor, change, register, record } = await setUp();
    const stopped = { id: P1, name: '月額', stoppedOn: '2026-06-30' };
    const id = await register({
      payments: [stopped],
      history: [{ id: H1, on: '2026-01-01', paymentId: P1, amount: 980, every: 1 }],
    });
    const input = { payments: [{ name: '月額', amount: 980, every: 1 }] };
    const { updated, product } = await change(editor, id, 1, input);
    expect(updated).toBe(true);
    expect(product.payments).toMatchObject([stopped, { name: '月額', amount: 980, every: 1 }]);
    expect((await change(editor, id, 1, input)).updated).toBe(false);
    expect((await record(id)).payments).toHaveLength(2);
  });

  it('更新した日が前の記録より古くても、送り直しは「変わりなし」', async () => {
    const { editor, change, register } = await setUp();
    const id = await register({
      ...CAR,
      history: [{ id: H1, on: '2026-06-01', deadlineId: D1, previousDueOn: '2025-01-31' }],
    });
    const input = { renew: { deadlineId: D1, dueOn: '2029-01-31', on: '2026-01-10' } };
    expect((await change(editor, id, 1, input)).updated).toBe(true);
    for (const version of [1, 2]) {
      const again = await change(editor, id, version, input);
      expect(again).toMatchObject({ message: expect.stringContaining('変わりなし') as unknown });
    }
  });

  it('解約のしかたは、渡した所だけが変わる', async () => {
    const { editor, change, register, record } = await setUp();
    const id = await register(CONTRACT);
    await change(editor, id, 1, { cancellation: { phone: '1111', url: 'https://example.com/a' } });
    expect((await record(id)).cancellation).toEqual({
      ...CONTRACT.cancellation,
      ...{ phone: '1111', url: 'https://example.com/a' },
    });
    expect((await change(editor, id, 2, { cancellation: {} })).updated).toBe(false);
  });

  it('種類は変えられず、種類に合わない項目・ない ID・合わない長さ・上限を断る', async () => {
    const { editor, register } = await setUp();
    const id = await register(CAR);
    const contract = await register(CONTRACT);
    const full = await register({
      deadlines: Array.from({ length: 20 }, (_, index) => ({
        ...CAR.deadlines[0],
        id: uuid(index),
      })),
      payments: Array.from({ length: 10 }, (_, index) => ({ id: uuid(index), name: 'a' })),
      history: Array.from({ length: 60 }, (_, index) => ({
        ...{ id: uuid(index), on: TODAY, paymentId: uuid(0), amount: index, every: 1 },
      })),
    });
    const before = await stored();
    const due = { action: 'renew', dueOn: '2030-01-01' };
    for (const [target, input, expected] of [
      [id, { kind: 'person' }, '使える引数'],
      [id, { kind: 'product' }, '使える引数'],
      [id, { cancellation: { web: true } }, 'この kind には'],
      [contract, { maker: 'a' }, 'この kind には'],
      [id, { deadlines: [{ id: P1, name: 'a' }] }, 'この製品にない id'],
      [id, { payments: [{ id: D1, name: 'a' }] }, 'この製品にない id'],
      [id, { payments: [{ id: P2, deadlineId: D3 }] }, 'この製品にない id'],
      [id, { renew: { deadlineId: D3, dueOn: '2030-01-01' } }, 'この製品にない id'],
      [contract, { payments: [{ id: P1, amount: 1 }] }, 'この製品にない id'],
      [full, { payments: [{ id: uuid(1), amount: 1 }] }, 'amount と every を両方'],
      [full, { deadlines: [{ name: 'b', ...due }] }, '20 個まで'],
      [full, { payments: [{ name: 'b', amount: 1, every: 1 }] }, '10 個まで'],
      [full, { payments: [{ id: uuid(0), amount: 99 }] }, '60 個まで'],
      [full, { renew: { deadlineId: uuid(0), dueOn: '2030-01-01' } }, '60 個まで'],
      [id, { deadlines: [{ id: D1, action: 'end', months: 1 }] }, 'end なら渡さない'],
    ] as const) {
      const { text, isError } = await editor.result('update_product', {
        ...{ id: target, version: 1 },
        ...input,
      });
      expect([input, isError, text]).toEqual([input, true, expect.stringContaining(expected)]);
      expect(text).not.toContain('person');
    }
    expect(await stored()).toBe(before);
  });

  it('長さのない auto は、長さだけを渡しても、見せていたとおり renew になる', async () => {
    const { editor, change, register, record } = await setUp();
    const deadline = { id: D1, name: 'a', action: 'auto', dueOn: '2027-01-01' };
    const id = await register({ deadlines: [deadline, { ...deadline, id: D2, action: 'end' }] });
    for (const input of [
      { id: D1, action: 'auto' },
      { id: D2, months: 3 },
    ]) {
      const refused = await editor.result('update_product', {
        ...{ id, version: 1, deadlines: [input] },
      });
      expect([refused.isError, refused.text]).toEqual([true, expect.stringContaining('months')]);
    }
    await change(editor, id, 1, { deadlines: [{ id: D1, months: 3 }] });
    expect((await record(id)).deadlines?.[0]).toEqual({ ...deadline, action: 'renew', months: 3 });
  });
});

describe('更新した', () => {
  it('期限を進め、一緒に払う支払いのいまの金額で、記録を足す。人が確かめるまで印が付く', async () => {
    const { editor, change, register, record } = await setUp();
    const id = await register(CAR);
    const { product } = await change(editor, id, 1, {
      renew: { deadlineId: D1, dueOn: '2029-01-31' },
    });
    const written = await record(id);
    const added = written.history?.[2];
    expect(written.deadlines).toEqual([
      { ...CAR.deadlines[0], dueOn: '2029-01-31' },
      CAR.deadlines[1],
    ]);
    expect(added).toEqual({
      ...{ id: added?.id, on: TODAY, deadlineId: D1, previousDueOn: '2027-01-31' },
      ...{ paymentId: P1, amount: 48_000, every: 12 },
    });
    expect([...(written.agent?.unchecked ?? [])].sort()).toEqual(
      [`deadline:${D1}`, `history:${String(added?.id)}`].sort(),
    );
    expect(product.history).toMatchObject([{ id: added?.id }, {}, {}]);
  });

  it('日・金額・メモを渡せる。一緒に払う支払いがなければ、その 1 回の額にする', async () => {
    const { editor, change, register, record } = await setUp();
    const deadline = { id: D1, name: 'a', action: 'renew', dueOn: '2027-01-31' };
    const id = await register({ deadlines: [deadline] });
    await change(editor, id, 1, {
      renew: { deadlineId: D1, dueOn: '2030-01-31', on: '2026-12-01', amount: 700, note: ' 済み ' },
    });
    const { deadlines, history } = await record(id);
    // 長さがなければ、前の期限との差になる
    expect(deadlines).toEqual([{ ...deadline, dueOn: '2030-01-31', months: 36 }]);
    expect(history).toEqual([
      {
        ...{ id: history?.[0]?.id, on: '2026-12-01', deadlineId: D1, previousDueOn: '2027-01-31' },
        ...{ amount: 700, note: '済み' },
      },
    ]);
  });

  it('自動で続くもの・後でない日・形の違うものを断り、同じ期限の直しとは混ぜられない', async () => {
    const { editor, register } = await setUp();
    const id = await register(CAR);
    const before = await stored();
    for (const [input, expected] of [
      [{ renew: { deadlineId: D2, dueOn: '2030-01-01' } }, 'action が renew の期限だけ'],
      [{ renew: { deadlineId: D1, dueOn: '2027-01-31' } }, '後の日ではありません'],
      [{ renew: { deadlineId: D1 } }, 'renew の dueOn'],
      [{ renew: { deadlineId: D1, dueOn: '2030-01-01', note: '' } }, 'renew の note'],
      [{ renew: { deadlineId: D1, dueOn: '2030-01-01', note: 'a'.repeat(201) } }, '200 文字'],
      [{ renew: { deadlineId: D1, dueOn: '2030-01-01', amount: -1 } }, 'renew の amount'],
      [{ renew: { deadlineId: D1, dueOn: '2030-01-01', x: 1 } }, 'renew は'],
      [
        { renew: { deadlineId: D1, dueOn: '2030-01-01' }, deadlines: [{ id: D1, name: 'a' }] },
        '1 回だけ',
      ],
    ] as const) {
      const { text, isError } = await editor.result('update_product', { id, version: 1, ...input });
      expect([input, isError, text]).toEqual([input, true, expect.stringContaining(expected)]);
    }
    expect(await stored()).toBe(before);
  });
});

describe('許可', () => {
  const EMPTYING = [
    { payments: [{ id: P1, deadlineId: null }] },
    { payments: [{ id: P1, stoppedOn: null }] },
    { cancellation: null },
    { cancellation: { phone: null } },
    { removeDeadlineIds: [D1] },
    { removePaymentIds: [P1] },
    { removeHistoryIds: [H1] },
  ];

  it('「追加」だけでは、期限・支払い・記録を消すことも、空にすることもできない', async () => {
    const { editor, register } = await setUp();
    const id = await register({ ...CAR, cancellation: CONTRACT.cancellation });
    const before = await stored();
    for (const input of EMPTYING) {
      const { text, isError } = await editor.result('update_product', {
        ...{ id, version: 1, name: '別の名前', ...input },
      });
      const refused: unknown = expect.stringContaining('「削除」の許可がありません');
      expect([input, isError, text]).toEqual([input, true, refused]);
    }
    // 空の値や、空の並びでも消えない
    for (const input of [
      { deadlines: [], payments: [], removeDeadlineIds: [], removeHistoryIds: [] },
      { deadlines: null },
      { payments: null },
      { payments: [{ id: P1, name: '' }] },
      { deadlines: [{ id: D1, dueOn: null }] },
      { payments: [{ id: P1, amount: null }] },
    ]) {
      await editor.result('update_product', { id, version: 1, ...input });
    }
    expect(await stored()).toBe(before);
  });

  it('「削除」もあれば消せる。更新の記録は残り、消した期限とは切り離し、送り直しは変わりなし', async () => {
    const { remover, change, register, record } = await setUp();
    const renewal = { id: uuid(23), on: '2026-06-01', deadlineId: D1, previousDueOn: '2025-01-31' };
    const id = await register({
      ...CAR,
      history: [...CAR.history, { ...renewal, paymentId: P1, amount: 50_000, every: 12 }],
    });
    const input = { removeDeadlineIds: [D1, D2], removePaymentIds: [P2] };
    await change(remover, id, 1, input);
    let written = await record(id);
    expect(written).not.toHaveProperty('deadlines');
    expect(written.payments).toEqual([{ id: P1, name: '任意保険', x: 1 }]);
    expect(written.history?.map((entry) => entry.id)).toEqual([H1, renewal.id]);
    expect((await change(remover, id, 1, input)).updated).toBe(false);

    await change(remover, id, 2, { removePaymentIds: [P1] });
    written = await record(id);
    // 更新と一緒の金額は、その 1 回に払った額として残る
    expect(written.history).toEqual([{ ...renewal, amount: 50_000 }]);
    expect(written).not.toHaveProperty('payments');
    await change(remover, id, 3, { removeHistoryIds: [renewal.id] });
    expect(await record(id)).not.toHaveProperty('history');
  });

  it('同じ日に戻した金額だけを消しても、はじめの記録は残る', async () => {
    const { remover, change, register, record } = await setUp();
    const at = (amount: number) => ({
      ...{ id: crypto.randomUUID(), on: '2026-06-01', paymentId: P1, every: 12, amount },
    });
    const history = [at(990), at(1190), at(990)];
    const id = await register({ ...CAR, history });
    await change(remover, id, 1, { removeHistoryIds: [history[2]?.id] });
    expect((await record(id)).history).toEqual(history.slice(0, 2));
  });

  it('2 台が別々に入れて隠れている記録も、一緒に消す', async () => {
    const { remover, change, register, record } = await setUp();
    const renewal = { on: '2026-06-01', deadlineId: D1, previousDueOn: '2025-01-31' };
    const id = await register({
      ...CAR,
      history: [
        { id: uuid(51), ...renewal },
        { id: uuid(52), ...renewal, on: '2026-06-02' },
        { id: uuid(53), ...renewal, note: '別' },
      ],
    });
    await change(remover, id, 1, { removeHistoryIds: [uuid(51)] });
    expect((await record(id)).history?.map((entry) => entry.id)).toEqual([uuid(53)]);
  });

  it('種類に合わない項目が前から入っていれば、空にできる', async () => {
    const { remover, change, register, record } = await setUp();
    const id = await register({
      ...CAR,
      siteUrl: 'https://example.com/',
      cancellation: { phone: '0' },
    });
    await change(remover, id, 1, { siteUrl: null, cancellation: { phone: null } });
    const written = await record(id);
    expect(written).not.toHaveProperty('siteUrl');
    expect(written).not.toHaveProperty('cancellation');
  });

  it('解約のしかたを、1 つずつでも全部でも空にできる', async () => {
    const { remover, change, register, record } = await setUp();
    const id = await register(CONTRACT);
    await change(remover, id, 1, { cancellation: { phone: null, web: null } });
    expect((await record(id)).cancellation).toEqual({ fee: 'なし', x: 1 });
    await change(remover, id, 2, { cancellation: null });
    const written = await record(id);
    expect(written).not.toHaveProperty('cancellation');
    expect(written.agent?.unchecked).toEqual(['cancellation']);
  });
});

it('「人」は、足した引数で探しても直しても、ないものと同じ。道具の説明にも出ない', async () => {
  const { server, account, library, remover, register } = await setUp();
  await register({ name: '架空の炊飯器', deadlines: [CAR.deadlines[0]] });
  const inputs = [
    ...['product', 'car', 'home', 'contract'].map((kind) => ({ kind })),
    { expiresWithinDays: 3650 },
    { query: '免許' },
    { kind: 'person' },
  ];
  const all = () => Promise.all(inputs.map((input) => remover.result('find_products', input)));
  const without = await all();
  const person = await addProduct(library, account, {
    ...{ kind: 'person', name: '架空の花子' },
    deadlines: [{ id: D1, name: '免許', action: 'renew', dueOn: '2027-01-10', months: 60 }],
    payments: CAR.payments,
    history: CAR.history,
  });
  expect(await all()).toEqual(without);
  const before = await stored();
  for (const input of [
    { renew: { deadlineId: D1, dueOn: '2032-01-10' } },
    { removeDeadlineIds: [D1] },
    { deadlines: [{ id: D1, name: 'a' }] },
    { payments: [{ id: P1, amount: 1 }] },
    { maker: 'a' },
  ]) {
    const refused = await remover.result('update_product', { id: person, version: 1, ...input });
    expect(refused.isError).toBe(true);
    expect(refused).toEqual(
      await remover.result('update_product', { id: crypto.randomUUID(), version: 1, ...input }),
    );
  }
  expect(await stored()).toBe(before);
  const listed = await new Agent(server, remover.token).send({
    ...{ jsonrpc: '2.0', id: 1, method: 'tools/list' },
  });
  expect(await listed.text()).not.toMatch(/person|「人」/);
});

describe('手放した・解約した', () => {
  const PAID = {
    ...CONTRACT,
    deadlines: [{ id: D1, name: '更新', action: 'auto', dueOn: '2027-01-10', months: 1 }],
    payments: [{ id: P1, name: '月額', x: 1 }],
    history: [{ id: H1, on: '2026-01-10', paymentId: P1, amount: 980, every: 1 }],
    y: 1,
  };

  it('「追加」だけで、解約した日とメモを付けられる。期限といまの支払いから外れ、記録は残る', async () => {
    const { editor, register, record, change } = await setUp();
    const id = await register(PAID);
    const input = { disposedOn: TODAY, disposalNote: '乗り換え' };
    const { updated, product } = await change(editor, id, 1, input);
    expect(updated).toBe(true);
    expect(product).toMatchObject({
      ...{ disposedOn: TODAY, disposal: { note: '乗り換え' } },
      ...{ history: PAID.history, cancellation: { web: true } },
    });
    const { products } = await editor.read('find_products', { kind: 'contract' });
    expect(products).toEqual([expect.objectContaining({ id, disposedOn: TODAY })]);
    expect(products[0]).not.toHaveProperty('nextDeadline');
    expect(products[0]).not.toHaveProperty('payments');
    const written = await record(id);
    expect(written).toMatchObject({ ...PAID, disposedOn: TODAY, disposal: { note: '乗り換え' } });
    expect(written.agent?.unchecked).toEqual(['disposedOn', 'disposal']);
    expect((await change(editor, id, 1, input)).updated).toBe(false);
  });

  it('日付を直しても、渡さなかったメモと、手放した記録は残る', async () => {
    const { editor, register, record, change } = await setUp();
    const disposal = { how: 'sold', amount: 1, to: '架空の店', x: 1 };
    const car = await register({ ...CAR, disposedOn: '2026-12-01', disposal });
    await change(editor, car, 1, { disposedOn: '2026-12-02' });
    expect(await record(car)).toMatchObject({ disposedOn: '2026-12-02', disposal });
    // 日のない記録は、前の画面で取り消した残りなので、使わない
    const left = await register({ ...PAID, disposal });
    await change(editor, left, 1, { disposedOn: '2026-12-02' });
    expect(await record(left)).not.toHaveProperty('disposal');
  });

  it('戻すには「削除」の許可が要り、日も記録も消える', async () => {
    const { editor, remover, register, record, change } = await setUp();
    const id = await register({ ...PAID, disposedOn: '2026-12-01', disposal: { note: 'a' } });
    const before = await stored();
    const refused = await editor.result('update_product', { id, version: 1, disposedOn: null });
    expect(refused.text).toContain('「削除」の許可');
    expect(await stored()).toBe(before);
    expect((await change(remover, id, 1, { disposedOn: null })).updated).toBe(true);
    expect(await record(id)).not.toHaveProperty('disposedOn');
    expect(await record(id)).not.toHaveProperty('disposal');
  });

  it('先の日付、日付のないメモ、契約でないもののメモは断り、書かない', async () => {
    const { remover, register } = await setUp();
    const id = await register(PAID);
    const car = await register(CAR);
    const before = await stored();
    const refusal = async (target: string, input: object) => {
      const { isError, text } = await remover.result('update_product', {
        ...{ id: target, version: 1 },
        ...input,
      });
      expect(isError).toBe(true);
      return text;
    };
    expect(await refusal(id, { disposedOn: '2026-12-27' })).toContain('終わる日が来てから');
    expect(await refusal(id, { disposalNote: 'a' })).toContain('disposedOn の日付と一緒に');
    expect(await refusal(id, { disposedOn: null, disposalNote: 'a' })).toContain('一緒に');
    expect(await refusal(car, { disposedOn: TODAY, disposalNote: 'a' })).toContain(
      'disposalNote は contract だけ',
    );
    expect(await stored()).toBe(before);
  });

  it('解約済みの同じ名前の契約があっても、確かめれば、また足せる', async () => {
    const { editor, register } = await setUp();
    const id = await register({ ...PAID, disposedOn: '2026-12-01' });
    const again = { kind: 'contract', name: PAID.name };
    const found = await editor.read('add_product', again);
    expect(found).toMatchObject({ added: false, similar: [{ id, disposedOn: '2026-12-01' }] });
    expect(found.message).toContain('契約し直した');
    expect(await editor.read('add_product', { ...again, notDuplicateOf: [id] })).toMatchObject({
      added: true,
    });
  });
});

describe('ローンの返済', () => {
  const HOME = {
    kind: 'home',
    name: '架空の家',
    payments: [{ id: P1, name: '住宅ローン', x: 1 }],
    history: [{ id: H1, on: '2020-01-27', paymentId: P1, amount: 28_228, every: 1 }],
  };
  const estimate = {
    status: 'repaying',
    balance: 10_000_000,
    next: { on: '2026-12-27', principal: 19_895, interest: 8333 },
    endsOn: '2061-12-27',
  };

  it('足して読むと、入れた値と目安を返す。送り直しても増えない', async () => {
    const { editor, change, record } = await setUp();
    const payment = { name: '住宅ローン', amount: 28_228, every: 1, startsOn: '2020-01-27' };
    const input = { payments: [{ ...payment, loan: LOAN }] };
    const { product } = await editor.read<Written>('add_product', {
      ...{ kind: 'home', name: '架空の家', ...input },
    });
    expect((await record(product.id)).payments).toMatchObject([
      { name: '住宅ローン', loan: { balance: 10_000_000, on: TODAY, rate: 1000 } },
    ]);
    const read = await editor.read('get_product', { id: product.id });
    expect(read).toMatchObject({
      payments: [{ amount: 28_228, every: 1, loan: { ...LOAN, estimate } }],
    });
    const again = await change(editor, product.id, product.version, input);
    expect(again.updated).toBe(false);
  });

  it('返済の日を、history で前にも後にも直せる。支払いも記録も増えず、次の返済の日が変わる', async () => {
    const { editor, change, register, record } = await setUp();
    const loan = { balance: 10_000_000, on: TODAY, rate: 1000 };
    const id = await register({ ...HOME, payments: [{ ...HOME.payments[0], loan }] });
    let version = 1;
    for (const [on, next] of [
      ['2020-01-10', '2027-01-10'],
      ['2020-02-28', '2026-12-28'],
    ]) {
      const { updated, product } = await change(editor, id, version, { history: [{ id: H1, on }] });
      expect(updated).toBe(true);
      expect(product.payments).toMatchObject([
        { id: P1, loan: { estimate: { next: { on: next } } } },
      ]);
      version = product.version;
      const written = await record(id);
      expect(written.payments).toEqual([{ ...HOME.payments[0], loan }]);
      expect(written.history).toEqual([{ ...HOME.history[0], on }]);
    }
  });

  it('残高と金利を直しても、知らない項目は残る。空にするには「削除」の許可が要る', async () => {
    const { editor, remover, change, register, record } = await setUp();
    const loan = { balance: 1, on: '2026-01-27', rate: 500, later: 1 };
    const id = await register({ ...HOME, payments: [{ ...HOME.payments[0], loan }] });
    const input = { payments: [{ id: P1, loan: { ...LOAN, ratePercent: 1.235 } }] };
    const { updated, product } = await change(editor, id, 1, input);
    expect(updated).toBe(true);
    const written = {
      ...HOME.payments[0],
      loan: { ...loan, balance: 10_000_000, on: TODAY, rate: 1235 },
    };
    expect((await record(id)).payments).toEqual([written]);
    expect((await record(id)).agent?.unchecked).toEqual([`payment:${P1}`]);

    const emptied = { payments: [{ id: P1, loan: null }] };
    const refused = await editor.result('update_product', {
      id,
      version: product.version,
      ...emptied,
    });
    expect(refused).toMatchObject({ isError: true });
    expect(refused.text).toContain('「削除」の許可がありません');
    expect((await record(id)).payments).toEqual([written]);
    expect((await change(remover, id, product.version, emptied)).updated).toBe(true);
    expect((await record(id)).payments).toEqual(HOME.payments);
  });
});
