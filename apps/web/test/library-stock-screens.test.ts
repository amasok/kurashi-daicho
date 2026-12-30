// 家にある量と、金額のない記録の画面 (docs/supplies.md の S-4b)。中身は架空のもの
import {
  type CalendarDate,
  careId,
  MAX_STOCKS,
  type Product,
  type Purchase,
  type Stock,
  stockGap,
  supplyOutlook,
} from '@torisetsu/domain/library';
import { beforeEach, describe, expect, it } from 'vitest';
import { exportProducts } from '../src/contexts/library/application/export.ts';
import {
  applyInput,
  firstMistake,
  newInput,
} from '../src/contexts/library/application/product-input.ts';
import {
  boughtFields,
  countedFields,
  type PurchaseFields,
  recounted,
  seenPurchases,
  seenStocks,
  stockFields,
  stockMistake,
  toPurchaseInput,
  toStockInput,
} from '../src/contexts/library/application/supply-input.ts';
import type { Library, LibraryAccount } from '../src/contexts/library/index.ts';
import { problemTextFor, shorteningText } from '../src/contexts/library/ui/messages.ts';
import { isForm, routeOf, stockPath } from '../src/contexts/library/ui/navigation.ts';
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
const bought = (number: number, on: string, part: Partial<Purchase> = {}): Purchase => ({
  ...{ id: uuid(number), on: day(on), quantity: 1, unit: '本' },
  ...part,
});
const left = (number: number, on: string, quantity: number, part: Partial<Stock> = {}): Stock => ({
  ...{ id: shortId(number), on: day(on), quantity, unit: '本' },
  ...part,
});
const supply = (part: Partial<Product> = {}): Product => ({
  ...{ format: 1, kind: 'supply', name: '架空の洗剤', warranties: [], documents: [], editedAt: 1 },
  ...part,
});

describe('登録', () => {
  const entered = (first: object, standard = { quantity: '1', unit: '本' }) => {
    const blank = newInput('supply', TODAY);
    if (!blank.first) throw new Error('はじめの入力がない');
    return { ...blank, name: '架空の洗剤', standard, first: { ...blank.first, ...first } };
  };

  it('家にある量を、買った記録と一緒に入れられる。単位を省けば、標準の単位', () => {
    const input = entered({ stock: { quantity: '３', unit: '' }, amount: '980' });
    expect(firstMistake(input)).toBeNull();
    const product = applyInput(null, input, 5);
    expect(product?.stocks).toEqual([
      { id: input.first.ids.stock, on: TODAY, quantity: 3, unit: '本' },
    ]);
    expect(product?.purchases).toHaveLength(1);
  });

  it('買った記録がなくても、0 でも、違う単位でも入れられる', () => {
    const input = entered({ stock: { quantity: '0', unit: '箱' } }, { quantity: '', unit: '' });
    const product = applyInput(null, input, 5);
    expect(product?.stocks).toMatchObject([{ quantity: 0, unit: '箱' }]);
    expect(product).not.toHaveProperty('purchases');
  });

  it.each([
    ['stock', { quantity: '-1', unit: '' }],
    ['stock', { quantity: '1000000', unit: '' }],
    ['stock', { quantity: '', unit: '本' }],
    ['stockUnit', { quantity: '1', unit: 'あ'.repeat(11) }],
  ])('%s を直してもらう', (item, stock) => {
    expect(firstMistake(entered({ stock }))).toEqual({ item });
    expect(applyInput(null, entered({ stock }), 5)).toBeNull();
  });
});

describe('入れておくものと、断るもの', () => {
  it('量は空で、単位は、標準・前に数えたとき・最後に買ったときの順に取る', () => {
    const purchases = [bought(1, '2026-12-01', { unit: '袋' })];
    const stocks = [left(1, '2026-12-02', 2, { unit: '箱' })];
    const standard = { quantity: 1, unit: '本' };
    const unitOf = (part: Partial<Product>) => countedFields(supply(part), TODAY).unit;
    expect(countedFields(supply({ purchases, stocks, standard }), TODAY)).toEqual({
      ...{ on: TODAY, quantity: '', unit: '本' },
    });
    expect([unitOf({ purchases, stocks }), unitOf({ purchases }), unitOf({})]).toEqual([
      ...['箱', '袋', ''],
    ]);
  });

  it('先の日付と、量のないものを断る。前から入っている値は残せる', () => {
    const fields = { on: TODAY, quantity: '0', unit: '本' };
    expect(stockMistake(fields, TODAY)).toBeNull();
    expect(stockMistake({ ...fields, on: '2026-12-28' }, TODAY)).toBe('on');
    expect(stockMistake({ ...fields, quantity: '' }, TODAY)).toBe('quantity');
    expect(stockMistake({ ...fields, unit: 'あ'.repeat(11) }, TODAY)).toBe('unit');
    const seen = left(1, '2027-01-01', 1e7, { unit: 'あ'.repeat(12) });
    expect(toStockInput(seen.id, stockFields(seen), TODAY, seen)).toEqual(seen);
  });

  it('金額は、同じ量を買ったときの、金額のある記録から取る', () => {
    const purchases = [bought(1, '2026-10-01', { price: 500 }), bought(2, '2026-11-01')];
    expect(boughtFields(supply({ purchases }), TODAY).price).toBe('500');
  });

  it('抜けているかもしれない分は、期間の最後の日と、足りない量を入れ、金額は空にする', () => {
    const product = supply({
      purchases: [bought(1, '2026-09-01', { price: 500, quantity: 2 })],
      stocks: [left(1, '2026-10-01', 1), left(2, '2026-11-01', 3)],
    });
    const gap = stockGap(product, TODAY);
    expect(gap).toBeDefined();
    expect(boughtFields(product, TODAY, gap)).toMatchObject({
      ...{ on: '2026-11-01', price: '', quantity: '2', unit: '本' },
    });
  });
});

describe('数えた日と同じ日の「買った」', () => {
  const product = supply({
    standard: { quantity: 1.1, unit: 'kg' },
    stocks: [
      left(1, '2026-12-27', 5, { unit: 'kg' }),
      left(2, '2026-12-27', 2.2, { unit: 'ＫＧ' }),
      left(3, '2026-12-20', 0, { unit: 'kg' }),
    ],
  });
  const on = (part: Partial<PurchaseFields>) =>
    recounted(product, { ...boughtFields(product, TODAY), ...part })?.after;

  it('並びの後ろの記録に、同じ量を足す。量を空にすれば、標準の量', () => {
    expect(on({})).toEqual({ id: shortId(2), on: TODAY, quantity: 3.3, unit: 'ＫＧ' });
    expect(on({ quantity: '', unit: '' })?.quantity).toBe(3.3);
    expect(on({ on: '2026-12-20' })).toMatchObject({ id: shortId(3), quantity: 1.1 });
  });

  it.each([
    ['数えていない日', { on: '2026-12-26' }],
    ['違う単位', { unit: 'g' }],
    ['読めない量', { quantity: 'x' }],
    ['足すと上限を超える', { quantity: '999999' }],
  ])('%s なら、聞かない', (_name, part) => {
    expect(on(part)).toBeUndefined();
  });

  it('量が分からなければ、聞かない', () => {
    const plain = supply({ stocks: product.stocks ?? [] });
    expect(recounted(plain, boughtFields(plain, TODAY))).toBeUndefined();
  });
});

describe('保存', () => {
  let server: FakeLibraryServer;
  let hanako: LibraryAccount;
  let library: Library;
  let id: string;
  const product = (of = library) => only(of).product as Product;
  const stock = (number: number, quantity: number, on = '2026-12-27') => ({
    ...{ id: shortId(number), on: day(on), quantity, unit: '本' },
  });
  const count = async (number: number, quantity: number, on?: string) =>
    library.entries.addStock(id, seenStocks(product()), stock(number, quantity, on));

  beforeEach(async () => {
    server = new FakeLibraryServer();
    hanako = await newAccount('hanako');
    library = await new FakeDevice(server, ['hanako']).open(hanako);
    const input = { ...newInput('supply', TODAY), name: '架空の洗剤' };
    const saved = await library.edit().save({ ...input, standard: { quantity: '1', unit: '本' } });
    if (saved.status !== 'saved') throw new Error(saved.status);
    ({ id } = saved);
    await flush(library);
  });

  it('「買った」と一緒に、数えた量にも足し、1 回の書き込みで送る', async () => {
    await count(1, 3);
    await flush(library);
    const before = server.sent.length;
    const fields = boughtFields(product(), TODAY);
    const purchase = toPurchaseInput(uuid(1), fields, TODAY);
    const after = recounted(product(), fields)?.after;
    if (!purchase || !after) throw new Error('入力がない');
    const seen = seenPurchases(product());
    expect(await library.entries.addPurchase(id, seen, purchase, after)).toBeNull();
    // 続けて押しても、2 回分にならない
    const again = { ...purchase, id: uuid(2) };
    expect(await library.entries.addPurchase(id, seen, again, after)).toBe('changed');
    await flush(library);
    expect(server.sent).toHaveLength(before + 1);
    expect(product().purchases).toEqual([bought(1, '2026-12-27')]);
    expect(product().stocks).toEqual([stock(1, 4)]);
  });

  it('見せていた量がほかで変わっていたら、足した量で上書きしない', async () => {
    await count(1, 3);
    const seen = seenPurchases(product());
    const [found] = product().stocks ?? [];
    if (!found) throw new Error('記録がない');
    expect(await library.entries.editStock(id, found, stock(1, 5))).toBeNull();
    const purchase = { id: uuid(1), on: TODAY };
    expect(await library.entries.addPurchase(id, seen, purchase, stock(1, 4))).toBe('changed');
    expect(product().stocks).toEqual([stock(1, 5)]);
    expect(product()).not.toHaveProperty('purchases');
  });

  it('同じ日に同じ量を入れ直しても、記録も書き込みも増えず、抜けをまた聞かない', async () => {
    await count(1, 1, '2026-12-01');
    await count(2, 3);
    const gap = stockGap(product(), TODAY);
    if (!gap) throw new Error('抜けがない');
    expect(await library.entries.keepStockGap(id, gap, TODAY)).toBeNull();
    await flush(library);
    const [sent, before] = [server.sent.length, product()];
    expect(await count(3, 3)).toBeNull();
    await flush(library);
    expect(server.sent).toHaveLength(sent);
    expect(product()).toEqual(before);
    expect(stockGap(product(), TODAY)).toBeUndefined();
    // 数え直して違えば足し、後のものを使う。前と同じ量に戻しても、後のものになる
    expect(await count(4, 2)).toBeNull();
    expect(await count(5, 3)).toBeNull();
    expect(product().stocks?.map(({ quantity }) => quantity)).toEqual([1, 3, 2, 3]);
  });

  it('「このままにする」は、開き直しても、ほかの端末でも効く', async () => {
    await count(1, 1, '2026-12-01');
    await count(2, 3);
    const gap = stockGap(product(), TODAY);
    if (!gap) throw new Error('抜けがない');
    expect(await library.entries.keepStockGap(id, gap, TODAY)).toBeNull();
    expect(await library.entries.keepStockGap(id, gap, TODAY)).toBe('changed');
    await flush(library);
    const other = await new FakeDevice(server, ['hanako']).open(hanako);
    expect(product(other).stocks).toHaveLength(2);
    expect(stockGap(product(other), TODAY)).toBeUndefined();
  });

  it('オフラインで入れた量は端末に残り、つながると送られる。直して消せる', async () => {
    server.offline = true;
    expect(await count(1, 3)).toBeNull();
    await flush(library);
    expect(library.state().unsent).toBe(1);
    server.offline = false;
    await library.sync({ resend: true });
    await flush(library);
    expect(library.state().unsent).toBe(0);
    const [seen] = product().stocks ?? [];
    if (!seen) throw new Error('記録がない');
    expect(await library.entries.editStock(id, seen, stock(1, 0, '2026-12-20'))).toBeNull();
    expect(await library.entries.removeStock(id, seen)).toBe('changed');
    expect(await library.entries.removeStock(id, stock(1, 0, '2026-12-20'))).toBeNull();
    expect(product()).not.toHaveProperty('stocks');
  });

  it('いっぱいのときに古すぎる記録を断り、家にある量の文を出す', async () => {
    for (let number = 1; number <= MAX_STOCKS; number += 1) {
      await count(number, number, `2026-12-${String(number).padStart(2, '0')}`);
    }
    const problem = await count(99, 1, '2026-11-01');
    expect(problem).toBe('too-old-stock');
    expect(problemTextFor(product())('too-old-stock')).toContain('家にある量は 12 回分まで');
  });

  it('金額を空で記録し、後から入れて、また空にできる', async () => {
    const seen = seenPurchases(product());
    const fields = { ...boughtFields(product(), TODAY), price: '' };
    const save = async (price: string) => {
      const [found] = product().purchases ?? [];
      const input = toPurchaseInput(uuid(1), { ...fields, price }, TODAY, found);
      if (!found || !input) throw new Error('記録がない');
      expect(await library.entries.editPurchase(id, found, input)).toBeNull();
      return product().purchases?.[0];
    };
    const purchase = toPurchaseInput(uuid(1), fields, TODAY);
    expect(purchase && (await library.entries.addPurchase(id, seen, purchase))).toBeNull();
    expect(product().purchases).toEqual([bought(1, '2026-12-27')]);
    expect(await save('980')).toMatchObject({ price: 980 });
    expect(await save('')).not.toHaveProperty('price');
  });
});

describe('見せるもの', () => {
  it('CSV に、いちばん新しい量の列がある', async () => {
    const stocks = [left(2, '2026-12-20', 2), left(1, '2026-12-01', 3)];
    const items = [{ id: 'r1', product: supply({ stocks }) }];
    const { csv } = await exportedBy(
      exportProducts(personalOnly(items), 1, () => {
        throw new Error('ファイルはない');
      }),
    );
    const [header, row] = csv.split('\r\n');
    expect(header?.includes(',"家にある量","給油"')).toBe(true);
    expect(row?.endsWith(',"2026-12-20 2 本","","",,,"","","","","","","",""')).toBe(true);
  });

  it('大きすぎるときは、家にある量も、買った記録と合わせて数える', () => {
    const purchases = Array.from({ length: 10 }, (_, number) => bought(number, '2026-12-01'));
    const stocks = Array.from({ length: 12 }, (_, number) => left(number, '2026-12-01', 1));
    const note = 'あ'.repeat(450);
    expect(shorteningText(supply({ purchases, note }))).toContain('「メモ」');
    expect(shorteningText(supply({ purchases, stocks, note }))).toContain('買った記録');
  });

  it('家にある量の場所は、入力の画面とみなす', () => {
    const path = stockPath(uuid(1), careId(uuid(2)));
    expect(routeOf(path)).toEqual({ screen: 'stock', id: uuid(1), entryId: careId(uuid(2)) });
    expect(isForm(path)).toBe(true);
    expect(routeOf(`/products/${uuid(1)}/stocks/new`)).toBeNull();
  });

  it('在庫 2 回だけで、目安が出る', () => {
    const stocks = [left(1, '2026-12-01', 3), left(2, '2026-12-21', 2)];
    expect(supplyOutlook(supply({ stocks }), TODAY)).toMatchObject({ expectedDays: 40 });
  });
});
