// いま全部売ったときの利益と税の目安 (docs/assets.md の「いま売ったときの税金」)。中身もレートも架空のもの
import type { CalendarDate, Lot, Product } from '@torisetsu/domain/library';
import type { UsdRate } from '@torisetsu/domain/rates';
import { describe, expect, it } from 'vitest';
import { listAssets } from '../src/contexts/library/application/assets.ts';
import { gainTaxIn } from '../src/contexts/library/application/gain-tax.ts';
import type { Holder } from '../src/contexts/library/application/ports.ts';
import type { ProductEntry } from '../src/contexts/library/index.ts';

const day = (text: string) => text as CalendarDate;
const TODAY = day('2026-12-29');
const RATES: readonly UsdRate[] = [
  { on: day('2026-06-01'), sen: 14_000 },
  { on: day('2026-12-28'), sen: 15_000 },
];

let count = 0;
type Part = Omit<Partial<Lot>, 'holder' | 'wrapper'> & {
  readonly holder?: string | undefined;
  readonly wrapper?: string | undefined;
};
const lot = (quantity: number, cost: number | undefined, { holder, wrapper, ...part }: Part = {}) =>
  ({
    ...{ id: String((count += 1)).padStart(12, '0'), quantity, ...part },
    ...(cost !== undefined && { cost }),
    ...(holder !== undefined && { holder }),
    ...(wrapper !== undefined && { wrapper }),
  }) satisfies Lot;
/** 値段は 1,000 円 (ドル建てなら 1,000 ドル) */
const entry = (
  name: string,
  asset: NonNullable<Product['asset']>,
  lots: readonly Lot[],
  part: Partial<Product> = {},
): ProductEntry => ({
  ...{ id: name, vaultId: 'mine', createdBy: null, version: 1, generation: 1, locked: null },
  ...{ waiting: null, unsentFiles: [], expired: [], deletedAt: null },
  product: {
    ...{ format: 1, kind: 'asset', name, asset, lots, warranties: [], documents: [], editedAt: 1 },
    quotes: [{ on: TODAY, price: 1000, checkedAt: 1 }],
    ...part,
  },
});
const list = (entries: readonly ProductEntry[], chosen: readonly Holder[] = [], hidden = false) =>
  listAssets(entries, chosen, TODAY, hidden, RATES);
const found = (entries: readonly ProductEntry[], chosen?: readonly Holder[]) =>
  gainTaxIn(list(entries, chosen).rows);
const names = (lots: readonly { readonly entry: ProductEntry; readonly lot: { id: string } }[]) =>
  lots.map((each) => each.entry.id);

describe('いま売ったときの税金', () => {
  const STOCK = entry('ほしぞら自動車', { type: 'stock-jp' }, [
    lot(300, 500, { holder: 'はると', wrapper: 'specific' }),
    lot(100, 1500, { holder: 'みお', wrapper: 'general' }),
    lot(100, 400, { holder: 'みお', wrapper: 'nisa-growth' }),
  ]);
  const GOLD_ETF = entry('金の ETF', { type: 'etf' }, [lot(10, 900, { holder: 'ハルト' })]);
  const GOLD = entry('金地金', { type: 'gold' }, [lot(1, 700, { weight: 10 })]);

  it('夫婦の損得を混ぜずに、人ごとに税を計算する', () => {
    expect(found([STOCK, GOLD_ETF, GOLD])).toMatchObject({
      taxed: {
        // 得は 151,000 円、損は 50,000 円。混ぜると 20,518 円になる
        ...{ gain: 101_000, tax: 30_675, net: 70_325, isOffset: true },
        people: [
          { gain: 151_000, tax: 30_675 },
          { holder: 'みお', gain: -50_000, tax: 0 },
        ],
      },
      nisa: 60_000,
      ideco: undefined,
      others: [{ name: '金', gain: 3000 }],
      unknown: undefined,
      excluded: [],
    });
    expect(names(found([STOCK, GOLD_ETF])?.taxed?.unwrapped ?? [])).toEqual(['金の ETF']);
  });

  it('選んだ人の分だけにする。損も得も 1 人なら、内訳は要らない', () => {
    expect(found([STOCK], ['みお'])?.taxed).toMatchObject({
      ...{ gain: -50_000, tax: 0, net: -50_000, isOffset: false },
    });
  });

  it('持ち分のない組は出さず、どの組もなければ何も出さない', () => {
    expect(found([GOLD])).toMatchObject({ taxed: undefined, nisa: undefined, ideco: undefined });
    expect(found([])).toBeUndefined();
    expect(found([entry('買値なし', { type: 'etf' }, [lot(1, undefined)])])).toBeUndefined();
  });

  it('買値か値段のない持ち分は、どの組にも入れずに返す', () => {
    const uncosted = entry('買値なし', { type: 'etf' }, [lot(1, undefined)]);
    const unpriced = entry('値段なし', { type: 'etf' }, [lot(1, 1)], { quotes: [] });
    const result = found([GOLD_ETF, uncosted, unpriced]);
    expect(result?.taxed?.gain).toBe(1000);
    expect(names(result?.excluded ?? []).sort()).toEqual(['値段なし', '買値なし'].sort());
  });

  it('個人向け国債は、額面のままで差が出ない', () => {
    const bond = entry(
      '個人向け国債',
      {
        type: 'bond',
        bond: { rate: 500, months: [6], maturesOn: day('2030-06-15'), retail: true },
      },
      [lot(100_000, undefined, { wrapper: 'specific' })],
      { quotes: [] },
    );
    expect(found([bond])?.taxed).toMatchObject({ gain: 0, tax: 0 });
  });

  it('知らない種類と区分は、20.315% に入れない。差がなければ出さない', () => {
    const later = (cost: number) => entry('これからの種類', { type: 'later' }, [lot(10, cost)]);
    const account = entry('知らない区分', { type: 'etf' }, [lot(10, 900, { wrapper: 'nisa-x' })]);
    expect(found([later(900), account])).toMatchObject({ taxed: undefined, unknown: 2000 });
    expect(found([later(1000)])).toBeUndefined();
  });

  it('ドル建ては、買った日のレートで円にし、分からなければ、いまのレートの目安だと伝える', () => {
    const dollars = (part: Part) =>
      entry('海の向こうの株', { type: 'stock-foreign', typeChosen: true, currency: 'usd' }, [
        lot(1, 900, part),
      ]);
    // 1,000 × 150 − 900 × 140
    expect(found([dollars({ boughtOn: day('2026-06-01') })])).toMatchObject({
      ...{ taxed: { gain: 24_000 }, isEstimated: false },
    });
    expect(found([dollars({})])).toMatchObject({ taxed: { gain: 15_000 }, isEstimated: true });
  });
});
