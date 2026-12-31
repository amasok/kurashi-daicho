// ドルの口座を 2 台で直して、まとめる (docs/assets.md の「現金・預金」)。中身は架空のもの
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { changesToCheck } from './agent-before.ts';
import { editedByAgent } from './agent-mark.ts';
import { withAsset } from './asset-record.ts';
import { balancesOf, removeBalance, setBalance } from './balance.ts';
import { currencyOf, isDollar } from './currency.ts';
import { mergeProducts } from './merge.ts';
import type { Balance, Product } from './product.ts';
import { cash, date, without } from './test-support.ts';

const TODAY = date('2026-12-30');
const NOW = Date.UTC(2026, 11, 30, 3);
const DAYS = ['2026-12-26', '2026-12-27', '2026-12-28'] as const;
const EMPTY: Product = without(cash, 'balances');

type Step =
  | { readonly kind: 'currency'; readonly to: 'jpy' | 'usd' }
  | { readonly kind: 'set'; readonly day: number; readonly n: number; readonly byAgent: boolean }
  | { readonly kind: 'remove'; readonly day: number }
  | { readonly kind: 'clear' }
  | { readonly kind: 'holder'; readonly name: string };

const day = fc.nat({ max: 2 });
const step: fc.Arbitrary<Step> = fc.oneof(
  fc.record({ kind: fc.constant('currency' as const), to: fc.constantFrom('jpy', 'usd') }),
  fc.record({
    kind: fc.constant('set' as const),
    ...{ day, n: fc.nat({ max: 3 }), byAgent: fc.boolean() },
  }),
  fc.record({ kind: fc.constant('remove' as const), day }),
  fc.record({ kind: fc.constant('clear' as const) }),
  fc.record({ kind: fc.constant('holder' as const), name: fc.constantFrom('', 'はると', 'みお') }),
);

/** 円は 100 万以上の整数、ドルは 1,000 未満の端数にして、どちらの通貨で入れた数かを、額で見分ける */
const amountOf = (product: Product, n: number) =>
  isDollar(product.asset) ? n * 100 + 0.25 : 1_000_000 + n;
const isOf = (currency: string | undefined, amount: number) =>
  currency === 'usd' ? amount < 1000 : amount >= 1_000_000;

function apply(product: Product, each: Step, now: number): Product {
  if (each.kind === 'clear') {
    return (product.balances ?? []).reduce<Product>((left, { on }) => {
      const next = removeBalance(left, on, now);
      return typeof next === 'string' ? left : next;
    }, product);
  }
  if (each.kind === 'set') {
    const on = date(DAYS[each.day] ?? DAYS[0]);
    const next = setBalance(product, { on, amount: amountOf(product, each.n) }, now);
    if (typeof next === 'string') return product;
    if (!each.byAgent) return next;
    const asked = [`ask:balance:${on}`];
    return editedByAgent(...([product, next, '架空の係', now, undefined] as const), asked);
  }
  const next =
    each.kind === 'remove'
      ? removeBalance(product, date(DAYS[each.day] ?? DAYS[0]), now)
      : withAsset(
          product,
          each.kind === 'currency'
            ? { type: 'cash', currency: each.to, holder: product.asset?.holder ?? '' }
            : { type: 'cash', holder: each.name },
          now,
        );
  return typeof next === 'string' ? product : next;
}
const run = (from: Product, steps: readonly Step[], start: number) =>
  steps.reduce((product, each, index) => apply(product, each, start + index), from);

/** まとめた記録の残高が、通貨を取り違えていないか */
function check(merged: Product, sides: readonly Product[]) {
  const currency = currencyOf(merged.asset);
  const balances: readonly Balance[] = merged.balances ?? [];
  expect(balances.filter(({ amount }) => !isOf(currency, amount))).toEqual([]);
  expect(balancesOf(merged, TODAY)).toHaveLength(balances.length);
  // どの残高も、同じ通貨のどれかの記録にあったもの
  for (const balance of balances) {
    const from = sides.filter((side) => currencyOf(side.asset) === currency);
    expect(from.flatMap((side) => side.balances ?? [])).toContainEqual(balance);
  }
  // 「前」として出す額も、その通貨で読める
  for (const { key, before, asset } of changesToCheck(merged).changes) {
    if (!key.startsWith('balance:') || !before || !asset) continue;
    expect(isOf(currencyOf(asset), (before as Balance).amount)).toBe(true);
  }
}

const steps = fc.array(step, { maxLength: 6 });

describe('2 台の順番を入れ替えても、円の数とドルの数は混ざらない', () => {
  it('どちらを選んでも、残高は口座の通貨の額', async () => {
    await fc.assert(
      fc.property(
        ...([steps, steps, steps, fc.boolean(), fc.array(fc.boolean(), { minLength: 4 })] as const),
        (first, left, right, knowsBase, picks) => {
          const base = run(EMPTY, first, NOW);
          const mine = run(base, left, NOW + 100);
          const theirs = run(base, right, NOW + 200);
          const versions = { base: knowsBase ? base : null, mine, theirs };
          let merged = mergeProducts(versions);
          if (merged.status === 'conflicted') {
            const choices = Object.fromEntries(
              merged.conflicts.map(({ key }, index) => [
                key,
                picks[index % picks.length] ? ('mine' as const) : ('theirs' as const),
              ]),
            );
            merged = mergeProducts(versions, choices);
          }
          if (merged.status !== 'merged') throw new Error(merged.status);
          check(merged.product, [mine, theirs, base]);
        },
      ),
      { numRuns: 1500 },
    );
  });
});
