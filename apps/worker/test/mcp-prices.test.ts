// 値段だけをまとめて入れる道具と、値段の記録 (docs/assets.md の「値段の記録」)。値は架空のもの
import { decryptRecord, importVaultKey, recordKeyFromVaultKey } from '@torisetsu/crypto';
import { MAX_PRICE_UPDATES } from '@torisetsu/contract/mcp';
import { type PriceSheet, readPriceSheet } from '@torisetsu/domain/library';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { addShared, connectShared, noticesOf, setUpShared } from './support/agent-shared.ts';
import type { Account } from './support/client.ts';
import { admit } from './support/household.ts';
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
import { meteredD1 } from './support/metered.ts';

// テストの「今日」は 2026-12-26 (日本の 12 時)
const TODAY = '2026-12-26';
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const NOW = Date.UTC(2026, 11, 26, 3);

interface Written {
  readonly written: number;
  readonly unchanged: number;
  readonly refused?: { readonly id: string; readonly last?: object; readonly message: string }[];
  readonly left?: string[];
  readonly message?: string;
}
interface Stale {
  readonly assets: { readonly id: string; readonly stale: string[]; readonly last?: object }[];
  readonly unreadable?: number;
}

const STOCK = {
  kind: 'asset',
  name: 'ほしぞら自動車',
  asset: {
    ...{ type: 'stock-jp', code: '0000', benefitsCheckedAt: Date.UTC(2026, 11, 20) },
    profile: { text: '車', on: '2026-12-20' },
  },
  lots: [
    {
      ...{ id: '000000000001', holder: 'はると', account: 'ひかり証券', wrapper: 'specific' },
      ...{ quantity: 100, cost: 2000, boughtOn: '2024-02-03' },
    },
  ],
  quotes: [{ on: '2026-12-24', price: 2650, checkedAt: NOW - 2 * DAY }],
  dividends: [{ id: '000000000003', month: 6, amount: 45, checkedAt: NOW - DAY }],
};
const DOLLAR = {
  ...{ ...STOCK, format: 2, name: '架空の海外株' },
  asset: { ...STOCK.asset, type: 'stock-foreign', typeChosen: true, currency: 'usd' },
  quotes: [{ on: '2026-12-24', price: 18.5, checkedAt: NOW - 2 * DAY }],
};
const priceOf = (id: string, price = 2700, more: object = {}) => ({
  ...{ id, price, priceOn: '2026-12-25' },
  ...more,
});

/** 保管庫にある、値段の記録 */
async function sheetsIn({ vaultKey, request }: Account) {
  const key = await recordKeyFromVaultKey(await importVaultKey(vaultKey));
  const { results } = await env.DB.prepare(
    'SELECT id, version, record FROM products WHERE record IS NOT NULL ORDER BY change',
  ).all<{ id: string; version: number; record: string }>();
  const sheets: { id: string; version: number; sheet: PriceSheet }[] = [];
  for (const { id, version, record } of results) {
    const context = { vault: request.vault.id, keyVersion: 1, type: 'product', id, version };
    const bytes = Uint8Array.fromBase64(record, { alphabet: 'base64url' });
    const text = new TextDecoder().decode(await decryptRecord(key, context, bytes));
    if (!text.startsWith('{')) continue;
    const sheet = readPriceSheet(JSON.parse(text));
    if (sheet) sheets.push({ id, version, sheet });
  }
  return sheets;
}

async function start(overrides: Parameters<typeof setUp>[0] = {}) {
  const made = await setUp(overrides);
  const { account, library, agent, browser, server } = made;
  const add = (fields: object = STOCK) => addProduct(library, account, fields);
  const addMany = async (count: number, fields: object = STOCK) => {
    const ids: string[] = [];
    for (let index = 0; index < count; index += 1) ids.push(await add(fields));
    return ids;
  };
  const write = (prices: object[], by = agent) => by.read<Written>('update_prices', { prices });
  const stale = (by = agent) => by.read<Stale>('list_stale_assets');
  const other = async (options: Parameters<typeof connect>[2]) =>
    new Agent(server, (await connect(browser, account, options)).text);
  return { ...made, add, addMany, write, stale, other };
}

describe('update_prices', () => {
  it('1 回で上限の数の銘柄を、1 つの記録に書く。銘柄の記録は書き換えず、どの道具からも新しい値段が見える', async () => {
    const { account, addMany, write, stale, agent } = await start();
    const ids = await addMany(MAX_PRICE_UPDATES);
    const before = await openRecord(account, ids[0] ?? '');
    expect(await write(ids.map((id) => priceOf(id)))).toEqual({
      ...{ written: MAX_PRICE_UPDATES, unchanged: 0 },
    });
    expect(await sheetsIn(account)).toMatchObject([{ version: 1, sheet: { year: 2026 } }]);
    expect(await openRecord(account, ids[0] ?? '')).toEqual(before);
    expect((await stale()).assets).toEqual([]);
    const detail = await agent.read('get_product', { id: ids[0] });
    expect(detail).toMatchObject({
      quote: { price: 2700, on: '2026-12-25' },
      total: { value: 270_000 },
    });
    const [found] = (await agent.read('find_products', { kind: 'asset' })).products;
    expect(found).toMatchObject({ quote: { price: 2700 }, total: { value: 270_000 } });
  });

  it('1 件がだめでも、ほかは入る。だめだったものと理由だけが返る', async () => {
    const { add, write, account, library, stale } = await start();
    const good = await add();
    const dollar = await add(DOLLAR);
    const jump = await add();
    const older = await add();
    const sold = await add({ ...STOCK, disposedOn: '2026-12-01' });
    const plain = await add({});
    const broken = crypto.randomUUID();
    await library.write(broken, 0, { record: await sealProduct(account, broken, '{}') });
    const missing = crypto.randomUUID();
    const result = await write([
      ...[priceOf(missing), priceOf(plain), priceOf(sold), priceOf(broken)],
      ...[priceOf(dollar, 2900), priceOf(jump, 27_000)],
      ...[priceOf(older, 2640, { priceOn: '2026-12-23' }), priceOf(good)],
    ]);
    expect([result.written, result.unchanged]).toEqual([1, 0]);
    const reasons = Object.fromEntries((result.refused ?? []).map((each) => [each.id, each]));
    expect(Object.keys(reasons)).toHaveLength(7);
    for (const [id, part] of [
      [missing, 'ありません'],
      [plain, '資産ではありません'],
      [sold, '手放した'],
      [broken, '読めません'],
      [dollar, 'wrong-currency'],
      [jump, 'priceJump'],
      [older, 'より前です'],
    ] as const) {
      expect(reasons[id]?.message).toContain(part);
    }
    expect(reasons[jump]?.last).toEqual({ price: 2650, on: '2026-12-24' });
    const { assets } = await stale();
    expect(assets.map(({ id }) => id)).not.toContain(good);
    expect(assets.map(({ id }) => id)).toEqual(expect.arrayContaining([dollar, jump, older]));
  });

  it('先の日付は断り、ドルは usd を付ければドルのまま入る。確かめた印があれば、大きな差も入る', async () => {
    const { add, write, agent } = await start();
    const [dollar, jump] = [await add(DOLLAR), await add()];
    const ahead = await write([priceOf(jump, 2700, { priceOn: '2026-12-27' })]);
    expect(ahead.refused?.[0]?.message).toContain('今日まで');
    const result = await write([
      priceOf(dollar, 19.25, { currency: 'usd' }),
      priceOf(jump, 27_000, { priceChecked: true }),
    ]);
    expect(result.written).toBe(2);
    expect(await agent.read('get_product', { id: dollar })).toMatchObject({
      quote: { price: 19.25 },
      asset: { currency: 'usd' },
    });
  });

  it('送り直しても書かず、1 日たつと古くなり、同じ値段でも確かめたことになる', async () => {
    const { add, write, stale, server, account } = await start();
    const id = await add();
    await write([priceOf(id)]);
    server.time += 10 * 60_000;
    expect(await write([priceOf(id)])).toEqual({ written: 0, unchanged: 1 });
    server.time += DAY;
    expect((await stale()).assets).toMatchObject([
      { id, last: { price: 2700, on: '2026-12-25' }, stale: ['price'] },
    ]);
    expect((await write([priceOf(id)])).written).toBe(1);
    expect((await stale()).assets).toEqual([]);
    expect(await sheetsIn(account)).toMatchObject([{ version: 2 }]);
  });

  it('桁は、まとめて入れた値段とも比べる。update_assets も同じで、後に入れたほうが見える', async () => {
    const { add, write, agent } = await start();
    const id = await add();
    await write([priceOf(id, 4500)]);
    const jumped = await write([priceOf(id, 2200, { priceOn: TODAY })]);
    expect(jumped.refused?.[0]?.last).toEqual({ price: 4500, on: '2026-12-25' });
    const update = async (price: number) =>
      agent.read<{ results: object[] }>('update_assets', { updates: [priceOf(id, price)] });
    expect((await update(2200)).results).toMatchObject([{ updated: false, last: { price: 4500 } }]);
    expect((await update(4600)).results).toMatchObject([{ updated: true }]);
    expect(await agent.read('get_product', { id })).toMatchObject({ quote: { price: 4600 } });
    expect((await write([priceOf(id, 4700)])).written).toBe(1);
    expect(await agent.read('get_product', { id })).toMatchObject({ quote: { price: 4700 } });
  });

  it('51 銘柄目からは、2 つ目の記録に入る。同じ呼び出しで入らない分は left で返す', async () => {
    const { addMany, write, account, stale } = await start();
    const ids = await addMany(53);
    const rest = ids.slice(48);
    for (const part of [ids.slice(0, 24), ids.slice(24, 48)]) {
      await write(part.map((id) => priceOf(id)));
    }
    const result = await write(rest.map((id) => priceOf(id)));
    expect([result.written, result.left]).toEqual([2, rest.slice(2)]);
    expect(result.message).toContain('left');
    expect((await write(rest.slice(2).map((id) => priceOf(id)))).written).toBe(3);
    const sheets = await sheetsIn(account);
    expect(sheets.map(({ sheet }) => Object.keys(sheet.prices).length)).toEqual([50, 3]);
    expect((await stale()).assets).toEqual([]);
  });

  it('大きな資産が並んで、1 回で開ける大きさを超えたら、残りを left で返す', async () => {
    const { addMany, write } = await start();
    const ids = await addMany(14, {
      ...STOCK,
      note: 'あ'.repeat(2000),
      quotes: undefined,
      lots: LOTS,
    });
    let rest = ids;
    const counts: number[] = [];
    while (rest.length > 0 && counts.length < 5) {
      const { written, left = [] } = await write(rest.map((id) => priceOf(id)));
      counts.push(written);
      rest = left;
    }
    expect(rest).toEqual([]);
    expect(counts.reduce((sum, each) => sum + each, 0)).toBe(14);
  });

  it('年が替わると新しい記録になり、前の年の値段とも比べる', async () => {
    const { add, write, server, account } = await start();
    const id = await add();
    await write([priceOf(id, 4500)]);
    server.time += 7 * DAY;
    const later = { priceOn: '2027-01-02' };
    const jumped = await write([priceOf(id, 2200, later)]);
    expect(jumped.refused?.[0]?.last).toEqual({ price: 4500, on: '2026-12-25' });
    expect((await write([priceOf(id, 4550, later)])).written).toBe(1);
    expect((await sheetsIn(account)).map(({ sheet }) => sheet.year)).toEqual([2026, 2027]);
  });

  it('時計の進んだ端末で入れたものか、消した印が先の時刻なら断り、update_assets に回す', async () => {
    const { add, write, agent } = await start();
    const on = '2026-12-25';
    const ids = [
      await add({ ...STOCK, quotes: [{ on, price: 2700, checkedAt: NOW + 2 * DAY }] }),
      await add({ ...STOCK, quotesGone: [{ on, at: NOW + 2 * DAY }] }),
    ];
    const { refused = [], written } = await write(ids.map((id) => priceOf(id, 2710)));
    expect([written, refused.map(({ id }) => id)]).toEqual([0, ids]);
    for (const { id, message } of refused) {
      expect(message).toContain('update_assets');
      const updates = [priceOf(id, 2710)];
      expect(await agent.read('update_assets', { updates })).toMatchObject({
        results: [{ updated: true }],
      });
      expect(await agent.read('get_product', { id })).toMatchObject({ quote: { price: 2710 } });
    }
  });

  it('引数は 1 つから 25 個までで、同じ id を重ねない', async () => {
    const { agent } = await start();
    const id = crypto.randomUUID();
    const many = Array.from({ length: MAX_PRICE_UPDATES + 1 }, () => priceOf(crypto.randomUUID()));
    for (const prices of [[], many, [priceOf(id), priceOf(id)], [{ id, price: 1 }]]) {
      const { isError, text } = await agent.result('update_prices', { prices });
      expect([isError, text]).toEqual([true, expect.stringContaining('prices')]);
    }
  });
});

const LOTS = Array.from({ length: 20 }, (_, index) => ({
  id: String(index + 1).padStart(12, '0'),
  holder: 'は'.repeat(40),
  account: '証'.repeat(40),
  quantity: 100,
}));

describe('同時に書く', () => {
  it.each(['はじめて作るとき', '直すとき'])(
    '%s、もう 1 つのエージェントの値段も残る',
    async (when) => {
      const { add, write, other, server, account } = await start();
      const second = await other({});
      const [a, b, c] = [await add(), await add(), await add()];
      if (when === '直すとき') await write([priceOf(c)]);
      beforeWrite({ server }, async (attempt) => {
        if (attempt === 1) expect((await write([priceOf(b, 2800)], second)).written).toBe(1);
      });
      expect((await write([priceOf(a)])).written).toBe(1);
      const [found, ...others] = await sheetsIn(account);
      expect(others).toEqual([]);
      expect(Object.keys(found?.sheet.prices ?? {})).toEqual(expect.arrayContaining([a, b]));
    },
  );

  it('いつまでも重なれば、書かずに、呼び直してもらう', async () => {
    const { add, write, other, server, agent } = await start();
    const second = await other({});
    const [a, b] = [await add(), await add()];
    beforeWrite({ server }, (attempt) => write([priceOf(b, 2700 + attempt)], second));
    const { isError, text } = await agent.result('update_prices', { prices: [priceOf(a)] });
    expect([isError, text]).toEqual([true, expect.stringContaining('重なりました')]);
  });
});

describe('値段の記録は、製品としては見えない', () => {
  it('探しても、ID を渡しても、ないのと同じで、読めないものの数にも入らない', async () => {
    const { add, write, account, agent, other, stale } = await start();
    const id = await add();
    await write([priceOf(id)]);
    const [sheet] = await sheetsIn(account);
    const deleter = await other({ canDelete: true });
    expect(await agent.read('find_products')).not.toHaveProperty('unreadable');
    expect((await agent.read('find_products')).products).toHaveLength(1);
    expect(await stale()).not.toHaveProperty('unreadable');
    for (const [tool, input] of [
      ['get_product', {}],
      ['update_product', { version: 1, name: '別の名前' }],
      ['delete_product', { version: 1, name: sheet?.sheet.name }],
    ] as const) {
      const { isError, text } = await deleter.result(tool, { id: sheet?.id, ...input });
      expect([tool, isError, text]).toEqual([tool, true, expect.stringContaining('ありません')]);
    }
    const again = await write([priceOf(sheet?.id ?? '')]);
    expect(again.refused?.[0]?.message).toContain('ありません');
    expect(await sheetsIn(account)).toEqual([sheet]);
  });

  it('「値段の更新だけ」では使え、数・買値・持ち主・口座は返らない。「見せない」では使えない', async () => {
    const { add, other, stale } = await start();
    const id = await add();
    const prices = await other({ assetScope: 'prices' });
    const { text, isError } = await prices.result('update_prices', { prices: [priceOf(id)] });
    expect(isError).toBe(false);
    for (const secret of ['はると', 'ひかり証券', '2000', STOCK.name]) {
      expect(text).not.toContain(secret);
    }
    expect((await stale(prices)).assets).toEqual([]);
    const none = await other({ assetScope: 'none' });
    const refused = await none.result('update_prices', { prices: [priceOf(id)] });
    expect([refused.isError, refused.text]).toEqual([
      true,
      expect.stringContaining('許していません'),
    ]);
  });

  it('登録できる数がいっぱいで作れなければ、update_assets に回す', async () => {
    const { add, write, account } = await start();
    const id = await add();
    await env.DB.prepare('UPDATE product_counts SET products = 2000 WHERE vault_id = ?')
      .bind(account.request.vault.id)
      .run();
    expect((await write([priceOf(id)])).refused?.[0]?.message).toContain('update_assets');
  });

  it('完全に消えた ID は飛ばして、次の記録に入れる', async () => {
    const { add, write, account } = await start();
    const id = await add();
    await write([priceOf(id)]);
    const [first] = await sheetsIn(account);
    await env.DB.prepare('UPDATE products SET record = NULL, deleted_at = 1 WHERE id = ?')
      .bind(first?.id)
      .run();
    expect((await write([priceOf(id, 2710)])).written).toBe(1);
    const [second] = await sheetsIn(account);
    expect(second?.id).not.toBe(first?.id);
  });
});

describe('共有の鍵を入れ替えた後', () => {
  it('前の鍵で作った記録に書き続け、前の値段も残る', async () => {
    const { owner, guest, vault, others } = await setUpShared({}, {}, 3);
    const [third] = others;
    if (!third) throw new Error('unexpected');
    await admit(owner, third);
    const connected = () => connectShared(guest, { canAdd: true, canDelete: true });
    const ids = [await addShared(owner, STOCK), await addShared(owner, STOCK)];
    const write = async (agent: Agent, id: string, price: number) =>
      agent.read<Written>('update_prices', { vault, prices: [priceOf(id, price)] });
    const count = () =>
      env.DB.prepare('SELECT count(*) AS n FROM products WHERE vault_id = ?')
        .bind(vault)
        .first('n');
    expect((await write(await connected(), ids[0] ?? '', 2700)).written).toBe(1);
    await owner.remove(third);
    const agent = await connected();
    expect((await write(agent, ids[1] ?? '', 2800)).written).toBe(1);
    expect(await count()).toBe(3);
    for (const [index, price] of [2700, 2800].entries()) {
      expect(await agent.read('get_product', { vault, id: ids[index] })).toMatchObject({
        quote: { price },
      });
    }
  });
});

describe('費用と知らせ', () => {
  it('上限の数の銘柄でも、製品を 1 つ書くのと同じ行しか書かない', async () => {
    const { DB, written, mostValues } = meteredD1(env.DB);
    const { addMany, write } = await start({ DB });
    const ids = await addMany(MAX_PRICE_UPDATES);
    // はじめの 1 回で、日ごとの行と、値段の記録を作っておく
    await write([priceOf(ids[0] ?? '')]);
    const before = written();
    await write(ids.map((id) => priceOf(id, 2710)));
    expect(written() - before).toBe(2 + 7);
    expect(mostValues()).toBeLessThanOrEqual(100);
  });

  it('共有の保管庫では、1 回に 1 つの知らせが残り、だれのエージェントが書いたかも残る', async () => {
    const { DB, written } = meteredD1(env.DB);
    const { owner, guest, vault, agent } = await setUpShared({}, { DB });
    const ids = [await addShared(owner, newProduct(STOCK)), await addShared(owner, STOCK)];
    const before = (await noticesOf(owner)).length;
    const write = (price: number) =>
      agent.read<Written>('update_prices', { vault, prices: ids.map((id) => priceOf(id, price)) });
    expect((await write(2700)).written).toBe(2);
    expect(await noticesOf(owner)).toHaveLength(before + 1);
    const rows = written();
    expect((await write(2710)).written).toBe(2);
    expect(written() - rows).toBe(2 + 9);
    expect(guest).toBeDefined();
  });
});

describe('確かめてもらう値段', () => {
  /** 値段の記録の、確かめてもらう印の付いた日 */
  const askedIn = async (account: Account) =>
    (await sheetsIn(account)).flatMap(({ sheet }) =>
      Object.values(sheet.prices).flatMap(({ quotes }) =>
        quotes.flatMap(([day, , , asks]) => (asks === 1 ? [day] : [])),
      ),
    );

  it('いつもの値段には付けず、2 倍を超えた値段に付ける。同じ日に入れ直しても外れない', async () => {
    const { account, add, write, server } = await start();
    const id = await add();
    await write([priceOf(id)]);
    expect(await askedIn(account)).toEqual([]);
    await write([priceOf(id, 27_000, { priceOn: TODAY, priceChecked: true })]);
    expect(await askedIn(account)).toEqual([261226]);
    server.time += 2 * HOUR;
    await write([priceOf(id, 27_100, { priceOn: TODAY })]);
    expect(await askedIn(account)).toEqual([261226]);
  });

  it('同じ日に少しずつ変えても、前の日までの値段と比べる', async () => {
    const { account, add, write } = await start();
    const id = await add();
    for (const price of [4500, 8000]) await write([priceOf(id, price, { priceOn: TODAY })]);
    expect(await askedIn(account)).toEqual([261226]);
  });

  it('日が空いた間を 1 度に少しずつ埋めて動かしても、前の日までに入れた値段と比べる', async () => {
    const { account, add, write } = await start();
    const quotes = [{ on: '2026-12-10', price: 2650, checkedAt: NOW - 16 * DAY }];
    const id = await add({ ...STOCK, quotes });
    for (const [priceOn, price] of [
      ...([
        ['2026-12-23', 4500],
        ['2026-12-24', 7600],
        ['2026-12-25', 12_900],
      ] as const),
    ]) {
      expect(await write([priceOf(id, price, { priceOn })])).toMatchObject({ written: 1 });
    }
    expect(await askedIn(account)).toEqual([261224, 261225]);
  });

  it('人が同じ日に入れた値段を書き換えたら付ける。同じ値段なら付けない', async () => {
    const { account, add, write } = await start();
    const quotes = [{ on: '2026-12-25', price: 2690, checkedAt: NOW - DAY }];
    const [same, other] = [await add({ ...STOCK, quotes }), await add({ ...STOCK, quotes })];
    await write([priceOf(same, 2690)]);
    expect(await askedIn(account)).toEqual([]);
    await write([priceOf(other)]);
    expect(await askedIn(account)).toEqual([261225]);
  });

  it('update_assets でも同じ。エージェントが入れたものを書き換えても付けない', async () => {
    const { account, add, agent, server } = await start();
    const quotes = [{ on: '2026-12-25', price: 2690, checkedAt: NOW - DAY }];
    const [human, own, far] = [await add({ ...STOCK, quotes }), await add(), await add()];
    const update = (id: string, price: number, more: object = {}) =>
      agent.result('update_assets', { updates: [priceOf(id, price, more)] });
    const marks = async (id: string) => (await openRecord(account, id)).agent?.unchecked;
    await update(human, 2700);
    expect(await marks(human)).toEqual(['quote:2026-12-25', 'ask:quote:2026-12-25']);
    await update(own, 2700);
    server.time += 2 * HOUR;
    await update(own, 2710);
    expect(await marks(own)).toEqual(['quote:2026-12-25']);
    await update(far, 27_000, { priceChecked: true });
    expect(await marks(far)).toEqual(['quote:2026-12-25', 'ask:quote:2026-12-25']);
  });

  it('値段の記録で確かめてもらっている日を update_assets で入れ直しても、外れない', async () => {
    const { account, add, write, agent, server } = await start();
    const id = await add();
    await write([priceOf(id, 27_000, { priceChecked: true })]);
    server.time += 2 * HOUR;
    await agent.result('update_assets', { updates: [priceOf(id, 27_100)] });
    expect((await openRecord(account, id)).agent?.unchecked).toContain('ask:quote:2026-12-25');
  });
});
