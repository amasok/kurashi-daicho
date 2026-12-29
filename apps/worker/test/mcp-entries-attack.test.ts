// エージェントの期限・支払い・記録・解約・「更新した」を、壊しにいく側のテスト (docs/stage-6.md の 6-6)。
// 名前は架空のもの。テストの今日は 2026-12-26
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { count } from './support/client.ts';
import {
  addProduct,
  Agent,
  beforeWrite,
  connect,
  openRecord,
  rpc,
  setUp as setUpAgent,
} from './support/mcp.ts';
import { meteredD1 } from './support/metered.ts';

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

const TODAY = '2026-12-26';
const uuid = (number: number) => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
const [D1, D2, P1, P2, H1, H2] = [1, 2, 11, 12, 21, 22].map(uuid) as [
  ...[string, string, string, string, string, string],
];
const ABSENT = uuid(999);

const CAR = {
  kind: 'car',
  name: '架空の車',
  deadlines: [
    { id: D1, name: '車検', action: 'renew', dueOn: '2027-01-31', months: 24, notice: [30] },
    { id: D2, name: '駐車場', action: 'auto', dueOn: '2026-01-31', months: 1 },
  ],
  payments: [
    { id: P1, name: '任意保険', deadlineId: D1 },
    { id: P2, name: '駐車場代' },
  ],
  history: [
    { id: H1, on: '2026-01-31', paymentId: P1, amount: 48_000, every: 12 },
    { id: H2, on: '2026-02-01', paymentId: P2, amount: 9000, every: 1 },
  ],
};

interface Written {
  readonly updated?: boolean;
  readonly added?: boolean;
  readonly message?: string;
  readonly product: {
    readonly id: string;
    readonly version: number;
    readonly [key: string]: unknown;
  };
}

async function setUp(overrides: Partial<Record<keyof Env, unknown>> = {}) {
  const made = await setUpAgent(overrides);
  const { server, browser, account, library } = made;
  const remover = new Agent(server, (await connect(browser, account, { canDelete: true })).text);
  return {
    ...made,
    editor: made.agent,
    remover,
    change: (agent: Agent, id: string, version: number, input: object) =>
      agent.read<Written>('update_product', { id, version, ...input }),
    register: (fields: object) => addProduct(library, account, fields),
    record: (id: string) => openRecord(account, id),
  };
}

const stored = async () =>
  JSON.stringify((await env.DB.prepare('SELECT * FROM products ORDER BY id').all()).results);

/** 道具の引数の間違いか、断りで返る。内部の失敗にはならない */
async function answered(agent: Agent, name: string, input: unknown) {
  const response = await agent.call(name, input);
  const body = await response.text();
  expect([input, response.status, body.includes('Internal error')]).toEqual([input, 200, false]);
  return body;
}

describe('「人」', () => {
  const SECRET = 'ひみつの花子';
  const PERSON = {
    kind: 'person',
    name: SECRET,
    nickname: 'ひみつの呼び名',
    deadlines: [{ id: D1, name: 'ひみつの期限', action: 'renew', dueOn: '2027-01-10', months: 60 }],
    payments: [{ id: P1, name: 'ひみつの支払い' }],
    history: [{ id: H1, on: '2026-01-01', paymentId: P1, amount: 777_777, every: 1 }],
    cancellation: { phone: 'ひみつの番号' },
  };
  const INPUTS = [
    { name: 'a' },
    { renew: { deadlineId: D1, dueOn: '2032-01-10', on: TODAY, amount: 1, note: 'a' } },
    { deadlines: [{ id: D1, action: 'end' }] },
    { deadlines: [{ name: 'a', action: 'end', dueOn: '2027-01-01' }] },
    { payments: [{ id: P1, amount: 1, every: 1, deadlineId: D1 }] },
    { payments: [{ name: 'a', amount: 1, every: 1 }] },
    { cancellation: { web: true } },
    { cancellation: null },
    { removeDeadlineIds: [D1], removePaymentIds: [P1], removeHistoryIds: [H1] },
    { maker: 'a' },
    { siteUrl: 'https://example.com/' },
  ];

  it('どの引数で呼んでも、版が合っていても違っても、ない ID と同じ答えになる', async () => {
    const { remover, register } = await setUp();
    const forms = [
      PERSON,
      { ...PERSON, format: 2 },
      // 形が合わない・新しい形で読めない記録も、種類だけで決める
      { ...PERSON, deadlines: 'broken' },
      { ...PERSON, format: 2, warranties: null },
    ];
    const ids: string[] = [];
    for (const form of forms) ids.push(await register(form));
    const before = await stored();
    for (const id of ids) {
      for (const input of INPUTS) {
        for (const version of [1, 9]) {
          const answer = await answered(remover, 'update_product', { id, version, ...input });
          const absent = { id: ABSENT, version, ...input };
          expect(answer).toBe(await answered(remover, 'update_product', absent));
          expect(answer).not.toMatch(/ひみつ|777777|person/);
        }
      }
      for (const name of ['get_product', 'delete_product']) {
        const extra = name === 'delete_product' ? { version: 1, name: SECRET } : {};
        expect(await answered(remover, name, { id, ...extra })).toBe(
          await answered(remover, name, { id: ABSENT, ...extra }),
        );
      }
    }
    expect(await stored()).toBe(before);
    for (const input of [{}, { kind: 'product' }, { query: 'ひみつ' }]) {
      const found = await remover.read('find_products', input);
      expect(found).toEqual({ products: [] });
    }
    const added = await remover.result('add_product', { name: SECRET });
    expect(added.text).toContain('"added":true');
    expect(added.text).not.toContain('similar');
  });

  it('種類を「人」にする道はない', async () => {
    const { server, remover, register, record } = await setUp();
    const id = await register({ name: '架空の炊飯器' });
    for (const kind of ['person', 'Person', ' person', 'person\u0000', ['person'], null, {}]) {
      const added = await remover.result('add_product', { name: 'b', kind });
      expect([kind, added.isError]).toEqual([kind, true]);
      const updated = await remover.result('update_product', { id, version: 1, kind });
      expect([kind, updated.isError]).toEqual([kind, true]);
    }
    expect(await count('products')).toBe(1);
    // JSON の文をそのまま送る。__proto__ は、オブジェクトで書くと消えるため
    const proto = '"__proto__":{"kind":"person"},"constructor":{"prototype":{"kind":"person"}}';
    for (const [name, args] of [
      ['add_product', `{"name":"c",${proto}}`],
      ['update_product', `{"id":"${id}","version":1,"name":"d",${proto}}`],
      ['update_product', `{"id":"${id}","version":1,"cancellation":{${proto}}}`],
    ] as const) {
      const body = JSON.stringify(rpc('tools/call', { name, arguments: 0 })).replace(
        '"arguments":0',
        `"arguments":${args}`,
      );
      const response = await new Agent(server, remover.token).send(body);
      expect(await response.text()).not.toContain('Internal error');
    }
    const rows = await env.DB.prepare('SELECT id FROM products').all<{ id: string }>();
    for (const row of rows.results) expect((await record(row.id)).kind).toBeUndefined();
  });
});

describe('「追加」だけでは、値が消えない', () => {
  const FULL = {
    kind: 'contract',
    name: '架空の回線',
    nickname: '家の回線',
    note: 'メモ',
    deadlines: [
      { id: D1, name: '更新', action: 'renew', dueOn: '2027-01-31', months: 12, notice: [], z: 1 },
      { id: D2, name: '割引', action: 'later', dueOn: '2027-02-28', months: 3 },
    ],
    payments: [{ id: P1, name: '月額', deadlineId: D1, stoppedOn: '2027-12-01', z: 2 }],
    history: [{ id: H1, on: '2026-01-01', paymentId: P1, amount: 980, every: 1, note: '初回' }],
    cancellation: { web: true, url: 'https://example.com/', phone: '000', fee: 'f', note: 'n' },
  };
  const ATTEMPTS = [
    { deadlines: [{ id: D1 }] },
    { deadlines: [{ id: D2 }] },
    { deadlines: [{ id: D2, months: 3 }] },
    { deadlines: [{ id: D1, name: '   ' }] },
    { deadlines: [{ id: D1, months: 0 }] },
    { deadlines: [{ id: D1, months: null }] },
    { deadlines: [{ id: D1, notice: [1] }] },
    { payments: [{ id: P1 }] },
    { payments: [{ id: P1, name: null }] },
    { payments: [{ id: P1, deadlineId: '' }] },
    { payments: [{ id: P1, stoppedOn: '' }] },
    { payments: [{ id: P1, every: null }] },
    { cancellation: {} },
    { cancellation: '' },
    { cancellation: { web: null } },
    { cancellation: { note: '' } },
    { history: [] },
    { renew: null },
    { note: '' },
    { removeHistoryIds: [ABSENT, H1] },
    { removeDeadlineIds: null },
  ];

  it('空の文字列や null や空の並びで呼んでも、記録は変わらない', async () => {
    const { editor, register, record } = await setUp();
    const id = await register(FULL);
    const before = await record(id);
    for (const input of ATTEMPTS) {
      await answered(editor, 'update_product', { id, version: 1, ...input });
    }
    expect(await record(id)).toEqual(before);
  });

  it('renew を配列で渡すと、1 つだけ渡すことを伝えて断る', async () => {
    const { editor, register, record } = await setUp();
    const id = await register(FULL);
    const before = await record(id);
    const renew = [{ deadlineId: D1, dueOn: '2030-01-01' }];
    expect(
      JSON.stringify(await answered(editor, 'update_product', { id, version: 1, renew })),
    ).toContain('renew は配列にせず、1 回に 1 つだけ');
    expect(await record(id)).toEqual(before);
  });

  it('直す・足す・更新しても、前の値は、書き換えた所のほかは残る', async () => {
    const { editor, change, register, record } = await setUp();
    const id = await register(FULL);
    await change(editor, id, 1, {
      deadlines: [{ id: D2, name: '割引の終わり' }],
      payments: [{ id: P1, amount: 1200, stoppedOn: '2028-01-01' }],
      cancellation: { phone: '111' },
      renew: { deadlineId: D1, dueOn: '2028-01-31' },
    });
    const written = await record(id);
    expect(written).toMatchObject({ kind: 'contract', nickname: '家の回線', note: 'メモ' });
    expect(written.deadlines).toEqual([
      { ...FULL.deadlines[0], dueOn: '2028-01-31' },
      { ...FULL.deadlines[1], name: '割引の終わり' },
    ]);
    expect(written.payments).toEqual([{ ...FULL.payments[0], stoppedOn: '2028-01-01' }]);
    expect(written.cancellation).toEqual({ ...FULL.cancellation, phone: '111' });
    expect(written.history).toHaveLength(3);
    expect(written.history?.[0]).toEqual(FULL.history[0]);
  });

  it('同じ日に金額を往復させても、メモのある記録と更新の記録は消えない', async () => {
    const { editor, change, register, record } = await setUp();
    const history = [
      { id: H1, on: TODAY, paymentId: P1, amount: 10, every: 1, note: '残す' },
      { id: H2, on: TODAY, paymentId: P1, amount: 10, every: 1, deadlineId: D1 },
    ];
    const id = await register({ payments: [{ id: P1, name: 'a' }], history });
    await change(editor, id, 1, { payments: [{ id: P1, amount: 20 }] });
    await change(editor, id, 2, { payments: [{ id: P1, amount: 10 }] });
    const written = await record(id);
    expect(written.history?.slice(0, 2)).toEqual(history);
    expect(written.history?.map(({ amount }) => amount)).toEqual([10, 10, 20, 10]);
  });
});

describe('悪意のある引数', () => {
  const HIDDEN_TEXT = 'ひみつ';
  const bad = [
    `${HIDDEN_TEXT}\ud800`,
    `\udc00${HIDDEN_TEXT}`,
    `${HIDDEN_TEXT}\u0000\u0007\u202e\u2066`,
    `${HIDDEN_TEXT}\r\n\t${HIDDEN_TEXT}`,
    `${HIDDEN_TEXT}"}]}\\`,
    '\u200b\u200d\ufeff',
    HIDDEN_TEXT.repeat(1000),
  ];
  const textInputs = (text: string) => [
    { deadlines: [{ name: text, action: 'end', dueOn: '2027-01-01' }] },
    { deadlines: [{ id: D1, name: text }] },
    { payments: [{ name: text, amount: 1, every: 1 }] },
    { payments: [{ id: P1, name: text }] },
    { cancellation: { phone: text } },
    { cancellation: { fee: text } },
    { cancellation: { note: text } },
    { cancellation: { url: `https://example.com/${text}` } },
  ];
  const BASE = { ...CAR, kind: 'contract', name: '架空の契約' };

  it('どの文の引数でも、内部の失敗にならず、書けた記録は端末で読める', async () => {
    const { editor, register, record } = await setUp({ AGENT_CALL_DAILY_LIMIT: '1000' });
    for (const text of bad) {
      for (const input of [
        ...textInputs(text),
        { renew: { deadlineId: D1, dueOn: '2030-01-01', note: text } },
      ]) {
        const id = await register(BASE);
        const answer = await answered(editor, 'update_product', { id, version: 1, ...input });
        if (answer.includes('"isError":true')) expect(answer).not.toContain(HIDDEN_TEXT);
        // openRecord は、parseProduct で読めないと失敗する。改行・制御文字・文字の向きを変える文字は残らない
        const written = JSON.stringify(await record(id));
        expect(written).not.toMatch(/\\[rnt]|\\u000|[\u202e\u2066]/);
      }
    }
    for (const text of bad) {
      for (const input of textInputs(text).filter((one) => !JSON.stringify(one).includes('"id"'))) {
        const answer = await answered(editor, 'add_product', {
          ...{ kind: 'contract', name: `新しい契約 ${crypto.randomUUID()}` },
          ...input,
        });
        if (answer.includes('"isError":true')) expect(answer).not.toContain(HIDDEN_TEXT);
      }
    }
    const rows = await env.DB.prepare('SELECT id FROM products').all<{ id: string }>();
    for (const row of rows.results) await record(row.id);
  });

  it('日・数・ID の端と外は、断るか、読める記録になる', async () => {
    const { remover, register, record } = await setUp({ AGENT_CALL_DAILY_LIMIT: '1000' });
    const due = (dueOn: unknown, months: unknown = 1200) => ({
      deadlines: [{ name: 'a', action: 'auto', dueOn, months }],
    });
    const renew = (dueOn: unknown, more: object = {}) => ({
      renew: { deadlineId: D1, dueOn, ...more },
    });
    const pay = (amount: unknown, every: unknown, startsOn?: unknown) => ({
      payments: [{ id: P1, amount, every, ...(startsOn !== undefined && { startsOn }) }],
    });
    const accepted = [
      due('1900-01-01', 1),
      due('1900-01-31'),
      due('2999-12-31'),
      renew('2999-12-31'),
      renew('2999-12-31', { on: '1900-01-01', amount: 999_999_999 }),
      pay(999_999_999, 1200, '2999-12-31'),
      pay(0, 1, '1900-01-01'),
    ];
    const refused = [
      due('1899-12-31'),
      due('3000-01-01'),
      due('2027-00-10'),
      due('2027-01-01T00:00:00Z'),
      due('2027-01-01\n'),
      due(20270101),
      due('2027-01-01', 1201),
      due('2027-01-01', 1.5),
      due('2027-01-01', -1),
      due('2027-01-01', '12'),
      renew('1900-01-01'),
      renew('10000-01-01'),
      renew('2030-01-01', { on: '2026-02-29' }),
      renew('2030-01-01', { amount: 1e300 }),
      pay(-0.5, 1),
      pay(1, 1201),
      pay(1, 1, '0000-01-01'),
      { payments: [{ id: D1.toUpperCase(), name: 'a' }] },
      { deadlines: [{ id: '__proto__', name: 'a' }] },
      { removeDeadlineIds: ['constructor'] },
      { removeDeadlineIds: [D1, D1] },
      { removePaymentIds: [P1], payments: [{ id: P1, name: 'a' }] },
      { removeDeadlineIds: [D1], renew: { deadlineId: D1, dueOn: '2030-01-01' } },
      {
        deadlines: [
          { id: D1, name: 'a' },
          { id: D1, name: 'b' },
        ],
      },
      { removeHistoryIds: Array<string>(61).fill(H1) },
    ];
    for (const [inputs, isError] of [
      [accepted, false],
      [refused, true],
    ] as const) {
      for (const input of inputs) {
        const id = await register(CAR);
        const answer = await answered(remover, 'update_product', { id, version: 1, ...input });
        expect([input, answer.includes('"isError":true')]).toEqual([input, isError]);
        await record(id);
        // 端の値が入った記録を、探して読んでも失敗しない
        await answered(remover, 'get_product', { id });
      }
    }
    await remover.read('find_products', { expiresWithinDays: 36_500 });
  });

  it('記録が上限の大きさを超える更新は、内部の失敗にならず、断る', async () => {
    const { editor, register } = await setUp();
    const note = 'あ'.repeat(200);
    const history = Array.from({ length: 40 }, (_, index) => ({
      ...{ id: uuid(100 + index), on: '2026-01-01', note },
      ...{ paymentId: P1, amount: index, every: 1 },
    }));
    const id = await register({ deadlines: CAR.deadlines, history });
    const before = await stored();
    const answer = await answered(editor, 'update_product', {
      ...{ id, version: 1 },
      renew: { deadlineId: D1, dueOn: '2030-01-01', note },
      cancellation: undefined,
      deadlines: Array.from({ length: 18 }, (_, index) => ({
        ...{ name: `${'い'.repeat(97)}${String(index)}`, action: 'end', dueOn: '2027-01-01' },
      })),
    });
    expect(answer).toContain('内容が多すぎます');
    expect(await stored()).toBe(before);
  });
});

describe('混ぜる・送り直す・同時に送る', () => {
  const MIXED = {
    removeDeadlineIds: [D2],
    removePaymentIds: [P2],
    removeHistoryIds: [H2],
    deadlines: [{ name: '駐車場', action: 'auto', dueOn: '2026-01-31', months: 1 }],
    payments: [
      { id: P1, amount: 50_000 },
      { name: '駐車場代', amount: 9000, every: 1 },
    ],
    renew: { deadlineId: D1, dueOn: '2029-01-31' },
  };

  it('消す・直す・足す・更新を混ぜたものを送り直しても、「変わりなし」', async () => {
    const { remover, change, register, record } = await setUp();
    const id = await register(CAR);
    expect((await change(remover, id, 1, MIXED)).updated).toBe(true);
    const once = await record(id);
    for (const version of [1, 2]) {
      expect((await change(remover, id, version, MIXED)).updated).toBe(false);
    }
    expect(await record(id)).toEqual(once);
    expect(once.deadlines).toHaveLength(2);
    expect(once.payments).toHaveLength(2);
    expect(once.history).toHaveLength(4);
    expect(once.history?.at(-1)).toMatchObject({ amount: 50_000, paymentId: P1 });
  });

  it('同じ版への同じ更新が、書く直前に割り込んでも、1 回分しか進まない', async () => {
    const made = await setUp();
    const { editor, remover, change, register, record } = made;
    const id = await register(CAR);
    const input = { renew: { deadlineId: D1, dueOn: '2029-01-31' } };
    beforeWrite(made, async () => {
      await change(remover, id, 1, input);
    });
    const late = await change(editor, id, 1, input);
    expect(late.updated).toBe(false);
    expect((await record(id)).history).toHaveLength(3);
    expect((await record(id)).deadlines?.[0]).toMatchObject({ dueOn: '2029-01-31' });
  });

  it('同じ版への 2 つの更新を同時に送っても、片方だけが書かれる', async () => {
    const { editor, remover, register, record } = await setUp();
    for (const second of ['2029-01-31', '2031-01-31']) {
      const id = await register(CAR);
      const results = await Promise.all(
        [
          [editor, '2029-01-31'],
          [remover, second],
        ].map(([agent, dueOn]) =>
          (agent as Agent).read<Written>('update_product', {
            ...{ id, version: 1 },
            renew: { deadlineId: D1, dueOn },
          }),
        ),
      );
      expect(results.filter(({ updated }) => updated)).toHaveLength(1);
      const written = await record(id);
      expect(written.history).toHaveLength(3);
      expect(['2029-01-31', second]).toContain(written.deadlines?.[0]?.dueOn);
    }
  });
});

describe('古い記録と、まとまって上限を超えた記録', () => {
  const ODD = {
    kind: 'ship',
    name: '架空の船',
    deadlines: [
      { id: D1, name: 'a', action: 'renew', dueOn: '2027-01-31', months: 1e300 },
      { id: D2, name: 'b', action: 'later', dueOn: '1900-01-01', months: -5 },
      { id: uuid(3), name: 'c'.repeat(500), action: 'auto', dueOn: '1900-01-31', months: 0.5 },
    ],
    payments: [{ id: P1, name: 'p', deadlineId: ABSENT }],
    history: [
      { id: H1, on: '2026-01-01', paymentId: P1, amount: -1, every: 0 },
      { id: H2, on: '2999-01-01', paymentId: ABSENT, amount: 1e300, every: 1e9 },
    ],
  };

  it('知らない種類・動きと、範囲の外の値のある記録を、読んで直せる', async () => {
    const { editor, remover, change, register, record } = await setUp();
    const id = await register(ODD);
    expect(await editor.read('get_product', { id })).toMatchObject({
      deadlines: [{ action: 'renew' }, { action: 'end' }, { action: 'renew' }],
      payments: [{ id: P1, name: 'p' }],
    });
    await editor.read('find_products', { expiresWithinDays: 100 });
    expect(
      (await editor.result('update_product', { id, version: 1, payments: [{ id: P1, amount: 1 }] }))
        .text,
    ).toContain('amount と every を両方');
    await change(editor, id, 1, {
      renew: { deadlineId: D1, dueOn: '2028-01-31' },
      payments: [{ id: P1, name: 'q' }],
    });
    const written = await record(id);
    expect(written.kind).toBe('ship');
    expect(written.deadlines?.[0]).toMatchObject({ months: 12, dueOn: '2028-01-31' });
    expect(written.deadlines?.slice(1)).toEqual(ODD.deadlines.slice(1));
    // 切れた支払いの先は、そのまま
    expect(written.payments).toEqual([{ id: P1, name: 'q', deadlineId: ABSENT }]);
    await change(remover, id, 2, { removeDeadlineIds: [D1, D2, uuid(3)] });
    expect(await record(id)).not.toHaveProperty('deadlines');
  });

  it('上限を超えた記録は、直す・消すことはでき、足すことはできない', async () => {
    const { editor, remover, change, register, record } = await setUp();
    const many = <T>(length: number, of: (index: number) => T) =>
      Array.from({ length }, (_, i) => of(i));
    const id = await register({
      deadlines: many(30, (i) => ({
        ...CAR.deadlines[0],
        id: uuid(100 + i),
        name: `d${String(i)}`,
      })),
      payments: many(15, (i) => ({ id: uuid(200 + i), name: `p${String(i)}` })),
      history: many(90, (i) => ({
        ...{ id: uuid(300 + i), on: '2026-01-01', paymentId: uuid(200), amount: i, every: 1 },
      })),
    });
    await editor.read('get_product', { id });
    for (const [input, expected] of [
      [{ deadlines: [{ name: 'x', action: 'end', dueOn: '2027-01-01' }] }, '20 個まで'],
      [{ payments: [{ name: 'x', amount: 1, every: 1 }] }, '10 個まで'],
      [{ payments: [{ id: uuid(200), amount: 5000 }] }, '60 個まで'],
    ] as const) {
      const { text } = await editor.result('update_product', { id, version: 1, ...input });
      expect(text).toContain(expected);
    }
    await change(editor, id, 1, {
      deadlines: [{ id: uuid(100), name: 'y' }],
      payments: [{ id: uuid(201), name: 'z' }],
    });
    await change(remover, id, 2, { removeHistoryIds: many(60, (i) => uuid(300 + i)) });
    const written = await record(id);
    expect([written.deadlines?.length, written.payments?.length, written.history?.length]).toEqual([
      30, 15, 30,
    ]);
  });
});

describe('前からある引数だけの呼び出し', () => {
  it('足した項目のない記録を直しても、足した項目は増えない', async () => {
    const { remover, change, register, record } = await setUp();
    const id = await register({ name: '架空の扇風機' });
    await change(remover, id, 1, {
      ...{ maker: '架空電機', price: 100, note: 'メモ' },
      warranties: [{ type: 'maker', months: 12 }],
    });
    expect(Object.keys(await record(id)).sort()).toEqual(
      [
        ...['agent', 'documents', 'editedAt', 'format', 'maker', 'name'],
        ...['note', 'price', 'warranties'],
      ].sort(),
    );
  });

  it('足した項目のある記録を直しても、その項目は変わらない', async () => {
    const { editor, change, register, record } = await setUp();
    const fields = { ...CAR, disposal: { how: 'x' }, cancellation: {} };
    const id = await register(fields);
    await change(editor, id, 1, { model: 'A-1' });
    expect(await record(id)).toMatchObject(fields);
    expect((await record(id)).agent?.unchecked).toEqual(['model']);
  });
});

describe('料金', () => {
  const ADD = {
    kind: 'contract',
    name: '架空の大きな契約',
    deadlines: Array.from({ length: 20 }, (_, index) => ({
      ...{ name: `期限${String(index)}`, action: 'end', dueOn: '2027-01-01' },
    })),
    payments: Array.from({ length: 10 }, (_, index) => ({
      ...{ name: `支払い${String(index)}`, amount: 1, every: 1 },
    })),
    cancellation: { web: true },
  };

  it('期限と支払いがいくつあっても、書く行と、1 つの文に渡す値は増えない', async () => {
    const { DB, written } = meteredD1(env.DB);
    const { editor, change, record } = await setUp({ DB });
    const rowsOf = async (action: () => Promise<unknown>) => {
      const before = written();
      await action();
      return written() - before;
    };
    await editor.read('add_product', { name: '架空の加湿器' });
    let added: Written | undefined;
    expect(await rowsOf(async () => (added = await editor.read<Written>('add_product', ADD)))).toBe(
      10,
    );
    const id = added?.product.id ?? '';
    const { deadlines = [] } = await record(id);
    const input = {
      deadlines: deadlines.map((deadline) => ({ id: deadline.id, action: 'renew', months: 1 })),
      payments: (await record(id)).payments?.map((payment) => ({ id: payment.id, amount: 2 })),
    };
    expect(await rowsOf(() => change(editor, id, 1, input))).toBe(9);
    expect(await rowsOf(() => change(editor, id, 1, input))).toBe(2);
  });

  it('どの文に渡す値も、増えない', async () => {
    const made = await setUp();
    let most = 0;
    const { DB } = made.server.env;
    made.server.env.DB = {
      prepare: (query: string) => {
        const statement = DB.prepare(query);
        return {
          bind: (...values: unknown[]) => {
            most = Math.max(most, values.length);
            return statement.bind(...values);
          },
        };
      },
      batch: DB.batch.bind(DB),
    } as unknown as D1Database;
    await made.editor.read('add_product', { name: '架空の加湿器' });
    const small = most;
    most = 0;
    const { product } = await made.editor.read<Written>('add_product', ADD);
    await made.change(made.editor, product.id, 1, { name: '架空の契約' });
    expect(most).toBeLessThanOrEqual(small);
    expect(most).toBeLessThanOrEqual(100);
  });
});
