// 車の記録の画面を壊しにいく: 目盛りの極端な値と、金額を隠したときの DOM。車と店は架空のもの
import type { CalendarDate, CareRecord, Fill, Product } from '@torisetsu/domain/library';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { barScale, lineScale, type Scale } from '../src/contexts/library/application/chart.ts';
import type { ProductEntry } from '../src/contexts/library/application/state.ts';
import { HiddenAmountsProvider } from '../src/contexts/library/ui/amount.tsx';
import { CarLogScreen, type CarLogProps } from '../src/contexts/library/ui/car-log.tsx';

const expectDrawable = (scale: Scale, values: readonly number[]) => {
  const label = JSON.stringify(values);
  expect(scale.high, label).toBeGreaterThan(scale.low);
  expect(scale.ticks.length, label).toBeLessThan(12);
  expect(new Set(scale.ticks).size, label).toBe(scale.ticks.length);
  expect(scale.ticks.every(Number.isFinite), label).toBe(true);
};

describe('目盛り', () => {
  it.each([
    [[0, 0]],
    [[0, 0, 0, 0, 165, 166]],
    [[1e-4, 1e-4]],
    [[999_999_999_000, 999_999_999_000]],
    [[1, 999_999_999_000]],
    [[10, 10, 100, 100]],
    [[1, 1, 1000, 1000, 1_000_000, 1_000_000]],
    [[15, 15, 15, 15, 15, 450_000, 900_000, 0.001]],
  ])('%j でも、幅のある目盛りになり、線を引く点が 2 つは残る', (values) => {
    const scale = lineScale(values);
    expectDrawable(scale, values);
    expect(values.length - scale.outside.size).toBeGreaterThanOrEqual(2);
    for (const [index, value] of values.entries()) {
      if (scale.outside.has(index)) continue;
      expect(value).toBeGreaterThanOrEqual(scale.low);
      expect(value).toBeLessThanOrEqual(scale.high);
    }
  });

  it('棒は、大きな値でも、目盛りが増えすぎない', () => {
    for (const high of [0, 1, 3, 1000, 29_999_999_970, 1e15]) {
      expectDrawable(barScale([high]), [high]);
    }
  });
});

const car = (part: Partial<Product>): Product => ({
  ...{ format: 1, kind: 'car', name: '架空の車', warranties: [], documents: [], editedAt: 1 },
  ...part,
});
let count = 0;
const nextId = () => String((count += 1)).padStart(12, '0');
const on = (text: string) => text as CalendarDate;

function render(product: Product, hidden: boolean, canEdit = true): string {
  const entry: ProductEntry = {
    ...{ id: '00000000-0000-4000-8000-000000000001', vaultId: 'v', version: 1, generation: 1 },
    ...{ product, locked: null, deletedAt: null },
  } as ProductEntry;
  const props = {
    ...{ entry, today: on('2026-12-29'), canEdit, onView: () => undefined },
    view: { id: entry.id, period: 'all', open: ['cost', 'economy', 'liter', '2026-12-20'] },
    state: {},
    navigation: {
      goBack: () => undefined,
      Link: ({ children }: { children: unknown }) => createElement('a', null, children as never),
    },
  } as unknown as CarLogProps;
  return renderToStaticMarkup(
    createElement(HiddenAmountsProvider, { value: hidden }, createElement(CarLogScreen, props)),
  );
}

const driven = () => {
  const fill = (day: string, odometer: number, price: number, shop: string): Fill => ({
    ...{ id: nextId(), on: on(day), quantity: 31, odometer, price, shop },
  });
  const care = (price: number): CareRecord => ({
    ...{ id: nextId(), taskId: '000000000001', on: on('2026-12-20'), price },
  });
  return car({
    fuel: [
      fill('2026-09-01', 1000, 7013, 'みどり石油'),
      fill('2026-10-10', 1400, 7121, 'ほしぞら商店'),
      fill('2026-11-20', 1850, 7237, 'みどり石油'),
    ],
    careLog: [care(8311), care(9419)],
    fuelYears: [{ year: 2024, count: 3, price: 23_456, quantity: 90 }],
  });
};

describe('金額を隠す', () => {
  it('開いた表や、同じ日のメンテの中まで、額も単価もその合計も DOM に出さない', () => {
    const product = driven();
    const shown = render(product, false).replaceAll(',', '');
    const hidden = render(product, true).replaceAll(',', '');
    const secrets = [
      ...['7013円', '7121円', '7237円', '8311円', '9419円', '23456円'],
      // 合計・月の合計・1 L の値段
      ...['39101円', '17730円', '226円', '230円', '233円'],
    ];
    expect(secrets.filter((secret) => shown.includes(secret))).not.toEqual([]);
    for (const secret of secrets) expect(hidden, secret).not.toContain(secret);
    // 円の前に数字が残っていない
    expect(hidden.match(/\d円/g)).toBeNull();
    expect(hidden).not.toMatch(/額（円）|値段の動き|店ごとの/);
  });
});

describe('直せない人', () => {
  it('見るだけなら、年表のどの行にも、直す画面への道を出さない', () => {
    expect(render(driven(), false)).toContain('<a>');
    expect(render(driven(), false, false)).not.toContain('<a>');
  });
});
