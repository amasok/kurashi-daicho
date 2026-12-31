// いま売ったときの税の目安を、いろいろな持ち分で確かめる (docs/assets.md の「いま売ったときの税金」)。中身もレートも架空のもの
import type { CalendarDate, Lot, Product } from '@torisetsu/domain/library';
import * as fc from 'fast-check';
import { expect, it } from 'vitest';
import { estimatesIn, listAssets } from '../src/contexts/library/application/assets.ts';
import { gainTaxIn } from '../src/contexts/library/application/gain-tax.ts';
import { missingBalances, missingLots } from '../src/contexts/library/application/missing.ts';
import type { Holder } from '../src/contexts/library/application/ports.ts';
import type { ProductEntry } from '../src/contexts/library/index.ts';

const day = (text: string) => text as CalendarDate;
const TODAY = day('2026-12-29');
const RATES = [
  { on: day('2026-06-01'), sen: 14_000 },
  { on: day('2026-12-28'), sen: 15_000 },
];

const entry = (name: string, part: Partial<Product>): ProductEntry => ({
  ...{ id: name, vaultId: 'mine', createdBy: null, version: 1, generation: 1, locked: null },
  ...{ waiting: null, unsentFiles: [], expired: [], deletedAt: null },
  product: {
    ...{ format: 1, kind: 'asset', name, warranties: [], documents: [], editedAt: 1 },
    ...part,
  },
});

const material = fc.record({
  type: fc.constantFrom(
    ...(['stock-jp', 'stock-foreign', 'etf', 'fund', 'bond', 'gold', 'crypto', 'other'] as const),
    ...(['cash', 'later'] as const),
  ),
  isDollars: fc.boolean(),
  isPriced: fc.boolean(),
  lots: fc.array(
    fc.record({
      holder: fc.constantFrom('はると', 'ハルト', 'みお', ' ', undefined),
      wrapper: fc.constantFrom('specific', 'general', 'nisa-growth', 'ideco', 'nisa-x', undefined),
      quantity: fc.integer({ min: 0, max: 999 }),
      cost: fc.option(fc.integer({ min: 0, max: 2000 }), { nil: undefined }),
      boughtOn: fc.constantFrom(day('2026-06-01'), day('2020-01-01'), undefined),
    }),
    { maxLength: 4 },
  ),
});

it('性質: どの組み合わせでも、組の差を足すと「取得額との差」になり、数えなかった分も合う', async () => {
  await fc.assert(
    fc.property(
      fc.array(material, { maxLength: 6 }),
      fc.constantFrom<readonly Holder[]>([], ['はると'], ['みお', null]),
      fc.boolean(),
      (given, chosen, hidden) => {
        const entries = given.map(({ type, isDollars, isPriced, lots }, at) => {
          const isUsd = isDollars && (type === 'stock-foreign' || type === 'etf');
          return entry(`銘柄${String(at)}`, {
            asset: { type, ...(isUsd && { currency: 'usd', typeChosen: true }) },
            lots: lots.map(({ holder, wrapper, cost, boughtOn, quantity }, index): Lot => ({
              ...{ id: String(at * 10 + index).padStart(12, '0'), quantity },
              ...(holder !== undefined && { holder }),
              ...(wrapper !== undefined && { wrapper }),
              ...(cost !== undefined && { cost }),
              ...(boughtOn && { boughtOn }),
              ...(type === 'gold' && { weight: 5 }),
            })),
            quotes: isPriced ? [{ on: TODAY, price: 1000, checkedAt: 1 }] : [],
            ...(type === 'cash' &&
              isPriced && { balances: [{ on: TODAY, amount: 1000, checkedAt: 1 }] }),
          });
        });
        const list = listAssets(entries, chosen, TODAY, hidden, RATES);
        const { rows, total } = list;
        // 並べた数も、合計が数えた数と同じ
        const missing = missingLots(rows, total);
        expect(missing.uncosted).toHaveLength(total.uncosted);
        expect(missing.unrated).toHaveLength(total.unrated);
        expect(missing.unvalued.length + missingBalances(list).empty.length).toBe(total.unvalued);
        expect(missing.estimated).toHaveLength(
          estimatesIn(
            rows.flatMap(({ estimated }) => estimated),
            total,
          ),
        );
        const result = gainTaxIn(rows);
        const gains = [
          ...[result?.taxed?.gain, result?.nisa, result?.ideco, result?.unknown],
          ...(result?.others ?? []).map(({ gain }) => gain),
        ];
        expect(gains.reduce<number>((all, gain) => all + (gain ?? 0), 0)).toBe(
          total.gain?.amount ?? 0,
        );
        if (!result) return;
        const all = rows
          .flatMap(({ figures }) => figures)
          .filter(({ isEmpty, isCostless }) => !isEmpty && !isCostless);
        expect(result.excluded).toHaveLength(
          all.filter(({ value, cost }) => value === undefined || cost === undefined).length,
        );
        const { taxed } = result;
        if (!taxed) return;
        expect(taxed.people.reduce((sum, { gain }) => sum + gain, 0)).toBe(taxed.gain);
        expect(taxed.net + taxed.tax).toBe(taxed.gain);
        // 損得を混ぜたときより、税が少なくなることはない (端数は人ごとに切り捨てる)
        expect(taxed.tax).toBeGreaterThanOrEqual(
          Math.floor(Math.max(0, taxed.gain) * 0.20315) - taxed.people.length,
        );
      },
    ),
  );
});
