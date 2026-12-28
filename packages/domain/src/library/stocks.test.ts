// 家にある量と、金額のない買った記録 (docs/supplies.md)。値は架空のもの
import { describe, expect, it } from 'vitest';
import { addedByAgent, editedByAgent, uncheckedItems } from './agent-mark.ts';
import { parseProduct as parsePrevious } from './before-care.fixture.ts';
import { addDays } from './calendar-date.ts';
import { mergeProducts } from './merge.ts';
import { MAX_STOCKS, parseProduct, type Product, type Purchase, type Stock } from './product.ts';
import {
  addPurchase,
  maybeSamePurchase,
  priceRise,
  replacePurchase,
  supplyOutlook,
  supplySpending,
} from './purchases.ts';
import {
  addStock,
  keepStockGap,
  removeStock,
  replaceStock,
  stockGap,
  type StockInput,
} from './stocks.ts';
import { careIdOf, date, id, supply, without } from './test-support.ts';

const START = date('2026-01-01');
const at = (day: number) => addDays(START, day);
const bought = (number: number, day: number, rest: Partial<Purchase> = {}): Purchase => ({
  ...{ id: id(1000 + number), on: at(day), quantity: 1, unit: '本' },
  ...rest,
});
const left = (day: number, quantity: number, rest: Partial<Stock> = {}): Stock => ({
  ...{ id: careIdOf(day), on: at(day), quantity, unit: '本' },
  ...rest,
});
const withAll = (stocks: Stock[], ...purchases: Purchase[]): Product => ({
  ...without(supply, 'purchases'),
  ...{ stocks, purchases },
});
const outlook = (today: number, stocks: Stock[], ...purchases: Purchase[]) =>
  supplyOutlook(withAll(stocks, ...purchases), at(today));
const full = withAll(Array.from({ length: MAX_STOCKS }, (_, day) => left(day, 20 - day)));
const idsOf = (product: Product) => product.stocks?.map((each) => each.id) ?? [];

function done(result: Product | string): Product {
  if (typeof result === 'string') throw new Error(result);
  expect(parseProduct(JSON.stringify(result))).toEqual({ status: 'editable', product: result });
  return result;
}
const added = (product: Product, input: Partial<StockInput> = {}) =>
  done(addStock(product, { id: careIdOf(900), on: at(500), quantity: 3, ...input }, 2000));
function merged(base: Product, mine: Product, theirs: Product): Product {
  const result = mergeProducts({ base, mine, theirs });
  if (result.status !== 'merged') throw new Error(result.status);
  return done(result.product);
}

describe('足す・直す・消す', () => {
  it('単位を省くと標準の単位になる。0 も入れられる', () => {
    expect(added(supply).stocks).toEqual([
      { id: careIdOf(900), on: at(500), quantity: 3, unit: 'kg' },
    ]);
    expect(added(supply, { quantity: 0, unit: '' }).stocks).toEqual([
      { id: careIdOf(900), on: at(500), quantity: 0 },
    ]);
    expect(added(supply).purchases).toEqual(supply.purchases);
  });

  it('決まりに合わないものを断る', () => {
    const input = { id: careIdOf(1), on: at(0), quantity: 1 };
    for (const quantity of [-1, 0.0001, 1e6, Number.NaN, Infinity]) {
      expect(addStock(supply, { ...input, quantity }, 1), String(quantity)).toBe('invalid');
    }
    expect(addStock(supply, { ...input, unit: 'あ'.repeat(11) }, 1)).toBe('invalid');
    expect(addStock({ ...supply, kind: 'home' }, input, 1)).toBe('invalid');
    expect(addStock(added(supply, { id: input.id }), input, 1)).toBe('changed');
    expect(replaceStock(supply, input, 1)).toBe('changed');
  });

  it('直すと、知らない項目と、前からの範囲外の値が残る。日か単位が変われば「そのまま」は消える', () => {
    const odd = { ...left(1, -5, { extra: 2 }), later: true };
    const product = withAll([odd]);
    expect(done(replaceStock(product, { ...odd, unit: ' 本' }, 9)).stocks).toEqual([odd]);
    expect(done(replaceStock(product, { ...odd, on: at(2) }, 9)).stocks).toEqual([
      { ...without(odd, 'extra'), on: at(2) },
    ]);
    const changed = replaceStock(product, { id: odd.id, on: at(1), quantity: 4, unit: '箱' }, 9);
    expect(done(changed).stocks).toEqual([
      { id: odd.id, on: at(1), quantity: 4, unit: '箱', later: true },
    ]);
    expect(removeStock(product, odd.id, 9)).not.toHaveProperty('stocks');
  });

  it('いっぱいなら、いちばん古いものを外す。それより古いものは足さない', () => {
    expect(idsOf(added(full))).toEqual([...idsOf(full).slice(1), careIdOf(900)]);
    const older = { id: careIdOf(900), on: at(-1), quantity: 1 };
    expect(addStock(full, older, 1)).toBe('too-old');
  });

  it('大きさの上限を超えるなら断る。消すことはできる', () => {
    const large = { ...full, note: 'あ'.repeat(11_000) };
    expect(addStock({ ...large, stocks: [] }, { id: careIdOf(1), on: at(1), quantity: 1 }, 1)).toBe(
      'too-large',
    );
    expect(idsOf(removeStock(large, careIdOf(0), 1))).toHaveLength(MAX_STOCKS - 1);
  });

  it('1 つ前の画面で直しても残る', () => {
    const stuffed = {
      ...full,
      stocks: Array.from({ length: 40 }, (_, index) => ({
        ...left(index, -1, { unit: '単'.repeat(50), extra: 1e300 }),
        later: { deep: [1] },
      })),
    };
    const read = parsePrevious(JSON.stringify(stuffed));
    if (read.status !== 'editable') throw new Error(read.status);
    expect(parseProduct(JSON.stringify({ ...read.product, name: '新しい名前' }))).toEqual({
      status: 'editable',
      product: { ...stuffed, name: '新しい名前' },
    });
  });

  it('型の違い・暦にない日・ID の重なりは読まない', () => {
    const stock = left(1, 1);
    for (const stocks of [
      ...[{}, [{ ...stock, on: '2026-02-29' }], [{ ...stock, quantity: '1' }]],
      ...[[without(stock, 'quantity')], [{ ...stock, unit: ' ' }], [stock, stock]],
    ]) {
      const json = JSON.stringify({ ...supply, stocks });
      expect(parseProduct(json).status, json).toBe('invalid');
    }
  });
});

describe('2 台の重なりと、確かめていない印', () => {
  it('別々に足したものは両方残り、直したものは消したものより残る', () => {
    const base = withAll([left(1, 5), left(2, 4)]);
    const mine = done(replaceStock(added(base), { ...left(1, 6) }, 2000));
    const theirs = added(removeStock(base, careIdOf(1), 3000), { id: careIdOf(901) });
    const result = merged(base, mine, theirs);
    expect(new Set(idsOf(result))).toEqual(new Set([1, 2, 900, 901].map(careIdOf)));
    expect(result.stocks).toContainEqual(left(1, 6));
  });

  it('両方が別の量に直したら聞き、知らない項目が違えば選ばせない', () => {
    const base = withAll([left(1, 5)]);
    const [mine, theirs] = [withAll([left(1, 4)]), withAll([left(1, 3)])];
    expect(mergeProducts({ base, mine, theirs })).toMatchObject({
      conflicts: [{ item: 'stock', mine: { quantity: 4 }, theirs: { quantity: 3 } }],
    });
    const later = { ...left(1, 3), later: 1 };
    expect(mergeProducts({ base, mine, theirs: withAll([later]) }).status).toBe('update-required');
  });

  it('いっぱいの所へ両方が足すと、新しいものが残り、外したものは生き返り続けない', () => {
    const mine = done(replaceStock(added(full), left(1, 9), 2000));
    const theirs = added(added(full, { id: careIdOf(901) }), { id: careIdOf(902) });
    for (const result of [merged(full, mine, theirs), merged(full, theirs, mine)]) {
      expect(new Set(idsOf(result))).toEqual(
        new Set([...idsOf(full).slice(3), ...[900, 901, 902].map(careIdOf)]),
      );
    }
  });

  it('新しい画面が上限を上げていたら、その数まで残す', () => {
    const more = withAll([...(full.stocks ?? []), left(20, 1), left(21, 1)]);
    const theirs = removeStock(more, careIdOf(21), 9);
    expect(merged(more, { ...more, name: '新しい名前' }, theirs).stocks).toHaveLength(13);
  });

  it('上限で外れた分の印は残さない。人が直した分の印も外れる', () => {
    let product = addedByAgent(full, 'お手伝い', 1);
    const base = product;
    for (const number of [901, 902]) {
      const next = added(product, { id: careIdOf(number) });
      product = editedByAgent(product, next, 'お手伝い', number);
    }
    const marks = (of: Product) => uncheckedItems(of).filter((key) => key.startsWith('stock:'));
    expect(marks(product)).toEqual(idsOf(product).map((each) => `stock:${each}`));
    const result = merged(base, added(base), product);
    expect(marks(result).every((key) => idsOf(result).includes(key.slice(6)))).toBe(true);
    const checked = done(replaceStock(product, left(5, 1), 9));
    expect(marks(checked)).not.toContain(`stock:${careIdOf(5)}`);
    const removed = editedByAgent(product, removeStock(product, careIdOf(5), 9), 'お手伝い', 9);
    expect(marks(removed)).toContain(`stock:${careIdOf(5)}`);
  });
});

describe('目安', () => {
  it('在庫 2 回なら、買った記録がなくても出る', () => {
    expect(outlook(20, [left(0, 5), left(20, 3)])).toEqual({
      ...{ status: 'later', dueOn: at(50), daysLeft: 30, expectedDays: 30, lastOn: at(20) },
      stock: { on: at(20), quantity: 3, unit: '本' },
    });
    expect(outlook(9, [])).toEqual({ status: 'too-few', needed: 2 });
    expect(outlook(9, [left(1, 3)])).toEqual({ status: 'too-few', needed: 1 });
    expect(outlook(9, [left(1, 3)], bought(1, 5))).toEqual({ status: 'too-few', needed: 1 });
    // 先の日付と、範囲を外れた量は、まだないものとする
    expect(outlook(9, [left(1, 3), left(10, 1), left(5, -1)])).toEqual({
      ...{ status: 'too-few', needed: 1 },
    });
  });

  it('買った間隔のペースに、最後の在庫と、その後に買った量を掛ける', () => {
    const [first, second] = [bought(1, 0), bought(2, 30)];
    expect(outlook(31, [left(30, 3)], first, second)).toMatchObject({
      ...{ dueOn: at(120), expectedDays: 90, lastOn: at(30) },
    });
    expect(outlook(41, [left(30, 3)], first, second, bought(3, 40))).toMatchObject({
      // 間隔は 30 日と 10 日なので、1 本 20 日
      ...{ dueOn: at(110), expectedDays: 70, lastOn: at(40) },
    });
  });

  it('なくなってから買った分は、買った日から数える', () => {
    // 1 本 10 日。在庫の 1 本は 30 日目になくなり、60 日目に買った 2 本は 80 日目まで
    const stocks = [left(0, 3), left(20, 1)];
    expect(outlook(60, stocks, bought(1, 60, { quantity: 2 }))).toMatchObject({
      ...{ dueOn: at(80), expectedDays: 20, lastOn: at(60) },
    });
  });

  it('数えてから 4 日分買ったら、在庫を使わない。使うのが遅くなっても、目安が遅れ続けない', () => {
    // 1 本ずつ、30 日おきに 180 日目まで、その後は 45 日おき
    const days = [30, 60, 90, 120, 150, 180, 225, 270, 315, 360];
    for (const count of [4, 7, 8, 9, 10]) {
      const purchases = days.slice(0, count).map((day, index) => bought(index, day));
      const today = days[count - 1] ?? 0;
      const plain = outlook(today, [], ...purchases);
      expect(plain).not.toHaveProperty('stock');
      expect(outlook(today, [left(0, 1)], ...purchases)).toEqual(plain);
    }
    const three = days.slice(0, 3).map((day, index) => bought(index, day));
    // 同じ日に 2 回買っても 1 日分
    expect(outlook(90, [left(0, 1)], ...three, bought(9, 90))).toHaveProperty('stock');
  });

  it('同じ日に買った分は、その日の在庫に入っているものとする', () => {
    // 3 + 2 - 4 = 1 本を 10 日で使った
    const stocks = [left(0, 3), left(10, 4)];
    expect(outlook(10, stocks, bought(1, 0), bought(2, 10, { quantity: 2 }))).toMatchObject({
      // 買った間隔からも 1 本 10 日
      ...{ dueOn: at(50), expectedDays: 40, lastOn: at(10) },
    });
    // 同じ日に数え直したら、後のもの
    const again = [left(0, 3), left(10, 9), left(10, 2, { id: careIdOf(99) })];
    expect(outlook(10, again)).toMatchObject({ expectedDays: 20 });
    expect(stockGap(withAll(again), at(10))).toBeUndefined();
  });

  it('量が変わらないうちに何度も数えても、ペースが速くならない', () => {
    const weekly = [left(0, 5), left(7, 5), left(14, 5), left(21, 5), left(28, 4)];
    const monthly = [left(0, 5), left(28, 4)];
    expect(outlook(28, weekly)).toMatchObject({ expectedDays: 112, dueOn: at(140) });
    expect(outlook(28, weekly)).toEqual(outlook(28, monthly));
    // 買った分とちょうど同じだけ増えていても、使っていない
    const more = [left(0, 5), left(14, 6), left(28, 5)];
    expect(outlook(28, more, bought(1, 10))).toMatchObject({ dueOn: at(28 + 5 * 28) });
  });

  it('最後が 0 の区間なら、その日数は、次に減るまでペースに入れない', () => {
    const [before, same] = [[left(0, 9), left(10, 8)], left(40, 8)];
    expect(outlook(40, [...before, same])).toMatchObject({ expectedDays: 80, dueOn: at(120) });
    // 1 つ減るのに、10 日と 40 日
    expect(outlook(50, [...before, same, left(50, 7)])).toMatchObject({ expectedDays: 175 });
  });

  it('増えた・単位が違う・買った量が分からない・家になかった区間で、足してきた日数を切る', () => {
    const last = [left(90, 5), left(100, 4)];
    for (const [stocks, ...purchases] of [
      [[left(0, 5), left(50, 5), left(60, 6), ...last], bought(1, 85, { unit: '箱' })],
      [[left(0, 4), left(50, 4), ...last]],
      [[left(0, 5), left(50, 5), left(60, 5, { unit: '箱' }), ...last]],
      [[left(0, 5), left(50, 5), ...last], without(bought(1, 60), 'quantity')],
      [[left(0, 0), left(89, 0), ...last]],
    ] as [Stock[], ...Purchase[]][]) {
      expect(outlook(100, stocks, ...purchases)).toMatchObject({ expectedDays: 40 });
    }
    // なくなっていた 30 日は、次に買った分を使った日数に入れない
    const empty = [left(0, 0), left(30, 0), left(40, 1)];
    expect(outlook(40, empty, bought(1, 31, { quantity: 2 }))).toMatchObject({ expectedDays: 10 });
  });

  it('減りが 0 以下・単位が違う・買った量が分からない区間は、ペースから外す', () => {
    const steady = [left(0, 9), left(10, 8)];
    const ten = { expectedDays: 80, dueOn: at(110) };
    for (const [stocks, ...purchases] of [
      [[...steady, left(30, 8)]],
      [[left(-90, 1), left(-10, 99, { unit: '箱' }), ...steady, left(30, 8)]],
      [[...steady, left(30, 8)], bought(1, 20, { unit: '箱' })],
      [[...steady, left(30, 8)], without(bought(1, 20), 'quantity')],
      [[...steady, left(30, 8)], bought(1, 20, { quantity: 0 })],
    ] as [Stock[], ...Purchase[]][]) {
      expect(outlook(30, stocks, ...purchases)).toMatchObject(ten);
    }
    expect(outlook(30, [left(0, 5), left(30, 5)])).toEqual({ status: 'too-few', needed: 1 });
    expect(outlook(30, [left(0, 5), left(30, 7)])).toEqual({ status: 'too-few', needed: 1 });
  });

  it('在庫から出せなければ、買った間隔だけの目安と同じになる', () => {
    const purchases = [bought(1, 0), bought(2, 30)];
    const plain = outlook(31, [], ...purchases);
    expect(plain).toEqual({
      ...{ status: 'later', dueOn: at(60), daysLeft: 29, expectedDays: 30, lastOn: at(30) },
    });
    // 単位が違う。在庫の後に買った量が分からない
    expect(outlook(31, [left(30, 9, { unit: '箱' })], ...purchases)).toEqual(plain);
    const unknown = without(bought(2, 30), 'quantity');
    expect(outlook(31, [left(0, 9), left(10, 8)], bought(1, 0), unknown)).toEqual(plain);
    expect(outlook(31, [left(30, 9, { unit: ' 本 ' })], ...purchases)).toHaveProperty('stock');
  });

  it('なくなったら、その日から「そろそろ」。いつもの 1 回分の日数を過ぎたら「買わなくなった？」', () => {
    const stocks = [left(0, 3), left(30, 0)];
    expect(outlook(30, stocks)).toMatchObject({ status: 'soon', expectedDays: 0, dueOn: at(30) });
    expect([59, 60].map((today) => outlook(today, stocks)?.status)).toEqual(['soon', 'lapsed']);
    // 残りが少なくても、7 日前から。3 日分を数えた日に知らせる
    expect(outlook(30, [left(0, 10.3), left(30, 0.3)])).toMatchObject({ daysLeft: 1 });
    expect(outlook(80, [left(0, 10), left(80, 2)])?.status).toBe('later');
    expect(outlook(80, [left(0, 10), left(80, 0.7)])).toMatchObject({
      ...{ status: 'soon', daysLeft: 6 },
    });
  });

  it('月末とうるう日をまたぎ、極端な値でも、暦に収まる', () => {
    const stock = (on: string, quantity: number) => ({
      ...left(0, quantity),
      id: on,
      on: date(on),
    });
    expect(
      supplyOutlook(withAll([stock('2028-01-31', 3), stock('2028-02-29', 2)]), date('2028-02-29')),
    ).toMatchObject({ dueOn: '2028-04-27', expectedDays: 58 });
    for (const before of [0, 0.001, 1, 999_999, 1e300]) {
      for (const after of [0, 0.001, 0.1 + 0.2, 999_998, -1]) {
        const result = outlook(400, [left(0, before), left(365, after)], bought(1, 366));
        if (result?.status === 'too-few' || !result) continue;
        expect(result.expectedDays).toBeGreaterThanOrEqual(0);
        expect(result.expectedDays).toBeLessThanOrEqual(3650);
        expect(Number.isInteger(result.daysLeft)).toBe(true);
        expect(result.dueOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      }
    }
  });

  it('消耗品でないか、もう買わないか、消したものには出さない', () => {
    const product = withAll([left(0, 3), left(10, 5)]);
    for (const other of [{ kind: 'car' }, { disposedOn: at(1) }, { deletedAt: 1 }]) {
      expect(supplyOutlook({ ...product, ...other }, at(10))).toBeUndefined();
      expect(stockGap({ ...product, ...other }, at(10))).toBeUndefined();
    }
  });
});

describe('買った記録が抜けているかもしれない', () => {
  const product = withAll([left(0, 3), left(30, 5)], bought(1, 10));
  const gap = { stockId: careIdOf(30), after: at(0), until: at(30), quantity: 1, unit: '本' };

  it('前の在庫と買った量より多いときだけ、足りない量を返す', () => {
    expect(stockGap(product, at(30))).toEqual(gap);
    expect(stockGap(product, at(29))).toBeUndefined();
    const fixed = done(addPurchase(product, { id: id(1), on: at(20), quantity: 1, unit: '本' }, 9));
    expect(stockGap(fixed, at(30))).toBeUndefined();
    const unknown = withAll([left(0, 3), left(30, 9)], without(bought(1, 10), 'quantity'));
    expect(stockGap(unknown, at(30))).toBeUndefined();
    // 0.1 + 0.2 のずれでは出さない
    const tenths = withAll([left(0, 0.1), left(30, 0.3)], bought(1, 10, { quantity: 0.2 }));
    expect(stockGap(tenths, at(30))).toBeUndefined();
    // 古い区間の分は、もう聞かない
    expect(stockGap(added(product, { quantity: 1, unit: '本' }), at(500))).toBeUndefined();
  });

  it('「そのまま」にすると、読み直しても出ない。もっと多くなれば、また出る', () => {
    const kept = done(keepStockGap(product, gap, at(30), 2000));
    const read = parseProduct(JSON.stringify(kept));
    if (read.status !== 'editable') throw new Error(read.status);
    expect(stockGap(read.product, at(40))).toBeUndefined();
    expect(supplyOutlook(kept, at(30))).toEqual(supplyOutlook(product, at(30)));
    const more = done(replaceStock(kept, left(30, 6), 3000));
    expect(stockGap(more, at(30))).toEqual({ ...gap, quantity: 2 });
    const less = done(replaceStock(kept, left(30, 4.5), 3000));
    expect(stockGap(less, at(30))).toBeUndefined();
  });

  it('見せていたものから変わっていたら、書かない', () => {
    const changed = done(replaceStock(product, left(30, 6), 3000));
    expect(keepStockGap(changed, gap, at(30), 4000)).toBe('changed');
    expect(keepStockGap(removeStock(product, gap.stockId, 3), gap, at(30), 4)).toBe('changed');
  });

  it('片方が「そのまま」にし、もう片方が買った記録を足しても、聞かずにまとまる', () => {
    const kept = done(keepStockGap(product, gap, at(30), 2000));
    const fixed = done(addPurchase(product, { id: id(1), on: at(20), quantity: 1, unit: '本' }, 9));
    expect(stockGap(merged(product, kept, fixed), at(30))).toBeUndefined();
  });
});

describe('金額のない買った記録', () => {
  it('足せて、後から入れることも、なくすこともできる。目安には使う', () => {
    const plain = done(addPurchase(supply, { id: id(1), on: date('2026-11-30') }, 9));
    expect(plain.purchases?.at(-1)).toEqual({
      ...{ id: id(1), on: '2026-11-30', quantity: 1.5, unit: 'kg' },
    });
    expect(supplyOutlook(plain, date('2026-11-30'))).toMatchObject({ dueOn: '2026-12-30' });
    const input = { id: id(1), on: date('2026-11-30'), quantity: 1.5, unit: 'kg' };
    const priced = done(replacePurchase(plain, { ...input, price: 900 }, 9));
    expect(priced.purchases?.at(-1)).toMatchObject({ price: 900 });
    expect(done(replacePurchase(priced, input, 9)).purchases).toEqual(plain.purchases);
  });

  it('値上がりは、金額のある記録だけで見る', () => {
    const prices = [100, undefined, 100, 130, undefined];
    const purchases = prices.map((price, day) => bought(day, day, price ? { price } : {}));
    expect(priceRise(withAll([], ...purchases), at(9))).toEqual({
      ...{ latest: 130, usual: 100, rate: 0.3 },
    });
  });

  it('月の平均には入れず、同じ期間の数を添える', () => {
    const today = date('2026-08-31');
    const on = (day: string, price?: number) =>
      bought(Number(day.replaceAll('-', '')), 0, { on: date(day), ...(price && { price }) });
    const spent = (...purchases: Purchase[]) =>
      supplySpending([withAll([left(0, 3)], ...purchases)], today);
    expect(spent(on('2026-08-01'))).toBeUndefined();
    // 期間は金額のある記録で決まり、その日より後のものだけを数える
    expect(spent(on('2026-08-01', 600), on('2026-07-31'), on('2026-08-02'))).toEqual({
      ...{ monthly: 600, months: 1, unpriced: 1 },
    });
    expect(
      spent(on('2025-01-01', 1), on('2026-02-28'), on('2026-03-01'), on('2026-09-01')),
    ).toEqual({ monthly: 0, months: 6, unpriced: 1 });
  });

  it('同じ日の記録は、金額が違うと分かるときだけ、別の買い物とみなす', () => {
    expect(maybeSamePurchase({ price: 100 }, { price: 100 })).toBe(true);
    expect(maybeSamePurchase({ price: 100 }, { price: 200 })).toBe(false);
    expect(maybeSamePurchase({ price: 0 }, { price: 200 })).toBe(false);
    expect(maybeSamePurchase({}, { price: 200 })).toBe(true);
    expect(maybeSamePurchase({}, {})).toBe(true);
    expect(maybeSamePurchase({ price: -1 }, { price: 200 })).toBe(true);
  });
});
