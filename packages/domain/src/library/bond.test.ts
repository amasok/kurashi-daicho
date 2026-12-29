// 債券の利子・満期・利率 (docs/assets.md の「債券」)。値は架空のもの
import { describe, expect, it } from 'vitest';
import { reminderDays } from '../reminder/index.ts';
import { addLot, setQuote, withAsset, withRate } from './asset-record.ts';
import { assetPriceOf } from './asset.ts';
import { awaitsReturn, needsRate } from './bond.ts';
import { addDays, type CalendarDate } from './calendar-date.ts';
import { nearestDeadline, shownDeadlines } from './deadlines.ts';
import { addDividendRecord, setDividends, withHighDividend } from './dividend-record.ts';
import {
  afterTax,
  comingDividends,
  dividendsOf,
  dividendTotal,
  lotDividend,
  yearlyDividend,
} from './dividend.ts';
import { heldLots, lotFigures } from './holding.ts';
import { mergeProducts } from './merge.ts';
import type { Asset, Bond, Product } from './product.ts';
import { parseProduct } from './product.ts';
import { matchesSearch, searchKeys } from './search.ts';
import { staleItemsOf } from './stale-asset.ts';
import { bond, careIdOf, date, stock } from './test-support.ts';
import { addTrade } from './trade-record.ts';

const TODAY = date('2026-12-28');
const NOW = Date.UTC(2026, 11, 28, 3);
const at = (day: string) => Date.parse(`${day}T03:00:00Z`);

const having = (fields: Partial<Bond>, rest: Partial<Product> = {}): Product => ({
  ...bond,
  ...rest,
  asset: { ...(bond.asset as Asset), bond: { ...(bond.asset?.bond as Bond), ...fields } },
});
/** 値段を入れて持つ、社債 */
const corporate = (fields: Partial<Bond> = {}, rest: Partial<Product> = {}): Product => {
  const { retail, floating, ...found } = having(fields).asset?.bond as Bond;
  expect([retail, floating]).toEqual([true, true]);
  return { ...bond, ...rest, asset: { ...(bond.asset as Asset), bond: { ...found, ...fields } } };
};
function done<T extends object>(changed: T | string): T {
  if (typeof changed === 'string') throw new Error(changed);
  return changed;
}
const figuresOf = (product: Product, today: CalendarDate = TODAY) =>
  heldLots(product).map((lot) => lotFigures(product, lot, assetPriceOf(product, today)));
const incomeOf = (product: Product, today: CalendarDate = TODAY) =>
  heldLots(product).flatMap((lot) => {
    const figures = lotFigures(product, lot, assetPriceOf(product, today));
    return lotDividend(product, lot, figures, today) ?? [];
  });

describe('利子', () => {
  it('額面 × 利率 ÷ 回数を、持ち分ごとに 1 度だけ丸める', () => {
    const [mine, theirs] = incomeOf(bond);
    // 1,000,000 × 1.25% ÷ 2
    expect(mine).toMatchObject({ gross: 12_500, yearly: 12_500, net: 2 * 4_980 });
    expect(mine?.payments.map(({ dividend: { month }, gross }) => [month, gross])).toEqual([
      [6, 6250],
      [12, 6250],
    ]);
    expect(theirs).toMatchObject({ gross: 6250, value: 500_000, cost: 500_000 });
  });

  it.each<[number, number, readonly number[], number]>([
    // 100 円あたりを丸めてから掛けると、833,330 円になる
    [100_000_000, 10_000, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], 833_333],
    [1_000_000, 1, [6, 12], 5],
    [50_000, 1005, [6], 503],
    [9_999_999_999, 100_000, [6], 9_999_999_999],
    [10_000, 1, [6, 12], 0],
  ])('額面 %i、利率 %i、%j で %i 円', (quantity, rate, months, gross) => {
    const product = having({ rate, months }, { lots: [{ id: careIdOf(1), quantity }] });
    expect(incomeOf(product)[0]?.payments[0]?.gross).toBe(gross);
  });

  it('利率がどれだけ小さくても、見せる額を 0 円としない', () => {
    const tiny = having({ rate: 1, months: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] });
    expect(dividendsOf(tiny)[0]?.amount).toBe(0.0001);
    expect(yearlyDividend(tiny)).toBe(0.001);
  });

  it('米国の債券でも、国内の税だけを引く', () => {
    const asset: Asset = { ...(bond.asset as Asset), region: '米国' };
    expect(afterTax(6250, asset, { wrapper: 'specific' })).toBe(4980);
  });

  it('利子のない債券と、範囲を外れた利率には、予定がない', () => {
    for (const fields of [{ rate: 0 }, { rate: -1 }, { rate: 1.5 }, { months: [0, 13] }]) {
      expect([fields, incomeOf(having(fields))]).toEqual([fields, []]);
      expect(yearlyDividend(having(fields))).toBeUndefined();
    }
  });

  it('入った利子の記録は、利率が変わっても変わらない', () => {
    const record = { id: careIdOf(9), on: date('2026-12-15'), amount: 0.625 };
    const paid = done(addDividendRecord(bond, record, NOW));
    const changed = done(withRate(paid, 1400, NOW));
    expect(changed.dividendLog).toEqual([record]);
    expect(incomeOf(changed)[0]?.gross).toBe(14_000);
  });

  it('予定・高配当の印は、手で入れられない', () => {
    const plan = { dividends: [{ amount: 1, month: 6 }], payoutRatio: undefined };
    expect(setDividends(bond, plan, NOW)).toBe('invalid');
    expect(withHighDividend(bond, true, NOW)).toBe('invalid');
  });
});

describe('満期', () => {
  const months = (maturesOn: string, today: string, rest: Partial<Product> = {}) =>
    comingDividends(having({ maturesOn: date(maturesOn) }, rest), date(today)).map(
      ({ month }) => month,
    );

  it('満期の月の利子は出し、その後の利子は出さない', () => {
    expect(months('2027-12-15', '2026-12-28')).toEqual([6, 12]);
    // 満期の日が、入る日より月の初めでも
    expect(months('2027-06-01', '2026-12-28')).toEqual([6, 12]);
    expect(months('2027-06-01', '2027-01-05')).toEqual([6]);
    expect(months('2027-06-15', '2027-06-20')).toEqual([6]);
    expect(months('2027-06-15', '2027-07-01')).toEqual([]);
    expect(months('2027-05-31', '2027-01-05')).toEqual([]);
  });

  it('満期の月の利子がもう入っていれば、出さない', () => {
    const paid = { dividendLog: [{ id: careIdOf(9), on: date('2027-06-15'), amount: 0.625 }] };
    expect(months('2027-06-15', '2027-06-20', paid)).toEqual([]);
  });

  it('利回りは、残りが 1 回でも 1 年分で計算する', () => {
    const [income] = incomeOf(having({ maturesOn: date('2027-06-15') }), date('2027-01-05'));
    expect(income).toMatchObject({ gross: 6250, yearly: 12_500 });
    expect(dividendTotal(income ? [income] : [])).toMatchObject({ gross: 6250, onCost: 0.0125 });
  });

  it('期限に出て、30 日前と 7 日前に知らせる。過ぎても、返ってきたと記録するまで残る', () => {
    const [shown] = shownDeadlines(bond, TODAY);
    expect(shown).toMatchObject({ item: 'maturity', name: '満期', action: 'renew' });
    expect(nearestDeadline(bond, TODAY)).toMatchObject({ dueOn: '2036-12-15' });
    const soon = having({ maturesOn: date('2027-03-15') });
    expect(reminderDays([soon], NOW)).toEqual(['2027-02-13', '2027-03-08']);
    expect(shownDeadlines(soon, date('2027-04-01'))[0]?.daysLeft).toBe(-17);
    const back = { ...soon, disposedOn: date('2027-03-15'), disposal: { how: 'matured' } };
    expect(shownDeadlines(back, date('2027-04-01'))).toEqual([]);
    expect(reminderDays([back], NOW)).toEqual([]);
  });

  it('知らせる日は変えられ、切れる', () => {
    const maturesOn = date('2027-03-15');
    expect(reminderDays([having({ maturesOn, notice: [90] })], NOW)).toEqual([]);
    expect(reminderDays([having({ maturesOn, notice: [1] })], NOW)).toEqual(['2027-03-14']);
    const silent = having({ maturesOn, notice: [] });
    expect(reminderDays([silent], NOW)).toEqual([]);
    expect(shownDeadlines(silent, TODAY)).toHaveLength(1);
  });

  it('全部売ったものには出さない。数が合わないものと、持ち分をまだ入れていないものには出す', () => {
    const sale = { lotId: careIdOf(1), on: date('2026-12-20'), kind: 'sell' };
    const only = { lots: (bond.lots ?? []).slice(0, 1) };
    const sold = (quantity: number) =>
      having({}, { ...only, trades: [{ ...sale, id: careIdOf(9), quantity }] });
    expect(shownDeadlines(sold(1_000_000), TODAY)).toEqual([]);
    expect(shownDeadlines(sold(1_000_001), TODAY)).toHaveLength(1);
    expect(shownDeadlines(having({}, { lots: [] }), TODAY)).toHaveLength(1);
    const matured = date('2036-12-15');
    expect(awaitsReturn(bond, matured)).toBe(true);
    expect(awaitsReturn(bond, addDays(matured, -1))).toBe(false);
    expect(awaitsReturn(sold(1_000_000), matured)).toBe(false);
    expect(shownDeadlines({ ...bond, kind: 'car' }, TODAY)).toEqual([]);
  });
});

describe('個人向け国債', () => {
  it('値段がなくても額面で評価し、値段は入れられない', () => {
    expect(figuresOf(bond)).toEqual([
      { value: 1_000_000, cost: 1_000_000 },
      { value: 500_000, cost: 500_000 },
    ]);
    expect(setQuote(bond, { on: TODAY, price: 99, checkedAt: NOW }, NOW)).toBe('invalid');
    // 前に社債として入れた値段があっても
    const quoted = { ...bond, quotes: [{ on: TODAY, price: 80, checkedAt: 1 }] };
    expect(figuresOf(quoted)[0]?.value).toBe(1_000_000);
  });

  it('買い増した値段がなくても、買った額は額面のまま', () => {
    const trade = { lotId: careIdOf(1), kind: 'buy' as const, quantity: 200_000 };
    const more = done(addTrade(bond, { id: careIdOf(9), on: TODAY, ...trade }, NOW));
    expect(figuresOf(more)[0]).toEqual({ value: 1_200_000, cost: 1_200_000 });
  });

  it('値段の更新を頼まない。社債は、満期の前日まで頼む', () => {
    expect(staleItemsOf(bond, NOW, TODAY)).toEqual(['rate']);
    expect(staleItemsOf(having({ floating: false }), NOW, TODAY)).toEqual([]);
    expect(staleItemsOf(corporate(), NOW, TODAY)).toEqual(['price']);
    const due = corporate({ maturesOn: TODAY });
    expect(staleItemsOf(due, NOW, date('2026-12-27'))).toEqual(['price']);
    expect(staleItemsOf(due, NOW, TODAY)).toEqual([]);
  });

  it('社債は、額面 100 円あたりの値段で評価する', () => {
    const quoted = done(setQuote(corporate(), { on: TODAY, price: 98.5, checkedAt: NOW }, NOW));
    expect(figuresOf(quoted)[0]).toEqual({ value: 985_000, cost: undefined });
  });
});

describe('変動金利', () => {
  const checked = (day: string, fields: Partial<Bond> = {}): Product => {
    const product = having(fields);
    return { ...product, asset: { ...(product.asset as Asset), rateCheckedAt: at(day) } };
  };
  const isStale = (product: Product, day: string) => needsRate(product, at(day), date(day));

  it('利子の入る月が終わったら、1 度だけ確かめる', () => {
    const product = checked('2026-07-02');
    expect(isStale(product, '2026-12-31')).toBe(false);
    expect(isStale(product, '2027-01-01')).toBe(true);
    // 入る月のうちに確かめても、次の月にもう一度確かめる
    expect(isStale(checked('2026-12-20'), '2027-01-01')).toBe(true);
    const again = done(withRate(product, 1250, at('2027-01-01')));
    expect(again.asset?.bond?.rate).toBe(1250);
    expect(isStale(again, '2027-01-01')).toBe(false);
    expect(isStale(again, '2027-06-30')).toBe(false);
    expect(isStale(again, '2027-07-01')).toBe(true);
  });

  it('確かめた時刻がないか、進みすぎていれば、確かめる', () => {
    expect(isStale(bond, '2026-12-28')).toBe(true);
    expect(isStale(checked('2026-12-30'), '2026-12-28')).toBe(true);
  });

  it('固定金利・利子なし・満期の月・持っていないものは、確かめない', () => {
    const day = '2027-01-01';
    expect(isStale(having({ floating: false }), day)).toBe(false);
    expect(isStale(having({ months: [] }), day)).toBe(false);
    expect(isStale(having({ maturesOn: date('2027-01-31') }), day)).toBe(false);
    expect(isStale(having({ months: [2, 8], maturesOn: date('2027-02-01') }), day)).toBe(true);
    expect(isStale(having({}, { lots: [] }), day)).toBe(false);
    expect(withRate(having({ floating: false }), 1000, NOW)).toBe('invalid');
    expect(withRate(stock, 1000, NOW)).toBe('invalid');
    for (const rate of [-1, 0.5, 100_001, NaN]) expect(withRate(bond, rate, NOW)).toBe('invalid');
  });

  it('別々の端末で確かめた時刻だけの違いは、聞かずに後のほうを残す', () => {
    const base = checked('2026-07-02');
    const mine = done(withRate(base, 1250, at('2027-01-02')));
    const theirs = done(withRate(base, 1250, at('2027-01-03')));
    expect(mergeProducts({ base, mine, theirs })).toMatchObject({
      ...{ status: 'merged', product: { asset: { rateCheckedAt: at('2027-01-03') } } },
    });
  });
});

describe('登録と編集', () => {
  const input = { rate: 1250, months: [12, 6, 6], maturesOn: date('2036-12-15') };
  const blank: Product = { ...stock, asset: { type: 'stock-jp' }, lots: [], quotes: [] };

  it('種類を債券にすると、値段は額面 100 円あたりになり、月は並べ直す', () => {
    const made = done(
      withAsset(blank, { type: 'bond', bond: { ...input, retail: true, floating: true } }, NOW),
    );
    expect(made.asset).toEqual({
      ...{ type: 'bond', per: 100, rateCheckedAt: NOW },
      bond: { ...input, months: [6, 12], retail: true, floating: true },
    });
    expect(parseProduct(JSON.stringify(made)).status).toBe('editable');
    // 株に戻すと、債券のことはなくなる
    const back = done(withAsset(made, { type: 'stock-jp' }, NOW));
    expect(back.asset).toEqual({ type: 'stock-jp' });
  });

  it('利率か月か満期が足りないか、範囲を外れていれば断る', () => {
    expect(withAsset(blank, { type: 'bond' }, NOW)).toBe('invalid');
    for (const wrong of [{ rate: -1 }, { rate: 100_001 }, { rate: 1.5 }, { months: [] }]) {
      expect(withAsset(blank, { type: 'bond', bond: { ...input, ...wrong } }, NOW)).toBe('invalid');
    }
    const none = { ...input, rate: 0, months: [] };
    expect(done(withAsset(blank, { type: 'bond', bond: none }, NOW)).asset?.bond).toEqual(none);
  });

  it('持ち分があると、数の意味が変わるので、種類を替えられない', () => {
    expect(withAsset(stock, { type: 'bond', bond: input }, NOW)).toBe('invalid');
    expect(withAsset(bond, { type: 'stock-jp' }, NOW)).toBe('invalid');
  });

  it('省いた項目は残し、利率を替えたときだけ、確かめた時刻が進む', () => {
    const before = done(withRate(bond, 1250, 5));
    const kept = done(withAsset(before, { type: 'bond', region: '日本' }, NOW));
    expect(kept.asset).toMatchObject({ bond: before.asset?.bond, rateCheckedAt: 5 });
    const found = before.asset?.bond as Bond;
    const changed = { ...found, rate: 1300 };
    expect(done(withAsset(before, { type: 'bond', bond: changed }, NOW)).asset).toMatchObject({
      ...{ bond: { rate: 1300 }, rateCheckedAt: NOW },
    });
    const fixed = done(
      withAsset(before, { type: 'bond', bond: { ...found, floating: false } }, NOW),
    );
    expect(fixed.asset).not.toHaveProperty('rateCheckedAt');
  });

  it('NISA と iDeCo の区分では、持ち分を足せない', () => {
    const lot = { id: careIdOf(8), quantity: 10_000 };
    for (const wrapper of ['nisa-growth', 'nisa-tsumitate', 'nisa-old', 'ideco']) {
      expect(addLot(bond, { ...lot, wrapper }, NOW)).toBe('invalid');
    }
    expect(done(addLot(bond, { ...lot, wrapper: 'general' }, NOW)).lots).toHaveLength(3);
  });

  it('「個人向け国債」でも「債券」でも探せる', () => {
    const keys = searchKeys(bond);
    expect([matchesSearch(keys, '個人向け国債'), matchesSearch(keys, '債券')]).toEqual([
      ...[true, true],
    ]);
    expect(matchesSearch(searchKeys(corporate({}, { name: 'ほしぞら社債' })), '個人向け国債')).toBe(
      false,
    );
  });
});

it('読めない形の債券のことは、記録ごと直せないものにする', () => {
  const broken = (fields: object) =>
    parseProduct(
      JSON.stringify({
        ...bond,
        asset: { ...bond.asset, bond: { ...bond.asset?.bond, ...fields } },
      }),
    ).status;
  expect(broken({ later: 1 })).not.toBe('unreadable');
  for (const fields of [{ rate: '1' }, { months: 6 }, { maturesOn: '2036-13-01' }]) {
    expect(broken(fields)).not.toBe('editable');
  }
});

it('利子の月がない債券に、利率だけを付けられない。前からのものは、そのまま直せる', () => {
  const none = having({ rate: 0, months: [] });
  expect(withRate(none, 1250, NOW)).toBe('invalid');
  const input = { type: 'bond', bond: { rate: 1250, months: [], maturesOn: date('2036-12-15') } };
  expect(withAsset(none, input, NOW)).toBe('invalid');
  expect(withAsset(having({ months: [] }), input, NOW)).toMatchObject({ name: bond.name });
});

it('満期までに利子の月がなければ、利率を確かめない', () => {
  const checked = (maturesOn: string) => having({ maturesOn: date(maturesOn) });
  const [today, now] = [date('2027-01-05'), Date.parse('2027-01-05T03:00:00Z')];
  expect(needsRate(checked('2027-03-15'), now, today)).toBe(false);
  expect(needsRate(checked('2027-06-01'), now, today)).toBe(true);
});
