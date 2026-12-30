// 株式分割と併合 (docs/assets.md の「株式分割・併合」)。値は架空のもの
import { describe, expect, it } from 'vitest';
import { editedByAgent, uncheckedItems } from './agent-mark.ts';
import { latestQuote, quotesOf, quoteToCompare } from './asset.ts';
import { addLot, replaceLot, setQuote } from './asset-record.ts';
import { addDays } from './calendar-date.ts';
import { heldLot, heldLots, lotFigures, tradeRows } from './holding.ts';
import { mergeProducts } from './merge.ts';
import { newPriceSheet, priceUnit, withSheetPrices, withSheets } from './price-sheet.ts';
import { parseProduct, type Product, type Trade } from './product.ts';
import { heldBefore } from './round.ts';
import { enteredQuotes, isSplitCopy, mayBeSplit, splitPriceDay } from './stock-split.ts';
import {
  addStockSplit,
  lotsLeftOut,
  markSplitBenefits,
  needsBenefitCheck,
  removeStockSplit,
  replaceStockSplit,
  splitRatio,
  type StockSplitInput,
  stockSplitIdOf,
  withDueSplits,
} from './stock-split-record.ts';
import { careIdOf, date, dollar, fund, gold, stock, without } from './test-support.ts';
import { foldTrades } from './trade-fold.ts';
import { addTrade, removeTrade, replaceTrade, type TradeInput } from './trade-record.ts';

const TODAY = date('2026-12-30');
const ON = date('2026-12-15');
const NOW = Date.parse('2026-12-30T03:00:00Z');
const at = { today: TODAY, now: NOW };
const ONE_TO_FIVE: StockSplitInput = { on: ON, from: 1, to: 5 };
const [A, B] = [careIdOf(1), careIdOf(2)];

/** ないと困るもの */
function must<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('missing');
  return value;
}
function done(changed: Product | string): Product {
  if (typeof changed === 'string') throw new Error(changed);
  expect(parseProduct(JSON.stringify(changed)).status).toBe('editable');
  return changed;
}
const split = (product: Product, input: Partial<StockSplitInput> = {}): Product =>
  done(addStockSplit(product, { ...ONE_TO_FIVE, ...input }, at));
const traded = (product: Product, input: Partial<TradeInput>): Product =>
  done(
    addTrade(
      product,
      {
        ...{ id: careIdOf(100), lotId: A, on: date('2026-11-01'), kind: 'buy' },
        ...{ quantity: 100, price: 3000, ...input },
      },
      NOW,
    ),
  );
function merged(base: Product | null, mine: Product, theirs: Product): Product {
  const result = mergeProducts({ base, mine, theirs });
  if (result.status !== 'merged') throw new Error(JSON.stringify(result));
  return done(result.product);
}
const held = (product: Product) =>
  heldLots(product).map(({ quantity, average }) => ({ quantity, average }));
const costs = (product: Product) =>
  heldLots(product).map((lot) => lotFigures(product, lot, undefined).cost);

/** v0.6.0 の読み方。分割を知らず、写しをふつうの売買と値段として読む */
const asBefore = (product: Product): Product => ({
  ...without(product, 'stockSplits'),
  ...(product.trades && {
    trades: product.trades.map((trade) => (isSplitCopy(trade) ? without(trade, 'from') : trade)),
  }),
  ...(product.quotes && { quotes: product.quotes.map((quote) => without(quote, 'carried')) }),
});

describe('分割と併合を当てる', () => {
  it('全員の数と平均の買値が直り、買った額は変わらない', () => {
    const after = split(stock);
    expect(held(after)).toEqual([
      { quantity: 5000, average: 400 },
      { quantity: 2500, average: 480 },
    ]);
    expect(costs(after)).toEqual(costs(stock));
  });

  it('割り切れない比率でも、買った額が変わらない', () => {
    const after = split(stock, { from: 2, to: 3 });
    expect(held(after)[0]).toEqual({ quantity: 1500, average: 1333.3333 });
    expect(costs(after)).toEqual(costs(stock));
  });

  it('後から足した、分割より前の買い増しも合う', () => {
    const [late, early] = [
      traded(split(stock), { quantity: 100, price: 3000 }),
      split(traded(stock, { quantity: 100, price: 3000 })),
    ];
    expect(held(late)).toEqual(held(early));
    expect(held(late)[0]?.quantity).toBe(5500);
  });

  it('分割の日の売買は、後の数として当てる', () => {
    const after = traded(split(stock), { on: ON, quantity: 100, price: 500 });
    expect(held(after)[0]?.quantity).toBe(5100);
    expect(held(asBefore(after))[0]?.quantity).toBe(5100);
  });

  it('何度分割しても合う', () => {
    const twice = split(split(stock, { on: date('2026-06-01'), to: 2 }), { to: 3 });
    expect(held(twice)[0]).toEqual({ quantity: 6000, average: 333.3333 });
    expect(costs(twice)).toEqual(costs(stock));
    expect(held(split(split(stock), { on: date('2026-06-01'), to: 2 }))[0]?.quantity).toBe(10_000);
  });

  it('併合の端数は切り捨て、証券会社の数を入れれば、それを使う', () => {
    const odd = done(replaceLot(stock, { ...must(stock.lots?.[0]), quantity: 1005 }, NOW));
    const merge = { from: 10, to: 1 };
    expect(held(split(odd, merge))[0]?.quantity).toBe(100);
    const counted = split(odd, { ...merge, lots: [{ id: A, quantity: 101 }, { id: B }] });
    expect(held(counted)[0]?.quantity).toBe(101);
    // 前の売買が変われば、比率で計算し直す
    expect(held(traded(counted, { quantity: 10 }))[0]?.quantity).toBe(101);
    expect(held(traded(counted, { quantity: 20 }))[0]?.quantity).toBe(102);
    expect(
      addStockSplit(odd, { ...ONE_TO_FIVE, ...merge, lots: [{ id: A, quantity: 90 }] }, at),
    ).toBe('far-count');
  });

  it('併合で 0 株になっても、前の版で読める', () => {
    const few = done(replaceLot(stock, { ...must(stock.lots?.[1]), quantity: 5 }, NOW));
    const after = split(few, { from: 10, to: 1 });
    expect(held(after)[1]?.quantity).toBe(0);
    expect(held(asBefore(after))[1]?.quantity).toBe(0);
  });

  it('外した持ち分には当てず、画面で分かる', () => {
    const after = split(stock, { lots: [{ id: A }] });
    expect(held(after).map(({ quantity }) => quantity)).toEqual([5000, 500]);
    expect(lotsLeftOut(after, must(after.stockSplits?.[0])).map(({ id }) => id)).toEqual([B]);
  });

  it('分割の後に買った持ち分には当てない', () => {
    const late = done(
      addLot(stock, { id: careIdOf(3), quantity: 70, cost: 500, boughtOn: ON }, NOW),
    );
    expect(held(split(late))[2]?.quantity).toBe(70);
  });

  it('分割の後に売っていて、戻すと足りなくなるなら断る', () => {
    const sold = traded(split(stock), { on: date('2026-12-20'), kind: 'sell', quantity: 3000 });
    expect(removeStockSplit(sold, stockSplitIdOf(ON), at)).toBe('not-enough');
    expect(replaceStockSplit(sold, stockSplitIdOf(ON), { ...ONE_TO_FIVE, to: 2 }, at)).toBe(
      'not-enough',
    );
  });

  it('消すと、写しも残さず、元に戻る', () => {
    const planned: Product = {
      ...stock,
      dividends: [{ id: careIdOf(51), amount: 42.5, month: 6, checkedAt: 1 }],
    };
    const back = done(removeStockSplit(split(planned), stockSplitIdOf(ON), at));
    expect(back).toEqual({ ...planned, editedAt: NOW });
  });

  it('出せない種類と、使えない比率と、近い日付を断る', () => {
    expect(addStockSplit(gold, ONE_TO_FIVE, at)).toBe('invalid');
    for (const [from, to] of [
      [1, 1],
      [0, 5],
      [1, 10_001],
      [1.5, 2],
    ] as const) {
      expect(splitRatio(from, to)).toBeUndefined();
    }
    expect(splitRatio(100, 250)).toEqual({ from: 2, to: 5 });
    expect(addStockSplit(split(stock), ONE_TO_FIVE, at)).toBe('exists');
    expect(addStockSplit(split(stock), { ...ONE_TO_FIVE, on: addDays(ON, 5) }, at)).toBe(
      'too-close',
    );
  });

  it('写しの売買は、直すことも消すこともできない', () => {
    const after = split(stock);
    const copy = must(after.trades?.find(isSplitCopy));
    expect(removeTrade(after, copy.id, NOW)).toBe('changed');
    expect(replaceTrade(after, { ...copy, kind: 'adjust', quantity: 1 }, NOW)).toBe('changed');
  });

  it('ドル建ての、円の買った額も変わらない', () => {
    const [before, after] = [dollar, split(dollar)].map(
      (product) =>
        lotFigures(product, heldLot(product, must(product.lots?.[0])), undefined, 15_500).cost,
    );
    expect(after).toEqual(before);
    const [copy] = asBefore(split(dollar)).trades ?? [];
    expect(copy).toMatchObject({ quantity: 50, cost: 20.1, usdSen: 15_000 });
  });

  it('投資信託の口数は、1 口まで切り捨て、分配金をもらえる口数にも効く', () => {
    const after = split(fund, { from: 3, to: 1 });
    expect(held(after).map(({ quantity }) => quantity)).toEqual([33_333, 66_666]);
    expect(heldBefore(after, must(after.lots?.[1]), ON)).toBe(66_666);
    expect(heldBefore(after, must(after.lots?.[1]), addDays(ON, -1))).toBe(200_000);
  });
});

describe('古い売買のまとめ', () => {
  const trades = (count: number, from: string): Trade[] =>
    Array.from({ length: count }, (_, index) => ({
      ...{ id: careIdOf(200 + index + (from > '2026-06' ? 50 : 0)), lotId: A, kind: 'buy' },
      ...{ on: addDays(date(from), index), quantity: 7, price: 1000 + index },
    }));

  it('分割をまたいでまとめず、数も買値も変わらない', () => {
    const full: Product = {
      ...stock,
      trades: [...trades(10, '2026-01-05'), ...trades(10, '2026-12-16')],
    };
    const after = split(full);
    const folded = foldTrades(after, 2);
    expect(folded.tradeSums).toHaveLength(2);
    expect(held(folded)).toEqual(held(after));
    expect(held(asBefore(folded))).toEqual(held(after));
  });

  it('まとめた合計の途中の日なら断る', () => {
    const folded = foldTrades({ ...stock, trades: trades(10, '2026-01-05') }, 2);
    expect(addStockSplit(folded, { ...ONE_TO_FIVE, on: date('2026-01-08') }, at)).toBe('in-folded');
  });
});

describe('値段', () => {
  const EX = date('2026-12-11');

  it('東京の株は 2 営業日前、海外の株は効力の日から、後の値段', () => {
    expect(splitPriceDay(stock, { on: ON })).toBe(EX);
    expect(splitPriceDay(dollar, { on: ON })).toBe(ON);
    expect(splitPriceDay({ asset: { type: 'etf', code: '0000' } }, { on: ON })).toBe(EX);
    expect(splitPriceDay({ asset: { type: 'etf', code: 'ZZZ' } }, { on: ON })).toBe(ON);
  });

  it('分割の前の値段しかなければ、比率で直して使い、後の値段が入れば、それを使う', () => {
    const old: Product = { ...stock, quotes: [{ on: addDays(EX, -1), price: 2500, checkedAt: 1 }] };
    const after = split(old);
    expect(latestQuote(after, TODAY)).toMatchObject({ on: addDays(EX, -1), price: 500 });
    const next = done(setQuote(after, { on: EX, price: 510, checkedAt: 5 }, NOW));
    expect(latestQuote(next, TODAY)?.price).toBe(510);
    expect(quotesOf(next, TODAY).map(({ price }) => price)).toEqual([500, 510]);
    // 入れた値段は、そのまま
    expect(enteredQuotes(next).map(({ price }) => price)).toEqual([2500, 510]);
  });

  it('権利落ち日から効力が出る日までは、前の数に合わせて見せる', () => {
    const coming = done(addStockSplit(stock, { ...ONE_TO_FIVE, on: date('2027-01-04') }, at));
    const priced = done(setQuote(coming, { on: TODAY, price: 530, checkedAt: 5 }, NOW));
    expect(splitPriceDay(stock, { on: date('2027-01-04') })).toBe(date('2026-12-29'));
    expect(latestQuote(priced, TODAY)?.price).toBe(2650);
    expect(held(priced)[0]?.quantity).toBe(1000);
    const [due, day] = [withDueSplits(priced, date('2027-01-04')), date('2027-01-04')];
    expect(latestQuote(due, day)?.price).toBe(530);
    expect(held(due)[0]?.quantity).toBe(5000);
  });

  it('新しい値段は、同じ日の単位の、前の値段と比べる', () => {
    const old: Product = { ...stock, quotes: [{ on: addDays(EX, -1), price: 2500, checkedAt: 1 }] };
    const after = split(old);
    expect(quoteToCompare(after, TODAY, TODAY)?.price).toBe(500);
    expect(quoteToCompare(after, addDays(EX, -2), TODAY)?.price).toBe(2500);
  });

  it('値段の記録の値段も、同じに直す', () => {
    const sheet = must(
      withSheetPrices(
        newPriceSheet(2026, NOW),
        [
          {
            ...{ id: 'a', unit: must(priceUnit(stock.asset)) },
            quote: { on: date('2026-12-08'), price: 3000, checkedAt: 1_796_700_000_000 },
          },
        ],
        { name: 'お手伝い' },
        NOW,
      ),
    );
    const old: Product = {
      ...stock,
      quotes: [{ on: date('2026-11-28'), price: 2500, checkedAt: 1 }],
    };
    const shown = withSheets(old, ['a'], [sheet]);
    const after = done(addStockSplit(old, ONE_TO_FIVE, { ...at, shown }));
    expect(latestQuote(withSheets(after, ['a'], [sheet]), TODAY)?.price).toBe(600);
    // 前の版に渡す値段も、値段の記録の新しいほうから作る
    expect(latestQuote(asBefore(after), TODAY)?.price).toBe(600);
  });
});

describe('分割かもしれない値段', () => {
  const { asset } = stock;
  const last = { on: date('2026-12-25'), price: 1000 };
  const isDoubtful = (price: number, on = '2026-12-28', from = last) =>
    mayBeSplit(asset, from, { on: date(on), price });

  it('1:2 と 2:3 に近い値段で気づく', () => {
    for (const price of [500, 460, 540, 667, 640, 1500, 2000]) expect(isDoubtful(price)).toBe(true);
  });
  it('ふつうの値動きでは断らない', () => {
    for (const price of [701, 750, 800, 1000, 1300, 1400]) expect(isDoubtful(price)).toBe(false);
    expect(isDoubtful(667, '2027-01-20')).toBe(false);
    expect(isDoubtful(500, '2027-03-20')).toBe(false);
    expect(isDoubtful(67, '2026-12-28', { ...last, price: 100 })).toBe(false);
    expect(mayBeSplit(gold.asset, last, { on: TODAY, price: 500 })).toBe(false);
  });
});

describe('先の日付', () => {
  const day = date('2027-01-15');
  const planned = done(addStockSplit(stock, { ...ONE_TO_FIVE, on: day }, at));

  it('その日までは変わらず、前の版にも写しを書かない', () => {
    expect(held(planned)).toEqual(held(stock));
    expect(asBefore(planned)).toEqual({ ...stock, editedAt: NOW });
    expect(withDueSplits(planned, TODAY)).toBe(planned);
  });
  it('その日が来たら当て、同じ数を後から入れても 1 回分になる', () => {
    const due = withDueSplits(planned, day);
    expect(held(due)[0]?.quantity).toBe(5000);
    expect(withDueSplits(due, day)).toBe(due);
  });
  it('消すことも、日付を直すこともできる', () => {
    expect(removeStockSplit(planned, stockSplitIdOf(day), at)).toEqual({ ...stock, editedAt: NOW });
    const moved = done(
      replaceStockSplit(planned, stockSplitIdOf(day), { ...ONE_TO_FIVE, on: addDays(day, 1) }, at),
    );
    expect(moved.stockSplits).toEqual([
      { id: stockSplitIdOf(addDays(day, 1)), on: addDays(day, 1), from: 1, to: 5 },
    ]);
  });
});

describe('配当と優待', () => {
  const planned: Product = {
    ...stock,
    dividends: [
      { id: careIdOf(51), amount: 40, month: 6, checkedAt: Date.parse('2026-12-01T00:00:00Z') },
      { id: careIdOf(52), amount: 8, month: 12, checkedAt: Date.parse('2026-12-20T00:00:00Z') },
    ],
    dividendLog: [{ id: careIdOf(53), on: date('2026-06-10'), amount: 40, received: 31_000 }],
    benefits: [
      { id: careIdOf(55), name: '食事券', kind: 'amount', months: [3], steps: [{ quantity: 100 }] },
    ],
  };

  it('分割の前に確かめた予定だけを直し、入った配当と優待は変えない', () => {
    const after = split(planned);
    expect(after.dividends?.map(({ amount }) => amount)).toEqual([8, 8]);
    expect(after.dividendLog).toEqual(planned.dividendLog);
    expect(after.benefits).toEqual(planned.benefits);
    expect(split(planned, { keepsDividends: true }).dividends).toEqual(planned.dividends);
  });

  it('優待の条件を、確かめるまで知らせる', () => {
    const after = split(planned);
    expect(needsBenefitCheck(after)).toBe(true);
    expect(needsBenefitCheck(done(markSplitBenefits(after, NOW)))).toBe(false);
    expect(needsBenefitCheck(split(stock))).toBe(false);
  });

  it('エージェントが足した分割に印を付け、写しには付けない', () => {
    const marked = editedByAgent(stock, split(stock), 'お手伝い', NOW);
    expect(uncheckedItems(marked)).toEqual([`stockSplit:${stockSplitIdOf(ON)}`]);
  });
});

describe('2 台で直す', () => {
  it('同じ分割を入れても、1 回分になる', () => {
    expect(held(merged(stock, split(stock), split(stock)))[0]?.quantity).toBe(5000);
  });
  it('違う日付で入れても、1 回分になる', () => {
    const after = merged(stock, split(stock), split(stock, { on: addDays(ON, 2) }));
    expect(after.stockSplits).toHaveLength(1);
    expect(held(after)[0]?.quantity).toBe(5000);
  });
  it('比率が違えば聞く', () => {
    const versions = { base: stock, mine: split(stock), theirs: split(stock, { to: 2 }) };
    const result = mergeProducts(versions);
    expect(result).toMatchObject({ status: 'conflicted', conflicts: [{ item: 'stockSplit' }] });
    const chosen = mergeProducts(versions, { [`stockSplit:${stockSplitIdOf(ON)}`]: 'mine' });
    if (chosen.status !== 'merged') throw new Error(chosen.status);
    expect(held(chosen.product)[0]?.quantity).toBe(5000);
    expect(held(asBefore(chosen.product))[0]?.quantity).toBe(5000);
  });
  it('片方が分割し、もう片方が前の買い増しを足しても合う', () => {
    const [mine, theirs] = [split(stock), traded(stock, { quantity: 100 })];
    for (const after of [merged(stock, mine, theirs), merged(stock, theirs, mine)]) {
      expect(held(after)).toEqual(held(split(theirs)));
      expect(held(asBefore(after))).toEqual(held(after));
    }
  });
  it('予定を片方だけが当て、もう片方が配当を直しても、聞かずに合わせる', () => {
    const planned: Product = {
      ...done(addStockSplit(stock, { ...ONE_TO_FIVE, on: date('2027-01-15') }, at)),
      dividends: [{ id: careIdOf(51), amount: 40, month: 6, checkedAt: 1 }],
    };
    const mine = withDueSplits(planned, date('2027-01-15'));
    const theirs: Product = {
      ...planned,
      dividends: [{ id: careIdOf(51), amount: 40, month: 7, checkedAt: 1 }],
    };
    const after = merged(planned, mine, theirs);
    expect(after.dividends).toEqual([{ id: careIdOf(51), amount: 8, month: 7, checkedAt: 1 }]);
    expect(held(after)[0]?.quantity).toBe(5000);
  });
  it('当てた持ち分の違いは合わせ、入れた数が違えば聞く', () => {
    const [one, two] = [{ lots: [{ id: A }] }, { lots: [{ id: B }] }];
    const both = merged(stock, split(stock, one), split(stock, two));
    expect(held(both).map(({ quantity }) => quantity)).toEqual([5000, 2500]);
    const counted = (quantity: number) =>
      split(stock, { from: 3, to: 1, lots: [{ id: A, quantity }] });
    expect(
      mergeProducts({ base: stock, mine: counted(334), theirs: counted(332.5) }),
    ).toMatchObject({ status: 'conflicted' });
  });
});

describe('前の版 (v0.6.0) で読む', () => {
  const old: Product = {
    ...stock,
    quotes: [{ on: date('2026-11-28'), price: 2500, checkedAt: 1 }],
  };

  it('数・買値・値段が、新しい版と同じになる', () => {
    const after = split(traded(old, { quantity: 33, price: 2777 }));
    expect(held(asBefore(after))).toEqual(held(after));
    expect(latestQuote(asBefore(after), TODAY)?.price).toBe(latestQuote(after, TODAY)?.price);
  });
  it('前の版が後の売買と値段を足しても合う', () => {
    const before = asBefore(split(old));
    const written = {
      ...split(old),
      trades: must(
        traded(before, { on: date('2026-12-20'), quantity: 500, price: 510 }).trades,
      ).map((trade) => (trade.id.startsWith('ffff') ? { ...trade, from: 'stock-split' } : trade)),
    };
    expect(held(written)[0]?.quantity).toBe(5500);
    expect(tradeRows(written, must(written.lots?.[0]))).toHaveLength(2);
  });
  it('前の版が写しの日の値段を入れ直せば、本物として使う', () => {
    const after = split(old);
    const written: Product = {
      ...after,
      quotes: must(after.quotes).map((quote) =>
        quote.on === ON ? { ...quote, price: 480, checkedAt: 9 } : quote,
      ),
    };
    expect(latestQuote(written, TODAY)?.price).toBe(480);
  });
});
