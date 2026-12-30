// 家にある量と、金額のない記録の画面を壊しにいく (docs/supplies.md の S-4b)。中身は架空のもの
import {
  type CalendarDate,
  MAX_PURCHASES,
  MAX_STOCKS,
  type Product,
  type Purchase,
  type Stock,
  stockGap,
} from '@torisetsu/domain/library';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { exportProducts } from '../src/contexts/library/application/export.ts';
import {
  applyInput,
  firstMistake,
  newInput,
} from '../src/contexts/library/application/product-input.ts';
import {
  boughtFields,
  parseStockQuantity,
  recounted,
  seenPurchases,
  seenStocks,
  toPurchaseInput,
} from '../src/contexts/library/application/supply-input.ts';
import type { Library, LibraryAccount } from '../src/contexts/library/index.ts';
import {
  exportedBy,
  FakeDevice,
  FakeLibraryServer,
  flush,
  newAccount,
  only,
  personalOnly,
} from './support/library.ts';

const day = (text: string) => text as CalendarDate;
const TODAY = day('2026-12-27');
const uuid = (number: number) => `${String(number).padStart(8, '0')}-1111-4111-8111-111111111111`;
const shortId = (number: number) => String(number).padStart(12, '0');
const stock = (number: number, quantity: number, on = '2026-12-27'): Stock => ({
  ...{ id: shortId(number), on: day(on), quantity, unit: '本' },
});
const supply = (part: Partial<Product> = {}): Product => ({
  ...{ format: 1, kind: 'supply', name: '架空の洗剤', warranties: [], documents: [], editedAt: 1 },
  ...part,
});

describe('範囲の境', () => {
  it.each([
    ['0', 0],
    ['０', 0],
    ['0.0', 0],
    ['0.001', 0.001],
    ['999999', 999_999],
    ['999,999', 999_999],
    ['0.0009', undefined],
    ['999999.001', undefined],
    ['-0', undefined],
    ['1e3', undefined],
    ['0x1', undefined],
    ['Infinity', undefined],
    ['', undefined],
    ['=1', undefined],
  ])('家にある量の %j', (text, expected) => {
    expect(parseStockQuantity(text)).toBe(expected);
  });

  it('登録で、買った日だけを直すと、金額のない記録と在庫が 1 つずつ。空に消せば、記録しない', () => {
    const entered = (first: object) => {
      const blank = newInput('supply', TODAY);
      if (!blank.first) throw new Error('はじめの入力がない');
      return { ...blank, name: '架空の洗剤', first: { ...blank.first, ...first } };
    };
    const both = entered({ boughtOn: '2026-12-01', stock: { quantity: '2', unit: ' ' } });
    expect(firstMistake(both)).toBeNull();
    const product = applyInput(null, both, 5);
    expect(product?.purchases).toEqual([{ id: both.first.ids.purchase, on: '2026-12-01' }]);
    expect(product?.stocks).toEqual([{ id: both.first.ids.stock, on: TODAY, quantity: 2 }]);
    // 押し直しても、ID は同じ
    expect(applyInput(null, both, 5)).toEqual(product);
    expect(applyInput(null, entered({ boughtOn: '' }), 5)).not.toHaveProperty('purchases');
    // 金額があるのに日がなければ、断る
    expect(firstMistake(entered({ boughtOn: '', amount: '100' }))).toEqual({ item: 'boughtOn' });
    expect(firstMistake(entered({ boughtOn: '2026-12-28' }))).toEqual({ item: 'boughtOn' });
  });

  it('CSV の量の列は、単位が式や引用符や改行でも、日で始まる 1 つの欄になる', async () => {
    const stocks = [{ ...stock(1, 2), unit: '",=1+1\r\n@' }];
    const items = [{ id: 'r1', product: supply({ stocks }) }];
    const { csv } = await exportedBy(
      exportProducts(personalOnly(items), 1, () => {
        throw new Error('ファイルはない');
      }),
    );
    expect(csv.split('\r\n')).toHaveLength(3);
    expect(
      csv.split('\r\n')[1]?.endsWith(',"2026-12-27 2 "",=1+1 @","","",,,"","","","","","","",""'),
    ).toBe(true);
  });
});

describe('保存を壊しにいく', () => {
  let server: FakeLibraryServer;
  let hanako: LibraryAccount;
  let device: FakeDevice;
  let library: Library;
  let id: string;
  const product = (of = library) => only(of).product as Product;
  const count = (number: number, quantity: number, on?: string, of = library) =>
    of.entries.addStock(id, seenStocks(product(of)), stock(number, quantity, on));
  /** 「買った」を、画面と同じに押す。数えた量があれば足す */
  const buy = (
    number: number,
    { of = library, on = '2026-12-27', seen = seenPurchases(product(of)) } = {},
  ) => {
    const fields = { ...boughtFields(product(of), TODAY), on };
    const purchase = toPurchaseInput(uuid(number), fields, TODAY);
    if (!purchase) throw new Error('入力がない');
    return of.entries.addPurchase(id, seen, purchase, recounted(product(of), fields)?.after);
  };
  const secondTab = async () => {
    const other = device.tab();
    other.open(hanako);
    await other.sync();
    await device.idle();
    return other;
  };

  beforeEach(async () => {
    server = new FakeLibraryServer();
    hanako = await newAccount('hanako');
    device = new FakeDevice(server, ['hanako']);
    library = await device.open(hanako);
    const input = { ...newInput('supply', TODAY), name: '架空の洗剤' };
    const saved = await library.edit().save({ ...input, standard: { quantity: '1', unit: '本' } });
    if (saved.status !== 'saved') throw new Error(saved.status);
    ({ id } = saved);
    await flush(library);
  });

  it('同じ中身を見ている 2 つの「買った」を同時に押しても、1 回分で、量も 1 回だけ足す', async () => {
    await count(1, 3);
    const other = await secondTab();
    const seen = seenPurchases(product());
    const results = await Promise.all([buy(1, { seen }), buy(2, { of: other, seen })]);
    expect(results.filter((problem) => problem === null)).toHaveLength(1);
    await device.idle();
    await flush(library);
    expect(product().purchases).toHaveLength(1);
    expect(product().stocks).toEqual([stock(1, 4)]);
  });

  it('「買った」を開いている間に、別のタブで数え直したら断り、古い量から足さない', async () => {
    await count(1, 3);
    const seen = seenPurchases(product());
    const fields = boughtFields(product(), TODAY);
    const after = recounted(product(), fields)?.after;
    const other = await secondTab();
    expect(await count(2, 8, undefined, other)).toBeNull();
    await device.idle();
    const purchase = { id: uuid(1), on: TODAY, quantity: 1, unit: '本' };
    expect(await library.entries.addPurchase(id, seen, purchase, after)).toBe('changed');
    expect(product()).not.toHaveProperty('purchases');
    expect(product().stocks?.map(({ quantity }) => quantity)).toEqual([3, 8]);
  });

  it('2 つのタブで同じ量を数えても、記録は 1 つ', async () => {
    const other = await secondTab();
    const seen = seenStocks(product());
    const results = await Promise.all([
      library.entries.addStock(id, seen, stock(1, 3)),
      other.entries.addStock(id, seen, stock(2, 3)),
    ]);
    expect(results.filter((problem) => problem === null)).toHaveLength(1);
    await device.idle();
    // もう片方が最新を読む前に数えると、見ていたものと違うので断られる
    await vi.waitFor(() => {
      expect(product(other).stocks).toEqual(product().stocks);
      expect(product(other).stocks).toHaveLength(1);
    });
    expect(await count(3, 3, undefined, other)).toBeNull();
    await device.idle();
    await flush(library);
    expect(product().stocks).toHaveLength(1);
  });

  it('片方のタブが抜けを足すか残した後は、もう片方の「このままにする」を断る', async () => {
    await count(1, 1, '2026-12-01');
    await count(2, 3);
    const gap = stockGap(product(), TODAY);
    if (!gap) throw new Error('抜けがない');
    const other = await secondTab();
    expect(await buy(1, { of: other, on: '2026-12-02' })).toBeNull();
    await device.idle();
    expect(await library.entries.keepStockGap(id, gap, TODAY)).toBe('changed');
    await device.idle();
    await flush(library);
    expect(product().stocks?.some((each) => 'extra' in each)).toBe(false);
  });

  it('オフラインの「このままにする」と、別の端末の「家にある量」が、どちらも残る', async () => {
    await count(1, 1, '2026-12-01');
    await count(2, 3, '2026-12-10');
    await flush(library);
    const elsewhere = await new FakeDevice(server, ['hanako']).open(hanako);
    server.offline = true;
    const gap = stockGap(product(), TODAY);
    if (!gap) throw new Error('抜けがない');
    expect(await library.entries.keepStockGap(id, gap, TODAY)).toBeNull();
    server.offline = false;
    expect(await count(3, 2, '2026-12-20', elsewhere)).toBeNull();
    await flush(elsewhere);
    await library.sync({ resend: true });
    await device.idle();
    await flush(library);
    expect(product().stocks?.map(({ quantity, extra }) => [quantity, extra])).toEqual([
      [1, undefined],
      [3, 2],
      [2, undefined],
    ]);
  });

  it('在庫が 12 あるときも、同じ日の「買った」は置き換えで、どれも外れない', async () => {
    for (let number = 1; number <= MAX_STOCKS; number += 1) {
      await count(number, number, `2026-12-${String(27 - MAX_STOCKS + number)}`);
    }
    expect(await buy(1)).toBeNull();
    expect(product().stocks).toHaveLength(MAX_STOCKS);
    expect(product().stocks?.map(({ quantity }) => quantity)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 13,
    ]);
  });

  it('買った記録が 100 のとき、古すぎる日は量も変えず、新しい日は両方を 1 回で保存する', async () => {
    const purchases = Array.from({ length: MAX_PURCHASES }, (_, number): Purchase => ({
      ...{ id: uuid(1000 + number), on: day('2026-11-01'), quantity: 1, unit: '本' },
    }));
    await count(1, 3, '2026-10-01');
    await count(2, 3);
    for (const [number, each] of purchases.entries()) {
      const added = await library.entries.addPurchase(id, seenPurchases(product()), each);
      expect([number, added]).toEqual([number, null]);
    }
    await flush(library);
    const [sent, before] = [server.sent.length, product()];
    expect(await buy(1, { on: '2026-10-01' })).toBe('too-old');
    await flush(library);
    expect(server.sent).toHaveLength(sent);
    expect(product()).toEqual(before);
    expect(await buy(2)).toBeNull();
    await flush(library);
    expect(server.sent).toHaveLength(sent + 1);
    expect(product().purchases).toHaveLength(MAX_PURCHASES);
    expect(product().stocks?.at(-1)?.quantity).toBe(4);
  }, 60_000);

  it('大きさの上限で断るときは、買った記録も量も変えない', async () => {
    await count(1, 9);
    let problem: string | null = null;
    let number = 0;
    while (problem === null && number < MAX_PURCHASES) {
      number += 1;
      const before = product();
      problem = await library.entries.addPurchase(
        id,
        seenPurchases(before),
        { id: uuid(number), on: TODAY, shop: 'あ'.repeat(40), note: 'あ'.repeat(100) },
        { ...stock(1, 9), quantity: 9 + number },
      );
      if (problem !== null) expect(product()).toEqual(before);
    }
    expect(problem).toBe('too-large');
  }, 60_000);

  it('数えた量に足しても、金額を空にしても、知らない項目は残る', async () => {
    await count(1, 3);
    await flush(library);
    const [found] = product().stocks ?? [];
    if (!found) throw new Error('記録がない');
    const known = { ...found, future: { a: 1 } } as Stock;
    // 新しい版の端末が、知らない項目を付けた
    const kept = only(library).product as Product & { stocks: Stock[] };
    kept.stocks[0] = known;
    expect(await buy(1)).toBeNull();
    expect(product().stocks).toEqual([{ ...known, quantity: 4 }]);
    const [after] = product().stocks ?? [];
    if (!after) throw new Error('記録がない');
    expect(await library.entries.editStock(id, after, stock(1, 0))).toBeNull();
    expect(product().stocks).toEqual([{ ...known, quantity: 0 }]);
  });
});
