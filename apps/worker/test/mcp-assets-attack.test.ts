// 資産の道具を壊しにいくテスト (docs/assets.md の「エージェント」)。値は架空のもの
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { TOKENS } from './support/agent.ts';
import { addShared, noticesOf, openShared, setUpShared } from './support/agent-shared.ts';
import {
  addProduct,
  Agent,
  beforeWrite,
  connect,
  newProduct,
  openRecord,
  ORIGIN,
  sealProduct,
  setUp,
} from './support/mcp.ts';

// テストの「今」は 2026-12-26 の日本の 12 時
const NOW = Date.UTC(2026, 11, 26, 3);
const DAY = 24 * 60 * 60_000;

interface Updated {
  readonly results: {
    readonly id: string;
    readonly updated: boolean;
    readonly unchanged?: true;
    readonly message?: string;
  }[];
}
interface Stale {
  readonly assets: { readonly id: string; readonly stale: string[] }[];
}

const LOT = {
  ...{ id: '000000000001', holder: 'はると', account: 'ひかり証券', wrapper: 'specific' },
  ...{ quantity: 100, cost: 2000, boughtOn: '2024-02-03', shop: '架空の店' },
};
const quoteOf = (price: number, ago = 2 * DAY, on = '2026-12-24') => ({
  ...{ on, price, checkedAt: NOW - ago },
});
const round = (number: number, fields: object) => ({
  ...{ id: String(number).padStart(12, '0'), amount: 45, checkedAt: NOW - DAY },
  ...fields,
});
const STOCK = {
  kind: 'asset',
  name: 'ほしぞら自動車',
  asset: { type: 'stock-jp', code: '0000', profile: { text: '車を作る。', on: '2026-12-20' } },
  lots: [LOT],
  quotes: [quoteOf(2650)],
  dividends: [
    round(3, { month: 6, holdUntil: '03-29' }),
    round(4, { month: 12, holdUntil: '09-28' }),
  ],
};
const BAR = { id: '000000000005', quantity: 2, weight: 1000, cost: 12_000, boughtOn: '2023-01-10' };
const GOLD = {
  ...{ kind: 'asset', name: '金のバー', asset: { type: 'gold', purity: 'K24' } },
  lots: [BAR],
};
const SPLIT = { on: '2026-05-01', weight: 1000, quantity: 1 };
const price = (value: number, priceOn = '2026-12-25') => ({ price: value, priceOn });

async function start(fields: object = STOCK, overrides: Parameters<typeof setUp>[0] = {}) {
  const made = await setUp(overrides);
  const { server, browser, account, library, agent } = made;
  const deleter = new Agent(server, (await connect(browser, account, { canDelete: true })).text);
  const add = (more: object) => addProduct(library, account, more);
  const id = await add(fields);
  const updateAll = (updates: object[], by = agent) =>
    by.read<Updated>('update_assets', { updates });
  const update = async (input: object, by = agent) => {
    const [first] = (await updateAll([{ id, ...input }], by)).results;
    if (!first) throw new Error('結果がない');
    return first;
  };
  const version = async () =>
    (await agent.read<{ version: number }>('get_product', { id })).version;
  const edit = async (input: object, by = agent) =>
    by.result('update_product', { id, version: await version(), ...input });
  const saved = () => openRecord(account, id);
  /** 人がアプリで直す */
  const human = async (changes: object, from = 1, deleted = false) => {
    const record = await sealProduct(account, id, newProduct({ ...fields, ...changes }), from + 1);
    await library.write(id, from, { record, deleted });
  };
  return { ...made, deleter, add, id, update, updateAll, version, edit, saved, human };
}

describe('「追加」だけでは、消すことも空にすることもできない', () => {
  const log = [{ id: '000000000009', on: '2026-06-05', amount: 45, received: 3586 }];

  it('持ち分・銘柄のこと・入った配当のどの項目も、null で空にできない', async () => {
    const { edit, saved } = await start({ ...STOCK, dividendLog: log });
    const before = await saved();
    const changes = [
      ...['holder', 'account', 'wrapper', 'cost', 'boughtOn', 'shop'].map((name) => ({
        lots: [{ id: LOT.id, [name]: null }],
      })),
      ...['code', 'sector', 'region', 'purity', 'payoutRatio', 'profile'].map((name) => ({
        asset: { [name]: null },
      })),
      { dividendLog: [{ id: '000000000009', received: null }] },
      { dividends: [] },
      // 月を重ねて、12 月の「いつまで持つか」を押し出す
      {
        dividends: [
          { amount: 45, month: 6 },
          { amount: 45, month: 6 },
        ],
      },
      // 月だけを入れ替えて足すと、元の 12 月の分がなくなる
      {
        dividends: [
          { amount: 45, month: 6 },
          { amount: 45, month: 11 },
        ],
      },
    ];
    for (const change of changes) {
      const { text } = await edit(change);
      expect([change, text]).toEqual([change, expect.stringContaining('削除')]);
    }
    expect(await saved()).toEqual(before);
  });

  it('update_assets でも、月を重ねたり替えたりして「いつまで持つか」を消せない', async () => {
    const { update, saved } = await start();
    const before = await saved();
    for (const months of [[6], [6, 6], [6, 11], [1, 2]]) {
      const dividends = months.map((month) => ({ amount: 45, month }));
      expect([months, (await update({ ...price(2700), dividends })).message]).toEqual([
        months,
        expect.stringContaining('削除'),
      ]);
    }
    expect(await saved()).toEqual(before);
    // 順を入れ替えて渡すだけなら、月ごとの値は残る
    const swapped = [
      { amount: 50, month: 12 },
      { amount: 40, month: 6 },
    ];
    expect((await update({ dividends: swapped })).updated).toBe(true);
    expect((await saved()).dividends).toMatchObject([
      { id: '000000000004', month: 12, holdUntil: '09-28', amount: 50 },
      { id: '000000000003', month: 6, holdUntil: '03-29', amount: 40 },
    ]);
  });

  it('入った配当がいっぱいのとき、古い日付は足さず、直してから足しても押し出さない', async () => {
    const dividendLog = Array.from({ length: 40 }, (_, index) => ({
      id: String(index + 100).padStart(12, '0'),
      on: `20${String(20 + Math.floor(index / 12))}-${String((index % 12) + 1).padStart(2, '0')}-05`,
      amount: 1,
    }));
    const { edit, saved } = await start({ ...STOCK, dividendLog });
    const older = await edit({ dividendLog: [{ on: '2001-01-05', amount: 2 }] });
    expect(older.isError).toBe(true);
    // 1 度の呼び出しで、直すのと足すのを一緒にしても同じ
    const both = await edit({
      dividendLog: [
        { id: '000000000139', on: '2002-01-05' },
        { on: '2026-06-05', amount: 45 },
      ],
    });
    expect(both.isError).toBe(true);
    expect((await saved()).dividendLog).toEqual(dividendLog);
  });
});

describe('list_stale_assets と、断りの文は、持ち分の中身を出さない', () => {
  const HIDDEN_PARTS = [
    ...['かくれ持ち主', 'かくれ口座', 'かくれ店', 'かくれ精錬所', 'かくれ場所'],
    ...['かくれメモ', 'かくれ呼び名', 'かくれ会社', 'かくれセクター', 'かくれ地域'],
    ...['7777', '8888', '5555', '4444', '3333'],
  ];
  const secretive = {
    ...GOLD,
    name: '架空の金',
    nickname: 'かくれ呼び名',
    place: 'かくれ場所',
    note: 'かくれメモ',
    maker: 'かくれ会社',
    price: 4444,
    asset: { type: 'gold', sector: 'かくれセクター', region: 'かくれ地域' },
    lots: [
      {
        ...{ id: '000000000005', holder: 'かくれ持ち主', account: 'かくれ口座', weight: 100 },
        ...{ quantity: 7777, cost: 8888, boughtOn: '2023-01-10', shop: 'かくれ店' },
        split: { on: '2024-01-01', weight: 1000, quantity: 778, into: 7777, fee: 3333 },
      },
    ],
    quotes: [quoteOf(20_000)],
  };
  const expectClean = (text: string) => {
    for (const part of HIDDEN_PARTS) expect(text).not.toContain(part);
    expect(text).not.toContain('2023-01-10');
  };

  it('どの結果にも出ない', async () => {
    const { agent, id } = await start(secretive);
    expectClean((await agent.result('list_stale_assets')).text);
    for (const input of [
      price(1),
      price(90_000),
      price(20_000, '2027-01-01'),
      price(1, '2026-12-01'),
      { dividends: [{ amount: 1, month: 1 }] },
      { payoutRatio: 10 },
      price(20_001),
    ]) {
      expectClean((await agent.result('update_assets', { updates: [{ id, ...input }] })).text);
    }
    expectClean((await agent.result('list_stale_assets', { holder: 'x' })).text);
    expectClean((await agent.result('list_stale_assets', { cursor: 'x' })).text);
  });

  it('find_products の cursor は使えず、資産でないものは名前を出さずに断る', async () => {
    const { agent, add } = await start(newProduct({ name: 'かくれメモ' }));
    const todo = await add({ kind: 'todo', name: 'かくれ呼び名' });
    const person = await add({ kind: 'person', name: 'かくれ持ち主' });
    for (let index = 0; index < 41; index += 1) await add({ name: '架空の棚' });
    const { cursor } = await agent.read('find_products');
    expect(cursor).toBeDefined();
    expect((await agent.result('list_stale_assets', { cursor })).isError).toBe(true);
    for (const hidden of [todo, person]) {
      const updates = [{ id: hidden, ...price(1) }];
      const { text } = await agent.result('update_assets', { updates });
      expectClean(text);
      expect(text).toContain('ありません');
    }
  });
});

describe('書く直前に、人が直す', () => {
  it.each([
    ['持ち分を消した', { lots: undefined }, true],
    ['手放した', { disposedOn: '2026-12-20' }, false],
    ['消したものに移した', { deletedAt: NOW }, false],
    ['値段を大きく直した', { quotes: [quoteOf(100_000, 0, '2026-12-25')] }, false],
    ['新しい日の値段を入れた', { quotes: [quoteOf(2650, 0, '2026-12-26')] }, false],
  ])('%s後の中身で、決め直す', async (_, changes, isWritten) => {
    const { server, update, saved, human } = await start();
    beforeWrite({ server }, async (attempt) => {
      if (attempt === 1) await human(changes, 1, 'deletedAt' in changes);
    });
    expect((await update(price(2700))).updated).toBe(isWritten);
    const after = await saved();
    expect(after).toMatchObject(JSON.parse(JSON.stringify(changes)) as object);
    if (isWritten) expect(after.lots).toBeUndefined();
    else expect(after.agent).toBeUndefined();
  });

  it('人が配当の回を足したら、「追加」だけでは入れ替えで消さない', async () => {
    const { server, update, saved, human } = await start();
    const dividends = [...STOCK.dividends, round(7, { month: 3 })];
    beforeWrite({ server }, async (attempt) => {
      if (attempt === 1) await human({ dividends });
    });
    const given = [
      { amount: 50, month: 6 },
      { amount: 50, month: 12 },
    ];
    expect((await update({ dividends: given })).message).toContain('削除');
    expect((await saved()).dividends).toEqual(dividends);
  });

  it('直し続けられたら、busy で断り、人の中身が残る', async () => {
    const { server, update, saved, human } = await start();
    beforeWrite({ server }, (attempt) => human({ note: `人 ${String(attempt)}` }, attempt));
    expect((await update(price(2700))).message).toContain('重なりました');
    expect(await saved()).toMatchObject({ note: '人 2', quotes: [quoteOf(2650)] });
  });

  it('直している持ち分を人が消したら、戻さない', async () => {
    const { server, edit, saved, human } = await start();
    beforeWrite({ server }, async (attempt) => {
      if (attempt === 1) await human({ lots: undefined });
    });
    expect((await edit({ lots: [{ id: LOT.id, quantity: 200 }] })).text).toContain(
      '"updated":false',
    );
    expect((await saved()).lots).toBeUndefined();
  });
});

describe('同じ送信を、同時に何度も', () => {
  const times = <T>(count: number, action: () => Promise<T>) =>
    Promise.all(Array.from({ length: count }, action));

  it('update_assets は、1 回だけ書く', async () => {
    const { id, agent, version, saved } = await start();
    const update = {
      ...{ id, ...price(2700), payoutRatio: 30, profile: '新しい文' },
      dividends: [
        { amount: 50, month: 6 },
        { amount: 50, month: 12 },
      ],
    };
    await times(6, () => agent.result('update_assets', { updates: [update] }));
    expect(await version()).toBe(2);
    expect((await saved()).quotes).toHaveLength(2);
    expect((await saved()).dividends).toHaveLength(2);
  });

  it.each([
    ['持ち分', { lots: [{ quantity: 5, holder: 'みお', cost: 1 }] }, 'lots', 2],
    ['入った配当', { dividendLog: [{ on: '2026-06-05', amount: 45 }] }, 'dividendLog', 1],
  ] as const)('update_product で足す%sは、1 つだけ', async (_, change, name, count) => {
    const { id, agent, saved } = await start();
    await times(6, () => agent.result('update_product', { id, version: 1, ...change }));
    expect((await saved())[name]).toHaveLength(count);
  });

  it('精錬分割は、同時に送っても 1 回だけ', async () => {
    const { id, agent, saved } = await start(GOLD);
    const lots = [{ id: BAR.id, weight: 100, quantity: 10, split: SPLIT }];
    await times(6, () => agent.result('update_product', { id, version: 1, lots }));
    expect((await saved()).lots).toMatchObject([
      { quantity: 1, weight: 1000 },
      { quantity: 10, weight: 100 },
    ]);
  });
});

describe('書く直前に、使えなくなる', () => {
  it('トークンを止めたら、書かない', async () => {
    const { server, browser, made, id, account, agent } = await start();
    beforeWrite({ server }, async () => {
      const response = await browser.send(`${TOKENS}/${made.body.id}`, {
        method: 'DELETE',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
      });
      expect(response.status).toBe(204);
    });
    const response = await agent.call('update_assets', { updates: [{ id, ...price(2700) }] });
    expect(response.status).toBe(401);
    expect((await openRecord(account, id)).quotes).toEqual([quoteOf(2650)]);
  });

  it('「見るだけ」にされたら、書かず、知らせない', async () => {
    const { server, owner, guest, vault, agent } = await setUpShared();
    const id = await addShared(owner, STOCK);
    beforeWrite({ server }, async () => {
      await owner.setRole(guest, 'view');
    });
    const updates = [{ id, ...price(2700) }];
    const { results } = await agent.read<Updated>('update_assets', { vault, updates });
    expect(results.map(({ updated }) => updated)).toEqual([false]);
    expect(await openShared(owner, id)).toMatchObject({ quotes: [quoteOf(2650)] });
    expect(await noticesOf(owner, 'agent-edited')).toHaveLength(0);
  });
});

describe('境界', () => {
  it('値段の日は、日本の日付が替わる時刻で、次の日まで受け取る', async () => {
    const { server, update } = await start();
    server.time = Date.UTC(2026, 11, 26, 14, 59, 59, 999);
    expect((await update(price(2700, '2026-12-27'))).message).toContain('今日まで');
    server.time += 1;
    expect((await update(price(2700, '2026-12-27'))).updated).toBe(true);
  });

  it('会社のことは、日本の日付で 30 日たつと古い', async () => {
    const asset = { ...STOCK.asset, profile: { text: '車', on: '2026-11-27' } };
    const { server, agent } = await start({ ...STOCK, asset });
    const staleOf = async () => (await agent.read<Stale>('list_stale_assets')).assets[0]?.stale;
    server.time = Date.UTC(2026, 11, 26, 14, 59, 59, 999);
    expect(await staleOf()).not.toContain('profile');
    server.time += 1;
    expect(await staleOf()).toContain('profile');
  });

  it('時計の進んだ端末が入れた値段は古いとみなし、確かめれば外れる', async () => {
    const quotes = [quoteOf(2650, -30 * DAY)];
    const { agent, update } = await start({ ...STOCK, quotes });
    const staleOf = async () =>
      (await agent.read<Stale>('list_stale_assets')).assets[0]?.stale ?? [];
    expect(await staleOf()).toContain('price');
    expect((await update(price(2650, '2026-12-24'))).updated).toBe(true);
    expect(await staleOf()).not.toContain('price');
  });

  it.each([
    [0.0003, 0.0006, true],
    [0.0003, 0.0007, false],
    [0.0003, 0.0002, true],
    [0.0003, 0.0001, false],
    [1234.5678, 2469.1356, true],
    [1234.5678, 2469.1357, false],
    [1234.5678, 617.2839, true],
    [1234.5678, 617.2838, false],
  ])('前が %s なら、%s を受け取るかは %s', async (last, next, isTaken) => {
    // 1 か月より前の値段とは、株式分割かもしれないかを比べない
    const quotes = [{ ...quoteOf(last), on: '2026-11-01' }];
    const { update } = await start({ ...STOCK, quotes });
    expect((await update(price(next))).updated).toBe(isTaken);
  });

  it('記録がいっぱいに近ければ、増える分だけを断り、ほかの資産は書ける', async () => {
    const full = { ...STOCK, quotes: [quoteOf(2650)], extra: '' };
    const size = new TextEncoder().encode(JSON.stringify(newProduct(full))).length;
    const { add, id, updateAll, saved } = await start({
      ...full,
      extra: 'x'.repeat(31 * 1024 - size - 40),
    });
    const other = await add(STOCK);
    const before = await saved();
    const isUpdated = async (update: object) =>
      (await updateAll([update])).results.map(({ updated }) => updated);
    expect(await isUpdated({ id, ...price(2700), profile: 'あ'.repeat(400) })).toEqual([false]);
    expect(await isUpdated({ id: other, ...price(2700) })).toEqual([true]);
    expect(await saved()).toEqual(before);
  });
});

describe('精錬分割', () => {
  it('本数が足りない・重さが増える・分割前の重さが違うものは、書かない', async () => {
    const { edit, saved } = await start(GOLD);
    const before = await saved();
    for (const [lot, split] of [
      [{ weight: 100, quantity: 10 }, { quantity: 3 }],
      [{ weight: 100, quantity: 11 }, {}],
      [{ weight: 100.0001, quantity: 10 }, {}],
      [{ weight: 100, quantity: 10 }, { into: 11 }],
      [{ weight: 100, quantity: 10 }, { into: 9 }],
      [{ weight: 100, quantity: 10 }, { weight: 999 }],
      [{ weight: 100, quantity: 10 }, { on: '2026-12-27' }],
      [{ weight: 100, quantity: 1.5 }, {}],
    ] as const) {
      const change = { id: BAR.id, ...lot, split: { ...SPLIT, ...split } };
      const { isError } = await edit({ lots: [change] });
      expect([change, isError]).toEqual([change, true]);
    }
    expect(await saved()).toEqual(before);
  });

  it('分割済みのバーは、もう分割せず、重さを増やす直しも断る', async () => {
    const { edit, saved } = await start({ ...GOLD, lots: [{ ...BAR, quantity: 1 }] });
    const lots = [{ id: BAR.id, weight: 100, quantity: 10, split: SPLIT }];
    await edit({ lots });
    const before = await saved();
    expect((await edit({ lots })).text).toContain('"updated":false');
    expect((await edit({ lots: [{ id: BAR.id, weight: 101 }] })).isError).toBe(true);
    expect((await edit({ lots: [{ id: BAR.id, quantity: 11 }] })).isError).toBe(true);
    expect(await saved()).toEqual(before);
  });

  it('一部を売った分割の足し方は、送り直しても増えない', async () => {
    const { edit, saved } = await start(GOLD);
    const lots = [
      {
        ...{ quantity: 4, weight: 100, cost: 9000, boughtOn: '2022-03-04' },
        split: { ...SPLIT, into: 10 },
      },
    ];
    expect((await edit({ lots })).text).toContain('"updated":true');
    expect((await edit({ lots })).text).toContain('"updated":false');
    expect((await saved()).lots).toHaveLength(2);
  });
});

describe('信用できない入力', () => {
  const ADD = { kind: 'asset', name: '架空の商事', asset: { type: 'stock-jp' } };
  const DIRTY = 'あ\u202e\u2066い\u200bう\u0007\u001b\u{e0041}';

  it('名前・持ち分・銘柄のことに、制御文字と向きを変える文字は残らない', async () => {
    const { agent, account } = await start(newProduct());
    const { product } = await agent.read<{ product: { id: string } }>('add_product', {
      ...ADD,
      name: DIRTY,
      asset: { type: 'stock-jp', code: DIRTY, sector: DIRTY, region: DIRTY, profile: DIRTY },
      lots: [{ quantity: 1, holder: DIRTY, account: DIRTY, shop: DIRTY }],
    });
    const text = JSON.stringify(await openRecord(account, product.id));
    expect(text).not.toMatch(/\p{Bidi_Control}|\u200b|\\u0007|\\u001b|\u{e0041}/u);
  });

  it.each([
    '123456',
    '12 34 56',
    '12　34　56',
    '1-2-3-4-5-6',
    '１２３－４５６',
    '123‐456',
    '123–456',
    '123\u200b456',
    '123\n456',
    '店番 001 口座 2345678',
    '١٢٣٤٥٦',
  ])('口座番号のような %j は、持ち主にも口座にも入れない', async (number) => {
    const { agent, edit, saved } = await start();
    const before = await saved();
    for (const name of ['holder', 'account']) {
      const lot = { quantity: 1, [name]: number };
      const added = await agent.result('add_product', { ...ADD, lots: [lot] });
      const edited = await edit({ lots: [{ id: LOT.id, [name]: number }] });
      for (const { text, isError } of [added, edited]) {
        expect([isError, text]).toEqual([true, expect.stringContaining('口座番号')]);
        expect(text).not.toContain(number);
      }
    }
    expect(await saved()).toEqual(before);
  });

  it('番号は、セクターと地域にも入れない。続く数字が正しい値に入る欄は、断らない', async () => {
    const { agent, edit } = await start();
    for (const name of ['sector', 'region']) {
      const asset = { type: 'stock-jp', [name]: '口座 123-4567' };
      for (const { text, isError } of [
        await agent.result('add_product', { ...ADD, asset }),
        await edit({ asset: { [name]: '口座 123-4567' } }),
      ]) {
        expect([name, isError, text]).toEqual([
          ...[name, true],
          expect.stringContaining('口座番号') as string,
        ]);
      }
    }
    const right = [
      { type: 'stock-jp', code: 'JP0000000000', profile: '売上は 1,234,567 百万円。' },
      { type: 'fund', code: '00000000', sector: '17 業種の 5 番', region: '先進国 22 か国' },
      { type: 'gold', purity: 'K24 (99.99%)' },
    ];
    for (const asset of right) {
      const lots = [asset.type === 'gold' ? { quantity: 1, weight: 100 } : { quantity: 1 }];
      const added = await agent.result('add_product', {
        ...{ kind: 'asset', name: `架空の ${asset.type}`, asset, lots },
      });
      expect([asset, added.isError, added.text]).toEqual([
        ...[asset, false],
        expect.stringContaining('"added":true') as string,
      ]);
    }
  });

  it('長すぎる文と、資産でないものへの資産の項目は、書かない', async () => {
    const { agent, add } = await start();
    const long = 'あ'.repeat(41);
    for (const input of [
      { ...ADD, asset: { type: 'stock-jp', code: long } },
      { ...ADD, lots: [{ quantity: 1, holder: long }] },
      { ...ADD, asset: { type: 'stock-jp', profile: 'あ'.repeat(401) } },
      { name: '架空の棚', lots: [{ quantity: 1 }] },
      { name: '架空の棚', asset: { type: 'stock-jp' } },
    ]) {
      expect([input, (await agent.result('add_product', input)).isError]).toEqual([input, true]);
    }
    const shelf = await add({ name: '架空の棚' });
    const before = await env.DB.prepare('SELECT count(*) AS n FROM products').first();
    for (const change of [
      { lots: [{ quantity: 1 }] },
      { dividends: [] },
      { asset: { code: '1' } },
      { dividendLog: [{ on: '2026-01-01', amount: 1 }] },
    ]) {
      const input = { id: shelf, version: 1, ...change };
      expect([change, (await agent.result('update_product', input)).isError]).toEqual([
        change,
        true,
      ]);
    }
    expect(await env.DB.prepare('SELECT count(*) AS n FROM products').first()).toEqual(before);
  });
});
