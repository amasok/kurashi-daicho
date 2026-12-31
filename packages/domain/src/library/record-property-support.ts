// 性質で確かめるテスト (`*-property.test.ts`) だけが使う道具。値は架空のもの
import * as fc from 'fast-check';
import { parseProduct, type Product } from './product.ts';
import * as samples from './test-support.ts';

type Json = null | boolean | number | string | Json[] | { [name: string]: Json };

const copyOf = (value: unknown): Json => JSON.parse(JSON.stringify(value)) as Json;

const other: Product = {
  ...samples.gold,
  name: 'ほしぞらコイン',
  asset: { type: 'crypto', code: 'HZC' },
  lots: [{ id: samples.careIdOf(1), quantity: 12_345, cost: 100 }],
};
const loan: Product = {
  ...samples.product,
  kind: 'contract',
  payments: [
    {
      ...{ id: samples.id(51), name: '架空のローン' },
      loan: { balance: 1_000_000, on: samples.date('2026-01-10'), rate: 1300 },
    },
  ],
  history: [
    {
      ...{ id: samples.id(61), on: samples.date('2026-02-10'), paymentId: samples.id(51) },
      ...{ amount: 30_000, every: 1 },
    },
  ],
};
const todo: Product = {
  ...{ format: 1, kind: 'todo', name: '架空のやること', warranties: [], documents: [] },
  schedule: { repeat: 'weekly', time: '08:00', weekdays: [1, 4], from: 1000, again: 10, to: 'all' },
  editedAt: 1000,
};
const splitting: Product = {
  ...samples.stock,
  stockSplits: [
    { id: samples.careIdOf(70), on: samples.date('2026-04-01'), from: 1, to: 3 },
    { id: samples.careIdOf(71), on: samples.date('2027-04-01'), from: 2, to: 1 },
  ],
  dividends: samples.everything.dividends ?? [],
  dividendLog: samples.everything.dividendLog ?? [],
  benefits: samples.everything.benefits ?? [],
  trades: [
    {
      ...{ id: samples.careIdOf(61), lotId: samples.careIdOf(1), on: samples.date('2026-02-01') },
      ...{ kind: 'buy', quantity: 100, price: 2100 },
    },
    {
      ...{ id: samples.careIdOf(62), lotId: samples.careIdOf(1), on: samples.date('2026-05-01') },
      ...{ kind: 'sell', quantity: 50, price: 900 },
    },
  ],
};

/** 種類ごとの、ふつうの記録 */
export const SAMPLES: readonly Product[] = [
  samples.everything,
  { ...samples.everything, kind: 'asset' },
  ...[samples.stock, samples.dollar, samples.bond, samples.gold, samples.fund, samples.supply],
  ...[splitting, other, loan, todo, samples.cash, samples.mmf],
];

/** 読む所が迷いやすい値。記録として読めないものは、入れても使われない */
const VALUES: readonly Json[] = [
  ...[0, 1, -1, 0.5, 1.5, 2, 7, 12, 13, 31, 100, 1000, 0.0001, 0.00005, 1e-7, 5e-324],
  ...[999_999_999, 1e10, 2 ** 53, 1e21, 1e300, -1e300, 8.64e15],
  ...['1900-01-01', '1999-12-31', '2024-02-29', '2026-12-30', '2026-12-31', '2999-12-31'],
  ...['1900-01', '2024-02', '2026-12', '2999-12', '02-29', '12-31', '00-00', '23:59', '99:99'],
  ...[
    'stock-jp',
    'stock-foreign',
    'etf',
    'fund',
    'gold',
    'bond',
    'crypto',
    'other',
    'foreign',
    'cash',
    'mmf',
  ],
  ...['asset', 'car', 'home', 'contract', 'person', 'supply', 'todo', 'usd', 'jpy', 'eur'],
  ...['buy', 'sell', 'adjust', 'auto', 'renew', 'end', 'week', 'month', 'day', 'year'],
  ...['once', 'daily', 'weekly', 'monthly', 'amount', 'percent', 'thing', 'stock-split', 'split'],
  ...['0', '1', '9'.repeat(40), '__proto__', 'constructor', 'toString', '?', '\u{1F6B2}'],
  ...[true, false, [], [0], [1, 6, 12], [-1, 1e300], {}],
];

interface Place {
  readonly parent: Json[] | { [name: string]: Json };
  readonly name: string;
}
function placesIn(value: Json, found: Place[] = []): Place[] {
  if (typeof value !== 'object' || value === null) return found;
  for (const name of Object.keys(value)) {
    found.push({ parent: value, name });
    placesIn((value as Record<string, Json>)[name] ?? null, found);
  }
  return found;
}

export interface Change {
  readonly at: number;
  readonly how: 'set' | 'drop' | 'copy';
  readonly value: Json;
}
const change: fc.Arbitrary<Change> = fc.record({
  at: fc.nat({ max: 1000 }),
  how: fc.constantFrom('set', 'set', 'set', 'drop', 'copy'),
  value: fc.oneof(
    { weight: 4, arbitrary: fc.constantFrom(...VALUES) },
    { weight: 1, arbitrary: fc.double({ noNaN: true, noDefaultInfinity: true }) },
  ),
});

const isEditable = (value: Json) => parseProduct(JSON.stringify(value)).status === 'editable';

/** 直しを順に当てる。当てると読めない記録になるものは、当てない */
export function changed(product: Product, changes: readonly Change[]): Product {
  let current = copyOf(product);
  for (const { at, how, value } of changes) {
    const next = copyOf(current);
    const places = placesIn(next);
    const place = places[at % places.length];
    if (!place) continue;
    const parent = place.parent as Record<string, Json>;
    const old = parent[place.name] ?? null;
    if (how === 'set') parent[place.name] = copyOf(value);
    else if (!Array.isArray(place.parent)) Reflect.deleteProperty(parent, place.name);
    else if (how === 'drop') place.parent.splice(Number(place.name), 1);
    else if (typeof old === 'object' && old !== null && !Array.isArray(old)) {
      place.parent.push({ ...old, id: samples.careIdOf(900 + places.length) });
    }
    if (isEditable(next)) current = next;
  }
  return current as unknown as Product;
}

/** 共有の相手が書ける、形は合っているが、値のおかしな記録 */
export const craftedRecord = (maxChanges = 6): fc.Arbitrary<Product> =>
  fc
    .tuple(fc.constantFrom(...SAMPLES), fc.array(change, { maxLength: maxChanges }))
    .map(([product, changes]) => changed(product, changes));

/** 同じ記録から、2 台で別々に直したもの */
export const craftedVersions = (maxChanges = 4) =>
  fc
    .tuple(
      fc.constantFrom(...SAMPLES),
      ...([0, 1, 2] as const).map(() => fc.array(change, { maxLength: maxChanges })),
    )
    .map(([sample, before = [], left = [], right = []]) => {
      const base = changed(sample, before);
      return { base, mine: changed(base, left), theirs: changed(base, right) };
    });
