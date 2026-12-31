// 計算に入れていないものが、どの持ち分のことか (docs/assets.md の「どの持ち分のことか」)。中身もレートも架空のもの
import {
  addTrade,
  type CalendarDate,
  type Lot,
  type Product,
  splitLot,
  type Trade,
} from '@torisetsu/domain/library';
import { describe, expect, it } from 'vitest';
import { keeperOf } from '../src/contexts/library/application/asset-filter.ts';
import { listAssets } from '../src/contexts/library/application/assets.ts';
import { dividendRows, listYields } from '../src/contexts/library/application/dividends.ts';
import {
  canFix,
  costGapOf,
  missingBalances,
  missingLots,
  oldestAssets,
  rateGapOf,
  valueGapOf,
} from '../src/contexts/library/application/missing.ts';
import { gainTaxIn } from '../src/contexts/library/application/gain-tax.ts';
import type { ProductEntry } from '../src/contexts/library/index.ts';

const day = (text: string) => text as CalendarDate;
const TODAY = day('2026-12-29');
const RATES = [
  { on: day('2026-06-01'), sen: 14_000 },
  { on: day('2026-12-28'), sen: 15_000 },
];
const LOT = '000000000001';
const lot = (part: Partial<Lot> = {}): Lot => ({ id: LOT, quantity: 10, ...part });
const entry = (name: string, part: Partial<Product>): ProductEntry => ({
  ...{ id: name, vaultId: 'mine', createdBy: null, version: 1, generation: 1, locked: null },
  ...{ waiting: null, unsentFiles: [], expired: [], deletedAt: null },
  product: {
    ...{ format: 1, kind: 'asset', name, asset: { type: 'stock-jp' } },
    ...{ warranties: [], documents: [], editedAt: 1 },
    quotes: [{ on: TODAY, price: 1000, checkedAt: 1 }],
    ...part,
  },
});
const trade = (index: number, kind: string, part: Partial<Trade>): Trade => ({
  ...{ id: `t${String(index)}`.padEnd(12, '0'), lotId: LOT, kind, quantity: 10 },
  on: day(`2026-06-0${String(index)}`),
  ...part,
});
const only = (each: ProductEntry) => {
  const [row] = listAssets([each], [], TODAY, false, RATES).rows;
  const [first] = row?.lots ?? [];
  if (!first) throw new Error('持ち分がない');
  return { entry: each, lot: first };
};
const DOLLARS = { type: 'stock-foreign', typeChosen: true, currency: 'usd' } as const;

describe('どの持ち分か', () => {
  const entries = [
    entry('みどり銀行', { lots: [lot({ holder: 'みお' }), lot({ id: '2'.repeat(12), cost: 1 })] }),
    entry('あおば電機', { lots: [lot({ holder: 'はると' })], quotes: [] }),
    entry('海の向こうの株', { asset: DOLLARS, lots: [lot({ holder: 'みお', cost: 5 })] }),
  ];
  const listed = (chosen: string[], hidden = false) => {
    const { rows, total } = listAssets(entries, chosen, TODAY, hidden, RATES);
    const found = missingLots(rows, total);
    const names = (lots: typeof found.unvalued) => lots.map(({ entry: { id } }) => id);
    return {
      ...{ unvalued: names(found.unvalued), uncosted: names(found.uncosted) },
      estimated: names(found.estimated),
    };
  };

  it('しぼった分だけを、額によらず名前の順に並べる', () => {
    const all = {
      ...{ unvalued: ['あおば電機'], uncosted: ['あおば電機', 'みどり銀行'] },
      estimated: ['海の向こうの株'],
    };
    expect(listed([])).toEqual(all);
    expect(listed([], true)).toEqual(all);
    expect(listed(['はると'])).toEqual({
      ...{ unvalued: ['あおば電機'], uncosted: ['あおば電機'], estimated: [] },
    });
  });

  it('いちばん古い値段は、その日の値段の銘柄をすべて返す。評価額に使っていないものは返さない', () => {
    const quotes = [{ on: day('2026-12-01'), price: 1, checkedAt: 1 }];
    const list = listAssets(
      [
        entry('い', { lots: [lot()], quotes }),
        entry('あ', { lots: [lot()], quotes }),
        entry('新しい', { lots: [lot()] }),
        entry('数が合わない', { lots: [lot({ quantity: -1 })], quotes }),
      ],
      ...([[], TODAY, false, []] as const),
    );
    expect(list.oldest).toBe('2026-12-01');
    expect(oldestAssets(list).map(({ entry: { id } }) => id)).toEqual(['あ', 'い']);
  });

  it('利回りに入れていないものも、しぼった分だけになる', () => {
    const paying = entry('ほしぞら食品', {
      dividends: [{ id: 'a', amount: 10, month: 6, checkedAt: 1 }],
      lots: [
        lot({ wrapper: 'specific' }),
        lot({ id: '2'.repeat(12), wrapper: 'nisa-growth' }),
        lot({ id: '3'.repeat(12), cost: 900 }),
      ],
    });
    const of = (keeps?: Parameters<typeof listAssets>[5]) =>
      listYields(dividendRows(listAssets([paying], [], TODAY, false, [], keeps)), 'all').uncosted;
    expect(of()).toHaveLength(2);
    const found = of(keeperOf({ filter: {}, query: '成長投資枠' }));
    expect(found.map((each) => each.lot.wrapper)).toEqual(['nisa-growth']);
  });
});

describe('足りないものと、直す所', () => {
  it('買値: はじめの持ち分か、値段のない買い増しへ', () => {
    expect(costGapOf(only(entry('a', { lots: [lot()] })), TODAY)).toEqual({
      lacks: 'cost',
      at: 'lot',
    });
    const added = [
      trade(1, 'buy', { price: 5 }),
      trade(2, 'buy', {}),
      trade(3, 'buy', { price: 5 }),
    ];
    expect(costGapOf(only(entry('a', { lots: [lot({ cost: 1 })], trades: added })), TODAY)).toEqual(
      {
        ...{ lacks: 'cost', on: '2026-06-02', at: { tradeId: added[1]?.id } },
      },
    );
    // はじめの持ち分が先。直すと、次に買い増しの分が出る
    expect(costGapOf(only(entry('a', { lots: [lot()], trades: added })), TODAY).at).toBe('lot');
  });

  it('買値: 全部売った後に買い直していれば、買い直した分へ', () => {
    const trades = [trade(1, 'sell', { price: 5 }), trade(2, 'buy', {})];
    expect(costGapOf(only(entry('a', { lots: [lot()], trades })), TODAY).at).toEqual({
      tradeId: trades[1]?.id,
    });
  });

  it('数が合わなければ「実際の数に合わせる」へ、値段がなければ値段へ', () => {
    const trades = [trade(1, 'sell', { quantity: 99, price: 5 })];
    const sold = only(entry('a', { lots: [lot({ cost: 1 })], trades }));
    expect(costGapOf(sold, TODAY)).toEqual({ lacks: 'count', at: 'adjust' });
    expect(valueGapOf(sold, TODAY)).toEqual({ lacks: 'count', at: 'adjust' });
    expect(valueGapOf(only(entry('a', { lots: [lot()], quotes: [] })), TODAY)).toEqual({
      ...{ lacks: 'price', at: 'quote' },
    });
  });

  it('レート: 日付のない持ち分か、その日のレートのない売買へ', () => {
    const undated = only(entry('a', { asset: DOLLARS, lots: [lot({ cost: 5 })] }));
    expect(rateGapOf(undated, RATES, TODAY)).toEqual({ lacks: 'bought-on', at: 'lot' });
    const trades = [trade(1, 'buy', { price: 5, on: day('2020-01-06') })];
    const traded = only(
      entry('a', { asset: DOLLARS, lots: [lot({ cost: 5, boughtOn: day('2026-06-01') })], trades }),
    );
    // 買った日より前の買い増しも、日付のとおりに出す
    expect(rateGapOf(traded, RATES, TODAY)).toEqual({
      ...{ lacks: 'rate', on: '2020-01-06', at: { tradeId: trades[0]?.id } },
    });
  });

  it('買った後で精錬分割していれば、前の買値は直せないので「実際の数に合わせる」へ。そこで直る', () => {
    const saved = (next: Product | string) => {
      if (typeof next === 'string') throw new Error(next);
      return next;
    };
    const product: Product = {
      ...{ format: 1, kind: 'asset', name: '金', warranties: [], documents: [], editedAt: 1 },
      ...{ asset: { type: 'gold' }, lots: [lot({ weight: 100 })] },
    };
    const input = { id: 'b'.repeat(12), lotId: LOT, quantity: 10 };
    const bought = saved(addTrade(product, { ...input, kind: 'buy', on: day('2026-02-02') }, 1));
    const plan = { id: LOT, count: 1, into: 20, on: day('2026-03-02'), weight: 5 };
    const split = saved(splitLot(bought, plan, 1));
    const source = only(entry('金', split));
    expect(source.lot.id).toBe(LOT);
    expect(costGapOf(source, TODAY).at).toBe('adjust');
    const again = { ...input, id: 'c'.repeat(12), kind: 'adjust', cost: 100, on: TODAY } as const;
    const fixed = entry('金', saved(addTrade(split, again, 2)));
    const { rows, total } = listAssets([fixed], [], TODAY, false, RATES);
    expect(missingLots(rows, total).uncosted.map((each) => each.lot.id)).not.toContain(LOT);
  });

  it('レート: 「実際の数に合わせる」の日は買った日ではないので、その日のレートとは言わない', () => {
    const trades = [trade(1, 'adjust', { cost: 5 })];
    const adjusted = only(entry('a', { asset: DOLLARS, lots: [lot()], trades }));
    expect(rateGapOf(adjusted, RATES, TODAY)).toEqual({
      ...{ lacks: 'average-rate', on: '2026-06-01', at: { tradeId: trades[0]?.id } },
    });
  });

  it('まとめた売買に値段かレートのないものがあれば、「実際の数に合わせる」へ', () => {
    const sum = {
      ...{ id: 'a'.repeat(12), lotId: LOT, kind: 'buy', count: 2, quantity: '20000' },
      ...{ amount: '200000000', from: day('2026-01-05'), to: day('2026-03-05') },
    };
    const priced = { lots: [lot({ cost: 5, usdSen: 14_000 })], tradeSums: [sum] };
    const unpriced = { lots: [lot({ cost: 5 })], tradeSums: [{ ...sum, unpriced: 1 }] };
    expect(costGapOf(only(entry('a', unpriced)), TODAY)).toEqual({
      lacks: 'folded-cost',
      at: 'adjust',
    });
    expect(rateGapOf(only(entry('a', { asset: DOLLARS, ...priced })), RATES, TODAY)).toEqual({
      ...{ lacks: 'folded-rate', at: 'adjust' },
    });
  });
});

it('直せないものと、見るだけの保管庫のものは、直す画面へつながない', () => {
  const vaults = [
    { id: 'mine', canChange: true },
    { id: 'theirs', canChange: false },
  ] as never;
  const mine = entry('a', {});
  expect(canFix({ vaults }, mine, true)).toBe(true);
  expect(canFix({ vaults }, mine, false)).toBe(false);
  expect(canFix({ vaults }, { ...mine, vaultId: 'theirs' }, true)).toBe(false);
  expect(canFix({ vaults }, { ...mine, locked: 'newer' }, true)).toBe(false);
  expect(canFix({ vaults }, entry('a', { disposedOn: TODAY }), true)).toBe(false);
});

describe('現金・預金', () => {
  const account = (name: string, on?: string) => {
    const balances = on === undefined ? [] : [{ on: day(on), amount: 1000, checkedAt: 1 }];
    return entry(name, { format: 5, asset: { type: 'cash' }, quotes: [], balances });
  };

  it('値段や買値の分からない持ち分とは数えず、残高のない口座と、いちばん古い残高の口座を並べる', () => {
    const accounts = [
      account('旅行'),
      account('貯金', '2026-12-01'),
      account('生活費', '2026-12-20'),
    ];
    const stock = entry('みどり銀行', { lots: [lot({ cost: 900 })] });
    const list = listAssets([...accounts, stock], [], TODAY, false, RATES);
    expect(missingLots(list.rows, list.total)).toEqual({
      ...{ unvalued: [], uncosted: [], unrated: [], estimated: [] },
    });
    const { empty, oldest } = missingBalances(list);
    expect([empty, oldest].map((each) => each.map(({ id }) => id))).toEqual([['旅行'], ['貯金']]);
    expect(gainTaxIn(list.rows)).toMatchObject({
      taxed: { gain: 1000 },
      excluded: [],
      unknown: undefined,
    });
    expect(gainTaxIn(listAssets(accounts, [], TODAY, false, RATES).rows)).toBeUndefined();
  });
});
