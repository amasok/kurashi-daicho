// MMF の境目と、おかしな値と、2 台の重なりを壊しにいく。中身もレートも架空のもの
import { describe, expect, it } from 'vitest';
import { withAsset } from './asset-record.ts';
import { setBalance } from './balance.ts';
import { comingDividends, dividendsOf } from './dividend.ts';
import { addDividendRecord, setDividends } from './dividend-record.ts';
import { mergeProducts } from './merge.ts';
import { mmfCost } from './mmf-cost.ts';
import { withMmf } from './mmf-record.ts';
import { MAX_BALANCE, parseProduct, type Product } from './product.ts';
import { careIdOf, date, mmf, without } from './test-support.ts';

const TODAY = date('2026-12-30');
const NOW = Date.UTC(2026, 11, 30, 3);
const made = (result: Product | string): Product => {
  if (typeof result === 'string') throw new Error(result);
  return result;
};
const YEN: Product = {
  ...without(mmf, 'dividendLog'),
  asset: {
    type: 'mmf',
    yieldRate: 4200,
    paid: { yen: 900, on: date('2026-12-01'), balance: 1000 },
  },
  balances: [{ on: date('2026-12-01'), amount: 1000, checkedAt: 1 }],
};
const withLast = (product: Product, on: string, amount: number) =>
  made(setBalance(product, { on: date(on), amount }, NOW));
const log = (product: Product, on: string, amount: number, id = 1) =>
  made(addDividendRecord(product, { id: careIdOf(id), on: date(on), amount }, NOW));
const cost = (product: Product) => mmfCost(product, TODAY, () => 15_000);

describe('日付の境目', () => {
  it('払った日より後の分配金だけを足し、残高の日より後のものは数えない', () => {
    // 1,000 円の税引き後は 796 円
    const grown = withLast(log(YEN, '2026-12-02', 1000), '2026-12-20', 1796);
    expect(cost(grown)).toEqual({ state: 'known', yen: 1696 });
    expect(cost(log(grown, '2026-12-21', 5000, 2))).toEqual({ state: 'known', yen: 1696 });
    expect(cost(log(grown, '2026-11-30', 5000, 2))).toEqual({ state: 'known', yen: 1696 });
  });

  it('残高の日より後の日付の分配金を足しても、足す前と同じ', () => {
    expect(cost(log(YEN, '2026-12-29', 1000))).toEqual({ state: 'known', yen: 900 });
  });

  it('払った日の分配金は、足さない', () => {
    expect(cost(log(YEN, '2026-12-01', 1000))).toEqual({ state: 'known', yen: 900 });
    const grown = withLast(log(YEN, '2026-12-01', 1000), '2026-12-20', 1796);
    expect(cost(grown)).toEqual({ state: 'moved' });
  });

  it('残高の日より後の分配金では、残高の差を説明しない', () => {
    const grown = withLast(YEN, '2026-12-20', 1796);
    expect(cost(log(grown, '2026-12-21', 1000))).toEqual({ state: 'moved' });
  });

  it.each([
    [1794, 'known'],
    [1798, 'known'],
    [1793, 'moved'],
    [1799, 'moved'],
  ])('手取りのない分配金の後の残高 %d 円は、%s (ずれは 2 円まで)', (amount, state) => {
    const grown = withLast(log(YEN, '2026-12-02', 1000), '2026-12-20', amount);
    expect(cost(grown).state).toBe(state);
  });

  it('払った日の残高を直したら、後の残高が前の額のままでも、古い額を使わない', () => {
    const later = withLast(YEN, '2026-12-20', 1000);
    expect(cost(withLast(later, '2026-12-01', 900))).toEqual({ state: 'moved' });
  });

  it('払った日の残高を直したら、古い額を使わない', () => {
    expect(cost(withLast(YEN, '2026-12-01', 1001))).toEqual({ state: 'moved' });
  });

  it('時計の進んだ端末の、先の日の残高と払った額は、使わない', () => {
    const ahead: Product = {
      ...YEN,
      asset: { type: 'mmf', paid: { yen: 900, on: date('2027-01-05'), balance: 2000 } },
      balances: [...(YEN.balances ?? []), { on: date('2027-01-05'), amount: 2000, checkedAt: 1 }],
    };
    expect(cost(ahead)).toEqual({ state: 'moved' });
  });
});

describe('おかしな値の記録', () => {
  it.each([0, -1, 1.5, 1e300, MAX_BALANCE + 1])('払った額が %d なら、差に使わない', (yen) => {
    const asset = { type: 'mmf', paid: { yen, on: date('2026-12-01'), balance: 1000 } };
    expect(cost({ ...YEN, asset })).toEqual({ state: 'moved' });
  });

  it('残高が 0 なら、払った額を入れない', () => {
    const empty = withLast(YEN, '2026-12-20', 0);
    expect(withMmf(empty, { paidYen: 100 }, TODAY, NOW)).toBe('no-balance');
  });

  it('予定が書かれた記録でも、過ぎた予定として数えるものを返さない', () => {
    const dividends = [{ id: careIdOf(9), amount: 100, month: 3, checkedAt: 1 }];
    expect(dividendsOf({ ...YEN, dividends })).toEqual([]);
    expect(setDividends(YEN, { dividends }, NOW)).toBe('invalid');
  });

  it.each([-1, 0.5, 100_001, 1e300])('利回りが %d なら、見込みを出さない', (yieldRate) => {
    const asset = { type: 'mmf', yieldRate };
    expect(comingDividends({ ...YEN, asset }, TODAY)).toEqual([]);
  });

  it('上限の残高と 100 % でも、見込みは、分配金として入れられる額に収まる', () => {
    const asset = { type: 'mmf', yieldRate: 100_000 };
    const balances = [{ on: date('2026-12-01'), amount: MAX_BALANCE, checkedAt: 1 }];
    const [first] = comingDividends({ ...YEN, asset, balances }, TODAY);
    expect(first?.amount).toBe(833_333_333.25);
  });

  it.each([
    { paid: { yen: '900', on: '2026-12-01', balance: 1000 } },
    { paid: { yen: 900, on: 'きのう', balance: 1000 } },
    { paid: { yen: 900, on: '2026-12-01' } },
    { paid: 900 },
    { paid: null },
    { yieldRate: '4.2' },
  ])('%j の記録は、例外を投げず、直せる記録として読まない', (part) => {
    const broken = { ...YEN, asset: { ...YEN.asset, ...part } };
    expect(parseProduct(JSON.stringify(broken)).status).not.toBe('editable');
  });
});

describe('2 台の重なり', () => {
  const merged = (base: Product, mine: Product, theirs: Product): Product => {
    const result = mergeProducts({ base, mine, theirs });
    if (result.status !== 'merged') throw new Error(result.status);
    return result.product;
  };

  it('片方が残高、片方が払った額を直したら、両方が残り、合わないので差を出さない', () => {
    const balance = withLast(YEN, '2026-12-20', 1500);
    const paid = made(withMmf(YEN, { paidYen: 950 }, TODAY, NOW + 1));
    for (const [mine, theirs] of [
      [balance, paid],
      [paid, balance],
    ] as const) {
      const after = merged(YEN, mine, theirs);
      expect(after.asset?.paid).toEqual({ yen: 950, on: '2026-12-01', balance: 1000 });
      expect(after.balances).toHaveLength(2);
      expect(cost(after)).toEqual({ state: 'moved' });
    }
  });

  it('別の月の分配金を 2 台で足すと、両方が残り、1 度ずつ足す', () => {
    const base = withLast(YEN, '2026-12-28', 2592);
    const mine = log(base, '2026-12-10', 1000, 1);
    const theirs = log(base, '2026-12-27', 1000, 2);
    expect(cost(merged(base, mine, theirs))).toEqual({ state: 'known', yen: 2492 });
  });

  it('元の記録がなくても、通貨を選んだ後に、同じ分配金を聞き直さない', () => {
    const empty: Product = { ...without(YEN, 'balances'), asset: { type: 'mmf' } };
    const yen = log(empty, '2026-12-10', 1000);
    const dollar: Product = { ...yen, asset: { type: 'mmf', currency: 'usd' } };
    const result = mergeProducts({ base: null, mine: dollar, theirs: yen }, { asset: 'mine' });
    expect(result).toMatchObject({
      status: 'merged',
      product: { asset: { currency: 'usd' }, dividendLog: dollar.dividendLog },
    });
  });

  it('残高のない口座で、1 台が通貨を替え、1 台が円の分配金を足したら、通貨を混ぜない', () => {
    const empty: Product = { ...without(YEN, 'balances'), asset: { type: 'mmf' } };
    const dollar = made(withAsset(empty, { type: 'mmf', currency: 'usd' }, NOW));
    const yen = log(empty, '2026-12-10', 1000);
    for (const [mine, theirs] of [
      [dollar, yen],
      [yen, dollar],
    ] as const) {
      const result = mergeProducts({ base: empty, mine, theirs });
      if (result.status === 'merged') {
        const { asset, dividendLog = [] } = result.product;
        expect(asset?.currency === 'usd' && dividendLog.length > 0).toBe(false);
      } else {
        expect(result.status).toBe('conflicted');
      }
    }
  });
});
