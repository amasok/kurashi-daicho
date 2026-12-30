// 暗号資産の入力・まとめ・書き出し (docs/assets.md の「暗号資産」)。中身は架空のもの
import {
  type Asset,
  type CalendarDate,
  type Lot,
  type Product,
  withAsset,
} from '@torisetsu/domain/library';
import { describe, expect, it } from 'vitest';
import {
  assetFields,
  enteredAsset,
  holdingText,
  type LotFields,
  lotFields,
  lotMistake,
  pricedUnitText,
  quoteFields,
  toAsset,
  toLot,
  toQuote,
  unitOf,
} from '../src/contexts/library/application/asset-input.ts';
import {
  type AssetWay,
  groupAssets,
  heldText,
  listAssets,
} from '../src/contexts/library/application/assets.ts';
import { parseDecimal } from '../src/contexts/library/application/price.ts';
import { toInput } from '../src/contexts/library/application/product-input.ts';
import { filterChoice, keeperOf } from '../src/contexts/library/application/asset-filter.ts';
import { toTrade, tradeFields } from '../src/contexts/library/application/trade-input.ts';
import { createEditor } from '../src/contexts/library/application/editor.ts';
import { exportProducts } from '../src/contexts/library/application/export.ts';
import type { ProductEntry } from '../src/contexts/library/index.ts';
import { priceText } from '../src/contexts/library/ui/messages.ts';
import { exportedBy, personalOnly } from './support/library.ts';

const day = (text: string) => text as CalendarDate;
const TODAY = day('2026-12-29');
const FINE: Asset = { type: 'crypto', per: 10_000, code: 'KKK' };
const CHEAP: Asset = { type: 'crypto', per: 1_000_000, code: 'YYY' };
const LEFT: Asset = { type: 'crypto', per: 1 };
const LOT: Lot = { id: '000000000001', holder: 'はると', quantity: 12.3456, cost: 9_000_000 };
const product = (asset: Asset, part: Partial<Product> = {}): Product => ({
  ...{ format: 1, kind: 'asset', name: '架空コイン', asset, warranties: [], documents: [] },
  ...{ editedAt: 1, lots: [LOT] },
  ...part,
});
const entry = (made: Product): ProductEntry => ({
  ...{ id: made.name, vaultId: 'mine', createdBy: null, version: 1, generation: 1, locked: null },
  ...{ waiting: null, unsentFiles: [], expired: [], deletedAt: null },
  product: made,
});

describe('持ち分の入力', () => {
  const entered = (part: Partial<LotFields>, asset: Asset, before?: Lot) => {
    const fields = { ...lotFields(before, asset), ...part };
    return lotMistake(fields, asset, TODAY, before) ?? toLot(LOT.id, fields, asset, before);
  };

  it('枚数と 1 枚の値段で見せ、そのまま保存しても変わらない', () => {
    expect(lotFields(LOT, FINE)).toMatchObject({ quantity: '0.00123456', cost: '9000000' });
    expect(entered({}, FINE, LOT)).toMatchObject({ quantity: 12.3456, cost: 9_000_000 });
    // とても小さい数も、「1e-8」とは書かない
    expect(lotFields({ ...LOT, quantity: 0.0001 }, FINE).quantity).toBe('0.00000001');
    expect(lotFields({ ...LOT, cost: 0.0001 }, CHEAP).cost).toBe('0.0000000001');
  });

  it.each([
    [FINE, { quantity: '0.00000001' }, { quantity: 0.0001 }],
    [FINE, { quantity: '1,234.5' }, { quantity: 12_345_000 }],
    [
      CHEAP,
      { quantity: '5000000', cost: '¥0.0012345678' },
      { quantity: 5_000_000, cost: 1234.5678 },
    ],
    [LEFT, { quantity: '0.0012', cost: '100' }, { quantity: 0.0012, cost: 100 }],
  ])('%j に %j を入れる', (asset, part, lot) => {
    expect(entered(part, asset)).toMatchObject(lot);
  });

  it.each([
    [FINE, { quantity: '0.000000001' }, 'quantity'],
    [FINE, { quantity: '1000000' }, 'quantity'],
    [FINE, { quantity: '1', cost: '0.00001' }, 'cost'],
    [CHEAP, { quantity: '1', cost: '1000' }, 'cost'],
    [LEFT, { quantity: '0.00001' }, 'quantity'],
    [{ type: 'stock-jp' }, { quantity: '0.00001' }, 'quantity'],
  ])('%j に %j は入れられない', (asset, part, wrong) => {
    expect(entered(part, asset)).toBe(wrong);
  });

  it('口座の区分は残さない', () => {
    expect(entered({ quantity: '1', wrapper: 'nisa-growth' }, FINE)).toMatchObject({
      wrapper: undefined,
    });
  });

  it('桁を渡さなければ、いままでどおり小数 4 桁まで読む', () => {
    expect([parseDecimal('0.0001'), parseDecimal('0.00001'), parseDecimal('1.')]).toEqual([
      ...[0.0001, undefined, undefined],
    ]);
    expect(parseDecimal('0.00000001', 8)).toBe(1e-8);
  });
});

it('値段と売買も、1 枚を単位に入れる', () => {
  const on = '2026-12-25';
  expect(toQuote({ ...quoteFields(undefined, TODAY), on, price: '0.0012' }, CHEAP, TODAY)).toEqual(
    expect.objectContaining({ price: 1200 }),
  );
  expect(quoteFields({ on: day(on), price: 1200, checkedAt: 1 }, TODAY, CHEAP).price).toBe(
    '0.0012',
  );
  const trade = toTrade(
    { id: '000000000002', lotId: LOT.id },
    { ...tradeFields(undefined, TODAY), kind: 'sell', on, quantity: '0.001', price: '15000000' },
    product(FINE),
    TODAY,
  );
  if (typeof trade === 'string') throw new Error(trade);
  expect(trade).toMatchObject({ quantity: 10, price: 15_000_000 });
  expect(
    tradeFields({ ...trade, on: day(on), from: undefined } as never, TODAY, FINE),
  ).toMatchObject({ quantity: '0.001', price: '15000000' });
});

describe('銘柄のこと', () => {
  it('はじめに選んだ値段の高さで、桁が決まる。直さなければ、持ち方を渡さない', () => {
    const fields = { ...assetFields(undefined), type: 'crypto', code: 'YYY' };
    expect(enteredAsset(fields).per).toBe(10_000);
    const cheap = { ...fields, cheapCoin: true };
    expect(enteredAsset(cheap).per).toBe(1_000_000);
    expect(toAsset(cheap, undefined)).toMatchObject({ type: 'crypto', cheapCoin: true });
    expect(assetFields(CHEAP).cheapCoin).toBe(true);
    expect(toAsset(assetFields(LEFT), LEFT)).not.toHaveProperty('cheapCoin');
    const kept = withAsset(product(LEFT), toAsset(assetFields(LEFT), LEFT), 2);
    expect(kept).toMatchObject({ asset: { per: 1 } });
  });

  it('「ほか」から替えても、セクター・地域・持ち分を消さない', () => {
    const other: Asset = { type: 'other', sector: '架空', region: '世界' };
    const input = toAsset({ ...assetFields(other), type: 'crypto' }, other);
    expect(withAsset(product(other), input, 2)).toMatchObject({
      asset: { type: 'crypto', per: 1, sector: '架空', region: '世界' },
      lots: [LOT],
    });
  });
});

it('まとめて入れた値段しかない「ほか」を替えると、見えている値段を写し、単位も替えない', async () => {
  const start = product({ type: 'other' }, { lots: [] });
  const quotes = [{ on: day('2026-12-28'), price: 500, checkedAt: 1 }];
  const kept: Product[] = [];
  const editor = createEditor(
    {
      keep: (_, __, made) => {
        kept.push(made);
        return Promise.resolve({ status: 'failed', problem: 'invalid' });
      },
      now: () => 5,
    },
    { id: 'a', start, shown: { ...start, quotes } },
  );
  const input = toInput(start);
  await editor.save({ ...input, asset: { ...input.asset, type: 'crypto' } });
  expect(kept).toMatchObject([{ asset: { type: 'crypto', per: 1 }, quotes }]);
});

describe('見せ方', () => {
  it('数は記号か「枚」を付け、8 桁まで出す', () => {
    expect(holdingText(FINE, LOT)).toBe('0.00123456 KKK');
    expect(holdingText(LEFT, { quantity: 0.5 })).toBe('0.5 枚');
    expect(holdingText(CHEAP, { quantity: 5_000_000 })).toBe('5,000,000 YYY');
    expect(heldText(FINE, [LOT, LOT])).toBe('0.00246912 KKK');
    expect(unitOf({ ...FINE, code: '長い名前のコイン' })).toBe('枚');
    expect([FINE, CHEAP, LEFT].map(pricedUnitText)).toEqual(['1 枚', '1 枚', '1 枚']);
    expect(priceText(0.001_234_567_8, 10)).toBe('0.0012345678円');
    expect(priceText(1234.567_89)).toBe('1,234.5679円');
  });

  it('内訳では暗号資産としてまとまり、NISA でない口座に入る', () => {
    const quotes = [{ on: day('2026-12-28'), price: 15_000_000, checkedAt: 1 }];
    const list = listAssets([entry(product(FINE, { quotes }))], [], TODAY, false, []);
    const names = (way: AssetWay) =>
      groupAssets(list, way, [], false).map(({ name, value }) => [name, value]);
    expect(names('type')).toEqual([['暗号資産', 18_518]]);
    expect(names('nisa')).toEqual([['NISA でない口座', 18_518]]);
    expect(names('account')).toEqual([['取引所・ウォレットなし', 18_518]]);
    expect(names('region')).toEqual([['暗号資産', 18_518]]);
    expect(names('sector')).toEqual([['暗号資産', 18_518]]);
  });
});

it('CSV には、枚数と 1 枚の値段が入る', async () => {
  const lots = [{ ...LOT, quantity: 5_000_000, cost: 0.1 }];
  const quotes = [{ on: day('2026-12-28'), price: 1234.5678, checkedAt: 1 }];
  const items = [
    { id: 'r1', product: product(FINE) },
    { id: 'r2', product: product(CHEAP, { name: '安いコイン', lots, quotes }) },
  ];
  const { csv } = await exportedBy(
    exportProducts(personalOnly(items), 0, () => Promise.reject(new Error('書類はない'))),
  );
  expect(csv).toContain('0.00123456 KKK');
  expect(csv).toContain('1 枚 9000000 円');
  expect(csv).toContain('5,000,000 YYY');
  expect(csv).toContain('1 枚 0.0000001 円');
  expect(csv).toContain('1 枚 0.0012345678 円');
});

it('しぼり込みに、種類と NISA でない口座として出る。使わない区分では探せない', () => {
  const lot = { ...LOT, wrapper: 'nisa-growth' };
  const coin = product(FINE, { lots: [lot] });
  const stock = product({ type: 'stock-jp' }, { lots: [{ ...lot, account: '架空証券' }] });
  const { fields } = filterChoice({ entries: [entry(coin), entry(stock)], assetFilter: {} });
  const texts = (field: string) =>
    fields.find((each) => each.field === field)?.options.map(({ value }) => value);
  expect(texts('type')).toEqual(['日本株', '暗号資産']);
  expect(texts('account')).toEqual(['架空証券', '取引所・ウォレットなし']);
  const finds = (query: string) =>
    [coin, stock].map((each) => keeperOf({ filter: {}, query })(each, each.lots?.[0]));
  expect(finds('NISA')).toEqual([false, true]);
  expect(finds('KKK')).toEqual([true, false]);
});
