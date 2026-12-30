// 債券の入力とまとめを、壊しにいく (docs/assets.md の「債券」)。中身は架空のもの
import type { Asset, Bond, CalendarDate, Lot, Product } from '@torisetsu/domain/library';
import { describe, expect, it } from 'vitest';
import {
  type AssetFields,
  assetFields,
  assetMistake,
  bondTexts,
  toAsset,
  toBondRate,
} from '../src/contexts/library/application/asset-input.ts';
import {
  type AssetWay,
  faceOf,
  groupAssets,
  listAssets,
  staleAssets,
  staleRates,
} from '../src/contexts/library/application/assets.ts';
import {
  comingMonths,
  dividendRows,
  listYields,
  totalOfRows,
} from '../src/contexts/library/application/dividends.ts';
import type { ProductEntry } from '../src/contexts/library/index.ts';

const day = (text: string) => text as CalendarDate;
const TODAY = day('2026-12-31');
const NOW = Date.UTC(2026, 11, 31, 3);
const RETAIL: Bond = {
  ...{ rate: 1250, months: [6, 12], maturesOn: day('2036-12-15') },
  ...{ retail: true, floating: true },
};
const lot = (id: number, quantity: number, part: Partial<Lot> = {}): Lot => ({
  ...{ id: String(id).padStart(12, '0'), quantity },
  ...part,
});
const entry = (
  name: string,
  bond: object | undefined,
  part: Partial<Product> = {},
): ProductEntry => ({
  ...{ id: name, vaultId: 'mine', createdBy: null, version: 1, generation: 1, locked: null },
  ...{ waiting: null, unsentFiles: [], expired: [], deletedAt: null },
  product: {
    ...{ format: 1, kind: 'asset', name, warranties: [], documents: [], editedAt: 1 },
    asset: { type: 'bond', per: 100, ...(bond && { bond: bond as Bond }) },
    lots: [lot(1, 1_000_000)],
    ...part,
  },
});
const vaults: never[] = [];
const WAYS: readonly AssetWay[] = ['type', 'holder', 'account', 'nisa', 'region', 'sector'];

describe('壊れた値のある債券', () => {
  const broken = [
    entry('債券のことなし', undefined),
    entry('大きすぎる利率', { ...RETAIL, rate: 1e308 }),
    entry('範囲を外れた月', { ...RETAIL, months: [0, 13, 1.5] }),
    entry('範囲を外れた数', RETAIL, { lots: [lot(2, -5), lot(3, 1e300)] }),
    entry('知らない区分', RETAIL, { lots: [lot(4, 100, { wrapper: 'later' })] }),
  ];

  it('まとめ・内訳・利子・利回り・更新の一覧が落ちない', () => {
    const list = listAssets(broken, [], TODAY, false, []);
    for (const way of WAYS) expect(() => groupAssets(list, way, [], false)).not.toThrow();
    const rows = dividendRows(list);
    expect(() => [comingMonths(rows, TODAY, false), listYields(rows, 'all')]).not.toThrow();
    expect(() => [
      staleAssets({ entries: broken, vaults }, TODAY, NOW),
      staleRates({ entries: broken, vaults }, TODAY, NOW),
    ]).not.toThrow();
    for (const { product } of broken) {
      expect(() => [faceOf(product), bondTexts(product.asset, (on) => on)]).not.toThrow();
    }
    // 利子が出るのは、決まりに合う利率と月と数のある 100 円の持ち分だけ (0.625 円を 2 回、それぞれ丸める)
    expect(totalOfRows(rows).gross).toBe(2);
  });

  it('利率を直さずに保存すれば、範囲を外れた利率は残り、直すなら決まりに合わせる', () => {
    const asset: Asset = { type: 'bond', per: 100, bond: { ...RETAIL, rate: 200_000 } };
    const fields = assetFields(asset);
    expect(assetMistake(fields, asset)).toBeNull();
    expect(toAsset(fields, asset).bond?.rate).toBe(200_000);
    expect(assetMistake({ ...fields, rate: '200.001' }, asset)).toBe('rate');
  });
});

describe('入力の利率と満期', () => {
  const fields: AssetFields = {
    ...assetFields(undefined),
    ...{ type: 'bond', rate: '1', months: [6], maturesOn: '2036-12-15' },
  };

  it.each([
    '-1',
    '+1',
    '1e2',
    '0x10',
    '1,5',
    '1.',
    '.5',
    '100.001',
    '1000',
    '1.2345',
    'NaN',
    '1 %%',
    '  ',
  ])('利率「%s」は読まない', (rate) => {
    expect(assetMistake({ ...fields, rate }, undefined)).toBe('rate');
    expect(toBondRate(rate)).toBeUndefined();
  });

  it.each([
    ['１．２５％', 1250],
    ['100', 100_000],
    ['0.001', 1],
    ['4.015', 4015],
  ])('利率「%s」は %i', (rate, expected) => {
    expect(toBondRate(rate)).toBe(expected);
  });

  it.each(['2027-02-29', '2036-13-01', '2036/12/15', 'いつか'])('満期「%s」は読まない', (on) => {
    expect(assetMistake({ ...fields, maturesOn: on }, undefined)).toBe('maturesOn');
  });
});

describe('値段の記録が残った個人向け国債', () => {
  const quoted = entry('個人向け国債', RETAIL, {
    quotes: [{ on: day('2020-01-01'), price: 55, checkedAt: 1 }],
  });

  it('額面で評価し、値段の古さに入れず、値段を頼まない', () => {
    const list = listAssets([quoted], [], TODAY, false, []);
    expect(list.total.value).toBe(1_000_000);
    expect(list.oldest).toBeUndefined();
    expect(staleAssets({ entries: [quoted], vaults }, TODAY, NOW)).toEqual([]);
  });
});

describe('利率を確かめる一覧', () => {
  it('手放した・消した・満期の月の債券は出さない', () => {
    const entries = [
      entry('手放した', RETAIL, { disposedOn: TODAY }),
      entry('消した', RETAIL, { deletedAt: NOW }),
      entry('満期の月', { ...RETAIL, maturesOn: day('2026-12-31') }),
      entry('持ち分なし', RETAIL, { lots: [] }),
      entry('残る', RETAIL),
    ];
    expect(staleRates({ entries, vaults }, TODAY, NOW).map(({ id }) => id)).toEqual(['残る']);
  });
});
