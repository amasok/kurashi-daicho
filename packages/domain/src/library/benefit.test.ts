// 株主優待の計算・記録・まとめ方 (docs/assets.md の「株主優待」)。値は架空のもの
import { describe, expect, it } from 'vitest';
import { addedByAgent, uncheckedItems } from './agent-mark.ts';
import { canChangeType, withAsset } from './asset-record.ts';
import { parseProduct as parsePrevious } from './before-place.fixture.ts';
import { addBenefit, type BenefitInput, removeBenefit, replaceBenefit } from './benefit-record.ts';
import { benefitMonths, benefitWorth, benefitYear, yieldsWithBenefits } from './benefit.ts';
import { dividendTotal, lotDividend } from './dividend.ts';
import { type HeldLot, heldLots, lotFigures } from './holding.ts';
import { mergeProducts } from './merge.ts';
import {
  type Benefit,
  type Lot,
  MAX_BENEFIT_STEPS,
  MAX_BENEFITS,
  parseProduct,
  type Product,
} from './product.ts';
import { matchesSearch, searchKeys } from './search.ts';
import { addTrade } from './trade-record.ts';
import { careIdOf, date, gold, stock } from './test-support.ts';

const TODAY = date('2026-12-30');
/** 100 株で 1,000 円、500 株で 3,000 円の買い物券。年 2 回 */
const voucher: Benefit = {
  ...{ id: careIdOf(71), name: '買い物券', kind: 'amount', months: [3, 9] },
  steps: [
    { quantity: 100, value: 1000 },
    { quantity: 500, value: 3000 },
  ],
};
/** 100 株で 5 %、1,000 株で 10 % 引き。1 年に 6 万円使う前提 */
const discount: Benefit = {
  ...{ id: careIdOf(72), name: '割引券', kind: 'percent', months: [3], spend: 60_000 },
  steps: [
    { quantity: 100, value: 5 },
    { quantity: 1000, value: 10 },
  ],
};
const lot = (number: number, holder: string | undefined, quantity: number, cost?: number): Lot => ({
  ...{ id: careIdOf(number), quantity },
  ...(holder !== undefined && { holder }),
  ...(cost !== undefined && { cost }),
});
const having = (lots: readonly Lot[], ...benefits: Benefit[]): Product => ({
  ...stock,
  ...{ lots, benefits },
});
const yearOf = (product: Product) => benefitYear(product, heldLots(product));
function done(changed: Product | string): Product {
  if (typeof changed === 'string') throw new Error(changed);
  return changed;
}
/** 優待も入れた利回り。画面と同じ組み立て */
function totals(product: Product, price?: number, isShown: (lot: HeldLot) => boolean = () => true) {
  const lots = heldLots(product).filter(isShown);
  const held = lots.map((each) => {
    const figures = lotFigures(product, each, price);
    return { lot: each, figures, dividend: lotDividend(product, each, figures, TODAY) };
  });
  const year = benefitYear(product, lots);
  return {
    year,
    only: dividendTotal(held.flatMap(({ dividend }) => dividend ?? [])),
    both: dividendTotal(yieldsWithBenefits(year, held)),
  };
}

describe('円への直し方', () => {
  it.each<[number, number | string]>([
    [99.9999, 'short'],
    [100, 2000],
    [499.9999, 2000],
    [500, 6000],
    [100_000, 6000],
    [0, 'short'],
    [Number.NaN, 'short'],
  ])('%s 株なら、満たす中でいちばん上の段階 × 権利の月の数', (quantity, expected) => {
    expect(benefitWorth(voucher, quantity)).toBe(expected);
  });

  it('段階の並びが違っても、同じ段階を選ぶ', () => {
    const steps = [...voucher.steps].reverse();
    expect(benefitWorth({ ...voucher, steps }, 500)).toBe(6000);
  });

  it.each<[Partial<Benefit>, number | string]>([
    [{}, 3000],
    [{ cap: 2999 }, 2999],
    [{ cap: 3000 }, 3000],
    [{ cap: 5000 }, 3000],
    // 権利の月の数は、割引には掛けない
    [{ months: [3, 9] }, 3000],
    [{ months: [] }, 3000],
    [{ steps: [{ quantity: 100, value: 33.3333 }], spend: 101 }, 34],
    [{ steps: [{ quantity: 100, value: 100 }] }, 60_000],
    [{ kind: 'yearly', steps: [{ quantity: 100, value: 4000 }] }, 4000],
    // 使う額より多くは、引かれない
    [{ kind: 'yearly', steps: [{ quantity: 100, value: 4000 }], spend: 1500 }, 1500],
  ])('割引は、使う前提 × %%。上限で頭打ちにする %j', (part, expected) => {
    expect(benefitWorth({ ...discount, ...part }, 100)).toBe(expected);
  });

  it.each<[string, Benefit]>([
    ['額がない', { ...voucher, steps: [{ quantity: 100 }] }],
    ['額が 0 円', { ...voucher, steps: [{ quantity: 100, value: 0 }] }],
    ['額が負', { ...voucher, steps: [{ quantity: 100, value: -1 }] }],
    ['権利の月がない', { ...voucher, months: [] }],
    ['知らない月', { ...voucher, months: [13] }],
    ['100 % を超える', { ...discount, steps: [{ quantity: 100, value: 101 }] }],
    ['使う前提がない', { ...discount, spend: undefined } as unknown as Benefit],
    ['使う前提が範囲の外', { ...discount, spend: -5 }],
    ['上限が範囲の外', { ...discount, cap: 0 }],
    ['知らない種類', { ...voucher, kind: 'lottery' }],
  ])('%sなら、0 円とせず、直せないものとして数える', (_, benefit) => {
    expect(benefitWorth(benefit, 100)).toBe('unpriced');
    const year = yearOf(having([lot(1, 'はると', 100)], benefit, voucher));
    expect(year).toMatchObject({ yen: 2000, unpriced: 1 });
    expect(year.rows[0]).toEqual({ benefit, state: 'unpriced', holders: 1 });
  });

  it('使わないものと、株数が足りないものは、直せない数に入れない', () => {
    const unused = { ...voucher, unused: true };
    const far = { ...voucher, id: careIdOf(73), steps: [{ quantity: 101 }] };
    const year = yearOf(having([lot(1, 'はると', 100)], unused, far));
    expect(year).toMatchObject({ yen: 0, unpriced: 0 });
    expect(year.rows.map(({ state }) => state)).toEqual(['unused', 'short']);
  });
});

describe('だれの優待か', () => {
  it('夫婦がそれぞれ持てば、金額は 2 人分、割引は 1 回だけ数える', () => {
    const product = having([lot(1, 'はると', 100), lot(2, 'みお', 500)], voucher, discount);
    const { rows, yen } = yearOf(product);
    expect(rows).toMatchObject([
      { state: 'counted', yen: 2000 + 6000, holders: 2 },
      { state: 'counted', yen: 3000, holders: 2 },
    ]);
    expect(yen).toBe(11_000);
  });

  it('同じ人の持ち分は、証券会社と区分をまとめて数える。別の人の分は合わせない', () => {
    const mine = [lot(1, 'はると', 60), { ...lot(2, 'ハルト', 40), wrapper: 'specific' }];
    expect(yearOf(having(mine, voucher)).yen).toBe(2000);
    expect(yearOf(having([lot(1, 'はると', 60), lot(2, 'みお', 40)], voucher)).yen).toBe(0);
  });

  it('持ち主のない持ち分は、まとめて 1 人とみなす', () => {
    const lots = [lot(1, undefined, 60), lot(2, undefined, 40), lot(3, 'みお', 100)];
    expect(yearOf(having(lots, voucher)).rows[0]).toMatchObject({ yen: 4000, holders: 2 });
  });

  it('割引は、いちばん多く持つ人の段階で決める', () => {
    const lots = [lot(1, 'はると', 100), lot(2, 'みお', 1000)];
    expect(yearOf(having(lots, discount)).yen).toBe(6000);
  });

  it('1 人分でも額がなければ、ほかの人の分だけを足さず、直せないものとする', () => {
    const steps = [{ quantity: 100, value: 1000 }, { quantity: 500 }];
    const lots = [lot(1, 'はると', 100), lot(2, 'みお', 500)];
    expect(yearOf(having(lots, { ...voucher, steps }))).toMatchObject({ yen: 0, unpriced: 1 });
  });

  it('売買を当てた、いまの株数で決める', () => {
    const product = having([lot(1, 'はると', 500, 1000)], voucher);
    const sold = done(
      addTrade(
        product,
        {
          ...{ id: careIdOf(81), lotId: careIdOf(1), kind: 'sell', on: date('2026-12-01') },
          ...{ quantity: 1, price: 1200 },
        },
        2000,
      ),
    );
    expect(yearOf(product).yen).toBe(6000);
    expect(yearOf(sold).yen).toBe(2000);
  });

  it('株でなければ、記録が残っていても数えない', () => {
    const fund = { ...having([lot(1, 'はると', 100)], voucher), asset: { type: 'fund' } };
    expect(yearOf(fund)).toEqual({ rows: [], yen: 0, unpriced: 0, byLot: [0] });
  });
});

describe('優待も入れた利回り', () => {
  const lots = [lot(1, 'はると', 100, 1000), lot(2, 'みお', 300, 2000), lot(3, 'みお', 200)];
  const paying: Product = {
    ...having(lots, voucher, discount),
    dividends: [{ id: careIdOf(1), amount: 30, month: 6, checkedAt: 1 }],
  };

  it('持ち分に株数で分けた額は、足すと元の額になる', () => {
    const { byLot, yen } = yearOf(paying);
    // はると 2,000、みお 6,000 を 300:200。割引 3,000 を 100:300:200
    expect(byLot).toEqual([2000 + 500, 3600 + 1500, 2400 + 1000]);
    expect(byLot.reduce((all, each) => all + each, 0)).toBe(yen);
    const odd = [lot(1, 'あ', 100), lot(2, 'あ', 100), lot(3, 'あ', 100)];
    const step = [{ quantity: 100, value: 1000 }];
    const thirds = yearOf(having(odd, { ...voucher, months: [3], steps: step }));
    expect(thirds.byLot).toEqual([333, 333, 334]);
  });

  it('買値のない持ち分は、配当も優待も一緒に外す', () => {
    const { only, both } = totals(paying, 1500);
    expect(only.onCost).toBeCloseTo((3000 + 9000) / (100_000 + 600_000), 12);
    expect(both.onCost).toBeCloseTo((3000 + 9000 + 2500 + 5100) / (100_000 + 600_000), 12);
    expect(both.uncosted).toBe(1);
    expect(both.onValue).toBeCloseTo((18_000 + 11_000) / (600 * 1500), 12);
    // 現金の配当には、混ぜない
    expect(both.gross).toBe(only.gross);
    expect(both.net).toBe(only.net);
  });

  it('優待がなければ、配当だけの利回りと同じ', () => {
    const { benefits, ...plain } = paying;
    expect(benefits).toHaveLength(2);
    const { only, both } = totals(plain, 1500);
    expect(both).toEqual(only);
  });

  it('配当の予定がなくても、優待だけの利回りが出る', () => {
    const { dividends, ...plain } = paying;
    expect(dividends).toHaveLength(1);
    const { only, both } = totals(plain, 1500);
    expect(only.onCost).toBeUndefined();
    expect(both.onValue).toBeCloseTo(11_000 / 900_000, 12);
    expect(both).toMatchObject({ gross: 0, net: 0, uncosted: 1, unvalued: 0 });
    const short = { ...plain, lots: [lot(1, 'はると', 99, 1000)] };
    expect(totals(short, 1500).both).toMatchObject({ onCost: undefined, uncosted: 0 });
  });

  it('「だれの分」で絞ると、その人の持ち分だけで計算する', () => {
    const { year, both } = totals(paying, 1500, ({ holder }) => holder === 'はると');
    expect(year.yen).toBe(2000 + 3000);
    expect(both.onValue).toBeCloseTo((3000 + 5000) / 150_000, 12);
  });
});

describe('記録', () => {
  const input = ({ id, name, kind, months, steps, ...rest }: Benefit): BenefitInput => ({
    ...{ id, name, kind, months, steps },
    ...rest,
  });
  const [first] = having([], voucher).benefits ?? [];

  it('足す・直す・消す。並びはそろえ、最後の 1 つを消したら項目ごと外す', () => {
    const steps = [...voucher.steps].reverse();
    const added = done(
      addBenefit(stock, { ...input(voucher), name: ' 買い物券\n', months: [9, 3, 3], steps }, 2000),
    );
    expect(added).toEqual({ ...stock, benefits: [voucher], editedAt: 2000 });
    const changed = done(
      replaceBenefit(added, { ...input(voucher), unused: true, note: 'メモ' }, 3000),
    );
    expect(changed.benefits).toEqual([{ ...voucher, unused: true, note: 'メモ' }]);
    const back = done(replaceBenefit(changed, input(voucher), 4000));
    expect(back.benefits).toEqual([voucher]);
    expect(removeBenefit(back, voucher.id, 5000)).toEqual({ ...stock, editedAt: 5000 });
  });

  it.each<[string, Partial<BenefitInput>]>([
    ['名前がない', { name: ' ' }],
    ['名前が長い', { name: '長'.repeat(41) }],
    ['メモが長い', { note: '長'.repeat(101) }],
    ['知らない種類', { kind: 'lottery' }],
    ['ない月', { months: [0] }],
    ['段階がない', { steps: [] }],
    ['同じ株数の段階', { steps: [voucher.steps[0], voucher.steps[0]] as Benefit['steps'] }],
    ['0 株', { steps: [{ quantity: 0, value: 1 }] }],
    ['0 円', { steps: [{ quantity: 100, value: 0 }] }],
    ['1 円に満たない', { steps: [{ quantity: 100, value: 0.5 }] }],
    [
      '多すぎる段階',
      { steps: Array.from({ length: MAX_BENEFIT_STEPS + 1 }, (_, at) => ({ quantity: at + 1 })) },
    ],
    ['100 % を超える', { kind: 'percent', steps: [{ quantity: 100, value: 100.1 }] }],
    ['使う前提が 0 円', { kind: 'percent', steps: [{ quantity: 1 }], spend: 0 }],
    ['上限が小数', { kind: 'percent', steps: [{ quantity: 1 }], cap: 1.5 }],
  ])('%sものは、断る', (_, part) => {
    expect(addBenefit(stock, { ...input(voucher), ...part }, 2000)).toBe('invalid');
  });

  it('株でないもの、同じ ID、多すぎる数、ないものは、断る', () => {
    expect(addBenefit(gold, input(voucher), 2000)).toBe('invalid');
    expect(addBenefit(having([], voucher), input(voucher), 2000)).toBe('changed');
    expect(replaceBenefit(stock, input(voucher), 2000)).toBe('changed');
    const many = Array.from({ length: MAX_BENEFITS }, (_, at) => ({
      ...voucher,
      id: careIdOf(200 + at),
    }));
    expect(addBenefit(having([], ...many), input(voucher), 2000)).toBe('too-many');
  });

  it('知らない項目と、前から入っている範囲を外れた値は残す', () => {
    const later = {
      ...{ ...voucher, later: 1, months: [13] },
      steps: [{ quantity: 100, value: -1, later: 2 }],
    } as unknown as Benefit;
    const changed = done(
      replaceBenefit(having([], later), { ...input(later), name: '新しい名前' }, 2000),
    );
    expect(changed.benefits).toEqual([{ ...later, name: '新しい名前' }]);
  });

  it('種類を替えると、使わなくなった前提と上限を消し、前の値は引き継がない', () => {
    const from = having([], { ...discount, cap: 1000 });
    const to = { ...input(discount), cap: 1000, kind: 'amount' };
    expect(done(replaceBenefit(from, to, 2000)).benefits?.[0]).toEqual({
      ...{ id: discount.id, name: discount.name, kind: 'amount', months: [3] },
      steps: discount.steps,
    });
    const odd = having([], { ...voucher, steps: [{ quantity: 100, value: -1 }] });
    const [same] = odd.benefits ?? [];
    expect(replaceBenefit(odd, { ...input(same ?? voucher), kind: 'percent' }, 2000)).toBe(
      'invalid',
    );
  });

  it('優待があれば、株でない種類には替えられない', () => {
    const empty = { ...having([], voucher), quotes: [] };
    expect(canChangeType(empty, 'stock-foreign')).toBe(true);
    expect(canChangeType(empty, 'fund')).toBe(false);
    expect(canChangeType(having([lot(1, 'はると', 100)], voucher), 'other')).toBe(false);
    expect(withAsset(empty, { type: 'fund' }, 2000)).toBe('invalid');
    expect(canChangeType({ ...empty, benefits: [] }, 'fund')).toBe(true);
  });

  it('名前とメモで探せる', () => {
    const keys = searchKeys(having([], { ...voucher, note: '半年ごと' }));
    expect(matchesSearch(keys, '買い物券')).toBe(true);
    expect(matchesSearch(keys, '半年ごと')).toBe(true);
  });

  it('公開済みの版 (v0.1.0) で名前を直しても、消えない', () => {
    const from = having([lot(1, 'はると', 100)], voucher, { ...discount, unused: true });
    const read = parsePrevious(JSON.stringify(from));
    if (read.status !== 'editable') throw new Error(read.status);
    const edited = { ...read.product, name: '新しい名前' };
    expect(parseProduct(JSON.stringify(edited))).toEqual({
      status: 'editable',
      product: { ...from, name: '新しい名前' },
    });
  });

  it('2 台で別々に足したものは両方残り、同じものを別々に直したら選んでもらう', () => {
    const base = having([], voucher);
    const extra = { ...discount, id: careIdOf(74) };
    const both = mergeProducts({
      ...{ base, mine: having([], voucher, discount), theirs: having([], voucher, extra) },
    });
    if (both.status !== 'merged') throw new Error(both.status);
    expect(both.product.benefits?.map(({ id }) => id).sort()).toEqual(
      [voucher.id, discount.id, extra.id].sort(),
    );
    const [mine, theirs] = [
      { ...voucher, name: 'あ' },
      { ...voucher, name: 'い' },
    ] as const;
    const sides = { base, mine: having([], mine), theirs: having([], theirs) };
    const key = `benefit:${voucher.id}`;
    expect(mergeProducts(sides)).toEqual({
      status: 'conflicted',
      conflicts: [{ key, item: 'benefit', mine, theirs }],
    });
    expect(mergeProducts(sides, { [key]: 'theirs' })).toMatchObject({
      product: { benefits: [theirs] },
    });
  });

  it('画面に出せない違いは、選ばせずに更新を促す', () => {
    const base = having([], voucher);
    const of = (part: object) => having([], { ...voucher, ...part });
    for (const [mine, theirs] of [
      [of({ kind: 'a' }), of({ kind: 'b' })],
      [of({ steps: [{ quantity: 1, later: 1 }] }), of({ steps: [{ quantity: 1, later: 2 }] })],
    ] as const) {
      expect(mergeProducts({ base, mine, theirs })).toEqual({ status: 'update-required' });
    }
  });

  it('片方が株でない種類に替え、もう片方が優待を足したら、そのまま混ぜない', () => {
    const { lots, quotes, ...base } = stock;
    expect([lots, quotes]).toHaveLength(2);
    const mine = { ...base, asset: { type: 'fund' } };
    const merged = mergeProducts({ base, mine, theirs: { ...base, benefits: [voucher] } });
    expect(merged.status).not.toBe('merged');
  });

  it('エージェントが入れたものに印が付き、直した優待だけ外れる', () => {
    const marked = addedByAgent(having([], voucher, discount), 'お手伝い', 2000);
    const [one, two] = [`benefit:${voucher.id}`, `benefit:${discount.id}`];
    expect(uncheckedItems(marked)).toEqual(expect.arrayContaining([one, two]));
    const changed = done(replaceBenefit(marked, { ...input(voucher), note: 'あ' }, 3000));
    expect(uncheckedItems(changed)).not.toContain(one);
    expect(uncheckedItems(changed)).toContain(two);
    expect(uncheckedItems(removeBenefit(marked, discount.id, 3000))).not.toContain(two);
    expect(first).toBe(voucher);
  });
});

describe('月ごとの優待', () => {
  const sum = (values: readonly number[]) => values.reduce((all, each) => all + each, 0);

  it('権利が決まる月に置き、割引は月に分けない', () => {
    const product: Product = {
      ...stock,
      lots: [
        { id: careIdOf(1), holder: 'はると', quantity: 100 },
        { id: careIdOf(2), holder: 'はると', quantity: 200 },
        { id: careIdOf(3), holder: 'みお', quantity: 100 },
      ],
      benefits: [
        { ...voucher, steps: [{ quantity: 100, value: 1001 }] },
        { ...voucher, id: careIdOf(72), kind: 'yearly', steps: [{ quantity: 1, value: 500 }] },
      ],
    };
    const year = yearOf(product);
    const all = benefitMonths(year, () => true);
    expect(all.byMonth.map((yen, index) => (yen ? [index + 1, yen] : [])).flat()).toEqual([
      ...[3, 2002],
      ...[9, 2002],
    ]);
    expect(all.undated).toBe(500);
    // 1 つの持ち分だけにしても、足すと、その持ち分に分けた額になる
    for (const only of [0, 1, 2]) {
      const { byMonth, undated } = benefitMonths(year, (index) => index === only);
      expect(sum(byMonth) + undated).toBe(year.byLot[only]);
    }
  });
});
