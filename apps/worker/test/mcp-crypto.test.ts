// 暗号資産を、足す・直す・見る・値段を入れる・売買を足す・「ほか」から替える道具 (docs/assets.md の「暗号資産」)。値は架空のもの
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { addProduct, openRecord, setUp } from './support/mcp.ts';

// テストの「今日」は 2026-12-26 (日本の 12 時)
const LOT = '000000000001';
const FINE = {
  ...{ kind: 'asset', name: '架空コイン' },
  asset: { type: 'crypto', per: 10_000, code: 'KKK' },
  // 0.00123456 枚
  lots: [{ id: LOT, holder: 'はると', account: '架空取引所', quantity: 12.3456, cost: 9_000_000 }],
  quotes: [{ on: '2026-12-24', price: 15_000_000, checkedAt: 1 }],
};
const CHEAP = {
  ...{ kind: 'asset', name: '架空の安いコイン' },
  asset: { type: 'crypto', per: 1_000_000, code: 'YYY' },
  // 1 枚 0.001 円で 500 万枚
  lots: [{ id: LOT, holder: 'はると', quantity: 5_000_000, cost: 1000 }],
  quotes: [{ on: '2026-12-24', price: 1200, checkedAt: 1 }],
};
const OTHER = {
  ...FINE,
  asset: { type: 'other', code: 'KKK' },
  lots: [{ id: LOT, holder: 'はると', quantity: 0.5, cost: 9_000_000 }],
  trades: [
    {
      ...{ id: '000000000002', lotId: LOT, on: '2026-03-01', kind: 'buy' },
      ...{ quantity: 0.25, price: 12_000_000 },
    },
  ],
};

interface Detail {
  readonly version: number;
  readonly asset: { readonly type: string; readonly [key: string]: unknown };
  readonly lots?: { readonly id: string; readonly [key: string]: unknown }[];
  readonly [key: string]: unknown;
}
interface Written {
  readonly written: number;
  readonly refused?: { readonly last?: object; readonly message: string }[];
}
interface Updated {
  readonly results: {
    readonly updated: boolean;
    readonly last?: object;
    readonly message?: string;
  }[];
}

type Made = Awaited<ReturnType<typeof setUp>>;
/** 1 つのテストで 2 つ目からは、はじめに作ったアカウントに足す */
async function start(fields: object = FINE, before?: Made) {
  const made = before ?? (await setUp());
  const { account, library, agent } = made;
  const id = await addProduct(library, account, fields);
  const detail = () => agent.read<Detail>('get_product', { id });
  const edit = async (input: object) =>
    agent.result('update_product', { id, version: (await detail()).version, ...input });
  const price = (price: number, more: object = {}) =>
    agent.read<Written>('update_prices', {
      prices: [{ id, price, priceOn: '2026-12-25', ...more }],
    });
  const saved = (of = id) => openRecord(account, of);
  return { ...made, id, detail, edit, price, saved };
}

describe('見る', () => {
  it('数は枚数、値段は 1 枚あたりで返し、記録の単位を見せない', async () => {
    const { detail, ...made } = await start();
    const seen = await detail();
    expect(seen).toMatchObject({
      asset: { type: 'crypto', code: 'KKK', pricedPer: '1 枚' },
      lots: [{ id: LOT, quantity: 0.001_234_56, cost: 9_000_000 }],
      total: { value: 18_518, cost: 11_111 },
    });
    expect(JSON.stringify(seen)).not.toContain('12.3456');

    const cheap = await (await start(CHEAP, made)).detail();
    expect(cheap).toMatchObject({
      asset: { cheapCoin: true, pricedPer: '1 枚' },
      lots: [{ quantity: 5_000_000, cost: 0.001 }],
      total: { value: 6000, cost: 5000 },
    });
  });

  it('値段の更新が要るものとして、値段だけを頼む。前の値段も 1 枚あたり', async () => {
    const { agent, id } = await start(CHEAP);
    const { assets } = await agent.read<{ assets: object[] }>('list_stale_assets');
    expect(assets).toEqual([
      expect.objectContaining({
        ...{ id, type: 'crypto', pricedPer: '1 枚', stale: ['price'] },
        last: { price: 0.0012, on: '2026-12-24' },
      }),
    ]);
  });
});

describe('値段', () => {
  it('まとめて入れると、1 枚あたりの値段から評価額が出る', async () => {
    const { price, detail } = await start(CHEAP);
    expect(await price(0.001_234_567_8)).toMatchObject({ written: 1 });
    expect(await detail()).toMatchObject({ total: { value: 6173 } });
  });

  it('2 倍・半分の確かめは、1 枚あたりの値段どうしで比べる', async () => {
    const { agent, id, price } = await start(CHEAP);
    const [refused] = (await price(0.01)).refused ?? [];
    expect(refused).toMatchObject({ last: { price: 0.0012, on: '2026-12-24' } });
    const updates = [{ id, price: 0.01, priceOn: '2026-12-25' }];
    const [first] = (await agent.read<Updated>('update_assets', { updates })).results;
    expect(first).toMatchObject({ updated: false, last: { price: 0.0012 } });
    expect(await price(0.01, { priceChecked: true })).toMatchObject({ written: 1 });
  });

  it.each([
    ['暗号資産', FINE],
    ['株', { ...OTHER, asset: { type: 'stock-jp', code: '0000' }, trades: [] }],
  ])('持ち方に合わないほど細かければ、丸めずに断る (%s)', async (_, fields) => {
    const { price } = await start(fields);
    const { written, refused } = await price(15_000_000.000_01);
    expect([written, refused]).toEqual([
      0,
      [expect.objectContaining({ message: expect.stringContaining('細かすぎる') as string })],
    ]);
  });
});

describe('足す', () => {
  const NEW = {
    ...{ kind: 'asset', name: 'みずうみコイン' },
    asset: { type: 'crypto', code: 'MZU' },
    lots: [{ holder: 'はると', account: '自分のウォレット', quantity: 0.000_000_01, cost: 100 }],
  };
  const add = async (input: object) => {
    const { agent, saved } = made;
    const { added, product } = await agent.read<{ added: boolean; product: { id: string } }>(
      'add_product',
      input,
    );
    expect(added).toBe(true);
    return saved(product.id);
  };

  let made: Awaited<ReturnType<typeof start>>;
  beforeEach(async () => {
    made = await start();
  });

  it('小数 8 桁の枚数と、1 円未満の値段を入れられる', async () => {
    expect(await add(NEW)).toMatchObject({
      asset: { type: 'crypto', per: 10_000, code: 'MZU' },
      lots: [{ quantity: 0.0001, cost: 100 }],
    });
    const cheap = {
      ...NEW,
      name: 'こもれびコイン',
      asset: { type: 'crypto', code: 'KMR', cheapCoin: true },
      lots: [{ holder: 'はると', quantity: 9_999_999_999, cost: 0.000_123_456_7 }],
    };
    expect(await add(cheap)).toMatchObject({
      asset: { type: 'crypto', per: 1_000_000 },
      lots: [{ quantity: 9_999_999_999, cost: 123.4567 }],
    });
  });

  it('大きすぎる枚数・口座の区分・配当・株の cheapCoin は断り、何も足さない', async () => {
    const { agent } = made;
    const count = async () =>
      (await env.DB.prepare('SELECT count(*) AS n FROM products').first<{ n: number }>())?.n;
    const before = await count();
    const [lot] = NEW.lots;
    for (const wrong of [
      { lots: [{ ...lot, quantity: 1_000_000 }] },
      { lots: [{ ...lot, quantity: 0.000_000_001 }] },
      { lots: [{ ...lot, wrapper: 'nisa-growth' }] },
      { dividends: [{ amount: 1, month: 6 }] },
      { asset: { type: 'stock-jp', cheapCoin: true } },
      { asset: { ...NEW.asset, currency: 'usd' } },
    ]) {
      const { isError } = await agent.result('add_product', { ...NEW, ...wrong });
      expect([wrong, isError]).toEqual([wrong, true]);
    }
    expect(await count()).toBe(before);
  });
});

describe('売買', () => {
  it('買い増しと、一部を売ったことを、枚数で足せる', async () => {
    const { agent, id, saved } = await start();
    const record = (input: object) => agent.read('record_trade', { id, ...input });
    const buy = { kind: 'buy', on: '2026-12-01', quantity: 0.002, price: 12_000_000 };
    expect(await record(buy)).toMatchObject({
      recorded: true,
      trade: { quantity: 0.002, price: 12_000_000 },
      lot: { quantity: 0.003_234_56, startedWith: { quantity: 0.001_234_56, cost: 9_000_000 } },
    });
    // 同じものを送り直しても増えず、枚数で返る
    expect(await record(buy)).toMatchObject({
      recorded: false,
      duplicates: [{ quantity: 0.002, price: 12_000_000 }],
    });
    expect(
      await record({ kind: 'sell', on: '2026-12-02', quantity: 0.000_000_01, price: 13_000_000 }),
    ).toMatchObject({ lot: { quantity: 0.003_234_55 } });
    expect((await saved()).trades?.map(({ quantity }) => quantity)).toEqual([20, 0.0001]);
  });
});

describe('直す', () => {
  it('持ち分の枚数と買値を、見えている単位で直せる', async () => {
    const { edit, saved } = await start(CHEAP);
    const lots = [{ id: LOT, quantity: 6_000_000, cost: 0.002 }];
    expect((await edit({ lots })).isError).not.toBe(true);
    expect((await saved()).lots).toMatchObject([{ quantity: 6_000_000, cost: 2000 }]);
  });

  it('「ほか」を 1 度だけ替えられ、持ち分・値段・売買はそのまま残る', async () => {
    const { edit, saved, detail } = await start(OTHER);
    const before = await saved();
    const { total } = await detail();
    expect((await edit({ asset: { type: 'crypto' } })).isError).not.toBe(true);
    const after = await saved();
    expect(after.asset).toEqual({ type: 'crypto', per: 1, code: 'KKK' });
    expect([after.lots, after.quotes, after.trades]).toEqual([
      ...[before.lots, before.quotes, before.trades],
    ]);
    expect(await detail()).toMatchObject({ total, asset: { type: 'crypto', pricedPer: '1 枚' } });
    // 送り直しても、断らない
    expect((await edit({ asset: { type: 'crypto' } })).isError).not.toBe(true);
    expect((await edit({ asset: { type: 'etf' } })).isError).toBe(true);
    // 4 桁までのまま
    expect((await edit({ lots: [{ id: LOT, quantity: 0.000_01 }] })).isError).toBe(true);
  });

  it.each([
    ['株', { asset: { type: 'stock-jp' } }],
    [
      '配当のある「ほか」',
      { dividends: [{ id: '000000000003', month: 6, amount: 5, checkedAt: 1 }] },
    ],
  ])('%s は、暗号資産にできない', async (_, fields) => {
    const { edit, saved } = await start({ ...OTHER, ...fields });
    const before = await saved();
    expect((await edit({ asset: { type: 'crypto' } })).isError).toBe(true);
    expect(await saved()).toEqual(before);
  });

  it.each([{ payoutRatio: 40 }, { highDividend: true }])(
    '人が入れた配当のこと (%j) を、黙って消さない',
    async (facts) => {
      const { edit, saved } = await start({ ...OTHER, asset: { ...OTHER.asset, ...facts } });
      expect((await edit({ asset: { type: 'crypto' } })).isError).toBe(true);
      expect((await saved()).asset).toMatchObject({ type: 'other', ...facts });
    },
  );
});

describe('復元用の単語', () => {
  const WORDS =
    'maple river candle orbit velvet harbor pencil lantern meadow copper window saddle'.split(' ');

  it.each([
    ['空白', WORDS.join(' ')],
    ['改行と番号', WORDS.map((word, index) => `${String(index + 1)}. ${word}`).join('\n')],
    ['カンマ', `控え: ${WORDS.join(', ')}`],
  ])('12 語が並んだメモは、値を返さずに断る (%s)', async (_, note) => {
    const { edit, saved } = await start();
    const before = await saved();
    const { isError, text } = await edit({ note });
    expect([isError, text]).toEqual([true, expect.stringContaining('復元用の単語')]);
    expect(text).not.toContain('maple');
    expect(await saved()).toEqual(before);
  });

  it.each([
    ['11 語', WORDS.slice(1).join(' ')],
    [
      '英語の文',
      'The filter should be washed every month with warm water and left to dry in the shade before you put it back into the machine again.',
    ],
    ['コインの記号', 'BTC ETH XRP SOL ADA DOT LTC BCH XLM ATOM LINK AVAX DOGE'],
    ['日本語のメモ', '架空取引所で毎月 1 日に買っている。ウォレットは引き出しの中。'],
  ])('ふつうのメモは断らない (%s)', async (_, note) => {
    const { edit } = await start();
    expect((await edit({ note })).isError).not.toBe(true);
  });
});
