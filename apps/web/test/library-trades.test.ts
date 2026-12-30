// 売買の記録の入力と、保存と、書き出し (docs/assets.md の A-5)。中身は架空のもの
import {
  addTrade,
  type Asset,
  type CalendarDate,
  type Conflict,
  heldLots,
  type Lot,
  addedByAgent,
  MAX_TRADES,
  mergeProducts,
  type Product,
  type Trade,
  type TradeKind,
} from '@torisetsu/domain/library';
import { describe, expect, it } from 'vitest';
import {
  goldPurchases,
  splittableLots,
  toSplitPlan,
} from '../src/contexts/library/application/asset-input.ts';
import { hasLotOf, listAssets } from '../src/contexts/library/application/assets.ts';
import { dividendRows } from '../src/contexts/library/application/dividends.ts';
import { createEntries } from '../src/contexts/library/application/entries.ts';
import {
  canEditTrade,
  previewTrade,
  seenTrades,
  toTrade,
  tradeFields,
  tradeMarks,
} from '../src/contexts/library/application/trade-input.ts';
import { exportProducts } from '../src/contexts/library/application/export.ts';
import type { ProductEntry } from '../src/contexts/library/index.ts';
import {
  shorteningText,
  showsAmount,
  sideText,
  uncheckedText,
} from '../src/contexts/library/ui/messages.ts';
import { isForm, newTradePath, routeOf, tradePath } from '../src/contexts/library/ui/navigation.ts';
import { exportedBy, personalOnly } from './support/library.ts';

const day = (text: string) => text as CalendarDate;
const TODAY = day('2026-12-28');
const PRODUCT_ID = '11111111-1111-4111-8111-111111111111';
const id = (number: number) => String(number).padStart(12, '0');
const STOCK: Asset = { type: 'stock-jp', code: '0000' };
const GOLD: Asset = { type: 'gold' };
const LOT: Lot = {
  ...{ id: id(1), holder: 'はると', quantity: 100, cost: 1000 },
  boughtOn: day('2020-01-06'),
};
const BAR: Lot = { id: id(1), quantity: 3, weight: 1000, cost: 4000 };
type Known = Trade & { readonly kind: TradeKind };
const trade = (number: number, part: Partial<Known> = {}): Known => ({
  ...{ id: id(100 + number), lotId: id(1), on: day('2026-01-05'), quantity: 100 },
  kind: 'buy',
  ...{ price: 2000 },
  ...part,
});
const asset = (part: Partial<Product> = {}): Product => ({
  ...{ format: 1, kind: 'asset', name: 'ほしぞら自動車', asset: STOCK, lots: [LOT] },
  ...{ warranties: [], documents: [], editedAt: 1 },
  ...part,
});
const entry = (product: Product): ProductEntry => ({
  ...{ id: 'p', vaultId: 'mine', createdBy: null, version: 1, generation: 1, locked: null },
  ...{ waiting: null, unsentFiles: [], expired: [], deletedAt: null, product },
});
const fields = (part = {}) => ({
  ...{ kind: 'buy' as const, on: '2026-01-05', quantity: '100', price: '2,000' },
  usdRate: 'kept' as const,
  ...part,
});
const NEW = { id: id(101), lotId: id(1) };

function device(start: Product) {
  const held = { product: start };
  const entries = createEntries({
    amend: (_id, decide) => {
      const decided = decide(held.product);
      if (typeof decided === 'string') return Promise.resolve(decided);
      held.product = decided;
      return Promise.resolve(null);
    },
    now: () => 5,
  });
  return { held, entries };
}
const seenIn = (product: Product) => {
  const seen = seenTrades(product, id(1));
  if (!seen) throw new Error('持ち分がない');
  return seen;
};
const heldIn = (product: Product) =>
  heldLots(product).map(({ quantity, average }) => [quantity, average]);

describe('入力', () => {
  it('買い増しと、売ったことと、実際の数を読む', () => {
    expect(toTrade(NEW, fields(), asset(), TODAY)).toEqual(trade(1));
    expect(toTrade(NEW, fields({ kind: 'sell', price: '' }), asset(), TODAY)).toEqual({
      ...NEW,
      ...{ on: '2026-01-05', kind: 'sell', quantity: 100 },
    });
    // 実際の数に合わせるときの額は、値段でなく、平均の買値
    expect(toTrade(NEW, fields({ kind: 'adjust' }), asset(), TODAY)).toEqual({
      ...NEW,
      ...{ on: '2026-01-05', kind: 'adjust', quantity: 100, cost: 2000 },
    });
  });

  it.each([
    ['on', { on: '' }],
    ['on', { on: '2026-12-29' }],
    ['quantity', { quantity: '' }],
    ['quantity', { quantity: '0' }],
    ['quantity', { quantity: '1.00001' }],
    ['price', { price: '高い' }],
    ['price', { price: '-1' }],
  ])('%s を直してもらう: %o', (mistake, part) => {
    expect(toTrade(NEW, fields(part), asset(), TODAY)).toBe(mistake);
  });

  it('金は、本数で入れる', () => {
    const bars = asset({ asset: GOLD, lots: [BAR] });
    expect(toTrade(NEW, fields({ quantity: '1.5' }), bars, TODAY)).toBe('quantity');
    expect(toTrade(NEW, fields({ quantity: '2' }), bars, TODAY)).toMatchObject({ quantity: 2 });
  });

  it('触っていない欄は、範囲を外れた値でも残す', () => {
    const odd = trade(1, { quantity: -3, on: day('2027-05-05'), from: 'plan' });
    expect(toTrade(odd, tradeFields(odd, TODAY), asset(), TODAY, odd)).toEqual(odd);
  });
});

describe('保存', () => {
  it('買い増して、一部を売り、直して、消す', async () => {
    const { held, entries } = device(asset());
    expect(await entries.addTrade('p', seenIn(held.product), trade(1))).toBeNull();
    const sold = trade(2, { kind: 'sell', quantity: 50, price: 3000, on: day('2026-02-05') });
    expect(await entries.addTrade('p', seenIn(held.product), sold)).toBeNull();
    expect(heldIn(held.product)).toEqual([[150, 1500]]);

    expect(await entries.editTrade('p', sold, { ...sold, quantity: 250 })).toBe('not-enough');
    expect(await entries.editTrade('p', sold, { ...sold, quantity: 60 })).toBeNull();
    expect(heldIn(held.product)).toEqual([[140, 1500]]);
    expect(await entries.removeTrade('p', trade(1))).toBeNull();
    expect(heldIn(held.product)).toEqual([[40, 1000]]);
  });

  it('見せていた後に売買が増えていたら断る。2 つのタブで押しても、1 回分になる', async () => {
    const { held, entries } = device(asset());
    const seen = seenIn(held.product);
    expect(await entries.addTrade('p', seen, trade(1))).toBeNull();
    expect(await entries.addTrade('p', seen, trade(2))).toBe('changed');
    expect(await entries.editTrade('p', trade(1, { price: 1 }), trade(1))).toBe('changed');
    expect(held.product.trades).toHaveLength(1);
  });

  it('保存する前に、その後の数と、売ったときの差が分かる', () => {
    const product = asset({ trades: [trade(1)] });
    const sold = trade(2, { kind: 'sell', quantity: 50, price: 3000 });
    const preview = previewTrade(product, sold, true, [], TODAY);
    expect(preview).toMatchObject({ lot: { quantity: 150, average: 1500 }, gain: 75_000 });
    expect(previewTrade(product, { ...sold, quantity: 201 }, true, [], TODAY)).toBe('not-enough');
    expect(previewTrade({ ...product, format: 2 }, sold, true, [], TODAY)).toBeUndefined();
  });

  it('買い増した金を分割しても、買った額と重さが変わらず、手に入れた流れに 1 回ずつ出る', async () => {
    const bought = trade(1, { quantity: 1, weight: 1000, price: 7000 });
    const start = asset({ asset: GOLD, lots: [BAR], trades: [bought] });
    const { held, entries } = device(start);
    const [lot] = splittableLots(start);
    if (!lot) throw new Error('分割できない');
    expect(lot).toMatchObject({ quantity: 4, average: 4750 });
    const plan = toSplitPlan(
      { id: lot.id, on: '2026-03-05', shop: '', count: '2', weight: '100', into: '20', fee: '' },
      lot,
      TODAY,
    );
    if (typeof plan === 'string') throw new Error(plan);
    expect(await entries.splitLot('p', lot.start, plan)).toBeNull();
    const total = (product: Product) => {
      const { rows } = listAssets([entry(product)], [], TODAY, false, []);
      return rows[0]?.total.cost;
    };
    expect(total(held.product)).toBe(19_000_000);
    expect(total(held.product)).toBe(total(start));
    expect(goldPurchases(held.product).map((each) => each.lot.quantity)).toEqual([3, 1]);
    expect(goldPurchases(held.product)[1]).toMatchObject({ tradeId: bought.id });
    // 分割に出した分は、ここでは直せない
    expect(held.product.trades?.map((each) => canEditTrade(held.product, each))).toEqual([
      true,
      false,
    ]);

    const received = held.product.lots?.[1];
    if (!received) throw new Error('分割した分がない');
    expect(await entries.undoSplit('p', received)).toBeNull();
    expect(held.product.lots).toEqual([BAR]);
    expect(held.product.trades).toEqual([bought]);
  });
});

describe('見せるもの', () => {
  const sold = asset({ trades: [trade(1, { kind: 'sell' })] });

  it('売り切ったものは、資産の一覧と配当から外す。持ち分のないものは残す', () => {
    expect(hasLotOf(sold, [])).toBe(false);
    expect(hasLotOf(asset({ lots: [] }), [])).toBe(true);
    const list = listAssets([entry(sold)], [], TODAY, false, []);
    expect(list.rows).toEqual([]);
    expect(dividendRows(list)).toEqual([]);
  });

  it('いまの数と平均の買値で、評価額と差を出す', () => {
    const quotes = [{ on: TODAY, price: 2500, checkedAt: 1 }];
    const product = asset({ trades: [trade(1)], quotes });
    expect(listAssets([entry(product)], [], TODAY, false, []).total).toMatchObject({
      ...{ value: 500_000, cost: 300_000 },
      gain: { amount: 200_000 },
    });
    // 数が合わなければ、入れずに数える
    const bad = asset({ trades: [trade(1, { kind: 'sell', quantity: 101 })], quotes });
    expect(listAssets([entry(bad)], [], TODAY, false, []).total).toMatchObject({ unvalued: 1 });
  });

  it('グラフの印は、買った日と売った日。同じ日は 1 つで、数を合わせた日には付けない', () => {
    const trades = [
      ...[trade(1), trade(2), trade(3, { kind: 'sell', quantity: 1 })],
      ...[trade(4, { kind: 'adjust' }), trade(5, { kind: 'sell', from: 'split' })],
    ];
    expect(tradeMarks(asset({ trades }))).toEqual([
      { on: '2020-01-06', kind: 'buy' },
      { on: '2026-01-05', kind: 'buy' },
      { on: '2026-01-05', kind: 'sell' },
    ]);
  });

  it('入力の画面を、URL で開く', () => {
    const paths = [
      [newTradePath(PRODUCT_ID, id(1)), { screen: 'new-trade', id: PRODUCT_ID, lotId: id(1) }],
      [tradePath(PRODUCT_ID, id(2)), { screen: 'trade', id: PRODUCT_ID, entryId: id(2) }],
    ] as const;
    for (const [path, route] of paths) {
      expect(routeOf(path)).toEqual(route);
      expect(isForm(path)).toBe(true);
    }
    expect(routeOf(`${tradePath(PRODUCT_ID, id(2))}/trade`)).toBeNull();
  });

  it('2 台で同じ売買を直したら、両方を見せる。隠している間は、数も値段も出さない', () => {
    const base = asset({ trades: [trade(1)] });
    const side = (part: Partial<Known>) => asset({ trades: [trade(1, part)] });
    const merged = mergeProducts({
      base,
      mine: side({ price: 2100 }),
      theirs: side({ price: 2200 }),
    });
    const conflicts = merged.status === 'conflicted' ? merged.conflicts : [];
    expect(conflicts).toHaveLength(1);
    const [conflict] = conflicts;
    if (!conflict) throw new Error('重なりがない');
    expect(showsAmount(conflict)).toBe(true);
    const shown = sideText(conflict, 'mine', base);
    expect(shown).toContain('買い増した');
    expect(shown).toContain('100 株');
    expect(shown).toContain('2,100円');
    expect(sideText(conflict, 'mine', base, {}, true)).not.toMatch(/100/);
  });

  it('重なった持ち分の数は、売買があれば、始まりの数だと分かる', () => {
    const conflict: Conflict & { readonly key: string } = {
      ...{ item: 'lot', key: `lot:${id(1)}`, mine: LOT, theirs: undefined },
    };
    expect(sideText(conflict, 'mine', asset({ trades: [trade(1)] }))).toContain('始まりは 100 株');
    expect(sideText(conflict, 'mine', asset())).not.toContain('始まり');
  });

  it('エージェントが入れた売買と、大きすぎるときに消すものを伝える', () => {
    expect(uncheckedText(addedByAgent(asset({ trades: [trade(1)] }), '架空', 5))).toContain(
      '売買の記録 1 つ',
    );
    const trades = Array.from({ length: MAX_TRADES }, (_, each) => trade(each));
    expect(shorteningText(asset({ trades }))).toContain('売買の記録');
  });
});

it('CSV には、いまの数と始まりの数と、売買の履歴が入る', async () => {
  let product = asset();
  for (let each = 0; each < MAX_TRADES + 2; each += 1) {
    const month = String((each % 12) + 1).padStart(2, '0');
    const on = day(`${String(2020 + Math.floor(each / 12))}-${month}-10`);
    const next = addTrade(product, trade(each, { on, quantity: 1, price: 1000 }), 1);
    if (typeof next === 'string') throw new Error(next);
    product = next;
  }
  expect(product.tradeSums?.[0]?.count).toBeGreaterThan(1);
  const { json, csv } = await exportedBy(
    exportProducts(personalOnly([{ id: 'p', product }]), 1, () => {
      throw new Error('ファイルはない');
    }),
  );
  expect(json).toContain('tradeSums');
  expect(csv).toContain('162 株');
  expect(csv).toContain('始まりは 100 株');
  expect(csv).toMatch(/買った \d+ 回をまとめた合計/);
  expect(csv).toContain('はると 2025-01-10 買い増した 1 株 値段 1 株 1000 円');
});
