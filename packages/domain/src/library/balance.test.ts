import { describe, expect, it } from 'vitest';
import { addedByAgent, editedByAgent } from './agent-mark.ts';
import { addLot, canChangeType, setQuote, withAsset } from './asset-record.ts';
import { assetTotal, isCash } from './asset.ts';
import {
  balanceChange,
  balancesOf,
  latestBalance,
  needsBalance,
  removeBalance,
  setBalance,
} from './balance.ts';
import { addDays } from './calendar-date.ts';
import { currencyOf, isDollar, isKnownFormat, withFormat } from './currency.ts';
import { mergeProducts } from './merge.ts';
import { MAX_BALANCE, type NewerProduct, parseProduct, type Product } from './product.ts';
import { isKeptPriced, staleItemsOf } from './stale-asset.ts';
import { careIdOf, cash, date, stock, without } from './test-support.ts';

const TODAY = date('2026-12-30');
const HOUR = 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 30, 3);

const made = (result: Product | string): Product => {
  if (typeof result === 'string') throw new Error(result);
  return result;
};
const set = (product: Product, on: string, amount: number, now = NOW) =>
  setBalance(product, { on: date(on), amount }, now);

describe('残高', () => {
  it('今日までのいちばん新しいものと、その前との差を返す', () => {
    const ahead = made(set(cash, '2026-12-31', 999));
    expect(latestBalance(ahead, TODAY)?.amount).toBe(235_000);
    expect(balanceChange(ahead, TODAY)).toEqual({ amount: 235_000, from: cash.balances?.[0] });
  });

  it('0 円は、残高がないこととは違う', () => {
    const zero = made(set(cash, '2026-12-30', 0));
    expect(latestBalance(zero, TODAY)?.amount).toBe(0);
    expect(balanceChange(zero, TODAY)?.amount).toBe(-235_000);
    expect(latestBalance(without(cash, 'balances'), TODAY)).toBeUndefined();
  });

  it.each([-1, 0.5, MAX_BALANCE + 1, NaN, Infinity])('%s は入れない', (amount) => {
    expect(set(cash, '2026-12-30', amount)).toBe('invalid');
  });

  it('大きく動いても断らない', () => {
    expect(latestBalance(made(set(cash, '2026-12-30', MAX_BALANCE)), TODAY)?.amount).toBe(
      MAX_BALANCE,
    );
  });

  it('同じ日のものは置き換え、日付を直すと前の日のものは残らない', () => {
    const replaced = made(set(cash, '2026-12-28', 5));
    expect(replaced.balances?.map(({ on, amount }) => [on, amount])).toEqual([
      ['2026-12-14', 0],
      ['2026-12-28', 5],
    ]);
    const moved = setBalance(cash, { on: date('2026-12-20'), amount: 7 }, NOW, date('2026-12-28'));
    expect(made(moved).balances?.map(({ on }) => on)).toEqual(['2026-12-14', '2026-12-20']);
    expect(setBalance(cash, { on: TODAY, amount: 7 }, NOW, TODAY)).toBe('changed');
  });

  it('時計の進んだ端末で入れたものを直しても、直したほうが後になる', () => {
    const ahead = made(set(cash, '2026-12-28', 5, NOW + 48 * HOUR));
    const fixed = made(set(ahead, '2026-12-28', 6));
    expect(latestBalance(fixed, TODAY)?.checkedAt).toBeGreaterThan(NOW + 48 * HOUR);
  });

  it('確かめた時刻が上限の残高も直せて、記録として読める', () => {
    const last = { on: date('2026-12-28'), amount: 1, checkedAt: 8.64e15 };
    const fixed = made(set({ ...cash, balances: [last] }, '2026-12-28', 2));
    expect(parseProduct(JSON.stringify(fixed)).status).toBe('editable');
    expect(latestBalance(fixed, TODAY)?.amount).toBe(2);
  });

  it('上限を超えたら古いものから間引き、いまの残高は残る', () => {
    const start = date('2020-01-01');
    let product = without(cash, 'balances') as Product;
    for (let day = 0; day < 1600; day += 1) {
      const on = addDays(start, day);
      product = made(setBalance(product, { on, amount: day }, NOW + day));
      expect(latestBalance(product, on)?.amount).toBe(day);
    }
    expect(product.balances?.length).toBeLessThanOrEqual(40);
    expect(set(product, '2019-01-01', 1)).toBe('too-old');
  });

  it('株には入れられず、読むこともない', () => {
    expect(set(stock, '2026-12-30', 1)).toBe('invalid');
    expect(balancesOf({ ...stock, balances: cash.balances ?? [] }, TODAY)).toEqual([]);
  });
});

describe('現金・預金の資産', () => {
  it('持ち分・値段・セクターなどを入れられず、ほかの種類との間で替えられない', () => {
    expect(addLot(cash, { id: careIdOf(1), quantity: 1 }, NOW)).toBe('invalid');
    expect(setQuote(cash, { on: TODAY, price: 1, checkedAt: NOW }, NOW)).toBe('invalid');
    expect(withAsset(cash, { type: 'cash', sector: '銀行' }, NOW)).toBe('invalid');
    // 円の残高が入っているので、ドルにはできない
    expect(withAsset(cash, { type: 'cash', currency: 'usd' }, NOW)).toBe('invalid');
    expect(withAsset(stock, { type: 'stock-jp', holder: 'みお' }, NOW)).toBe('invalid');
    for (const type of ['other', 'stock-jp', 'crypto'] as const) {
      expect(canChangeType(cash, type)).toBe(false);
    }
    expect(canChangeType(stock, 'cash')).toBe(false);
  });

  it('持ち主だけを直せる', () => {
    const renamed = made(withAsset(cash, { type: 'cash', holder: 'みお' }, NOW));
    expect(renamed.asset).toEqual({ type: 'cash', holder: 'みお' });
    expect(renamed.balances).toEqual(cash.balances);
    expect(made(withAsset(cash, { type: 'cash' }, NOW)).asset).toEqual({ type: 'cash' });
  });

  it('値段の更新を頼まない', () => {
    expect(staleItemsOf(cash, NOW, TODAY)).toEqual([]);
    expect(isKeptPriced(cash)).toBe(false);
  });
});

describe('残高を確かめ直すまで', () => {
  const at = (hours: number) => ({
    ...cash,
    balances: [{ on: date('2026-12-20'), amount: 1, checkedAt: NOW - hours * HOUR }],
  });

  it('確かめてから 7 日 (より 6 時間短い) で頼む。残高の日付ではなく、確かめた時刻で決める', () => {
    expect(needsBalance(at(161), NOW, TODAY)).toBe(false);
    expect(needsBalance(at(162), NOW, TODAY)).toBe(true);
    expect(needsBalance(without(cash, 'balances'), NOW, TODAY)).toBe(true);
  });

  it('手放したもの・消したもの・現金でないものは頼まない', () => {
    expect(needsBalance({ ...at(999), disposedOn: TODAY }, NOW, TODAY)).toBe(false);
    expect(needsBalance({ ...at(999), deletedAt: NOW }, NOW, TODAY)).toBe(false);
    expect(needsBalance(stock, NOW, TODAY)).toBe(false);
  });
});

describe('エージェントの印', () => {
  const marked = addedByAgent(cash, '架空', 1);

  it('入れた残高だけに印が付き、人が消すと外れる', () => {
    const before = { ...cash };
    const after = editedByAgent(before, made(set(before, '2026-12-30', 5)), '架空', NOW);
    expect(after.agent?.unchecked).toEqual(['balance:2026-12-30']);
    expect(removeBalance(after, TODAY, NOW).agent?.unchecked).toEqual([]);
    expect(marked.agent?.unchecked).toContain('balance:2026-12-28');
  });
});

describe('2 台で入れた残高', () => {
  it('別の日のものは両方が残り、同じ日は後で確かめたほうになる。人には聞かない', () => {
    const mine = made(set(made(set(cash, '2026-12-29', 100, NOW)), '2026-12-28', 1, NOW + 5));
    const theirs = made(set(made(set(cash, '2026-12-30', 200, NOW)), '2026-12-28', 2, NOW + 9));
    for (const [a, b] of [
      [mine, theirs],
      [theirs, mine],
    ] as const) {
      const merged = mergeProducts({ base: cash, mine: a, theirs: b });
      if (merged.status !== 'merged') throw new Error(merged.status);
      expect(merged.product.balances?.map(({ on, amount }) => [on, amount])).toEqual([
        ['2026-12-14', 0],
        ['2026-12-28', 2],
        ['2026-12-29', 100],
        ['2026-12-30', 200],
      ]);
    }
  });
});

/** v0.7.1 の `isKnownFormat`。公開済みの版が、現金・預金を直せる記録として読まないことを確かめる。直さない */
function wasKnownFormat(product: Product | NewerProduct): boolean {
  const { asset, history = [], format } = product;
  if (currencyOf(asset) === undefined) return false;
  return format === 4
    ? history.every(({ currency }) => currency === undefined || currency === 'usd')
    : history.every(({ currency }) => currency === undefined) &&
        format === (isDollar(asset) ? 2 : 1);
}

describe('記録の形の版', () => {
  it('現金・預金は 5 になり、前の版は、新しい版の記録として読むだけにする', () => {
    const typed = withFormat({ ...cash, format: 1 });
    expect(typed.format).toBe(5);
    expect(isKnownFormat(typed)).toBe(true);
    expect(wasKnownFormat(typed)).toBe(false);
    expect(
      made(
        withAsset(
          without({ ...stock, asset: { type: 'cash' } }, 'lots', 'quotes'),
          { type: 'cash' },
          NOW,
        ),
      ).format,
    ).toBe(5);
  });

  it.each([
    { ...cash, format: 1 },
    { ...cash, format: 4 },
    { ...stock, format: 5 },
  ])('組み合わせの違う $format は、この版でも直さない', (product) => {
    expect(isKnownFormat(product)).toBe(false);
  });

  it('残高が変でも、記録は読める', () => {
    const parsed = parseProduct(
      JSON.stringify({ ...cash, balances: [{ on: '2026-12-28', amount: -5, checkedAt: 1 }] }),
    );
    if (parsed.status !== 'editable') throw new Error(parsed.status);
    expect(latestBalance(parsed.product, TODAY)).toBeUndefined();
  });
});

it('合計では、差の分からない持ち分として数えない', () => {
  expect(isCash(cash.asset)).toBe(true);
  expect(assetTotal([{ value: 235_000, cost: undefined, isCostless: true }])).toMatchObject({
    ...{ value: 235_000, uncosted: 0, unvalued: 0 },
  });
});
