// 1 日 1 回の更新で調べ直す、株主優待と決算発表日 (docs/assets.md の「更新が要るもの」)。値は架空のもの
import { describe, expect, it } from 'vitest';
import { isStaleQuote } from './asset.ts';
import { sortForeign, withAsset } from './asset-record.ts';
import { markBenefitsChecked } from './benefit-record.ts';
import { type CalendarDate, dateInJapan } from './calendar-date.ts';
import { comingEarningsDay, earningsDayOf, setEarningsDay } from './earnings.ts';
import { changedItems } from './items.ts';
import { mergeProducts } from './merge.ts';
import type { Asset, Benefit, Product } from './product.ts';
import { needsBenefits, staleItemsOf } from './stale-asset.ts';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const NOW = Date.UTC(2026, 11, 26, 3);
const day = (text: string) => text as CalendarDate;
const TODAY = day('2026-12-26');
const STOCK: Asset = {
  ...{ type: 'stock-jp', dividendsCheckedAt: NOW, benefitsCheckedAt: NOW },
  profile: { text: '車', on: TODAY },
};
const benefit = (months: readonly number[]): Benefit => ({
  ...{ id: '000000000009', name: '架空の食事券', kind: 'amount', months },
  steps: [{ quantity: 100, value: 1000 }],
});
const product = (asset: Partial<Asset> = {}, fields: Partial<Product> = {}): Product => ({
  ...{ format: 1, kind: 'asset', name: 'ほしぞら自動車', warranties: [], documents: [] },
  ...{ editedAt: 1, asset: { ...STOCK, ...asset }, lots: [{ id: '000000000001', quantity: 100 }] },
  ...{ quotes: [{ on: TODAY, price: 100, checkedAt: NOW }] },
  ...fields,
});
const done = (result: Product | string): Product => {
  if (typeof result === 'string') throw new Error(result);
  return result;
};

it('毎日同じころに頼んでも、値段は漏れない。少し早くても、続けて頼んでも', () => {
  const checkedAt = Date.UTC(2026, 11, 25, 23, 5);
  const at = (ms: number) => isStaleQuote({ checkedAt }, checkedAt + ms, { type: 'stock-jp' });
  expect([at(DAY - 5 * 60_000), at(18 * HOUR), at(18 * HOUR - 1), at(HOUR)]).toEqual([
    ...[true, true, false, false],
  ]);
});

it('債券の値段は、毎日ではなく 30 日ごとに頼む。まだなければ、すぐに頼む', () => {
  const priceAfter = (ms: number, quotes = [{ on: TODAY, price: 9900, checkedAt: NOW }]) => {
    const bond = { rate: 1200, months: [6, 12], maturesOn: day('2036-12-20') };
    const later = dateInJapan(NOW + ms);
    return staleItemsOf(product({ type: 'bond', bond }, { quotes }), NOW + ms, later);
  };
  expect([DAY, 29 * DAY, 30 * DAY - 5 * 60_000].map((ms) => priceAfter(ms))).toEqual([
    ...[[], [], ['price']],
  ]);
  expect(priceAfter(DAY, [])).toEqual(['price']);
});

describe('株主優待', () => {
  const isDue = (asset: Partial<Asset>, fields: Partial<Product> = {}, today = TODAY, now = NOW) =>
    needsBenefits(product(asset, fields), now, today);
  const none: Partial<Asset> = {};

  it('確かめていないか、90 日たったら古い。時計の進んだ端末のものも残し続けない', () => {
    const never: Record<string, unknown> = { ...STOCK };
    delete never['benefitsCheckedAt'];
    expect(isDue(none, { asset: never as unknown as Asset })).toBe(true);
    const ago = (days: number) => isDue({ benefitsCheckedAt: NOW - days * DAY });
    expect([ago(0), ago(89), ago(90), ago(-89), ago(-90)]).toEqual([
      ...[false, false, true, false, true],
    ]);
  });

  it('権利の月が終わったら 1 度だけ古い。年をまたいでも同じ', () => {
    const checked = (at: number, today: string, months: readonly number[], now: number) =>
      isDue({ benefitsCheckedAt: at }, { benefits: [benefit(months)] }, day(today), now);
    const december = Date.UTC(2026, 11, 20);
    const newYear = Date.UTC(2027, 0, 1, 3);
    expect(checked(december, '2026-12-31', [12], Date.UTC(2026, 11, 31, 3))).toBe(false);
    expect(checked(december, '2027-01-01', [6, 12], newYear)).toBe(true);
    expect(checked(december, '2027-01-01', [1, 6], newYear)).toBe(false);
    expect(checked(december, '2027-01-01', [], newYear)).toBe(false);
    // 日本の日付で決める。12 月 31 日 23 時 59 分と、1 月 1 日 0 時
    const midnight = Date.UTC(2026, 11, 31, 15);
    expect(checked(midnight - 1, '2027-01-02', [12], newYear)).toBe(true);
    expect(checked(midnight, '2027-01-02', [12], newYear)).toBe(false);
    // 範囲を外れた月は見ない
    expect(checked(december, '2027-01-01', [0, 13, 24, 1.5], newYear)).toBe(false);
  });

  it('株だけ。手放したものと、持ち分のないものは頼まない', () => {
    const old = { benefitsCheckedAt: 1 };
    const types = ['stock-jp', 'stock-foreign', 'etf', 'fund', 'gold', 'crypto', 'other'];
    expect(types.filter((type) => isDue({ ...old, type }))).toEqual(['stock-jp', 'stock-foreign']);
    expect([isDue(old, { disposedOn: TODAY }), isDue(old, { lots: [] })]).toEqual([false, false]);
  });

  it('優待がなくても確かめた印が残り、変わった項目には数えない', () => {
    const before = product({ benefitsCheckedAt: 1 });
    const after = done(markBenefitsChecked(before, NOW));
    expect(after.asset?.benefitsCheckedAt).toBe(NOW);
    expect(changedItems(before, after)).toEqual([]);
    expect(markBenefitsChecked(product({ type: 'etf' }), NOW)).toBe('invalid');
  });
});

describe('次の決算発表日', () => {
  const stale = (asset: Partial<Asset>, today = TODAY) => staleItemsOf(product(asset), NOW, today);

  it('その日から、次の日を入れるまで頼む。まだないことだけでは頼まない', () => {
    expect(stale({})).toEqual([]);
    expect(stale({ earningsOn: day('2026-12-27') })).toEqual([]);
    expect(stale({ earningsOn: TODAY })).toEqual(['earnings']);
    expect(stale({ earningsOn: day('2026-12-01') })).toEqual(['earnings']);
    expect(stale({ type: 'etf', earningsOn: TODAY })).toEqual([]);
  });

  it('画面には、当日までのものだけを、株だけに出す', () => {
    const shown = (asset: Partial<Asset>) => comingEarningsDay(product(asset), TODAY);
    expect([shown({ earningsOn: TODAY }), shown({ earningsOn: day('2026-12-25') })]).toEqual([
      ...[TODAY, undefined],
    ]);
    expect(shown({ type: 'etf', earningsOn: TODAY })).toBeUndefined();
  });

  it('明日から 1 年先までの日だけを入れられる', () => {
    const set = (on: string) => setEarningsDay(product(), day(on), TODAY, NOW);
    expect(['2026-12-25', TODAY, '2027-12-27'].map(set)).toEqual([
      ...['out-of-range', 'out-of-range', 'out-of-range'],
    ]);
    for (const on of ['2026-12-27', '2027-12-26']) {
      expect(set(on)).toMatchObject({ asset: { earningsOn: on, earningsCheckedAt: NOW } });
    }
    expect(setEarningsDay(product({ type: 'etf' }), day('2027-01-05'), TODAY, NOW)).toBe(
      'not-stock',
    );
  });

  it('次の日が決まっていなければ、過ぎた日だけを空にでき、頼まなくなる', () => {
    const cleared = done(setEarningsDay(product({ earningsOn: TODAY }), undefined, TODAY, NOW));
    expect(earningsDayOf(cleared)).toBeUndefined();
    expect(staleItemsOf(cleared, NOW, TODAY)).toEqual([]);
    const ahead = product({ earningsOn: day('2026-12-27') });
    expect(setEarningsDay(ahead, undefined, TODAY, NOW)).toBe('ahead');
    const empty = product();
    expect(setEarningsDay(empty, undefined, TODAY, NOW)).toBe(empty);
  });

  it('株でなくなれば外れ、銘柄のことを直しても残る', () => {
    const dated = { earningsOn: day('2027-02-01'), earningsCheckedAt: NOW };
    const kept = done(withAsset(product(dated), { type: 'stock-jp', sector: '業種' }, NOW));
    expect(kept.asset).toMatchObject({ ...dated, benefitsCheckedAt: NOW, sector: '業種' });
    const etf = done(sortForeign(product({ ...dated, type: 'stock-foreign' }), 'etf', NOW));
    for (const name of ['earningsOn', 'earningsCheckedAt', 'benefitsCheckedAt']) {
      expect(etf.asset).not.toHaveProperty(name);
    }
  });
});

describe('まとめる', () => {
  const merge = (base: Product | null, a: Product, b: Product) =>
    [
      [a, b],
      [b, a],
    ].map(([mine = a, theirs = b]) => {
      const merged = mergeProducts({ base, mine, theirs });
      if (merged.status !== 'merged') throw new Error(merged.status);
      return merged.product;
    });
  const early = { earningsOn: day('2027-02-01'), earningsCheckedAt: NOW + 1 };
  const late = { earningsOn: day('2027-02-08'), earningsCheckedAt: NOW + 2 };

  it('2 台で別の発表日を入れたら、聞かずに、後で確かめたほうを残す', () => {
    for (const base of [product(), null]) {
      for (const { asset } of merge(base, product(early), product(late))) {
        expect(asset).toMatchObject(late);
      }
    }
  });

  it('後で空にしたほうも残す', () => {
    const base = product({ earningsOn: TODAY, earningsCheckedAt: 1 });
    const cleared = done(setEarningsDay(base, undefined, TODAY, NOW + 5));
    for (const { asset } of merge(base, base, cleared))
      expect(asset).not.toHaveProperty('earningsOn');
  });

  it('片方が会社のことを直していても、発表日と優待を確かめた時刻は消えない', () => {
    const checked = product({ ...late, benefitsCheckedAt: NOW + 9 });
    for (const { asset } of merge(product(), checked, product({ sector: '業種' }))) {
      expect(asset).toMatchObject({ ...late, benefitsCheckedAt: NOW + 9, sector: '業種' });
    }
  });

  it('配当と優待を別の端末で確かめたら、どちらの時刻も新しいほうを残す', () => {
    const base = product({ dividendsCheckedAt: 1, benefitsCheckedAt: 1 });
    const [a, b] = [product({ benefitsCheckedAt: 1 }), product({ dividendsCheckedAt: 1 })];
    for (const { asset } of merge(base, a, {
      ...b,
      asset: { ...STOCK, dividendsCheckedAt: 1, benefitsCheckedAt: NOW + 5 },
    })) {
      expect(asset).toMatchObject({ dividendsCheckedAt: NOW, benefitsCheckedAt: NOW + 5 });
    }
  });

  it('エージェントが直して、まだ確かめていない印は、発表日を足しても残る', () => {
    const agent = { name: '架空', at: 5, action: 'edited', unchecked: ['asset'] } as const;
    const edited = product({ code: '0001' }, { agent, editedAt: 5 });
    for (const merged of merge(product(), edited, product(late))) {
      expect(merged.asset).toMatchObject({ code: '0001', ...late });
      expect(merged.agent?.unchecked).toEqual(['asset']);
    }
  });
});
