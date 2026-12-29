// 資産の計算・分割・まとめ方を、壊しにいく (docs/assets.md)。値は架空のもの
import { describe, expect, it } from 'vitest';
import { assetTotal, latestQuote } from './asset.ts';
import { heldLot, lotFigures } from './holding.ts';
import { addLot, removeQuote, replaceLot, setQuote, splitLot, undoSplit } from './asset-record.ts';
import type { CalendarDate } from './calendar-date.ts';
import { mergeProducts } from './merge.ts';
import { type Lot, MAX_QUOTES, parseProduct, type Product, type Quote } from './product.ts';
import { quotesWithin } from './quote-limit.ts';
import { careIdOf, date, gold, stock } from './test-support.ts';

const done = (changed: Product | string): Product => {
  if (typeof changed === 'string') throw new Error(changed);
  return changed;
};
const merged = (base: Product, mine: Product, theirs: Product): Product => {
  const result = mergeProducts({ base, mine, theirs });
  if (result.status !== 'merged') throw new Error(result.status);
  return result.product;
};

/** 同じ乱数の並びを、何度でも作る */
function random(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (state * 48_271) % 2_147_483_647;
    return state % below;
  };
}

describe('円の掛け算', () => {
  const stockOf = (per: number) => ({ asset: { type: 'other', per } });
  const value = (quantity: number, price: number, per = 1) =>
    lotFigures(stockOf(per), heldLot(stockOf(per), { id: careIdOf(1), quantity }), price).value;

  it('小数 4 桁どうしを掛けても、整数の計算と同じになる', () => {
    const next = random(7);
    for (let turn = 0; turn < 3000; turn += 1) {
      const [quantity, price] = [1 + next(2_000_000_000), next(2_000_000_000)];
      const exact = (BigInt(quantity) * BigInt(price) * 2n + 10n ** 8n) / (2n * 10n ** 8n);
      expect(value(quantity / 1e4, price / 1e4)).toBe(Number(exact));
    }
  });

  it('ちょうど半分は切り上げる。小数の計算だと下がる値でも', () => {
    expect(value(100, 1.005)).toBe(101);
    expect(value(3, 0.1666)).toBe(0);
    expect(value(3, 0.1667)).toBe(1);
    expect(value(0.0001, 5000)).toBe(1);
    expect(value(10_000, 0.00005)).toBeUndefined();
  });

  it('範囲の境', () => {
    expect(value(1, 0)).toBe(0);
    expect(value(1, 999_999_999)).toBe(999_999_999);
    expect(value(1, 1_000_000_000)).toBeUndefined();
    expect(value(9_999_999_999, 1)).toBe(9_999_999_999);
    expect(value(10_000_000_000, 1)).toBeUndefined();
    // 正しく表せないほど大きければ、出さない
    expect(value(9_999_999_999, 999_999_999)).toBeUndefined();
    for (const bad of [0, -1, 0.00001, Number.NaN, Number.POSITIVE_INFINITY, 1e300]) {
      expect(value(bad, 100)).toBeUndefined();
      expect(value(1, 100, bad)).toBeUndefined();
    }
    for (const bad of [-1, 0.00001, Number.NaN, Number.POSITIVE_INFINITY, 1e300]) {
      expect(value(1, bad)).toBeUndefined();
    }
  });

  it('範囲外の値を持つ記録は、読めて、計算から外れ、ほかを直しても残る', () => {
    const odd: Lot = { id: careIdOf(7), quantity: -3, cost: 1e300, wrapper: 'later' };
    const record: Product = {
      ...stock,
      lots: [...(stock.lots ?? []), odd],
      quotes: [...(stock.quotes ?? []), { on: date('2026-12-29'), price: -5, checkedAt: 1 }],
    };
    expect(parseProduct(JSON.stringify(record)).status).toBe('editable');
    const price = latestQuote(record, date('2026-12-29'))?.price;
    expect(price).toBe(2650);
    const total = assetTotal(
      (record.lots ?? []).map((lot) => lotFigures(record, heldLot(record, lot), price)),
    );
    expect(total).toMatchObject({ value: 1500 * 2650, unvalued: 1, uncosted: 1 });
    const edited = done(replaceLot(record, { ...odd, holder: 'みお' }, 2000));
    expect(edited.lots?.at(-1)).toEqual({ ...odd, holder: 'みお' });
    expect(edited.quotes).toEqual(record.quotes);
    const added = done(setQuote(record, { on: date('2026-12-20'), price: 1, checkedAt: 2 }, 2000));
    expect(added.quotes).toContainEqual({ on: '2026-12-29', price: -5, checkedAt: 1 });
    expect(added.lots).toEqual(record.lots);
  });
});

describe('精錬分割', () => {
  const costOf = (product: Product) =>
    assetTotal(
      (product.lots ?? []).map((lot) => lotFigures(product, heldLot(product, lot), undefined)),
    ).cost ?? 0;
  const plan = { id: careIdOf(1), on: date('2024-09-03') };

  it('重さと本数と一部の数を変えても、買った額はずれず、取り消すと元に戻る', () => {
    const next = random(11);
    for (let turn = 0; turn < 500; turn += 1) {
      const [quantity, weight, cost] = [1 + next(9), (1 + next(1_000_000)) / 1000, next(1e8) / 1e4];
      const [count, into] = [1 + next(quantity), 1 + next(30)];
      const before: Product = {
        ...gold,
        lots: [{ id: careIdOf(1), quantity, weight, cost }],
      };
      const each = Math.floor((weight * count * 1e4) / into) / 1e4;
      if (each <= 0) continue;
      const after = splitLot(before, { ...plan, count, into, weight: each }, 2000);
      if (typeof after === 'string') throw new Error(`${after} ${String(turn)}`);
      // 持ち分ごとに四捨五入するので、2 つに分かれたときは 1 円まで
      expect(Math.abs(costOf(after) - costOf(before))).toBeLessThanOrEqual(1);
      const id = count === quantity ? careIdOf(1) : (after.lots?.[1]?.id ?? '');
      expect(done(undoSplit(after, id, 3000)).lots).toEqual(before.lots);
    }
  });

  it('持ち分が 20 なら、一部の分割は断り、全部の分割と取り消しはできる', () => {
    let full: Product = gold;
    for (let number = 2; number <= 20; number += 1) {
      full = done(addLot(full, { id: careIdOf(number + 10), quantity: 1, weight: 5 }, 2000));
    }
    expect(splitLot(full, { ...plan, count: 1, into: 10, weight: 100 }, 2000)).toBe('too-many');
    const whole = done(splitLot(full, { ...plan, count: 3, into: 30, weight: 100 }, 2000));
    expect(whole.lots).toHaveLength(20);
    expect(done(undoSplit(whole, careIdOf(1), 3000)).lots).toEqual(full.lots);
  });

  it('分割した後に一部を売ると、残りの分の買った額になる。受け取った数より多くはできない', () => {
    const split = done(splitLot(gold, { ...plan, count: 3, into: 30, weight: 100 }, 2000));
    const [received] = split.lots ?? [];
    if (!received) throw new Error('none');
    const sold = done(replaceLot(split, { ...received, quantity: 7 }, 3000));
    expect(costOf(sold)).toBe(Math.round((4300.5 * 3000 * 7) / 30));
    expect(replaceLot(sold, { ...received, quantity: 31 }, 4000)).toBe('invalid');
  });

  it('受け取った本数より多く持っている記録は、買った額を出さない', () => {
    const split = { on: plan.on, weight: 1000, quantity: 1, into: 10 };
    const lot: Lot = { id: careIdOf(1), quantity: 11, weight: 100, cost: 4000, split };
    expect(lotFigures(gold, heldLot(gold, lot), 20_000)).toEqual({
      value: 22_000_000,
      cost: undefined,
    });
  });
});

describe('値段を別々の端末で足す', () => {
  const dayOf = (offset: number) =>
    new Date(Date.UTC(2023, 0, 1) + offset * 86_400_000).toISOString().slice(0, 10) as CalendarDate;

  it('間引いた後に、もう一度間引いても変わらない', () => {
    const next = random(3);
    for (let turn = 0; turn < 300; turn += 1) {
      const days = new Set(Array.from({ length: 41 + next(80) }, () => next(1500)));
      const quotes = [...days].map((day) => ({ on: dayOf(day), price: 1, checkedAt: day }));
      const once = quotesWithin(quotes);
      expect(once.length).toBeLessThanOrEqual(MAX_QUOTES);
      expect(quotesWithin(once)).toEqual(once);
      expect(quotesWithin([...quotes].reverse())).toEqual(once);
    }
  });

  it('2 台はどちらから合わせても同じ。3 台を順に送っても、新しい 10 個は同じ', () => {
    const next = random(5);
    for (let turn = 0; turn < 300; turn += 1) {
      let base: Product = { ...stock, quotes: [] };
      const write = (product: Product, span: number, at: number) => {
        const quote = { on: dayOf(next(span)), price: next(100), checkedAt: at };
        const written = setQuote(product, quote, at);
        return typeof written === 'string' ? product : written;
      };
      const span = 100 + next(1400);
      for (let each = next(60); each > 0; each -= 1) base = write(base, span, 1);
      const devices = [0, 1, 2].map((device) => {
        let product = base;
        for (let each = next(15); each > 0; each -= 1) {
          product = write(product, span, 10 + next(1000) * 3 + device);
        }
        return product;
      });
      const [a, b, c] = devices as [Product, Product, Product];
      expect(merged(base, a, b).quotes).toEqual(merged(base, b, a).quotes);
      const orders = [
        [a, b, c],
        [a, c, b],
        [b, a, c],
        [b, c, a],
        [c, a, b],
        [c, b, a],
      ] as const;
      const results = orders.map(([first, ...rest]) =>
        rest.reduce((server, mine) => merged(base, mine, server), first),
      );
      // 間引くのは 40 を超えたときだけなので、古い分は、送った順で残り方が変わる
      const recent = (product: Product) => product.quotes?.slice(-10);
      for (const result of results) {
        expect(result.quotes?.length ?? 0).toBeLessThanOrEqual(MAX_QUOTES);
        expect([turn, recent(result)]).toEqual([turn, recent(results[0] as Product)]);
      }
    }
  });

  it('同じ日は、後で確かめたほう。片方が消して片方が入れ直せば、入れ直したほう', () => {
    const on = date('2026-12-28');
    const older = done(setQuote(stock, { on, price: 1, checkedAt: 10 }, 10));
    const newer = done(setQuote(stock, { on, price: 2, checkedAt: 20 }, 20));
    const pick = (product: Product) => product.quotes?.find((quote: Quote) => quote.on === on);
    expect(pick(merged(stock, older, newer))?.price).toBe(2);
    expect(pick(merged(stock, newer, older))?.price).toBe(2);
    expect(pick(merged(stock, removeQuote(stock, on, 30), older))?.price).toBe(1);
  });
});
