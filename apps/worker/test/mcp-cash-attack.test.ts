// 現金・預金を、壊しにいく側から確かめる (許可の漏れ・競合・変な記録・番号の抜け道)。値は架空のもの
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { addShared, allowVault, connectShared } from './support/agent-shared.ts';
import { setUp as setUpHouse } from './support/household.ts';
import {
  addProduct,
  Agent,
  beforeWrite,
  connect,
  newProduct,
  openRecord,
  sealProduct,
  setUp,
} from './support/mcp.ts';

// テストの「今日」は 2026-12-26 (日本の 12 時)
const HOUR = 60 * 60_000;
const NOW = Date.UTC(2026, 11, 26, 3);
const balance = (on: string, amount: number, checkedAt = NOW - 25 * 24 * HOUR) => ({
  ...{ on, amount, checkedAt },
});
const CASH = {
  ...{ format: 5, kind: 'asset', name: 'ゆきだるま口座' },
  asset: { type: 'cash', holder: 'みお' },
  balances: [balance('2026-12-01', 731_113)],
};
/** この版が読めないか、組み合わせのおかしい現金・預金の記録 */
const SHAPES: Record<string, object> = {
  普通: CASH,
  新しい版: { ...CASH, format: 6 },
  版が違う: { ...CASH, format: 1 },
  版がドル: { ...CASH, format: 2 },
  残高が文字: { ...CASH, balances: [{ on: '2026-12-01', amount: '731113', checkedAt: 1 }] },
  持ち分もある: { ...CASH, lots: [{ id: '000000000001', quantity: 3, cost: 7 }] },
  手放した: { ...CASH, disposedOn: '2026-12-20' },
};
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const balanceUpdate = { balance: 1, balanceOn: '2026-12-26' };

async function start(fields: object = CASH) {
  const made = await setUp();
  const id = await addProduct(made.library, made.account, fields);
  const update = async (input: object) =>
    (await made.agent.result('update_assets', { updates: [{ id, ...input }] })).text;
  return { ...made, id, update, saved: () => openRecord(made.account, id) };
}
const version = (id: string) =>
  env.DB.prepare('SELECT version FROM products WHERE id = ?').bind(id).first<number>('version');

const calls = (id: string) =>
  [
    ['find_products', { kind: 'asset' }],
    ['find_products', { query: 'ゆきだるま' }],
    ['get_product', { id }],
    ['record_care', { id, on: '2026-12-26', name: '掃除' }],
    ['record_fuel', { id, liters: 1 }],
    ['record_stock', { id, quantity: 1 }],
    ['record_stock_split', { id, from: 1, to: 2, on: '2026-12-01' }],
    ['set_fund_plan', { id, monthly: { day: 1, amount: 1000, from: '2026-12' } }],
    ['update_assets', { updates: [{ id, dividends: [{ amount: 1, month: 3 }] }] }],
    ['update_assets', { updates: [{ id, ratePercent: 1 }] }],
    ['update_assets', { updates: [{ id, price: 1, priceOn: '2026-12-26', priceChecked: true }] }],
    ['update_assets', { updates: [{ id, earningsUndecided: true }] }],
    ['update_assets', { updates: [{ id, currency: 'usd', ...balanceUpdate }] }],
    ['list_stale_assets', {}],
  ] as const;

describe.each(['prices', 'none'] as const)('範囲が %s のトークン', (assetScope) => {
  it.each(Object.keys(SHAPES))('%s の記録があっても、ないときと同じ答え', async (shape) => {
    const made = await start(SHAPES[shape]);
    const agent = new Agent(
      made.server,
      (await connect(made.browser, made.account, { assetScope, canDelete: true })).text,
    );
    const run = async (id: string) => {
      const found = [];
      for (const [tool, input] of calls(id)) {
        found.push([tool, (await agent.result(tool, input)).text.replace(UUID, 'ID')]);
      }
      return found;
    };
    const real = await run(made.id);
    expect(await version(made.id)).toBe(1);
    expect(JSON.stringify(real)).not.toMatch(/731113|731,113|みお|unreadable\\?":/);
    await env.DB.prepare('DELETE FROM products WHERE id = ?').bind(made.id).run();
    expect(await run(crypto.randomUUID())).toEqual(real);
  });

  it('同じ名前のものを足しても、似たものとして現金を挙げない', async () => {
    const made = await start();
    const agent = new Agent(
      made.server,
      (await connect(made.browser, made.account, { assetScope })).text,
    );
    const add = async () => {
      const added = [];
      for (const input of [
        { name: CASH.name },
        { kind: 'asset', name: CASH.name, asset: { type: 'cash', ...balanceUpdate } },
      ]) {
        added.push((await agent.result('add_product', input)).text.replace(UUID, 'ID'));
      }
      return added;
    };
    const real = await add();
    expect(real[0]).toContain('"added":true');
    await env.DB.prepare('DELETE FROM products').run();
    expect(await add()).toEqual(real);
  });

  it('共有の保管庫の現金も、あるかどうかを返さず、書かせない', async () => {
    const { owner } = await setUpHouse(2);
    await owner.create();
    await allowVault(owner);
    const id = await addShared(owner, CASH);
    const agent = await connectShared(owner, { assetScope, canDelete: true });
    const run = async (target: string) => {
      const found = [];
      for (const [tool, input] of calls(target)) {
        const result = await agent.result(tool, { vault: owner.vault, ...input });
        found.push([tool, result.text.replace(UUID, 'ID')]);
      }
      return found;
    };
    const real = await run(id);
    expect(await version(id)).toBe(1);
    expect(JSON.stringify(real)).not.toMatch(/731113|731,113|みお/);
    await env.DB.prepare('DELETE FROM products WHERE id = ?').bind(id).run();
    expect(await run(crypto.randomUUID())).toEqual(real);
  });
});

describe('書く直前に、ほかの端末が変えていた', () => {
  const rewrite = async (
    made: Awaited<ReturnType<typeof start>>,
    fields: object,
    from: number,
  ): Promise<void> => {
    const record = await sealProduct(made.account, made.id, newProduct(fields), from + 1);
    await made.library.write(made.id, from, { record });
  };

  it('後の日の残高が入っていたら、上書きせずに断り、その残高を返す', async () => {
    const made = await start();
    const theirs = [...CASH.balances, balance('2026-12-26', 555, NOW)];
    beforeWrite(made, () => rewrite(made, { ...CASH, balances: theirs }, 1));
    const text = await made.update({ balance: 999, balanceOn: '2026-12-20' });
    expect(text).toContain('"lastBalance":{"amount":555,"on":"2026-12-26"}');
    expect((await made.saved()).balances).toEqual(theirs);
    expect(await version(made.id)).toBe(2);
  });

  it('同じ日の残高が入っていたら、後で確かめたほうにして、前の残高として返す', async () => {
    const made = await start();
    const theirs = [...CASH.balances, balance('2026-12-26', 555, NOW + 5000)];
    beforeWrite(made, (attempt) =>
      attempt === 1 ? rewrite(made, { ...CASH, balances: theirs }, 1) : Promise.resolve(),
    );
    const text = await made.update({ balance: 999, balanceOn: '2026-12-26' });
    expect(text).toContain('"previous":{"amount":555,"on":"2026-12-26"},"change":444');
    expect((await made.saved()).balances).toEqual([
      ...CASH.balances,
      balance('2026-12-26', 999, NOW + 5001),
    ]);
  });

  it('手放されていたら書かない', async () => {
    const made = await start();
    beforeWrite(made, () => rewrite(made, { ...CASH, disposedOn: '2026-12-26' }, 1));
    expect(await made.update(balanceUpdate)).toContain('"updated":false');
    expect((await made.saved()).balances).toEqual(CASH.balances);
  });

  it('読み直すたびに変わっていたら、あきらめて、端末の残高を残す', async () => {
    const made = await start();
    const other = (amount: number) => [...CASH.balances, balance('2026-12-02', amount)];
    beforeWrite(made, (attempt) => rewrite(made, { ...CASH, balances: other(attempt) }, attempt));
    expect(await made.update(balanceUpdate)).toContain('"updated":false');
    expect((await made.saved()).balances).toEqual(other(2));
  });
});

describe('いっぱいの記録と、おかしな記録', () => {
  it('40 個あるところに足すと、40 個のまま、新しいものが残る', async () => {
    const full = Array.from({ length: 40 }, (_, index) =>
      balance(new Date(Date.UTC(2023, index, 28)).toISOString().slice(0, 10), index),
    );
    const made = await start({ ...CASH, balances: full });
    expect(await made.update({ balance: 40, balanceOn: '2026-12-26' })).toContain('"change":1');
    const saved = await made.saved();
    expect(saved.balances).toHaveLength(40);
    expect(saved.balances?.[0]).toEqual(full[1]);
    expect(saved.balances?.at(-1)).toMatchObject({ on: '2026-12-26', amount: 40 });
    expect(saved.agent?.unchecked).toEqual(['balance:2026-12-26']);
  });

  it('先の日付の残高があっても、今日の分を入れられ、先のものは残る', async () => {
    const later = balance('2027-01-09', 5, NOW);
    const made = await start({ ...CASH, balances: [...CASH.balances, later] });
    const text = await made.update(balanceUpdate);
    expect(text).toContain('"previous":{"amount":731113,"on":"2026-12-01"}');
    expect((await made.saved()).balances).toContainEqual(later);
  });

  it('持ち分や値段も入った記録は、残高だけを見せ、入れても持ち分を消さない', async () => {
    const extra = {
      lots: [{ id: '000000000001', quantity: 100, cost: 2000 }],
      quotes: [{ on: '2026-12-25', price: 2650, checkedAt: NOW }],
    };
    const made = await start({ ...CASH, ...extra });
    const shown = await made.agent.read<object>('get_product', { id: made.id });
    expect(shown).toMatchObject({ total: { value: 731_113 } });
    expect(shown).not.toHaveProperty('lots');
    expect(shown).not.toHaveProperty('quote');
    await made.update(balanceUpdate);
    expect(await made.saved()).toMatchObject(extra);
  });

  it('小数や負の残高は、見せず、前の残高にも使わない', async () => {
    const bad = [balance('2026-12-10', -5), balance('2026-12-11', 0.5)];
    const made = await start({ ...CASH, balances: [...CASH.balances, ...bad] });
    const shown = await made.agent.read<object>('get_product', { id: made.id });
    expect(shown).toMatchObject({ balance: { amount: 731_113 }, total: { value: 731_113 } });
    expect(await made.update(balanceUpdate)).toContain('"previous":{"amount":731113,');
  });

  it.each(['版が違う', '版がドル', '新しい版'])('%s の記録には書かない', async (shape) => {
    const made = await start(SHAPES[shape]);
    expect(await made.update(balanceUpdate)).toContain('"updated":false');
    expect(await version(made.id)).toBe(1);
  });

  it('エージェントが直しても、残しても、版は 5 のまま', async () => {
    const made = await start();
    await made.update(balanceUpdate);
    const change = { id: made.id, version: 2, note: '毎月の分', disposedOn: '2026-12-26' };
    expect((await made.agent.result('update_product', change)).text).toContain('"updated":true');
    expect((await made.saved()).format).toBe(5);
  });
});

describe('口座番号らしい数字', () => {
  const NUMBERS = [
    '1234567',
    '123 456',
    '１２３ー４５６７',
    '12\u200b34\u200b567',
    '支店 001 (7654321)',
    '12\n34567',
    '١٢٣٤٥٦',
  ];
  const fields = [
    ['name', (text: string) => ({ name: text })],
    ['nickname', (text: string) => ({ nickname: text })],
    ['note', (text: string) => ({ note: text })],
    ['持ち主', (text: string) => ({ asset: { holder: text } })],
  ] as const;

  it.each(fields)('直すときの %s でも断る', async (_, of) => {
    const made = await start();
    for (const number of NUMBERS) {
      const input = { id: made.id, version: 1, ...of(number) };
      const { text } = await made.agent.result('update_product', input);
      expect([number, text.includes('"updated":true')]).toEqual([number, false]);
    }
    expect(await version(made.id)).toBe(1);
  });

  it.each(fields)('足すときの %s でも断る', async (_, of) => {
    const made = await start();
    for (const number of NUMBERS) {
      const more = of(number) as { asset?: object };
      const input = {
        ...{ kind: 'asset', name: '積立', ...more },
        asset: { type: 'cash', ...more.asset },
      };
      const { text } = await made.agent.result('add_product', input);
      expect([number, text.includes('"added":true')]).toEqual([number, false]);
    }
    const count = env.DB.prepare('SELECT COUNT(*) AS count FROM products');
    expect(await count.first('count')).toBe(1);
  });
});
