import { describe, expect, it } from 'vitest';
import { addedByAgent, editedByAgent, uncheckedItems } from './agent-mark.ts';
import { mergeProducts } from './merge.ts';
import {
  MAX_LIVE_RECORD_BYTES,
  MAX_PURCHASES,
  parseProduct,
  type Product,
  type Purchase,
} from './product.ts';
import {
  addPurchase,
  priceRise,
  type PurchaseInput,
  purchasesOf,
  removePurchase,
  replacePurchase,
  supplyOutlook,
  supplySpending,
  withStandard,
} from './purchases.ts';
import { addDays } from './calendar-date.ts';
import { date, id, supply, without } from './test-support.ts';

const START = date('2026-01-01');
const at = (day: number) => addDays(START, day);
const bought = (number: number, day: number, rest: Partial<Purchase> = {}): Purchase => ({
  ...{ id: id(1000 + number), on: at(day), price: 1000, quantity: 1, unit: '本' },
  ...rest,
});
const withAll = (...purchases: Purchase[]): Product => ({ ...supply, purchases });
/** 1 日に 1 回ずつ、上限まで */
const full = withAll(...Array.from({ length: MAX_PURCHASES }, (_, day) => bought(day, day)));
const utf8Length = (value: string) =>
  Array.from(value, (letter) => letter.codePointAt(0) ?? 0).reduce(
    (total, code) => total + (code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4),
    0,
  );
const idsOf = (product: Product) => product.purchases?.map((each) => each.id) ?? [];

function added(product: Product, input: Partial<PurchaseInput> = {}): Product {
  const result = addPurchase(product, { id: id(1), on: at(500), price: 900, ...input }, 2000);
  if (typeof result === 'string') throw new Error(result);
  expect(parseProduct(JSON.stringify(result))).toEqual({ status: 'editable', product: result });
  return result;
}
function merged(base: Product, mine: Product, theirs: Product): Product {
  const result = mergeProducts({ base, mine, theirs });
  if (result.status !== 'merged') throw new Error(result.status);
  return result.product;
}

describe('足す・直す・消す', () => {
  it('量を省くと標準の量と単位を書き込み、後で標準を変えても残る', () => {
    const first = added(supply, { shop: ' 店\nの名 ' });
    expect(first.purchases?.at(-1)).toEqual({
      ...{ id: id(1), on: at(500), price: 900, quantity: 1.5, unit: 'kg', shop: '店 の名' },
    });
    const changed = withStandard(first, { quantity: 2, unit: '袋' }, 3000);
    if (changed === 'invalid') throw new Error(changed);
    expect(changed.standard).toEqual({ quantity: 2, unit: '袋' });
    expect(changed.purchases).toEqual(first.purchases);
    expect(added(supply, { quantity: 3 }).purchases?.at(-1)).toMatchObject({ unit: 'kg' });
    expect(added(supply, { quantity: 3, unit: '' }).purchases?.at(-1)).not.toHaveProperty('unit');
    expect(added(supply, { unit: '' }).purchases?.at(-1)).toMatchObject({ unit: 'kg' });
    const plain = without(supply, 'standard') as Product;
    expect(added(plain).purchases?.at(-1)).not.toHaveProperty('quantity');
  });

  it('決まりに合わないものを断る', () => {
    const input = { id: id(1), on: at(0), price: 100 };
    for (const bad of [
      { price: -1 },
      { price: 1.5 },
      { price: Number.NaN },
      { quantity: 0 },
      { quantity: -1 },
      { quantity: Infinity },
      { quantity: 1e7 },
      { unit: '本' },
      { quantity: 1, unit: 'あ'.repeat(11) },
      { shop: 'あ'.repeat(41) },
      { note: 'あ'.repeat(101) },
    ]) {
      expect(addPurchase(supply, { ...input, ...bad }, 1), JSON.stringify(bad)).toBe('invalid');
    }
    expect(addPurchase({ ...supply, kind: 'car' }, input, 1)).toBe('invalid');
    expect(addPurchase(supply, { ...input, id: id(81) }, 1)).toBe('changed');
    expect(replacePurchase(supply, input, 1)).toBe('changed');
    expect(withStandard(supply, { quantity: 0 }, 1)).toBe('invalid');
  });

  it('直すと、省いた項目が消え、知らない項目と、前からの範囲外の値は残る', () => {
    const odd = { ...bought(1, 1), price: -5, note: 'あ'.repeat(300), later: true };
    const result = replacePurchase(
      withAll(odd),
      { id: odd.id, on: at(2), price: -5, note: odd.note },
      2000,
    );
    expect(result).toMatchObject({ editedAt: 2000 });
    expect((result as Product).purchases).toEqual([
      { id: odd.id, on: at(2), price: -5, note: odd.note, later: true },
    ]);
    const kept = { id: odd.id, on: at(1), price: 1, unit: 'kg', shop: 'あ\n'.repeat(30) };
    expect(replacePurchase(withAll(kept), { ...kept, on: at(2) }, 2000)).toMatchObject({
      purchases: [{ on: at(2), unit: 'kg' }],
    });
    expect(removePurchase(withAll(odd), odd.id, 3)).not.toHaveProperty('purchases');
  });

  it('いっぱいなら、いちばん古いものを外す。それより古いものは足さない', () => {
    const next = added(full);
    expect(idsOf(next)).toEqual([...idsOf(full).slice(1), id(1)]);
    expect(addPurchase(full, { id: id(1), on: at(-1), price: 1 }, 1)).toBe('too-old');
    expect(idsOf(added(full, { on: at(0) }))).toContain(id(1));
  });

  it('大きさの上限を超えるなら、前の記録を変えずに断る。減らすことはできる', () => {
    const texts = { shop: '店'.repeat(40), note: 'あ'.repeat(100), quantity: 1, unit: '本' };
    let product: Product = without(supply, 'purchases');
    let problem: unknown;
    for (let day = 0; day < MAX_PURCHASES && problem === undefined; day += 1) {
      const result = addPurchase(
        product,
        { id: id(2000 + day), on: at(day), price: 100, ...texts },
        1,
      );
      if (typeof result === 'string') problem = result;
      else product = result;
    }
    expect(problem).toBe('too-large');
    const bytes = utf8Length(JSON.stringify(product)) + 29;
    expect(bytes).toBeLessThanOrEqual(MAX_LIVE_RECORD_BYTES);
    expect(bytes).toBeGreaterThan(MAX_LIVE_RECORD_BYTES - 700);
    const large = { ...product, note: 'あ'.repeat(2000) };
    const [first] = product.purchases ?? [];
    if (!first) throw new Error('記録がない');
    expect(replacePurchase(large, { ...first, note: '' }, 2)).toMatchObject({ editedAt: 2 });
  });

  it('ふつうの長さの店とメモなら、100 回分が、長いメモと写真があっても収まる', () => {
    const product = {
      ...full,
      note: 'あ'.repeat(2000),
      picture: { documentId: id(3), thumbnail: 'A'.repeat(5462) },
      purchases: full.purchases?.map((each) => ({ ...each, shop: '駅前の架空商店' })) ?? [],
    };
    expect(typeof addPurchase(product, { id: id(1), on: at(200), price: 100 }, 1)).toBe('object');
  });
});

describe('2 台の重なり', () => {
  it('別々に足したものは両方残り、直したものは消したものより残る', () => {
    const mine = added(supply, { id: id(1) });
    const theirs = removePurchase(added(supply, { id: id(2) }), id(81), 3000);
    expect(new Set(idsOf(merged(supply, mine, theirs)))).toEqual(new Set([id(82), id(1), id(2)]));
    const edited = replacePurchase(supply, { id: id(81), on: at(9), price: 1 }, 2000) as Product;
    expect(merged(supply, edited, theirs).purchases).toContainEqual({
      ...{ id: id(81), on: at(9), price: 1 },
    });
  });

  it('いっぱいの所へ両方が足すと、新しい 100 個が残る', () => {
    const mine = added(full, { id: id(1), on: at(300) });
    let theirs = full;
    for (const number of [2, 3, 4])
      theirs = added(theirs, { id: id(number), on: at(200 + number) });
    for (const result of [merged(full, mine, theirs), merged(full, theirs, mine)]) {
      expect(purchasesOf(result).map((each) => each.id)).toEqual([
        ...idsOf(full).slice(4),
        ...[2, 3, 4, 1].map(id),
      ]);
    }
  });

  it('外したものを、もう片方が直していても、生き返り続けない', () => {
    const [oldest] = full.purchases ?? [];
    if (!oldest) throw new Error('記録がない');
    const edited = replacePurchase(full, { ...oldest, note: '直した' }, 2000) as Product;
    const server = added(full);
    const result = merged(full, edited, server);
    expect(result.purchases).toHaveLength(MAX_PURCHASES);
    expect(idsOf(result)).not.toContain(oldest.id);
    expect(idsOf(result)).toContain(id(1));
  });

  it('新しい画面が上限を上げていたら、その数まで残す', () => {
    const more = withAll(...(full.purchases ?? []), bought(200, 200), bought(201, 201));
    const mine = { ...more, name: '新しい名前' };
    expect(merged(more, mine, removePurchase(more, id(1201), 9)).purchases).toHaveLength(101);
    expect(added(more).purchases).toHaveLength(102);
  });

  it('上限で外れた分の「確かめていない」印は、残さない。消した印は残す', () => {
    let product = addedByAgent(full, 'お手伝い', 1);
    for (let count = 1; count <= 5; count += 1) {
      const next = added(product, { id: id(count), on: at(200 + count) });
      product = editedByAgent(product, next, 'お手伝い', 1 + count);
    }
    const marks = () => uncheckedItems(product).filter((key) => key.startsWith('purchase:'));
    expect(marks()).toEqual(idsOf(product).map((each) => `purchase:${each}`));
    product = editedByAgent(product, removePurchase(product, id(1005), 9), 'お手伝い', 9);
    expect(marks()).toContain(`purchase:${id(1005)}`);

    // 上限を超えた記録でも、消したものは消したと分かる
    const more = withAll(...(full.purchases ?? []), bought(200, 200));
    const less = editedByAgent(more, removePurchase(more, id(1000), 9), 'お手伝い', 9);
    expect(uncheckedItems(less)).toEqual([`purchase:${id(1000)}`]);

    const agent = addedByAgent(full, 'お手伝い', 1);
    const [mine, theirs] = [
      added(agent, { id: id(1), on: at(300) }),
      added(agent, { id: id(2), on: at(300) }),
    ];
    const result = merged(agent, mine, theirs);
    for (const key of uncheckedItems(result).filter((each) => each.startsWith('purchase:'))) {
      expect(idsOf(result)).toContain(key.slice('purchase:'.length));
    }
  });

  it('標準の量は 1 つの値として聞き、知らない項目が違えば選ばせない', () => {
    const [mine, theirs] = [2, 3].map((quantity) => ({ ...supply, standard: { quantity } }));
    if (!mine || !theirs) throw new Error('ない');
    expect(mergeProducts({ base: supply, mine, theirs })).toMatchObject({
      conflicts: [{ key: 'standard', mine: { quantity: 2 }, theirs: { quantity: 3 } }],
    });
    const later = { ...theirs, standard: { quantity: 3, later: 1 } };
    expect(mergeProducts({ base: supply, mine, theirs: later }).status).toBe('update-required');
  });
});

describe('次の目安', () => {
  const outlook = (today: number, ...purchases: Purchase[]) =>
    supplyOutlook(withAll(...purchases), at(today));

  it('買った日が 2 日分に満たなければ、出さない', () => {
    expect(supplyOutlook(without(supply, 'purchases'), at(0))).toEqual({
      ...{ status: 'too-few', needed: 2 },
    });
    expect(outlook(9, bought(1, 1))).toEqual({ status: 'too-few', needed: 1 });
    expect(outlook(9, bought(1, 1), bought(2, 1))).toEqual({ status: 'too-few', needed: 1 });
    // 先の日付は、まだ買っていない
    expect(outlook(9, bought(1, 1), bought(2, 10))).toEqual({ status: 'too-few', needed: 1 });
  });

  it('消耗品でないか、もう買わないか、消したものには出さない', () => {
    expect(supplyOutlook({ ...supply, kind: 'car' }, at(0))).toBeUndefined();
    expect(supplyOutlook({ ...supply, disposedOn: at(0) }, at(0))).toBeUndefined();
    expect(supplyOutlook({ ...supply, deletedAt: 1 }, at(0))).toBeUndefined();
  });

  it('まとめて買った分だけ、先になる。前にまとめて買った分は、割って数える', () => {
    expect(outlook(61, bought(1, 0), bought(2, 30), bought(3, 60, { quantity: 3 }))).toMatchObject({
      ...{ status: 'later', expectedDays: 90, dueOn: at(150), daysLeft: 89, lastOn: at(60) },
    });
    expect(outlook(121, bought(1, 0, { quantity: 4 }), bought(2, 120))).toMatchObject({
      expectedDays: 30,
    });
    // 同じ日の 2 回は、足して 1 回にする
    expect(outlook(31, bought(1, 0), bought(2, 30), bought(3, 30))).toMatchObject({
      expectedDays: 60,
    });
  });

  it('外れた間隔が 1 つあっても、動かない。見るのは直近の 6 回', () => {
    const usual = [0, 30, 60, 90, 290, 320].map((day, index) => bought(index, day));
    expect(outlook(321, ...usual)).toMatchObject({ expectedDays: 30 });
    const faster = [0, 90, 180, 270, 280, 290, 300, 310, 320, 330].map((day, index) =>
      bought(index, day),
    );
    expect(outlook(331, ...faster)).toMatchObject({ expectedDays: 10 });
  });

  it('単位が変わったら、同じ単位の回だけを使い、なければ間隔だけで見る', () => {
    const grams = [bought(1, 0, { unit: 'kg' }), bought(2, 40, { unit: 'kg' })];
    expect(outlook(81, ...grams, bought(3, 80, { quantity: 1000, unit: 'g' }))).toMatchObject({
      expectedDays: 40,
    });
    expect(outlook(81, ...grams, bought(3, 80, { quantity: 2, unit: 'ＫＧ' }))).toMatchObject({
      expectedDays: 80,
    });
  });

  it('量が 0 や極端な値でも、1 日から 3650 日に収まる', () => {
    for (const quantity of [0, -1, 1e-300, 1e300, 0.001, 999_999]) {
      for (const other of [1, 0, 0.001, 999_999]) {
        const result = outlook(
          400,
          bought(1, 0, { quantity }),
          bought(2, 365, { quantity: other }),
        );
        if (result?.status === 'too-few' || !result) throw new Error('目安がない');
        expect(result.expectedDays).toBeGreaterThanOrEqual(1);
        expect(result.expectedDays).toBeLessThanOrEqual(3650);
        expect(result.dueOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        expect(Number.isInteger(result.daysLeft)).toBe(true);
      }
    }
  });

  it('「そろそろ」と「買わなくなった？」の境目', () => {
    const status = (gap: number, today: number) =>
      outlook(gap + today, bought(1, 0), bought(2, gap))?.status;
    expect([status(60, 52), status(60, 53), status(60, 119), status(60, 120)]).toEqual([
      ...['later', 'soon', 'soon', 'lapsed'],
    ]);
    // 間隔の 2 割
    expect([status(10, 7), status(10, 8)]).toEqual(['later', 'soon']);
    expect([status(1, 0), status(1, 1), status(1, 2)]).toEqual(['later', 'soon', 'lapsed']);
  });

  it('月末とうるう日をまたぐ', () => {
    const product = withAll(
      { id: id(1), on: date('2028-01-30') },
      { id: id(2), on: date('2028-02-29') },
    );
    expect(supplyOutlook(product, date('2028-02-29'))).toMatchObject({ dueOn: '2028-03-30' });
  });
});

describe('値上がり', () => {
  const rise = (...prices: (number | Partial<Purchase>)[]) =>
    priceRise(
      withAll(
        ...prices.map((price, day) =>
          bought(day, day, typeof price === 'number' ? { price } : price),
        ),
      ),
      at(50),
    );

  it('3 回目から、ちょうど 15% で出す', () => {
    expect(rise(100, 200)).toBeUndefined();
    expect(rise(100, 100, 114)).toBeUndefined();
    for (const usual of [100, 200, 700, 1000]) {
      const latest = Math.round(usual * 1.15);
      expect(rise(usual, usual, latest)).toEqual({
        ...{ latest, usual, rate: 0.15 },
      });
    }
    expect(rise(100, 100, 900, 100, 100)).toBeUndefined();
  });

  it('同じ単位の単価だけを比べ、使えない値と先の日付は除く', () => {
    expect(rise(100, 100, { price: 300, quantity: 3 })).toBeUndefined();
    expect(rise(100, 100, { price: 300, unit: '箱' })).toBeUndefined();
    expect(rise(100, 100, 130, { price: 1, quantity: 0 }, { price: -1 })?.rate).toBe(0.3);
    expect(rise(100, 100, { price: 900, on: at(51) })).toBeUndefined();
    expect(rise(0, 0, 100)).toBeUndefined();
  });
});

describe('月の実績', () => {
  const spent = (today: string, ...items: [string, number][]) =>
    supplySpending(
      [withAll(...items.map(([on, price], n) => bought(n, 0, { on: date(on), price })))],
      date(today),
    );

  it('はじめの記録から 6 か月までは、たった月数で割る', () => {
    expect(supplySpending([], at(0))).toBeUndefined();
    expect(spent('2026-06-30', ['2026-06-30', 900])).toEqual({
      monthly: 900,
      months: 1,
      unpriced: 0,
    });
    expect(spent('2026-06-30', ['2026-05-30', 900])).toEqual({
      monthly: 450,
      months: 2,
      unpriced: 0,
    });
    expect(
      spent('2026-08-31', ['2025-01-01', 5000], ['2026-02-28', 5000], ['2026-03-01', 600]),
    ).toEqual({ monthly: 100, months: 6, unpriced: 0 });
    expect(spent('2026-06-30', ['2026-07-01', 900])).toBeUndefined();
  });

  it('もう買わないものは入れ、消したものと範囲外の額は入れない', () => {
    const one = withAll(bought(1, 0), bought(2, 1, { price: -1 }));
    expect(supplySpending([{ ...one, disposedOn: at(2) }], at(2))).toEqual({
      ...{ monthly: 1000, months: 1, unpriced: 1 },
    });
    expect(supplySpending([{ ...one, deletedAt: 1 }], at(2))).toBeUndefined();
  });
});

it('壊れた値の扱いは、ほかの並びと同じ', () => {
  const read = (part: object) => parseProduct(JSON.stringify({ ...supply, ...part })).status;
  const entry = bought(1, 1);
  for (const part of [
    { purchases: [{ ...entry, price: -1, quantity: 0, unit: 'あ'.repeat(99), later: {} }] },
    { purchases: [] },
    { purchases: Array.from({ length: 150 }, (_, day) => bought(day, day)) },
    { standard: { quantity: -1, later: 1 } },
  ]) {
    expect(read(part)).toBe('editable');
  }
  for (const part of [
    { purchases: {} },
    { purchases: [{ ...entry, on: '2026-02-29' }] },
    { purchases: [{ ...entry, price: '100' }] },
    { purchases: [{ ...entry, shop: ' ' }] },
    { purchases: [entry, entry] },
    { standard: 1 },
    { standard: { unit: 'kg' } },
  ]) {
    expect(read(part), JSON.stringify(part)).toBe('invalid');
  }
});
