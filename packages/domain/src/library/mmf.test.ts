// MMF (docs/assets.md の「MMF」)。中身は架空のもの
import { describe, expect, it } from 'vitest';
import { addLot, canChangeType, setQuote, withAsset, withProfile } from './asset-record.ts';
import { ASSET_TYPES, isCash } from './asset.ts';
import {
  isStaleBalance,
  latestBalance,
  needsBalance,
  removeBalance,
  setBalance,
} from './balance.ts';
import type { CalendarDate } from './calendar-date.ts';
import { currencyOf, FOREIGN_TYPES, isKnownFormat } from './currency.ts';
import { paidByLot } from './dividend-paid.ts';
import { addDividendRecord, setDividends, withHighDividend } from './dividend-record.ts';
import { comingDividends, dividendsOf, nextPaidIn } from './dividend.ts';
import { gainGroupOf } from './gain-tax.ts';
import { mergeProducts } from './merge.ts';
import { mmfCost } from './mmf-cost.ts';
import { withMmf } from './mmf-record.ts';
import { missingDividends } from './missing-dividend.ts';
import { MAX_BALANCE, type NewerProduct, parseProduct, type Product } from './product.ts';
import { staleItemsOf } from './stale-asset.ts';
import { bond, careIdOf, cash, date, gold, mmf, stock, without } from './test-support.ts';

const TODAY = date('2026-12-30');
const NOW = Date.UTC(2026, 11, 30, 3);
const made = (result: Product | string): Product => {
  if (typeof result === 'string') throw new Error(result);
  return result;
};
const EMPTY = made(withAsset(without(cash, 'asset', 'balances'), { type: 'mmf' }, NOW));
const set = (product: Product, on: string, amount: number) =>
  made(setBalance(product, { on: date(on), amount }, NOW));
const paidIn = (product: Product, on: string, amount: number, received?: number) =>
  made(
    addDividendRecord(
      product,
      {
        ...{ id: careIdOf(100 + (product.dividendLog?.length ?? 0)), on: date(on), amount },
        ...(received !== undefined && { received }),
      },
      NOW,
    ),
  );
const withPaid = (product: Product, paidYen: number) =>
  made(withMmf(product, { paidYen }, TODAY, NOW));
const rates: Readonly<Record<string, number>> = { '2026-11-30': 15_000, '2026-12-28': 16_000 };
const senOn = (on: CalendarDate) => rates[on];
const costOf = (product: Product) => mmfCost(product, TODAY, senOn);

/** v0.9.0 の `isKnownFormat`。公開済みの版が、MMF を直せる記録として読まないことを確かめる。直さない */
function wasKnownFormat({ asset, history = [], format }: Product | NewerProduct): boolean {
  const takesCurrency = isCash(asset) || FOREIGN_TYPES.some((each) => each === asset?.type);
  const currency =
    asset?.currency === undefined
      ? 'jpy'
      : asset.currency === 'usd' && takesCurrency
        ? 'usd'
        : undefined;
  if (currency === undefined) return false;
  if (isCash(asset) !== (format === 5)) return false;
  return format === 4
    ? history.every((entry) => entry.currency === undefined || entry.currency === 'usd')
    : history.every((entry) => entry.currency === undefined) &&
        (format === 5 || format === (currency === 'usd' ? 2 : 1));
}

describe('記録の形の版', () => {
  it('円でもドルでも 6 で、v0.9.0 は、残高がなくても、直せる記録として読まない', () => {
    const yen = set(EMPTY, '2026-12-28', 1000);
    for (const product of [EMPTY, yen, mmf]) {
      expect(product.format).toBe(6);
      expect(parseProduct(JSON.stringify(product)).status).toBe('editable');
      expect(wasKnownFormat(product)).toBe(false);
    }
    // 現金・預金は、変わらず読める
    expect(cash.format).toBe(5);
    expect(wasKnownFormat(cash)).toBe(true);
    expect(isKnownFormat(cash)).toBe(true);
  });

  it.each([1, 2, 4, 5] as const)('%i の MMF と、6 のほかの種類は、直さない', (format) => {
    expect(isKnownFormat({ ...mmf, format })).toBe(false);
    for (const other of [cash, stock]) expect(isKnownFormat({ ...other, format: 6 })).toBe(false);
  });

  it('知らない通貨は、直さない', () => {
    const asset = { ...mmf.asset, type: 'mmf', currency: 'eur' } as unknown as Product['asset'];
    expect(currencyOf(asset)).toBeUndefined();
    expect(isKnownFormat({ ...without(mmf, 'asset'), ...(asset && { asset }) })).toBe(false);
  });
});

describe('種類と残高', () => {
  it('どの種類との間でも、替えられない', () => {
    for (const type of ASSET_TYPES.filter((each) => each !== 'mmf')) {
      expect(canChangeType(EMPTY, type)).toBe(false);
      expect(canChangeType({ asset: { type } }, 'mmf')).toBe(false);
    }
  });

  it('残高の決まりは、現金・預金と同じ', () => {
    const product = set(EMPTY, '2026-12-28', 0);
    expect(latestBalance(product, TODAY)?.amount).toBe(0);
    expect(setBalance(EMPTY, { on: TODAY, amount: 1.5 }, NOW)).toBe('invalid');
    expect(setBalance(mmf, { on: TODAY, amount: 1.005 }, NOW)).toBe('invalid');
    expect(setBalance(mmf, { on: TODAY, amount: MAX_BALANCE + 1 }, NOW)).toBe('invalid');
    expect(needsBalance(EMPTY, NOW, TODAY)).toBe(true);
    expect(needsBalance(product, NOW, TODAY)).toBe(false);
    const week = NOW + 7 * 24 * 60 * 60 * 1000;
    expect(needsBalance(product, week, TODAY)).toBe(isStaleBalance({ checkedAt: NOW }, week));
    expect(needsBalance(product, week, TODAY)).toBe(true);
    // 値段や会社のことは、調べない
    expect(staleItemsOf(product, week, TODAY)).toEqual([]);
  });

  it('持ち分・値段・会社のこと・配当の予定・高配当の印は、入れられない', () => {
    const lot = { id: careIdOf(1), quantity: 1 };
    expect(addLot(mmf, lot, NOW)).toBe('invalid');
    expect(setQuote(mmf, { on: TODAY, price: 1, checkedAt: NOW }, NOW)).toBe('invalid');
    expect(withProfile(mmf, { text: '架空', on: TODAY }, NOW)).toBe('invalid');
    expect(setDividends(mmf, { dividends: [{ amount: 1, month: 3 }] }, NOW)).toBe('invalid');
    expect(withHighDividend(mmf, true, NOW)).toBe('invalid');
    expect(withAsset(mmf, { type: 'mmf', region: '米国' }, NOW)).toBe('invalid');
  });
});

describe('利回りと、円で払った額', () => {
  it('渡したものだけを変え、null で消せる。持ち主を直しても残る', () => {
    const product = made(withMmf(mmf, { yieldRate: 3500 }, TODAY, NOW));
    expect(product.asset).toMatchObject({ yieldRate: 3500, paid: mmf.asset?.paid });
    const renamed = made(withAsset(product, { type: 'mmf', holder: 'みお' }, NOW));
    expect(renamed.asset).toEqual({ ...product.asset, holder: 'みお' });
    const plain = made(withMmf(renamed, { yieldRate: null, paidYen: null }, TODAY, NOW));
    expect(plain.asset).toEqual({ type: 'mmf', holder: 'みお', currency: 'usd' });
  });

  it('払った額は、いちばん新しい残高に結び付く。残高がないか 0 なら断る', () => {
    expect(withPaid(mmf, 1_600_000).asset?.paid).toEqual({
      ...{ yen: 1_600_000, on: '2026-12-28', balance: 10_028 },
    });
    for (const product of [EMPTY, set(EMPTY, '2026-12-28', 0)]) {
      expect(withMmf(product, { paidYen: 100 }, TODAY, NOW)).toBe('no-balance');
    }
  });

  it.each([-1, 0.5, 100_001, NaN])('利回りに %s は入れない', (yieldRate) => {
    expect(withMmf(mmf, { yieldRate }, TODAY, NOW)).toBe('invalid');
  });
  it.each([0, -1, 1.5, MAX_BALANCE + 1, NaN])('払った額に %s は入れない', (paidYen) => {
    expect(withMmf(mmf, { paidYen }, TODAY, NOW)).toBe('invalid');
  });

  it('MMF でなければ断る', () => {
    expect(withMmf(cash, { yieldRate: 100 }, TODAY, NOW)).toBe('invalid');
  });

  it('残高を消して通貨を替えたら、払った額は残さない', () => {
    const bare = mmf.balances?.reduce((each, { on }) => removeBalance(each, on, NOW), mmf);
    const moved = without(bare ?? mmf, 'dividendLog');
    const yen = made(withAsset(moved, { type: 'mmf', currency: 'jpy' }, NOW));
    expect(yen.asset).toEqual({ type: 'mmf', yieldRate: 4200 });
  });
});

describe('分配金の見込み', () => {
  it('いまの残高と利回りから、毎月 1 回ずつ計算する', () => {
    const plans = comingDividends(mmf, TODAY);
    expect(plans.map(({ month }) => month)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    // 10,028 × 4.2 % ÷ 12
    expect(new Set(plans.map(({ amount }) => amount))).toEqual(new Set([35.098]));
  });

  it('利回りか残高がないか、0 なら、見込みは出さない', () => {
    const rated = made(withMmf(EMPTY, { yieldRate: 4200 }, TODAY, NOW));
    const products = [
      without(mmf, 'balances'),
      rated,
      set(rated, '2026-12-28', 0),
      made(withMmf(mmf, { yieldRate: 0 }, TODAY, NOW)),
      made(withMmf(mmf, { yieldRate: null }, TODAY, NOW)),
      { ...mmf, asset: { ...mmf.asset, type: 'mmf', yieldRate: 1e9 } },
    ];
    for (const product of products) expect(comingDividends(product, TODAY)).toEqual([]);
  });

  it('過ぎた月の「持っていれば実績」や、記録のない配当には、入れない', () => {
    expect(dividendsOf(mmf)).toEqual([]);
    expect(missingDividends(mmf, TODAY)).toEqual([]);
  });

  it('今月の実績を入れたら、今月の見込みは来年になり、2 度数えない', () => {
    const [december] = comingDividends(mmf, TODAY).slice(-1);
    if (!december) throw new Error('見込みがない');
    expect(nextPaidIn(december, mmf.dividendLog ?? [], TODAY)).toBe('2026-12-01');
    const paid = paidIn(mmf, '2026-12-29', 35);
    expect(nextPaidIn(december, paid.dividendLog ?? [], TODAY)).toBe('2027-12-01');
  });

  it('記録の額は合計で、税を引いてから円にする目安になる', () => {
    // 100 ドル × 150 円 = 15,000 円。20.315 % を引く
    expect(paidByLot(mmf, { on: TODAY, amount: 100 }, 15_000)).toEqual([11_952]);
    expect(paidByLot(mmf, { on: TODAY, amount: 100 })).toEqual([undefined]);
    expect(paidByLot(set(EMPTY, '2026-12-28', 1), { on: TODAY, amount: 1000 })).toEqual([796]);
  });
});

describe('円での取得額', () => {
  const start = withPaid(set(EMPTY, '2026-11-01', 100_000), 100_000);

  it('その後の分配金を、入った日のレートで円にして足す', () => {
    // 1,500,000 + 28 ドル × 150 円
    expect(costOf(mmf)).toEqual({ state: 'known', yen: 1_504_200 });
    expect(costOf(EMPTY)).toEqual({ state: 'none' });
    expect(costOf(cash)).toEqual({ state: 'none' });
  });

  it('入った日のレートが分からなければ、出さない', () => {
    expect(mmfCost(mmf, TODAY, () => undefined)).toEqual({ state: 'rate', on: '2026-11-30' });
  });

  it('入出金で残高が変わったら、取得額を出さない。入れ直せば、また出る', () => {
    for (const amount of [9_000, 10_027.99, 20_000]) {
      const product = set(mmf, '2026-12-29', amount);
      expect(costOf(product)).toEqual({ state: 'moved' });
      expect(costOf(withPaid(product, 2_000_000))).toEqual({ state: 'known', yen: 2_000_000 });
    }
  });

  it('分配金を記録せずに残高だけが増えても、出さない', () => {
    expect(costOf(set(start, '2026-12-28', 100_300))).toEqual({ state: 'moved' });
  });

  it('残高を確かめる前と後の、どちらに入ったか分からない同じ日の分配金は、残高に合うほうにする', () => {
    const before = paidIn(set(start, '2026-12-28', 100_000), '2026-12-28', 400, 300);
    expect(costOf(before)).toEqual({ state: 'known', yen: 100_000 });
    const after = paidIn(set(start, '2026-12-28', 100_300), '2026-12-28', 400, 300);
    expect(costOf(after)).toEqual({ state: 'known', yen: 100_300 });
  });

  it('再投資せずに受け取って、残高が変わらなければ、払った額のまま', () => {
    const product = paidIn(set(start, '2026-12-28', 100_000), '2026-11-30', 400, 300);
    expect(costOf(product)).toEqual({ state: 'known', yen: 100_000 });
  });

  it('手取りの記録がなければ、税引き後の目安で足し、端数の扱いの違いだけを許す', () => {
    // 1,000 円から 20.315 % を引くと 796 円
    const paid = paidIn(start, '2026-11-30', 1000);
    for (const amount of [100_794, 100_796, 100_798]) {
      expect(costOf(set(paid, '2026-12-28', amount))).toEqual({ state: 'known', yen: 100_796 });
    }
    expect(costOf(set(paid, '2026-12-28', 100_799))).toEqual({ state: 'moved' });
  });

  it('まだ残高に入っていない、新しい分配金は足さない', () => {
    expect(costOf(paidIn(mmf, '2026-12-29', 35, 28))).toEqual({ state: 'known', yen: 1_504_200 });
  });

  it('額を入れたときの残高を、後で直すか消したら、出さない', () => {
    expect(costOf(set(mmf, '2026-11-01', 9_999))).toEqual({ state: 'moved' });
    const [first] = start.balances ?? [];
    expect(first && costOf(removeBalance(start, first.on, NOW))).toEqual({ state: 'moved' });
  });

  it('間引かれて、額を入れたときの残高の記録がなくても、分配金に合えば出る', () => {
    expect(costOf(removeBalance(mmf, date('2026-11-01'), NOW))).toEqual({
      ...{ state: 'known', yen: 1_504_200 },
    });
  });

  it('範囲を外れた値からは、計算しない', () => {
    const asset = { type: 'mmf', currency: 'usd' } as const;
    const paid = { yen: 1_500_000, on: date('2026-11-01'), balance: 10_000 };
    for (const part of [{ yen: 1e300 }, { yen: -1 }, { balance: -1 }, { balance: 1e300 }]) {
      const product = { ...mmf, asset: { ...asset, paid: { ...paid, ...part } } };
      expect(costOf(product)).toEqual({ state: 'moved' });
    }
    const dividendLog = [{ id: careIdOf(1), on: date('2026-11-30'), amount: 1e300 }];
    expect(costOf({ ...mmf, dividendLog })).toEqual({ state: 'moved' });
  });

  it('差には、株と同じ 20.315 % の税がかかる', () => {
    expect(gainGroupOf(mmf.asset, {})).toBe('taxed');
    expect(gainGroupOf(bond.asset, {})).toBe('taxed');
    expect(gainGroupOf(gold.asset, {})).toBe('other');
  });
});

describe('2 台の重なり', () => {
  it('元の記録がなくても、通貨を選んだ後に、分配金をもう一度聞かない', () => {
    const versions = {
      ...{ base: null, theirs: mmf },
      mine: { ...mmf, asset: without({ ...mmf.asset, type: 'mmf' }, 'currency') },
    };
    for (const side of ['mine', 'theirs'] as const) {
      const merged = mergeProducts(versions, { asset: side });
      if (merged.status !== 'merged') throw new Error(merged.status);
      expect(merged.product.dividendLog).toEqual(mmf.dividendLog);
      expect(merged.product.asset?.currency).toBe(side === 'mine' ? undefined : 'usd');
    }
  });

  it('ドルの株の配当も、同じに 2 度聞かず、消えない', () => {
    const dollars = {
      ...without(mmf, 'balances'),
      ...{ format: 2, asset: { type: 'stock-foreign', currency: 'usd' } },
    } satisfies Product;
    const mine = { ...dollars, format: 1, asset: { type: 'stock-foreign' } } satisfies Product;
    const merged = mergeProducts({ base: null, mine, theirs: dollars }, { asset: 'theirs' });
    if (merged.status !== 'merged') throw new Error(merged.status);
    expect(merged.product.dividendLog).toEqual(mmf.dividendLog);
  });

  it('別の日の残高と、利回りは、混ぜても両方残る', () => {
    const merged = mergeProducts({
      base: mmf,
      mine: set(mmf, '2026-12-29', 10_100),
      theirs: made(withMmf(mmf, { yieldRate: 3000 }, TODAY, NOW)),
    });
    if (merged.status !== 'merged') throw new Error(merged.status);
    expect(merged.product.format).toBe(6);
    expect(merged.product.asset?.yieldRate).toBe(3000);
    expect(latestBalance(merged.product, TODAY)?.amount).toBe(10_100);
    // 残高だけが変わったので、古い取得額で差を出さない
    expect(costOf(merged.product)).toEqual({ state: 'moved' });
  });
});
