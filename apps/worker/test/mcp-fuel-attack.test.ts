// エージェントの書き込みで 31 KiB を超えるときに、古い給油をまとめること。中身は架空のもの
import { type Fill, MAX_LIVE_RECORD_BYTES, type Product } from '@torisetsu/domain/library';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { addProduct, Agent, connect, newProduct, openRecord, setUp } from './support/mcp.ts';

const vehicleNumbers = { plate: '架空 300 あ 98-76', chassis: 'ZZZ99-7654321' };
const OIL = '00000000000a';
const fills = Array.from({ length: 30 }, (_, index) => ({
  id: `f${String(index).padStart(11, '0')}`,
  on: `2026-10-${String(index + 1).padStart(2, '0')}`,
  ...{ price: 6543, quantity: 38.52, odometer: 1000 + index * 300 },
  ...{ shop: 'ほしぞら商店', note: 'QQ-FUEL' },
})) as Fill[];
const SECRET = /fuelYears|fuelFolded|98-76|ZZZ99/;
const size = (value: object) => new TextEncoder().encode(JSON.stringify(value)).length + 29;

/** 給油 30 回の車を、上限まであと `free` バイトの大きさで置く */
async function start(free: number, fields: object = {}) {
  const made = await setUp();
  const { server, browser, account, library } = made;
  const agent = new Agent(server, (await connect(browser, account, { canDelete: true })).text);
  const car = {
    ...{ kind: 'car', name: '架空の車', vehicleNumbers, care: [{ id: OIL, name: '洗車' }] },
    fuel: fills,
    // 前にエージェントが足して、まだ確かめていない給油
    agent: { name: 'お手伝い', at: 1, action: 'edited', unchecked: [`fuel:${fills[0]?.id ?? ''}`] },
    ...fields,
  };
  const filler = 'x'.repeat(MAX_LIVE_RECORD_BYTES - free - size(newProduct({ ...car, later: '' })));
  const id = await addProduct(library, account, { ...car, later: filler });
  return { ...made, agent, id };
}

function expectFolded(product: Product) {
  const listed = product.fuel?.length ?? 0;
  const counted = (product.fuelYears ?? []).reduce((sum, { count }) => sum + count, 0);
  expect(listed).toBeLessThan(30);
  expect(listed).toBeGreaterThanOrEqual(10);
  expect(listed + counted).toBe(30);
  expect(product.agent?.unchecked).not.toContain(`fuel:${fills[0]?.id ?? ''}`);
  expect(product.vehicleNumbers).toEqual(vehicleNumbers);
}

const storedBytes = async (id: string) => {
  const row = await env.DB.prepare('SELECT record FROM products WHERE id = ?')
    .bind(id)
    .first<{ record: string }>();
  return Uint8Array.fromBase64(row?.record ?? '', { alphabet: 'base64url' }).length;
};

describe('給油のある車に、エージェントが書く', () => {
  it('update_product で超えるなら、まとめて書き、番号は残り、答えには直近の 10 回だけが出る', async () => {
    const { agent, account, id } = await start(200);
    const answer = await agent.result('update_product', {
      id,
      version: 1,
      note: 'メモ'.repeat(200),
    });
    expect(answer.isError).toBe(false);
    expect(answer.text).toContain('"updated":true');
    expect(answer.text).not.toMatch(SECRET);
    expectFolded(await openRecord(account, id));
    expect(await storedBytes(id)).toBeLessThanOrEqual(MAX_LIVE_RECORD_BYTES);
    expect((await agent.result('get_product', { id })).text).not.toMatch(SECRET);
    expect((await agent.result('find_products', {})).text).not.toMatch(SECRET);
    const { fuel } = await agent.read<{ fuel: Fill[] }>('get_product', { id });
    expect(fuel.map((fill) => fill.on)).toEqual(
      fills
        .map(({ on }) => on)
        .slice(-10)
        .reverse(),
    );
    // 店とメモでは、メンテと同じく見つかる
    expect((await agent.result('find_products', { query: 'QQ-FUEL' })).text).toContain(id);
  });

  it('record_care で超えるなら、まとめて記録する', async () => {
    const { agent, account, id } = await start(30);
    const answer = await agent.result('record_care', { id, taskId: OIL, price: 500 });
    expect(answer.isError).toBe(false);
    expect(answer.text).toContain('"recorded":true');
    expect(answer.text).not.toMatch(SECRET);
    const product = await openRecord(account, id);
    expectFolded(product);
    expect(product.careLog).toHaveLength(1);
    expect(await storedBytes(id)).toBeLessThanOrEqual(MAX_LIVE_RECORD_BYTES);
  });

  it('番号のない車でも、番号の分を空けてまとめる', async () => {
    const { agent, account, id } = await start(250, { vehicleNumbers: undefined });
    const answer = await agent.result('update_product', { id, version: 1, maker: '架空社' });
    expect(answer.isError).toBe(false);
    expect((await openRecord(account, id)).fuel?.length).toBeLessThan(30);
    expect(await storedBytes(id)).toBeLessThanOrEqual(MAX_LIVE_RECORD_BYTES - 300);
  });

  it('10 回までまとめても収まらなければ、断って、給油も版も変えない', async () => {
    // 10 回の分を引いても入らないように、まとめられる量を超える長さを足す
    const { agent, account, id } = await start(10, { fuel: fills.slice(0, 11) });
    const answer = await agent.result('update_product', {
      id,
      version: 1,
      note: 'あ'.repeat(2000),
    });
    expect(answer.isError).toBe(true);
    expect(answer.text).not.toMatch(SECRET);
    const product = await openRecord(account, id);
    expect(product.fuel).toEqual(fills.slice(0, 11));
    expect(product.fuelYears).toBeUndefined();
    expect(product.vehicleNumbers).toEqual(vehicleNumbers);
  });

  it('消して戻しても、給油と番号が残る', async () => {
    const { agent, account, id } = await start(2000);
    expect(
      (await agent.result('delete_product', { id, version: 1, name: '架空の車' })).isError,
    ).toBe(false);
    const product = await openRecord(account, id);
    expect(product.fuel).toEqual(fills);
    expect(product.vehicleNumbers).toEqual(vehicleNumbers);
  });
});
