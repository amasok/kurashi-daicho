// 消耗品の画面の入力と保存を壊しにいく (docs/supplies.md の「記録の形」「画面」)。中身は架空のもの
import {
  type CalendarDate,
  MAX_LIVE_RECORD_BYTES,
  MAX_PURCHASES,
  type Product,
  type Purchase,
  uncheckedItems,
} from '@torisetsu/domain/library';
import { beforeEach, describe, expect, it } from 'vitest';
import { listSoon } from '../src/contexts/library/application/lists.ts';
import {
  applyInput,
  firstMistake,
  newInput,
  toInput,
} from '../src/contexts/library/application/product-input.ts';
import {
  boughtFields,
  purchaseFields,
  purchaseMistake,
  seenPurchases,
  toPurchaseInput,
} from '../src/contexts/library/application/supply-input.ts';
import type { Library, LibraryAccount, ProductEntry } from '../src/contexts/library/index.ts';
import { showsAmount, sideText, uncheckedText } from '../src/contexts/library/ui/messages.ts';
import { FakeDevice, FakeLibraryServer, flush, newAccount, only } from './support/library.ts';

const day = (text: string) => text as CalendarDate;
const TODAY = day('2026-12-27');
const uuid = (number: number) => `${String(number).padStart(8, '0')}-2222-4222-8222-222222222222`;
const bought = (number: number, part: Partial<Purchase> = {}): Purchase => ({
  ...{ id: uuid(number), on: day('2026-12-01'), price: 1280, quantity: 1.5, unit: 'kg' },
  ...part,
});
const supply = (part: object = {}): Product => ({
  ...{ format: 1, kind: 'supply', name: '架空の洗剤', warranties: [], documents: [], editedAt: 1 },
  ...part,
});
const entry = (product: Product): ProductEntry => ({
  ...{ id: product.name, vaultId: 'mine', createdBy: null, version: 1, generation: 1 },
  ...{ locked: null, waiting: null, unsentFiles: [], expired: [], deletedAt: null, product },
});
const fieldsOf = (product: Product, part: object = {}) => ({
  ...boughtFields(product, TODAY),
  price: '100',
  ...part,
});

describe('量を空にする', () => {
  it('量と単位を両方空にすれば、足すときも直すときも通る', () => {
    const product = supply({ standard: { quantity: 1.5, unit: 'kg' } });
    const added = toPurchaseInput(uuid(1), fieldsOf(product, { quantity: '', unit: '' }), TODAY);
    expect(added).toMatchObject({ quantity: undefined, unit: undefined });
    const seen = bought(1);
    const edited = { ...purchaseFields(seen), quantity: '', unit: '' };
    expect(toPurchaseInput(seen.id, edited, TODAY, seen)).toMatchObject({ unit: '' });
  });
});

describe('入れておいた値は、そのまま記録できる', () => {
  it('範囲を外れた前の金額は、入れておかない', () => {
    const product = supply({ purchases: [bought(1, { price: 0.5 })] });
    expect(boughtFields(product, TODAY).price).toBe('');
  });
});

describe('入力', () => {
  it.each([
    ['１，２８０円', 1280],
    ['￥１，２８０', 1280],
    ['0', 0],
  ])('金額「%s」を %s と読む', (price, expected) => {
    const fields = { ...boughtFields(supply(), TODAY), price };
    expect(toPurchaseInput(uuid(1), fields, TODAY)?.price).toBe(expected);
  });

  it.each(['-1', '1e3', '12,80', '1.5', ' ', '•••円'])('金額「%s」は断る', (price) => {
    const fields = { ...boughtFields(supply(), TODAY), price };
    expect(purchaseMistake(fields, TODAY)).toBe('price');
  });

  it.each(['', '2026-02-29', '2027-01-01', '2026-12-28', 'abc'])('日付「%s」は断る', (on) => {
    const fields = { ...boughtFields(supply(), TODAY), price: '1', on };
    expect(purchaseMistake(fields, TODAY)).toBe('on');
  });
});

describe('編集で失わない', () => {
  const before = supply({
    standard: { quantity: 2_000_000, unit: 'あ'.repeat(12), 後の版の項目: 1 },
    purchases: [{ ...bought(1), 後の版の項目: 2 }, bought(2, { quantity: 1e7 })],
    後の版の項目: { a: 3 },
  });

  it('名前だけを直しても、標準の量・買った記録・知らない項目はそのまま', () => {
    const input = { ...toInput(before), name: '新しい名前' };
    expect(firstMistake(input, before)).toBeNull();
    expect(applyInput(before, input, 5)).toEqual({ ...before, name: '新しい名前', editedAt: 5 });
  });

  it('ほかの種類は、知らない標準の量を直さずに残す', () => {
    const car = { ...before, kind: 'car' } as Product;
    const saved = applyInput(car, { ...toInput(car), name: 'くるま' }, 5);
    expect(saved?.standard).toEqual(before.standard);
    expect(saved?.purchases).toEqual(before.purchases);
  });

  it('登録の画面で、消耗品の欄を入れたまま別の種類にしても、入らない', () => {
    const input = { ...newInput('car', TODAY), name: 'くるま' };
    const saved = applyInput(null, { ...input, standard: { quantity: '0', unit: 'kg' } }, 5);
    expect(saved).not.toHaveProperty('standard');
    expect(saved).not.toHaveProperty('purchases');
  });
});

describe('同時に動かす', () => {
  let server: FakeLibraryServer;
  let hanako: LibraryAccount;
  let device: FakeDevice;
  let library: Library;
  let id: string;
  const product = (of = library) => only(of).product as Product;
  const input = (number: number) => ({ id: uuid(number), on: TODAY, price: 100 });
  const ids = (of = library) => (product(of).purchases ?? []).map((each) => each.id).sort();
  const buy = (number: number, of = library) =>
    of.entries.addPurchase(id, seenPurchases(product(of)), input(number));

  beforeEach(async () => {
    server = new FakeLibraryServer();
    hanako = await newAccount('hanako');
    device = new FakeDevice(server, ['hanako']);
    library = await device.open(hanako);
    const saved = await library.edit().save({ ...newInput('supply', TODAY), name: '架空の洗剤' });
    if (saved.status !== 'saved') throw new Error(saved.status);
    ({ id } = saved);
    await flush(library);
  });

  it('同じ端末の 2 つのタブが同時に押しても、1 回分', async () => {
    const other = device.tab();
    other.open(hanako);
    await other.sync();
    await device.idle();
    const seen = seenPurchases(product());
    const results = await Promise.all([
      library.entries.addPurchase(id, seen, input(1)),
      other.entries.addPurchase(id, seen, input(2)),
    ]);
    expect([...results].sort()).toEqual(['changed', null].sort());
    await flush(library);
    expect(ids()).toHaveLength(1);
  });

  it('2 台がオフラインで記録すると、両方残る', async () => {
    const second = new FakeDevice(server, ['hanako']);
    const other = await second.open(hanako);
    server.offline = true;
    expect(await buy(1)).toBeNull();
    expect(await buy(2, other)).toBeNull();
    server.offline = false;
    for (const each of [library, other]) {
      await each.sync({ resend: true });
      await flush(each);
    }
    await library.sync({ fresh: true });
    expect(ids()).toEqual([uuid(1), uuid(2)]);
    expect(ids(other)).toEqual([uuid(1), uuid(2)]);
  });

  it('送っている途中にもう 1 つ記録しても、直しても、どれも失わず 2 回にならない', async () => {
    const gate = server.hold('put');
    expect(await buy(1)).toBeNull();
    await gate.reached;
    expect(await buy(2)).toBeNull();
    const [first] = product().purchases ?? [];
    if (!first) throw new Error('記録がない');
    const edited = { ...first, price: 200 };
    expect(await library.entries.editPurchase(id, first, edited)).toBeNull();
    gate.release();
    await flush(library);
    expect(library.state().unsent).toBe(0);
    const other = await new FakeDevice(server, ['hanako']).open(hanako);
    expect(ids(other)).toEqual([uuid(1), uuid(2)]);
    expect(product(other).purchases?.find((each) => each.id === first.id)?.price).toBe(200);
  });

  it('応答だけを失っても、送り直しで 2 回にならない', async () => {
    server.lose('put');
    expect(await buy(1)).toBeNull();
    await library.flush();
    await library.sync({ resend: true });
    await flush(library);
    expect(library.state().unsent).toBe(0);
    expect(ids()).toEqual([uuid(1)]);
  });

  it.each(['trouble', 'daily-limit', 'unreachable'] as const)(
    '送信が %s で失敗しても、記録は端末に残り、後で 1 回だけ送られる',
    async (code) => {
      server.fail('put', code);
      expect(await buy(1)).toBeNull();
      await library.flush();
      await library.sync({ resend: true });
      await flush(library);
      expect(library.state().unsent).toBe(0);
      expect(ids()).toEqual([uuid(1)]);
    },
  );

  it('まとめて上限を超えた記録は、減らしても収まるまで送らず、増える保存は断る', async () => {
    const purchases = [bought(1), bought(2), bought(3)];
    const json = JSON.stringify({ ...product(), purchases, 知らない項目: 'あ'.repeat(10_600) });
    expect(new TextEncoder().encode(json).length).toBeGreaterThan(MAX_LIVE_RECORD_BYTES);
    await server.write(hanako, id, 2, json);
    await library.sync({ fresh: true });
    const sent = server.sent.length;
    const [first] = product().purchases ?? [];
    expect(first && (await library.entries.removePurchase(id, first))).toBeNull();
    await flush(library);
    await library.sync({ resend: true });
    await flush(library);
    expect(server.sent).toHaveLength(sent);
    expect(library.state().unsent).toBe(1);
    expect(await buy(9)).toBe('too-large');
    // 買った記録のほかの道でも、増える保存は通さない
    const longer = { ...toInput(product()), name: `${product().name}の長い名前` };
    expect(await library.edit(id).save(longer)).toMatchObject({ problem: 'too-large' });
    expect(await library.dispose(only(library), TODAY)).toBe('too-large');
    expect(ids()).toEqual([uuid(2), uuid(3)]);
    expect(server.sent).toHaveLength(sent);
  });

  it('上限まで記録した後も、押すたびに数は増えない', async () => {
    for (let count = 0; count < MAX_PURCHASES + 2; count += 1) {
      expect(await buy(count)).toBeNull();
    }
    await flush(library);
    expect(product().purchases).toHaveLength(MAX_PURCHASES);
  });

  it('エージェントが入れた印は、直した記録の分だけ消え、「合っています」で全部消える', async () => {
    const agent = { name: '架空のエージェント', at: 9, action: 'edited' };
    const unchecked = [`purchase:${uuid(1)}`, `purchase:${uuid(2)}`, 'standard'];
    const marked = {
      ...product(),
      standard: { quantity: 1.5, unit: 'kg' },
      purchases: [bought(1), bought(2)],
      agent: { ...agent, unchecked },
    };
    await server.write(hanako, id, 2, JSON.stringify(marked));
    await library.sync({ fresh: true });
    expect(uncheckedText(product())).toBe('標準の量、買った記録 2 つ');
    const [first] = product().purchases ?? [];
    expect(first && (await library.entries.editPurchase(id, first, first))).toBeNull();
    expect(uncheckedItems(product())).toEqual([`purchase:${uuid(2)}`, 'standard']);
    expect(await library.confirm(only(library))).toBeNull();
    expect(uncheckedItems(product())).toEqual([]);
  });

  it('エージェントの印は、記録の編集の画面の保存でも消える', async () => {
    const agent = { name: '架空', at: 9, action: 'added', unchecked: ['standard', 'name'] };
    const marked = { ...product(), standard: { quantity: 1 }, agent };
    await server.write(hanako, id, 2, JSON.stringify(marked));
    await library.sync({ fresh: true });
    expect(await library.edit(id).save(toInput(product()))).toMatchObject({ status: 'saved' });
    expect(uncheckedItems(product())).toEqual([]);
  });
});

describe('見せるもの', () => {
  it('手放した・消した消耗品は、「そろそろ」に出ない', () => {
    const purchases = [bought(1, { on: day('2026-10-30') }), bought(2, { on: day('2026-11-29') })];
    const rows = (part: object) => listSoon([entry(supply({ purchases, ...part }))], TODAY);
    expect(rows({})).toHaveLength(1);
    // まだ先のものは出ない
    expect(listSoon([entry(supply({ purchases }))], day('2026-11-30'))).toHaveLength(0);
    expect(rows({ disposedOn: TODAY })).toHaveLength(0);
    expect(rows({ deletedAt: 1 })).toHaveLength(0);
  });

  it('買った記録の重なりは、隠している間は金額を出さず、見るまで選ばせない', () => {
    const conflict = {
      ...{ key: `purchase:${uuid(1)}`, item: 'purchase' },
      mine: bought(1, { price: 98765 }),
      theirs: undefined,
    } as unknown as Parameters<typeof sideText>[0];
    expect(showsAmount(conflict)).toBe(true);
    const text = sideText(conflict, 'mine', supply(), supply(), true);
    expect(text).toContain('•••円');
    expect(text.replaceAll(',', '')).not.toContain('98765');
  });
});
