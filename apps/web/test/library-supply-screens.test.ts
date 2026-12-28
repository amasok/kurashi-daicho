// 消耗品の画面の入力と並び (docs/supplies.md の S-2)。中身は架空のもの
import {
  type CalendarDate,
  MAX_PURCHASES,
  type Product,
  type Purchase,
} from '@torisetsu/domain/library';
import { beforeEach, describe, expect, it } from 'vitest';
import { exportProducts } from '../src/contexts/library/application/export.ts';
import {
  hasMoney,
  listProducts,
  listSoon,
  search,
} from '../src/contexts/library/application/lists.ts';
import {
  applyInput,
  firstMistake,
  newInput,
  type ProductInput,
  toInput,
} from '../src/contexts/library/application/product-input.ts';
import {
  boughtFields,
  listedRise,
  parseQuantity,
  purchaseFields,
  purchaseMistake,
  seenPurchases,
  shownUnitPrice,
  toPurchaseInput,
} from '../src/contexts/library/application/supply-input.ts';
import type { Library, LibraryAccount, ProductEntry } from '../src/contexts/library/index.ts';
import {
  problemTextFor,
  roundedUnitPrice,
  shorteningText,
  sideText,
} from '../src/contexts/library/ui/messages.ts';
import { isForm, purchasePath, routeOf } from '../src/contexts/library/ui/navigation.ts';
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
const bought = (number: number, on: string, part: Partial<Purchase> = {}): Purchase => ({
  ...{ id: uuid(number), on: day(on), price: 1280, quantity: 1.5, unit: 'kg' },
  ...part,
});
const supply = (part: Partial<Product> = {}): Product => ({
  ...{ format: 1, kind: 'supply', name: '架空の洗剤', warranties: [], documents: [], editedAt: 1 },
  ...part,
});
const entry = (product: Product, id = product.name): ProductEntry => ({
  ...{ id, vaultId: 'mine', createdBy: null, version: 1, generation: 1, locked: null },
  ...{ waiting: null, unsentFiles: [], expired: [], deletedAt: null, product },
});
const entered = (part: Partial<ProductInput> = {}, first = {}): ProductInput => {
  const blank = newInput('supply', TODAY);
  return {
    ...blank,
    name: '架空の洗剤',
    ...part,
    first: blank.first && { ...blank.first, ...first },
  };
};

describe('登録', () => {
  it('名前だけで登録できる', () => {
    expect(applyInput(null, entered(), 5)).toEqual(supply({ editedAt: 5 }));
  });

  it('標準の量と、はじめの買った記録を入れられる。記録の量は標準の量になる', () => {
    const input = entered(
      { standard: { quantity: '１．５', unit: ' kg ' } },
      { amount: '1,280円' },
    );
    expect(firstMistake(input)).toBeNull();
    const product = applyInput(null, input, 5);
    expect(product?.standard).toEqual({ quantity: 1.5, unit: 'kg' });
    expect(product?.purchases).toEqual([
      { id: input.first?.ids.purchase, on: TODAY, price: 1280, quantity: 1.5, unit: 'kg' },
    ]);
  });

  it.each([
    ['quantity', { standard: { quantity: '0', unit: '' } }, {}],
    ['unit', { standard: { quantity: '', unit: 'kg' } }, {}],
    ['unit', { standard: { quantity: '1', unit: 'あ'.repeat(11) } }, {}],
    ['amount', {}, { amount: '12,80' }],
    ['boughtOn', {}, { amount: '1', boughtOn: '2026-12-28' }],
    ['boughtOn', {}, { amount: '1', boughtOn: '' }],
  ] as const)('%s を直してもらう', (item, part, first) => {
    const input = entered(part, first);
    expect(firstMistake(input)).toEqual({ item });
    expect(applyInput(null, input, 5)).toBeNull();
  });

  it('日付だけを直せば、金額のない記録になる', () => {
    const input = entered({}, { boughtOn: '2026-12-01' });
    expect(firstMistake(input)).toBeNull();
    expect(applyInput(null, input, 5)?.purchases).toEqual([
      { id: input.first?.ids.purchase, on: '2026-12-01' },
    ]);
  });

  it('編集で標準の量を替えても空にしても、買った記録は変わらない', () => {
    const before = supply({
      standard: { quantity: 1.5, unit: 'kg' },
      purchases: [bought(1, '2026-12-01')],
    });
    const input = toInput(before);
    const save = (quantity: string, unit: string) =>
      applyInput(before, { ...input, standard: { quantity, unit } }, 5);
    expect(save('2', 'kg')).toEqual({
      ...before,
      standard: { quantity: 2, unit: 'kg' },
      editedAt: 5,
    });
    expect(save('', '')).toEqual(supply({ purchases: before.purchases ?? [], editedAt: 5 }));
  });

  it('範囲を外れた標準の量があっても、ほかの欄を直せる', () => {
    const before = supply({ standard: { quantity: 2_000_000, unit: 'mg' } });
    const input = { ...toInput(before), name: '新しい名前' };
    expect(firstMistake(input, before)).toBeNull();
    expect(applyInput(before, input, 5)?.standard).toEqual(before.standard);
  });

  it('消耗品でなければ、標準の量は渡されても入れない', () => {
    const input = { ...newInput('product', TODAY), name: 'なまえ' };
    const product = applyInput(null, { ...input, standard: { quantity: '1', unit: 'kg' } }, 5);
    expect(product).not.toHaveProperty('standard');
  });
});

describe('買った', () => {
  it.each([
    ['1.5', 1.5],
    ['１，２００', 1200],
    ['0.001', 0.001],
    ['999999', 999_999],
    ['0', undefined],
    ['1000000', undefined],
    ['1.', undefined],
    ['-1', undefined],
    ['1e3', undefined],
    ['12,00', undefined],
    ['', undefined],
  ])('量「%s」を %s と読む', (text, quantity) => {
    expect(parseQuantity(text)).toBe(quantity);
  });

  it('今日・標準の量・同じ量を買ったときの金額を入れておく', () => {
    const product = supply({
      standard: { quantity: 1.5, unit: 'kg' },
      purchases: [
        bought(1, '2026-10-01', { price: 1200 }),
        bought(2, '2026-11-01', { price: 1300 }),
        // まとめて買った額を、1 つ分の額として入れない
        bought(3, '2026-12-01', { price: 2500, quantity: 3 }),
        bought(4, '2027-01-01', { price: 9999 }),
      ],
    });
    expect(boughtFields(product, TODAY)).toEqual({
      ...{ on: TODAY, price: '1300', quantity: '1.5', unit: 'kg', shop: '', note: '' },
    });
    expect(boughtFields({ ...product, standard: { quantity: 2 } }, TODAY).price).toBe('');
  });

  it('標準の量がなければ、前と同じ量と金額にする', () => {
    const product = supply({ purchases: [bought(1, '2026-12-01', { shop: '架空商店' })] });
    expect(boughtFields(product, TODAY)).toMatchObject({
      price: '1280',
      quantity: '1.5',
      shop: '',
    });
    expect(boughtFields(supply(), TODAY)).toMatchObject({ price: '', quantity: '', unit: '' });
  });

  it('先の日付と、足りない欄を断る', () => {
    const fields = { ...boughtFields(supply(), TODAY), price: '100' };
    expect(purchaseMistake(fields, TODAY)).toBeNull();
    expect(purchaseMistake({ ...fields, on: '2026-12-28' }, TODAY)).toBe('on');
    expect(purchaseMistake({ ...fields, price: '' }, TODAY)).toBeNull();
    expect(purchaseMistake({ ...fields, price: 'x' }, TODAY)).toBe('price');
    expect(purchaseMistake({ ...fields, unit: 'kg' }, TODAY)).toBe('unit');
    expect(purchaseMistake({ ...fields, shop: 'あ'.repeat(41) }, TODAY)).toBe('shop');
    expect(purchaseMistake({ ...fields, note: 'あ'.repeat(101) }, TODAY)).toBe('note');
    expect(toPurchaseInput(uuid(1), { ...fields, on: '2026-12-28' }, TODAY)).toBeNull();
  });

  it('直すときは、前から入っている、範囲を外れた値と先の日付を断らない', () => {
    const seen = bought(1, '2027-05-01', { price: 0.5, quantity: 1e7, shop: 'あ'.repeat(50) });
    const fields = { ...purchaseFields(seen), note: 'メモ' };
    expect(purchaseMistake(fields, TODAY, seen)).toBeNull();
    expect(toPurchaseInput(seen.id, fields, TODAY, seen)).toEqual({ ...seen, note: 'メモ' });
    expect(purchaseMistake({ ...fields, quantity: '10000001' }, TODAY, seen)).toBe('quantity');
  });
});

describe('保存', () => {
  let server: FakeLibraryServer;
  let hanako: LibraryAccount;
  let library: Library;
  let id: string;
  const product = () => only(library).product as Product;
  const input = (number: number, on = '2026-12-27') => ({
    ...{ id: uuid(number), on: day(on), price: 1280 },
  });

  beforeEach(async () => {
    server = new FakeLibraryServer();
    hanako = await newAccount('hanako');
    library = await new FakeDevice(server, ['hanako']).open(hanako);
    const saved = await library.edit().save(entered({ standard: { quantity: '1.5', unit: 'kg' } }));
    if (saved.status !== 'saved') throw new Error(saved.status);
    ({ id } = saved);
    await flush(library);
  });

  it('同じ画面を見て 2 回押しても、1 回分だけ記録する', async () => {
    const seen = seenPurchases(product());
    expect(await library.entries.addPurchase(id, seen, input(1))).toBeNull();
    expect(await library.entries.addPurchase(id, seen, input(2))).toBe('changed');
    expect(product().purchases).toEqual([bought(1, '2026-12-27')]);
    // 新しい内容を見てからなら、もう 1 つ足せる
    expect(await library.entries.addPurchase(id, seenPurchases(product()), input(2))).toBeNull();
    expect(product().purchases).toHaveLength(2);
  });

  it('オフラインで押した記録は端末に残り、つながると送られる', async () => {
    server.offline = true;
    const before = server.sent.length;
    expect(await library.entries.addPurchase(id, seenPurchases(product()), input(1))).toBeNull();
    await flush(library);
    expect(library.state().unsent).toBe(1);
    server.offline = false;
    await library.sync({ resend: true });
    await flush(library);
    expect(library.state().unsent).toBe(0);
    expect(server.sent.length).toBeGreaterThan(before);
  });

  it('1 件ずつ直して消せる。ほかで変わっていたら断る', async () => {
    await library.entries.addPurchase(id, seenPurchases(product()), input(1));
    const [seen] = product().purchases ?? [];
    if (!seen) throw new Error('記録がない');
    const edited = { ...input(1, '2026-12-20'), quantity: 1.5, unit: 'kg', shop: '架空商店' };
    expect(await library.entries.editPurchase(id, seen, edited)).toBeNull();
    expect(product().purchases).toEqual([bought(1, '2026-12-20', { shop: '架空商店' })]);
    expect(await library.entries.removePurchase(id, seen)).toBe('changed');
    const [now] = product().purchases ?? [];
    expect(now && (await library.entries.removePurchase(id, now))).toBeNull();
    expect(product()).not.toHaveProperty('purchases');
  });

  it('いっぱいのときに古すぎる記録を断り、文を出す', async () => {
    for (let count = 0; count < MAX_PURCHASES; count += 1) {
      await library.entries.addPurchase(id, seenPurchases(product()), input(count));
    }
    const old = input(MAX_PURCHASES, '2020-01-01');
    const problem = await library.entries.addPurchase(id, seenPurchases(product()), old);
    expect(problem).toBe('too-old');
    expect(problemTextFor(product())('too-old')).toContain('100 回分まで');
  });

  it('上限を超えている記録も、短くなるなら保存できる。長くするのは断る', async () => {
    await library.sync();
    const purchases = [bought(1, '2026-12-01'), bought(2, '2026-12-02')];
    const json = JSON.stringify({ ...product(), purchases, 知らない項目: 'あ'.repeat(10_600) });
    await server.write(hanako, id, 2, json);
    await library.sync();
    const [first] = product().purchases ?? [];
    expect(first && (await library.entries.removePurchase(id, first))).toBeNull();
    expect(product().purchases).toHaveLength(1);
    const longer = { ...toInput(product()), name: `${product().name}の長い名前` };
    expect(await library.edit(id).save(longer)).toMatchObject({ problem: 'too-large' });
    expect(await library.edit(id).save({ ...toInput(product()), name: '短い' })).toMatchObject({
      status: 'saved',
    });
  });
});

describe('見せるもの', () => {
  const every = (days: number, last: string, name: string, part: Partial<Product> = {}) => {
    const at = Date.parse(last);
    const on = (back: number) => new Date(at - back * days * 864e5).toISOString().slice(0, 10);
    const purchases = [bought(1, on(2)), bought(2, on(1)), bought(3, on(0))];
    return entry(supply({ name, purchases, ...part }));
  };

  it('目安が近いものと過ぎたものだけを、近い順に出す', () => {
    const entries = [
      every(30, '2026-12-01', '4 日後'),
      every(30, '2026-11-20', '過ぎた'),
      every(30, '2026-12-20', 'まだ先'),
      every(10, '2026-06-01', '買わなくなった'),
      every(30, '2026-12-01', 'もう買わない', { disposedOn: TODAY }),
      every(30, '2026-12-01', '消した', { deletedAt: 1 }),
      entry(supply({ name: '1 回だけ', purchases: [bought(1, '2026-12-01')] })),
    ];
    expect(listSoon(entries, TODAY).map(({ entry: { id }, daysLeft }) => [id, daysLeft])).toEqual([
      ['過ぎた', -7],
      ['4 日後', 4],
    ]);
  });

  it('金額の入った買った記録があれば、メニューに「お金」を出す。もう買わないものも数える', () => {
    const paid = supply({ purchases: [bought(1, '2020-01-01')] });
    expect(hasMoney([entry(paid)])).toBe(true);
    expect(hasMoney([entry({ ...paid, disposedOn: TODAY })])).toBe(true);
    expect(hasMoney([entry({ ...paid, deletedAt: 1 })])).toBe(false);
    expect(hasMoney([entry(supply())])).toBe(false);
  });

  it('値上がりは、どの記録の単価かと一緒に返す。単価は、小さいときだけ細かく出す', () => {
    const purchases = [
      bought(1, '2026-10-01', { price: 100, quantity: 12, unit: '個' }),
      bought(2, '2026-11-01', { price: 100, quantity: 12, unit: '個' }),
      bought(3, '2026-12-01', { price: 120, quantity: 12, unit: '個' }),
    ];
    const rise = listedRise(supply({ purchases }), TODAY);
    expect(rise).toMatchObject({ rate: 0.2, purchase: { id: uuid(3) } });
    expect(roundedUnitPrice(rise?.usual ?? 0)).toBe(8.33);
    expect(roundedUnitPrice(853.33)).toBe(853);
    expect(shownUnitPrice(bought(1, '2026-10-01', { quantity: 1 }))).toBeUndefined();
  });

  it('店とメモで探せる', () => {
    const purchases = [bought(1, '2026-12-01', { shop: 'ホシゾラ商店', note: '特売' })];
    const items = listProducts([entry(supply({ purchases }))], TODAY);
    expect(search(items, 'ほしぞら 特売')).toHaveLength(1);
    expect(search(items, '1280')).toHaveLength(0);
  });

  it('CSV に、標準の量と買った記録の列がある', async () => {
    const product = supply({
      standard: { quantity: 1.5, unit: 'kg' },
      purchases: [bought(2, '2026-12-02', { note: 'まとめ\n買い' }), bought(1, '2026-12-01')],
    });
    const { csv } = await exportedBy(
      exportProducts(personalOnly([{ id: 'r1', product }]), 1, () => {
        throw new Error('ファイルはない');
      }),
    );
    expect(csv).toContain('"標準の量","買った記録"');
    expect(csv).toContain(
      '"1.5 kg","2026-12-01 1280 円 1.5 kg\n2026-12-02 1280 円 1.5 kg まとめ 買い"',
    );
  });

  it('大きすぎるときに、買った記録を減らすよう伝える', () => {
    const purchases = Array.from({ length: 20 }, (_, count) => bought(count, '2026-12-01'));
    expect(shorteningText(supply({ purchases, note: 'あ' }))).toContain('買った記録');
    expect(shorteningText(supply({ purchases, note: 'あ'.repeat(2000) }))).toContain('メモ');
  });

  it('もう買わない日の重なりは、手放したと書かない', () => {
    const conflict = { key: 'disposedOn', item: 'disposedOn', mine: TODAY, theirs: undefined };
    const text = (side: 'mine' | 'theirs') =>
      sideText(conflict as Parameters<typeof sideText>[0], side, supply(), supply());
    expect([text('mine'), text('theirs')]).toEqual(['2026年12月27日に買うのをやめた', 'また買う']);
  });

  it('買った記録の場所は、入力の画面とみなす', () => {
    const path = purchasePath(uuid(1), uuid(2));
    expect(routeOf(path)).toEqual({ screen: 'purchase', id: uuid(1), entryId: uuid(2) });
    expect(isForm(path)).toBe(true);
    expect(routeOf(`/products/${uuid(1)}/purchases/new`)).toBeNull();
  });
});
