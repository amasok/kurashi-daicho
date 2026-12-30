// 値段の記録 (docs/assets.md の「値段の記録」) を壊しにいくテスト。値は架空のもの
import { importVaultKey, priceSheetIds } from '@torisetsu/crypto';
import { newPriceSheet, type PriceSheet, withSheetPrices } from '@torisetsu/domain/library';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import type { Account } from './support/client.ts';
import {
  addProduct,
  Agent,
  beforeWrite,
  connect,
  newProduct,
  sealProduct,
  setUp,
} from './support/mcp.ts';

// テストの「今日」は 2026-12-26 (日本の 12 時)
const NOW = Date.UTC(2026, 11, 26, 3);
const DAY = 24 * 60 * 60_000;

interface Written {
  readonly written: number;
  readonly unchanged: number;
  readonly refused?: { readonly id: string; readonly last?: object; readonly message: string }[];
  readonly left?: string[];
}

const STOCK = {
  kind: 'asset',
  name: 'ほしぞら自動車',
  asset: { type: 'stock-jp', code: '0000' },
  lots: [
    { id: '000000000001', holder: 'はると', account: 'ひかり証券', quantity: 100, cost: 2000 },
  ],
  quotes: [{ on: '2026-12-24', price: 2650, checkedAt: NOW - 2 * DAY }],
};
const priceOf = (id: string, price = 2700, more: object = {}) => ({
  ...{ id, price, priceOn: '2026-12-25' },
  ...more,
});

async function sheetIds({ vaultKey }: Account, year = 2026) {
  const places = [0, 1, 2, 3].map((part) => ({ year, part }));
  return priceSheetIds(await importVaultKey(vaultKey), places);
}

/** @param ids 入れておく銘柄 */
function sheetOf(ids: readonly string[], price = 2660): PriceSheet {
  const quote = { on: '2026-12-24' as never, price, checkedAt: NOW - DAY };
  const made = withSheetPrices(
    newPriceSheet(2026, NOW - DAY),
    ids.map((id) => ({ id, unit: 'jpy 1', quote })),
    { name: '架空のお手伝いさん' },
    NOW - DAY,
  );
  return made ?? expect.fail('収まらない');
}

async function start() {
  const made = await setUp();
  const { account, library, agent, browser, server } = made;
  const add = (fields: object = STOCK) => addProduct(library, account, fields);
  const write = (prices: object[], by = agent) => by.read<Written>('update_prices', { prices });
  const priceIn = async (id: string) => {
    const detail = await agent.read<{ quote?: { price: number; on: string } }>('get_product', {
      id,
    });
    return detail.quote && [detail.quote.on, detail.quote.price];
  };
  const other = async (options: Parameters<typeof connect>[2]) =>
    new Agent(server, (await connect(browser, account, options)).text);
  const place = async (id: string, content: object | string) => {
    await library.write(id, 0, { record: await sealProduct(account, id, content) });
  };
  return { ...made, add, write, priceIn, other, place };
}

describe('確かめてから書くまでの間に変わる', () => {
  it('別のエージェントが update_assets で入れた値段が、前に読んだ update_prices に隠れない', async () => {
    const { add, write, priceIn, other, server } = await start();
    const second = await other({});
    const [a, b] = [await add(), await add()];
    await write([priceOf(b)]);
    server.time += 60_000;
    beforeWrite({ server }, async (attempt) => {
      if (attempt !== 1) return;
      server.time += 1000;
      await second.read('update_assets', { updates: [priceOf(a, 2800)] });
    });
    expect((await write([priceOf(a, 2700)])).written).toBe(1);
    expect(await priceIn(a)).toEqual(['2026-12-25', 2800]);
  });

  it('人が同じ日の値段を入れたら、人の値段が残る', async () => {
    const { add, write, priceIn, server, account, library } = await start();
    const [id, held] = [await add(), await add()];
    // 値段の記録があれば、製品が変わっても読み直さないので、呼んだときの時刻で書く
    await write([priceOf(held)]);
    server.time += 60_000;
    beforeWrite({ server }, async (attempt) => {
      if (attempt !== 1) return;
      const checkedAt = server.time + 1;
      const quotes = [...STOCK.quotes, { on: '2026-12-25', price: 2690, checkedAt }];
      const record = await sealProduct(account, id, newProduct({ ...STOCK, quotes }), 2);
      await library.write(id, 1, { record });
    });
    await write([priceOf(id, 2700)]);
    expect(await priceIn(id)).toEqual(['2026-12-25', 2690]);
  });

  it('通貨が変わったら、円の値段をドルとして見せない', async () => {
    const { add, write, priceIn, server, account, library } = await start();
    const id = await add({ ...STOCK, quotes: undefined });
    beforeWrite({ server }, async (attempt) => {
      if (attempt !== 1) return;
      const asset = { type: 'stock-foreign', typeChosen: true, currency: 'usd' };
      const changed = newProduct({ ...STOCK, format: 2, asset, quotes: undefined });
      await library.write(id, 1, { record: await sealProduct(account, id, changed, 2) });
    });
    await write([priceOf(id)]);
    expect(await priceIn(id)).toBeUndefined();
  });

  it('資産を見せなくされたら、書かない', async () => {
    const { add, write, agent, server } = await start();
    const id = await add();
    await write([priceOf(id)]);
    const versions = () => env.DB.prepare('SELECT sum(version) AS n FROM products').first('n');
    const before = await versions();
    server.time += DAY;
    beforeWrite({ server }, async () => {
      await env.DB.prepare("UPDATE agent_tokens SET asset_scope = 'none'").run();
    });
    const { isError, text } = await agent.result('update_prices', {
      prices: [priceOf(id, 2710)],
    });
    expect(isError).toBe(true);
    expect(text).not.toContain('2700');
    expect(await versions()).toBe(before);
  });
});

describe('時計のずれ', () => {
  it('消した印が 1 時間先までなら書けて見え、それより先なら断る', async () => {
    const { add, write, priceIn } = await start();
    const goneAt = (at: number) => ({
      ...{ ...STOCK, quotes: undefined },
      quotesGone: [{ on: '2026-12-25', at }],
    });
    const near = await add(goneAt(NOW + 60 * 60_000));
    const far = await add(goneAt(NOW + 60 * 60_000 + 1));
    const result = await write([priceOf(near), priceOf(far)]);
    expect([result.written, result.refused?.map(({ id }) => id)]).toEqual([1, [far]]);
    expect(await priceIn(near)).toEqual(['2026-12-25', 2700]);
  });
});

describe('見せる範囲', () => {
  it('「値段の更新だけ」には、どの断り方でも、値段のほかは返らない', async () => {
    const { add, write, other } = await start();
    const ids = [
      await add(),
      await add({ ...STOCK, disposedOn: '2026-12-01' }),
      await add({ ...STOCK, lots: [] }),
      await add(),
    ];
    const prices = await other({ assetScope: 'prices' });
    const { text } = await prices.result('update_prices', {
      prices: ids.map((id, index) => priceOf(id, index === 3 ? 90_000 : 2700)),
    });
    for (const secret of ['はると', 'ひかり証券', 'ほしぞら', '2000', 'quantity', 'lots']) {
      expect(text).not.toContain(secret);
    }
    // 持ち分のないものと手放したものは、この範囲には、ないのと同じ
    const { refused = [] } = await write([priceOf(ids[1] ?? ''), priceOf(ids[2] ?? '')], prices);
    for (const { message } of refused) expect(message).toContain('ありません');
    expect(refused).toHaveLength(2);
  });

  it('値段の記録の ID は、どの道具でも、ない ID と同じ答えになる', async () => {
    const { add, write, account, other } = await start();
    const id = await add();
    await write([priceOf(id)]);
    const [sheet = ''] = await sheetIds(account);
    const missing = crypto.randomUUID();
    for (const assetScope of ['all', 'prices', 'none'] as const) {
      const agent = await other({ assetScope, canDelete: true });
      const asks = (target: string) =>
        [
          ['get_product', { id: target }],
          ['update_product', { id: target, version: 1, name: '別' }],
          ['delete_product', { id: target, version: 1, name: '資産の値段（AI エージェント）' }],
          ['update_assets', { updates: [priceOf(target)] }],
          ['update_prices', { prices: [priceOf(target)] }],
          ['record_trade', { id: target, kind: 'buy', quantity: 1 }],
        ] as const;
      for (const [index, [tool, input]] of asks(sheet).entries()) {
        const found = await agent.result(tool, input);
        const none = await agent.result(tool, asks(missing)[index]?.[1]);
        const same = (text: string) => text.replaceAll(sheet, 'X').replaceAll(missing, 'X');
        expect([assetScope, tool, same(found.text)]).toEqual([assetScope, tool, same(none.text)]);
      }
    }
  });

  it('「見せない」の答えは、値段の記録があってもなくても同じ', async () => {
    const { add, write, other } = await start();
    const id = await add();
    await add({ name: '架空の加湿器' });
    const none = await other({ assetScope: 'none' });
    const answers = async () => [
      (await none.result('find_products', {})).text,
      (await none.result('list_stale_assets', {})).text,
      (await none.result('update_prices', { prices: [priceOf(id)] })).text,
    ];
    const before = await answers();
    await write([priceOf(id)]);
    expect(await answers()).toEqual(before);
    expect(before[2]).toContain('許していません');
  });
});

describe('大量の銘柄', () => {
  it('200 銘柄が入っている年は、201 個目を update_assets に回し、入っているものは書ける', async () => {
    const { add, write, priceIn, account, place, server } = await start();
    const [held, fresh] = [await add(), await add()];
    const ids = await sheetIds(account);
    for (const [part, sheetId] of ids.entries()) {
      const assets = Array.from({ length: 50 }, () => crypto.randomUUID());
      if (part === 3) assets[49] = held;
      await place(sheetId, sheetOf(assets));
    }
    server.time += 60_000;
    const result = await write([priceOf(fresh), priceOf(held)]);
    expect([result.written, result.left]).toEqual([1, undefined]);
    expect(result.refused?.map(({ id }) => id)).toEqual([fresh]);
    expect(result.refused?.[0]?.message).toContain('update_assets');
    expect(await priceIn(held)).toEqual(['2026-12-25', 2700]);
    expect(await priceIn(fresh)).toEqual(['2026-12-24', 2650]);
  });

  it('入っている記録がばらばらでも、left だけで呼び直して終わる', async () => {
    const { add, write, priceIn, account, place } = await start();
    const assets: string[] = [];
    for (let index = 0; index < 6; index += 1) assets.push(await add());
    const [a, b, c, d, e, f] = assets as [string, string, string, string, string, string];
    const ids = await sheetIds(account);
    const filler = Array.from({ length: 49 }, () => crypto.randomUUID());
    await place(ids[0] ?? '', sheetOf([...filler, a]));
    await place(ids[1] ?? '', sheetOf([b, c]));
    await place(ids[2] ?? '', sheetOf([d]));
    let rest = [f, a, d, e, b, c];
    let calls = 0;
    while (rest.length > 0 && calls < 10) {
      const { written, refused, left = [] } = await write(rest.map((id) => priceOf(id)));
      expect(written).toBeGreaterThan(0);
      expect(refused).toBeUndefined();
      rest = left;
      calls += 1;
    }
    expect(rest).toEqual([]);
    for (const id of assets) expect(await priceIn(id)).toEqual(['2026-12-25', 2700]);
  });

  it('日本の年が替わる瞬間をまたいでも、前の年の値段が見える', async () => {
    const { add, write, priceIn, server } = await start();
    const [a, b] = [await add(), await add()];
    server.time = Date.UTC(2026, 11, 31, 14, 59, 59);
    await write([priceOf(a, 2700, { priceOn: '2026-12-31' })]);
    server.time += 1000;
    await write([priceOf(b, 2710, { priceOn: '2026-12-31' })]);
    expect(await priceIn(a)).toEqual(['2026-12-31', 2700]);
    expect(await priceIn(b)).toEqual(['2026-12-31', 2710]);
  });
});

describe('おかしな入力', () => {
  it('形・日付・桁・通貨の違う引数は、何も書かずに断る', async () => {
    const { add, agent } = await start();
    const id = await add();
    for (const prices of [
      [priceOf(id, 0)],
      [priceOf(id, -1)],
      [priceOf(id, 1e30)],
      [{ ...priceOf(id), price: '2700' }],
      [priceOf(id, 2700, { priceOn: '2026-02-30' })],
      [priceOf(id, 2700, { priceOn: '2026-12-25T00:00:00Z' })],
      [priceOf(id, 2700, { currency: 'eur' })],
      [priceOf(id, 2700, { quantity: 1 })],
      [priceOf('__proto__')],
      [priceOf(id), priceOf(id.toUpperCase())],
      'all',
      null,
    ]) {
      const { text } = await agent.result('update_prices', { prices });
      expect([prices, text]).not.toEqual([prices, expect.stringContaining('"written": 1')]);
    }
    expect(
      await env.DB.prepare('SELECT count(*) AS n FROM products WHERE vault_id != ?')
        .bind('')
        .first('n'),
    ).toBe(1);
  });

  it('2000 年より前の日付は update_assets に回し、2000-01-01 は読み返せる', async () => {
    const { add, write, priceIn } = await start();
    const [old, oldest] = [
      await add({ ...STOCK, quotes: undefined }),
      await add({ ...STOCK, quotes: undefined }),
    ];
    const result = await write([
      priceOf(old, 10, { priceOn: '1999-12-31' }),
      priceOf(oldest, 10, { priceOn: '2000-01-01' }),
    ]);
    expect(result.written).toBe(1);
    expect(result.refused?.map(({ id }) => id)).toEqual([old]);
    expect(await priceIn(oldest)).toEqual(['2000-01-01', 10]);
  });

  const BROKEN: readonly (readonly [string, (id: string) => string])[] = [
    ['JSON でない', () => 'ではない'],
    ['配列', () => '[]'],
    ['種類だけ', () => '{"kind":"prices"}'],
    ['新しい形', (id) => JSON.stringify({ ...sheetOf([id]), format: 4 })],
    ['agents が配列でない', (id) => JSON.stringify({ ...sheetOf([id]), agents: {} })],
    ['prices が配列', (id) => JSON.stringify({ ...sheetOf([id]), prices: [] })],
    [
      '__proto__ のキーと、おかしな日付と番号',
      (id) =>
        JSON.stringify(sheetOf([id])).replace(
          '"prices":{',
          '"prices":{"__proto__":{"unit":"jpy 1","agent":1e300,"quotes":[[1e300,1,1],[991399,1,1]]},',
        ),
    ],
  ];

  it.each(BROKEN)('壊れた値段の記録 (%s) があっても、表示と道具が動く', async (_, content) => {
    const { add, write, priceIn, agent, account, place, server } = await start();
    const id = await add();
    const [first = ''] = await sheetIds(account);
    await place(first, content(id));
    expect((await agent.read('find_products', { kind: 'asset' })).products).toHaveLength(1);
    server.time += 60_000;
    expect((await write([priceOf(id)])).written).toBe(1);
    expect(await priceIn(id)).toEqual(['2026-12-25', 2700]);
  });
});

it('大きすぎる数の値段が 1 つ混じっても、書いた後に、ほかの銘柄の値段が消えない', async () => {
  const { add, write, priceIn, account, place, server } = await start();
  const [kept, broken, fresh] = [await add(), await add(), await add()];
  const [first = ''] = await sheetIds(account);
  const sheet = JSON.stringify(sheetOf([kept, broken], 2661));
  const at = sheet.indexOf(`"${broken}"`);
  await place(first, sheet.slice(0, at) + sheet.slice(at).replace('2661', '1e999'));
  expect(await priceIn(kept)).toEqual(['2026-12-24', 2661]);
  server.time += 60_000;
  await write([priceOf(fresh)]);
  expect(await priceIn(kept)).toEqual(['2026-12-24', 2661]);
});
