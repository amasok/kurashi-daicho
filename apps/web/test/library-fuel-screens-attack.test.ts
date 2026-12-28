// 給油の画面の入力と、欄の文を壊しにいく (docs/care.md の「給油」「画面」)。中身は架空のもの
import {
  addDays,
  type CalendarDate,
  type Fill,
  fuelIntervals,
  MAX_FILLS,
  MAX_PRICE,
  type Product,
  replaceFill,
} from '@torisetsu/domain/library';
import { describe, expect, it } from 'vitest';
import { createEntries } from '../src/contexts/library/application/entries.ts';
import { exportProducts } from '../src/contexts/library/application/export.ts';
import {
  economyNeed,
  type FillFields,
  fillFields,
  fillMistake,
  newFillFields,
  seenFuel,
  toFillInput,
} from '../src/contexts/library/application/fuel-input.ts';
import { showsAmount, sideText } from '../src/contexts/library/ui/messages.ts';
import { exportedBy, personalOnly } from './support/library.ts';

const day = (text: string) => text as CalendarDate;
const TODAY = day('2026-12-28');
const id = (number: number) => String(number).padStart(12, '0');
const car = (part: Partial<Product> = {}): Product => ({
  ...{ format: 1, kind: 'car', name: '架空の車', warranties: [], documents: [], editedAt: 1 },
  ...part,
});

/** 種を固定した乱数 */
function random(seed: number) {
  // 小さい種のままだと、はじめの数が 0 に偏る
  let state = 1 + ((seed * 1_103_515_245) % 2_147_483_646);
  const next = () => {
    state = (state * 48_271) % 2_147_483_647;
    return state / 2_147_483_647;
  };
  return { next, below: (limit: number) => Math.floor(next() * limit) };
}

/** 本当の走行距離で記録した車。距離と量の抜け、途中までの給油、同じ日の 2 回、先の日付が混ざる */
function world(seed: number, today: CalendarDate) {
  const { next, below } = random(seed);
  const days: number[] = [];
  for (let count = below(7); count > 0; count -= 1) days.push(below(40) * 5 - 190);
  days.sort((a, b) => a - b);
  let meter = 10_000;
  let previous = -200;
  const fuel = days.map((offset, index): Fill => {
    meter += offset === previous ? below(100) : 100 + below(900);
    previous = offset;
    return {
      ...{ id: id(index + 1), on: addDays(today, offset) },
      ...(next() > 0.1 && { quantity: 5 + below(40) }),
      ...(next() > 0.3 && { odometer: meter }),
      ...(next() > 0.7 && { partial: true }),
    };
  });
  return { fuel, meter };
}

describe('「あと何が要るか」のとおりに記録すれば、燃費が出る', () => {
  // 今日のうちにもう 1 回入れた場合は、同じ日の並び順のため外れることがある (距離のない記録が後ろになる)
  it('本当の距離の記録 3,000 通りで、次の日から足す', () => {
    const broken: unknown[] = [];
    const asked = new Set<string>();
    for (let seed = 1; seed <= 3000; seed += 1) {
      const { fuel, meter } = world(seed, TODAY);
      const need = economyNeed(car({ fuel }), TODAY);
      if (need === null) continue;
      asked.add(need);
      // 先の日付の記録は、本当には起きていないので、今の距離はそれより前
      const past = fuel.filter(({ on }) => on <= TODAY);
      const now = Math.max(10_000, ...past.map(({ odometer }) => odometer ?? 0), 0);
      const current = Math.max(now, past.length === fuel.length ? meter : now);
      const added = [...fuel];
      let date = addDays(TODAY, 1);
      for (let count = 0; count < (need === 'two-more' ? 2 : 1); count += 1) {
        date = addDays(date, count);
        added.push({
          id: id(90 + count),
          on: date,
          quantity: 30,
          odometer: current + 300 * (count + 1),
        });
      }
      if (need === 'mismatch' || fuelIntervals(car({ fuel: added }), date).length === 0) {
        broken.push({ seed, need, fuel });
      }
    }
    expect([...asked].sort()).toEqual(['one-more', 'two-more']);
    expect(broken.slice(0, 3)).toEqual([]);
  });
});

describe('入力の境界', () => {
  const fields = (part: Partial<FillFields>): FillFields => ({
    ...newFillFields(TODAY),
    quantity: '30',
    ...part,
  });

  it.each([
    [null, { quantity: '0.001' }],
    [null, { quantity: '999' }],
    [null, { quantity: '９９９リットル' }],
    ['quantity', { quantity: '999.001' }],
    ['quantity', { quantity: '0.0009' }],
    ['quantity', { quantity: '-1' }],
    ['quantity', { quantity: '1e2' }],
    ['quantity', { quantity: 'Infinity' }],
    [null, { price: '0' }],
    [null, { price: String(MAX_PRICE) }],
    ['price', { price: String(MAX_PRICE + 1) }],
    ['price', { price: '-1' }],
    ['price', { price: '12.5' }],
    [null, { odometer: '0' }],
    [null, { odometer: '９，９９９，９９９ｋｍ' }],
    ['odometer', { odometer: '-1' }],
    ['odometer', { odometer: '1.5' }],
    ['on', { on: '2026-02-29' }],
    ['on', { on: '10000-01-01' }],
    [null, { on: '2028-02-29' === TODAY ? '' : '2024-02-29' }],
    [null, { shop: ` ${'あ'.repeat(40)} ` }],
    [null, { note: 'あ'.repeat(100) }],
  ] as const)('%s: %o', (mistake, part) => {
    expect(fillMistake(fields(part), TODAY)).toBe(mistake);
  });

  it.each<[string, Partial<Fill>]>([
    ['量が 0', { quantity: 0 }],
    ['量が多すぎる', { quantity: 100_000 }],
    ['量が指数の表記になる', { quantity: 1e-7 }],
    ['金額が小数', { price: 0.5 }],
    ['金額が大きすぎる', { price: 1e21 }],
    ['距離が小数', { odometer: 1.5 }],
    ['距離が負', { odometer: -1 }],
    ['長い店', { shop: 'あ'.repeat(60) }],
    ['前後に空白のある長い店', { shop: ` ${'あ'.repeat(60)} ` }],
    ['改行と続く空白のある長い店', { shop: `${'あ'.repeat(30)}\n  ${'い'.repeat(30)}` }],
    ['改行のある長いメモ', { note: `${'あ'.repeat(80)}\n${'い'.repeat(80)}` }],
    ['先の日付', { on: day('2030-01-01') }],
  ])('前から入っている%sは、何も直さずに保存できて、値も変わらない', (_name, part) => {
    const seen: Fill = { id: id(1), on: day('2026-12-01'), quantity: 30, ...part };
    const input = fillFields(seen);
    expect(fillMistake(input, TODAY, seen)).toBeNull();
    const fill = toFillInput(seen.id, input, TODAY, seen);
    const saved = fill && replaceFill(car({ fuel: [seen] }), fill, 5);
    expect(typeof saved).toBe('object');
    const [after] = (saved as Product).fuel ?? [];
    expect(after).toMatchObject({
      ...{ on: seen.on, quantity: seen.quantity },
      ...(seen.price !== undefined && { price: seen.price }),
      ...(seen.odometer !== undefined && { odometer: seen.odometer }),
    });
    expect(after).not.toHaveProperty('edited');
  });
});

describe('CSV の店とメモ', () => {
  it('改行と式の文字があっても、1 件は 1 行で、行のはじめは日付。引用符は重ねる', async () => {
    const nasty = '=1+1"\r\n=cmd\u2028@x\t+y';
    const fuel = [
      { id: id(1), on: day('2026-11-01'), shop: nasty, note: nasty },
      { id: id(2), on: day('2026-12-01'), shop: '-2', note: '＝SUM(A1)' },
    ];
    const product = car({ fuel: fuel.slice(0, MAX_FILLS) });
    const { csv } = await exportedBy(
      exportProducts(personalOnly([{ id: 'r1', product }]), 1, () => {
        throw new Error('ファイルはない');
      }),
    );
    const line = '=1+1"" =cmd @x +y';
    expect(csv).toContain(`"2026-11-01 ${line} ${line}\n2026-12-01 -2 ＝SUM(A1)",`);
    expect(csv).not.toContain('\u2028');
  });
});

describe('上限の近くまで埋まった車で足す', () => {
  /** 長い文で、大きさの上限の近くまで埋める */
  const crowded = (notes: number): Product =>
    car({
      care: [{ id: id(900), name: '洗車' }],
      careLog: Array.from({ length: notes }, (_, index) => ({
        ...{ id: id(500 + index), taskId: id(900), on: day('2026-01-01') },
        ...{ shop: 'み'.repeat(40), note: 'せ'.repeat(100) },
      })),
    });

  it.each([0, 10, 30, 45, 60, 68, 72])(
    '長いやった記録 %i 件の車: 断るなら何も変えず、記録できたら並びと合計の回数が 1 つ増える',
    async (notes) => {
      let product = crowded(notes);
      const entries = createEntries({
        amend: (_id, decide) => {
          const decided = decide(product);
          if (typeof decided === 'string') return Promise.resolve(decided);
          product = decided;
          return Promise.resolve(null);
        },
        now: () => 5,
      });
      const counted = () =>
        (product.fuel?.length ?? 0) +
        (product.fuelYears ?? []).reduce((sum, { count }) => sum + count, 0);
      for (let number = 1; number <= 45; number += 1) {
        // 5 回に 1 回は、どれよりも古い給油
        const on = number % 5 === 0 ? day('2019-01-01') : addDays(TODAY, number - 60);
        const [before, count] = [product, counted()];
        const result = await entries.addFill('p', seenFuel(product), {
          ...{ id: id(number), on, quantity: 30, price: 5000 },
          ...{ shop: 'ほ'.repeat(40), note: 'ぞ'.repeat(100) },
        });
        if (result === 'listed' || result === 'folded') {
          expect([number, counted()]).toEqual([number, count + 1]);
          const isListed = (product.fuel ?? []).some((fill) => fill.id === id(number));
          expect([number, isListed]).toEqual([number, result === 'listed']);
        } else {
          expect([number, result]).toEqual([number, 'too-large']);
          expect(product).toBe(before);
        }
      }
    },
  );
});

describe('重なりの画面で金額を隠す', () => {
  it('給油の払った額は出さず、見るまで選ばせない', () => {
    const fill = (price: number) => ({ id: id(1), on: TODAY, price, quantity: 30 });
    const conflict = {
      ...{ item: 'fuel' as const, key: `fuel:${id(1)}` },
      ...{ mine: fill(7351), theirs: fill(6123) },
    };
    expect(showsAmount(conflict)).toBe(true);
    for (const side of ['mine', 'theirs'] as const) {
      const text = sideText(conflict, side, {}, {}, true);
      expect(text).toContain('•••円');
      expect(text.replaceAll(',', '')).not.toMatch(/7351|6123|245|204/);
    }
  });
});
