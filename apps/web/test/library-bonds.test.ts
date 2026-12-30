// 債券の入力・まとめ・利子・利率・書き出し (docs/assets.md の「債券」)。中身は架空のもの
import type { Asset, Bond, CalendarDate, Lot, Product } from '@torisetsu/domain/library';
import { describe, expect, it } from 'vitest';
import {
  type AssetFields,
  assetFields,
  assetMistake,
  bondTexts,
  holdingText,
  lotFields,
  lotMistake,
  pricedUnitText,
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
  highChoices,
  incomeName,
  incomeOf,
  listYields,
  totalOfRows,
} from '../src/contexts/library/application/dividends.ts';
import { createEntries } from '../src/contexts/library/application/entries.ts';
import { exportProducts } from '../src/contexts/library/application/export.ts';
import type { ProductEntry, VaultChoice } from '../src/contexts/library/index.ts';
import { bondRatePath, isForm, routeOf } from '../src/contexts/library/ui/navigation.ts';
import { exportedBy, personalOnly } from './support/library.ts';

const day = (text: string) => text as CalendarDate;
const TODAY = day('2026-12-29');
const NOW = Date.UTC(2026, 11, 29, 3);
const RETAIL: Bond = {
  ...{ rate: 1250, months: [3, 9], maturesOn: day('2036-03-15') },
  ...{ retail: true, floating: true },
};
const CORPORATE: Bond = { rate: 800, months: [1, 7], maturesOn: day('2027-01-20') };
const lot = (id: number, quantity: number, part: Partial<Lot> = {}): Lot => ({
  ...{ id: String(id).padStart(12, '0'), quantity },
  ...part,
});
const entry = (name: string, asset: Asset, part: Partial<Product> = {}): ProductEntry => ({
  ...{ id: name, vaultId: 'mine', createdBy: null, version: 1, generation: 1, locked: null },
  ...{ waiting: null, unsentFiles: [], expired: [], deletedAt: null },
  product: {
    ...{ format: 1, kind: 'asset', name, asset, warranties: [], documents: [], editedAt: 1 },
    ...part,
  },
});
const retail = entry(
  '個人向け国債',
  { type: 'bond', per: 100, bond: RETAIL },
  { lots: [lot(1, 1_000_000, { holder: 'はると', wrapper: 'specific' }), lot(2, 500_000)] },
);
const corporate = entry(
  'ほしぞら電鉄 社債',
  { type: 'bond', per: 100, region: '日本', bond: CORPORATE },
  {
    lots: [lot(3, 2_000_000, { holder: 'みお', cost: 99.5 })],
    quotes: [{ on: day('2026-12-20'), price: 98.5, checkedAt: NOW }],
  },
);
const stock = entry(
  'あおぞら自動車',
  { type: 'stock-jp' },
  { lots: [lot(4, 100)], dividends: [{ id: lot(5, 0).id, amount: 10, month: 6, checkedAt: 1 }] },
);
const vaults: VaultChoice[] = [];

describe('入力', () => {
  const FIELDS: AssetFields = {
    ...assetFields(undefined),
    ...{ type: 'bond', rate: '1.25', months: [9, 3], maturesOn: '2036-03-15' },
  };

  it('はじめは個人向け国債の変動金利で、30 日前と 7 日前に知らせる', () => {
    expect(toAsset(FIELDS, undefined)).toEqual({
      ...{ type: 'bond', code: undefined, region: undefined },
      bond: { ...RETAIL, months: [9, 3] },
    });
  });

  it('足りない欄へ戻す。利子がなければ、月は要らない', () => {
    const wrong = (part: Partial<AssetFields>) => assetMistake({ ...FIELDS, ...part }, undefined);
    expect(wrong({})).toBeNull();
    expect(wrong({ rate: '' })).toBe('rate');
    expect(wrong({ rate: '1.2345' })).toBe('rate');
    expect(wrong({ months: [] })).toBe('months');
    expect(wrong({ rate: '0', months: [] })).toBeNull();
    expect(wrong({ maturesOn: '' })).toBe('maturesOn');
    // ほかの種類では、債券の欄を見ない
    expect(wrong({ type: 'fund', rate: '', maturesOn: '' })).toBeNull();
  });

  it('開いてそのまま保存しても、変わらない。知らせる日を空にすると、知らせない', () => {
    const asset: Asset = { type: 'bond', per: 100, bond: { ...CORPORATE, notice: [90] } };
    const fields = assetFields(asset);
    expect(toAsset(fields, asset).bond).toEqual({ ...CORPORATE, notice: [90] });
    expect(toAsset({ ...fields, notice: [] }, asset).bond).toMatchObject({ notice: [] });
    expect(toAsset({ ...fields, notice: [7, 30] }, asset).bond).not.toHaveProperty('notice');
  });

  it('額面と、決まりを文にする', () => {
    const { asset } = retail.product;
    expect(holdingText(asset, { quantity: 1_000_000 })).toBe('額面 1,000,000円');
    expect(pricedUnitText(asset)).toBe('額面 100 円');
    expect(bondTexts(asset, (on) => on)).toEqual([
      ...['個人向け国債', '年 1.25%（変動金利）', '利子の入る月 3・9月'],
      ...['満期 2036-03-15', '満期の 30・7 日前に知らせる'],
    ]);
  });

  it.each([
    ['1.4', 1400],
    ['0', 0],
    ['', undefined],
    ['101', undefined],
  ])('利率 %s', (text, rate) => {
    expect(toBondRate(text)).toBe(rate);
  });
});

it('NISA を選んでから債券に替えたら、区分の欄へ戻す。前から入っているものは残せる', () => {
  const fields = { ...lotFields(), quantity: '1000000', wrapper: 'nisa-growth' };
  expect(lotMistake(fields, { type: 'stock-jp' }, TODAY)).toBeNull();
  expect(lotMistake(fields, { type: 'bond' }, TODAY)).toBe('wrapper');
  expect(lotMistake({ ...fields, wrapper: 'specific' }, { type: 'bond' }, TODAY)).toBeNull();
  const before = lot(1, 1_000_000, { wrapper: 'nisa-growth' });
  expect(lotMistake(fields, { type: 'bond' }, TODAY, before)).toBeNull();
});

describe('まとめ', () => {
  const list = listAssets([retail, corporate], [], TODAY, false, []);
  const names = (way: AssetWay) =>
    Object.fromEntries(groupAssets(list, way, [], false).map(({ name, value }) => [name, value]));

  it('個人向け国債は額面、社債は値段で評価する。値段の古さに、個人向け国債を入れない', () => {
    expect(list.total).toMatchObject({ value: 1_500_000 + 1_970_000, cost: 3_490_000 });
    expect(list.oldest).toBe('2026-12-20');
    expect([retail, corporate, stock].map(({ product }) => faceOf(product))).toEqual([
      ...[1_500_000, 2_000_000, undefined],
    ]);
  });

  it('内訳に、債券として出る', () => {
    expect(names('type')).toEqual({ 債券: 3_470_000 });
    expect(names('nisa')).toEqual({ 'NISA でない口座': 3_470_000 });
    expect(names('region')).toEqual({ 日本: 3_470_000 });
    expect(names('sector')).toEqual({ 債券: 3_470_000 });
  });

  it('個人向け国債は利率だけ、値段のない社債は値段だけを頼む', () => {
    const unpriced = entry('あおぞら債券', corporate.product.asset as Asset, { lots: [lot(6, 1)] });
    const state = { entries: [retail, unpriced], vaults };
    expect(staleAssets(state, TODAY, NOW).map((each) => each.entry.id)).toEqual(['あおぞら債券']);
    expect(staleRates(state, TODAY, NOW).map(({ id }) => id)).toEqual(['個人向け国債']);
    // 満期が来れば、値段も頼まない
    expect(staleAssets(state, CORPORATE.maturesOn, NOW)).toEqual([]);
  });
});

describe('利子', () => {
  const rows = dividendRows(listAssets([retail, corporate, stock], [], TODAY, false, []));

  it('満期の月までの利子を、月ごとに出す', () => {
    expect(
      comingMonths(rows, TODAY, false).map(({ month, payments }) => [
        month.slice(0, 7),
        payments.map(({ entry }) => entry.id),
      ]),
    ).toEqual([
      ['2027-01', ['ほしぞら電鉄 社債']],
      ['2027-03', expect.arrayContaining(['個人向け国債'])],
      ['2027-06', ['あおぞら自動車']],
      ['2027-09', expect.arrayContaining(['個人向け国債'])],
    ]);
    // 1.25 % の 1,500,000 円と、0.8 % の 2,000,000 円の残り 1 回と、株の配当
    expect(totalOfRows(rows).gross).toBe(18_750 + 8000 + 1000);
  });

  it('選んだ人の分だけになり、利回りは利率どおりの 1 年分で出す', () => {
    const mine = dividendRows(listAssets([retail, corporate], ['みお'], TODAY, false, []));
    const { total } = listYields(mine, 'all');
    expect(total).toMatchObject({ gross: 8000, yearly: 16_000 });
    expect(total.onCost).toBeCloseTo(16_000 / 1_990_000, 12);
  });

  it('呼び方は、債券があるときだけ変わる。高配当の印は、債券に付けない', () => {
    expect(incomeName([stock.product])).toBe('配当');
    expect(incomeName([stock.product, retail.product])).toBe('配当・利子');
    expect([stock, retail].map(({ product }) => incomeOf(product))).toEqual(['配当', '利子']);
    const found = highChoices(
      { entries: [retail, stock], vaults, countsBenefits: true },
      TODAY,
      [],
    );
    expect(found.map((each) => each.entry.id)).toEqual(['あおぞら自動車']);
  });
});

describe('利率を確かめる', () => {
  const PRODUCT = retail.product as Product;
  function device(start: Product) {
    const held = { product: start };
    const entries = createEntries({
      amend: (_id, decide) => {
        const decided = decide(held.product);
        if (typeof decided === 'string') return Promise.resolve(decided);
        held.product = decided;
        return Promise.resolve(null);
      },
      now: () => NOW,
    });
    return { held, entries };
  }

  it('利率と確かめた時刻が変わり、入った利子の記録は変わらない', async () => {
    const dividendLog = [{ id: lot(7, 0).id, on: day('2026-09-15'), amount: 0.625 }];
    const { held, entries } = device({ ...PRODUCT, dividendLog });
    expect(await entries.setBondRate('p', 1250, 1400)).toBeNull();
    expect(held.product.asset).toMatchObject({ bond: { rate: 1400 }, rateCheckedAt: NOW });
    expect(held.product.dividendLog).toEqual(dividendLog);
    expect(staleRates({ entries: [{ ...retail, ...held }], vaults }, TODAY, NOW)).toEqual([]);
  });

  it('見ている間に変わっていれば、書かない', async () => {
    const { held, entries } = device(PRODUCT);
    expect(await entries.setBondRate('p', 1000, 1400)).toBe('changed');
    expect(held.product).toBe(PRODUCT);
  });

  it('道から画面が決まる', () => {
    const id = '00000000-0000-4000-8000-000000000001';
    const route = routeOf(bondRatePath(id));
    expect(route).toEqual({ screen: 'rate', id });
    expect(isForm(bondRatePath(id))).toBe(true);
  });
});

it('CSV に、利率と満期が入る', async () => {
  const { csv } = await exportedBy(
    exportProducts(personalOnly([{ id: 'r1', product: retail.product }]), 0, () =>
      Promise.reject(new Error('書類はない')),
    ),
  );
  expect(csv).toContain('年 1.25%（変動金利）');
  expect(csv).toContain('満期 2036-03-15');
  expect(csv).toContain('額面 1,000,000円');
});
