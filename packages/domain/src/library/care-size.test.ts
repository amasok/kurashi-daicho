// 車の記録が、数の上限まで埋まっても 31 KiB に収まること (docs/care.md の「大きさ」)。値は架空のもの
import { describe, expect, it } from 'vitest';
import { addCareRecord } from './care.ts';
import {
  MAX_CARE_RECORDS,
  MAX_CARE_TASKS,
  MAX_HISTORY,
  MAX_LIVE_RECORD_BYTES,
  parseProduct,
  type Product,
} from './product.ts';
import { sealedBytes } from './record-input.ts';
import { careIdOf, date, file, id, without } from './test-support.ts';

const listOf = <T>(length: number, make: (index: number) => T): T[] =>
  Array.from({ length }, (_, index) => make(index));
const on = date('2026-12-28');
const price = 48_000;

/** 給油の記録 (F-1) は、まだ知らない項目。設計書の形で入れる */
const FILLS = 30;
const YEARS = 20;
const parts = {
  basic: {
    ...{ format: 1, kind: 'car', name: '長'.repeat(10), nickname: '長'.repeat(8) },
    ...{ maker: '長'.repeat(6), model: 'ABC-DE12F', purchasedOn: on, price: 3_200_000 },
    ...{ note: '長'.repeat(300), editedAt: 1_790_000_000_000 },
    warranties: listOf(2, (index) => ({ id: id(index), type: 'maker', months: 36 })),
  },
  picture: { picture: { documentId: id(1), thumbnail: 'A'.repeat(5462) } },
  documents: {
    documents: listOf(10, (index) => ({
      ...{ id: id(index), type: 'other', name: '長'.repeat(8) },
      files: [{ ...file, id: id(index), size: 1_234_567 }],
    })),
  },
  deadlines: {
    deadlines: listOf(5, (index) => ({
      ...{ id: id(index), name: '長'.repeat(5), action: 'renew', dueOn: on, months: 24 },
      notice: [90, 30, 7],
    })),
    payments: listOf(4, (index) => ({ id: id(index), name: '長'.repeat(5), deadlineId: id(1) })),
  },
  /** 半分は期限の更新、半分は税や保険の金額 */
  history: {
    history: listOf(MAX_HISTORY, (index) =>
      index % 2
        ? { id: id(index), on, deadlineId: id(1), previousDueOn: on, amount: price }
        : { id: id(index), on, paymentId: id(1), amount: price, every: 12 },
    ),
  },
  vehicle: {
    vehicle: {
      ...{ firstRegistered: '2026-03', grade: '長'.repeat(8), color: '長'.repeat(8) },
      ...{ odometer: 12_345, fuel: 'regular', tank: 42, tire: '000/00R00 00H', oil: '0W-20' },
      ...{ oilQuantity: 3.5, battery: '00B00L', wiper: '650 mm / 400 mm' },
    },
    vehicleNumbers: { plate: '架空 300 あ 00-00', chassis: 'ABC00-0000000' },
  },
  care: {
    care: listOf(MAX_CARE_TASKS, (index) => ({
      ...{ id: careIdOf(index), name: '長'.repeat(8), every: 6, unit: 'month', distance: 5000 },
    })),
    careLog: listOf(MAX_CARE_RECORDS, (index) => ({
      ...{ id: careIdOf(index), taskId: careIdOf(index % 6), on, price: 5500 },
      ...{ shop: '長'.repeat(6), odometer: 45_210 },
    })),
  },
  fuel: {
    fuel: listOf(FILLS, (index) => ({
      ...{ id: careIdOf(index), on, price: 6500, quantity: 38.52, odometer: 45_210 },
      ...{ shop: '長'.repeat(6), partial: true },
    })),
    fuelYears: listOf(YEARS, (index) => ({
      ...{ year: 2026 + index, count: 50, price: 312_345, quantity: 1802.35 },
      ...{ from: 112_345, to: 124_690 },
    })),
    fuelFolded: listOf(FILLS, careIdOf),
  },
};
const marks = {
  agent: {
    ...{ name: 'お手伝い', at: 1_790_000_000_000, action: 'edited' },
    unchecked: [
      'vehicle',
      ...listOf(MAX_CARE_TASKS, (index) => `care:${careIdOf(index)}`),
      ...listOf(MAX_CARE_RECORDS, (index) => `careLog:${careIdOf(index)}`),
      ...listOf(FILLS, (index) => `fuel:${careIdOf(index)}`),
    ],
  },
};
const full = { ...Object.assign({}, ...Object.values(parts)), ...marks } as Product;

/** 給油を、直近の 10 回までまとめたもの (docs/care.md の「古い分をまとめる」) */
const folded = (product: Product): Product => {
  const fuel = parts.fuel.fuel.slice(0, 10);
  const unchecked = marks.agent.unchecked.filter(
    (key) => !key.startsWith('fuel:') || fuel.some(({ id: kept }) => key === `fuel:${kept}`),
  );
  return { ...product, fuel, agent: { ...marks.agent, unchecked } } as unknown as Product;
};

describe('車の記録の大きさ', () => {
  it('数の上限まで埋まり、確かめていない印が付いても、給油を 10 回にまとめれば収まる', () => {
    expect(parseProduct(JSON.stringify(full)).status).toBe('editable');
    expect(sealedBytes(folded(full))).toBeLessThanOrEqual(MAX_LIVE_RECORD_BYTES);
  });

  it('人が確かめて印が外れていれば、まとめなくても収まる', () => {
    const plain = without(full, 'agent');
    expect(sealedBytes(plain)).toBeLessThanOrEqual(MAX_LIVE_RECORD_BYTES);
  });

  it('更新の記録の全部に、期限と支払いの両方が入っていても、書類が 4 つで印がなければ収まる', () => {
    const history = listOf(MAX_HISTORY, (index) => ({
      ...{ id: id(index), on, deadlineId: id(1), previousDueOn: on, paymentId: id(1) },
      ...{ amount: price, every: 12 },
    }));
    const marked = folded({ ...full, history, documents: full.documents.slice(0, 4) });
    const long = without(marked, 'agent');
    expect(sealedBytes(long)).toBeLessThanOrEqual(MAX_LIVE_RECORD_BYTES);
  });

  it('超えるときは、いまの記録を変えずに断る', () => {
    const large = { ...full, note: '長'.repeat(2000), careLog: [] };
    const input = {
      ...{ id: careIdOf(900), taskId: careIdOf(1), on },
      ...{ shop: '長'.repeat(40), note: '長'.repeat(100) },
    };
    const room = MAX_LIVE_RECORD_BYTES - sealedBytes(large);
    const tight = { ...large, nickname: 'a'.repeat(8 + Math.max(0, room - 100)) };
    expect(addCareRecord(tight, input, 5)).toBe('too-large');
  });
});
