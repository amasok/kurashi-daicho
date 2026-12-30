// ナンバーと車台番号を、失敗や重なりの答えと、共有の保管庫から引き出そうとする (docs/care.md)。中身は架空のもの
import { importVaultKey, recordKeyFromVaultKey } from '@torisetsu/crypto';
import { describe, expect, it } from 'vitest';
import { openProduct } from '../src/contexts/agent/application/records.ts';
import { addShared, openShared, setUpShared } from './support/agent-shared.ts';
import { seal } from './support/household.ts';
import { Library } from './support/library.ts';
import {
  addProduct,
  Agent,
  beforeWrite,
  connect,
  current,
  newProduct,
  openRecord,
  sealProduct,
  setUp,
} from './support/mcp.ts';

const PLATE = '架空 300 あ 98-76';
const CHASSIS = 'ZZZ99-7654321';
const vehicleNumbers = { plate: PLATE, chassis: CHASSIS, later: 'QQ-LATER' };
const SECRET = /98-76|ZZZ99|7654321|QQ-LATER|vehicleNumbers|plate|chassis/;
const TASK = '000000000001';
const car = {
  ...{ kind: 'car', name: '架空の車', vehicleNumbers },
  vehicle: { color: '白' },
  care: [{ id: TASK, name: '洗車' }],
  careLog: [{ id: '000000000002', taskId: TASK, on: '2026-01-31' }],
  fuel: [{ id: '000000000003', on: '2026-01-31', price: 100, quantity: 1, odometer: 500 }],
};

async function start(fields: object = {}, permissions: Parameters<typeof connect>[2] = {}) {
  const { server, browser, account, library } = await setUp();
  const made = await connect(browser, account, { canDelete: true, ...permissions });
  const agent = new Agent(server, made.text);
  const id = await addProduct(library, account, { ...car, ...fields });
  return { server, agent, account, library, id };
}

/** どの道具も、成功と失敗の両方で呼ぶ */
const calls = (id: string, extra: object): readonly (readonly [string, object])[] => [
  ['find_products', { ...extra }],
  ['find_products', { ...extra, kind: 'car', query: '架空' }],
  ['get_product', { ...extra, id }],
  ['get_product', { ...extra, id: crypto.randomUUID() }],
  ['record_purchase', { ...extra, id, price: 100 }],
  ['record_purchase', { ...extra, name: '架空の車', price: 100 }],
  ['record_purchase', { ...extra, name: '架空の車両', price: 100 }],
  ['record_stock', { ...extra, id, quantity: 1 }],
  ['record_stock', { ...extra, name: '架空の車', quantity: 1 }],
  ['record_care', { ...extra, name: '架空の車', task: '洗' }],
  ['record_care', { ...extra, name: '架空の車', task: 'オイル交換' }],
  ['record_care', { ...extra, name: '架空の車', taskId: TASK, on: '2026-01-31' }],
  ['record_care', { ...extra, name: '架空の車両', taskId: TASK }],
  ['record_care', { ...extra, id: crypto.randomUUID(), taskId: TASK }],
  ['record_care', { ...extra, id, taskId: TASK, vehicleNumbers }],
  ['record_fuel', { ...extra, name: '架空の車', price: 100, on: '2026-01-31' }],
  ['record_fuel', { ...extra, name: '架空の車', price: 200, odometer: 1 }],
  ['record_fuel', { ...extra, name: '架空の車両', price: 200 }],
  ['record_fuel', { ...extra, id, price: 200, vehicleNumbers }],
  ['add_product', { ...extra, name: '架空の車', kind: 'car' }],
  ['add_product', { ...extra, name: '架空の車2', kind: 'car', vehicleNumbers }],
  ['update_product', { ...extra, id, version: 9, maker: '古い版' }],
  ['update_product', { ...extra, id, version: 1, purchasedOn: '2026-02-30' }],
  ['update_product', { ...extra, id, version: 1, vehicleNumbers: { plate: '0' } }],
  ['update_product', { ...extra, id, version: 1, standard: { quantity: 1 } }],
  ['update_product', { ...extra, id, version: 1, stocks: [{ id: TASK, quantity: 1 }] }],
  ['update_product', { ...extra, id, version: 1, removeLinkIds: [crypto.randomUUID()] }],
  ['update_product', { ...extra, id, version: 1, vehicle: { plate: '0', chassis: '0' } }],
  ['update_product', { ...extra, id, version: 1, maker: '架空社', vehicle: { color: '青' } }],
  ['update_product', { ...extra, id, version: 1, fuel: [{ id: 'ffffffffffff', price: 1 }] }],
  ['update_product', { ...extra, id, version: 1, maker: '架空社' }],
  ['list_stale_assets', { ...extra }],
  ['update_assets', { ...extra, updates: [{ id, price: 1, priceOn: '2026-01-31' }] }],
  ['update_prices', { ...extra, prices: [{ id, price: 1, priceOn: '2026-01-31' }] }],
  ['delete_product', { ...extra, id, version: 1, name: '架空の車' }],
  ['delete_product', { ...extra, id, version: 2, name: '違う名前' }],
  ['delete_product', { ...extra, id, version: 2, name: '架空の車' }],
  ['record_care', { ...extra, id, taskId: TASK }],
  ['record_fuel', { ...extra, id, price: 100 }],
  ['record_trade', { ...extra, id, kind: 'buy', quantity: 1, price: 1 }],
  ['record_trade', { ...extra, name: '架空の車', kind: 'sell', quantity: 1, price: 1 }],
  ['record_stock_split', { ...extra, id, on: '2026-01-31', from: 1, to: 2, checked: true }],
  ['record_stock_split', { ...extra, name: '架空の車', on: '2026-01-31', from: 1, to: 2 }],
  ['set_fund_plan', { ...extra, id, monthly: { amount: 1, day: 1 } }],
  ['set_fund_plan', { ...extra, name: '架空の車', monthly: { amount: 1, day: 1 } }],
  ['delete_product', { ...extra, id, version: 3, name: '架空の車' }],
  ['update_product', { ...extra, id, version: 3, maker: '消した後' }],
  ['get_product', { ...extra, id }],
];

async function answersOf(agent: Agent, id: string, extra: object = {}) {
  const texts: string[] = [];
  for (const [name, input] of calls(id, extra)) {
    texts.push(await (await agent.call(name, input)).text());
  }
  return texts;
}

describe('番号を引き出す', () => {
  it('道具の並びは、ここで呼んでいるものだけ', async () => {
    const { agent } = await start();
    const response = await agent.send(...current('tools/list'));
    const { result } = await response.json<{ result: { tools: { name: string }[] } }>();
    const names = result.tools.map(({ name }) => name).sort();
    expect(names).toEqual([...new Set(calls('', {}).map(([name]) => name))].sort());
    expect(JSON.stringify(result)).not.toMatch(/vehicleNumbers|chassis/);
  });

  it('自分の保管庫。どの答えにも出ず、直して消した後も、暗号の中に残る', async () => {
    const { agent, account, id } = await start();
    for (const text of await answersOf(agent, id)) expect(text).not.toMatch(SECRET);
    const record = await openRecord(account, id);
    expect(record).toMatchObject({ maker: '架空社', vehicleNumbers });
    expect(record.deletedAt).toBeDefined();
  });

  it('追加の許可だけのトークンの、断る答えにも出ない', async () => {
    const { agent, account, id } = await start({}, { canDelete: false });
    for (const text of await answersOf(agent, id)) expect(text).not.toMatch(SECRET);
    expect((await openRecord(account, id)).vehicleNumbers).toEqual(vehicleNumbers);
  });

  it('共有の保管庫。どの答えにも出ず、暗号の中に残る', async () => {
    const { agent, owner, vault } = await setUpShared();
    const id = await addShared(owner, car);
    const texts = await answersOf(agent, id, { vault });
    for (const text of texts) expect(text).not.toMatch(SECRET);
    // 共有の保管庫を、実際に読み書きできている
    expect(texts[2]).toContain('架空の車');
    expect(await openShared(owner, id)).toMatchObject({ maker: '架空社', vehicleNumbers });
  });

  it('書く途中で 2 回続けて変わると、書かずに断り、番号は出ない', async () => {
    const { server, agent, account, library, id } = await start();
    beforeWrite({ server }, async (attempt) => {
      const changed = newProduct({ ...car, note: String(attempt) });
      const record = await sealProduct(account, id, changed, attempt + 1);
      await library.write(id, attempt, { record });
    });
    const { text, isError } = await agent.result('update_product', {
      ...{ id, version: 1, maker: '架空社' },
    });
    expect(text).not.toMatch(SECRET);
    expect([isError, text]).toEqual([false, expect.stringContaining('"updated":false')]);
    expect((await openRecord(account, id)).vehicleNumbers).toEqual(vehicleNumbers);
  });

  it('書く途中で人が番号を消したら、戻さない', async () => {
    const { server, agent, account, library, id } = await start();
    beforeWrite({ server }, async (attempt) => {
      if (attempt > 1) return;
      const record = await sealProduct(
        account,
        id,
        newProduct({ ...car, vehicleNumbers: undefined }),
        2,
      );
      await library.write(id, 1, { record });
    });
    await agent.result('delete_product', { id, version: 1, name: '架空の車' });
    expect(await openRecord(account, id)).not.toHaveProperty('vehicleNumbers');
  });

  it('大きすぎて断る答えにも出ず、記録は変わらない', async () => {
    const { agent, account, id } = await start({ future: 'a'.repeat(30_900) });
    const { text, isError } = await agent.result('update_product', {
      ...{ id, version: 1, maker: '長'.repeat(100), model: '長'.repeat(100) },
      links: Array.from({ length: 5 }, () => ({
        ...{ type: 'other', name: '長'.repeat(40), url: `https://example.com/${'a'.repeat(200)}` },
      })),
    });
    expect(text).not.toMatch(SECRET);
    expect([isError, text]).toEqual([true, expect.stringContaining('多すぎます')]);
    expect((await openRecord(account, id)).vehicleNumbers).toEqual(vehicleNumbers);
  });

  /** 入る大きさの境目を、番号のある車とない車で比べる */
  it('記録できる大きさが、番号があってもなくても同じ', async () => {
    const { agent, account, library } = await start();
    const longest = { plate: '"'.repeat(39) + '長', chassis: '長'.repeat(40) };
    const add = (fields: object, length: number) =>
      addProduct(library, account, { ...car, ...fields, future: 'a'.repeat(length) });
    const answerOf = async (fields: object, length: number) => {
      const id = await add(fields, length);
      const input = { id, taskId: TASK };
      const { text } = await agent.result('record_care', input);
      return text;
    };
    const plain = { vehicleNumbers: undefined };
    // 番号のない車で、入る最大の大きさを探す
    let [low, high] = [30_000, 31_700];
    while (high - low > 1) {
      const middle = Math.floor((low + high) / 2);
      if ((await answerOf(plain, middle)).includes('"recorded":true')) low = middle;
      else high = middle;
    }
    for (const numbers of [vehicleNumbers, longest, { plate: '1' }]) {
      const fields = { vehicleNumbers: numbers };
      expect(await answerOf(fields, low)).toContain('"recorded":true');
      expect(await answerOf(fields, high)).toBe(await answerOf(plain, high));
    }
  });

  it.each([
    ['番号の形が違う', { vehicleNumbers: { plate: 9876, chassis: CHASSIS } }],
    ['ほかの項目の形が違う', { name: 5 }],
    ['車でないのに番号がある', { kind: 'product' }],
    ['手放した車', { disposedOn: '2026-12-01' }],
    ['知らない種類', { kind: 'boat' }],
  ])('%s記録でも出ない', async (_, fields) => {
    const { agent, id } = await start(fields);
    for (const text of await answersOf(agent, id)) expect(text).not.toMatch(SECRET);
  });

  it('共有の保管庫で、形の違う記録の番号も出ない', async () => {
    const { agent, owner, vault } = await setUpShared();
    const { keyVersion } = await owner.shared();
    const id = crypto.randomUUID();
    const json = JSON.stringify(newProduct({ ...car, name: 5 }));
    const key = await owner.vaultKey();
    const record = await seal(key, vault, 'product', id, json, 1, keyVersion);
    await new Library(owner.browser, vault).write(id, 0, { keyVersion, record });
    for (const text of await answersOf(agent, id, { vault })) expect(text).not.toMatch(SECRET);
  });

  it('開いた記録そのものに、番号がない。道具が何を返しても、出せない', async () => {
    const { account, id } = await start();
    const record = await sealProduct(account, id, newProduct(car));
    const key = await recordKeyFromVaultKey(await importVaultKey(account.vaultKey));
    type Args = Parameters<typeof openProduct>;
    const session = { vaultId: account.request.vault.id, showsPeople: false } as Args[0];
    const keys = { current: key, at: () => Promise.resolve(key) } as unknown as Args[1];
    const opened = await openProduct(
      ...([session, keys] as const),
      { id, version: 1, keyVersion: 1, record } as Args[2],
      undefined,
    );
    expect(opened).toMatchObject({ vehicle: { color: '白' } });
    expect(JSON.stringify(opened)).not.toMatch(SECRET);
  });
});
