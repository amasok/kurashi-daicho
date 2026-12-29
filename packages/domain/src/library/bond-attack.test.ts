// 債券の境目・壊れた値・2 台のまとめを、壊しにいく (docs/assets.md の「債券」)。値は架空のもの
import { describe, expect, it } from 'vitest';
import { reminderDays } from '../reminder/index.ts';
import { withAsset, withRate } from './asset-record.ts';
import { assetPriceOf } from './asset.ts';
import { isMatured, needsRate } from './bond.ts';
import type { CalendarDate } from './calendar-date.ts';
import { shownDeadlines } from './deadlines.ts';
import { addDividendRecord } from './dividend-record.ts';
import { afterTax, comingDividends, dividendsOf, lotDividend, yearlyDividend } from './dividend.ts';
import { heldLots, lotFigures } from './holding.ts';
import { mergeProducts } from './merge.ts';
import type { Asset, Bond, Product } from './product.ts';
import { parseProduct } from './product.ts';
import { searchKeys } from './search.ts';
import { needsQuotes, staleItemsOf } from './stale-asset.ts';
import { bond, careIdOf, date, stock } from './test-support.ts';

const TODAY = date('2026-12-28');
/** 日本の時刻で指す */
const jst = (at: string) => Date.parse(`${at}+09:00`);
const NOW = jst('2026-12-28T12:00:00');
const DAY = 24 * 60 * 60 * 1000;
const ASSET = bond.asset as Asset;
const BOND = ASSET.bond as Bond;

const having = (fields: object, rest: Partial<Product> = {}): Product => ({
  ...bond,
  ...rest,
  asset: { ...ASSET, bond: { ...BOND, ...fields } },
});
function done<T extends object>(changed: T | string): T {
  if (typeof changed === 'string') throw new Error(changed);
  return changed;
}
const incomeOf = (product: Product, today: CalendarDate = TODAY) =>
  heldLots(product).flatMap((lot) => {
    const figures = lotFigures(product, lot, assetPriceOf(product, today));
    return lotDividend(product, lot, figures, today) ?? [];
  });
/** 画面とサーバーが、記録に対して呼ぶもの */
const touch = (product: Product) => [
  shownDeadlines(product, TODAY),
  reminderDays([product], NOW),
  staleItemsOf(product, NOW, TODAY),
  dividendsOf(product),
  yearlyDividend(product),
  incomeOf(product),
  searchKeys(product),
  mergeProducts({ base: product, mine: product, theirs: product }),
];

describe('利子の計算', () => {
  // 同じ並びになる、決まった乱数
  function* numbers() {
    let seed = 20261229n;
    for (;;) {
      seed = (seed * 6364136223846793005n + 1442695040888963407n) % (1n << 64n);
      yield seed >> 16n;
    }
  }

  it('大きい額面・小数の額面・どの回数でも、整数の四捨五入と一致する', () => {
    const random = numbers();
    const next = (below: bigint) => (random.next().value as bigint) % below;
    const wrong: unknown[] = [];
    for (let at = 0; at < 3000; at += 1) {
      // 額面は 0.0001 を 1 とする整数で作る
      const face =
        at % 2 === 0 ? next(99_999_999_999_999n) + 1n : (next(10n ** 10n - 1n) + 1n) * 10_000n;
      const rate = Number(next(100_000n)) + 1;
      const count = Number(next(12n)) + 1;
      const months = Array.from({ length: count }, (_, index) => index + 1);
      const quantity = Number(face) / 10_000;
      const product = having({ rate, months }, { lots: [{ id: careIdOf(1), quantity }] });
      const bottom = 10_000n * 100_000n * BigInt(count);
      const expected = Number((face * BigInt(rate) * 2n + bottom) / (bottom * 2n));
      const [found] = incomeOf(product, date('2026-12-28'));
      const payments = found?.payments.map(({ gross }) => gross) ?? [];
      if (
        payments.length !== count ||
        payments.some((gross) => gross !== expected) ||
        found?.gross !== expected * count ||
        found.yearly !== expected * count ||
        found.net !== count * afterTax(expected, product.asset, {})
      ) {
        wrong.push({ quantity, rate, count, expected, payments });
      }
    }
    expect(wrong).toEqual([]);
  });

  it('ちょうど半分の円は切り上げ、手前は切り捨てる', () => {
    // 額面 × 0.001 % が 0.5 円になる前後
    const paid = (quantity: number) =>
      incomeOf(having({ rate: 1, months: [6] }, { lots: [{ id: careIdOf(1), quantity }] }))[0]
        ?.gross;
    expect([paid(49_999.9999), paid(50_000), paid(149_999.9999), paid(150_000)]).toEqual([
      0, 1, 1, 2,
    ]);
  });

  it('利子の月の重なりは 1 回と数える', () => {
    const [found] = incomeOf(having({ months: [6, 6, 12, 6] }));
    expect(found?.payments.map(({ dividend: { month }, gross }) => [month, gross])).toEqual([
      [6, 6250],
      [12, 6250],
    ]);
  });
});

describe('満期の境目', () => {
  const coming = (maturesOn: string, today: string, months: number[], paidOn?: string) =>
    comingDividends(
      having(
        { maturesOn, months },
        paidOn ? { dividendLog: [{ id: careIdOf(9), on: date(paidOn), amount: 1 }] } : {},
      ),
      date(today),
    ).map(({ month }) => month);

  it.each([
    ['2027-06-30', '2027-06-29', false],
    ['2027-06-30', '2027-06-30', true],
    ['2027-06-30', '2027-07-01', true],
    ['2027-01-01', '2026-12-31', false],
    ['2028-02-29', '2028-02-28', false],
    ['2028-02-29', '2028-02-29', true],
  ])('満期 %s を %s に見る', (maturesOn, today, isPast) => {
    const product = having({ maturesOn, retail: undefined });
    expect(isMatured(product.asset, date(today))).toBe(isPast);
    expect(needsQuotes(product, date(today))).toBe(!isPast);
  });

  it('年をまたぐ満期の月の利子を出し、入れた後は出さない', () => {
    expect(coming('2027-01-01', '2026-12-31', [1, 12])).toEqual([1, 12]);
    expect(coming('2027-01-31', '2027-01-31', [1, 7])).toEqual([1]);
    expect(coming('2027-01-31', '2027-01-31', [1, 7], '2027-01-31')).toEqual([]);
    expect(coming('2027-01-31', '2027-02-01', [1, 7])).toEqual([]);
    // 同じ月でも、去年の記録では、入れたことにしない
    expect(coming('2027-01-31', '2027-01-15', [1], '2026-01-15')).toEqual([1]);
  });

  it('うるう日の満期は、30 日前と 7 日前に知らせ、過ぎたら期限に残して知らせない', () => {
    const product = having({ maturesOn: '2028-02-29' });
    expect(reminderDays([product], jst('2028-01-01T12:00:00'))).toEqual([
      '2028-01-30',
      '2028-02-22',
    ]);
    expect(reminderDays([product], jst('2028-03-01T12:00:00'))).toEqual([]);
    expect(shownDeadlines(product, date('2028-03-01'))).toMatchObject([
      { item: 'maturity', dueOn: '2028-02-29', daysLeft: -1 },
    ]);
  });

  it('知らせない・手放した債券の知らせる日はない', () => {
    const product = having({ maturesOn: '2027-03-01' });
    expect(reminderDays([product], NOW)).not.toEqual([]);
    expect(reminderDays([having({ maturesOn: '2027-03-01', notice: [] })], NOW)).toEqual([]);
    const gone = { ...product, disposedOn: TODAY };
    expect([reminderDays([gone], NOW), shownDeadlines(gone, TODAY)]).toEqual([[], []]);
  });
});

describe('利率を確かめる境目', () => {
  const needs = (
    checkedAt: number,
    now: string,
    months = [6, 12],
    maturesOn = date('2036-12-15'),
  ) =>
    needsRate(
      {
        ...having({ months, maturesOn }),
        asset: { ...ASSET, bond: { ...BOND, months, maturesOn }, rateCheckedAt: checkedAt },
      },
      jst(now),
      date(now.slice(0, 10)),
    );

  it('利子の月が年末なら、日本の年が明けてから頼む', () => {
    const before = jst('2026-12-31T23:59:59');
    expect(needs(before, '2026-12-31T23:59:59')).toBe(false);
    expect(needs(before, '2027-01-01T00:00:00')).toBe(true);
    expect(needs(jst('2027-01-01T00:00:00'), '2027-01-01T00:00:01')).toBe(false);
  });

  it('利子の月の中で確かめたものは、次の月にもう 1 度頼む', () => {
    expect(needs(jst('2028-02-29T12:00:00'), '2028-02-29T13:00:00', [2])).toBe(false);
    expect(needs(jst('2028-02-29T12:00:00'), '2028-03-01T00:00:00', [2])).toBe(true);
    // 次の 2 月が終わるまでは頼まない
    expect(needs(jst('2028-03-01T00:00:00'), '2029-02-28T23:59:59', [2])).toBe(false);
    expect(needs(jst('2028-03-01T00:00:00'), '2029-03-01T00:00:00', [2])).toBe(true);
  });

  it('満期の月の前の月末までは頼み、満期の月からは頼まない', () => {
    expect(needs(0, '2027-05-31T23:59:59', [6, 12], date('2027-06-15'))).toBe(true);
    expect(needs(0, '2027-06-01T00:00:00', [6, 12], date('2027-06-15'))).toBe(false);
  });

  it('時計が 1 日以上進んだ端末の時刻は、確かめたことにしない', () => {
    const now = '2027-01-10T12:00:00';
    expect(needs(jst(now) + DAY - 1, now)).toBe(false);
    expect(needs(jst(now) + DAY, now)).toBe(true);
    expect(needs(8.64e15, now)).toBe(true);
  });
});

describe('壊れた値と、知らない値', () => {
  it.each<[string, object]>([
    ['負の利率', { rate: -1 }],
    ['小数の利率', { rate: 1.5 }],
    ['大きすぎる利率', { rate: 1e308 }],
    ['範囲を外れた月', { months: [0, 13, 1.5, -3, 1e9] }],
    ['何千もの月', { months: Array.from({ length: 5000 }, (_, at) => at % 14) }],
    ['範囲を外れた知らせる日', { notice: [-1, 1e18, 1.5, 3651] }],
    ['遠い満期', { maturesOn: '2199-12-31' }],
    ['昔の満期', { maturesOn: '1971-01-01' }],
    ['知らない項目', { later: { deep: [1] } }],
  ])('%sがあっても、読めて落ちない', (_, fields) => {
    const parsed = parseProduct(JSON.stringify(having(fields)));
    expect(parsed.status).toBe('editable');
    if (parsed.status === 'editable') expect(() => touch(parsed.product)).not.toThrow();
  });

  it.each<[string, unknown]>([
    ['null', null],
    ['文字', 'x'],
    ['並び', []],
    ['月が文字', { ...BOND, months: '6' }],
    ['月に null', { ...BOND, months: [null] }],
    ['満期が数', { ...BOND, maturesOn: 20361215 }],
    ['ない日の満期', { ...BOND, maturesOn: '2027-02-29' }],
    ['個人向けが文字', { ...BOND, retail: 'true' }],
    ['知らせる日が数', { ...BOND, notice: 30 }],
  ])('債券のことが%sなら、直せる記録にしない', (_, broken) => {
    const json = JSON.stringify({ ...bond, asset: { ...bond.asset, bond: broken } });
    expect(parseProduct(json).status).not.toBe('editable');
  });

  it('債券のことがない債券 (前の版などで入ったもの) でも、落ちない', () => {
    const bare: Product = { ...bond, asset: { type: 'bond' } };
    expect(parseProduct(JSON.stringify(bare)).status).toBe('editable');
    expect(() => touch(bare)).not.toThrow();
    expect([dividendsOf(bare), shownDeadlines(bare, TODAY)]).toEqual([[], []]);
    expect(withRate(bare, 100, NOW)).toBe('invalid');
    expect(withAsset(bare, { type: 'bond' }, NOW)).toBe('invalid');
  });

  it('債券でない資産に債券のことが残っていても、使わない', () => {
    const stray: Product = {
      ...stock,
      asset: { ...(stock.asset as Asset), bond: BOND, rateCheckedAt: 0 },
    };
    expect(shownDeadlines(stray, TODAY)).toEqual(shownDeadlines(stock, TODAY));
    expect(dividendsOf(stray)).toEqual(dividendsOf(stock));
    expect(yearlyDividend(stray)).toBe(yearlyDividend(stock));
    expect(incomeOf(stray)).toEqual(incomeOf(stock));
    expect(assetPriceOf(stray, TODAY)).toBe(assetPriceOf(stock, TODAY));
    expect(staleItemsOf(stray, NOW, TODAY)).toEqual(staleItemsOf(stock, NOW, TODAY));
  });
});

describe('2 台のまとめ', () => {
  const at = (checkedAt: number, fields: object = {}): Product => ({
    ...having(fields),
    asset: { ...(having(fields).asset as Asset), rateCheckedAt: checkedAt },
  });
  const base = at(10);
  const merged = (mine: Product, theirs: Product) =>
    [
      mergeProducts({ base, mine, theirs }),
      mergeProducts({ base, mine: theirs, theirs: mine }),
    ] as const;
  const bothWays = (mine: Product, theirs: Product, asset: object) => {
    for (const result of merged(mine, theirs)) {
      expect(result).toMatchObject({ status: 'merged', product: { asset } });
    }
  };

  it('利率を替えた方と、後で同じ利率を確かめた方では、替えた利率を残す', () => {
    bothWays(at(20, { rate: 1400 }), at(30), { bond: { rate: 1400 } });
  });

  it('満期を直した方と、利率を確かめただけの方では、満期を残して聞かない', () => {
    bothWays(at(10, { maturesOn: '2037-12-15' }), at(30), { bond: { maturesOn: '2037-12-15' } });
  });

  it('2 台が同じ利率に替えたら、後の時刻を残す', () => {
    bothWays(at(20, { rate: 1400 }), at(30, { rate: 1400 }), {
      ...{ bond: { rate: 1400 }, rateCheckedAt: 30 },
    });
  });

  it.each<[string, object, object]>([
    ['利率と満期', { rate: 1400 }, { maturesOn: '2037-12-15' }],
    ['違う利率', { rate: 1400 }, { rate: 1500 }],
    ['違う満期', { maturesOn: '2035-12-15' }, { maturesOn: '2037-12-15' }],
  ])('%sを別々に変えたら、人に聞く', (_, left, right) => {
    for (const result of merged(at(20, left), at(30, right))) {
      expect(result).toMatchObject({ status: 'conflicted', conflicts: [{ item: 'asset' }] });
    }
  });
});

describe('種類を替える', () => {
  it('持ち分のない債券を、株にして債券に戻すと、債券のことは引き継がない', () => {
    const empty: Product = { ...bond, lots: [] };
    const asStock = done(withAsset(empty, { type: 'stock-jp' }, NOW));
    expect(asStock.asset).toEqual({ type: 'stock-jp' });
    expect(withAsset(asStock, { type: 'bond' }, NOW)).toBe('invalid');
  });

  it('入った利子だけが残っていても、数の意味が違う種類には替えない', () => {
    const record = { id: careIdOf(9), on: date('2026-12-15'), amount: 0.625 };
    const paid = done(addDividendRecord({ ...bond, lots: [] }, record, NOW));
    for (const type of ['stock-jp', 'fund', 'gold', 'other']) {
      expect([type, withAsset(paid, { type }, NOW)]).toEqual([type, 'invalid']);
    }
  });
});
