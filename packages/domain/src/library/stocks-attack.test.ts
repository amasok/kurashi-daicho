// 家にある量と、金額のない記録を壊しにいくテスト (docs/supplies.md)。値は架空のもの
import { describe, expect, it } from 'vitest';
import { editedByAgent, uncheckedItems } from './agent-mark.ts';
import { addDays, type CalendarDate } from './calendar-date.ts';
import { mergeProducts, type Side } from './merge.ts';
import { MAX_STOCKS, parseProduct, type Product, type Purchase, type Stock } from './product.ts';
import {
  addPurchase,
  maybeSamePurchase,
  priceRise,
  removePurchase,
  replacePurchase,
  supplyOutlook,
  supplySpending,
} from './purchases.ts';
import { sealedBytes } from './record-input.ts';
import {
  addStock,
  keepStockGap,
  removeStock,
  replaceStock,
  stockGap,
  stockPaces,
} from './stocks.ts';
import { careIdOf, date, id, supply, without } from './test-support.ts';

const START = date('2026-01-01');
const at = (day: number) => addDays(START, day);
const bought = (number: number, day: number, rest: Partial<Purchase> = {}): Purchase => ({
  ...{ id: id(1000 + number), on: at(day), quantity: 1, unit: '本' },
  ...rest,
});
const left = (number: number, day: number, quantity: number, rest: Partial<Stock> = {}): Stock => ({
  ...{ id: careIdOf(number), on: at(day), quantity, unit: '本' },
  ...rest,
});
const withAll = (stocks: Stock[], ...purchases: Purchase[]): Product => ({
  ...without(supply, 'purchases', 'standard'),
  ...{ stocks, purchases },
});
function done(result: Product | string): Product {
  if (typeof result === 'string') throw new Error(result);
  return result;
}

/** 種を決めた乱数。同じ順で、同じ値を返す */
function random(seed: number) {
  let state = seed;
  const below = (n: number) => ((state = (state * 48271) % 2147483647), state % n);
  return { below, pick: <T>(values: readonly T[]): T => values[below(values.length)] as T };
}

/** 書き換えたら例外になる写し。断るときに、いまの記録を変えていないことを確かめる */
function frozen<T>(value: T): T {
  if (value && typeof value === 'object') Object.values(value).forEach(frozen);
  return Object.freeze(value);
}

describe('在庫のない記録は、前の決まりのまま', () => {
  // 在庫を足す前の計算と、同じ乱数の記録で比べて、一致を確かめた値
  const purchases = (...rows: [string, number | undefined, string?][]): Product => ({
    ...without(supply, 'purchases'),
    purchases: rows.map(([on, quantity, unit = 'kg'], index) => ({
      ...{ id: id(index), on: date(on), price: 100, unit },
      ...(quantity !== undefined && { quantity }),
    })),
  });

  it.each([
    [
      '月末とうるう日',
      purchases(['2028-01-31', 1], ['2028-02-29', 2]),
      '2028-03-01',
      { status: 'later', dueOn: '2028-04-27', daysLeft: 57, expectedDays: 58 },
    ],
    [
      '量が分からない回',
      purchases(['2026-01-01', undefined], ['2026-01-11', 5]),
      '2026-01-19',
      { status: 'soon', dueOn: '2026-01-21', daysLeft: 2, expectedDays: 10 },
    ],
    [
      '極端に多い量',
      purchases(['2026-01-01', 0.001], ['2026-01-02', 999_999]),
      '2026-01-03',
      { status: 'later', dueOn: '2035-12-31', daysLeft: 3649, expectedDays: 3650 },
    ],
    [
      '2 倍の日数',
      purchases(['2026-01-01', 1], ['2026-01-11', 1]),
      '2026-01-31',
      { status: 'lapsed', dueOn: '2026-01-21', daysLeft: -10, expectedDays: 10 },
    ],
  ])('%s', (_, product, today, expected) => {
    const outlook = supplyOutlook(product, date(today));
    expect(outlook).toMatchObject(expected);
    expect(outlook).not.toHaveProperty('stock');
    expect(supplyOutlook({ ...product, stocks: [] }, date(today))).toEqual(outlook);
  });

  it('先の日付と、範囲を外れた量の在庫は、ないのと同じ', () => {
    const odd = [left(1, 400, 3), left(2, 20, -1), left(3, 21, 1e7), left(4, 22, 0.0001)];
    const plain = withAll([], bought(1, 0), bought(2, 10));
    expect(supplyOutlook({ ...plain, stocks: odd }, at(30))).toEqual(supplyOutlook(plain, at(30)));
  });
});

/** 単位、同じ日、先の日付、範囲外の値を混ぜた記録 */
function chaos(seed: number, today: number): Product {
  const { below, pick } = random(seed);
  const unit = () => pick(['本', '本', '本', 'kg', 'ＫＧ', '']);
  const day = () => below(pick([4, 90, 800])) + pick([0, 0, today - 2]);
  const stocks = Array.from({ length: below(8) }, (_, n) =>
    left(n, day(), pick([0, 0, 1, 2, 3, 0.1, 0.2, 0.3, 0.001, 999_999, -1, 1e7]), {
      unit: unit(),
      ...(below(5) === 0 && { extra: pick([-1, 0, 0.5, 1e300]) }),
    }),
  );
  const purchases = Array.from({ length: below(10) }, (_, n) =>
    bought(n, day(), {
      quantity: pick([1, 1, 2, 0.1, 0.2, 0.001, 999_999, 0, 1e7]),
      unit: unit(),
    }),
  );
  return withAll(stocks, ...purchases);
}

describe('目安は、どんな記録でも暦に収まる', () => {
  it('日数は整数で、状態の境目が日数と食い違わない', () => {
    const seen = new Set<string>();
    for (let seed = 1; seed <= 4000; seed++) {
      const today = 30 + (seed % 900);
      const product = chaos(seed, today);
      const outlook = supplyOutlook(product, at(today));
      if (!outlook) throw new Error('消耗品');
      seen.add(outlook.status + ('stock' in outlook ? ':stock' : ''));
      if (outlook.status === 'too-few') {
        expect([1, 2], String(seed)).toContain(outlook.needed);
        continue;
      }
      const { dueOn, daysLeft, expectedDays, lastOn, status } = outlook;
      expect(dueOn, String(seed)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(Number.isInteger(expectedDays) && Number.isInteger(daysLeft), String(seed)).toBe(true);
      expect(expectedDays).toBeGreaterThanOrEqual(0);
      expect(expectedDays).toBeLessThanOrEqual(3650);
      expect(lastOn <= at(today), String(seed)).toBe(true);
      expect(addDays(lastOn, expectedDays)).toBe(dueOn);
      expect(addDays(at(today), daysLeft)).toBe(dueOn);
      if (status === 'later') expect(daysLeft, String(seed)).toBeGreaterThan(0);
      if (status === 'lapsed') expect(daysLeft, String(seed)).toBeLessThan(0);
    }
    expect([...seen].sort()).toEqual(
      ['later', 'later:stock', 'lapsed', 'lapsed:stock', 'soon', 'soon:stock', 'too-few'].sort(),
    );
  });

  it('日が重ならなければ、並びの順を変えても結果が同じ', () => {
    const unique = <T extends { on: CalendarDate }>(items: readonly T[]) => [
      ...new Map(items.map((each) => [each.on, each])).values(),
    ];
    for (let seed = 1; seed <= 2000; seed++) {
      const { stocks = [], purchases = [] } = chaos(seed, 500);
      const [s, p] = [unique(stocks), unique(purchases)];
      const one = withAll(s, ...p);
      const other = withAll([...s].reverse(), ...[...p].reverse());
      expect(supplyOutlook(other, at(500)), String(seed)).toEqual(supplyOutlook(one, at(500)));
      expect(stockGap(other, at(500)), String(seed)).toEqual(stockGap(one, at(500)));
    }
  });

  it('在庫だけなら、間の日数と減りから出す。0 と数えた日は「そろそろ」で、1 回分が過ぎたら「買わなくなった？」', () => {
    const product = withAll([left(1, 0, 3), left(2, 30, 0)]);
    const soon = { status: 'soon', dueOn: at(30), expectedDays: 0 };
    expect(supplyOutlook(product, at(30))).toMatchObject(soon);
    expect(supplyOutlook(product, at(59))).toMatchObject({ status: 'soon' });
    expect(supplyOutlook(product, at(60))).toMatchObject({ status: 'lapsed' });
  });

  it('小数の量を足し引きしても、日がずれず、抜けにならない', () => {
    const product = withAll(
      [left(1, 0, 0.1), left(2, 30, 0.3)],
      bought(1, 10, { quantity: 0.1 }),
      bought(2, 20, { quantity: 0.1 }),
    );
    expect(stockGap(product, at(40))).toBeUndefined();
    const used = withAll([left(1, 0, 0.3), left(2, 20, 0.1)]);
    expect(supplyOutlook(used, at(20))).toMatchObject({ expectedDays: 10, dueOn: at(30) });
  });
});

describe('目安に入れる区間', () => {
  it('小数の足し算のずれを、減りにも抜けにもしない', () => {
    const same = (before: number, more: number, after: number) =>
      withAll([left(1, 0, before), left(2, 30, after)], bought(1, 10, { quantity: more }));
    // 0.1 + 0.2 は 0.3 より少し多く、0.7 + 0.1 は 0.8 より少し少ない
    expect(supplyOutlook(same(0.1, 0.2, 0.3), at(40))).toEqual({ status: 'too-few', needed: 1 });
    expect(stockGap(same(0.7, 0.1, 0.8), at(40))).toBeUndefined();
  });

  it('増えた区間は、ペースに入れない', () => {
    const product = withAll([left(1, 0, 4), left(2, 10, 2), left(3, 20, 9)]);
    expect(supplyOutlook(product, at(20))).toMatchObject({ expectedDays: 45 });
  });

  it('なくなった後に買った分は、買った日から数える', () => {
    const product = withAll([left(1, 0, 2), left(2, 20, 0)], bought(1, 50));
    expect(supplyOutlook(product, at(50))).toMatchObject({ lastOn: at(50), dueOn: at(60) });
  });
});

describe('抜けているかもしれません', () => {
  const short = withAll([left(1, 0, 1), left(2, 30, 3)]);
  const kept = (product: Product, today = 40) => {
    const gap = stockGap(product, at(today));
    if (!gap) throw new Error('抜けがない');
    return done(keepStockGap(product, gap, at(today), 9));
  };

  it('そのままにすると出ない。古い画面の内容では、書き換えない', () => {
    const once = kept(short);
    expect(stockGap(once, at(400))).toBeUndefined();
    const gap = stockGap(short, at(40));
    if (!gap) throw new Error('抜けがない');
    expect(keepStockGap(frozen(once), gap, at(40), 10)).toBe('changed');
    expect(keepStockGap(removeStock(short, careIdOf(2), 10), gap, at(40), 10)).toBe('changed');
  });

  it('多かった量が減っても出ない。増えれば、また出る', () => {
    const once = kept(short);
    const fixed = done(addPurchase(once, { id: id(1), on: at(10), quantity: 1, unit: '本' }, 10));
    expect(stockGap(fixed, at(40))).toBeUndefined();
    const more = done(replaceStock(once, { ...left(2, 30, 3.5) }, 11));
    expect(stockGap(more, at(40))).toMatchObject({ quantity: 2.5 });
    expect(stockGap(kept(more), at(40))).toBeUndefined();
  });

  it('次の区間の抜けは、また出る。単位を替えた記録は、「そのまま」を持たない', () => {
    const next = done(
      addStock(kept(short), { id: careIdOf(3), on: at(60), quantity: 4, unit: '本' }, 10),
    );
    expect(stockGap(next, at(60))).toMatchObject({ stockId: careIdOf(3), quantity: 1 });
    const other = done(replaceStock(kept(short), { ...left(2, 30, 3, { unit: '箱' }) }, 11));
    expect(other.stocks?.[1]).not.toHaveProperty('extra');
  });
});

/** 2 台のそれぞれで、人かエージェントが 1 回書く */
function operate(
  product: Product,
  { below, pick }: ReturnType<typeof random>,
  next: () => number,
  removed: Set<string>,
): Product {
  const stock = product.stocks?.length ? pick(product.stocks) : undefined;
  const purchase = product.purchases?.length ? pick(product.purchases) : undefined;
  const input = { on: at(100 + below(60)), quantity: below(5), unit: '本' };
  const n = next();
  const kind = below(8);
  let result: Product | string = product;
  if (kind <= 2) result = addStock(product, { id: careIdOf(n), ...input }, n);
  else if (kind === 3 && stock) {
    result = replaceStock(product, { ...stock, quantity: below(9) }, n);
  } else if (kind === 4 && stock) result = removeStock(product, stock.id, n);
  else if (kind === 5) {
    result = addPurchase(product, { id: id(n), ...input, quantity: 1 }, n);
  } else if (kind === 6 && purchase) {
    result = replacePurchase(product, { ...purchase, price: below(3) }, n);
  } else if (kind === 7 && purchase) result = removePurchase(product, purchase.id, n);
  if (typeof result === 'string') return product;
  if (below(2) === 0) return result;
  if (kind === 4 && stock) removed.add(`stock:${stock.id}`);
  if (kind === 7 && purchase) removed.add(`purchase:${purchase.id}`);
  return editedByAgent(product, result, 'エージェント', n);
}

function settle(base: Product, mine: Product, theirs: Product, pickSide: () => Side): Product {
  const choices: Record<string, Side> = {};
  for (let round = 0; round < 3; round++) {
    const result = mergeProducts({ base, mine, theirs }, choices);
    if (result.status === 'merged') return result.product;
    if (result.status !== 'conflicted') throw new Error(result.status);
    for (const { key } of result.conflicts) choices[key] = pickSide();
  }
  throw new Error('まとまらない');
}

describe('2 台とエージェント', () => {
  it('12 を超えず、新しいものが残り、消したものは戻らず、印は増え続けない', () => {
    for (let seed = 1; seed <= 300; seed++) {
      const source = random(seed);
      let number = 0;
      const next = () => (number += 1);
      const removed = new Set<string>();
      let base = withAll(Array.from({ length: MAX_STOCKS }, (_, day) => left(day + 5000, day, 2)));
      for (let round = 0; round < 8; round++) {
        const device = () => {
          let product = base;
          for (let step = source.below(4); step > 0; step--) {
            product = operate(product, source, next, removed);
          }
          return product;
        };
        const [mine, theirs] = [device(), device()];
        const merged = settle(base, mine, theirs, () => source.pick(['mine', 'theirs'] as const));
        const where = `${String(seed)}-${String(round)}`;
        expect(parseProduct(JSON.stringify(merged)).status, where).toBe('editable');
        const ids = new Set((merged.stocks ?? []).map((each) => each.id));
        expect(ids.size, where).toBeLessThanOrEqual(MAX_STOCKS);
        const oldest = (merged.stocks ?? []).map((each) => each.on).sort()[0];
        const before = new Set((base.stocks ?? []).map((each) => each.id));
        for (const each of [...(mine.stocks ?? []), ...(theirs.stocks ?? [])]) {
          const isNew = !before.has(each.id);
          if (isNew && (ids.size < MAX_STOCKS || (oldest && each.on > oldest))) {
            expect(ids.has(each.id), `${where} 足したものが消えた`).toBe(true);
          }
        }
        for (const gone of base.stocks ?? []) {
          const sides = [mine, theirs].map((side) => side.stocks?.find((s) => s.id === gone.id));
          const isRemoved = sides.some((found) => !found);
          const isUntouched = sides.every((found) => !found || found === gone);
          if (isRemoved && isUntouched) expect(ids.has(gone.id), `${where} 戻った`).toBe(false);
        }
        const items = new Set([
          ...[...ids].map((each) => `stock:${each}`),
          ...(merged.purchases ?? []).map((each) => `purchase:${each.id}`),
        ]);
        for (const key of uncheckedItems(merged)) {
          expect(items.has(key) || removed.has(key), `${where} 余った印 ${key}`).toBe(true);
        }
        // 前の版を持った端末が後からつながっても、何も戻らない
        expect(settle(mine, mine, merged, () => 'theirs')).toEqual(merged);
        base = merged;
      }
    }
  });

  it('エージェントが足し続けても、印は 12 まで', () => {
    let product = withAll([]);
    for (let n = 0; n < 100; n++) {
      const after = done(addStock(product, { id: careIdOf(n), on: at(n), quantity: 1 }, n));
      product = editedByAgent(product, after, 'エージェント', n);
    }
    expect(product.stocks).toHaveLength(MAX_STOCKS);
    expect(uncheckedItems(product)).toHaveLength(MAX_STOCKS);
  });
});

describe('金額のない記録', () => {
  const none = (number: number, on: string): Purchase => ({ id: id(number), on: date(on) });
  const paid = (number: number, on: string, price: number): Purchase => ({
    ...none(number, on),
    price,
  });

  it('unpriced は、平均を出した期間の中だけを数える。月末の境目も', () => {
    const product = withAll(
      [],
      paid(1, '2026-03-31', 600),
      none(2, '2026-02-28'),
      none(3, '2026-03-01'),
      paid(4, '2026-03-31', -5),
      none(5, '2026-04-01'),
    );
    expect(supplySpending([product], date('2026-03-31'))).toEqual({
      monthly: 600,
      months: 1,
      unpriced: 2,
    });
    expect(supplySpending([{ ...product, deletedAt: 1 }], date('2026-03-31'))).toBeUndefined();
    expect(supplySpending([withAll([], none(1, '2026-03-01'))], date('2026-03-31'))).toBe(
      undefined,
    );
  });

  it('値上がりは、金額のある記録だけを比べる', () => {
    const product = withAll(
      [],
      paid(1, '2026-01-01', 100),
      none(2, '2026-01-02'),
      paid(3, '2026-01-03', 100),
      none(4, '2026-01-04'),
      paid(5, '2026-01-05', 115),
      none(6, '2026-01-06'),
    );
    expect(priceRise(product, date('2026-02-01'))).toEqual({ latest: 115, usual: 100, rate: 0.15 });
  });

  it('どちらかの金額が分からなければ、同じ買い物かもしれない', () => {
    for (const price of [undefined, -1, 1.5, Number.NaN, Infinity]) {
      expect(maybeSamePurchase({ price }, { price: 100 }), String(price)).toBe(true);
    }
    expect(maybeSamePurchase({ price: 0 }, { price: 100 })).toBe(false);
    expect(maybeSamePurchase({ price: 0 }, { price: 0 })).toBe(true);
  });
});

describe('31 KiB の上限', () => {
  const LIMIT = 31 * 1024;
  const stocks = Array.from({ length: MAX_STOCKS - 1 }, (_, n) => left(n, n, 20 - n));
  const filled = (size: number) => {
    const product = { ...withAll(stocks, bought(1, 3)), note: '' };
    return { ...product, note: 'a'.repeat(size - sealedBytes(product)) };
  };

  it('どの大きさでも、入れた後が上限を超えず、断るときは何も変えない', () => {
    const seen = new Set<string>();
    for (let size = LIMIT - 200; size <= LIMIT; size++) {
      const product = frozen(filled(size));
      for (const result of [
        addStock(product, { id: careIdOf(900), on: at(50), quantity: 1, unit: '本' }, 2000),
        replaceStock(product, { ...left(3, 3, 999_999.999_9, { unit: '本' }) }, 2000),
        replaceStock(product, { ...left(3, 3, 1.234_567, { unit: '十文字の単位です。' }) }, 2000),
        addPurchase(product, { id: id(900), on: at(50), quantity: 1, unit: '本' }, 2000),
      ]) {
        if (typeof result === 'string') seen.add(result);
        else expect(sealedBytes(result), String(size)).toBeLessThanOrEqual(LIMIT);
      }
      expect(sealedBytes(removeStock(product, careIdOf(3), 2000))).toBeLessThan(size);
    }
    expect([...seen].sort()).toEqual(['invalid', 'too-large']);
  });

  it('12 個あるときは、古いものを外して収まれば、足せる', () => {
    const product = done(
      addStock(filled(LIMIT - 500), { id: careIdOf(800), on: at(20), quantity: 1 }, 2000),
    );
    const exact = {
      ...product,
      note: (product.note ?? '').padEnd(
        (product.note ?? '').length + LIMIT - sealedBytes(product),
        'a',
      ),
    };
    const result = addStock(
      frozen(exact),
      { id: careIdOf(900), on: at(50), quantity: 1, unit: '本' },
      3000,
    );
    expect(done(result).stocks).toHaveLength(MAX_STOCKS);
  });
});

describe('量が変わらないうちに何度数えても、ペースは同じ', () => {
  /** 毎日いくつか使い、時々買い足して、時々数える */
  function history(seed: number) {
    const { below, pick } = random(seed);
    const step = pick([1, 0.1, 0.001]);
    const counts: Stock[] = [];
    const purchases: Purchase[] = [];
    let quantity = below(10);
    for (let day = 0; day < 200; day++) {
      if (below(20) === 0) {
        const more = 1 + below(5);
        // 2 割は、買った記録を忘れる
        if (below(5) > 0) {
          const amount = Number((more * step).toFixed(3));
          purchases.push(bought(day, day, { quantity: amount }));
        }
        quantity += more;
      }
      if (below(6) === 0 && quantity > 0) quantity -= 1;
      if (below(4) === 0) {
        counts.push(left(day, day, Number((quantity * step).toFixed(3))));
      }
    }
    return { counts, purchases };
  }

  /** 減りがちょうど 0 で、家に残っていた数え方を省く */
  function whenChanged(counts: readonly Stock[], purchases: readonly Purchase[]) {
    return counts.filter((to, index) => {
      const from = counts[index - 1];
      if (!from || to.quantity === 0) return true;
      const got = purchases
        .filter(({ on }) => on > from.on && on <= to.on)
        .reduce((sum, { quantity = 0 }) => sum + quantity, 0);
      return Number((from.quantity + got - to.quantity).toFixed(6)) !== 0;
    });
  }

  it('変わった時だけ数えたときと、同じになる', () => {
    let skipped = 0;
    for (let seed = 1; seed <= 2000; seed++) {
      const { counts, purchases } = history(seed);
      const sparse = whenChanged(counts, purchases);
      skipped += counts.length - sparse.length;
      const paces = stockPaces(sparse, purchases, '本');
      expect(stockPaces(counts, purchases, '本'), String(seed)).toEqual(paces);
      for (const { pace } of paces) expect(pace > 0 && Number.isFinite(pace)).toBe(true);
    }
    expect(skipped).toBeGreaterThan(10_000);
  });

  it('暦の端まで離れていても、目安の日は暦に収まる', () => {
    const stocks = [
      { ...left(1, 0, 999_999), on: date('2000-01-01') },
      { ...left(2, 0, 999_999), on: date('2013-01-01') },
      { ...left(3, 0, 999_998.999), on: date('2026-01-01') },
    ];
    expect(supplyOutlook(withAll(stocks), date('2026-01-01'))).toMatchObject({
      expectedDays: 3650,
      status: 'later',
    });
  });
});
