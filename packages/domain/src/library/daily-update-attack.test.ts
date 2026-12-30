// 株主優待と決算発表日の、境目と壊れた記録。値は架空のもの
import { describe, expect, it } from 'vitest';
import { sortForeign } from './asset-record.ts';
import { markBenefitsChecked } from './benefit-record.ts';
import type { CalendarDate } from './calendar-date.ts';
import { setEarningsDay } from './earnings.ts';
import { mergeProducts } from './merge.ts';
import type { Asset, Benefit, Product } from './product.ts';
import { needsBenefits } from './stale-asset.ts';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 26, 3);
const day = (text: string) => text as CalendarDate;
const STOCK: Asset = {
  ...{ type: 'stock-jp', benefitsCheckedAt: NOW },
  profile: { text: '車', on: day('2026-12-26') },
};
const benefit = (months: readonly number[]): Benefit => ({
  ...{ id: '000000000009', name: '架空の食事券', kind: 'amount', months },
  steps: [{ quantity: 100, value: 1000 }],
});
const product = (asset: Partial<Asset> = {}, fields: Partial<Product> = {}): Product => ({
  ...{ format: 1, kind: 'asset', name: 'ほしぞら自動車', warranties: [], documents: [] },
  ...{ editedAt: 1, asset: { ...STOCK, ...asset }, lots: [{ id: '000000000001', quantity: 100 }] },
  ...fields,
});
const merged = (base: Product | null, mine: Product, theirs: Product): Product => {
  const result = mergeProducts({ base, mine, theirs });
  if (result.status !== 'merged') throw new Error(result.status);
  return result.product;
};
const both = (base: Product | null, a: Product, b: Product) => [
  merged(base, a, b),
  merged(base, b, a),
];

describe('権利の月の境目', () => {
  /** 日本の時刻 */
  const jst = (y: number, m: number, d: number, h = 12) => Date.UTC(y, m - 1, d, h - 9);
  const due = (checkedAt: number, today: string, months: readonly number[], now: number) =>
    needsBenefits(
      product({ benefitsCheckedAt: checkedAt }, { benefits: [benefit(months)] }),
      now,
      day(today),
    );

  it('確かめた月そのものは、月が替わった日に 1 度古くなる。うるう年の 2 月も同じ', () => {
    const checked = jst(2028, 2, 10);
    expect(due(checked, '2028-02-29', [2], jst(2028, 2, 29))).toBe(false);
    expect(due(checked, '2028-03-01', [2], jst(2028, 3, 1))).toBe(true);
    expect(due(jst(2028, 3, 1, 0), '2028-03-02', [2], jst(2028, 3, 2))).toBe(false);
  });

  it('確かめた月より前の月は、まだ終わっていない', () => {
    const checked = jst(2027, 1, 5);
    expect(due(checked, '2027-03-01', [12], jst(2027, 3, 1))).toBe(false);
    expect(due(checked, '2027-03-01', [2], jst(2027, 3, 1))).toBe(true);
  });

  it('時刻が範囲の端でも、例外を投げない。先の時刻のものは確かめ直す', () => {
    for (const checkedAt of [0, NOW + 1000 * DAY, 8_640_000_000_000]) {
      expect(() => due(checkedAt, '2026-12-26', [3], NOW)).not.toThrow();
      expect(due(checkedAt, '2026-12-26', [3], NOW)).toBe(true);
    }
  });

  it('月が空、変な値だけなら、権利では古くならない', () => {
    for (const months of [[], [-1, 0, 13, 1.5, Number.NaN]]) {
      expect(due(jst(2026, 1, 1), '2026-03-01', months, jst(2026, 3, 1))).toBe(false);
    }
  });
});

describe('株でないのに優待が残る記録', () => {
  const left = product({ type: 'etf', benefitsCheckedAt: 1 }, { benefits: [benefit([3])] });

  it('頼まず、確かめた印も付けず、まとめても例外を投げない', () => {
    expect(needsBenefits(left, NOW, day('2026-12-26'))).toBe(false);
    expect(markBenefitsChecked(left, NOW)).toBe('invalid');
    expect(both(null, left, left)[0]?.benefits).toEqual(left.benefits);
  });

  it('分け直すと株でなくなれば、決算の日と優待の時刻は外れる', () => {
    const foreign = product({
      ...{ type: 'stock-foreign', earningsOn: day('2027-02-01'), earningsCheckedAt: NOW },
    });
    const sorted = sortForeign(foreign, 'etf', NOW);
    if (typeof sorted === 'string') throw new Error(sorted);
    for (const name of ['earningsOn', 'earningsCheckedAt', 'benefitsCheckedAt']) {
      expect(sorted.asset).not.toHaveProperty(name);
    }
  });
});

describe('うるう日の発表日', () => {
  const set = (today: string, on: string) => setEarningsDay(product(), day(on), day(today), NOW);

  it('今日の日は入れない。うるう日も同じ', () => {
    expect(set('2028-02-29', '2028-02-29')).toBe('out-of-range');
    expect(set('2028-02-29', '2028-03-01')).toMatchObject({ asset: { earningsOn: '2028-03-01' } });
  });

  it('うるう日からの 1 年先は、2 月の末日まで', () => {
    expect(set('2028-02-29', '2029-02-28')).toMatchObject({ asset: { earningsOn: '2029-02-28' } });
    expect(set('2028-02-29', '2029-03-01')).toBe('out-of-range');
  });

  it('1 年先がうるう日のある年でも、同じ日まで', () => {
    expect(set('2027-02-28', '2028-02-28')).toMatchObject({ asset: { earningsOn: '2028-02-28' } });
    expect(set('2027-02-28', '2028-02-29')).toBe('out-of-range');
    expect(set('2027-03-01', '2028-02-29')).toMatchObject({ asset: { earningsOn: '2028-02-29' } });
  });
});

describe('片方が種類を替えた、まとめ', () => {
  const dated = { earningsOn: day('2027-02-01'), earningsCheckedAt: NOW + 2 };

  it('元が分かれば、株でなくした側を取り、決算の日は戻らない', () => {
    const base = product();
    const etf = product({ type: 'etf' });
    const bare: Record<string, unknown> = { ...etf.asset };
    delete bare['benefitsCheckedAt'];
    const changed = { ...etf, asset: bare as unknown as Asset };
    for (const each of both(base, changed, product({ ...dated, benefitsCheckedAt: NOW + 3 }))) {
      expect(each.asset).toEqual(bare);
    }
  });

  it('元が分からなければ、人に聞く。勝手に混ぜない', () => {
    const result = mergeProducts({
      base: null,
      mine: product({ type: 'etf' }),
      theirs: product(dated),
    });
    expect(result.status).not.toBe('merged');
  });
});

describe('エージェントの印', () => {
  const agent = { name: '架空', at: 5, action: 'edited', unchecked: ['asset'] } as const;

  it('人が確かめた後に、もう片方が発表日を足しても、印は戻らない', () => {
    const base = product({}, { agent, editedAt: 5 });
    const confirmed = product({}, { agent: { ...agent, unchecked: [] }, editedAt: 6 });
    const dated = product(
      { earningsOn: day('2027-02-01'), earningsCheckedAt: NOW + 2 },
      { agent, editedAt: 7 },
    );
    for (const each of both(base, confirmed, dated)) {
      expect(each.asset?.earningsOn).toBe('2027-02-01');
      expect(each.agent?.unchecked).toEqual([]);
    }
  });

  it('もう一度まとめても、変わらない', () => {
    const a = product({ sector: '業種', benefitsCheckedAt: NOW + 1 }, { agent });
    const b = product({ earningsOn: day('2027-02-01'), earningsCheckedAt: NOW + 2 });
    const once = merged(product(), a, b);
    expect(merged(product(), once, b)).toEqual(once);
    expect(merged(product(), once, once)).toEqual(once);
  });
});
