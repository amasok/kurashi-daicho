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
import { addTrade, removeTrade, replaceTrade } from './trade-record.ts';
import { staleItemsOf } from './stale-asset.ts';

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

describe('元の記録より後に、30 個を超えてまとめたとき', () => {
  const full = { ...base, trades: Array.from({ length: 60 }, (_, index) => trade(index)) };

  it('長く離れていた端末が足すか直しても、二重に数えない', () => {
    let server: Product = full;
    for (let index = 0; index < 31; index += 1) server = adding(server, trade(100 + index));
    expect(countOf(merged(full, adding(full, trade(90)), server))).toBe(92);
    const edited = done(replaceTrade(full, { ...trade(0), kind: 'buy', price: 7 }, 3));
    expect(countOf(merged(full, edited, server))).toBe(91);
  });

  it('2 台が違う数をまとめても、数と平均は、まとめないときと同じ', () => {
    for (const [mine, theirs] of [
      [12, 12],
      [12, 20],
      [27, 28],
      [0, 45],
    ] as const) {
      const added = trade(80);
      const product = merged(full, foldTrades(adding(full, added), mine), foldTrades(full, theirs));
      expect(countOf(product)).toBe(61);
      expect(exact(product)).toEqual(exact({ ...full, trades: [...full.trades, added] }));
    }
  });

  it('古い売買を消した端末が多くまとめても、消したものをまとめたものと取り違えない', () => {
    const sized = Array.from({ length: 60 }, (_, index) =>
      trade(index, { quantity: index + 1, price: 1000 }),
    );
    const from = { ...base, trades: sized };
    for (const [removed, mine, theirs] of [
      [1, 26, 27],
      [1, 26, 50],
      [1, 19, 20],
      [30, 0, 0],
    ] as const) {
      const own = foldTrades(done(removeTrade(from, careIdOf(100 + removed), 3)), mine);
      const product = merged(from, own, foldTrades(from, theirs));
      // 相手がまとめていれば残り、まとめていなければ消える
      const isKept = removed < 60 - theirs;
      expect(countOf(product)).toBe(isKept ? 60 : 59);
      expect(heldLots(product)[0]?.quantity).toBe(1000 + 1830 - (isKept ? 0 : removed + 1));
    }
  });

  it('いちばん古い売買の日付を後ろに直してまとめても、二重に数えない', () => {
    const moved = done(replaceTrade(full, { ...trade(0), kind: 'buy', on: addDays(START, 30) }, 3));
    const product = merged(full, foldTrades(moved, 10), foldTrades(full, 50));
    expect(countOf(product)).toBe(60);
    expect(heldLots(product)[0]?.quantity).toBe(1060.006);
  });

  it('3 台で 150 個まで足して何度も合わせても、二重に数えず、抜けない', () => {
    const random = randomOf(77);
    for (let turn = 0; turn < 12; turn += 1) {
      let server: Product = base;
      const devices = [0, 1, 2].map(() => ({ from: server, mine: server }));
      const all: Trade[] = [];
      const sync = (index: number) => {
        const device = devices[index];
        if (!device) throw new Error('ない');
        server = merged(device.from, device.mine, server);
        devices[index] = { from: server, mine: server };
      };
      while (all.length < 150) {
        const index = random(3);
        const device = devices[index];
        if (!device) throw new Error('ない');
        if (random(30) === 0) sync(index);
        else if (random(40) === 0) {
          devices[index] = { ...device, mine: foldTrades(device.mine, 12) };
        } else {
          const added = trade(all.length, { quantity: (random(100_000) + 1) / 10_000 });
          all.push(added);
          devices[index] = { ...device, mine: adding(device.mine, added) };
        }
      }
      for (const index of [0, 1, 2, 0, 1, 2]) sync(index);
      for (const { mine } of devices) {
        expect(countOf(mine), String(turn)).toBe(150);
        expect(exact(mine), String(turn)).toEqual(exact({ ...base, trades: all }));
      }
    }
  });
});

describe('精錬分割と、重なりと、実際の数に合わせること', () => {
  const bars: Product = {
    ...gold,
    lots: [{ id: LOT, quantity: 9, weight: 1000, cost: 1000 }],
  };
  const traded = adding(bars, trade(0, { quantity: 1, price: 1000, weight: 1000 }));
  const split = { id: LOT, on: addDays(START, 50), count: 3, weight: 100, into: 30 };
  const adjusted = (from: Product, index: number, quantity: number): Product => {
    const { id, lotId, on } = trade(index);
    return done(addTrade(from, { id, lotId, on, quantity, kind: 'adjust' }, 5));
  };
  const paid = (product: Product) =>
    assetTotal(heldLots(product).map((lot) => lotFigures(product, lot, undefined))).cost;
  const grams = (product: Product) =>
    heldLots(product).reduce((all, lot) => all + (lot.quantity ?? NaN) * (lot.weight ?? NaN), 0);

  it('片方が分割し、もう片方が分割より前の買い増しを入れても、買った額は減らない', () => {
    const mine = done(splitLot(traded, split, 2));
    const theirs = adding(traded, trade(1, { quantity: 3, price: 3000, weight: 1000 }));
    const product = merged(traded, mine, theirs);
    expect(paid(product)).toBe(paid(theirs));
    expect(grams(product)).toBe(13_000);
  });

  it('分割の日より後に数を合わせていれば、分割も取り消しも断る', () => {
    for (const index of [50, 60]) {
      expect(splitLot(adjusted(traded, index, 10), split, 6)).toBe('adjusted-later');
    }
    const earlier = done(splitLot(adjusted(traded, 49, 10), split, 6));
    expect(grams(earlier)).toBe(10_000);
    for (const from of [traded, bars]) {
      const after = done(splitLot(from, split, 6));
      const received = after.lots?.find((lot) => lot.split);
      if (!received) throw new Error('ない');
      const count = heldLot(after, after.lots?.[0] ?? received).quantity ?? 0;
      expect(undoSplit(adjusted(after, 60, count), received.id, 7)).toBe('adjusted-later');
      expect(grams(done(undoSplit(after, received.id, 7)))).toBe(grams(from));
    }
  });

  it('片方が分割し、もう片方が後の日付で数を合わせたら、どちらかを選んでもらう', () => {
    for (const from of [traded, bars]) {
      const mine = done(splitLot(from, split, 6));
      const theirs = adjusted(from, 60, 9);
      for (const sides of [
        { mine, theirs },
        { mine: theirs, theirs: mine },
      ]) {
        expect(mergeProducts({ base: from, ...sides })).toMatchObject({
          status: 'conflicted',
          conflicts: [{ item: 'trade' }],
        });
      }
      const chosen = mergeProducts(
        { base: from, mine, theirs },
        { [`trade:${careIdOf(160)}`]: 'mine' },
      );
      if (chosen.status !== 'merged') throw new Error(chosen.status);
      expect(grams(chosen.product)).toBe(grams(from));
    }
  });

  it('受け取った分だけを消した後でも、同じ本数からまた分割でき、出した分を消せる', () => {
    const first = done(splitLot(traded, split, 6));
    const received = first.lots?.find((lot) => lot.split);
    if (!received) throw new Error('ない');
    const source = first.trades?.find(({ from }) => from === 'split');
    if (!source) throw new Error('ない');
    expect(removeTrade(first, source.id, 7)).toBe('changed');
    const left = done(removeLot(first, received.id, 7));
    const again = adding(left, trade(55, { quantity: 3, price: 1000, weight: 1000 }));
    const second = done(splitLot(again, { ...split, on: addDays(START, 56) }, 8));
    expect(new Set(second.trades?.map(({ id }) => id)).size).toBe(second.trades?.length);
    expect(grams(second)).toBe(10_000);
    expect(grams(done(removeTrade(left, source.id, 8)))).toBe(10_000);
  });
});

describe('細工した合計', () => {
  const sumOf = (quantity: string) => ({
    ...{ id: careIdOf(900), lotId: LOT, kind: 'buy', from: START, to: START },
    ...{ count: 1, quantity, amount: quantity },
  });

  it('数が 0 の合計があっても、例外にならず、数が合わないものにする', () => {
    const sold = trade(-1, { kind: 'sell', quantity: 1000 });
    const product = done({ ...base, trades: [sold], tradeSums: [sumOf('0')] });
    expect(heldLots(product)[0]?.quantity).toBeUndefined();
    expect(() => staleItemsOf(product, 5, addDays(START, 9))).not.toThrow();
  });

  it('桁がいっぱいの合計に足しても、読める形のままにする', () => {
    const product = { ...base, trades: [trade(1)], tradeSums: [sumOf('9'.repeat(40))] };
    done(foldTrades(product, 0));
  });
});
