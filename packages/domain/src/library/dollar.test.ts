// ドル建ての資産 (docs/assets.md の「ドル建ての記録」「計算」「重なりと大きさ」)。値は架空のもの
import { describe, expect, it } from 'vitest';
import {
  addLot,
  canChangeCurrency,
  canChangeType,
  removeLot,
  removeQuote,
  replaceLot,
  setQuote,
  withAsset,
} from './asset-record.ts';
import { assetPriceOf, assetTotal, dollarTotal, type LotFigures } from './asset.ts';
import { parseProduct as parsePrevious } from './before-place.fixture.ts';
import { benefitYear, yieldsWithBenefits } from './benefit.ts';
import { addMonths } from './calendar-date.ts';
import { currencyOf } from './currency.ts';
import { addDividendRecord, setDividends } from './dividend-record.ts';
import { dividendTotal, lotDividend } from './dividend.ts';
import { heldLot, heldLots, lotFigures, tradeRows } from './holding.ts';
import { mergeProducts, type Side } from './merge.ts';
import { parseProduct, type Product, type Trade } from './product.ts';
import { careIdOf, date, dollar, fund, stock, without } from './test-support.ts';
import { foldTrades } from './trade-fold.ts';
import { addTrade, replaceTrade } from './trade-record.ts';

const TODAY = date('2026-12-30');
const [A, B] = [careIdOf(1), careIdOf(2)];

function done(changed: Product | string): Product {
  if (typeof changed === 'string') throw new Error(changed);
  expect(parseProduct(JSON.stringify(changed)).status).toBe('editable');
  return changed;
}
const figuresOf = (product: Product, usdSen?: number): LotFigures[] =>
  heldLots(product).map((lot) => lotFigures(product, lot, assetPriceOf(product, TODAY), usdSen));
const foreign = (part: object = {}): Product => ({
  ...without(stock, 'lots', 'quotes'),
  asset: { type: 'stock-foreign', typeChosen: true },
  ...part,
});
const inDollars = (product: Product) =>
  withAsset(product, { type: product.asset?.type ?? '', currency: 'usd' }, 2000);
const one = { id: A, quantity: 10 };
const trade = (index: number, part: Partial<Trade> = {}): Trade => ({
  ...{ id: careIdOf(100 + index), lotId: A, on: addMonths(date('2025-03-01'), index) },
  ...{ kind: 'buy', quantity: 5, price: 100, usdSen: 16_000, ...part },
});
const adding = (product: Product, each: Trade): Product =>
  done(addTrade(product, { ...each, kind: each.kind as 'buy' }, 2000));

describe('記録の形', () => {
  it('ドル建ては format を 2 にし、公開済みの画面には直させない。円に戻せば 1 になる', () => {
    const changed = done(inDollars(foreign()));
    expect(changed).toMatchObject({ format: 2, asset: { currency: 'usd' } });
    expect(parsePrevious(JSON.stringify(changed)).status).toBe('newer');
    const back = done(withAsset(changed, { type: 'stock-foreign', currency: 'jpy' }, 3000));
    expect(back.format).toBe(1);
    expect(back.asset).not.toHaveProperty('currency');
  });

  it('知らない通貨・円だけの種類のドル・ドルでない format 2・ドルなのに format 1 は、直せる記録として読まない', () => {
    for (const wrong of [
      { ...dollar, asset: { ...dollar.asset, currency: 'eur' } },
      { ...dollar, format: 1, asset: { ...dollar.asset, currency: 'eur' } },
      { ...dollar, asset: { type: 'stock-jp', currency: 'usd' } },
      { ...dollar, asset: { type: 'fund', currency: 'usd' } },
      { ...stock, format: 2 },
      { ...dollar, format: 1 },
      { ...without(stock, 'asset'), kind: 'contract', format: 2 },
      { ...dollar, format: 3 },
    ]) {
      const parsed = parseProduct(JSON.stringify(wrong));
      expect(parsed, JSON.stringify(wrong.asset)).toMatchObject({ status: 'newer' });
    }
    expect(currencyOf({ type: 'stock-jp', currency: 'usd' })).toBeUndefined();
    expect(currencyOf({ type: 'stock-foreign' })).toBe('jpy');
  });

  it('通貨を選べるのは、海外株と ETF だけで、額が 1 つも入っていないとき', () => {
    expect(inDollars(foreign({ lots: [one] }))).toMatchObject({ format: 2 });
    for (const part of [
      { lots: [{ ...one, cost: 100 }] },
      { quotes: stock.quotes },
      { lots: [one], trades: [without(trade(0), 'price', 'usdSen')] },
      { dividends: [{ id: A, amount: 1, month: 3, checkedAt: 1 }] },
      { dividendLog: [{ id: A, on: TODAY, amount: 1 }] },
    ]) {
      expect(inDollars(foreign(part))).toBe('invalid');
      expect(canChangeCurrency(foreign(part), 'usd')).toBe(false);
      const usd = { ...foreign(part), format: 2, asset: dollar.asset } as Product;
      expect(withAsset(usd, { type: 'stock-foreign', currency: 'jpy' }, 1)).toBe('invalid');
    }
    for (const type of ['stock-jp', 'fund', 'bond', 'gold', 'other']) {
      expect(withAsset(foreign(), { type, currency: 'usd' }, 1)).toBe('invalid');
    }
  });

  it('通貨を渡さなければ、前のまま。海外株と ETF の間は残り、額があれば、円だけの種類には替えられない', () => {
    expect(done(withAsset(dollar, { type: 'stock-foreign' }, 1)).asset?.currency).toBe('usd');
    expect(done(withAsset(dollar, { type: 'etf' }, 1))).toMatchObject({
      ...{ format: 2, asset: { type: 'etf', currency: 'usd' } },
    });
    for (const type of ['stock-jp', 'other', 'fund']) {
      expect(canChangeType(dollar, type)).toBe(false);
      expect(withAsset(dollar, { type }, 1)).toBe('invalid');
    }
    const blank = without(dollar, 'lots', 'quotes');
    const changed = done(withAsset(blank, { type: 'stock-jp' }, 1));
    expect(changed.format).toBe(1);
    expect(changed.asset).not.toHaveProperty('currency');
  });

  it('買った日のレートは、ドル建てだけに、額と一緒に、範囲の中だけで残る', () => {
    const lot = { id: careIdOf(3), quantity: 1, cost: 10, usdSen: 15_012 };
    expect(done(addLot(dollar, lot, 1)).lots?.at(-1)).toEqual(lot);
    expect(done(addLot(dollar, { ...lot, cost: undefined }, 1)).lots?.at(-1)).toEqual({
      ...{ id: lot.id, quantity: 1 },
    });
    expect(addLot(foreign(), lot, 1)).toBe('invalid');
    expect(addTrade(foreign({ lots: [one] }), { ...trade(0), kind: 'buy' }, 1)).toBe('invalid');
    for (const usdSen of [1999, 100_001, 150.5, NaN, -15_000]) {
      expect(addLot(dollar, { ...lot, usdSen }, 1)).toBe('invalid');
      expect(addTrade(dollar, { ...trade(0), kind: 'buy', usdSen }, 1)).toBe('invalid');
    }
    // 買値を空にしたら、レートも消える
    const cleared = done(replaceLot(dollar, { id: A, quantity: 10 }, 1));
    expect(cleared.lots?.[0]).toEqual({ id: A, quantity: 10 });
    const bought = adding(dollar, trade(0));
    const plain = { ...trade(0), kind: 'buy' as const, price: undefined, usdSen: undefined };
    expect(done(replaceTrade(bought, plain, 1)).trades?.[0]).not.toHaveProperty('usdSen');
  });

  it('入った配当の手取りは、ドルなら小数も入る。円は整数だけ', () => {
    const record = { id: A, on: TODAY, amount: 0.25, received: 12.34 };
    expect(done(addDividendRecord(dollar, record, 1)).dividendLog).toEqual([record]);
    expect(addDividendRecord(foreign(), record, 1)).toBe('invalid');
  });
});

describe('額', () => {
  it('評価額はいまのレート、買った額は買った日のレートで円にする', () => {
    expect(figuresOf(dollar, 16_000)).toEqual([
      {
        ...{ value: 240_400, cost: 150_750 },
        dollars: { value: 150_250, cost: 100_500, costNow: 160_800 },
      },
      {
        ...{ value: 96_160, cost: undefined },
        dollars: { value: 60_100, cost: 48_000, costNow: 76_800 },
      },
    ]);
  });

  it('レートの分からない分は、円の差から外して数え、ドルの差には入れる', () => {
    const figures = figuresOf(dollar, 16_000);
    expect(assetTotal(figures)).toEqual({
      ...{ value: 336_560, cost: 150_750, unvalued: 0, uncosted: 0, unrated: 1 },
      gain: { amount: 89_650, rate: 89_650 / 150_750 },
    });
    expect(dollarTotal(figures)).toMatchObject({
      ...{ value: 210_350, cost: 148_500, gain: { amount: 61_850 }, unrated: 0 },
    });
  });

  it('いまのレートがないか、範囲の外なら、値段がないものと同じに数え、0 円にしない', () => {
    for (const usdSen of [undefined, 0, 1999, 100_001, NaN]) {
      const figures = figuresOf(dollar, usdSen);
      expect(assetTotal(figures)).toMatchObject({ value: undefined, gain: undefined, unvalued: 2 });
      expect(dollarTotal(figures).value).toBe(210_350);
    }
  });

  it('円の資産の額は、レートを渡しても変わらず、ドルの分を持たない', () => {
    expect(figuresOf(stock, 16_000)).toEqual(figuresOf(stock));
    expect(figuresOf(stock, 16_000)[0]).not.toHaveProperty('dollars');
    expect(dollarTotal(figuresOf(stock, 16_000)).value).toBeUndefined();
  });

  it('途中で丸めない。円にするのは、最後に 1 度だけ', () => {
    // 0.0049 ドル × 1,000 = 4.9 ドル。1 株をセントに丸めると 0 になる
    const product = { ...dollar, lots: [{ ...one, quantity: 1000, cost: 0.0049, usdSen: 15_555 }] };
    const [figures] = figuresOf({ ...product, quotes: [] }, 16_000);
    expect(figures).toMatchObject({ cost: 762, dollars: { cost: 490, costNow: 784 } });
  });
});

describe('売買', () => {
  it('円の買った額は、買った日ごとのレートで平均する。売っても変わらない', () => {
    // 10 株 100.5 ドル 150 円 + 10 株 200 ドル 160 円
    const bought = adding(dollar, trade(0, { quantity: 10, price: 200 }));
    expect(figuresOf(bought, 16_000)[0]).toMatchObject({
      ...{ cost: 470_750, dollars: { cost: 300_500 } },
    });
    const sold = adding(bought, trade(1, { kind: 'sell', price: 300, usdSen: 15_500 }));
    expect(figuresOf(sold, 16_000)[0]).toMatchObject({
      ...{ cost: 353_063, dollars: { cost: 225_375 } },
    });
    const lot = sold.lots?.[0] ?? one;
    // 5 株: 1,500 ドル × 155 円 − 23,537.5 円 × 5。ドルは 1,500 − 751.25
    expect(tradeRows(sold, lot)[0]).toMatchObject({ gain: 232_500 - 117_688, dollarGain: 74_875 });
  });

  it('売った日のレートが分からなければ、円の差だけが分からない', () => {
    const { usdSen, ...sale } = trade(0, { kind: 'sell' });
    expect(usdSen).toBeDefined();
    const sold = adding(dollar, sale);
    const [row] = tradeRows(sold, sold.lots?.[0] ?? one);
    expect(row).toMatchObject({ gain: undefined, dollarGain: -250 });
    // 残りの円の買った額は、売った日のレートによらない
    expect(figuresOf(sold, 16_000)[0]?.cost).toBe(75_375);
  });

  it('レートの分からない買い増しが混ざると、全部売るか、買値とレートを付けて合わせるまで、分からない', () => {
    const { usdSen, ...unknown } = trade(0);
    expect(usdSen).toBeDefined();
    const mixed = adding(adding(dollar, unknown), trade(1));
    const costs = (product: Product) => {
      const [figures] = figuresOf(product, 16_000);
      return [figures?.cost, figures?.dollars?.cost];
    };
    expect(costs(mixed)).toEqual([undefined, 200_500]);
    const sold = adding(mixed, trade(2, { kind: 'sell', quantity: 20 }));
    expect(costs(adding(sold, trade(3)))).toEqual([80_000, 50_000]);
    const { price, ...count } = trade(2, { kind: 'adjust', quantity: 20, cost: 100 });
    expect(price).toBeDefined();
    expect(costs(adding(mixed, count))).toEqual([320_000, 200_000]);
    // 買値だけでは、円の額は決まらない。数だけなら、前の平均を引き継ぐ
    expect(costs(adding(mixed, without(count, 'usdSen')))).toEqual([undefined, 200_000]);
    expect(costs(adding(dollar, without(count, 'cost', 'usdSen')))).toEqual([301_500, 201_000]);
  });

  it('範囲の外のレートは、残して、計算から外す', () => {
    const lots = [{ ...one, cost: 100, usdSen: 1 }];
    const product = done({ ...dollar, lots });
    expect(figuresOf(product, 16_000)[0]).toMatchObject({ cost: undefined, value: 240_400 });
    expect(done(replaceLot(product, { ...one, cost: 200, usdSen: 1 }, 1)).lots?.[0]?.usdSen).toBe(
      1,
    );
  });
});

describe('配当と利回り', () => {
  const planned = done(
    setDividends(dollar, { dividends: [3, 9].map((month) => ({ amount: 0.3333, month })) }, 1000),
  );
  const paid = (usdSen: number | undefined) =>
    heldLots(planned).map((lot, index) =>
      lotDividend(
        planned,
        lot,
        figuresOf(planned, usdSen)[index] ?? { value: undefined, cost: undefined },
        TODAY,
        usdSen,
      ),
    );

  it('1 回ごとに、いまのレートで円にしてから足す。税も円で引く', () => {
    const [first] = paid(16_000);
    // 10 株 × 0.3333 ドル × 160 円 = 533.28 円。NISA でも米国の 10 % は引く
    expect(first).toMatchObject({ gross: 1066, net: 958, yearly: 1066, dollars: 667 });
  });

  it('利回りは、分子も分母もいまのレートなので、レートで変わらない。買った日のレートも要らない', () => {
    const rates = [12_000, 16_000].map((usdSen) =>
      dividendTotal(paid(usdSen).flatMap((each) => (each ? [each] : []))),
    );
    const expected = (0.6666 * 14) / (100.5 * 10 + 120 * 4);
    for (const { onCost, uncosted } of rates) {
      expect(onCost).toBeCloseTo(expected, 5);
      expect(uncosted).toBe(0);
    }
  });

  it('レートがなければ、0 円とはみなさない', () => {
    expect(paid(undefined)).toEqual([undefined, undefined]);
  });

  it('優待は円のまま足し、ドルの買った額とは、円にそろえてから割る', () => {
    const benefits: Product['benefits'] = [
      { id: A, name: '品', kind: 'amount', months: [3], steps: [{ quantity: 1, value: 1000 }] },
    ];
    const product = { ...dollar, benefits };
    const lots = heldLots(product);
    const held = lots.map((lot, index) => ({
      ...{ lot, dividend: undefined },
      figures: figuresOf(product, 16_000)[index] ?? { value: undefined, cost: undefined },
    }));
    const total = dividendTotal(yieldsWithBenefits(benefitYear(product, lots), held));
    expect(total.onCost).toBeCloseTo(2000 / (160_800 + 76_800), 10);
  });
});

/** 種を固定した乱数 */
function randomOf(seed: number) {
  let state = seed;
  return (limit: number): number => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return Math.floor((state / 2_147_483_648) * limit);
  };
}
/** 丸めていない円の平均まで比べる。約分の違いを消すために、割り算でなく掛け算で比べる */
function sameCosts(a: Product, b: Product): boolean {
  return (a.lots ?? []).every((lot) => {
    const [x, y] = [heldLot(a, lot), heldLot(b, lot)];
    return (
      x.quantity === y.quantity &&
      [[x.unitCost, y.unitCost] as const, [x.yenCost, y.yenCost] as const].every(([one, other]) =>
        one && other ? one.top * other.bottom === other.top * one.bottom : one === other,
      )
    );
  });
}
const some = (random: (limit: number) => number, index: number, id: number): Trade => {
  const kind = ['buy', 'buy', 'buy', 'sell', 'adjust'][random(5)] ?? 'buy';
  const [isPriced, isRated] = [random(12) > 0, random(12) > 0];
  const value = 100.0001 + random(50);
  return {
    ...{ id: careIdOf(id), lotId: random(3) ? A : B, kind },
    ...{ on: addMonths(date('2025-03-01'), index), quantity: (random(30_000) + 1) / 10_000 },
    ...(isPriced && (kind === 'adjust' ? { cost: value } : { price: value })),
    ...(isPriced && isRated && { usdSen: 12_000 + random(5000) }),
  };
};
const from: Product = {
  ...dollar,
  lots: [
    { id: A, quantity: 1000, cost: 90.5, usdSen: 14_321 },
    { id: B, quantity: 1000, cost: 10, usdSen: 11_111 },
  ],
};

describe('まとめ方', () => {
  it('まとめる前と後で、円の平均の買値も変わらない', () => {
    const random = randomOf(5);
    for (let turn = 0; turn < 80; turn += 1) {
      const trades = Array.from({ length: 30 }, (_, index) =>
        some(random, random(20), 100 + index),
      );
      const product = { ...from, trades };
      for (const keep of [25, 12, 0]) {
        const folded = foldTrades(product, keep);
        expect(sameCosts(folded, product), `${String(turn)} ${String(keep)}`).toBe(true);
        expect(sameCosts(foldTrades(folded, 0), product)).toBe(true);
        expect(parseProduct(JSON.stringify(folded)).status).toBe('editable');
      }
    }
  });

  it('2 台が別々にまとめて足しても、円の合計を 2 度数えない', () => {
    const random = randomOf(9);
    for (let turn = 0; turn < 200; turn += 1) {
      const buy = (id: number): Trade => ({
        ...some(random, random(20), id),
        ...{ kind: 'buy', price: 100 + random(9) },
      });
      const first = Array.from({ length: 12 }, (_, index) => buy(100 + index));
      const base = foldTrades({ ...from, trades: first }, 12 - random(5));
      const [own, other] = [buy(200), buy(300)];
      const side = (added: Trade, at: number) => ({
        ...foldTrades({ ...base, trades: [...(base.trades ?? []), added] }, random(12)),
        editedAt: at,
      });
      const versions = { mine: side(own, 2000), theirs: side(other, 3000) };
      const result = mergeProducts({ base, ...versions });
      if (result.status !== 'merged') throw new Error(result.status);
      expect(sameCosts(result.product, { ...from, trades: [...first, own, other] })).toBe(true);
      expect(result.product.format).toBe(2);
    }
  });

  it('円の資産の合計には、レートのことを書かない', () => {
    const yen = { ...foreign({ lots: [one] }), trades: [trade(0), trade(1)] };
    const [sum] = foldTrades(yen, 0).tradeSums ?? [];
    expect(sum).not.toHaveProperty('yen');
    expect(sum).not.toHaveProperty('unrated');
  });
});

describe('2 台の重なり', () => {
  const base = foreign({ lots: [one] });
  const usd = done(inDollars(base));

  it('違うのがレートだけでも、人に聞く', () => {
    const rated = (usdSen: number) =>
      done(replaceLot(dollar, { ...one, cost: 100.5, usdSen }, 2000));
    expect(
      mergeProducts({ base: dollar, mine: rated(15_100), theirs: rated(15_200) }),
    ).toMatchObject({ conflicts: [{ key: `lot:${A}` }] });
  });

  it('片方がドルにし、もう片方が額でないことを直しただけなら、黙ってまとめる', () => {
    const theirs = { ...base, note: '相手', lots: [{ ...one, holder: 'みお' }] };
    for (const versions of [
      { mine: usd, theirs },
      { mine: theirs, theirs: usd },
    ]) {
      expect(mergeProducts({ base, ...versions })).toMatchObject({
        ...{ status: 'merged' },
        product: {
          format: 2,
          note: '相手',
          asset: { currency: 'usd' },
          lots: [{ holder: 'みお' }],
        },
      });
    }
  });

  it('片方がドルにし、もう片方が円の額を入れたら選んでもらう。選ばなかったほうの額は、読み替えずに外し、数は残す', () => {
    const quote = { on: TODAY, price: 15_000, checkedAt: 5 };
    const lot = { id: careIdOf(7), quantity: 3, cost: 15_000 };
    const yen = done(
      setQuote(done(addLot(done(replaceLot(base, { ...one, cost: 14_000 }, 2)), lot, 2)), quote, 2),
    );
    const bought = done(addLot(usd, { id: careIdOf(8), quantity: 2, cost: 99, usdSen: 15_000 }, 3));
    const mine = done(setQuote(bought, { ...quote, price: 100 }, 3));
    const versions = { base, mine, theirs: yen };
    expect(mergeProducts(versions)).toMatchObject({ conflicts: [{ key: 'asset' }] });
    const choose = (side: Side) => mergeProducts(versions, { asset: side });
    expect(choose('mine')).toMatchObject({
      product: {
        ...{ format: 2, quotes: [{ price: 100 }] },
        lots: [
          { id: A, quantity: 10 },
          { id: lot.id, quantity: 3 },
          { id: careIdOf(8), cost: 99 },
        ],
      },
    });
    expect(JSON.stringify(choose('mine'))).not.toMatch(/14000|15000,"checked|"cost":15000/);
    expect(choose('theirs')).toMatchObject({
      product: { format: 1, quotes: [{ price: 15_000 }], lots: [{ cost: 14_000 }, lot, {}] },
    });
    expect(JSON.stringify(choose('theirs'))).not.toMatch(/"cost":99|usd/);
  });

  it('円の額をすべて消してドルにした側を選ばなければ、消した額は元に戻る', () => {
    const start = done(
      setQuote(
        done(replaceLot(base, { ...one, cost: 14_000 }, 2)),
        {
          ...{ on: TODAY, price: 15_000, checkedAt: 5 },
        },
        2,
      ),
    );
    const cleared = removeQuote(done(replaceLot(start, one, 3)), TODAY, 3);
    const mine = done(replaceLot(done(inDollars(cleared)), { ...one, cost: 90 }, 4));
    const alone = mergeProducts({ base: start, mine, theirs: { ...start, note: '相手' } });
    expect(alone).toMatchObject({ product: { format: 2, lots: [{ cost: 90 }] } });
    expect(alone).not.toHaveProperty('product.quotes');
    const theirs = done(
      setQuote(start, { on: date('2026-12-29'), price: 14_900, checkedAt: 6 }, 4),
    );
    expect(mergeProducts({ base: start, mine, theirs }, { asset: 'theirs' })).toMatchObject({
      product: {
        format: 1,
        lots: [{ cost: 14_000 }],
        quotes: [{ price: 14_900 }, { price: 15_000 }],
      },
    });
  });

  it('通貨を選んだ後に、見せていない重なりが出ることはない。円とドルの額も混ざらない', () => {
    const random = randomOf(3);
    const isYen = (price: number) => price >= 10_000;
    for (let turn = 0; turn < 400; turn += 1) {
      const start = random(2) ? done(replaceLot(base, { ...one, cost: 14_000 }, 2)) : base;
      const edit = (seed: Product, offset: number): Product => {
        let product = seed;
        const isUsd = random(2) === 1;
        if (isUsd) {
          for (const lot of product.lots ?? []) {
            product = random(3)
              ? done(replaceLot(product, { id: lot.id, quantity: lot.quantity }, 3))
              : removeLot(product, lot.id, 3);
          }
          product = done(inDollars(product));
        }
        const price = (isUsd ? 100 : 10_000) + random(50);
        const rate = isUsd && random(2) ? { usdSen: 15_000 } : {};
        const [lot] = product.lots ?? [];
        if (random(2) && lot) {
          product = done(replaceLot(product, { ...lot, cost: price, ...rate }, 4));
        }
        if (random(2) && lot) {
          product = adding(product, {
            ...{ id: careIdOf(offset), lotId: lot.id, on: TODAY, kind: 'buy', quantity: 1, price },
            ...rate,
          });
        }
        if (random(2)) {
          const quote = { on: TODAY, price, checkedAt: offset };
          product = done(setQuote(product, quote, 5));
        }
        return product;
      };
      const [mine, theirs] = [edit(start, 500), edit(start, 600)];
      const from = random(5) ? start : null;
      const first = mergeProducts({ base: from, mine, theirs });
      if (first.status === 'update-required') throw new Error(first.status);
      const conflicts = first.status === 'conflicted' ? first.conflicts : [];
      for (const side of ['mine', 'theirs'] as const) {
        const choices = Object.fromEntries(conflicts.map(({ key }) => [key, side]));
        const result = mergeProducts({ base: from, mine, theirs }, choices);
        if (result.status !== 'merged')
          throw new Error(`${String(turn)} ${JSON.stringify(result)}`);
        const { product } = result;
        expect(parseProduct(JSON.stringify(product)).status).toBe('editable');
        const amounts = [
          ...(product.lots ?? []).map(({ cost }) => cost),
          ...(product.trades ?? []).map(({ price }) => price),
          ...(product.quotes ?? []).map(({ price }) => price),
        ].filter((price) => price !== undefined);
        expect(
          amounts.every((price) => isYen(price) === (product.format === 1)),
          `${String(turn)} ${side} ${JSON.stringify(product)}`,
        ).toBe(true);
      }
    }
  });
});

it('投資信託の値段の単位は、ドルにしても変わらない', () => {
  expect(withAsset(fund, { type: 'fund', currency: 'usd' }, 1)).toBe('invalid');
});
