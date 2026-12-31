// ドルの口座の残高 (docs/assets.md の「現金・預金」)。中身は架空のもの
import { describe, expect, it } from 'vitest';
import { changesToCheck } from './agent-before.ts';
import { editedByAgent } from './agent-mark.ts';
import { canChangeCurrency, withAsset } from './asset-record.ts';
import { assetTotal, dollarTotal, isCash, type LotFigures } from './asset.ts';
import { balanceChange, isBalance, latestBalance, removeBalance, setBalance } from './balance.ts';
import { currencyOf, FOREIGN_TYPES, isKnownFormat } from './currency.ts';
import { mergeProducts } from './merge.ts';
import { MAX_BALANCE, type NewerProduct, parseProduct, type Product } from './product.ts';
import { cash, date, without } from './test-support.ts';

const TODAY = date('2026-12-30');
const NOW = Date.UTC(2026, 11, 30, 3);
const made = (result: Product | string): Product => {
  if (typeof result === 'string') throw new Error(result);
  return result;
};
const set = (product: Product, on: string, amount: number, now = NOW) =>
  made(setBalance(product, { on: date(on), amount }, now));

const EMPTY: Product = without(cash, 'balances');
const toDollars = (product: Product) =>
  made(withAsset(product, { type: 'cash', holder: 'はると', currency: 'usd' }, NOW));
const DOLLARS = toDollars(EMPTY);

describe('ドルの残高', () => {
  it('セントまで入れられ、差に小数の計算のずれが出ない', () => {
    const product = set(set(DOLLARS, '2026-12-28', 100.1), '2026-12-29', 150.25);
    expect(latestBalance(product, TODAY)?.amount).toBe(150.25);
    expect(balanceChange(product, TODAY)?.amount).toBe(50.15);
    expect(latestBalance(set(product, '2026-12-30', 0), TODAY)?.amount).toBe(0);
  });

  it.each([-1, -0.01, 0.001, 1.005, MAX_BALANCE + 0.01, NaN, Infinity])(
    '%s は入れない',
    (amount) => {
      expect(setBalance(DOLLARS, { on: TODAY, amount }, NOW)).toBe('invalid');
    },
  );

  it('円の口座には、小数を入れない。知らない通貨なら、どの額も残高とみなさない', () => {
    expect(setBalance(cash, { on: TODAY, amount: 1.5 }, NOW)).toBe('invalid');
    expect(isBalance(1, undefined)).toBe(false);
  });
});

describe('口座の通貨', () => {
  it('残高がなければ替えられ、1 つでもあれば替えられない。同じ通貨のまま、持ち主は直せる', () => {
    expect(DOLLARS.asset).toEqual({ type: 'cash', holder: 'はると', currency: 'usd' });
    const back = made(withAsset(DOLLARS, { type: 'cash', currency: 'jpy' }, NOW));
    expect(back.asset).toEqual({ type: 'cash' });
    const held = set(DOLLARS, '2026-12-28', 0);
    expect(canChangeCurrency(held, 'jpy')).toBe(false);
    expect(withAsset(held, { type: 'cash', currency: 'jpy' }, NOW)).toBe('invalid');
    // 通貨を渡さなければ、いまのまま
    expect(made(withAsset(held, { type: 'cash', holder: 'みお' }, NOW)).asset).toEqual({
      ...{ type: 'cash', holder: 'みお', currency: 'usd' },
    });
    expect(canChangeCurrency(removeBalance(held, date('2026-12-28'), NOW), 'jpy')).toBe(true);
  });
});

/** v0.8.0 の `currencyOf` と `isKnownFormat`。公開済みの版が、ドルの残高を円と読まないことを確かめる。直さない */
function wasKnownFormat({ asset, history = [], format }: Product | NewerProduct): boolean {
  const takesCurrency = FOREIGN_TYPES.some((each) => each === asset?.type);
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
  it('ドルの口座も 5 のままで、v0.8.0 は、残高がなくても、直せる記録として読まない', () => {
    for (const product of [DOLLARS, set(DOLLARS, '2026-12-28', 1250)]) {
      expect(product.format).toBe(5);
      expect(parseProduct(JSON.stringify(product)).status).toBe('editable');
      expect(wasKnownFormat(product)).toBe(false);
    }
    expect(wasKnownFormat(cash)).toBe(true);
    expect(wasKnownFormat(made(withAsset(DOLLARS, { type: 'cash', currency: 'jpy' }, NOW)))).toBe(
      true,
    );
  });

  it('知らない通貨と、2 の口座は、この版でも直さない', () => {
    const asset = { type: 'cash', currency: 'eur' } as unknown as NonNullable<Product['asset']>;
    expect(currencyOf(asset)).toBeUndefined();
    expect(isKnownFormat({ ...DOLLARS, asset })).toBe(false);
    expect(latestBalance({ ...cash, asset }, TODAY)).toBeUndefined();
    expect(isKnownFormat({ ...DOLLARS, format: 2 })).toBe(false);
  });
});

describe('2 台の重なり', () => {
  const yen = set(EMPTY, '2026-12-29', 1000);
  const dollars = set(DOLLARS, '2026-12-28', 12.5);

  it('片方がドルに替え、もう片方が円の残高を入れたら、混ぜずに選んでもらう', () => {
    for (const [mine, theirs] of [
      [yen, dollars],
      [dollars, yen],
    ] as const) {
      const merged = mergeProducts({ base: EMPTY, mine, theirs });
      if (merged.status !== 'conflicted') throw new Error(merged.status);
      expect(merged.conflicts.map(({ item }) => item)).toEqual(['asset']);
      for (const side of ['mine', 'theirs'] as const) {
        const chosen = mergeProducts({ base: EMPTY, mine, theirs }, { asset: side });
        if (chosen.status !== 'merged') throw new Error(chosen.status);
        const kept = side === 'mine' ? mine : theirs;
        expect(chosen.product.asset?.currency).toBe(kept.asset?.currency);
        expect(chosen.product.balances).toEqual(kept.balances);
      }
    }
  });

  it('残高を入れていなければ、聞かずに、替えたほうの通貨になる', () => {
    const mine = { ...EMPTY, note: '架空のメモ' };
    const merged = mergeProducts({ base: EMPTY, mine, theirs: dollars });
    if (merged.status !== 'merged') throw new Error(merged.status);
    expect(merged.product).toMatchObject({
      ...{ note: '架空のメモ', asset: { currency: 'usd' }, balances: dollars.balances },
    });
  });
});

it('エージェントが書き換えた残高の前の内容を、ドルとして読める', () => {
  const before = set(DOLLARS, '2026-12-28', 12.5);
  const marked = editedByAgent(
    ...([before, set(before, '2026-12-28', 99.99), '架空', NOW, undefined] as const),
    ['ask:balance:2026-12-28'],
  );
  expect(changesToCheck(marked).changes).toMatchObject([
    { status: 'changed', before: { amount: 12.5 }, now: { amount: 99.99 }, asset: DOLLARS.asset },
  ]);
});

it('円にできないドルの口座は、合計に入れず、数だけを数える。取得額の分からないものとは数えない', () => {
  const figure: LotFigures = {
    ...{ value: undefined, cost: undefined, isCostless: true },
    dollars: { value: 1250, cost: undefined, costNow: undefined },
  };
  expect(assetTotal([figure])).toMatchObject({ value: undefined, unvalued: 1, uncosted: 0 });
  expect(assetTotal([figure]).unrated).toBe(0);
  expect(dollarTotal([figure])).toMatchObject({ value: 1250, unvalued: 0, uncosted: 0 });
});
