// 配当を壊しにいく (docs/assets.md の A-3)。2 台とエージェントの直し、壊れた値、税引き後の計算。値は架空のもの
import { describe, expect, it } from 'vitest';
import { reminderDays } from '../reminder/index.ts';
import { editedByAgent } from './agent-mark.ts';
import { addMonths } from './calendar-date.ts';
import { shownDeadlines } from './deadlines.ts';
import {
  addDividendRecord,
  removeDividendRecord,
  replaceDividendRecord,
  setDividends,
  withHighDividend,
} from './dividend-record.ts';
import { heldLot } from './holding.ts';
import { afterTax, dividendsOf, lotDividend } from './dividend.ts';
import { mergeProducts, type Side } from './merge.ts';
import {
  type Asset,
  type Dividend,
  type Lot,
  MAX_DIVIDEND_RECORDS,
  MAX_DIVIDENDS,
  parseProduct,
  type Product,
} from './product.ts';
import { careIdOf, date, without } from './test-support.ts';

const TODAY = date('2026-12-29');

/** 種を固定した乱数 (mulberry32) */
function random(seed: number) {
  let state = seed;
  return (limit: number) => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value ^= value + Math.imul(value ^ (value >>> 7), 61 | value);
    return ((value ^ (value >>> 14)) >>> 0) % limit;
  };
}
type Random = ReturnType<typeof random>;

const stock: Product = {
  ...{ format: 1, kind: 'asset', name: 'ほしぞら自動車', warranties: [], documents: [] },
  ...{ editedAt: 1, asset: { type: 'stock-jp' }, lots: [{ id: careIdOf(1), quantity: 100 }] },
};
const done = (changed: Product | string): Product => {
  if (typeof changed === 'string') throw new Error(changed);
  return changed;
};

/** 上限の近くまで入った記録 */
function filled(next: Random): Product {
  const rounds = [0, 2, 11, MAX_DIVIDENDS][next(4)] ?? 0;
  const records = [0, 1, MAX_DIVIDEND_RECORDS - 1, MAX_DIVIDEND_RECORDS][next(4)] ?? 0;
  let product = done(
    setDividends(
      stock,
      { dividends: Array.from({ length: rounds }, (_, at) => ({ amount: 10, month: at + 1 })) },
      10,
    ),
  );
  for (let at = 0; at < records; at += 1) {
    const on = addMonths(TODAY, -(at % 30) - 1);
    product = done(addDividendRecord(product, { id: careIdOf(100 + at), on, amount: 5 }, 11));
  }
  return product;
}

/** 画面かエージェントの、1 回の直し。断られたら、そのまま */
function change(next: Random, product: Product, now: number): Product {
  const { dividends = [], dividendLog = [] } = product;
  const kept = dividends.map(({ id, amount, month, holdUntil, notice }) => ({
    ...{ id, amount, month, holdUntil, notice },
  }));
  const at = next(kept.length || 1);
  const record = dividendLog[next(dividendLog.length || 1)];
  const day = addMonths(TODAY, -next(40));
  const added = { id: careIdOf(1000 + next(6)), on: day, amount: 1 + next(3) };
  const changed = (() => {
    switch (next(9)) {
      case 0:
        return setDividends(product, { dividends: kept }, now);
      case 1:
        return setDividends(
          product,
          {
            dividends: kept.map((each, i) => (i === at ? { ...each, amount: 1 + next(3) } : each)),
          },
          now,
        );
      case 2:
        return setDividends(product, { dividends: kept.filter((_, i) => i !== at) }, now);
      case 3:
        return setDividends(
          product,
          { dividends: [...kept, { amount: 1 + next(3), month: 1 + next(3) * 5 }] },
          now,
        );
      case 4:
        return addDividendRecord(product, added, now);
      case 5:
        return record
          ? replaceDividendRecord(product, { ...record, amount: 1 + next(9), on: day }, now)
          : product;
      case 6:
        return record ? removeDividendRecord(product, record.id, now) : product;
      case 7:
        return withHighDividend(product, next(2) === 0, now);
      default:
        return setDividends(product, { dividends: kept, payoutRatio: 1 + next(3) }, now);
    }
  })();
  if (typeof changed === 'string') return product;
  return next(3) === 0 ? editedByAgent(product, changed, 'お手伝い', now) : changed;
}

const byId = <T extends { id: string }>(list: readonly T[] = []) =>
  [...list].sort((a, b) => (a.id < b.id ? -1 : 1));
/** まとめた時刻とエージェントの印は、比べない */
const shape = (product: Product) => ({
  ...without(product, 'editedAt', 'agent'),
  dividends: byId(product.dividends),
  dividendLog: byId(product.dividendLog),
});

describe('2 台とエージェントの直しを重ねる', () => {
  it('まとめた記録は読め、入れ替えても同じ結論になる。入った額は 40 件まで、ID は重ならない', () => {
    for (let seed = 1; seed <= 1500; seed += 1) {
      const next = random(seed);
      const from = filled(next);
      let [mine, theirs] = [from, from];
      for (let turn = next(4); turn >= 0; turn -= 1) mine = change(next, mine, 100 + turn);
      for (let turn = next(4); turn >= 0; turn -= 1) theirs = change(next, theirs, 200 + turn);

      for (const { dividends = [] } of [mine, theirs]) {
        expect(new Set(dividends.map(({ id }) => id)).size).toBe(dividends.length);
      }

      const straight = { base: from, mine, theirs };
      const reverse = { base: from, mine: theirs, theirs: mine };
      let [a, b] = [mergeProducts(straight), mergeProducts(reverse)];
      const left: Record<string, Side> = {};
      const right: Record<string, Side> = {};
      for (let round = 0; a.status === 'conflicted' && round < 4; round += 1) {
        expect(b.status, `seed ${String(seed)}`).toBe('conflicted');
        if (b.status !== 'conflicted') break;
        const keys = a.conflicts.map(({ key }) => key).sort();
        expect(b.conflicts.map(({ key }) => key).sort(), `seed ${String(seed)}`).toEqual(keys);
        for (const key of keys) {
          const side: Side = next(2) === 0 ? 'mine' : 'theirs';
          left[key] = side;
          right[key] = side === 'mine' ? 'theirs' : 'mine';
        }
        [a, b] = [mergeProducts(straight, left), mergeProducts(reverse, right)];
      }
      expect([a.status, b.status], `seed ${String(seed)}`).toEqual(['merged', 'merged']);
      if (a.status !== 'merged' || b.status !== 'merged') continue;
      expect(shape(a.product), `seed ${String(seed)}`).toEqual(shape(b.product));
      expect(parseProduct(JSON.stringify(a.product)).status).toBe('editable');
      const { dividends = [], dividendLog = [] } = a.product;
      expect(dividendLog.length).toBeLessThanOrEqual(MAX_DIVIDEND_RECORDS);
      for (const list of [dividends, dividendLog]) {
        expect(new Set(list.map(({ id }) => id)).size).toBe(list.length);
      }
    }
  });
});

describe('壊れた値と、大きな記録', () => {
  const NUMBERS = [-1, 0, 0.00001, 1, 45.5, 6.5, 13, 1e21, 9_999_999_999_999];
  const HOLDS = ['02-29', '02-30', '13-01', '3/31', 'x'.repeat(100), '12-31', '01-01'];
  const NOTICES: (number[] | undefined)[] = [undefined, [], [0], [1], [3650, 7, 7]];
  const broken = (next: Random, count: number): Product => ({
    ...stock,
    dividends: Array.from({ length: count }, (_, at): Dividend => {
      const holdUntil = next(4) === 0 ? undefined : HOLDS[next(HOLDS.length)];
      const notice = NOTICES[next(NOTICES.length)];
      return {
        ...{ id: careIdOf(at), amount: NUMBERS[next(NUMBERS.length)] ?? 1, checkedAt: 1 },
        month: next(3) === 0 ? (NUMBERS[next(NUMBERS.length)] ?? 1) : 1 + next(12),
        ...(holdUntil !== undefined && { holdUntil }),
        ...(notice && { notice }),
      };
    }),
  });

  it('計算・期限・知らせる日が落ちない', () => {
    const now = Date.parse('2026-12-29T03:00:00Z');
    for (let seed = 1; seed <= 300; seed += 1) {
      const next = random(seed);
      const product = broken(next, next(20));
      expect(parseProduct(JSON.stringify(product)).status).toBe('editable');
      for (const { month } of dividendsOf(product)) expect(month >= 1 && month <= 12).toBe(true);
      lotDividend(
        product,
        heldLot(product, { id: careIdOf(1), quantity: 9_999_999_999 }),
        {
          value: 1,
          cost: 1,
        },
        TODAY,
      );
      shownDeadlines(product, TODAY);
      reminderDays([product], now);
    }
  });

  it('予定が何千件あっても、期限と知らせる日が 2 秒で出る', () => {
    const product = broken(random(7), 5000);
    const started = Date.now();
    shownDeadlines(product, TODAY);
    reminderDays([product], Date.parse('2026-12-29T03:00:00Z'));
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

describe('税引き後の目安', () => {
  it('どの口座と地域の組み合わせでも、整数で掛けた素朴な計算と合う', () => {
    const next = random(11);
    const regions = [undefined, '', '日本', '米国', 'アメリカ', 'us', 'ｕｓａ', 'USA', '世界'];
    const us = new Set(['米国', 'アメリカ', 'us', 'ｕｓａ', 'USA']);
    const wrappers = [
      ...[undefined, 'nisa-growth', 'nisa-tsumitate', 'nisa-old', 'ideco'],
      ...['specific', 'general', 'nisa-future'],
    ];
    const exempt = new Set(['nisa-growth', 'nisa-tsumitate', 'nisa-old', 'ideco']);
    for (let turn = 0; turn < 20_000; turn += 1) {
      const type = ['stock-jp', 'stock-foreign', 'fund', 'other'][next(4)] ?? 'fund';
      const region = regions[next(regions.length)];
      const wrapper = wrappers[next(wrappers.length)];
      const gross = next(2) === 0 ? next(1000) : next(2_000_000_000);
      const asset: Asset = { type, ...(region !== undefined && { region }) };
      const lot: Pick<Lot, 'wrapper'> = wrapper === undefined ? {} : { wrapper };
      const first = type !== 'fund' && region !== undefined && us.has(region) ? 90_000n : 100_000n;
      const then = wrapper !== undefined && exempt.has(wrapper) ? 100_000n : 79_685n;
      expect(afterTax(gross, asset, lot), JSON.stringify([asset, wrapper, gross])).toBe(
        Number((BigInt(gross) * first * then) / 10_000_000_000n),
      );
    }
  });
});
