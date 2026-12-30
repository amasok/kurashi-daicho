// 配当の一覧と入力を壊しにいく (docs/assets.md の A-3)。値は架空のもの
import {
  type CalendarDate,
  type Dividend,
  type Lot,
  parseCalendarDate,
  type Product,
  setDividends,
} from '@torisetsu/domain/library';
import { describe, expect, it } from 'vitest';
import { listAssets } from '../src/contexts/library/application/assets.ts';
import {
  parseHold,
  planFields,
  seenDividends,
  toPlan,
} from '../src/contexts/library/application/dividend-input.ts';
import {
  dividendRows,
  listYields,
  totalOfRows,
} from '../src/contexts/library/application/dividends.ts';
import type { ProductEntry } from '../src/contexts/library/application/state.ts';
import { sideText } from '../src/contexts/library/ui/messages.ts';

const day = (text: string): CalendarDate => {
  const found = parseCalendarDate(text);
  if (!found) throw new Error(text);
  return found;
};
const TODAY = day('2026-12-29');
const idOf = (number: number): string => number.toString(16).padStart(12, '0');

function random(seed: number) {
  let state = seed;
  return (limit: number) => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value ^= value + Math.imul(value ^ (value >>> 7), 61 | value);
    return ((value ^ (value >>> 14)) >>> 0) % limit;
  };
}

const HOLDERS = [undefined, 'はると', 'みお'];
const entryOf = (name: string, lots: Lot[], part: Partial<Product>): ProductEntry => ({
  ...{ id: name, vaultId: 'mine', createdBy: null, version: 1, generation: 1, locked: null },
  ...{ waiting: null, unsentFiles: [], expired: [], deletedAt: null },
  product: {
    ...{ format: 1, kind: 'asset', name, asset: { type: 'stock-jp' }, lots },
    ...{ warranties: [], documents: [], editedAt: 1 },
    ...part,
  },
});

describe('利回りと、だれの分', () => {
  it('どの人の組み合わせでも、素朴に足して割ったものと合う', () => {
    for (let seed = 1; seed <= 300; seed += 1) {
      const next = random(seed);
      const entries = Array.from({ length: 1 + next(5) }, (_, at) => {
        const lots = Array.from({ length: 1 + next(4) }, (__, lotAt): Lot => {
          const holder = HOLDERS[next(3)];
          return {
            ...{ id: idOf(at * 10 + lotAt), quantity: 1 + next(1000) },
            ...(holder !== undefined && { holder }),
            ...(next(4) !== 0 && { cost: 1 + next(5000) }),
          };
        });
        const dividends: Dividend[] = Array.from({ length: next(3) }, (__, round) => ({
          ...{ id: idOf(round), amount: 1 + next(100), month: 1 + next(12), checkedAt: 1 },
        }));
        const price = 1 + next(5000);
        return entryOf(`銘柄${String(at)}`, lots, {
          dividends,
          ...(next(4) !== 0 && { quotes: [{ on: TODAY, price, checkedAt: 1 }] }),
        });
      });
      const chosen = HOLDERS.filter(() => next(2) === 0).map((name) => name ?? null);
      const rows = dividendRows(listAssets(entries, chosen, TODAY, false, []));
      const total = totalOfRows(rows);

      let [gross, onCost, cost, onValue, value] = [0, 0, 0, 0, 0];
      let [uncosted, unvalued] = [0, 0];
      for (const { product } of entries) {
        for (const lot of product.lots ?? []) {
          if (chosen.length > 0 && !chosen.includes(lot.holder ?? null)) continue;
          if ((product.dividends ?? []).length === 0) continue;
          const paid = (product.dividends ?? []).reduce((s, d) => s + d.amount * lot.quantity, 0);
          gross += paid;
          if (lot.cost === undefined) uncosted += 1;
          if (product.quotes === undefined) unvalued += 1;
          if (lot.cost !== undefined)
            [onCost, cost] = [onCost + paid, cost + lot.cost * lot.quantity];
          const price = product.quotes?.[0]?.price;
          if (price !== undefined) {
            [onValue, value] = [onValue + paid, value + price * lot.quantity];
          }
        }
      }
      const label = `seed ${String(seed)}`;
      expect(total.gross, label).toBe(gross);
      expect([total.uncosted, total.unvalued], label).toEqual([uncosted, unvalued]);
      expect(total.onCost, label).toBe(cost > 0 ? onCost / cost : undefined);
      expect(total.onValue, label).toBe(value > 0 ? onValue / value : undefined);
      expect(listYields(rows, 'all').total.gross, label).toBe(gross);
    }
  });
});

describe('入力', () => {
  const stock = entryOf('ほしぞら自動車', [], {}).product;

  it('全角・区切り・2 月 29 日を読み、暦にない日は断る', () => {
    expect(['３／２９', '3月 29日', '2/29', '１２月３１日'].map(parseHold)).toEqual([
      ...['03-29', '03-29', '02-29', '12-31'],
    ]);
    for (const wrong of ['2/30', '4/31', '13/1', '0/1', '1/0', '329', '2026-03-29', '3月']) {
      expect(parseHold(wrong), wrong).toBeUndefined();
    }
  });

  it('何も直さずに保存すると、範囲を外れた値も含めて、確かめた時刻のほかは変わらない', () => {
    const next = random(5);
    const amounts = [45, 45.5, -1, 0, 0.000001, 1e21];
    const holds = [undefined, '03-29', '02-29', '02-30', 'x'];
    for (let turn = 0; turn < 500; turn += 1) {
      const notice = next(2) === 0 ? [30, 1] : undefined;
      const dividends = Array.from({ length: 1 + next(3) }, (_, at): Dividend => {
        const holdUntil = holds[next(holds.length)];
        return {
          ...{ id: idOf(at), amount: amounts[next(amounts.length)] ?? 1, checkedAt: 1 },
          month: [0, 3, 6.5, 12, 99][next(5)] ?? 1,
          ...(holdUntil !== undefined && { holdUntil, ...(notice && { notice }) }),
        };
      }).sort((a, b) => a.month - b.month);
      const asset = { type: 'stock-jp', ...(next(2) === 0 && { payoutRatio: -5 }) };
      const before = { ...stock, asset, dividends } as Product;
      const seen = seenDividends(before);
      const plan = toPlan(planFields(seen), seen, undefined);
      if (typeof plan === 'string') throw new Error(`${plan} ${JSON.stringify(dividends)}`);
      expect(setDividends(before, plan, 9)).toEqual({
        ...before,
        dividends: dividends.map((each) => ({ ...each, checkedAt: 9 })),
        editedAt: 9,
      });
    }
  });
});

describe('金額を隠した、重なりの文', () => {
  it('予定・入った額・持ち分の、どの項目にも、額と数が出ない', () => {
    const own: Product = {
      ...{ format: 1, kind: 'asset', name: 'ほしぞら自動車', asset: { type: 'stock-jp' } },
      ...{ warranties: [], documents: [], editedAt: 1 },
    };
    const dividend: Dividend = { id: idOf(1), amount: 2468, month: 6, checkedAt: 1 };
    const record = { id: idOf(2), on: TODAY, amount: 3579, received: 41_414 };
    const lot: Lot = { id: idOf(3), quantity: 1357, cost: 4321 };
    for (const conflict of [
      { key: 'd', item: 'dividend', mine: dividend, theirs: dividend },
      { key: 'r', item: 'dividendLog', mine: record, theirs: record },
      { key: 'l', item: 'lot', mine: lot, theirs: lot },
    ] as const) {
      const hidden = sideText(conflict, 'mine', own, own, true).replaceAll(',', '');
      expect(hidden).not.toMatch(/2468|3579|41414|1357|4321/);
      expect(sideText(conflict, 'mine', own, own, false).replaceAll(',', '')).toMatch(
        /2468|3579|1357/,
      );
    }
  });
});
