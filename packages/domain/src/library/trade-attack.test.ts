// 売買の記録を、壊しにいくテスト (docs/assets.md の「売買の記録」)。値は架空のもの
import { describe, expect, it } from 'vitest';
import { removeLot, splitLot, undoSplit } from './asset-record.ts';
import { assetTotal } from './asset.ts';
import { addDays } from './calendar-date.ts';
import { heldLot, heldLots, lotFigures, tradeRows } from './holding.ts';
import { mergeProducts } from './merge.ts';
import { parseProduct, type Product, type Trade } from './product.ts';
import { careIdOf, date, everything, gold, stock } from './test-support.ts';
import { foldTrades } from './trade-fold.ts';
import { addTrade, replaceTrade } from './trade-record.ts';

const LOT = careIdOf(1);
const START = date('2020-01-10');
const base: Product = { ...stock, lots: [{ id: LOT, quantity: 1000, cost: 100 }] };

function done(changed: Product | string): Product {
  if (typeof changed === 'string') throw new Error(changed);
  expect(parseProduct(JSON.stringify(changed)).status).toBe('editable');
  return changed;
}
const trade = (index: number, part: Partial<Trade> = {}): Trade => ({
  ...{ id: careIdOf(100 + index), lotId: LOT, on: addDays(START, index), kind: 'buy' },
  ...{ quantity: 1.0001, price: 1000.0001 + index, ...part },
});
const adding = (product: Product, each: Trade): Product =>
  done(addTrade(product, { ...each, kind: each.kind as 'buy' }, 2000));
function merged(from: Product, mine: Product, theirs: Product): Product {
  const result = mergeProducts({ base: from, mine, theirs });
  if (result.status !== 'merged') throw new Error(JSON.stringify(result));
  expect(parseProduct(JSON.stringify(result.product)).status).toBe('editable');
  return result.product;
}
const exact = (product: Product) =>
  (product.lots ?? []).map((lot) => {
    const { quantity, unitCost, average } = heldLot(product, lot);
    return { id: lot.id, quantity, average, hasCost: unitCost !== undefined };
  });
const countOf = ({ trades = [], tradeSums = [] }: Product) =>
  trades.length + tradeSums.reduce((all, { count }) => all + count, 0);

/** 種を固定した乱数 */
function randomOf(seed: number) {
  let state = seed;
  return (limit: number): number => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return Math.floor((state / 2_147_483_648) * limit);
  };
}

describe('3 台が、サーバーを挟んで何度も合わせる', () => {
  it('別々に買い増してまとめても、数も平均の買値も、1 台で入れたときと同じ', () => {
    const random = randomOf(23);
    for (let turn = 0; turn < 80; turn += 1) {
      let server: Product = base;
      const devices = [0, 1, 2].map(() => ({ from: server, mine: server }));
      const all: Trade[] = [];
      const sync = (index: number) => {
        const device = devices[index];
        if (!device) throw new Error('ない');
        server = merged(device.from, device.mine, server);
        devices[index] = { from: server, mine: server };
      };
      // 合計に残す ID の数 (30) を超えないように、売買は 24 個まで
      for (let step = 0; step < 60; step += 1) {
        const index = random(3);
        const device = devices[index];
        if (!device) throw new Error('ない');
        const what = random(3);
        if (what === 0 && all.length < 24) {
          const added = trade(all.length, { quantity: (random(100_000) + 1) / 10_000 });
          all.push(added);
          devices[index] = { ...device, mine: adding(device.mine, added) };
        } else if (what === 1) {
          const kept = random((device.mine.trades?.length ?? 0) + 1);
          devices[index] = { ...device, mine: foldTrades(device.mine, kept) };
        } else {
          sync(index);
        }
      }
      for (const index of [0, 1, 2, 0, 1, 2]) sync(index);
      const truth = { ...base, trades: all };
      for (const { mine } of devices) {
        expect(countOf(mine), String(turn)).toBe(all.length);
        expect(exact(mine), String(turn)).toEqual(exact(truth));
      }
    }
  });
});

describe('持ち分の削除と、相手の直し', () => {
  const from = adding(adding(base, trade(1)), trade(2));
  const removed = removeLot(from, LOT, 3000);

  it('消した側には、売買も合計も残らない', () => {
    expect(countOf(removed)).toBe(0);
    expect(countOf(removeLot(foldTrades(from, 1), LOT, 3000))).toBe(0);
  });

  it('片方がまとめた売買を、もう片方が直しても、2 度は数えない', () => {
    const folded = foldTrades(from, 0);
    const edited = done(replaceTrade(from, { ...trade(1), kind: 'buy', price: 7 }, 3500));
    for (const both of [merged(from, folded, edited), merged(from, edited, folded)]) {
      expect(countOf(both)).toBe(2);
      expect(exact(both)).toEqual(exact(from));
    }
  });

  it('相手が売買を直していたら、持ち分も、ほかの売買も戻る', () => {
    const edited = done(replaceTrade(from, { ...trade(1), kind: 'buy', price: 7 }, 3500));
    for (const both of [merged(from, removed, edited), merged(from, edited, removed)]) {
      expect(exact(both)).toEqual(exact(edited));
    }
  });

  it('相手がまとめただけなら、消えたままで、合計も残らない', () => {
    const folded = foldTrades(from, 0);
    for (const both of [merged(from, removed, folded), merged(from, folded, removed)]) {
      expect(both.lots ?? []).toEqual([]);
      expect(countOf(both)).toBe(0);
      expect(both).not.toHaveProperty('tradeFolded');
    }
  });
});

describe('大きい値と、小さい値', () => {
  it('上限に近い値段と 0.0001 の数をまとめて合わせても、誤差が出ない', () => {
    const huge: Product = {
      ...stock,
      lots: [{ id: LOT, quantity: 0.0001, cost: 999_999_998.9999 }],
    };
    const each = (index: number) =>
      trade(index, {
        price: 999_999_998.9999,
        quantity: index % 2 ? 0.0001 : 9_999.9999,
      });
    const trades = Array.from({ length: 20 }, (_, index) => each(index));
    const from = { ...huge, trades };
    const mine = foldTrades(adding(from, each(30)), 3);
    const theirs = foldTrades(adding(from, each(31)), 9);
    const both = merged(from, mine, theirs);
    expect(exact(both)).toEqual(exact({ ...huge, trades: [...trades, each(30), each(31)] }));
    expect(exact(both)).toMatchObject([{ average: 999_999_998.9999 }]);
    // 合計は、1 の位まで合う (0.00000001 を 1 とする整数)
    const whole = (value: number) => BigInt(value.toFixed(4).replace('.', ''));
    const amount = [...trades, each(30), each(31)].reduce(
      (all, { quantity, price = 0 }) => all + whole(quantity) * whole(price),
      0n,
    );
    const left = (both.trades ?? []).reduce(
      (all, { quantity, price = 0 }) => all - whole(quantity) * whole(price),
      amount,
    );
    expect((both.tradeSums ?? []).reduce((all, sum) => all + BigInt(sum.amount), 0n)).toBe(left);
  });
});

describe('金の、買い増しと分割と取り消し', () => {
  const bars: Product = {
    ...gold,
    lots: [{ id: LOT, quantity: 3, weight: 1000, cost: 1000, boughtOn: START }],
  };
  const plan = { id: LOT, on: addDays(START, 50), count: 1, weight: 100, into: 10 };
  const paid = (product: Product) =>
    heldLots(product).reduce(
      (all, lot) => all + (lotFigures(product, lot, undefined).cost ?? NaN),
      0,
    );
  const grams = (product: Product) =>
    heldLots(product).reduce(
      (all, { quantity, weight = 0 }) => all + (quantity ?? NaN) * weight,
      0,
    );

  // 分けた分と残りを 1 つずつ円に丸めるので、4 回分けると数円ずれうる
  it('割り切れない平均で 1 本ずつ分けても、重さは同じで、買った額の違いは丸めの数円まで。逆順に戻せる', () => {
    for (let price = 1001; price < 1200; price += 7) {
      const from = adding(bars, trade(1, { quantity: 4, price: price + 0.0001, weight: 1000 }));
      const steps = [from];
      for (let turn = 0; turn < 4; turn += 1) {
        const last = steps.at(-1) ?? from;
        steps.push(done(splitLot(last, plan, 3000 + turn)));
      }
      for (const each of steps) {
        expect(grams(each)).toBe(7000);
        expect(Math.abs(paid(each) - paid(from))).toBeLessThanOrEqual(2);
      }
      let undone = steps.at(-1) ?? from;
      for (let turn = 3; turn >= 0; turn -= 1) {
        const last = [...(undone.lots ?? [])].reverse().find((lot) => lot.split);
        undone = done(undoSplit(undone, last?.id ?? '', 4000));
        expect(grams(undone)).toBe(7000);
      }
      expect(exact(undone)).toEqual(exact(from));
    }
  });
});

describe('壊れた記録', () => {
  const sum = (part: object) => ({
    ...{ id: careIdOf(90), lotId: LOT, kind: 'buy', from: START, to: START },
    ...{ count: 1, quantity: '10000', amount: '1' },
    ...part,
  });
  const broken: Record<string, Partial<Product>> = {
    知らない種類: { trades: [trade(1, { kind: '配った' })] },
    大きすぎる数: { trades: [trade(1, { quantity: 1e300 })] },
    負の数と値段: { trades: [trade(1, { quantity: -1, price: -1, cost: -1 })] },
    細かすぎる数: { trades: [trade(1, { quantity: 1e-9 })] },
    大きすぎる値段: { trades: [trade(1, { price: 1e300 })] },
    合計が桁の上限: { tradeSums: [sum({ quantity: '9'.repeat(40), amount: '9'.repeat(40) })] },
    合計の回数が変: { tradeSums: [sum({ count: -5, unpriced: 1e300 })] },
    合計の種類が変: { tradeSums: [sum({ kind: 'adjust' })] },
    合計の日が逆: { tradeSums: [sum({ from: date('2030-01-01') })] },
    持ち分のない売買: { trades: [trade(1, { lotId: careIdOf(77) })] },
  };

  it.each(Object.entries(broken))('%s でも、読んで、まとめて、合わせられる', (_, part) => {
    const product = { ...base, ...part };
    expect(parseProduct(JSON.stringify(product)).status).toBe('editable');
    const price = 100;
    expect(() => {
      const lots = heldLots(product);
      assetTotal(lots.map((lot) => lotFigures(product, lot, price)));
      for (const lot of lots) tradeRows(product, lot.start);
      const folded = foldTrades(product, 0);
      mergeProducts({ base: product, mine: folded, theirs: { ...product, note: '相手' } });
      mergeProducts({ base: null, mine: folded, theirs: product });
      removeLot(product, LOT, 3000);
    }).not.toThrow();
  });

  it.each(['大きすぎる数', '負の数と値段', '細かすぎる数', '大きすぎる値段', '知らない種類'])(
    '%s の売買があれば、数は「分からない」にする',
    (name) => {
      const product = { ...base, ...broken[name] };
      expect(heldLots(product).map(({ quantity }) => quantity)).toEqual([undefined]);
    },
  );

  it('桁の多すぎる合計や、同じ ID の売買は、読まない', () => {
    for (const part of [
      { tradeSums: [sum({ quantity: '9'.repeat(41) })] },
      { tradeSums: [sum({ amount: '-1' })] },
      { trades: [trade(1), trade(1)] },
    ]) {
      expect(parseProduct(JSON.stringify({ ...base, ...part })).status).not.toBe('editable');
    }
  });
});

it('資産でない記録を合わせても、売買の項目は増えない', () => {
  const plain = Object.fromEntries(
    Object.entries(everything).filter(([name]) => !name.startsWith('trade')),
  ) as unknown as Product;
  const result = mergeProducts({
    base: plain,
    mine: { ...plain, note: '自分' },
    theirs: { ...plain, name: '相手' },
  });
  if (result.status !== 'merged') throw new Error('重なった');
  const names = Object.keys(result.product).filter((name) => name.startsWith('trade'));
  expect(names).toEqual([]);
});
