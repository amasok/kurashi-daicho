// 資産の計算と、銘柄のこと・持ち分・精錬分割・値段の記録 (docs/assets.md)。値は架空のもの
import { describe, expect, it } from 'vitest';
import { assetTotal, holdersOf, isSameHolder, latestQuote, totalWeight } from './asset.ts';
import { heldLot, lotFigures, oneBarOf } from './holding.ts';
import {
  addLot,
  canChangeType,
  removeLot,
  removeQuote,
  replaceLot,
  setQuote,
  splitLot,
  type SplitPlan,
  undoSplit,
  withAsset,
  withProfile,
} from './asset-record.ts';
import { type Lot, MAX_LOTS, type Product, parseProduct } from './product.ts';
import { matchesSearch, searchKeys } from './search.ts';
import { careIdOf, date, gold, product as plain, stock, without } from './test-support.ts';

const today = date('2026-12-28');
const totalFor = (product: Product, lots: readonly Lot[] = product.lots ?? []) =>
  assetTotal(
    lots.map((lot) =>
      lotFigures(product, heldLot(product, lot), latestQuote(product, today)?.price),
    ),
  );

function done(changed: Product | string): Product {
  if (typeof changed === 'string') throw new Error(changed);
  expect(parseProduct(JSON.stringify(changed)).status).toBe('editable');
  return changed;
}

describe('評価額・買った額・差', () => {
  it('渡した持ち分だけで計算する', () => {
    expect(totalFor(stock)).toEqual({
      ...{ value: 3_975_000, cost: 3_200_000, unvalued: 0, uncosted: 0, unrated: 0 },
      gain: { amount: 775_000, rate: 775_000 / 3_200_000 },
    });
    const mio = stock.lots?.filter(({ holder }) => isSameHolder(holder, 'ミオ'));
    expect(totalFor(stock, mio)).toMatchObject({ value: 1_325_000, cost: 1_200_000 });
    expect(totalFor(stock, [])).toEqual({
      ...{
        value: undefined,
        cost: undefined,
        gain: undefined,
        unvalued: 0,
        uncosted: 0,
        unrated: 0,
      },
    });
  });

  it('値段か買値のないものを、0 円とも、差のないものともみなさない', () => {
    const [first, second] = stock.lots ?? [];
    if (!first || !second) throw new Error('持ち分がない');
    const lots = [first, without(second, 'cost')];
    expect(totalFor({ ...stock, lots })).toMatchObject({
      ...{ value: 3_975_000, cost: 2_000_000, uncosted: 1, unrated: 0 },
      gain: { amount: 650_000 },
    });
    expect(totalFor(without(stock, 'quotes'))).toEqual({
      ...{
        value: undefined,
        cost: 3_200_000,
        gain: undefined,
        unvalued: 2,
        uncosted: 0,
        unrated: 0,
      },
    });
  });

  it('小数の掛け算の誤差で、円がずれない', () => {
    const lot = (quantity: number, cost: number): Lot => ({ id: careIdOf(1), quantity, cost });
    const costOf = (type: string, quantity: number, cost: number) =>
      lotFigures({ asset: { type } }, heldLot({ asset: { type } }, lot(quantity, cost)), undefined)
        .cost;
    // 1.005 * 100 は 100.49999999999999
    expect(costOf('stock-jp', 100, 1.005)).toBe(101);
    expect(costOf('stock-jp', 0.1, 0.0001)).toBe(0);
    expect(costOf('stock-foreign', 1.0005, 1000)).toBe(1001);
    expect(costOf('fund', 12_345, 28_123.4567)).toBe(34_718);
    // 小数 5 桁と、範囲を外れたものは、計算しない
    for (const cost of [1.00001, -1, 1e10]) expect(costOf('stock-jp', 1, cost)).toBeUndefined();
    for (const quantity of [0, -1, 1e11]) expect(costOf('stock-jp', quantity, 1)).toBeUndefined();
    expect(costOf('stock-jp', 9_999_999_999, 999_999_999)).toBeUndefined();
  });

  it('先の日付の値段と、範囲を外れた値段は使わない', () => {
    const quotes = [
      { on: date('2026-12-29'), price: 9999, checkedAt: 1 },
      { on: date('2026-12-27'), price: -1, checkedAt: 1 },
      { on: date('2026-12-26'), price: 100.25, checkedAt: 1 },
    ];
    expect(latestQuote({ quotes }, today)?.price).toBe(100.25);
  });
});

it('持ち主は、検索と同じそろえ方で比べる', () => {
  expect(isSameHolder('はると', 'ハルト ')).toBe(true);
  expect(isSameHolder('Haruto', 'ｈａｒｕｔｏ')).toBe(true);
  expect(isSameHolder('はると', 'はるとの父')).toBe(false);
  expect(isSameHolder('☆', '★')).toBe(false);
  expect(isSameHolder(undefined, undefined)).toBe(true);
  expect(isSameHolder(undefined, 'はると')).toBe(false);
  const lots = [{ holder: ' はると ' }, {}, { holder: 'ﾊﾙﾄ' }, { holder: 'みお' }];
  expect(holdersOf(lots)).toEqual(['はると', 'みお']);
});

describe('銘柄のこと', () => {
  it('投資信託の値段は 10,000 口あたり。種類を替えると、一緒に替わる', () => {
    const base: Product = { ...stock, lots: [], quotes: [] };
    const fund = done(withAsset(without(base, 'asset'), { type: 'fund' }, 5));
    expect(fund.asset).toEqual({ type: 'fund', per: 10_000 });
    expect(done(withAsset(fund, { type: 'gold' }, 5)).asset).toEqual({ type: 'gold' });
  });

  it('数の意味が変わる種類には、持ち分か値段があれば替えられない', () => {
    for (const type of ['gold', 'fund']) {
      expect(canChangeType(stock, type)).toBe(false);
      expect(withAsset(stock, { type }, 5)).toBe('invalid');
    }
    expect(canChangeType(stock, 'stock-foreign')).toBe(true);
    expect(canChangeType({ ...stock, lots: [] }, 'fund')).toBe(false);
    expect(canChangeType(gold, 'stock-jp')).toBe(false);
  });

  it('知らない種類・項目・長い文は残し、新しくは入れない', () => {
    const asset = { type: 'crypto', sector: '長'.repeat(50), later: 1, per: 100 };
    const held: Product = { ...stock, asset };
    expect(done(withAsset(held, { type: 'crypto', sector: asset.sector }, 5)).asset).toEqual(asset);
    expect(withAsset(stock, { type: 'crypto' }, 5)).toBe('invalid');
    expect(withAsset(stock, { type: 'stock-jp', code: '1'.repeat(41) }, 5)).toBe('invalid');
    expect(withAsset(plain, { type: 'gold' }, 5)).toBe('invalid');
  });

  it('銘柄のことを直しても、会社のことは残る。空にすると、なくなる', () => {
    const changed = done(withAsset(stock, { type: 'stock-jp', code: ' 1111 ' }, 5));
    expect(changed.asset).toEqual({
      ...{ type: 'stock-jp', code: '1111', profile: stock.asset?.profile },
    });
    expect(withProfile(stock, { text: '長'.repeat(401), on: today }, 5)).toBe('invalid');
    expect(done(withProfile(stock, { text: ' ', on: today }, 5)).asset?.profile).toBeUndefined();
  });

  it('コード・会社のこと・持ち主・口座・店から探せる', () => {
    const keys = [...searchKeys(stock), ...searchKeys(gold)];
    for (const query of [
      '0000',
      '輸送',
      '自動車会社',
      'ハルト',
      'みなみ証券',
      'かがやき',
      '資産',
    ]) {
      expect(matchesSearch(keys, query)).toBe(true);
    }
  });
});

describe('持ち分', () => {
  const input = { id: careIdOf(9), quantity: 10 };

  it('足す・直す・消す。空白は落とし、知らない項目は残す', () => {
    const added = done(addLot(stock, { ...input, holder: ' はると ', account: '' }, 5));
    expect(added.lots?.at(-1)).toEqual({ ...input, holder: 'はると' });
    const later = { ...added, lots: [{ ...input, later: 1, wrapper: 'nisa-kids', cost: -3 }] };
    const changed = done(replaceLot(later, { ...input, wrapper: 'nisa-kids', cost: -3 }, 5));
    expect(changed.lots).toEqual(later.lots);
    expect(removeLot(changed, input.id, 5)).not.toHaveProperty('lots');
  });

  it.each([
    { quantity: 0 },
    { quantity: 1.00001 },
    { cost: -1 },
    { cost: 0.12345 },
    { weight: 100 },
    { wrapper: 'nisa-kids' },
    { holder: '長'.repeat(41) },
    { split: { on: today, weight: 1, quantity: 1 } },
  ])('決まりに合わなければ断る: %o', (part) => {
    expect(addLot(stock, { ...input, ...part }, 5)).toBe('invalid');
  });

  it('金は、本数が整数で、重さが要る', () => {
    expect(addLot(gold, input, 5)).toBe('invalid');
    expect(addLot(gold, { ...input, quantity: 1.5, weight: 100 }, 5)).toBe('invalid');
    done(addLot(gold, { ...input, weight: 31.1035 }, 5));
  });

  it('20 までで、同じ ID は足さない。資産でなければ断る', () => {
    const lots = Array.from({ length: MAX_LOTS }, (_, index) => ({
      ...input,
      id: careIdOf(index),
    }));
    expect(addLot({ ...stock, lots }, { ...input, id: careIdOf(99) }, 5)).toBe('too-many');
    expect(addLot(stock, { ...input, id: careIdOf(1) }, 5)).toBe('changed');
    expect(addLot(plain, input, 5)).toBe('invalid');
    expect(replaceLot(stock, input, 5)).toBe('changed');
  });
});

describe('精錬分割', () => {
  const plan: SplitPlan = {
    ...{ id: careIdOf(1), on: date('2024-09-03'), count: 1 },
    ...{ weight: 99.9, into: 10, fee: 165_000, shop: 'かがやき貴金属' },
  };
  const costOf = (product: Product) => totalFor(product).cost;

  it('一部だけを分割しても、重さが減っても、買った額は変わらず、買ったときのことを引き継ぐ', () => {
    const after = done(splitLot(gold, plan, 5));
    expect(after.lots).toHaveLength(2);
    expect(after.lots?.[0]).toEqual({ ...gold.lots?.[0], quantity: 2 });
    expect(after.lots?.[1]).toEqual({
      ...gold.lots?.[0],
      ...{ id: expect.stringMatching(/^[0-9a-f]{12}$/) as string, quantity: 10, weight: 99.9 },
      split: {
        ...{ on: plan.on, shop: plan.shop, fee: plan.fee },
        ...{ weight: 1000, quantity: 1, into: 10 },
      },
    });
    expect(costOf(gold)).toBe(12_901_500);
    expect(costOf(after)).toBe(12_901_500);
    expect(totalFor(after).value).toBe(59_980_000);
  });

  it('同じ分割なら、いつも同じ ID になる。もう使っていれば、別の ID にする', () => {
    const [rest, bar] = done(splitLot(gold, plan, 5)).lots ?? [];
    if (!rest || !bar) throw new Error('持ち分がない');
    expect(done(splitLot(gold, { ...plan, into: 9 }, 9)).lots?.[1]?.id).toBe(bar.id);
    // 残りを 3 本に直してから、また分割する
    const again = done(splitLot({ ...gold, lots: [{ ...rest, quantity: 3 }, bar] }, plan, 5));
    expect(new Set(again.lots?.map(({ id }) => id)).size).toBe(3);
  });

  it('受け取った本数のない記録でも、本数を減らすと、買った額は残りの分だけになる', () => {
    const [bar] = done(splitLot(gold, { ...plan, count: 3, into: 30 }, 5)).lots ?? [];
    if (!bar?.split) throw new Error('分割がない');
    const old = { ...bar, split: without(bar.split, 'into') };
    const left = done(
      replaceLot({ ...gold, lots: [old] }, { ...without(old, 'split'), quantity: 10 }, 5),
    );
    expect(costOf(left)).toBe(4_300_500);
  });

  it('全部なら、同じ持ち分のまま替える', () => {
    const after = done(splitLot(gold, { ...plan, count: 3, into: 30 }, 5));
    expect(after.lots).toMatchObject([{ id: careIdOf(1), quantity: 30, split: { quantity: 3 } }]);
    expect(costOf(after)).toBe(costOf(gold));
  });

  it('受け取ったうちの一部を売ると、買った額も、残りの分だけになる', () => {
    const [bar] = done(splitLot(gold, { ...plan, count: 3, into: 30 }, 5)).lots ?? [];
    if (!bar) throw new Error('持ち分がない');
    const left = done(replaceLot({ ...gold, lots: [bar] }, { ...bar, quantity: 10 }, 5));
    expect(left.lots?.[0]?.split?.into).toBe(30);
    expect(costOf(left)).toBe(4_300_500);
    expect(lotFigures(gold, oneBarOf(heldLot(gold, bar)), 20_000)).toEqual({
      value: 1_998_000,
      cost: 430_050,
    });
    // 受け取った本数より多くは持てない
    expect(replaceLot({ ...gold, lots: [bar] }, { ...bar, quantity: 31 }, 5)).toBe('invalid');
  });

  it('取り消すと、残りの本数に戻る。残りがなければ、分割する前のバーに戻る', () => {
    const part = done(splitLot(gold, plan, 5));
    expect(done(undoSplit(part, part.lots?.[1]?.id ?? '', 5)).lots).toEqual(gold.lots);
    const whole = done(splitLot(gold, { ...plan, count: 3, into: 30 }, 5));
    expect(done(undoSplit(whole, careIdOf(1), 5)).lots).toEqual(gold.lots);
    // 残りの保管場所を替えていたら、混ぜない
    const [rest, bar] = part.lots ?? [];
    if (!rest || !bar) throw new Error('持ち分がない');
    const moved = { ...part, lots: [{ ...rest, account: '自宅' }, bar] };
    expect(done(undoSplit(moved, bar.id, 5)).lots).toEqual([
      { ...rest, account: '自宅' },
      { ...gold.lots?.[0], id: bar.id, quantity: 1 },
    ]);
  });

  it.each([
    [{ count: 4 }, 'invalid'],
    [{ count: 0 }, 'invalid'],
    [{ into: 0 }, 'invalid'],
    [{ weight: 100.1 }, 'invalid'],
    [{ fee: -1 }, 'invalid'],
    [{ id: careIdOf(7) }, 'changed'],
  ] as const)('決まりに合わなければ断る: %o', (part, problem) => {
    expect(splitLot(gold, { ...plan, ...part }, 5)).toBe(problem);
  });

  it('分割した記録を直せる。前より重くはできず、もう一度の分割はできない', () => {
    const after = done(splitLot(gold, plan, 5));
    const bar = after.lots?.[1];
    if (!bar?.split) throw new Error('分割がない');
    const split = { ...bar.split, fee: undefined, shop: '別の店' };
    const changed = done(replaceLot(after, { ...bar, split }, 5));
    expect(changed.lots?.[1]?.split).toEqual(without({ ...bar.split, shop: '別の店' }, 'fee'));
    expect(replaceLot(after, { ...bar, weight: 200 }, 5)).toBe('invalid');
    expect(splitLot(after, { ...plan, id: bar.id }, 5)).toBe('changed');
    expect(totalWeight(99.9, 10)).toBe(999);
  });
});

describe('値段', () => {
  const quote = { on: date('2026-12-28'), price: 2700.5, checkedAt: 9 };

  it('同じ日のものは置き換え、知らない項目は残す', () => {
    const quotes = [{ on: quote.on, price: 1, checkedAt: 1, later: 1 }];
    expect(done(setQuote({ ...stock, quotes }, quote, 5)).quotes).toEqual([{ ...quote, later: 1 }]);
  });

  it('日付を直すと、前の日のものはなくなる', () => {
    const before = date('2026-11-28');
    const moved = done(setQuote(stock, { ...quote, on: date('2026-11-27') }, 5, before));
    expect(moved.quotes?.map(({ on }) => on)).toEqual(['2026-11-27', '2026-12-28']);
    expect(setQuote(stock, quote, 5, date('2026-01-01'))).toBe('changed');
    expect(setQuote(stock, { ...quote, price: 1.23456 }, 5)).toBe('invalid');
    expect(removeQuote(removeQuote(stock, before, 5), quote.on, 5)).not.toHaveProperty('quotes');
  });
});
