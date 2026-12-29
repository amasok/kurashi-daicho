// 株主優待の計算を壊しにいく (docs/assets.md の「株主優待」)。値は架空のもの
import { describe, expect, it } from 'vitest';
import { benefitYear, yieldsWithBenefits } from './benefit.ts';
import { dividendTotal, lotDividend } from './dividend.ts';
import { heldLots, lotFigures } from './holding.ts';
import { mergeProducts } from './merge.ts';
import { type Benefit, type Lot, parseProduct, type Product } from './product.ts';

const id = (number: number) => String(number).padStart(12, '0');
const lot = (number: number, holder: string | undefined, quantity: number, cost?: number): Lot => ({
  ...{ id: id(number), quantity },
  ...(holder !== undefined && { holder }),
  ...(cost !== undefined && { cost }),
});
const voucher: Benefit = {
  ...{ id: id(901), name: '買い物券', kind: 'amount', months: [3] },
  steps: [{ quantity: 100, value: 1000 }],
};
const discount: Benefit = {
  ...{ id: id(902), name: '割引券', kind: 'percent', months: [3], spend: 30_000, cap: 2000 },
  steps: [{ quantity: 100, value: 10 }],
};
const having = (lots: Lot[], ...benefits: Benefit[]): Product => ({
  ...{ format: 1, kind: 'asset', name: '架空の食品', asset: { type: 'stock-jp' } },
  ...{ warranties: [], documents: [], editedAt: 1, lots, benefits },
});
const yearOf = (product: Product) => benefitYear(product, heldLots(product));

describe('段階の境目', () => {
  it('分けて持った端数の合計が、ちょうどなら届き、0.0001 株足りなければ届かない', () => {
    const third = [lot(1, 'あ', 33.3333), lot(2, 'あ', 33.3333), lot(3, 'あ', 33.3333)];
    expect(yearOf(having(third, voucher)).rows[0]?.state).toBe('short');
    const just = [...third, lot(4, 'あ', 0.0001)];
    expect(yearOf(having(just, voucher))).toMatchObject({ yen: 1000 });
    // 浮動小数の足し算なら 0.1 + 0.2 がずれる所
    const small = [lot(1, 'あ', 0.1), lot(2, 'あ', 0.2)];
    const step = { ...voucher, steps: [{ quantity: 0.3, value: 5 }] };
    expect(yearOf(having(small, step)).yen).toBe(5);
  });

  it('名前の表記ゆれは 1 人、空と空白だけの名前は持ち主なしで 1 人', () => {
    const same = [lot(1, 'はると', 40), lot(2, ' ハルト　', 30), lot(3, 'ﾊﾙﾄ', 30)];
    expect(yearOf(having(same, voucher)).rows[0]).toMatchObject({ yen: 1000, holders: 1 });
    const none = [lot(1, undefined, 40), lot(2, '', 30), lot(3, '　 ', 30)];
    expect(yearOf(having(none, voucher)).rows[0]).toMatchObject({ yen: 1000, holders: 1 });
  });

  it('割引は何人でも 1 回だけで、上限を超えない', () => {
    const lots = [lot(1, 'あ', 100), lot(2, 'い', 100), lot(3, 'う', 100)];
    expect(yearOf(having(lots, discount)).yen).toBe(2000);
  });
});

describe('持ち分への割り振り', () => {
  it('どんな株数の組でも、足すと合計になり、届かない人には分けない', () => {
    let seed = 7;
    const next = (limit: number) => (seed = (seed * 48_271) % 2_147_483_647) % limit;
    for (let round = 0; round < 300; round += 1) {
      const lots = Array.from({ length: 1 + next(8) }, (_, at) =>
        lot(at + 1, ['あ', 'い', 'う'][next(3)], (1 + next(3_000_000)) / 10_000),
      );
      const product = having(lots, { ...voucher, months: [3, 6, 9] }, discount);
      const { byLot, yen } = yearOf(product);
      expect(byLot.reduce((all, each) => all + each, 0)).toBe(yen);
      expect(byLot.every((each) => Number.isSafeInteger(each) && each >= 0)).toBe(true);
      const owned = new Map<string, number>();
      for (const { holder = '', quantity } of lots) {
        owned.set(holder, (owned.get(holder) ?? 0) + quantity);
      }
      lots.forEach(({ holder = '' }, at) => {
        if ((owned.get(holder) ?? 0) < 99.999) expect(byLot[at]).toBe(0);
      });
    }
  });

  it('値段か買値のない持ち分を外しても、利回りが高く見えない', () => {
    const lots = [lot(1, 'あ', 100, 1000), lot(2, 'い', 100)];
    const product: Product = {
      ...having(lots, voucher),
      quotes: [{ on: '2026-12-01', price: 1000, checkedAt: 1 } as never],
    };
    const year = yearOf(product);
    const held = heldLots(product).map((each) => ({
      lot: each,
      figures: lotFigures(product, each, 1000),
      dividend: lotDividend(product, each, lotFigures(product, each, 1000), '2026-12-30' as never),
    }));
    const total = dividendTotal(yieldsWithBenefits(year, held));
    expect(total.onCost).toBeCloseTo(1000 / 100_000, 12);
    expect(total.onValue).toBeCloseTo(2000 / 200_000, 12);
  });
});

describe('壊れた値と、2 台', () => {
  it('範囲を外れた値や知らない種類の記録は、読めて、落ちず、額にしない', () => {
    const odd = [
      { ...voucher, id: id(1), kind: '__proto__' },
      { ...voucher, id: id(2), months: [1e9, -1, 0.5] },
      { ...voucher, id: id(3), steps: [] },
      { ...voucher, id: id(4), steps: [{ quantity: -1, value: 5 }, { quantity: 1e300 }] },
      { ...discount, id: id(5), spend: 1e20 },
      { ...discount, id: id(6), steps: [{ quantity: 1, value: 1e300 }] },
      { ...voucher, id: id(7), steps: [{ quantity: 100, value: 1e300 }] },
    ];
    const read = parseProduct(
      JSON.stringify(having([lot(1, 'あ', 100), lot(2, 'い', -5)], ...odd)),
    );
    if (read.status !== 'editable') throw new Error(read.status);
    const year = yearOf(read.product);
    expect(year.yen).toBe(0);
    expect(year.rows.map(({ state }) => state)).toEqual([
      ...['unpriced', 'unpriced', 'short', 'short', 'unpriced', 'unpriced', 'unpriced'],
    ]);
  });

  it('片方が消して、片方が直したら、直したものを黙って失わない', () => {
    const base = having([], voucher);
    const changed = { ...voucher, name: '商品券' };
    const { benefits, ...removed } = base;
    expect(benefits).toHaveLength(1);
    for (const [mine, theirs] of [
      [removed, having([], changed)],
      [having([], changed), removed],
    ] as const) {
      const merged = mergeProducts({ base, mine, theirs });
      if (merged.status === 'merged') expect(merged.product.benefits).toEqual([changed]);
      else expect(merged.status).toBe('conflicted');
    }
  });
});
